import type { Slot } from '../tms/types.js';
import { addDays, weekday } from '../lib/time.js';
import { stem, word } from './text.js';

/** Finds delivery days and slots in English, Hinglish, Hindi and Tamil text. */
interface Hit<T> { value: T; start: number; end: number; ruledOut: boolean; negated: boolean }

const DAY_OFFSETS: [RegExp, number][] = [
  // Longest first: "day after tomorrow" also contains "tomorrow".
  [word('day after tomorrow|day after tmrw|day after|overmorrow|parso|parson|parsu|parsoo|परसों|परसो'), 2],
  [stem('நாளை\\s?மறுநாள்|நாளை\\s?மறுநாள|நாளன்னைக்கு|naalai\\s?(?:ku)?\\s?maru\\s?naal|nalai\\s?maru\\s?nal|naalanniki|nalanniku'), 2],
  [word('narso|tarso|नरसों'), 3],
  [word('tomorrow|tomorow|tommorow|tommorrow|tmrw|tmr|tomo|2moro|kal|कल|next day'), 1],
  [stem('நாளை|naalai|nalai|naalaiku|nalaiku'), 1],
  [word('today|tonight|aaj|आज'), 0],
  [stem('இன்று|இன்னைக்கு|இன்றைக்கு|inniki|innaikku|indru'), 0],
];
const IN_DAYS = word('(?:in|after)\\s+(\\d+|two|three|four|five)\\s+days?|(\\d+|do|teen|char)\\s+din\\s+(?:baad|bad|mein|me)|(\\d+|दो|तीन|चार)\\s+दिन\\s+(?:बाद|में)|(\\d+)\\s+நாள்(?:\\s+கழித்து)?');
const NUMBER: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, do: 2, teen: 3, char: 4, 'दो': 2, 'तीन': 3, 'चार': 4 };
const NEXT_WEEK = word('next week|agle hafte|agle week|अगले हफ्ते|அடுத்த வாரம்');
const WEEKDAYS: [RegExp, number][] = [
  [word('sunday|sun|itwar|itvaar|ravivar|रविवार|इतवार'), 0], [stem('ஞாயிறு|nyayiru'), 0],
  [word('monday|mon|somvar|somwar|सोमवार'), 1], [stem('திங்கள்|திங்கட்|thingal'), 1],
  [word('tuesday|tue|tues|mangalvar|mangalwar|मंगलवार'), 2], [stem('செவ்வாய்|sevvai'), 2],
  [word('wednesday|wed|budhvar|budhwar|बुधवार'), 3], [stem('புதன்|budhan'), 3],
  [word('thursday|thu|thurs|guruvar|guruwar|veervar|गुरुवार|बृहस्पतिवार'), 4], [stem('வியாழன்|வியாழக்|viyazhan'), 4],
  [word('friday|fri|shukravar|shukrawar|शुक्रवार'), 5], [stem('வெள்ளி|velli'), 5],
  [word('saturday|shanivar|shaniwar|शनिवार|weekend'), 6], [stem('சனிக்கிழமை|சனி|sani'), 6],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE_WORDS = word(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTHS.join('|')})[a-z]*|(${MONTHS.join('|')})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?`);
const DATE_NUMERIC = /(?<![\d/-])(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?![\d/-])/g;
const DATE_ORDINAL = word('(\\d{1,2})(?:st|nd|rd|th)(?!\\s*(?:cross|main|floor|street|block|phase|lane|stage))|(\\d{1,2})\\s*(?:tarikh|tareekh|तारीख|தேதி)');

const SLOT_WORDS: [RegExp, Slot][] = [
  [word('morning|mornin|mrng|mng|forenoon|subah|subeh|savere|सुबह|सवेरे|before noon'), 'morning'],
  [stem('காலை|kaalai|kalai'), 'morning'],
  [word('afternoon|aftrnoon|noon|lunch time|dopahar|dopehar|dophar|duphar|दोपहर'), 'afternoon'],
  [stem('மதியம்|மதிய|பிற்பகல்|madhiyam|mathiyam|madiyam'), 'afternoon'],
  [word('evening|evng|evg|eve|night|tonight|shaam|sham|shyam|raat|शाम|रात|after office'), 'evening'],
  [stem('மாலை|சாயங்காலம்|இரவு|maalai|malai|saayangalam|sayangalam'), 'evening'],
];
const CLOCK = /(?<![\d/-])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|baje|bje|बजे|மணி|o'?\s?clock)(?![\p{L}])/giu;
const AFTER_CLOCK = /(?:after|post|by|before|around)\s+(\d{1,2})(?!\s*(?:days?|din|%|\d))/gi;
export const ANYTIME = word('any\\s?time|whenever|kabhi bhi|कभी भी|எப்போது வேண்டுமானாலும்|eppo venalum|whole day|all day|din bhar');

const NEGATION = word("not|don'?t|dont|won'?t|wont|can'?t|cant|cannot|never|no|nahi|nahin|nhi|nai|mat|नहीं|मत|ना|வேண்டாம்|இல்லை|முடியாது|vendam|venam|illa|illai|mudiyathu");
const CLAUSE = /[,.;!?।\n]|(?<!\p{L})(?:but|lekin|par|magar|instead|balki|लेकिन|पर|बल्कि|ஆனால்|aana)(?!\p{L})/giu;

function clauseAt(text: string, pos: number): string {
  let start = 0;
  CLAUSE.lastIndex = 0;
  for (let m = CLAUSE.exec(text); m; m = CLAUSE.exec(text)) {
    if (m.index >= pos) return text.slice(start, m.index);
    start = m.index + m[0].length;
  }
  return text.slice(start);
}

function collect<T>(text: string, patterns: [RegExp, (m: RegExpExecArray) => T | null][]): Hit<T>[] {
  const hits: Hit<T>[] = [];
  for (const [re, get] of patterns) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = start + m[0].length;
      if (hits.some((h) => start < h.end && end > h.start)) continue; // inside a longer match
      const value = get(m);
      if (value === null) continue;
      const near = text.slice(end, end + 10);
      const before = text.slice(Math.max(0, start - 5), start);
      const adjacent = /^\s*(?:ko\s+|को\s+)?(?:nahi|nahin|nhi|mat|not|नहीं|मत|வேண்டாம்|vendam)/iu.test(near) || /\bnot\s$/i.test(before);
      NEGATION.lastIndex = 0;
      hits.push({ value, start, end, ruledOut: adjacent, negated: adjacent || NEGATION.test(clauseAt(text, start)) });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

/**
 * "Not tomorrow, day after" means the second one. A value in a clause that merely contains a
 * negation ("ghar pe nahi tha kal aa jao") is still used, but reported as ambiguous.
 */
function choose<T>(hits: Hit<T>[]): { value: T | null; ambiguous: boolean } {
  if (!hits.length) return { value: null, ambiguous: false };
  const clean = hits.filter((h) => !h.negated);
  const distinct = new Set(clean.map((h) => h.value));
  if (clean.length) return { value: clean[clean.length - 1]!.value, ambiguous: distinct.size > 1 };
  return { value: hits.filter((h) => !h.ruledOut).pop()?.value ?? null, ambiguous: true };
}

const toHour = (h: number, suffix: string): number => {
  const s = suffix.toLowerCase().replace(/\./g, '');
  if (s === 'pm') return h === 12 ? 12 : h + 12;
  if (s === 'am') return h === 12 ? 0 : h;
  return h >= 1 && h <= 7 ? h + 12 : h; // "5 baje" is 5 pm, "10 baje" is 10 am
};
const slotForHour = (h: number): Slot => (h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'evening');

export interface When { date: string | null; slot: Slot | null; anytime: boolean; ambiguous: boolean; mentioned: boolean }

export function parseWhen(text: string, today: string): When {
  const inFuture = (day: number, month: number | null): string | null => {
    if (day < 1 || day > 31 || (month !== null && (month < 1 || month > 12))) return null;
    // The first matching date from today on. 62 days covers "this day next month".
    for (let i = 0; i <= (month === null ? 62 : 366); i++) {
      const d = addDays(today, i);
      if (Number(d.slice(8)) === day && (month === null || Number(d.slice(5, 7)) === month)) return d;
    }
    return null;
  };
  // "next week monday": the Monday after the coming Sunday. Without a weekday, a week from now.
  const nextWeek = NEXT_WEEK.test(text);
  NEXT_WEEK.lastIndex = 0;
  const nextDay = (wd: number): string => {
    const days = (wd - weekday(today) + 7) % 7;
    const untilSunday = (7 - weekday(today)) % 7;
    return addDays(today, nextWeek && days <= untilSunday ? days + 7 : days);
  };
  const dates = collect<string>(text, [
    [IN_DAYS, (m) => { const n = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').toLowerCase(); return addDays(today, NUMBER[n] ?? Number(n)); }],
    ...DAY_OFFSETS.map(([re, n]) => [re, () => addDays(today, n)] as [RegExp, () => string]),
    [DATE_WORDS, (m) => inFuture(Number(m[1] ?? m[4]), MONTHS.indexOf((m[2] ?? m[3] ?? '').toLowerCase()) + 1)],
    [DATE_NUMERIC, (m) => inFuture(Number(m[1]), Number(m[2]))],
    [DATE_ORDINAL, (m) => inFuture(Number(m[1] ?? m[2]), null)],
    ...WEEKDAYS.map(([re, wd]) => [re, () => nextDay(wd)] as [RegExp, () => string]),
  ]);
  const slots = collect<Slot>(text, [
    [CLOCK, (m) => (Number(m[1]) <= 23 ? slotForHour(toHour(Number(m[1]), m[3] ?? '')) : null)],
    [AFTER_CLOCK, (m) => (Number(m[1]) <= 23 ? slotForHour(toHour(Number(m[1]), '')) : null)],
    ...SLOT_WORDS.map(([re, s]) => [re, () => s] as [RegExp, () => Slot]),
  ]);
  if (nextWeek && !dates.length) dates.push({ value: addDays(today, 7), start: 0, end: 0, ruledOut: false, negated: false });
  const d = choose(dates);
  const s = choose(slots);
  ANYTIME.lastIndex = 0;
  return {
    date: d.value,
    slot: s.value,
    anytime: ANYTIME.test(text),
    ambiguous: d.ambiguous || s.ambiguous,
    mentioned: dates.length + slots.length > 0,
  };
}
