import { describe, expect, it } from 'vitest';
import { HARD_CASES, NEEDS_LLM } from '../eval/hard_cases.js';
import { type AgentState, type Deps, emptyCtx, handleMessage } from '../src/agent/engine.js';
import { understandByRules } from '../src/agent/understand.js';
import { istDate } from '../src/lib/time.js';
import { DEFAULT_BRAND } from '../src/services/brands.js';
import type { NdrEvent, ReasonCode } from '../src/tms/types.js';

const NOW = new Date('2026-12-28T06:30:00Z'); // Monday 12:00 IST

export const ndr = (reason = 'CUSTOMER_NOT_REACHABLE', remark = 'Address incomplete, house number missing'): NdrEvent => ({
  ndr_id: 'N1', awb: 'A1', brand: 'Plum', reason_code: reason as ReasonCode, courier_remark: remark, attempt_no: 1, attempted_at: NOW.toISOString(),
  payment_mode: 'COD', cod_amount: 499, customer: { name: 'Kavya Sharma', phone: '9000000001', preferred_language: null },
  address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, items: [{ sku: 'S', name: 'Kurta', qty: 1 }],
});

describe('hard cases, rules only', () => {
  it.each(HARD_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const writes: [string, Record<string, unknown>][] = [];
    const state: AgentState = { language: 'en', status: 'awaiting_customer', outcome: null, ctx: emptyCtx() };
    const deps: Deps = {
      now: () => NOW, ndr: ndr(c.reason), brand: DEFAULT_BRAND, event: () => {}, sideAnswer: () => null,
      checkPincode: async (p) => (p === '999999' ? 'unserviceable' : 'ok'),
      write: async (a, p) => { writes.push([a, p]); return { status: 'done', shipment: null }; },
      understand: async (t, s) => understandByRules(t, { today: istDate(NOW), collecting: s.ctx.collecting, hasPending: s.ctx.pending !== null }),
    };
    if (c.reason === 'ADDRESS_ISSUE') state.ctx.collecting = 'address'; // as after the real opener
    let last = '';
    const log: string[] = [];
    for (const t of c.turns) { last = (await handleMessage(state, t, deps)).join('\n'); log.push(`C: ${t}\nA: ${last}`); }
    const info = log.join('\n');
    expect(writes.map((w) => w[0]), info).toEqual(c.writes.map((w) => w[0]));
    c.writes.forEach((w, i) => { if (w[1]) expect(writes[i]![1], info).toMatchObject(w[1]); });
    if (c.lang) expect(state.language, info).toBe(c.lang);
    if (c.status) expect(state.status, info).toBe(c.status);
    if (c.says) expect(last, info).toMatch(c.says);
  });
});

it.each(NEEDS_LLM)('rules hand over to the LLM: %s', (text) => {
  expect(understandByRules(text, { today: istDate(NOW), collecting: 'when', hasPending: false }).confident).toBe(false);
});
