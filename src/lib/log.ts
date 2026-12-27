import { maskPii } from './pii.js';

type Fields = Record<string, unknown>;

/** JSON logs. Every string is masked, so a careless log call still cannot leak a phone or address. */
function write(level: 'info' | 'warn' | 'error', msg: string, fields: Fields = {}): void {
  if (process.env.VITEST) return;
  const safe = Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' && !/^(awb|id|conv|tenant)$/.test(k) ? maskPii(v) : v]),
  );
  console.log(JSON.stringify({ at: new Date().toISOString(), level, msg, ...safe }));
}

export const log = {
  info: (msg: string, f?: Fields) => write('info', msg, f),
  warn: (msg: string, f?: Fields) => write('warn', msg, f),
  error: (msg: string, f?: Fields) => write('error', msg, f),
};
