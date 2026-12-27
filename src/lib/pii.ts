import { looksLikeAddress, sentences } from '../agent/address.js';
import { normalise } from '../agent/text.js';

export interface KnownPii {
  name?: string;
  phone?: string;
  line1?: string;
  landmark?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Applied to every customer text before it reaches the LLM or a log line.
 * Order matters: whole address sentences go first, then specific patterns, and the last rule
 * removes any long number that is left, so an unknown format fails closed.
 */
export function maskPii(raw: string, known: KnownPii = {}): string {
  let text = sentences(normalise(raw))
    .map((s) => (looksLikeAddress(s) ? '[ADDRESS].' : s))
    .join(' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
    .replace(/[\w.-]{2,}@[a-z]{2,}/gi, '[UPI_ID]'); // before names: "kavya@okhdfc" must go as a whole
  for (const value of [known.line1, known.landmark]) {
    if (value && value.length > 3) text = text.replace(new RegExp(escape(value), 'giu'), '[ADDRESS]');
  }
  for (const part of known.name?.split(/\s+/) ?? []) {
    if (part.length >= 3) text = text.replace(new RegExp(`(?<!\\p{L})${escape(part)}(?!\\p{L})`, 'giu'), '[NAME]');
  }
  return text
    .replace(/(?:\+?91[\s-]?|\b0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '[PHONE]')
    .replace(/(?<!\d)[1-9]\d{2}\s?\d{3}(?!\d)/g, '[PINCODE]')
    .replace(/\d(?:[\s-]?\d){4,}/g, '[NUMBER]')
    .replace(/(\[ADDRESS\]\.?\s*)+/g, '[ADDRESS]. ')
    .trim();
}

export const maskPhone = (phone: string): string => phone.replace(/\d(?=\d{4})/g, '•');
