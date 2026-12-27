import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { db } from '../src/db.js';
import { deliveryDays } from '../src/agent/engine.js';
import { TmsClient, TmsUnavailable } from '../src/tms/client.js';
import { RateLimiter } from '../src/tms/rateLimiter.js';
import { FakeTms } from './fakeTms.js';

config.EVAL_HOOKS = true;
const { createApp } = await import('../src/app.js');
const { clientOptions, tenantForKey, getConversation, latestConversation, getMessages } = await import('../src/services/store.js');
const { retryPendingWrites } = await import('../src/services/outbox.js');
const { contactNewNdr, onWriteSettled, sweepSilent } = await import('../src/services/conversations.js');
const { Poller } = await import('../src/services/poller.js');

const tms = new FakeTms();
let app: Server;
let base = '';
let n = 0;
const key = () => `key-${++n}`; // a fresh tenant per test: own rate limit, own data

beforeAll(async () => {
  await tms.start();
  Object.assign(clientOptions, { baseUrl: tms.url, baseBackoffMs: 2, timeoutMs: 1000, deadlineMs: 4000 });
  await new Promise<void>((r) => { app = createApp().listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(async () => { app.close(); await tms.stop(); });
beforeEach(() => { tms.chaos = {}; tms.down = false; tms.delay = 0; tms.limit = Infinity; tms.requests = []; });

const post = async (path: string, body: unknown, cookie = '') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', body: (await r.json()) as any };
};
const start = async (awb: string, k: string) => (await post('/api/eval/conversations', { awb, tms_api_key: k })).body as { conversation_id: string; messages: { text: string }[] };
const send = async (id: string, text: string) => ((await post(`/api/eval/conversations/${id}/messages`, { text })).body.messages as { text: string }[]).map((m) => m.text).join('\n');
const open = () => deliveryDays(new Date(), 'evening');
const say = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))} evening`;

describe('TMS client', () => {
  it('waits for Retry-After on 429 and then succeeds', async () => {
    tms.add('RL1');
    tms.limit = 0;
    const t = Date.now();
    const s = await new TmsClient({ baseUrl: tms.url, apiKey: 'x', baseBackoffMs: 1 }).getShipment('RL1');
    expect(s.awb).toBe('RL1');
    expect(Date.now() - t).toBeGreaterThan(900);
  });
  it('gives up with TmsUnavailable when the TMS stays down', async () => {
    tms.down = true;
    await expect(new TmsClient({ baseUrl: tms.url, apiKey: 'x', baseBackoffMs: 1, maxAttempts: 3 }).getShipment('x')).rejects.toBeInstanceOf(TmsUnavailable);
    expect(tms.requests).toHaveLength(3);
  });
  it('keeps part of the window free for customers while polling', async () => {
    const l = new RateLimiter(4, 2, 300);
    await l.acquire('background');
    await l.acquire('background');
    await expect(l.acquire('background', Date.now() + 50)).rejects.toThrow();
    await l.acquire('interactive');
    await l.acquire('interactive');
    await expect(l.acquire('interactive', Date.now() + 50)).rejects.toThrow();
  });
});

describe('background reads', () => {
  it('wait for the next rate window instead of giving up like a customer request would', async () => {
    const limiter = new RateLimiter(1, 1, 400);
    const c = new TmsClient({ baseUrl: tms.url, apiKey: 'x', limiter, deadlineMs: 100, backgroundDeadlineMs: 5000 });
    await c.listNdr(1);
    await expect(c.listNdr(1)).resolves.toBeTruthy();
    await expect(c.getShipment('RL1')).rejects.toBeInstanceOf(TmsUnavailable);
  });
});

describe('eval hooks end to end', () => {
  it('books once, even if the customer says yes three times', async () => {
    tms.add('E1');
    const c = await start('E1', key());
    expect(c.messages).toHaveLength(1);
    const day = open()[0]!;
    await send(c.conversation_id, say(day));
    expect(tms.shipments.get('E1')!.applied).toEqual([]); // nothing before the yes
    await send(c.conversation_id, 'yes');
    await send(c.conversation_id, 'yes');
    await send(c.conversation_id, say(day));
    expect(tms.shipments.get('E1')!.applied).toEqual([`reattempt ${day} evening`]);
  });

  it('never double-books when the TMS loses responses and throws 500s', async () => {
    const k = Array.from({ length: 25 }, () => key());
    k.forEach((_, i) => tms.add(`C${i}`));
    tms.chaos = { error: 0.25, lose: 0.4 };
    const day = open()[0]!;
    await Promise.all(k.map(async (kk, i) => {
      const c = await start(`C${i}`, kk);
      await send(c.conversation_id, say(day));
      expect(await send(c.conversation_id, 'yes')).toMatch(/scheduled/);
    }));
    for (let i = 0; i < k.length; i++) expect(tms.shipments.get(`C${i}`)!.applied).toEqual([`reattempt ${day} evening`]);
  });

  it('uses a new key for a real change, also when going back to the first slot', async () => {
    tms.add('E2');
    const c = await start('E2', key());
    const [a, b] = open();
    for (const d of [a!, b!, a!]) { await send(c.conversation_id, say(d)); await send(c.conversation_id, 'yes'); }
    expect(tms.shipments.get('E2')!.applied).toHaveLength(3);
    expect(tms.shipments.get('E2')!.next_attempt).toEqual({ date: a, slot: 'evening' });
  });

  it('does not claim success while the TMS is down, then finishes in the background with the same key', async () => {
    tms.add('E3');
    const c = await start('E3', key());
    const day = open()[0]!;
    await send(c.conversation_id, say(day));
    tms.down = true;
    const reply = await send(c.conversation_id, 'yes');
    expect(reply).toMatch(/confirm here once it is saved/);
    tms.down = false;
    await retryPendingWrites(onWriteSettled, new Date(Date.now() + 60_000));
    expect(tms.shipments.get('E3')!.applied).toEqual([`reattempt ${day} evening`]);
    expect(new Set(tms.requests.filter((r) => r.path.endsWith('/reattempt')).map((r) => r.key)).size).toBe(1);
    expect(getMessages(c.conversation_id).at(-1)!.text).toMatch(/scheduled/);
    expect(getConversation(c.conversation_id)!.status).toBe('resolved');
  });

  it('STOP: opts out, confirms once, then stays silent, also for a new conversation', async () => {
    tms.add('E4');
    const k = key();
    const c = await start('E4', k);
    expect(await send(c.conversation_id, 'STOP')).toMatch(/not message you again/);
    expect(tms.shipments.get('E4')!.opted_out).toBe(true);
    expect(await send(c.conversation_id, 'hello?')).toBe('');
    expect((await start('E4', k)).messages).toEqual([]);
  });

  it('a retried start does not greet twice', async () => {
    tms.add('E5');
    const k = key();
    const [a, b] = await Promise.all([start('E5', k), start('E5', k)]);
    expect(a.conversation_id).toBe(b.conversation_id);
    expect(getMessages(a.conversation_id)).toHaveLength(1);
  });

  it('greets once when the webhook arrives while the demo or test hook is starting', async () => {
    const ndr = tms.add('E7');
    const k = key();
    const t = tenantForKey(k, 'eval');
    const { saveNdr } = await import('../src/services/store.js');
    tms.delay = 100;
    const starting = start('E7', k);
    while (!tms.requests.length) await new Promise((r) => setTimeout(r, 1)); // the start is now waiting for the TMS
    saveNdr(t.id, ndr);
    const fromWebhook = contactNewNdr(t, ndr, 'webhook')!;
    expect((await starting).conversation_id).toBe(fromWebhook.id);
    const { total } = db.prepare("SELECT COUNT(*) AS total FROM conversations WHERE awb = 'E7'").get() as { total: number };
    expect(total).toBe(1);
  });

  it('checks the pincode before writing the address', async () => {
    tms.add('E6', { reason_code: 'ADDRESS_ISSUE', courier_remark: 'Address incomplete, house number missing' });
    const c = await start('E6', key());
    expect(await send(c.conversation_id, 'Flat 7, Rose Villa, near City Mall, 999999')).toMatch(/do not deliver to pincode 999999/);
    await send(c.conversation_id, '560038');
    await send(c.conversation_id, 'yes');
    expect(tms.shipments.get('E6')!.address).toEqual({ line1: 'Flat 7, Rose Villa', landmark: 'City Mall', city: 'Bengaluru', pincode: '560038' });
    expect(tms.requests.filter((r) => r.path.endsWith('/address'))).toHaveLength(1);
  });

  it('answers 404 and 400 for bad input', async () => {
    expect((await post('/api/eval/conversations', { awb: 'NOPE', tms_api_key: key() })).status).toBe(404);
    expect((await post('/api/eval/conversations', {})).status).toBe(400);
    expect((await post('/api/eval/conversations/nope/messages', { text: 'hi' })).status).toBe(404);
  });
});

describe('ops desk', () => {
  it('needs a login, pauses the agent on takeover, and blocks promises', async () => {
    tms.add('O1');
    const c = await start('O1', key());
    const path = `/api/ops/conversations/${c.conversation_id}`;
    expect((await post(`${path}/takeover`, {})).status).toBe(401);
    const { cookie } = await post('/api/ops/login', { user: config.OPS_USER, password: config.OPS_PASSWORD });
    expect((await post(`${path}/messages`, { text: 'hello' }, cookie)).status).toBe(409); // not taken over yet
    await post(`${path}/takeover`, {}, cookie);
    expect(await send(c.conversation_id, 'tomorrow evening')).toBe('');
    expect((await post(`${path}/messages`, { text: 'I can give you 10% off' }, cookie)).status).toBe(409);
    expect((await post(`${path}/messages`, { text: 'Hi, this is Fatima from the desk.' }, cookie)).status).toBe(200);

    const day = open()[0]!;
    const act = { action: 'reattempt', payload: { date: day, slot: 'evening' } };
    await Promise.all([post(`${path}/actions`, act, cookie), post(`${path}/actions`, act, cookie)]); // double click
    expect(tms.shipments.get('O1')!.applied).toEqual([`reattempt ${day} evening`]);

    expect(await send(c.conversation_id, 'STOP')).toMatch(/not message you again/); // works during takeover too
    expect((await post(`${path}/messages`, { text: 'one more thing' }, cookie)).status).toBe(409);
  });
  it('rejects a forged session cookie', async () => {
    const forged = `ops_session=${Buffer.from('ops').toString('base64url')}.${Date.now() + 1e6}.AAAA`;
    expect((await post('/api/ops/simulate', { count: 1 }, forged)).status).toBe(401);
  });
});

describe('poller and reminders', () => {
  it('finds new NDRs on the last page and misses none while others close', async () => {
    tms.ndrs = [];
    for (let i = 0; i < 120; i++) tms.add(`P${i}`);
    const t = tenantForKey(key(), 'live');
    config.QUIET_START_HOUR = config.QUIET_END_HOUR = 0;
    const poller = new Poller(t);
    const list = t.client.listNdr.bind(t.client);
    // Ten early NDRs close between two page reads, which moves every later row up.
    let reads = 0;
    t.client.listNdr = async (...a) => { const r = await list(...a); if (++reads === 2) for (let i = 0; i < 10; i++) tms.shipments.get(`P${i}`)!.status = 'REATTEMPT_SCHEDULED'; return r; };
    await poller.tick();
    for (let i = 0; i < 120; i++) expect(latestConversation(t.id, `P${i}`), `P${i}`).not.toBeNull();
    tms.add('FRESH');
    await poller.tick();
    expect(latestConversation(t.id, 'FRESH')).not.toBeNull();
    const { total } = db.prepare('SELECT COUNT(*) AS total FROM conversations WHERE tenant_id = ?').get(t.id) as { total: number };
    expect(total).toBe(121); // nobody greeted twice
  });

  it('sends exactly one reminder, then hands over to the desk', async () => {
    const t = tenantForKey(key(), 'live');
    const { saveNdr } = await import('../src/services/store.js');
    const ndr = tms.add('R1');
    saveNdr(t.id, ndr);
    const c = contactNewNdr(t, ndr, 'poll')!;
    const later = (h: number) => new Date(Date.now() + h * 3600_000);
    sweepSilent(later(0.5));
    expect(getMessages(c.id)).toHaveLength(1);
    sweepSilent(later(3));
    expect(getMessages(c.id)).toHaveLength(2);
    sweepSilent(later(6));
    sweepSilent(later(30));
    expect(getMessages(c.id)).toHaveLength(2);
    expect(getConversation(c.id)).toMatchObject({ status: 'needs_human', outcome: 'no_reply' });
  });
});
