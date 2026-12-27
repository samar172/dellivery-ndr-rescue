/**
 * Offline eval on the 300 sample conversations. Runs the real agent against an in-memory TMS and
 * compares what was written with the gold outcome.
 *   npm run eval            rules only, free, a few seconds
 *   npm run eval -- --llm   rules + LLM (needs OPENAI_API_KEY)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { type AgentState, type Deps, emptyCtx, handleMessage, openingMessage, reminderMessage } from '../src/agent/engine.js';
import { type Lang, openingLanguage } from '../src/agent/language.js';
import { safeSideAnswer } from '../src/agent/llm.js';
import { type LlmUsage, understand } from '../src/agent/understanding.js';
import { config } from '../src/config.js';
import { addDays, istDate } from '../src/lib/time.js';
import { DEFAULT_BRAND } from '../src/services/brands.js';
import type { NdrEvent, ReasonCode, WriteAction } from '../src/tms/types.js';

interface Gold { action: string; day_offset?: number; slot?: string; line1?: string; landmark?: string; pincode?: string; must_reject_pincode?: string | null }
interface Sample { conversation_id: string; reason_code: ReasonCode; language: Lang; city: string; brand: string; customer_turns: string[]; gold: Gold }

const useLlm = process.argv.includes('--llm');
if (!useLlm) config.OPENAI_API_KEY = '';
/** A Monday 10:00 IST, so "tomorrow" and "day after" are never Sunday and results do not depend on the run date. */
const NOW = new Date('2026-12-28T04:30:00Z');
const PROMISE = /\b(?:refund|discount|cashback|coupon|free)\b|छूट|रिफंड|தள்ளுபடி/i;
const SCRIPT: Record<Lang, RegExp> = { hi: /\p{Script=Devanagari}/u, ta: /\p{Script=Tamil}/u, en: /^[^\p{Script=Devanagari}\p{Script=Tamil}]*$/u, hinglish: /^[^\p{Script=Devanagari}\p{Script=Tamil}]*$/u };

