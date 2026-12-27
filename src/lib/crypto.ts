import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

const encKey = () => createHash('sha256').update('enc:' + config.APP_SECRET).digest();

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** AES-256-GCM. TMS keys are stored encrypted so a leaked DB file does not leak tenant access. */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encKey(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function decrypt(sealed: string): string {
  const b = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', encKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export const sign = (value: string): string =>
  createHmac('sha256', 'sess:' + config.APP_SECRET).update(value).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a));
  const y = Buffer.from(sha256(b));
  return timingSafeEqual(x, y);
}

export const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('base64url')}`;
