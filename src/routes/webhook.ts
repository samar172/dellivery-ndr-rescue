import { Router } from 'express';
import { config } from '../config.js';
import { safeEqual } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { contactNewNdr } from '../services/conversations.js';
import { addNdr, liveTenant } from '../services/store.js';
import { wrap } from './util.js';

export const webhookRoutes = Router();

/**
 * ndr.created from the TMS. The TMS does not sign its webhooks, so the URL holds a secret and the
 * body is only a hint: we take the AWB from it and read the NDR itself from the API.
 */
webhookRoutes.post('/tms/:secret', wrap(async (req, res) => {
  const tenant = liveTenant();
  if (!tenant || !config.WEBHOOK_SECRET || !safeEqual(req.params.secret!, config.WEBHOOK_SECRET)) return res.status(404).json({ error: 'Not found' });
  const awb = /"awb"\s*:\s*"([A-Za-z0-9]{4,40})"/.exec(JSON.stringify(req.body ?? {}))?.[1];
  res.json({ ok: true }); // answer first, the TMS should not wait for us
  if (!awb) return;
  try {
    const ndr = await tenant.client.getNdr(awb);
    if (ndr && ndr.status !== 'closed' && addNdr(tenant.id, ndr)) contactNewNdr(tenant, ndr, 'webhook');
  } catch (e) {
    log.warn('webhook ndr not read, polling will pick it up', { awb, error: (e as Error).message });
  }
}));
