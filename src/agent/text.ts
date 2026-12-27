/** Small Unicode-aware matching helpers. JavaScript's \b only understands ASCII letters. */
const L = '(?<![\\p{L}\\p{M}\\p{N}])';
const R = '(?![\\p{L}\\p{M}\\p{N}])';

/** Whole-word match. */
export const word = (alternatives: string): RegExp => new RegExp(`${L}(?:${alternatives})${R}`, 'giu');
/** Match at the start of a word. Tamil and Hindi add suffixes: "நாளை" also has to match "நாளைக்கு". */
export const stem = (alternatives: string): RegExp => new RegExp(`${L}(?:${alternatives})`, 'giu');

export const has = (re: RegExp, text: string): boolean => {
  re.lastIndex = 0;
  return re.test(text);
};

/** Devanagari and Tamil digits to ASCII, odd spaces and quotes to plain ones. */
export const normalise = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0x0be6))
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .replace(/[’‘]/g, "'")
    .trim();

export const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
