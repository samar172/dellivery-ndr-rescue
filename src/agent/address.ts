import { has, normalise, stem, word } from './text.js';
import { parseWhen } from './when.js';

/**
 * Address extraction runs only on our server. Legal does not allow addresses in third-party AI
 * logs, so the LLM never sees this text. The same detection drives masking (see lib/pii.ts).
 */
export interface AddressParts {
  line1?: string;
  landmark?: string;
  city?: string;
  /** Six digits. Serviceability is checked later against the TMS. */
  pincode?: string;
  /** Something that was meant as a pincode but does not have six digits. */
  badPincode?: string;
}

const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const PIN_WORD = 'pin\\s*-?\\s*code|pincode|pin\\s*no|pin|postal code|zip(?:\\s*code)?|पिन\\s*-?\\s*कोड|पिनकोड|पिन|பின்\\s*-?\\s*கோடு|பின்கோடு|பின்';
const PIN_LABELLED = new RegExp(`(?<![\\p{L}\\p{M}])(?:${PIN_WORD})(?![\\p{L}\\p{M}])[\\s:.=-]*(?:is|hai|number|no)?[\\s:.=-]*(\\d[\\d\\s]{2,9}\\d)(?!\\d)`, 'iu');
const PIN_BARE = /(?<!\d)([1-9]\d{2}\s?\d{3})(?!\d)/;
const PIN_MALFORMED = /(?<!\d)(\d{5}|\d{7})(?!\d)/;

const ADDRESS_WORD = word(
  'flat|house|plot|h\\.?\\s?no|hno|door|d\\.?\\s?no|room no|shop|floor|apartments?|apts?|towers?|block|wing|building|bldg|society|' +
    'residency|enclave|colony|nagar|sector|street|st|road|rd|lane|gali|cross|layout|phase|extension|extn|vihar|puram|marg|chowk|' +
    'mohalla|village|heights|villa|quarters?|bungalow|bazaar|bazar|garden|gardens|park|complex|makaan|makan|theru|salai|veedu',
);
const ADDRESS_WORD_INDIC = stem(
  'मकान|फ्लैट|फ़्लैट|प्लॉट|गली|सड़क|रोड|कॉलोनी|नगर|सेक्टर|मोहल्ला|घर नंबर|घर न|अपार्टमेंट|தெரு|நகர்|வீட்டு எண்|வீடு எண்|கதவு எண்|பிளாட்|சாலை|காலனி|அபார்ட்மெண்ட்',
);
/** "B-17", "302", "14/2", "12B" at the start of a segment looks like a house number. */
const HOUSE_NUMBER = /^(?:#\s*)?(?:[a-z]{1,2}[\s-]?)?\d{1,4}[a-z]?(?:[/-]\d{1,4}[a-z]?)?(?!\s*(?:am|pm|baje|बजे|மணி|days?|din|tarikh|%|rs|rupees))(?=[\s,]|$)/i;

const LANDMARK_LABEL = /(?:^|[\s,])(?:land\s?mark|लैंडमार्क|லேண்ட்மார்க்)\s*(?:is|hai|:|-)?\s*([^,.;]+)/iu;
const LANDMARK_BEFORE = /(?:^|[\s,])(near(?:\s?by)?|next to|beside|opposite(?: to)?|opp\.?|behind|in front of)\s+(?:the\s+|to\s+)?([^,.;]+)/iu;
const LANDMARK_AFTER =
  /([^,.;]+?)\s*(ke\s+(?:paas|pass|pas|samne|saamne|peeche|piche|bagal)|के\s+(?:पास|सामने|पीछे|बगल)|அருகில்|அருகே|பக்கத்தில்|எதிரில்|எதிரே|பின்புறம்|pakkathula|pakkathil|arugil|kitta)(?![\p{L}\p{M}])/iu;

const CITIES: [RegExp, string][] = [
  [/^(?:bengaluru|bangalore|बेंगलुरु|பெங்களூரு)$/iu, 'Bengaluru'],
  [/^(?:mumbai|bombay|मुंबई|மும்பை)$/iu, 'Mumbai'],
  [/^(?:new delhi|delhi|दिल्ली|नई दिल्ली|டெல்லி)$/iu, 'Delhi'],
  [/^(?:pune|पुणे)$/iu, 'Pune'],
  [/^(?:chennai|madras|चेन्नई|சென்னை)$/iu, 'Chennai'],
  [/^(?:coimbatore|kovai|கோயம்புத்தூர்|கோவை)$/iu, 'Coimbatore'],
  [/^(?:hyderabad|हैदराबाद|ஹைதராபாத்)$/iu, 'Hyderabad'],
  [/^(?:lucknow|लखनऊ)$/iu, 'Lucknow'],
  [/^(?:patna|पटना)$/iu, 'Patna'],
  [/^(?:jaipur|जयपुर)$/iu, 'Jaipur'],
];
const PIN_CITY: [RegExp, string][] = [
  [/^110/, 'Delhi'], [/^400/, 'Mumbai'], [/^411/, 'Pune'], [/^560/, 'Bengaluru'], [/^600/, 'Chennai'],
  [/^641/, 'Coimbatore'], [/^500/, 'Hyderabad'], [/^226/, 'Lucknow'], [/^800/, 'Patna'], [/^302/, 'Jaipur'],
];
export const cityForPincode = (pin: string): string | null => PIN_CITY.find(([re]) => re.test(pin))?.[1] ?? null;

/** Words people put before the actual address. */
const INTRO =
  /^(?:(?:sorry|ok|okay|yes|no|haan|hi|hello|actually|please|pls|kindly|my|the|mera|meri|new|full|complete|correct|right|sahi|actual|updated|naya|poora|मेरा|सही|पूरा|नया|என்|சரியான|புதிய|முழு)[\s,:-]+)*(?:(?:delivery\s+)?(?:address|addr|adress|pata|पता|एड्रेस|முகவரி|அட்ரஸ்)\s*(?:is|hai|ye hai|yeh hai|है|यह है|to|should be|:|-)*\s*|(?:it\s+is|it's|its|this is|(?:we|i)(?: have|'ve)?(?: now| just)? (?:moved|shifted|live|stay|reside) (?:to|at|in)|i live (?:at|in)|i am at|deliver (?:it )?(?:to|at)|send (?:it )?to|change (?:it )?to|update (?:it )?to)\s+)?[:\s-]*/iu;
