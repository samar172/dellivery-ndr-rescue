import type { Slot } from '../tms/types.js';
import { type AddressParts, parseAddress, withoutAddress } from './address.js';
import { type Lang, detectLanguage, requestedLanguage } from './language.js';
import { has, normalise, stem, tokens, word } from './text.js';
import { parseWhen } from './when.js';

/** What one customer message means. Produced by rules, or by the LLM on masked text. */
export type Intent =
  | 'opt_out' | 'cancel' | 'reschedule' | 'address' | 'prepaid' | 'wants_delivery'
  | 'human' | 'question' | 'abuse' | 'off_topic' | 'greeting' | 'unknown';
export type QuestionTopic = 'item' | 'amount' | 'when' | 'who' | 'other';
export type Collecting = 'when' | 'address' | 'landmark' | 'pincode' | null;

export interface Understanding {
  intent: Intent;
  /** Reply to our confirmation question, if there was one. */
  answer: 'yes' | 'no' | null;
  date: string | null;
  slot: Slot | null;
  address: AddressParts | null;
  asksDiscount: boolean;
  notOrdered: boolean;
  question: QuestionTopic | null;
  language: Lang | null;
  /** LLM only: a short answer to a question or off-topic remark. Goes through the output guard. */
  sideAnswer: string | null;
  /** False = the rules are unsure and the LLM should look at the (masked) text. */
  confident: boolean;
  source: 'rules' | 'llm';
}

export interface UnderstandContext {
  today: string;
  collecting: Collecting;
  hasPending: boolean;
}

// --- STOP. Missing one is a legal problem, so this never depends on the LLM. ---
const STOP_COMMAND = /(?<![\p{L}])STOP(?![\p{L}])/u;
const STOP_PHRASE = word(
  "stop (?:it|this|now|please|pls|messaging|messages?|msgs?|texting|texts?|sending|contacting|whatsapp|bhejna|karo|kar do|calling)|(?:please|pls|plz) stop|unsubscribe|opt\\s?-?out|" +
    "(?:don'?t|dont|do not|never) (?:message|msg|text|contact|whatsapp|send (?:me )?(?:any )?(?:more )?(?:messages?|msgs?|texts?))(?: me)?|remove my number|" +
    '(?:stop|quit|end) (?:all |the |your |these |all these |those )?(?:messages?|msgs?|texts?|spam)|no more (?:messages?|msgs?|texts?)|' +
    'band kar(?:o|do| do| dijiye|iye)(?: \\S+){0,2} (?:messages?|msgs?|sms|whatsapp)|(?:messages?|msgs?|sms|whatsapp)(?: \\S+){0,2} (?:band kar\\S*|mat (?:karo|bhejo|bhejna|karna)|nahi chahiye)|' +
    'बंद कर\\S*(?: \\S+){0,2} (?:मैसेज|मेसेज|संदेश)|(?:मैसेज|मेसेज|संदेश) नहीं चाहिए|' +
    "(?:message|msg|messages|sms|whatsapp)(?: karna| bhejna)? (?:mat|band)(?: karo| bhejo| kar do| karna)?|(?:mat|na) (?:message|msg) (?:karo|bhejo)|स्टॉप|" +
    '(?:मैसेज|मेसेज|संदेश|मैसेज करना|मैसेज भेजना|संदेश भेजना) (?:मत|बंद|न)[^,.।]*|ஸ்டாப்',
);
const STOP_TAMIL = stem('(?:மெசேஜ்|செய்தி|மெசேஜ|செய்திகள்)\\s*(?:அனுப்பாதீ|அனுப்ப வேண்டாம்|அனுப்பாதே|பண்ணாதீ|பண்ண வேண்டாம்|பண்ணாதே|போடாதீ|வேண்டாம்)|நிறுத்துங்கள்|நிறுத்து|message (?:anuppa|pannaa?)(?:dh|th)');
function isStop(text: string): boolean {
  if (/\bbus\s*stop\b/i.test(text)) return false;
  if (/^\W*stop\W*$/i.test(text)) return true;
  if (STOP_COMMAND.test(text) && text !== text.toUpperCase()) return true;
  if (/^STOP\b/.test(text) && tokens(text).length <= 4) return true;
  return has(STOP_PHRASE, text) || has(STOP_TAMIL, text);
}

