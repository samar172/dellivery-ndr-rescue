import { type NextFunction, type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { LANGS } from '../agent/language.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { safeEqual, sign } from '../lib/crypto.js';
import { maskPhone } from '../lib/pii.js';
import { brandSchema, listBrands, saveBrand } from '../services/brands.js';
import { actAsOps, followUp, NotAllowed, NotFound, release, sendAsOps, takeOver } from '../services/conversations.js';
import { getMetrics } from '../services/metrics.js';
import { simulate } from '../services/simulator.js';
import { type ConversationRow, getConversation, getEvents, getMessages, getNdr, getTenant, liveTenant } from '../services/store.js';
import { SLOTS } from '../tms/types.js';
import { perIp, wrap } from './util.js';

export const opsRoutes = Router();

// --- Login: one signed, HttpOnly cookie. SameSite=Lax plus JSON-only bodies covers CSRF. ---
const COOKIE = 'ops_session';
const SESSION_MS = 12 * 3600_000;

opsRoutes.post('/login', perIp(10, 60_000), wrap(async (req, res) => {
  const { user, password } = z.object({ user: z.string().max(60), password: z.string().max(200) }).parse(req.body);
  const ok = safeEqual(user, config.OPS_USER) && safeEqual(password, config.OPS_PASSWORD);
  if (!ok) return res.status(401).json({ error: 'Wrong user name or password' });
  const value = `${Buffer.from(user).toString('base64url')}.${Date.now() + SESSION_MS}`;
  res.cookie(COOKIE, `${value}.${sign(value)}`, { httpOnly: true, sameSite: 'lax', secure: config.PUBLIC_URL.startsWith('https'), maxAge: SESSION_MS });
  res.json({ user });
}));
opsRoutes.get('/login-hint', (_req, res) => { res.json(config.SHOW_DEMO_LOGIN ? { user: config.OPS_USER, password: config.OPS_PASSWORD } : {}); });
opsRoutes.post('/logout', (_req, res) => { res.clearCookie(COOKIE).json({ ok: true }); });

function session(req: Request): string | null {
  const raw = req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const [user, expires, signature] = decodeURIComponent(raw ?? '').split('.');
  if (!user || !expires || !signature || !safeEqual(signature, sign(`${user}.${expires}`)) || Number(expires) < Date.now()) return null;
  return Buffer.from(user, 'base64url').toString();
}
opsRoutes.use((req: Request, res: Response, next: NextFunction) => {
  const user = session(req);
  if (!user) return void res.status(401).json({ error: 'Please log in' });
  res.locals.user = user;
  next();
});
opsRoutes.get('/me', (_req, res) => { res.json({ user: res.locals.user }); });

// --- Live list ---
const listQuery = z.object({
  status: z.string().optional(), outcome: z.string().optional(), reason: z.string().optional(), language: z.enum(LANGS).optional().catch(undefined),
  source: z.string().optional(), brand: z.string().optional(), q: z.string().trim().max(60).optional(), page: z.coerce.number().int().min(1).catch(1),
});
const PAGE = 40;
opsRoutes.get('/conversations', wrap(async (req, res) => {
  const f = listQuery.parse(req.query);
  const where: string[] = [];
  const p: Record<string, unknown> = {};
  const eq = (column: string, name: string, value?: string) => { if (value) { where.push(`${column} = @${name}`); p[name] = value; } };
  if (f.status === 'with_human') where.push("c.mode = 'human'");
  else eq('c.status', 'status', f.status);
  eq('c.outcome', 'outcome', f.outcome); eq('s.reason_code', 'reason', f.reason); eq('c.language', 'language', f.language);
  eq('c.source', 'source', f.source); eq('s.brand', 'brand', f.brand);
  if (f.q) { where.push("(c.awb LIKE @q ESCAPE '\\' OR json_extract(s.ndr_json, '$.customer.name') LIKE @q ESCAPE '\\')"); p.q = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`; }
  const from = `FROM conversations c JOIN shipments s ON s.tenant_id = c.tenant_id AND s.awb = c.awb ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const { total } = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(p) as { total: number };
  // What needs a person comes first, then the latest activity.
  const rows = db.prepare(
    `SELECT c.id, c.awb, c.status, c.outcome, c.mode, c.assignee, c.language, c.source, c.updated_at, c.reminder_at, s.brand, s.reason_code,
       json_extract(s.ndr_json, '$.customer.name') AS customer,
       (SELECT text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_text,
       (SELECT role FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_role
     ${from} ORDER BY (c.status = 'needs_human') DESC, (c.last_customer_at IS NOT NULL) DESC, c.updated_at DESC LIMIT ${PAGE} OFFSET ${(f.page - 1) * PAGE}`,
  ).all(p);
  res.json({ total, page: f.page, pages: Math.max(1, Math.ceil(total / PAGE)), rows });
}));

// --- One conversation ---
const find = (req: Request): ConversationRow => {
  const c = getConversation(req.params.id!);
  if (!c) throw new NotFound('No such conversation');
  return c;
};
opsRoutes.get('/conversations/:id', wrap(async (req, res) => {
  const c = find(req);
  const ndr = getNdr(c.tenant_id, c.awb)!;
  const { ctx_json, ...conversation } = c;
  const ctx = JSON.parse(ctx_json) as { pending: unknown; booked: unknown };
  res.json({
    conversation: { ...conversation, pending: ctx.pending, booked: ctx.booked },
    ndr: { ...ndr, customer: { ...ndr.customer, phone: maskPhone(ndr.customer.phone) } },
    messages: getMessages(c.id).map(({ meta_json, ...m }) => ({ ...m, meta: meta_json ? (JSON.parse(meta_json) as unknown) : null })),
    timeline: getEvents(c.tenant_id, c.awb),
    writes: db.prepare('SELECT id, action, status, attempts, error, created_at, done_at FROM writes WHERE tenant_id = ? AND awb = ? ORDER BY rowid').all(c.tenant_id, c.awb),
  });
}));
/** What the TMS itself says right now, to compare with our own record. */
opsRoutes.get('/conversations/:id/tms', wrap(async (req, res) => {
  const c = find(req);
  res.json(await getTenant(c.tenant_id).client.getShipment(c.awb));
}));

opsRoutes.post('/conversations/:id/takeover', wrap(async (req, res) => { takeOver(find(req), res.locals.user as string); res.json({ ok: true }); }));
opsRoutes.post('/conversations/:id/release', wrap(async (req, res) => { release(find(req), res.locals.user as string); res.json({ ok: true }); }));
opsRoutes.post('/conversations/:id/messages', wrap(async (req, res) => {
  const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
  sendAsOps(find(req), res.locals.user as string, text);
  res.json({ ok: true });
}));

const actionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('reattempt'), payload: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: z.enum(SLOTS) }) }),
  z.object({ action: z.literal('address'), payload: z.object({ line1: z.string().trim().min(3).max(200), landmark: z.string().trim().max(120), city: z.string().trim().min(2).max(60), pincode: z.string().regex(/^[1-9]\d{5}$/) }) }),
  z.object({ action: z.literal('payment-mode'), payload: z.object({ mode: z.literal('prepaid') }) }),
  z.object({ action: z.literal('rto'), payload: z.object({ reason: z.string().trim().min(3).max(200) }) }),
  z.object({ action: z.literal('opt-out'), payload: z.object({}).strict() }),
]);
opsRoutes.post('/conversations/:id/actions', wrap(async (req, res) => {
  const { action, payload } = actionBody.parse(req.body);
  const r = await actAsOps(find(req), res.locals.user as string, action, payload);
  if (r.status === 'rejected') throw new NotAllowed(`The TMS refused this: ${r.code}`);
  res.json({ status: r.status });
}));
/** Fast-forward for demos: does now what the sweeper would do after the waiting time. */
opsRoutes.post('/conversations/:id/no-reply', wrap(async (req, res) => { res.json({ result: followUp(find(req)) }); }));

// --- Metrics, brands, simulation ---
opsRoutes.get('/metrics', (req, res) => { res.json(getMetrics(typeof req.query.source === 'string' && req.query.source ? req.query.source : undefined)); });
opsRoutes.get('/brands', (_req, res) => { res.json(listBrands()); });
opsRoutes.put('/brands/:brand', wrap(async (req, res) => {
  const brand = req.params.brand!;
  if (!listBrands().some((b) => b.brand === brand)) throw new NotFound('Unknown brand');
  saveBrand(brand, brandSchema.parse(req.body));
  res.json({ ok: true });
}));
opsRoutes.post('/simulate', wrap(async (req, res) => {
  const { count } = z.object({ count: z.number().int().min(1).max(300) }).parse(req.body);
  const tenant = liveTenant();
  res.json({ started: tenant ? await simulate(tenant, count) : 0 });
}));
