import {
  type AgentState, deliveryDays, type Deps, handleMessage, openingMessage, type Outcome, reminderMessage, type WriteResult,
} from '../agent/engine.js';
import { openingLanguage } from '../agent/language.js';
import { safeSideAnswer } from '../agent/llm.js';
import { dayText, say, slotText } from '../agent/replies.js';
import { type LlmUsage, type Trace, understand } from '../agent/understanding.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { log } from '../lib/log.js';
import { inQuietHours, istDate } from '../lib/time.js';
import type { NdrEvent, Slot, WriteAction } from '../tms/types.js';
import { type BrandConfig, getBrand } from './brands.js';
import { submitWrite, withLock, type WriteRow } from './outbox.js';
import {
  addEvent, addLlmUsage, addMessage, type ConversationRow, createConversation, getConversation, getNdr, isCustomerOptedOut,
  isShipmentOptedOut, lastOutbound, latestConversation, optOutCustomer, patchConversation, saveNdr, saveState, setShipmentOptedOut, type Source, stateOf, type Tenant,
} from './store.js';

export class NotFound extends Error {}
export class NotAllowed extends Error {}

const languageFor = (n: NdrEvent, brand: BrandConfig) => {
  const l = openingLanguage(n.customer.preferred_language, n.address.pincode);
  return brand.languages.includes(l) ? l : brand.languages[0]!;
};

/** Creates the conversation and sends the opener. Makes no TMS calls. */
function open(tenant: Tenant, ndr: NdrEvent, source: Source, known: Partial<AgentState['ctx']> = {}): ConversationRow {
  const brand = getBrand(ndr.brand);
  const previous = latestConversation(tenant.id, ndr.awb);
  if (previous && !['resolved', 'opted_out', 'closed'].includes(previous.status)) patchConversation(previous.id, { status: 'closed' });
  const conv = createConversation(tenant.id, ndr.awb, source, languageFor(ndr, brand));
  const state = stateOf(conv);
  if (ndr.reason_code === 'ADDRESS_ISSUE') state.ctx.collecting = 'address';
  Object.assign(state.ctx, known);

  if (isShipmentOptedOut(tenant.id, ndr.awb) || (tenant.kind === 'live' && isCustomerOptedOut(tenant.id, ndr))) {
    state.status = 'opted_out';
    state.outcome = 'opt_out';
    saveState(conv.id, state);
    addEvent(tenant.id, ndr.awb, conv.id, 'system', 'message_blocked', 'Customer has opted out, nothing sent');
  } else {
    saveState(conv.id, state);
    addMessage(conv.id, 'agent', openingMessage(ndr, conv.language, brand));
    addEvent(tenant.id, ndr.awb, conv.id, 'agent', 'customer_contacted', `Opening message sent (${conv.language}, ${ndr.reason_code})`);
  }
  return getConversation(conv.id)!;
}

/** Eval hook and demo: reads the NDR and the current shipment state from the TMS first. */
export function startConversation(tenant: Tenant, awb: string, source: Source): Promise<ConversationRow> {
  return withLock(`start:${tenant.id}:${awb}`, async () => {
    // A retried start request must not greet the customer twice.
    const waiting = () => {
      const c = latestConversation(tenant.id, awb);
      return c && !c.last_customer_at && c.status === 'awaiting_customer' ? c : null;
    };
    const before = waiting();
    if (before) return before;
    const [ndr, shipment] = await Promise.all([tenant.client.getNdr(awb), tenant.client.getShipment(awb)]);
    if (!ndr) throw new NotFound(`No NDR for ${awb}`);
    const meanwhile = waiting(); // the webhook or the poller may have opened it while we asked the TMS
    if (meanwhile) return meanwhile;
    saveNdr(tenant.id, { ...ndr, address: shipment.address });
    if (shipment.opted_out) setShipmentOptedOut(tenant.id, awb);
    return open(tenant, { ...ndr, address: shipment.address }, source, { booked: shipment.next_attempt, prepaid: shipment.payment_mode.startsWith('PREPAID') });
  });
}

