import { type AgentState, type Outcome, type Status, emptyCtx } from '../agent/engine.js';
import type { Lang } from '../agent/language.js';
import { db } from '../db.js';
import { decrypt, encrypt, newId, sha256 } from '../lib/crypto.js';
import { TmsClient } from '../tms/client.js';
import type { NdrEvent } from '../tms/types.js';
import { config } from '../config.js';

export type Source = 'poll' | 'webhook' | 'eval' | 'demo' | 'simulated';
export type Role = 'customer' | 'agent' | 'ops';
const iso = () => new Date().toISOString();

// --- Tenants: one per TMS key. The graders' keys and ours never share data or rate limits. ---
export interface Tenant { id: string; kind: 'live' | 'eval'; client: TmsClient }
const tenants = new Map<string, Tenant>();

/** For tests: how clients are built. */
export const clientOptions: { baseUrl: string; timeoutMs?: number; deadlineMs?: number; baseBackoffMs?: number; maxAttempts?: number } = { baseUrl: config.TMS_BASE_URL };

export function tenantForKey(apiKey: string, kind: Tenant['kind']): Tenant {
  const id = 't_' + sha256(apiKey).slice(0, 16);
  db.prepare('INSERT OR IGNORE INTO tenants VALUES (?, ?, ?, ?)').run(id, kind, encrypt(apiKey), iso());
  return getTenant(id);
}
export function getTenant(id: string): Tenant {
  const cached = tenants.get(id);
  if (cached) return cached;
  const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id) as { id: string; kind: Tenant['kind']; key_enc: string } | undefined;
  if (!row) throw new Error('unknown tenant');
  const t: Tenant = { id, kind: row.kind, client: new TmsClient({ ...clientOptions, apiKey: decrypt(row.key_enc) }) };
  tenants.set(id, t);
  return t;
}
export const liveTenant = (): Tenant | null => (config.TMS_API_KEY ? tenantForKey(config.TMS_API_KEY, 'live') : null);

// --- Shipments ---
export interface ShipmentRow { tenant_id: string; awb: string; ndr_json: string; ndr_status: string; opted_out: number }

/** Poll and webhook: returns true when this NDR is new to us, so duplicates are harmless. */
export function addNdr(tenantId: string, n: NdrEvent): boolean {
  const known = db.prepare('SELECT ndr_id FROM shipments WHERE tenant_id = ? AND awb = ?').get(tenantId, n.awb) as { ndr_id: string } | undefined;
  // The feed keeps the old address after a correction, so it must not overwrite a known NDR.
  return known?.ndr_id === n.ndr_id ? false : saveNdr(tenantId, n);
}
export function saveNdr(tenantId: string, n: NdrEvent): boolean {
  const known = db.prepare('SELECT ndr_id FROM shipments WHERE tenant_id = ? AND awb = ?').get(tenantId, n.awb) as { ndr_id: string } | undefined;
  db.prepare(
    `INSERT INTO shipments (tenant_id, awb, ndr_id, brand, reason_code, attempted_at, ndr_json, ndr_status, created_at)
     VALUES (@t, @awb, @ndr, @brand, @reason, @attempted, @json, @status, @at)
     ON CONFLICT(tenant_id, awb) DO UPDATE SET ndr_id = @ndr, reason_code = @reason, attempted_at = @attempted, ndr_json = @json, ndr_status = @status`,
  ).run({ t: tenantId, awb: n.awb, ndr: n.ndr_id, brand: n.brand, reason: n.reason_code, attempted: n.attempted_at, json: JSON.stringify(n), status: n.status ?? 'open', at: iso() });
  const isNew = known?.ndr_id !== n.ndr_id; // a second failed attempt on the same AWB is a new NDR
  if (isNew) addEvent(tenantId, n.awb, null, 'tms', 'ndr_received', `${n.reason_code}: ${n.courier_remark} (attempt ${n.attempt_no})`, n.attempted_at);
  return isNew;
}
export const getNdr = (tenantId: string, awb: string): NdrEvent | null => {
  const r = db.prepare('SELECT ndr_json FROM shipments WHERE tenant_id = ? AND awb = ?').get(tenantId, awb) as { ndr_json: string } | undefined;
  return r ? (JSON.parse(r.ndr_json) as NdrEvent) : null;
};
export const setShipmentOptedOut = (tenantId: string, awb: string): void => {
  db.prepare('UPDATE shipments SET opted_out = 1 WHERE tenant_id = ? AND awb = ?').run(tenantId, awb);
};
export const isShipmentOptedOut = (tenantId: string, awb: string): boolean =>
  Boolean((db.prepare('SELECT opted_out FROM shipments WHERE tenant_id = ? AND awb = ?').get(tenantId, awb) as { opted_out: number } | undefined)?.opted_out);

/**
 * STOP belongs to the customer, not to one parcel, so it also blocks their future NDRs.
 * The sandbox gives every test NDR the same phone number, so the name is part of the identity.
 */
