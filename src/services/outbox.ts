import type { WriteResult } from '../agent/engine.js';
import { db } from '../db.js';
import { newId } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { TmsRejected } from '../tms/client.js';
import type { TmsShipment, WriteAction } from '../tms/types.js';
import { addEvent, getTenant } from './store.js';

/**
 * Every TMS change goes through here.
 *
 * 1. The decision is saved as a row BEFORE we call the TMS. The row id is the Idempotency-Key.
 * 2. Retries, the background worker and a restarted server all reuse that id, so a write whose
 *    response was lost is replayed by the TMS, never applied twice.
 * 3. The key belongs to the decision, not to the shipment or payload. The TMS replays the first
 *    result for a known key even if the body differs, so morning → evening → morning needs three keys.
 */
export interface WriteRow {
  id: string; tenant_id: string; awb: string; conversation_id: string | null; actor: string; action: WriteAction; payload_json: string;
  status: 'pending' | 'done' | 'rejected' | 'superseded'; attempts: number; error: string | null; created_at: string;
}
const RETRY_AFTER_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const EVENT: Record<WriteAction, string> = {
  reattempt: 'reattempt_scheduled', address: 'address_updated', 'payment-mode': 'switched_to_prepaid', rto: 'rto_confirmed', 'opt-out': 'opt_out_saved',
};
/** These describe where the parcel goes next, so a newer one replaces an unsent older one. */
const NEXT_STEP: WriteAction[] = ['reattempt', 'rto'];

function describe(action: WriteAction, p: Record<string, unknown>): string {
  if (action === 'reattempt') return `${p.date} ${p.slot}`;
  if (action === 'address') return [p.line1, p.landmark, p.city, p.pincode].filter(Boolean).join(', ');
  if (action === 'rto') return String(p.reason);
  return action === 'payment-mode' ? 'Payment link sent' : 'No more messages to this customer';
}

const locks = new Map<string, Promise<unknown>>();
/** Runs jobs for one key strictly one after another. */
export function withLock<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(job, job);
  const tail = run.catch(() => undefined).finally(() => { if (locks.get(key) === tail) locks.delete(key); });
  locks.set(key, tail);
  return run;
}

export interface WriteRequest {
  tenantId: string; awb: string; conversationId: string | null; actor: string; action: WriteAction; payload: Record<string, unknown>;
}

export function submitWrite(w: WriteRequest): Promise<WriteResult> {
  // One write at a time per shipment: two clicks or a click plus a chat reply cannot race.
  return withLock(`write:${w.tenantId}:${w.awb}`, async () => {
    const json = JSON.stringify(w.payload);
    const isNext = NEXT_STEP.includes(w.action);
    const last = db
      .prepare(`SELECT * FROM writes WHERE tenant_id = ? AND awb = ? AND status IN ('pending','done') AND action IN (${isNext ? "'reattempt','rto'" : '?'}) ORDER BY rowid DESC LIMIT 1`)
      .get(...(isNext ? [w.tenantId, w.awb] : [w.tenantId, w.awb, w.action])) as WriteRow | undefined;

    // The same decision again (double tap, repeated "yes", ops and bot agreeing) is not a new decision.
    if (last && last.action === w.action && sameDecision(w.action, last.payload_json, w.payload)) {
      if (last.status === 'pending') return execute(last);
      addEvent(w.tenantId, w.awb, w.conversationId, w.actor, 'duplicate_ignored', `${describe(w.action, w.payload)} is already in the TMS`);
      return { status: 'done', shipment: await getTenant(w.tenantId).client.getShipment(w.awb).catch(() => null) };
    }
    const row: WriteRow = {
      id: newId('w'), tenant_id: w.tenantId, awb: w.awb, conversation_id: w.conversationId, actor: w.actor, action: w.action,
      payload_json: json, status: 'pending', attempts: 0, error: null, created_at: new Date().toISOString(),
    };
    db.transaction(() => {
      if (isNext) db.prepare("UPDATE writes SET status = 'superseded' WHERE tenant_id = ? AND awb = ? AND status = 'pending' AND action IN ('reattempt','rto')").run(w.tenantId, w.awb);
      db.prepare(
        `INSERT INTO writes (id, tenant_id, awb, conversation_id, actor, action, payload_json, status, created_at)
         VALUES (@id, @tenant_id, @awb, @conversation_id, @actor, @action, @payload_json, 'pending', @created_at)`,
      ).run(row);
    })();
    return execute(row);
  });
}

function sameDecision(action: WriteAction, oldJson: string, next: Record<string, unknown>): boolean {
  const old = JSON.parse(oldJson) as Record<string, unknown>;
  if (action === 'reattempt') return old.date === next.date && old.slot === next.slot;
  if (action === 'address') return (['line1', 'landmark', 'city', 'pincode'] as const).every((k) => (old[k] ?? '') === (next[k] ?? ''));
  return true;
}

async function execute(row: WriteRow): Promise<WriteResult> {
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  try {
    const shipment: TmsShipment = await getTenant(row.tenant_id).client.write(row.awb, row.action, payload, row.id);
    db.prepare("UPDATE writes SET status = 'done', attempts = attempts + 1, error = NULL, done_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    addEvent(row.tenant_id, row.awb, row.conversation_id, row.actor, EVENT[row.action], describe(row.action, payload));
    return { status: 'done', shipment };
  } catch (e) {
    if (e instanceof TmsRejected) {
      db.prepare("UPDATE writes SET status = 'rejected', attempts = attempts + 1, error = ? WHERE id = ?").run(e.code, row.id);
      addEvent(row.tenant_id, row.awb, row.conversation_id, 'tms', 'write_rejected', `${row.action}: ${e.code}`);
      return { status: 'rejected', code: e.code };
    }
    const wait = RETRY_AFTER_MS[Math.min(row.attempts, RETRY_AFTER_MS.length - 1)]!;
    db.prepare('UPDATE writes SET attempts = attempts + 1, error = ?, next_retry_at = ? WHERE id = ?').run((e as Error).message, new Date(Date.now() + wait).toISOString(), row.id);
    if (row.attempts === 0) addEvent(row.tenant_id, row.awb, row.conversation_id, 'system', 'write_queued', `${row.action}: TMS not answering, retrying with the same key`);
    log.warn('tms write queued', { awb: row.awb, action: row.action, error: (e as Error).message });
    return { status: 'pending' };
  }
}

/** Background worker. `onSettled` tells the customer once a queued change is really saved. */
export async function retryPendingWrites(onSettled: (row: WriteRow, r: WriteResult) => Promise<void>, now = new Date()): Promise<number> {
  const due = db.prepare("SELECT * FROM writes WHERE status = 'pending' AND (next_retry_at <= @now OR (next_retry_at IS NULL AND created_at < @stale)) ORDER BY rowid LIMIT 20")
    .all({ now: now.toISOString(), stale: new Date(now.getTime() - 120_000).toISOString() }) as WriteRow[];
  for (const { id, tenant_id, awb } of due) {
    await withLock(`write:${tenant_id}:${awb}`, async () => {
      const row = db.prepare("SELECT * FROM writes WHERE id = ? AND status = 'pending'").get(id) as WriteRow | undefined;
      if (!row) return; // superseded or finished while we waited for the lock
      const r = await execute(row);
      if (r.status !== 'pending') await onSettled(row, r);
    });
  }
  return due.length;
}