// --- Yes / no ---
const YES = new Set(
  ('yes yeah yep yup ya yea y ok okay okey k kk sure correct right confirm confirmed fine perfect good great done exactly absolutely agreed 1 ' +
    'haan han haa ha haanji hanji haji ji jee sahi theek thik thk bilkul pakka sahii हाँ हां हा जी सही ठीक बिल्कुल बिलकुल ओके पक्का ' +
    'ஆம் ஆமா ஆமாம் சரி சரிதான் ஓகே சரியானது சரியாக aam aama aamaa amam seri sari sarida ok').split(' '),
);
const NO = new Set(
  'no nope nah nahi nahin nhi nai na galat wrong incorrect not नहीं नही ना गलत இல்லை இல்ல தவறு வேண்டாம் illa illai thappu'.split(' '),
);
const PADDING = new Set(
  ('it is its this that please pls plz do go ahead book thanks thank you sir madam bro bhai bhaiya hai h he hain kar karo kardo do de dijiye dena ' +
    'ye yeh wo the a all proceed details address time slot looks sounds to है हैं कर दो दीजिए करो यह बात धन्यवाद இது அது நன்றி உள்ளது இருக்கிறது செய்யுங்கள் ' +
    'பண்ணுங்க pannunga irukku absolutely').split(' '),
);
/** "Kar do", "go ahead", "செய்யுங்கள்": a go-ahead when we have just asked for one, otherwise nothing. */
const GO_AHEAD = new Set('ahead proceed kar karo kardo do dijiye book कर दो दीजिए करो செய்யுங்கள் பண்ணுங்க pannunga'.split(' '));
function yesNo(text: string, hasPending: boolean): { answer: 'yes' | 'no' | null; pure: boolean } {
  const all = tokens(text);
  if (!all.length) return { answer: /👍|👌|✅|🙏/u.test(text) ? 'yes' : /👎|❌/u.test(text) ? 'no' : null, pure: true };
  const yes = all.some((t) => YES.has(t));
  const no = all.some((t) => NO.has(t));
  const pure = all.every((t) => YES.has(t) || NO.has(t) || PADDING.has(t));
  const goAhead = hasPending && pure && all.some((t) => GO_AHEAD.has(t));
  if (pure) return { answer: no ? 'no' : yes || goAhead ? 'yes' : null, pure: yes || no || goAhead };
  // In a longer message only the first word counts: "yes but evening", "nahi, parso aao".
  const first = all[0]!;
  return { answer: YES.has(first) ? 'yes' : NO.has(first) ? 'no' : null, pure: false };
}