const FILLER = /^(?:hai|h|है|is|please|pls|thanks|thank you|and|aur|और|only|india|ok|yes|dhanyavad)$/iu;
const TRAILING = /\s+(?:hai|है|h|please|pls)$/iu;

/** A full stop that really ends something, not the one in "H.No. 12" or "Opp. temple". */
const FULL_STOP = '(?<!(?<!\\p{L})(?:h|d|no|st|rd|opp|dr|mr|mrs|apt|bldg|nr))\\.(?=\\s|$)';
const SENTENCE_END = new RegExp(`(?<=[!?।\\n])|(?<=${FULL_STOP})`, 'iu');
const SEGMENT_END = new RegExp(`[,;\\n]|${FULL_STOP}`, 'iu');

export const sentences = (text: string): string[] => text.split(SENTENCE_END).map((s) => s.trim()).filter(Boolean);

export const looksLikeAddress = (sentence: string): boolean => {
  const s = sentence.replace(PHONE, ' ');
  const hasWord = has(ADDRESS_WORD, s) || has(ADDRESS_WORD_INDIC, s);
  const body = s.replace(INTRO, '');
  const hasNumber = body.split(',').some((p) => HOUSE_NUMBER.test(p.trim())) || /\d/.test(body);
  const commas = (s.match(/,/g) ?? []).length;
  return (hasWord && hasNumber) || (commas >= 2 && (hasNumber || PIN_BARE.test(s))) || LANDMARK_LABEL.test(s);
};

const tidy = (s: string): string => s.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').replace(TRAILING, '').trim();

