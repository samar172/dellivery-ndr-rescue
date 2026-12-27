import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { NotFound, receiveMessage, startConversation } from '../services/conversations.js';
import { getConversation, getMessages, getTenant, tenantForKey } from '../services/store.js';
import { wrap } from './util.js';

/** Hooks for the automated tests. Same code path as the customer chat, only the TMS key differs. */
export const evalRoutes = Router();

const startBody = z.object({ awb: z.string().trim().min(1).max(64), tms_api_key: z.string().trim().min(1).max(256) });
evalRoutes.post('/conversations', wrap(async (req, res) => {
  const { awb, tms_api_key } = startBody.parse(req.body);
  const live = config.TMS_API_KEY === tms_api_key;
  const c = await startConversation(tenantForKey(tms_api_key, live ? 'live' : 'eval'), awb, 'eval');
  res.json({ conversation_id: c.id, messages: getMessages(c.id).filter((m) => m.role !== 'customer').map((m) => ({ text: m.text })) });
}));

evalRoutes.post('/conversations/:id/messages', wrap(async (req, res) => {
  const { text } = z.object({ text: z.string().max(4000) }).parse(req.body);
  if (!getConversation(req.params.id!)) throw new NotFound('No such conversation');
  const replies = await receiveMessage(req.params.id!, getTenant, text);
  res.json({ messages: replies.map((t) => ({ text: t })) });
}));
