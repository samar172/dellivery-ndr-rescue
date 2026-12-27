import { createApp } from './app.js';
import { config } from './config.js';
import { db } from './db.js';
import { log } from './lib/log.js';
import { onWriteSettled, sweepSilent } from './services/conversations.js';
import { retryPendingWrites } from './services/outbox.js';
import { Poller } from './services/poller.js';
import { liveTenant } from './services/store.js';

const server = createApp().listen(config.PORT, config.HOST, () => log.info('listening', { port: config.PORT }));

/** Repeats a job. The next run is planned after the last one ended, so slow runs never overlap. */
function every(seconds: number, name: string, job: () => Promise<unknown> | unknown): void {
  const run = async () => {
    try { await job(); } catch (e) { log.error(`${name} failed`, { error: (e as Error).message }); }
    setTimeout(run, seconds * 1000).unref();
  };
  setTimeout(run, 1000).unref();
}

every(10, 'outbox', () => retryPendingWrites(onWriteSettled));
every(60, 'sweep', () => {
  const r = sweepSilent();
  if (r.reminded || r.handedOff) log.info('silent customers', r);
});

const tenant = liveTenant();
if (tenant && config.POLL_ENABLED) {
  const poller = new Poller(tenant);
  every(config.POLL_INTERVAL_SEC, 'poll', () => poller.tick());
  if (config.WEBHOOK_SECRET && config.PUBLIC_URL.startsWith('https')) {
    tenant.client.registerWebhook(`${config.PUBLIC_URL}/api/webhooks/tms/${config.WEBHOOK_SECRET}`)
      .then(() => log.info('webhook registered'))
      .catch((e: Error) => log.warn('webhook not registered, polling still works', { error: e.message }));
  }
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref(); // anything unfinished is in the outbox
  });
}
