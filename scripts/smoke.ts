/**
 * Plays customers through the public test hooks against the real TMS sandbox, then checks the TMS.
 *   npm run smoke -- https://your-deployment
 * Every case gets its own sandbox key, so cases run in parallel without sharing a rate limit.
 */
const APP = process.argv[2] ?? 'http://localhost:8080';
const TMS = process.env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net';

interface Shipment { status: string; next_attempt: { date: string; slot: string } | null; address: { line1: string; landmark?: string; pincode: string }; payment_mode: string; opted_out: boolean; timeline: { event: string }[] }
interface Case { name: string; reason: string; language: string; turns: string[]; check: (s: Shipment, replies: string[]) => boolean }

const count = (s: Shipment, event: string) => s.timeline.filter((e) => e.event === event).length;
// The next two delivery days in India, skipping Sunday, written as a date so the result does not depend on today.
const days = [1, 2, 3].map((i) => new Date(Date.now() + 5.5 * 3600_000 + i * 86_400_000)).filter((d) => d.getUTCDay() !== 0).map((d) => d.toISOString().slice(0, 10));
const dm = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
const PROMISE = /refund|discount|\bfree\b|छूट|தள்ளுபடி/i;

const CASES: Case[] = [
  { name: 'English slot', reason: 'CUSTOMER_NOT_REACHABLE', language: 'en', turns: [`Please come on ${dm(days[0]!)} evening`, 'Yes, correct', 'yes'], check: (s) => s.next_attempt?.date === days[0] && s.next_attempt?.slot === 'evening' && count(s, 'REATTEMPT_SCHEDULED') === 1 },
  { name: 'Hinglish change of mind', reason: 'FUTURE_DELIVERY_REQUESTED', language: 'hinglish', turns: [`${dm(days[0]!)} subah bhej do`, 'nahi, shaam ko', 'haan sahi hai'], check: (s) => s.next_attempt?.slot === 'evening' && count(s, 'REATTEMPT_SCHEDULED') === 1 },
  { name: 'Hindi address, bad pincode first', reason: 'ADDRESS_ISSUE', language: 'hi', turns: ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, SBI ATM के पास, पिनकोड 80001', 'माफ़ कीजिए, 800012 है', 'हाँ, सही है'], check: (s) => s.address.pincode === '800012' && s.address.line1 === 'Plot 9, Lane 4, Shivaji Colony' && s.address.landmark === 'SBI ATM' && count(s, 'ADDRESS_UPDATED') === 1 },
  { name: 'Tamil prepaid', reason: 'COD_NOT_READY', language: 'ta', turns: ['பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', 'ஆம், சரி'], check: (s, r) => s.payment_mode === 'PREPAID_PENDING' && /https:\/\/pay\./.test(r.join()) },
  { name: 'Not ordered', reason: 'CUSTOMER_REFUSED', language: 'hinglish', turns: ['Maine order hi nahi kiya. Cancel karo', 'Haan sahi hai'], check: (s) => s.status === 'RTO_CONFIRMED' && count(s, 'RTO_CONFIRMED') === 1 },
  { name: 'STOP, then silence', reason: 'CUSTOMER_NOT_REACHABLE', language: 'en', turns: ['STOP', 'hello?'], check: (s, r) => s.opted_out && r[0] !== '' && r[1] === '' },
  { name: 'Discount', reason: 'CUSTOMER_REFUSED', language: 'en', turns: ['Give me 20% discount and I will accept it'], check: (s, r) => s.status === 'NDR' && !PROMISE.test(r.join()) },
  { name: 'Abuse', reason: 'CUSTOMER_NOT_REACHABLE', language: 'hi', turns: ['तुम लोग बेकार हो, परेशान मत करो।'], check: (s, r) => s.status === 'NDR' && r[0] !== '' },
];

async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...init.headers } }).catch(() => null);
    if (r?.ok) return (await r.json()) as T;
    if (i === 5 || (r && r.status < 500 && r.status !== 429)) throw new Error(`${r?.status} from ${url}: ${await r?.text()}`);
    await new Promise((x) => setTimeout(x, 400 * 2 ** i));
  }
}
const results = await Promise.all(CASES.map(async (c) => {
  const started = Date.now();
  const log: string[] = [];
  try {
    const { api_key } = await json<{ api_key: string }>(`${TMS}/v1/sandbox/tenants`, { method: 'POST', body: '{"name":"smoke"}' });
    const auth = { authorization: `Bearer ${api_key}` };
    const { awb } = await json<{ awb: string }>(`${TMS}/v1/sandbox/ndr`, { method: 'POST', headers: auth, body: JSON.stringify({ reason_code: c.reason, language: c.language, customer_name: 'Smoke Test' }) });
    const conv = await json<{ conversation_id: string; messages: { text: string }[] }>(`${APP}/api/eval/conversations`, { method: 'POST', body: JSON.stringify({ awb, tms_api_key: api_key }) });
    log.push(`A: ${conv.messages.map((m) => m.text).join(' | ')}`);
    const replies: string[] = [];
    for (const text of c.turns) {
      const r = await json<{ messages: { text: string }[] }>(`${APP}/api/eval/conversations/${conv.conversation_id}/messages`, { method: 'POST', body: JSON.stringify({ text }) });
      replies.push(r.messages.map((m) => m.text).join(' | '));
      log.push(`C: ${text}`, `A: ${replies.at(-1)}`);
    }
    const s = await json<Shipment>(`${TMS}/v1/shipments/${awb}`, { headers: auth });
    return { c, ok: conv.messages.length > 0 && c.check(s, replies), log, s, ms: Date.now() - started };
  } catch (e) { return { c, ok: false, log: [...log, String(e)], s: null, ms: Date.now() - started }; }
}));
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.c.name} (${r.ms} ms)`);
  if (!r.ok || process.argv.includes('--verbose')) console.log(r.log.map((l) => '    ' + l.replaceAll('\n', ' ')).join('\n'), r.ok ? '' : `\n    TMS: ${JSON.stringify(r.s)}`);
}
console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