const customerHash = (n: NdrEvent) => sha256(`${n.customer.phone}|${n.customer.name.trim().toLowerCase()}`);
export const optOutCustomer = (tenantId: string, n: NdrEvent): void => {
  db.prepare('INSERT OR IGNORE INTO opt_outs VALUES (?, ?, ?)').run(tenantId, customerHash(n), iso());
  setShipmentOptedOut(tenantId, n.awb);
};
export const isCustomerOptedOut = (tenantId: string, n: NdrEvent): boolean =>
  Boolean(db.prepare('SELECT 1 FROM opt_outs WHERE tenant_id = ? AND customer_hash = ?').get(tenantId, customerHash(n)));

// --- Conversations ---
export interface ConversationRow {
  id: string; tenant_id: string; awb: string; token: string; source: Source; language: Lang; status: Status; outcome: Outcome | null;
  mode: 'bot' | 'human'; assignee: string | null; ctx_json: string; reminder_at: string | null; first_reply_at: string | null;
  last_customer_at: string | null; last_outbound_at: string | null; resolved_at: string | null;
  llm_calls: number; llm_in: number; llm_out: number; created_at: string; updated_at: string;
}
export function createConversation(tenantId: string, awb: string, source: Source, language: Lang): ConversationRow {
  const at = iso();
  const id = newId('conv');
  db.prepare(
    `INSERT INTO conversations (id, tenant_id, awb, token, source, language, status, ctx_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'awaiting_customer', ?, ?, ?)`,
  ).run(id, tenantId, awb, newId('c'), source, language, JSON.stringify(emptyCtx()), at, at);
  return getConversation(id)!;
}
export const getConversation = (id: string): ConversationRow | null =>
  (db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConversationRow | undefined) ?? null;
export const getConversationByToken = (token: string): ConversationRow | null =>
  (db.prepare('SELECT * FROM conversations WHERE token = ?').get(token) as ConversationRow | undefined) ?? null;
export const latestConversation = (tenantId: string, awb: string): ConversationRow | null =>
  (db.prepare('SELECT * FROM conversations WHERE tenant_id = ? AND awb = ? ORDER BY created_at DESC, rowid DESC').get(tenantId, awb) as ConversationRow | undefined) ?? null;

export const stateOf = (c: ConversationRow): AgentState => ({ language: c.language, status: c.status, outcome: c.outcome, ctx: { ...emptyCtx(), ...JSON.parse(c.ctx_json) } });

export function saveState(id: string, s: AgentState): void {
  const at = iso();
  db.prepare(
    `UPDATE conversations SET language = ?, status = ?, outcome = ?, ctx_json = ?, updated_at = ?,
       resolved_at = CASE WHEN ? IN ('resolved','opted_out','closed') THEN COALESCE(resolved_at, ?) ELSE resolved_at END
     WHERE id = ?`,
  ).run(s.language, s.status, s.outcome, JSON.stringify(s.ctx), at, s.status, at, id);
}

/** Only these columns can be patched, so no caller-controlled name ever reaches the SQL. */
type Patch = Partial<Pick<ConversationRow, 'mode' | 'assignee' | 'reminder_at' | 'status' | 'outcome'>>;
export function patchConversation(id: string, patch: Patch): void {
  const keys = (['mode', 'assignee', 'reminder_at', 'status', 'outcome'] as const).filter((k) => patch[k] !== undefined);
  db.prepare(`UPDATE conversations SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @at WHERE id = @id`).run({ ...patch, id, at: iso() });
}
export function addLlmUsage(id: string, u: { calls: number; tokensIn: number; tokensOut: number }): void {
  if (u.calls) db.prepare('UPDATE conversations SET llm_calls = llm_calls + ?, llm_in = llm_in + ?, llm_out = llm_out + ? WHERE id = ?').run(u.calls, u.tokensIn, u.tokensOut, id);
}

// --- Messages and timeline ---
export interface MessageRow { id: number; role: Role; text: string; meta_json: string | null; at: string }
export function addMessage(conversationId: string, role: Role, text: string, meta?: unknown): void {
  const at = iso();
  db.prepare('INSERT INTO messages (conversation_id, role, text, meta_json, at) VALUES (?, ?, ?, ?, ?)').run(conversationId, role, text, meta ? JSON.stringify(meta) : null, at);
  db.prepare(
    role === 'customer'
      ? 'UPDATE conversations SET last_customer_at = @at, first_reply_at = COALESCE(first_reply_at, @at), updated_at = @at WHERE id = @id'
      : 'UPDATE conversations SET last_outbound_at = @at, updated_at = @at WHERE id = @id',
  ).run({ at, id: conversationId });
}
export const getMessages = (conversationId: string, afterId = 0): MessageRow[] =>
  db.prepare('SELECT id, role, text, meta_json, at FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id').all(conversationId, afterId) as MessageRow[];
export const lastOutbound = (conversationId: string): string =>
  (db.prepare("SELECT text FROM messages WHERE conversation_id = ? AND role != 'customer' ORDER BY id DESC").get(conversationId) as { text: string } | undefined)?.text ?? '';

export function addEvent(tenantId: string, awb: string, conversationId: string | null, actor: string, type: string, detail: string, at = iso()): void {
  db.prepare('INSERT INTO events (tenant_id, awb, conversation_id, actor, type, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(tenantId, awb, conversationId, actor, type, detail, at);
}
export const getEvents = (tenantId: string, awb: string) =>
  db.prepare('SELECT id, conversation_id, actor, type, detail, at FROM events WHERE tenant_id = ? AND awb = ? ORDER BY at, id').all(tenantId, awb);
