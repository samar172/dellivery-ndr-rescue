import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { firstName } from '../agent/engine.js';
import { NotAllowed, NotFound, receiveMessage, startConversation } from '../services/conversations.js';
import { type ConversationRow, getConversationByToken, getMessages, getNdr, getTenant, liveTenant } from '../services/store.js';
import { perIp, wrap } from './util.js';

/** The customer's side: a web chat opened with an unguessable link, like the one in a WhatsApp message. */
export const chatRoutes = Router();

function byToken(token: string): ConversationRow {
  const c = getConversationByToken(token);
  if (!c) throw new NotFound('This chat link is not valid');
  return c;
}

chatRoutes.get('/chat/:token', wrap(async (req, res) => {
  const c = byToken(req.params.token!);
  const ndr = getNdr(c.tenant_id, c.awb)!;
  const after = z.coerce.number().int().min(0).catch(0).parse(req.query.after);
  res.json({
    brand: ndr.brand, name: firstName(ndr.customer.name), item: ndr.items.map((i) => i.name).join(', '), status: c.status, withHuman: c.mode === 'human',
    messages: getMessages(c.id, after).map(({ id, role, text, at }) => ({ id, role, text, at })),
  });
}));

chatRoutes.post('/chat/:token/messages', perIp(40, 60_000), wrap(async (req, res) => {
  const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
  const c = byToken(req.params.token!);
  await receiveMessage(c.id, getTenant, text);
  res.json({ ok: true });
}));

const demoBody = z.object({
  reason_code: z.enum(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']),
  language: z.enum(['en', 'hi', 'hinglish', 'ta']),
  customer_name: z.string().trim().min(2).max(40),
});
/** "Try it": creates a fresh NDR in the TMS sandbox and opens its conversation. */
chatRoutes.post('/demo/start', perIp(6, 60_000), wrap(async (req, res) => {
  const body = demoBody.parse(req.body);
  const tenant = liveTenant();
  if (!tenant) throw new NotAllowed('The demo needs TMS_API_KEY to be set');
  const ndr = await tenant.client.createSandboxNdr(body, randomUUID());
  const c = await startConversation(tenant, ndr.awb, 'demo');
  if (c.status === 'opted_out') throw new NotAllowed('A customer with this name has sent STOP, so we may not message them. Use another name.');
  res.json({ token: c.token, conversation_id: c.id, awb: c.awb });
}));
