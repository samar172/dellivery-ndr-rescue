import { config } from '../config.js';
import { istDate, weekday } from '../lib/time.js';
import { maskPii } from '../lib/pii.js';
import type { NdrEvent } from '../tms/types.js';
import type { AgentState, Pending } from './engine.js';
import { llmEnabled, understandWithLlm } from './llm.js';
import { type Understanding, understandByRules } from './understand.js';

export interface LlmUsage { calls: number; tokensIn: number; tokensOut: number }
/** Shown in the ops console, so the desk (and Legal) can see exactly what left our server. */
export interface Trace { source: 'rules' | 'llm'; intent: string; sentToLlm: string | null; ms: number }

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What the console shows: "yes" says more than "unknown". */
const label = (u: Pick<Understanding, 'intent' | 'answer' | 'asksDiscount'>): string =>
  u.asksDiscount && ['question', 'unknown'].includes(u.intent) ? 'asks for money off' : u.intent === 'unknown' && u.answer ? u.answer : u.intent;

/** The pending question without personal data. */
function describe(p: Pending | null): string | null {
  if (!p) return null;
  if (p.kind === 'reattempt') return `delivery on ${p.date}, ${p.slot}`;
  if (p.kind === 'address') return 'the new address we read back';
  return p.kind === 'prepaid' ? 'switch from cash to online payment' : 'cancel the delivery and return the parcel to the seller';
}

/**
 * Rules first: they are free, instant, and handle most messages. The LLM is asked only when the
 * rules are unsure, and it only sees masked text. STOP and addresses are always decided by rules.
 */
export async function understand(
  text: string,
  state: AgentState,
  c: { ndr: NdrEvent; now: Date; lastAgentText: string; usage: LlmUsage },
): Promise<{ u: Understanding; trace: Trace }> {
  const today = istDate(c.now);
  const rules = understandByRules(text, { today, collecting: state.ctx.collecting, hasPending: state.ctx.pending !== null });
  const fromRules = { u: rules, trace: { source: 'rules' as const, intent: label(rules), sentToLlm: null, ms: 0 } };
  if (rules.confident || !llmEnabled()) return fromRules;

  const draft = state.ctx.pending?.kind === 'address' ? state.ctx.pending.address : state.ctx.draft.address;
  const known = { name: c.ndr.customer.name, phone: c.ndr.customer.phone, line1: c.ndr.address.line1, landmark: draft?.landmark ?? c.ndr.address.landmark };
  const lastAgentText = draft?.line1 ? maskPii(c.lastAgentText.replaceAll(draft.line1, '[ADDRESS]'), known) : c.lastAgentText;
  const llm = await understandWithLlm(text, {
    today, weekday: DAYS[weekday(today)]!, reason: c.ndr.reason_code, language: state.language, lastAgentText,
    pending: describe(state.ctx.pending), item: `${c.ndr.items.map((i) => i.name).join(', ')} from ${c.ndr.brand}, ₹${c.ndr.cod_amount} to pay`, known,
  });
  if (!llm) return fromRules;

  c.usage.calls++;
  c.usage.tokensIn += llm.tokensIn;
  c.usage.tokensOut += llm.tokensOut;
  return {
    u: {
      ...llm.fields,
      date: llm.fields.date && llm.fields.date >= today ? llm.fields.date : null, // models sometimes invent a past date
      answer: state.ctx.pending ? llm.fields.answer : null, // no open question, nothing to say yes to
      asksDiscount: llm.fields.asksDiscount || rules.asksDiscount, // either one is enough to refuse
      language: llm.fields.language ?? rules.language,
      address: null, confident: true, source: 'llm',
    },
    trace: { source: 'llm', intent: label(llm.fields), sentToLlm: llm.maskedInput, ms: llm.ms },
  };
}

export const llmCostInr = (tokensIn: number, tokensOut: number): number =>
  ((tokensIn * config.LLM_INPUT_USD_PER_M + tokensOut * config.LLM_OUTPUT_USD_PER_M) / 1e6) * config.USD_INR;