// --- Intents ---
const NOT_ORDERED = word(
  "(?:never|didn'?t|did not|haven'?t|have not|not) (?:ordered|order|placed?|book(?:ed)?|bought|buy)[^,.?]*|not my order|wrong person|" +
    '(?:order|book|mangwaya|mangaya|manga)(?: hi| to)? (?:nahi|nahin|nhi|nai)(?: hi)?(?: kiya| kia| ki| kiye| tha)?|(?:nahi|nahin|nhi) (?:mangwaya|mangaya|manga(?:i|ya)|order kiya)|' +
    '(?:ऑर्डर|आर्डर|ऑडर)(?: ही)?(?: तो)? नहीं(?: ही)? (?:किया|दिया|की)|नहीं (?:मंगवाया|मँगवाया|मंगाया)|order pannala|order panna(?:ve)? ?(?:illa|illai)',
);
const NOT_ORDERED_TA = stem('ஆர்டர் (?:செய்யவில்லை|செய்யவே இல்லை|பண்ணல|பண்ணவில்லை|பண்ணவே இல்ல|கொடுக்கவில்லை|போடவில்லை)');
const CANCEL = word(
  'cancel|cancelled|canceled|cancle|cancell|return it|return this|return the|return karo|return kar do|take it back|send it back|refuse|rejected?|rto|' +
    '(?:wapas|vapas|wapis|vapis|waapas) (?:le|bhej|kar|lo|karo|jao)[^,.]*|रद्द|कैंसिल|कैंसल|(?:वापस|वापिस) (?:ले|भेज|कर)[^,.।]*|cancel pannunga|thiruppi',
);
const CANCEL_TA = stem('ரத்து|கேன்சல்|திருப்பி|திரும்ப அனுப்ப|திரும்ப எடு');
const NOT_WANTED = word(
  "(?:don'?t|dont|do not|no longer|not) (?:want|need|interested)[^,.?]*|not interested|(?:nahi|nahin|nhi|nai) (?:chahiye|chaiye|chahie|chaahiye|lena|lunga|lungi)|" +
    '(?:chahiye|chaiye|lena) (?:nahi|nhi|nahin)|zaroorat nahi|zarurat nahi|नहीं (?:चाहिए|लेना|लूँगा|लूंगा|लूंगी|लूँगी)|ज़रूरत नहीं|जरूरत नहीं|venda?m|venaam|வேண்டாம்',
);
const NOT_CANCEL = word(
  "(?:don'?t|dont|do not|never|mat|na) (?:cancel|return)[^,.]*|(?:cancel|return|wapas|रद्द|कैंसिल) (?:mat|nahi|nhi|na|मत|नहीं|न)[^,.।]*|(?:ரத்து|கேன்சல்|cancel) (?:செய்ய |பண்ண |panna )?(?:வேண்டாம்|vendam|venam)|(?:ரத்து|கேன்சல்) செய்யாதீர்கள்",
);
const PREPAID = word(
  'upi|gpay|g pay|google pay|phone\\s?pe|phonepay|paytm|bhim|prepaid|pre-paid|(?:pay|payment|paid)[^,.]{0,15} (?:online|now|by card|link)|online (?:pay|payment|kar|de|paise)[^,.]*|' +
    'pay (?:kar|karna|karta|karti|online|now)[^,.]*|payment link|pay link|link (?:bhej|send|do)[^,.]*|(?:debit|credit) card|by card|card se|net ?banking|qr(?: code)?|' +
    'ऑनलाइन|ओनलाइन|यूपीआई|पेमेंट लिंक|लिंक भेज[^,.।]*|online-?la|link anuppunga',
);
const PREPAID_TA = stem('ஆன்லைன|யுபிஐ|யூபிஐ|ஜிபே|லிங்க்|கார்டு');
const NOT_PREPAID = word(
  "(?:no|not|don'?t want|cannot|can'?t|can not) (?:to )?(?:pay )?(?:online|upi|prepaid)[^,.]*|(?:online|upi|prepaid)(?: payment| pay)? (?:nahi|nhi|mat|nahin|नहीं|vendam|வேண்டாம்)[^,.]*|ऑनलाइन (?:नहीं|भुगतान नहीं)[^,.।]*|ஆன்லைன் (?:வேண்டாம்|முடியாது)|only cash|cash only|sirf cash|cash hi",
);
const DISCOUNT = word(
  'discounts?|refunds?|refunded|coupons?|cash\\s?back|money back|compensation|(?:\\d+\\s*)?(?:%|percent|rupees|rs) off|free delivery|free shipping|for free|free me|free mein|muft|' +
    'reduce (?:the )?(?:price|amount)|lower (?:the )?price|less price|price kam|(?:paise|paisa|rate|amount) kam|kam (?:karo|kar do|kardo|kar)|sasta|chhoot|chhut|choot|offer|voucher|promo|' +
    'छूट|रिफंड|रिफ़ंड|डिस्काउंट|पैसे वापस|पैसा वापस|कैशबैक|मुफ्त|मुफ़्त|कम करो|कम कर दो|thallupadi',
);
const DISCOUNT_TA = stem('தள்ளுபடி|டிஸ்கவுண்ட்|ரீஃபண்ட்|ரீபண்ட்|பணத்தை திரும்ப|பணம் திரும்ப|பணத்தைத் திருப்பி|இலவச|விலை குறை');
const HUMAN = word(
  "(?:talk|speak|connect|chat)[^,.]{0,12} (?:human|agent|person|someone|executive|manager|representative|support|supervisor|senior)|human|real person|customer care|call me|call back|callback|agent|manager|supervisor|help ?line|" +
    'insaan se|kisi se baat[^,.]*|baat karao|baat karwa[^,.]*|call karo|call kar(?:o| do| lo)?|phone karo|इंसान|कॉल करो|कॉल कीजिए|कॉल करें|बात कर(?:ाओ|वाओ|ाइए|नी है)|मैनेजर|call pannunga',
);
const HUMAN_TA = stem('மனிதர்|அழைக்கவும்|கால் பண்ணுங்க|மேலாளர்|பேச வேண்டும்');
const ABUSE = word(
  "idiots?|useless|stupid|dumb|morons?|fools?|go to hell|to hell|worst|pathetic|bloody|fuck\\w*|f\\*+k?|shit|bullshit|bastards?|asshole|bitch|crap|nonsense|shut up|get lost|leave me alone|wasting my time|waste of time|" +
    'bekaar|bekar|bakwas|bakwaas|pagal|paagal|chutiy\\w*|madarchod|bhenchod|behenchod|bhosdi\\w*|gandu|gaand|saale?|sala|kutte?|kutta|kamine|kamina|haramkhor|harami|bewakoof ho|nikamm\\w*|ullu|dimaa?g mat[^,.]*|pareshan mat[^,.]*|tang (?:mat|kar)[^,.]*|dimaa?g kharab[^,.]*|baar baar (?:message|msg|call)[^,.]*|' +
    'बेकार|पागल|साले|साला|कुत्ते|कमीने|हरामी|चूतिया|चूतिये|मादरचोद|बहनचोद|भोसड़ी\\S*|मूर्ख|बेवकूफ|बकवास|घटिया|परेशान मत[^,.।]*|दिमाग (?:मत|खराब|ख़राब)[^,.।]*|तंग (?:मत|कर)[^,.।]*|loosu|naaye|poda|punda\\S*|otha',
);
const ABUSE_TA = stem('பயனற்ற|முட்டாள்|தொல்லை|லூசு|நாயே|மோசமான|கேவல|பைத்திய|போடா|உதவாக்கரை');
const OFF_TOPIC = word(
  'cricket|match|ipl|score|football|weather|mausam|joke|jokes|movie|film|song|recipe|politics|election|modi|recommend|suggest me|news|stock|bitcoin|homework|poem|girlfriend|marry|who won|capital of|' +
    'accha phone|acha phone|phone batao|konsa phone|मैच|क्रिकेट|मौसम|चुटकुला|फिल्म|फ़िल्म|गाना|समाचार',
);
const OFF_TOPIC_TA = stem('மேட்ச்|கிரிக்கெட்|வானிலை|சினிமா|பாட்டு|ஜோக்|நல்ல போன்');
const WANTS = word(
  "(?:i |we )?(?:do |still )?(?:want|need) (?:it|this|my|the|to)[^,.]*|(?:please |pls )?(?:deliver|redeliver|send|bring|resend) (?:it|again|my|the)?[^,.]*|try again|re-?deliver\\w*|re-?attempt|reschedule|" +
    'chahiye|chaiye|(?:bhej|bhejo|de) (?:do|dena|dijiye)|le lunga|le lungi|lunga|aa jao|चाहिए|भेज दो|भेज दीजिए|भेजिए|आ जाइए|ले लूँगा|ले लूंगा|venum|venu(?:m)?|anuppunga|kondu vaanga',
);
const WANTS_TA = stem('வேண்டும்|வேணும்|அனுப்புங்கள்|வாருங்கள்|கொண்டு வா');
/**
 * A day in one of these is often not the day they want: "tomorrow I am out, the day after is fine",
 * "kal shaadi hai, uske agle din". Rules cannot follow that, so the LLM reads it.
 */