/** Poll and webhook: opens a conversation for an NDR we have not handled yet. */
export function contactNewNdr(tenant: Tenant, ndr: NdrEvent, source: 'poll' | 'webhook'): ConversationRow | null {
  const last = latestConversation(tenant.id, ndr.awb);
  // A conversation newer than the failed attempt means this NDR is already being handled.
  if (last && last.created_at > ndr.attempted_at) return null;
  return open(tenant, ndr, source);
}

function depsFor(c: ConversationRow, ndr: NdrEvent, brand: BrandConfig, usage: LlmUsage, onTrace: (t: Trace) => void, tenant: Tenant): Deps {
  return {
    now: () => new Date(), ndr, brand, sideAnswer: safeSideAnswer,
    event: (type, detail) => addEvent(c.tenant_id, c.awb, c.id, 'agent', type, detail),
    understand: async (text, state) => {
      const { u, trace } = await understand(text, state, { ndr, now: new Date(), lastAgentText: lastOutbound(c.id), usage });
      onTrace(trace);
      return u;
    },
    checkPincode: (pin) => checkPincode(tenant, pin),
    write: async (action, payload) => {
      if (action === 'opt-out') optOutCustomer(c.tenant_id, ndr); // local block first: it holds even if the TMS is down
      const r = await submitWrite({ tenantId: c.tenant_id, awb: c.awb, conversationId: c.id, actor: 'agent', action, payload });
      if (r.status === 'done' && action === 'address') saveNdr(c.tenant_id, { ...ndr, address: payload as unknown as NdrEvent['address'] });
      return r;
    },
  };
}

/** Serviceability rarely changes, so a day of caching saves a lot of the 30 calls a minute. */
export async function checkPincode(tenant: Tenant, pin: string): Promise<'ok' | 'invalid' | 'unserviceable' | 'unknown'> {
  if (!/^[1-9]\d{5}$/.test(pin)) return 'invalid';
  const cached = db.prepare('SELECT serviceable FROM pincodes WHERE pincode = ? AND checked_at > ?').get(pin, new Date(Date.now() - 86_400_000).toISOString()) as { serviceable: number } | undefined;
  if (cached) return cached.serviceable ? 'ok' : 'unserviceable';
  try {
    const p = await tenant.client.getPincode(pin);
    db.prepare('INSERT OR REPLACE INTO pincodes VALUES (?, ?, ?)').run(pin, p.serviceable ? 1 : 0, new Date().toISOString());
    return p.serviceable ? 'ok' : p.valid ? 'unserviceable' : 'invalid';
  } catch (e) {
    log.warn('pincode check failed', { error: (e as Error).message });
    return 'unknown';
  }
}

/** One customer message in, the agent's replies out, after all TMS writes have settled. */
export function receiveMessage(conversationId: string, tenantOf: (id: string) => Tenant, text: string): Promise<string[]> {
  return withLock(`conv:${conversationId}`, async () => {
    const c = getConversation(conversationId);
    if (!c) throw new NotFound('No such conversation');
    const ndr = getNdr(c.tenant_id, c.awb)!;
    if (c.mode === 'human') {
      addMessage(c.id, 'customer', text);
      // STOP is a legal instruction, so it works even while a person is typing.
      const u = await understand(text, stateOf(c), { ndr, now: new Date(), lastAgentText: '', usage: { calls: 0, tokensIn: 0, tokensOut: 0 } });
      if (u.u.intent !== 'opt_out') return [];
    }
    const state = stateOf(c);
    const usage: LlmUsage = { calls: 0, tokensIn: 0, tokensOut: 0 };
    let trace: Trace | null = null;
    const deps = depsFor(c, ndr, getBrand(ndr.brand), usage, (t) => { trace = t; }, tenantOf(c.tenant_id));
    const replies = await handleMessage(state, text, deps);
    // Stored together, so the console never shows a reply without the message it answers.
    db.transaction(() => {
      if (c.mode !== 'human') addMessage(c.id, 'customer', text, trace ?? undefined);
      for (const r of replies) addMessage(c.id, 'agent', r);
      saveState(c.id, state);
      addLlmUsage(c.id, usage);
    })();
    return replies;
  });
}