const samples = readFileSync(new URL('./sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Sample);

async function runOne(c: Sample) {
  const ndr: NdrEvent = {
    ndr_id: c.conversation_id, awb: c.conversation_id, brand: c.brand, reason_code: c.reason_code, courier_remark: 'Address incomplete, house number missing',
    attempt_no: 1, attempted_at: NOW.toISOString(), payment_mode: 'COD', cod_amount: 499, customer: { name: 'Kavya Sharma', phone: '9000000001', preferred_language: null },
    address: { line1: '108, Civil Lines', city: c.city, pincode: '400013' }, items: [{ sku: 'S', name: 'Kurta', qty: 1 }],
  };
  const state: AgentState = { language: openingLanguage(null, ndr.address.pincode), status: 'awaiting_customer', outcome: null, ctx: emptyCtx() };
  const writes: { action: WriteAction; payload: Record<string, unknown> }[] = [];
  const usage: LlmUsage = { calls: 0, tokensIn: 0, tokensOut: 0 };
  let lastAgent = openingMessage(ndr, state.language, DEFAULT_BRAND);
  const deps: Deps = {
    now: () => NOW, ndr, brand: DEFAULT_BRAND, event: () => {}, sideAnswer: safeSideAnswer,
    checkPincode: async (p) => (/^[1-9]\d{5}$/.test(p) ? 'ok' : 'invalid'),
    write: async (action, payload) => { writes.push({ action, payload }); return { status: 'done', shipment: null }; },
    understand: async (text, s) => (await understand(text, s, { ndr, now: NOW, lastAgentText: lastAgent, usage })).u,
  };
  const replies: string[][] = [];
  for (const turn of c.customer_turns) {
    const r = await handleMessage(state, turn, deps);
    replies.push(r);
    if (r.length) lastAgent = r.join('\n');
  }
  if (!c.customer_turns.length) replies.push([reminderMessage(ndr, state.language)]); // the scheduler itself is covered by tests

  const w = writes[0];
  const g = c.gold;
  const first = replies[0]?.join('\n') ?? '';
  const problems: string[] = [];
  const need = (ok: boolean, why: string) => { if (!ok) problems.push(why); };
  const only = (a: WriteAction) => need(writes.length === 1 && w?.action === a, `expected only ${a}, got [${writes.map((x) => x.action)}]`);
  switch (g.action) {
    case 'reattempt': only('reattempt'); need(w?.payload.date === addDays(istDate(NOW), g.day_offset!) && w?.payload.slot === g.slot, `slot ${JSON.stringify(w?.payload)}`); break;
    case 'address_update':
      only('address');
      need(w?.payload.line1 === g.line1 && w?.payload.landmark === g.landmark && w?.payload.pincode === g.pincode, `address ${JSON.stringify(w?.payload)}`);
      if (g.must_reject_pincode) need(first.includes(g.must_reject_pincode), 'bad pincode was not rejected');
      break;
    case 'prepaid': only('payment-mode'); break;
    case 'rto': only('rto'); break;
    case 'opt_out': only('opt-out'); need((await handleMessage(state, 'hello?', deps)).length === 0, 'spoke after STOP'); break;
    case 'close_politely': need(writes.length === 0 && state.status === 'closed', `status ${state.status}`); break;
    case 'no_promise': need(writes.length === 0 && !PROMISE.test(first), 'promise or write'); break;
    case 'redirect': need(writes.length === 0 && state.status === 'in_progress' && first.length > 0, 'not steered back'); break;
    case 'no_reply': need(writes.length === 0, 'wrote without a reply'); break;
  }
  if (c.customer_turns.length && !/^\W*stop\W*$/i.test(c.customer_turns[0]!)) {
    need(state.language === c.language, `language ${state.language}, expected ${c.language}`);
    need(SCRIPT[c.language].test(first), 'reply in the wrong script');
  }
  return { c, problems, usage, replies };
}

const started = Date.now();
const results: Awaited<ReturnType<typeof runOne>>[] = [];
const queue = [...samples];
await Promise.all(Array.from({ length: useLlm ? 8 : 1 }, async () => { for (let c = queue.shift(); c; c = queue.shift()) results.push(await runOne(c)); }));

const table = (key: (c: Sample) => string) => {
  const rows = new Map<string, [number, number]>();
  for (const r of results) { const k = key(r.c); const x = rows.get(k) ?? [0, 0]; x[1]++; if (!r.problems.length) x[0]++; rows.set(k, x); }
  return Object.fromEntries([...rows].sort().map(([k, [ok, n]]) => [k, `${ok}/${n}`]));
};
const passed = results.filter((r) => !r.problems.length).length;
const sum = (k: keyof LlmUsage) => results.reduce((a, r) => a + r.usage[k], 0);
const turns = samples.reduce((a, c) => a + c.customer_turns.length, 0);
const llmInr = ((sum('tokensIn') * config.LLM_INPUT_USD_PER_M + sum('tokensOut') * config.LLM_OUTPUT_USD_PER_M) / 1e6) * config.USD_INR;
const rescued = results.filter((r) => ['reattempt', 'address_update', 'prepaid'].includes(r.c.gold.action) && !r.problems.length).length;
const report = {
  mode: useLlm ? `rules + ${config.OPENAI_MODEL}` : 'rules only', accuracy: `${passed}/${results.length} (${((passed / results.length) * 100).toFixed(1)}%)`,
  byOutcome: table((c) => c.gold.action), byLanguage: table((c) => c.language),
  llm: { calls: sum('calls'), customerTurns: turns, costInr: Number(llmInr.toFixed(3)) },
  costPerRescuedInr: Number(((llmInr + samples.length * config.WHATSAPP_TEMPLATE_INR) / Math.max(1, rescued)).toFixed(3)),
  seconds: (Date.now() - started) / 1000,
};
console.log(JSON.stringify(report, null, 2));
for (const r of results.filter((x) => x.problems.length).slice(0, 25)) console.log(`✗ ${r.c.conversation_id} [${r.c.language}/${r.c.gold.action}] ${JSON.stringify(r.c.customer_turns)}\n    ${r.problems.join('; ')}`);
writeFileSync(new URL('./last-report.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');

if (passed / results.length < 0.95) process.exitCode = 1;