/** Pincode anywhere in the text. `loose` also accepts an unlabelled 5 or 7 digit number. */
export function findPincode(text: string, loose: boolean): Pick<AddressParts, 'pincode' | 'badPincode'> & { match?: string } {
  const t = text.replace(PHONE, ' ');
  const labelled = PIN_LABELLED.exec(t);
  if (labelled?.[1]) {
    const digits = labelled[1].replace(/\s/g, '');
    return /^[1-9]\d{5}$/.test(digits) ? { pincode: digits, match: labelled[0] } : { badPincode: digits, match: labelled[0] };
  }
  const bare = PIN_BARE.exec(t);
  if (bare?.[1]) return { pincode: bare[1].replace(/\s/g, ''), match: bare[0] };
  const bad = loose ? PIN_MALFORMED.exec(t) : null;
  return bad?.[1] ? { badPincode: bad[1], match: bad[0] } : {};
}

/**
 * @param expecting we just asked for an address, so a fragment such as "Flat 12B" is one too.
 * Returns null when the text holds nothing address-like.
 */
export function parseAddress(raw: string, expecting = false): AddressParts | null {
  const text = normalise(raw).replace(PHONE, ' ');
  const out: AddressParts = {};
  const all = sentences(text);
  let chosen = all.filter(looksLikeAddress);
  if (!chosen.length && expecting) {
    chosen = all.filter((s) => LANDMARK_BEFORE.test(s) || LANDMARK_AFTER.test(s) || HOUSE_NUMBER.test(s.replace(INTRO, '')));
  }

  const pin = findPincode(text, expecting || chosen.length > 0);
  if (pin.pincode) out.pincode = pin.pincode;
  if (pin.badPincode) out.badPincode = pin.badPincode;

  if (chosen.length) {
    let body = chosen.join(', ');
    if (pin.match) body = body.replace(pin.match, ' , ');
    body = body.replace(new RegExp(`(?<![\\p{L}\\p{M}])(?:${PIN_WORD})(?![\\p{L}\\p{M}])`, 'giu'), ' ');

    const labelled = LANDMARK_LABEL.exec(body);
    const before = labelled ? null : LANDMARK_BEFORE.exec(body);
    const after = labelled || before ? null : LANDMARK_AFTER.exec(body);
    if (labelled?.[1]) {
      out.landmark = tidy(labelled[1].replace(/^\s*near\s+/i, ''));
      body = body.replace(labelled[0], ' , ');
    } else if (before?.[2]) {
      // "near X" is just X; "opposite X" and "behind X" tell the courier something, so keep them.
      const place = tidy(before[2]);
      out.landmark = /^(near|next|beside)/i.test(before[1] ?? '') ? place : `${(before[1] ?? '').toLowerCase()} ${place}`;
      body = body.replace(before[0], ' , ');
    } else if (after?.[1]) {
      out.landmark = tidy(after[1].replace(INTRO, ''));
      body = body.replace(after[0], ' , ');
    }

    const parts: string[] = [];
    // "Correct one: Door No. 8" - a label without digits before a colon is not address.
    for (const segment of body.replace(/^[^\d,:]{1,40}:\s*/, '').replace(INTRO, '').split(SEGMENT_END)) {
      const s = tidy(segment.replace(INTRO, ''));
      if (!s || FILLER.test(s)) continue;
      const city = CITIES.find(([re]) => re.test(s))?.[1];
      if (city) out.city = city;
      else if (/\d/.test(s) || has(ADDRESS_WORD, s) || !parseWhen(s, '2026-01-01').mentioned) parts.push(s);
      // else: "deliver tomorrow evening" in the same sentence is timing, not address
    }
    if (parts.length) out.line1 = parts.join(', ');
    if (!out.landmark) delete out.landmark;
  }
  return out.line1 || out.landmark || out.pincode || out.badPincode ? out : null;
}

/** A house or flat number is what couriers miss most often. */
export const hasHouseNumber = (line1: string): boolean => /\d/.test(line1);
/** "Flat 12B" alone still needs the street from the address on file. */
export const isFragment = (line1: string): boolean => !line1.includes(',') && line1.split(/\s+/).length <= 3;

/** The message without its address segments, so "2nd Cross" or "Sector 21" is not read as a date. */
export const withoutAddress = (text: string): string =>
  normalise(text)
    .split(SEGMENT_END)
    .filter((s) => !has(ADDRESS_WORD, s) && !has(ADDRESS_WORD_INDIC, s) && !PIN_BARE.test(s) && !HOUSE_NUMBER.test(s.trim()))
    .join(', ');