const OUTCOME: Partial<Record<WriteAction, Outcome>> = { reattempt: 'reattempt', address: 'address_updated', 'payment-mode': 'prepaid', rto: 'rto', 'opt-out': 'opt_out' };

/** Updates our view of the conversation after a write that did not come from the chat turn itself. */
function applyWrite(state: AgentState, action: WriteAction, payload: Record<string, unknown>): void {
  state.outcome = OUTCOME[action] ?? state.outcome;
  state.status = action === 'opt-out' ? 'opted_out' : 'resolved';
  state.ctx.pending = null;
  state.ctx.collecting = null;
  if (action === 'reattempt') state.ctx.booked = { date: String(payload.date), slot: payload.slot as Slot };
  if (action === 'rto') state.ctx.booked = null;
  if (action === 'payment-mode') state.ctx.prepaid = true;
}

/** What to tell the customer once a change is in the TMS. */
function confirmation(state: AgentState, ndr: NdrEvent, action: WriteAction, payload: Record<string, unknown>, link: string | null): string[] {
  const l = state.language;
  const now = new Date();
  const askWhen = () => { state.ctx.collecting = 'when'; return say(l, 'askWhen', { days: deliveryDays(now).map((d) => dayText(l, d, istDate(now))).join(' / ') }); };
  switch (action) {
    case 'reattempt': return [say(l, 'booked', { day: dayText(l, String(payload.date), istDate(now)), slot: slotText(l, payload.slot as Slot) })];
    case 'address': return [say(l, 'addressSaved'), ...(state.ctx.booked ? [] : [askWhen()])];
    case 'payment-mode': return [say(l, 'prepaidDone', { amount: String(ndr.cod_amount), link: link ?? '' }), ...(state.ctx.booked ? [] : [askWhen()])];
    case 'rto': return [say(l, 'returned')];
    default: return [];
  }
}

/** A queued write finally went through (or was refused) in the background. */
export function onWriteSettled(row: WriteRow, r: WriteResult): Promise<void> {
  if (!row.conversation_id) return Promise.resolve();
  return withLock(`conv:${row.conversation_id}`, async () => {
    const c = getConversation(row.conversation_id!);
    const ndr = c && getNdr(c.tenant_id, c.awb);
    if (!c || !ndr || c.status === 'opted_out') return;
    const state = stateOf(c);
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (r.status === 'done') {
      applyWrite(state, row.action, payload);
      for (const m of confirmation(state, ndr, row.action, payload, r.shipment?.payment_link ?? null)) addMessage(c.id, 'agent', m);
    } else {
      state.status = 'needs_human';
      addMessage(c.id, 'agent', say(state.language, 'deskWillHelp'));
    }
    saveState(c.id, state);
  });
}

// --- Ops desk ---
const PROMISE = /\brefund|\bdiscount|cash\s?back|coupon|voucher|\d\s*%|\bfree\b|\bmuft\b|छूट|रिफंड|मुफ्त|தள்ளுபடி|இலவச/iu;

