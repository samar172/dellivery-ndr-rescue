import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import { llmEnabled } from './agent/llm.js';
import { config } from './config.js';
import { log } from './lib/log.js';
import { chatRoutes } from './routes/chat.js';
import { evalRoutes } from './routes/eval.js';
import { opsRoutes } from './routes/ops.js';
import { webhookRoutes } from './routes/webhook.js';
import { NotAllowed, NotFound } from './services/conversations.js';
import { TmsRejected, TmsUnavailable } from './tms/client.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => { res.json({ ok: true, llm: llmEnabled() ? config.OPENAI_MODEL : 'rules only', evalHooks: config.EVAL_HOOKS }); });
  if (config.EVAL_HOOKS) app.use('/api/eval', evalRoutes);
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api/ops', opsRoutes);
  app.use('/api', chatRoutes);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

  const web = resolve('web/dist');
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => { res.sendFile(resolve(web, 'index.html')); }); // client-side routes
  }

  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return void res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    if (err instanceof NotFound) return void res.status(404).json({ error: err.message });
    if (err instanceof NotAllowed) return void res.status(409).json({ error: err.message });
    if (err instanceof TmsRejected) return void res.status(err.status === 401 ? 401 : err.status === 404 ? 404 : 422).json({ error: `TMS: ${err.message}`, code: err.code });
    if (err instanceof TmsUnavailable) return void res.status(503).json({ error: 'The TMS is not answering. Please try again.' });
    if (err.status && err.status < 500) return void res.status(err.status).json({ error: 'Bad request' });
    log.error('request failed', { error: err.message });
    res.status(500).json({ error: 'Something went wrong on our side.' });
  });
  return app;
}