const NOT_SIMPLE = word(
  '(?:the )?(?:next|following|other) day|day following|agle din|agla din|dusre din|doosre din|uske baad|us(?:ke)? agle|busy|meetings?|out of (?:town|station)|i am out|away|free|available|if|unless|except|until|till|or|either|instead|whole day|all day|' +
    'bahar|shaadi|shadi|gaon|agar|warna|jab|tab tak|chhutti|अगले दिन|दूसरे दिन|उसके बाद|बाहर|शादी|गाँव|गांव|अगर|वरना|जब|छुट्टी|adutha|oorla|leave la',
);
const NOT_SIMPLE_TA = stem('அடுத்த|அதுக்கு|அதற்கு|ஊர்ல|ஊரில்|வெளியூர்|வெளியே|கல்யாண|இருந்தால்|பிஸி|அல்லது');
const GREETING = word('hi|hii+|hello|hey|namaste|namaskar|vanakkam|good (?:morning|afternoon|evening)|thanks|thank you|thankyou|thx|shukriya|dhanyavaad|dhanyavad|नमस्ते|नमस्कार|धन्यवाद|शुक्रिया|வணக்கம்|நன்றி|nandri');

const QUESTIONS: [RegExp, QuestionTopic][] = [
  [word('how much|kitn[aei]|amount|total|price|cost|कितन[ाेी]|evlo|evvalavu|எவ்வளவு'), 'amount'],
  [word("who (?:are|is|r)|kaun|kon ho|scam|fraud|fake|genuine|कौन|फ्रॉड|yaaru|yaar neenga|யார்|which company"), 'who'],
  [word('(?:what|which)[^,.?]{0,12} (?:order|item|product|parcel|package|this|is it)|what did i order|kya (?:order|saman|samaan|cheez|parcel|item)|(?:kaunsa|konsa|kaun sa) (?:order|parcel|saman)|kya hai (?:ye|isme|andar)|कौन सा (?:ऑर्डर|पार्सल)|क्या (?:ऑर्डर|सामान|है)|enna (?:order|item|parcel)|என்ன (?:ஆர்டர்|பொருள்|பார்சல்)'), 'item'],
  [word('when|kab|kab tak|कब|कब तक|eppo|eppodhu|எப்போது|எப்போ|what time|where is|kahan hai|kaha hai|status'), 'when'],
];