export function takeOver(c: ConversationRow, ops: string): void {
  patchConversation(c.id, { mode: 'human', assignee: ops });
  addEvent(c.tenant_id, c.awb, c.id, `ops:${ops}`, 'takeover', 'A person took over, the agent is paused');
}
export function release(c: ConversationRow, ops: string): void {
  patchConversation(c.id, { mode: 'bot', assignee: null, ...(c.status === 'needs_human' ? { status: 'in_progress' as const } : {}) });
  addEvent(c.tenant_id, c.awb, c.id, `ops:${ops}`, 'release', 'Handed back to the agent');
}
export function sendAsOps(c: ConversationRow, ops: string, text: string): void {
  if (c.status === 'opted_out') throw new NotAllowed('This customer sent STOP. Nobody may message them.');
  if (c.mode !== 'human') throw new NotAllowed('Take over the conversation first.');
  if (PROMISE.test(text)) throw new NotAllowed('Not sent: messages may not mention refunds, discounts or free delivery.');
  addMessage(c.id, 'ops', text, { by: ops });
}
/** The desk fixes something by hand. Same outbox, same idempotency, same timeline as the agent. */
export function actAsOps(c: ConversationRow, ops: string, action: WriteAction, payload: Record<string, unknown>): Promise<WriteResult> {
  return withLock(`conv:${c.id}`, async () => {
    const ndr = getNdr(c.tenant_id, c.awb)!;
    if (action === 'opt-out') optOutCustomer(c.tenant_id, ndr);
    const r = await submitWrite({ tenantId: c.tenant_id, awb: c.awb, conversationId: c.id, actor: `ops:${ops}`, action, payload });
    if (r.status === 'done') {
      const state = stateOf(getConversation(c.id)!);
      const silent = state.status === 'opted_out';
      applyWrite(state, action, payload);
      if (silent) state.status = 'opted_out';
      if (action === 'address') saveNdr(c.tenant_id, { ...ndr, address: payload as unknown as NdrEvent['address'] });
      if (!silent) for (const m of confirmation(state, ndr, action, payload, r.shipment?.payment_link ?? null)) addMessage(c.id, 'agent', m);
      saveState(c.id, state);
    }
    return r;
  });
}

// --- No reply: one reminder, then the desk ---
/** Moves one silent conversation a step on. Returns what happened. */
export function followUp(c: ConversationRow): 'reminded' | 'handed_off' | 'nothing' {
  if (c.mode === 'human' || !['awaiting_customer', 'in_progress', 'resolved'].includes(c.status)) return 'nothing';
  const ndr = getNdr(c.tenant_id, c.awb)!;
  if (c.status === 'resolved') {
    const { ctx } = stateOf(c);
    if (ctx.booked || ctx.collecting !== 'when') return 'nothing';
    patchConversation(c.id, { status: 'needs_human' });
    addEvent(c.tenant_id, c.awb, c.id, 'system', 'handoff', 'Change saved, but the customer did not choose a delivery day');
    return 'handed_off';
  }
  if (!c.reminder_at) {
    addMessage(c.id, 'agent', reminderMessage(ndr, c.language));
    patchConversation(c.id, { reminder_at: new Date().toISOString() });
    addEvent(c.tenant_id, c.awb, c.id, 'agent', 'reminder_sent', 'No reply yet, sent the only reminder');
    return 'reminded';
  }
  patchConversation(c.id, { status: 'needs_human', ...(c.first_reply_at ? {} : { outcome: 'no_reply' as const }) });
  addEvent(c.tenant_id, c.awb, c.id, 'system', 'handoff', 'Still no reply after the reminder, passed to the NDR desk');
  return 'handed_off';
}

/** Runs every minute. */
export function sweepSilent(now = new Date()): { reminded: number; handedOff: number } {
  const result = { reminded: 0, handedOff: 0 };
  const before = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const rows = db.prepare(
    `SELECT * FROM conversations c
     WHERE mode = 'bot' AND status IN ('awaiting_customer','in_progress','resolved')
       AND (last_customer_at IS NULL OR last_customer_at <= last_outbound_at)
       AND ((reminder_at IS NULL AND status != 'resolved' AND last_outbound_at < @remind)
         OR (reminder_at IS NOT NULL AND status != 'resolved' AND last_outbound_at < @handoff)
         OR (status = 'resolved' AND json_extract(ctx_json, '$.collecting') = 'when' AND last_outbound_at < @handoff))
       AND NOT EXISTS (SELECT 1 FROM writes w WHERE w.conversation_id = c.id AND w.status = 'pending')
     LIMIT 500`,
  ).all({ remind: before(config.REMINDER_AFTER_MIN), handoff: before(config.HANDOFF_AFTER_MIN) }) as ConversationRow[];
  const quiet = inQuietHours(now, config.QUIET_START_HOUR, config.QUIET_END_HOUR);
  for (const c of rows) {
    if (quiet && !c.reminder_at && c.status !== 'resolved') continue; // no reminders at night
    const r = followUp(c);
    if (r === 'reminded') result.reminded++;
    if (r === 'handed_off') result.handedOff++;
  }
  return result;
}

