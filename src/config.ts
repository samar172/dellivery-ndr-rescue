import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';

/** Minimal .env loader, so local runs need no extra dependency. Real env vars win. */
if (existsSync('.env') && !process.env.VITEST) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const flag = z.string().optional().transform((v) => v === '1' || v === 'true');
const num = (d: number) => z.coerce.number().default(d);

const schema = z.object({
  PORT: num(8080),
  /** Set to 127.0.0.1 behind a reverse proxy. */
  HOST: z.string().default('0.0.0.0'),
  DB_PATH: z.string().default('./data/ndr.db'),
  PUBLIC_URL: z.string().default('http://localhost:8080'),
  NODE_ENV: z.string().default('development'),
  APP_SECRET: z.string().default(''),
  TMS_BASE_URL: z.string().default('https://d2fx6o52qv8n2b.cloudfront.net'),
  TMS_API_KEY: z.string().default(''),
  OPS_USER: z.string().default('ops'),
  OPS_PASSWORD: z.string().default(''),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_BASE_URL: z.string().default('https://api.openai.com/v1'),
  OPENAI_MODEL: z.string().default('gpt-4.1-mini'),
  LLM_TIMEOUT_MS: num(9000),
  EVAL_HOOKS: flag,
  SHOW_DEMO_LOGIN: flag,
  POLL_ENABLED: flag,
  POLL_INTERVAL_SEC: num(60),
  /** Older failures are usually already marked for return, so the agent leaves them to the desk. */
  MAX_NDR_AGE_HOURS: num(24),
  WEBHOOK_SECRET: z.string().default(''),
  REMINDER_AFTER_MIN: num(120),
  HANDOFF_AFTER_MIN: num(120),
  QUIET_START_HOUR: num(21),
  QUIET_END_HOUR: num(9),
  USD_INR: num(88),
  LLM_INPUT_USD_PER_M: num(0.4),
  LLM_OUTPUT_USD_PER_M: num(1.6),
  WHATSAPP_TEMPLATE_INR: num(0.15),
});

export const config = schema.parse(process.env);

if (!config.APP_SECRET) {
  if (config.NODE_ENV === 'production') throw new Error('APP_SECRET is required in production');
  config.APP_SECRET = randomBytes(32).toString('hex');
}
if (!config.OPS_PASSWORD) {
  if (config.NODE_ENV === 'production') throw new Error('OPS_PASSWORD is required in production');
  config.OPS_PASSWORD = 'ops';
}
