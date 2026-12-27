import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyCtx } from '../src/agent/engine.js';
import { safeSideAnswer } from '../src/agent/llm.js';
import { allTemplates } from '../src/agent/replies.js';
import { understand } from '../src/agent/understanding.js';
import { config } from '../src/config.js';
import { maskPii } from '../src/lib/pii.js';
import type { NdrEvent } from '../src/tms/types.js';

describe('PII masking', () => {
  it.each([
    ['My number is 98765 43210 call me', /98765|43210/],
    ['call +91-9876543210', /9876543210/],
    ['Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038', /302|Shanti|SBI|560038/],
    ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, SBI ATM के पास, पिनकोड 400021', /Plot|Shivaji|400021/],
    ['முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020', /B-17|Green|Hanuman|600020/],
    ['மொபைல் ९८७६५४३२१०', /9876543210|९८७/],
    ['Kavya here, mail me at kavya.s@gmail.com', /Kavya|gmail/i],
    ['pay from kavya@okhdfc', /okhdfc/],
    ['I still live at 108, Civil Lines only', /Civil/],
  ])('%s', (text, leak) => {
    expect(maskPii(text, { name: 'Kavya Sharma', line1: '108, Civil Lines' })).not.toMatch(leak);
  });
  it('keeps what the LLM needs', () => {
    expect(maskPii('kal shaam 6 baje aana, 30 Dec bhi chalega')).toBe('kal shaam 6 baje aana, 30 Dec bhi chalega');
  });
});

describe('no promises', () => {
  it('no template mentions a refund, a discount or anything free', () => {
    for (const t of allTemplates()) expect(t).not.toMatch(/refund|discount|cash\s?back|coupon|\bfree\b|muft|छूट|रिफंड|मुफ्त|தள்ளுபடி|இலவச/i);
  });
  it.each(['Sure, you get a refund', 'I will give 10% off', 'Delivery is free', 'छूट मिलेगी', 'தள்ளுபடி தருகிறோம்', 'Visit http://x.y', 'Call 9876543210', 'Hi [NAME]', 'We will deliver on 30 December', 'Hum kal shaam ko aayenge'])('blocks LLM text: %s', (t) => {
    expect(safeSideAnswer(t)).toBeNull();
  });
  it('lets a harmless answer through', () => expect(safeSideAnswer('I am not sure who won, but I can help with your delivery!')).not.toBeNull());
});

describe('LLM request', () => {
  const ndr: NdrEvent = {
    ndr_id: 'N', awb: 'A', brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: '', attempt_no: 1, attempted_at: '', payment_mode: 'COD', cod_amount: 499,
    customer: { name: 'Kavya Sharma', phone: '9167021521', preferred_language: null }, address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, items: [{ sku: 'S', name: 'Kurta', qty: 1 }],
  };
  afterEach(() => { vi.unstubAllGlobals(); config.OPENAI_API_KEY = ''; });
  const run = (text: string) => understand(text, { language: 'en', status: 'in_progress', outcome: null, ctx: emptyCtx() }, { ndr, now: new Date(), lastAgentText: 'Hi Kavya, about your order', usage: { calls: 0, tokensIn: 0, tokensOut: 0 } });
  const unsure = 'My husband Rahul 9876543210 will possibly be around at some point I suppose, Kavya';

  it('contains no name, phone or address', async () => {
    config.OPENAI_API_KEY = 'k';
    let sent = '';
    vi.stubGlobal('fetch', async (_u: string, o: { body: string }) => { sent = o.body; return new Response('{}', { status: 500 }); });
    await run(unsure);
    expect(sent).toContain('[PHONE]');
    expect(sent).not.toMatch(/9876543210|9167021521|Kavya|Civil Lines|400013/);
  });
  it('falls back to rules when the LLM fails or returns nonsense', async () => {
    config.OPENAI_API_KEY = 'k';
    for (const r of [new Response('{}', { status: 500 }), new Response('{"choices":[{"message":{"content":"not json"}}]}')]) {
      vi.stubGlobal('fetch', async () => r);
      expect((await run(unsure)).u.source).toBe('rules');
    }
  });
  it('drops a past date and a yes to no question', async () => {
    config.OPENAI_API_KEY = 'k';
    const content = JSON.stringify({ intent: 'reschedule', answer: 'yes', date: '2020-01-04', slot: 'morning', asks_discount: false, not_ordered: false, question: null, language: 'en', side_answer: null });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content } }] })));
    expect((await run(unsure)).u).toMatchObject({ source: 'llm', date: null, answer: null, slot: 'morning' });
  });
  it('STOP never waits for the LLM', async () => {
    config.OPENAI_API_KEY = 'k';
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect((await run('STOP')).u.intent).toBe('opt_out');
    expect(f).not.toHaveBeenCalled();
  });
});