export function understandByRules(raw: string, ctx: UnderstandContext): Understanding {
  const text = normalise(raw);
  const yn = yesNo(text, ctx.hasPending);
  const base: Understanding = {
    intent: 'unknown', answer: yn.answer, date: null, slot: null, address: null, asksDiscount: false, notOrdered: false, question: null,
    // "Yes, correct" from a Hinglish speaker is not a request to switch to English.
    language: requestedLanguage(text) ?? (yn.pure ? null : detectLanguage(text)),
    sideAnswer: null, confident: true, source: 'rules',
  };
  if (isStop(text)) return { ...base, intent: 'opt_out', answer: null };
  if (yn.pure) return { ...base, confident: yn.answer !== null };

  const expectingAddress = ctx.collecting === 'address' || ctx.collecting === 'pincode' || ctx.collecting === 'landmark';
  const address = parseAddress(text, expectingAddress);
  const rest = address ? withoutAddress(text) : text;
  const when = parseWhen(rest, ctx.today);
  const date = when.date;
  const slot = when.slot ?? (when.anytime && date ? 'morning' : null);
  const asksDiscount = has(DISCOUNT, rest) || has(DISCOUNT_TA, rest);
  const notOrdered = has(NOT_ORDERED, rest) || has(NOT_ORDERED_TA, rest);
  const keepsOrder = has(NOT_CANCEL, rest);
  const cancels = !keepsOrder && (notOrdered || has(CANCEL, rest) || has(CANCEL_TA, rest));
  const notWanted = !keepsOrder && has(NOT_WANTED, rest);
  const prepaid = !has(NOT_PREPAID, rest) && (has(PREPAID, rest) || has(PREPAID_TA, rest));
  const offTopic = has(OFF_TOPIC, rest) || has(OFF_TOPIC_TA, rest);
  const abusive = has(ABUSE, rest) || has(ABUSE_TA, rest);
  const isQuestion = /\?/.test(text);
  const short = tokens(text).length <= 25;
  const found = { ...base, date, slot, asksDiscount, notOrdered };

  if (address) return { ...found, intent: 'address', address, confident: true };
  if (offTopic && !slot && !cancels && !prepaid) return { ...found, date: null, intent: 'off_topic', confident: short };
  if (cancels || (notWanted && !when.mentioned)) {
    return { ...found, intent: 'cancel', confident: short && !when.mentioned && !(isQuestion && !notOrdered) && !prepaid };
  }
  if (prepaid) return { ...found, intent: 'prepaid', confident: short && !when.ambiguous && !(when.mentioned && (has(NOT_SIMPLE, rest) || has(NOT_SIMPLE_TA, rest))) };
  if (date || slot) {
    const simple = tokens(text).length <= 14 && !when.ambiguous && !has(NOT_SIMPLE, rest) && !has(NOT_SIMPLE_TA, rest) && (Boolean(slot) || has(WANTS, rest) || has(WANTS_TA, rest) || tokens(text).length <= 5 || ctx.collecting === 'when');
    return { ...found, intent: 'reschedule', confident: simple && !isQuestion };
  }
  if (has(HUMAN, rest) || has(HUMAN_TA, rest)) return { ...found, intent: 'human', confident: short };
  if (abusive) return { ...found, intent: 'abuse', answer: null, confident: short };
  if (asksDiscount) return { ...found, intent: 'question', question: 'other', answer: null, confident: short };

  // We just asked for one detail and this is not any other request: it is that detail.
  // It may be part of an address, so it stays on our side instead of going to the LLM.
  if (ctx.collecting === 'landmark' && !isQuestion) return { ...found, intent: 'address', address: yn.answer === 'no' ? {} : { landmark: text } };
  if (ctx.collecting === 'address' && !isQuestion && yn.answer !== 'no' && tokens(text).length >= 2) {
    return { ...found, intent: 'address', address: { line1: text.replace(/[.\s]+$/, '') } };
  }

  const topic = QUESTIONS.find(([re]) => has(re, rest))?.[1] ?? null;
  if (topic) return { ...found, intent: 'question', question: topic, confident: tokens(text).length <= 10 };
  if (keepsOrder || has(WANTS, rest) || has(WANTS_TA, rest)) return { ...found, intent: 'wants_delivery', confident: tokens(text).length <= 8 && !when.ambiguous };
  if (has(GREETING, text) && tokens(text).length <= 4) return { ...found, intent: 'greeting' };
  return { ...found, confident: false };
}
