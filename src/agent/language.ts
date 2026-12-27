import { has, tokens, word } from './text.js';

export const LANGS = ['en', 'hinglish', 'hi', 'ta'] as const;
export type Lang = (typeof LANGS)[number];

export const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  hinglish: 'Hinglish (Hindi in Roman script)',
  hi: 'Hindi (Devanagari script)',
  ta: 'Tamil (Tamil script)',
};

const HINGLISH = new Set(
  ('hai hain hoon hun ho tha thi the nahi nahin nhi nai mat kya kyun kyu kab kaha kahan kaise kaun kitna kitne haan han haa ji ' +
    'mera meri mere mujhe mujhko main maine mein hum humko aap aapka tum tumhara bhai bhaiya bhej bhejo bhejna bhejdo do dena dedo ' +
    'kar karo karna kardo karke karunga aao aana aaja aajao aa jao jana kal parso aaj subah shaam dopahar raat baje ko ka ki ke se ' +
    'chahiye chaiye chahie wapas galat sahi theek thik ghar paas abhi phir toh aur lekin par bhi band le lo lunga lungi loonga pagal ' +
    'bekaar bekar accha acha paisa paise nakad batao bata wala wali koi kuch yaar tarikh somvar itwar pata gali makaan').split(' '),
);
const TANGLISH = new Set(
  ('naalai nalai naalaiku nalaiku naalaikku inniki innaikku venum vendam venam venaam illa illai irukku iruken irukken panna pannunga ' +
    'pannuga vaanga varuma anuppunga anupunga enna eppo epo enga engal ungal unga naan nan neenga ninga kaalai kaalaila maalai saayangalam ' +
    'madhiyam mathiyam aama aamaa seri veedu veetla kitta pakkathula thirumba podunga sollunga kudunga romba').split(' '),
);
const ENGLISH = new Set(
  ('the is are was were i you my me it this that not no yes please deliver delivery tomorrow today morning evening afternoon want ' +
    'need did do does have can could would will what when where who why how address wrong order ordered cancel return come send call ' +
    'at in on after before and but for with from any never pay online now correct available home').split(' '),
);

/** Script decides Hindi and Tamil; word lists decide Roman text. Null = no evidence ("ok", "560038"). */
export function detectLanguage(text: string): Lang | null {
  const deva = (text.match(/\p{Script=Devanagari}/gu) ?? []).length;
  const tamil = (text.match(/\p{Script=Tamil}/gu) ?? []).length;
  if (deva || tamil) return deva >= tamil ? 'hi' : 'ta';

  let hin = 0;
  let tan = 0;
  let eng = 0;
  for (const t of tokens(text)) {
    if (HINGLISH.has(t)) hin++;
    if (TANGLISH.has(t)) tan++;
    if (ENGLISH.has(t)) eng++;
  }
  if (tan > 0 && tan >= hin) return 'ta';
  // Two shared words ("do", "the") must not flip an English sentence to Hinglish.
  if (hin > 0 && (hin >= eng || hin >= 3)) return 'hinglish';
  if (eng >= 2 || (eng === 1 && tokens(text).length <= 2 && !has(word('no|yes|cancel|address'), text))) return 'en';
  return null;
}

const ASK: [RegExp, Lang][] = [
  [/\b(?:in|speak|talk|reply|write|use)\s+(?:to me\s+)?(?:in\s+)?english\b|\benglish\s+(?:please|mein|me|la)\b/i, 'en'],
  [/\b(?:in|speak|talk|reply|write|use)\s+(?:in\s+)?hindi\b|\bhindi\s+(?:please|mein|me)\b|हिंदी में|हिन्दी में/iu, 'hi'],
  [/\b(?:in|speak|talk|reply|write|use)\s+(?:in\s+)?tamil\b|\btamil\s*(?:please|la|mein|me)\b|தமிழில்|தமிழ்ல/iu, 'ta'],
];
/** "Hindi me baat karo", "english please" */
export const requestedLanguage = (text: string): Lang | null => ASK.find(([re]) => re.test(text))?.[1] ?? null;

const TAMIL_PIN = /^6[0-4]/;
const HINDI_BELT_PIN = /^(?:1[1-3]|2|30|31|32|33|34|4[5-9]|8)/;

/** Language of the opener: the TMS preference when set, otherwise a guess from the pincode region. */
export function openingLanguage(preferred: string | null, pincode: string): Lang {
  if (preferred && (LANGS as readonly string[]).includes(preferred)) return preferred as Lang;
  if (TAMIL_PIN.test(pincode)) return 'ta';
  if (HINDI_BELT_PIN.test(pincode)) return 'hinglish';
  return 'en';
}
