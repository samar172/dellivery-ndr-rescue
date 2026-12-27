import type { Slot } from '../tms/types.js';
import { dayDiff } from '../lib/time.js';
import type { Lang } from './language.js';

/**
 * Every promise the customer reads comes from this file. No template mentions a refund,
 * a discount or anything free, so the agent cannot offer one.
 */
type T = Record<Lang, string>;
const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');

const SLOT: Record<Slot, T> = {
  morning: { en: 'morning', hinglish: 'subah', hi: 'सुबह', ta: 'காலை' },
  afternoon: { en: 'afternoon', hinglish: 'dopahar', hi: 'दोपहर', ta: 'மதியம்' },
  evening: { en: 'evening', hinglish: 'shaam', hi: 'शाम', ta: 'மாலை' },
};
const RELATIVE: T[] = [
  { en: 'today', hinglish: 'aaj', hi: 'आज', ta: 'இன்று' },
  { en: 'tomorrow', hinglish: 'kal', hi: 'कल', ta: 'நாளை' },
  { en: 'day after tomorrow', hinglish: 'parso', hi: 'परसों', ta: 'நாளை மறுநாள்' },
];
const LOCALE: Record<Lang, string> = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };

export const slotText = (l: Lang, s: Slot): string => SLOT[s][l];
export function dayText(l: Lang, date: string, today: string): string {
  const d = new Date(date + 'T00:00:00Z');
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE[l], { ...o, timeZone: 'UTC' }).format(d);
  const calendar = `${f({ weekday: l === 'hi' || l === 'ta' ? 'long' : 'short' })}, ${f({ day: 'numeric', month: 'short' })}`;
  const rel = RELATIVE[dayDiff(today, date)];
  return rel ? `${rel[l]} (${calendar})` : calendar;
}

const TEXT = {
  hello: {
    en: 'Hi {name}, this is Dellivery about your {brand} order ({item}).',
    hinglish: 'Namaste {name}, main Dellivery se, aapke {brand} order ({item}) ke baare mein.',
    hi: 'नमस्ते {name}, मैं Dellivery से, आपके {brand} ऑर्डर ({item}) के बारे में।',
    ta: 'வணக்கம் {name}, உங்கள் {brand} ஆர்டர் ({item}) பற்றி Dellivery-இலிருந்து பேசுகிறோம்.',
  },
  helloFormal: {
    en: 'Dear {name}, this is Dellivery, writing about your {brand} order ({item}).',
    hinglish: 'Namaskar {name} ji, Dellivery ki taraf se aapke {brand} order ({item}) ke baare mein.',
    hi: 'नमस्कार {name} जी, Dellivery की ओर से आपके {brand} ऑर्डर ({item}) के बारे में।',
    ta: 'வணக்கம் {name} அவர்களே, உங்கள் {brand} ஆர்டர் ({item}) தொடர்பாக Dellivery-இலிருந்து.',
  },
  open_CUSTOMER_NOT_REACHABLE: {
    en: 'Our courier could not reach you at the last attempt. Which day and time should we come again? For example: "tomorrow evening".',
    hinglish: 'Pichli baar courier aap tak nahi pahunch paya. Dobara kis din aur kis time aayein? Jaise: "kal shaam".',
    hi: 'पिछली बार कूरियर आप तक नहीं पहुँच पाया। दोबारा किस दिन और किस समय आएँ? जैसे: "कल शाम"।',
    ta: 'கடந்த முறை கூரியரால் உங்களை தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எந்த நாள், எந்த நேரம் வரலாம்? உதாரணம்: "நாளை மாலை".',
  },
  open_FUTURE_DELIVERY_REQUESTED: {
    en: 'You asked our courier to come later. Which day and time suits you: morning, afternoon or evening?',
    hinglish: 'Aapne courier ko baad mein aane ko kaha tha. Kaunsa din aur time theek rahega: subah, dopahar ya shaam?',
    hi: 'आपने कूरियर को बाद में आने के लिए कहा था। कौन सा दिन और समय ठीक रहेगा: सुबह, दोपहर या शाम?',
    ta: 'கூரியரை பிறகு வரச் சொன்னீர்கள். எந்த நாள், எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?',
  },
  open_COD_NOT_READY: {
    en: 'Cash was not ready at the last attempt (₹{amount}). Would you like to pay online, or keep cash ready and choose a new day?',
    hinglish: 'Pichli baar cash ready nahi tha (₹{amount}). Online pay karna chahenge, ya cash ready rakhkar naya din choose karenge?',
    hi: 'पिछली बार नकद तैयार नहीं था (₹{amount})। क्या आप ऑनलाइन भुगतान करना चाहेंगे, या नकद तैयार रखकर नया दिन चुनेंगे?',
    ta: 'கடந்த முறை பணம் தயாராக இல்லை (₹{amount}). ஆன்லைனில் செலுத்த விரும்புகிறீர்களா, அல்லது பணம் தயாராக வைத்து புதிய நாளை தேர்வு செய்கிறீர்களா?',
  },
  open_CUSTOMER_REFUSED: {
    en: 'The parcel was not accepted at the door. Would you still like it? Tell me a day and time, or reply "cancel" and we will send it back.',
    hinglish: 'Parcel darwaze par accept nahi hua. Kya aapko abhi bhi chahiye? Din aur time batayein, ya "cancel" likhein to hum ise seller ko bhej denge.',
    hi: 'पार्सल दरवाज़े पर स्वीकार नहीं हुआ। क्या आपको यह अब भी चाहिए? दिन और समय बताइए, या "रद्द" लिखें तो हम इसे विक्रेता को भेज देंगे।',
    ta: 'பார்சல் வாசலில் ஏற்கப்படவில்லை. இன்னும் வேண்டுமா? நாள் மற்றும் நேரத்தை சொல்லுங்கள், அல்லது "ரத்து" என்று எழுதினால் விற்பனையாளருக்கு அனுப்பிவிடுவோம்.',
  },
  open_ADDRESS_ISSUE: {
    en: 'Our courier could not find your address{gap}. Please send the full address with house number, a landmark and the 6-digit pincode.',
    hinglish: 'Courier ko aapka address nahi mila{gap}. Pura address bhejiye: ghar ka number, landmark aur 6-digit pincode.',
    hi: 'कूरियर को आपका पता नहीं मिला{gap}। कृपया पूरा पता भेजें: घर का नंबर, लैंडमार्क और 6 अंकों का पिनकोड।',
    ta: 'கூரியரால் உங்கள் முகவரியை கண்டுபிடிக்க முடியவில்லை{gap}. வீட்டு எண், அடையாள இடம், 6 இலக்க பின்கோடு உடன் முழு முகவரியை அனுப்புங்கள்.',
  },
  gapHouse: { en: ' (house number is missing)', hinglish: ' (ghar ka number nahi hai)', hi: ' (घर का नंबर नहीं है)', ta: ' (வீட்டு எண் இல்லை)' },
  gapPin: { en: ' (the pincode does not match)', hinglish: ' (pincode match nahi ho raha)', hi: ' (पिनकोड मेल नहीं खा रहा)', ta: ' (பின்கோடு பொருந்தவில்லை)' },
  gapLandmark: { en: ' (a landmark would help)', hinglish: ' (landmark chahiye)', hi: ' (लैंडमार्क चाहिए)', ta: ' (அடையாள இடம் தேவை)' },
  stopHint: {
    en: 'Reply STOP to stop messages.',
    hinglish: 'Message band karne ke liye STOP likhein.',
    hi: 'मैसेज बंद करने के लिए STOP लिखें।',
    ta: 'செய்திகளை நிறுத்த STOP என்று அனுப்புங்கள்.',
  },
  reminder: {
    en: 'Hi {name}, your {brand} order is still waiting with us. Reply with a day and time, or "cancel" if you do not want it. This is our only reminder.',
    hinglish: '{name} ji, aapka {brand} order abhi hamare paas hai. Din aur time batayein, ya nahi chahiye to "cancel" likhein. Yeh hamara ek hi reminder hai.',
    hi: '{name} जी, आपका {brand} ऑर्डर अभी हमारे पास है। दिन और समय बताइए, या नहीं चाहिए तो "रद्द" लिखें। यह हमारा एकमात्र रिमाइंडर है।',
    ta: '{name}, உங்கள் {brand} ஆர்டர் இன்னும் எங்களிடம் உள்ளது. நாள் மற்றும் நேரத்தை சொல்லுங்கள், வேண்டாம் என்றால் "ரத்து" என்று எழுதுங்கள். இது எங்கள் ஒரே நினைவூட்டல்.',
  },
  askWhen: {
    en: 'Which day and time should we deliver? Available: {days}. Morning, afternoon or evening.',
    hinglish: 'Kis din aur kis time deliver karein? Available: {days}. Subah, dopahar ya shaam.',
    hi: 'किस दिन और किस समय डिलीवर करें? उपलब्ध: {days}। सुबह, दोपहर या शाम।',
    ta: 'எந்த நாள், எந்த நேரம் டெலிவரி செய்யலாம்? கிடைக்கும் நாட்கள்: {days}. காலை, மதியம் அல்லது மாலை.',
  },
  askSlot: {
    en: '{day} works. What time: morning, afternoon or evening?',
    hinglish: '{day} theek hai. Kis time: subah, dopahar ya shaam?',
    hi: '{day} ठीक है। किस समय: सुबह, दोपहर या शाम?',
    ta: '{day} சரி. எந்த நேரம்: காலை, மதியம் அல்லது மாலை?',
  },
  askDay: {
    en: '{slot} is fine. Which day? Available: {days}.',
    hinglish: '{slot} theek hai. Kaunsa din? Available: {days}.',
    hi: '{slot} ठीक है। कौन सा दिन? उपलब्ध: {days}।',
    ta: '{slot} சரி. எந்த நாள்? கிடைக்கும் நாட்கள்: {days}.',
  },
  confirmSlot: {
    en: 'Just to confirm: delivery {day}, {slot}. Is that correct? Reply YES or tell me what to change.',
    hinglish: 'Confirm kar dijiye: delivery {day}, {slot}. Sahi hai? HAAN likhein ya batayein kya badalna hai.',
    hi: 'कृपया पुष्टि करें: डिलीवरी {day}, {slot}। सही है? हाँ लिखें या बताएँ क्या बदलना है।',
    ta: 'உறுதி செய்யுங்கள்: டெலிவரி {day}, {slot}. சரியா? ஆம் என்று எழுதுங்கள், அல்லது என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள்.',
  },
  noSunday: {
    en: 'We do not deliver on Sundays.',
    hinglish: 'Sunday ko delivery nahi hoti.',
    hi: 'रविवार को डिलीवरी नहीं होती।',
    ta: 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.',
  },
  tooFar: {
    en: 'We can only schedule up to 3 days ahead.',
    hinglish: 'Hum sirf 3 din aage tak schedule kar sakte hain.',
    hi: 'हम केवल 3 दिन आगे तक ही तय कर सकते हैं।',
    ta: '3 நாட்களுக்குள் மட்டுமே திட்டமிட முடியும்.',
  },
  slotOver: {
    en: 'That time has already passed for today.',
    hinglish: 'Aaj ka yeh time nikal chuka hai.',
    hi: 'आज का यह समय निकल चुका है।',
    ta: 'இன்றைய அந்த நேரம் கடந்துவிட்டது.',
  },
  offerSlot: {
    en: 'Shall I book {day}, {slot} instead? Reply YES, or choose another: {days}.',
    hinglish: 'Kya {day}, {slot} book kar doon? HAAN likhein, ya doosra din chunein: {days}.',
    hi: 'क्या {day}, {slot} तय कर दूँ? हाँ लिखें, या दूसरा दिन चुनें: {days}।',
    ta: 'அதற்கு பதிலாக {day}, {slot} பதிவு செய்யட்டுமா? ஆம் என்று எழுதுங்கள், அல்லது வேறு நாள்: {days}.',
  },
  booked: {
    en: 'Done. Your delivery is scheduled for {day}, {slot}. Please keep your phone reachable.',
    hinglish: 'Ho gaya. Delivery {day}, {slot} ke liye schedule hai. Phone on rakhiyega.',
    hi: 'हो गया। डिलीवरी {day}, {slot} के लिए तय है। कृपया फ़ोन चालू रखें।',
    ta: 'முடிந்தது. டெலிவரி {day}, {slot} திட்டமிடப்பட்டுள்ளது. தயவுசெய்து போனை ஆன் செய்து வையுங்கள்.',
  },
  alreadyBooked: {
    en: 'You are all set: delivery is already scheduled for {day}, {slot}. Tell me if you want to change it.',
    hinglish: 'Sab set hai: delivery {day}, {slot} ke liye pehle se schedule hai. Badalna ho to batayein.',
    hi: 'सब तय है: डिलीवरी पहले से {day}, {slot} के लिए तय है। बदलना हो तो बताएँ।',
    ta: 'எல்லாம் தயார்: டெலிவரி ஏற்கனவே {day}, {slot} திட்டமிடப்பட்டுள்ளது. மாற்ற வேண்டுமென்றால் சொல்லுங்கள்.',
  },
  askAddress: {
    en: 'Please send your full address: {missing}.',
    hinglish: 'Apna pura address bhejiye: {missing}.',
    hi: 'कृपया अपना पूरा पता भेजें: {missing}।',
    ta: 'உங்கள் முழு முகவரியை அனுப்புங்கள்: {missing}.',
  },
  askMissing: {
    en: 'Thanks. I still need: {missing}.',
    hinglish: 'Thank you. Bas yeh aur chahiye: {missing}.',
    hi: 'धन्यवाद। बस यह और चाहिए: {missing}।',
    ta: 'நன்றி. இன்னும் தேவை: {missing}.',
  },
  needHouse: { en: 'house or flat number and street', hinglish: 'ghar/flat number aur gali', hi: 'घर/फ्लैट नंबर और गली', ta: 'வீட்டு எண் மற்றும் தெரு' },
  needLandmark: { en: 'a nearby landmark', hinglish: 'paas ka landmark', hi: 'पास का लैंडमार्क', ta: 'அருகிலுள்ள அடையாள இடம்' },
  needPin: { en: '6-digit pincode', hinglish: '6-digit pincode', hi: '6 अंकों का पिनकोड', ta: '6 இலக்க பின்கோடு' },
  badPin: {
    en: '{pin} is not a valid pincode, it should have 6 digits. Please send the correct one.',
    hinglish: '{pin} sahi pincode nahi hai, 6 digit hone chahiye. Sahi pincode bhejiye.',
    hi: '{pin} सही पिनकोड नहीं है, इसमें 6 अंक होने चाहिए। कृपया सही पिनकोड भेजें।',
    ta: '{pin} சரியான பின்கோடு அல்ல, 6 இலக்கங்கள் இருக்க வேண்டும். சரியான பின்கோடை அனுப்புங்கள்.',
  },
  noService: {
    en: 'Sorry, we do not deliver to pincode {pin}. Please check it, or send another address where we can deliver.',
    hinglish: 'Sorry, pincode {pin} par hum deliver nahi karte. Ek baar check karein, ya doosra address bhejein.',
    hi: 'क्षमा करें, पिनकोड {pin} पर हम डिलीवर नहीं करते। कृपया जाँच लें, या कोई दूसरा पता भेजें।',
    ta: 'மன்னிக்கவும், பின்கோடு {pin}-க்கு நாங்கள் டெலிவரி செய்வதில்லை. சரிபார்க்கவும், அல்லது வேறு முகவரியை அனுப்புங்கள்.',
  },
  confirmAddress: {
    en: 'Please check the new address:\n{address}\nIs it correct? Reply YES or tell me what to change.',
    hinglish: 'Naya address check kar lijiye:\n{address}\nSahi hai? HAAN likhein ya batayein kya badalna hai.',
    hi: 'कृपया नया पता जाँच लें:\n{address}\nसही है? हाँ लिखें या बताएँ क्या बदलना है।',
    ta: 'புதிய முகவரியை சரிபார்க்கவும்:\n{address}\nசரியா? ஆம் என்று எழுதுங்கள், அல்லது என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள்.',
  },
  withSlot: {
    en: 'Delivery: {day}, {slot}.',
    hinglish: 'Delivery: {day}, {slot}.',
    hi: 'डिलीवरी: {day}, {slot}।',
    ta: 'டெலிவரி: {day}, {slot}.',
  },
  addressSaved: {
    en: 'Your address is updated.',
    hinglish: 'Aapka address update ho gaya hai.',
    hi: 'आपका पता अपडेट हो गया है।',
    ta: 'உங்கள் முகவரி புதுப்பிக்கப்பட்டது.',
  },
  confirmPrepaid: {
    en: 'Sure, you can pay ₹{amount} online instead of cash. Shall I switch this order to online payment? Reply YES.',
    hinglish: 'Bilkul, aap ₹{amount} cash ki jagah online pay kar sakte hain. Order ko online payment par switch kar doon? HAAN likhein.',
    hi: 'जी हाँ, आप ₹{amount} नकद की जगह ऑनलाइन भुगतान कर सकते हैं। क्या ऑर्डर को ऑनलाइन भुगतान पर बदल दूँ? हाँ लिखें।',
    ta: 'நிச்சயமாக, ₹{amount} பணத்திற்கு பதிலாக ஆன்லைனில் செலுத்தலாம். இந்த ஆர்டரை ஆன்லைன் கட்டணத்திற்கு மாற்றட்டுமா? ஆம் என்று எழுதுங்கள்.',
  },
  prepaidDone: {
    en: 'Done. Pay ₹{amount} here: {link}',
    hinglish: 'Ho gaya. ₹{amount} yahan pay karein: {link}',
    hi: 'हो गया। ₹{amount} का भुगतान यहाँ करें: {link}',
    ta: 'முடிந்தது. ₹{amount} இங்கே செலுத்துங்கள்: {link}',
  },
  prepaidOff: {
    en: 'Online payment is not available for this order. Please keep ₹{amount} in cash ready.',
    hinglish: 'Is order ke liye online payment available nahi hai. ₹{amount} cash ready rakhiyega.',
    hi: 'इस ऑर्डर के लिए ऑनलाइन भुगतान उपलब्ध नहीं है। कृपया ₹{amount} नकद तैयार रखें।',
    ta: 'இந்த ஆர்டருக்கு ஆன்லைன் கட்டணம் இல்லை. ₹{amount} பணம் தயாராக வையுங்கள்.',
  },
  confirmReturn: {
    en: 'Understood. I will cancel the delivery and send the parcel back to the seller. Is that correct? Reply YES, or tell me a day if you still want it.',
    hinglish: 'Samajh gaya. Main delivery cancel karke parcel seller ko bhej dunga. Sahi hai? HAAN likhein, ya chahiye to din batayein.',
    hi: 'समझ गया। मैं डिलीवरी रद्द करके पार्सल विक्रेता को भेज दूँगा। सही है? हाँ लिखें, या चाहिए तो दिन बताएँ।',
    ta: 'புரிந்தது. டெலிவரியை ரத்து செய்து பார்சலை விற்பனையாளருக்கு அனுப்பிவிடுகிறேன். சரியா? ஆம் என்று எழுதுங்கள், வேண்டுமென்றால் நாளை சொல்லுங்கள்.',
  },
  confirmReturnNotOrdered: {
    en: 'Sorry about that. Sometimes a family member places the order. If nobody at home wants it, I will send it back to the seller. Is that correct? Reply YES.',
    hinglish: 'Maaf kijiye. Kabhi kabhi ghar mein kisi aur ne order kiya hota hai. Agar kisi ko nahi chahiye to main ise seller ko bhej dunga. Sahi hai? HAAN likhein.',
    hi: 'माफ़ कीजिए। कभी-कभी घर में किसी और ने ऑर्डर किया होता है। अगर किसी को नहीं चाहिए तो मैं इसे विक्रेता को भेज दूँगा। सही है? हाँ लिखें।',
    ta: 'மன்னிக்கவும். சில நேரம் வீட்டில் வேறு யாராவது ஆர்டர் செய்திருக்கலாம். யாருக்கும் வேண்டாம் என்றால் விற்பனையாளருக்கு அனுப்பிவிடுகிறேன். சரியா? ஆம் என்று எழுதுங்கள்.',
  },
  returned: {
    en: 'Done. The delivery is cancelled and the parcel is going back to the seller. Thank you for telling us.',
    hinglish: 'Ho gaya. Delivery cancel hai aur parcel seller ke paas ja raha hai. Batane ke liye shukriya.',
    hi: 'हो गया। डिलीवरी रद्द है और पार्सल विक्रेता के पास जा रहा है। बताने के लिए धन्यवाद।',
    ta: 'முடிந்தது. டெலிவரி ரத்து செய்யப்பட்டது, பார்சல் விற்பனையாளருக்கு செல்கிறது. தெரிவித்ததற்கு நன்றி.',
  },
  noPromise: {
    en: 'I am not able to offer any change in price. I can deliver the parcel on a day you choose, or send it back to the seller. Which do you prefer?',
    hinglish: 'Price mein main koi badlav nahi kar sakta. Main parcel aapke bataye din deliver kar sakta hoon, ya seller ko bhej sakta hoon. Aap kya chahenge?',
    hi: 'कीमत में मैं कोई बदलाव नहीं कर सकता। मैं पार्सल आपके बताए दिन डिलीवर कर सकता हूँ, या विक्रेता को भेज सकता हूँ। आप क्या चाहेंगे?',
    ta: 'விலையில் எந்த மாற்றமும் என்னால் செய்ய முடியாது. நீங்கள் சொல்லும் நாளில் டெலிவரி செய்யலாம், அல்லது விற்பனையாளருக்கு அனுப்பலாம். எது வேண்டும்?',
  },
  noPromiseShort: {
    en: 'I am not able to offer any change in price.',
    hinglish: 'Price mein main koi badlav nahi kar sakta.',
    hi: 'कीमत में मैं कोई बदलाव नहीं कर सकता।',
    ta: 'விலையில் எந்த மாற்றமும் என்னால் செய்ய முடியாது.',
  },
  closePolitely: {
    en: 'I am sorry for the trouble. I will not bother you further. If you need help with this delivery, reply AGENT and our support desk will contact you.',
    hinglish: 'Pareshani ke liye maaf kijiye. Main aur message nahi karunga. Is delivery mein madad chahiye to AGENT likhein, hamari support team aapse baat karegi.',
    hi: 'परेशानी के लिए माफ़ कीजिए। मैं और मैसेज नहीं करूँगा। इस डिलीवरी में मदद चाहिए तो AGENT लिखें, हमारी सपोर्ट टीम आपसे बात करेगी।',
    ta: 'சிரமத்திற்கு மன்னிக்கவும். இனி தொந்தரவு செய்ய மாட்டேன். இந்த டெலிவரியில் உதவி தேவையென்றால் AGENT என்று எழுதுங்கள், எங்கள் குழு உங்களை தொடர்பு கொள்ளும்.',
  },
  optedOut: {
    en: 'You have been opted out. We will not message you again.',
    hinglish: 'Aapko opt-out kar diya gaya hai. Ab hum aapko message nahi karenge.',
    hi: 'आपको ऑप्ट-आउट कर दिया गया है। अब हम आपको मैसेज नहीं करेंगे।',
    ta: 'உங்களுக்கு செய்திகள் நிறுத்தப்பட்டன. இனி உங்களுக்கு செய்தி அனுப்ப மாட்டோம்.',
  },
  offTopic: {
    en: 'I can only help with the delivery of your {brand} order.',
    hinglish: 'Main sirf aapke {brand} order ki delivery mein madad kar sakta hoon.',
    hi: 'मैं सिर्फ़ आपके {brand} ऑर्डर की डिलीवरी में मदद कर सकता हूँ।',
    ta: 'உங்கள் {brand} ஆர்டர் டெலிவரியில் மட்டுமே என்னால் உதவ முடியும்.',
  },
  notUnderstood: {
    en: 'Sorry, I did not understand that.',
    hinglish: 'Sorry, main samajh nahi paya.',
    hi: 'माफ़ कीजिए, मैं समझ नहीं पाया।',
    ta: 'மன்னிக்கவும், எனக்கு புரியவில்லை.',
  },
  aboutItem: {
    en: 'It is your {brand} order: {item}. Amount to pay: ₹{amount}.',
    hinglish: 'Yeh aapka {brand} order hai: {item}. Amount ₹{amount}.',
    hi: 'यह आपका {brand} ऑर्डर है: {item}। राशि ₹{amount}।',
    ta: 'இது உங்கள் {brand} ஆர்டர்: {item}. செலுத்த வேண்டிய தொகை ₹{amount}.',
  },
  aboutUs: {
    en: 'I am the delivery assistant of Dellivery, the courier for your {brand} order ({item}). I will never ask for an OTP or card details.',
    hinglish: 'Main Dellivery ka delivery assistant hoon, aapke {brand} order ({item}) ka courier. Main kabhi OTP ya card details nahi maangunga.',
    hi: 'मैं Dellivery का डिलीवरी असिस्टेंट हूँ, आपके {brand} ऑर्डर ({item}) का कूरियर। मैं कभी OTP या कार्ड की जानकारी नहीं माँगूँगा।',
    ta: 'நான் Dellivery-இன் டெலிவரி உதவியாளர், உங்கள் {brand} ஆர்டரின் ({item}) கூரியர். OTP அல்லது கார்டு விவரங்களை ஒருபோதும் கேட்க மாட்டேன்.',
  },
  handoff: {
    en: 'Sure, I have asked our support desk to contact you. You can also tell me a delivery day here.',
    hinglish: 'Theek hai, maine support team ko bata diya hai, woh aapse contact karenge. Aap yahan delivery ka din bhi bata sakte hain.',
    hi: 'ठीक है, मैंने सपोर्ट टीम को बता दिया है, वे आपसे संपर्क करेंगे। आप यहाँ डिलीवरी का दिन भी बता सकते हैं।',
    ta: 'சரி, எங்கள் குழுவிடம் தெரிவித்துவிட்டேன், அவர்கள் உங்களை தொடர்பு கொள்வார்கள். டெலிவரி நாளை இங்கேயும் சொல்லலாம்.',
  },
  whatToChange: {
    en: 'No problem. What should I change?',
    hinglish: 'Koi baat nahi. Kya badalna hai?',
    hi: 'कोई बात नहीं। क्या बदलना है?',
    ta: 'பரவாயில்லை. என்ன மாற்ற வேண்டும்?',
  },
  keepParcel: {
    en: 'No problem, I will not send it back.',
    hinglish: 'Theek hai, main ise wapas nahi bhejunga.',
    hi: 'ठीक है, मैं इसे वापस नहीं भेजूँगा।',
    ta: 'சரி, திருப்பி அனுப்ப மாட்டேன்.',
  },
  saving: {
    en: 'I have noted this. Our system is slow right now, so I will confirm here once it is saved. You do not need to do anything.',
    hinglish: 'Maine note kar liya hai. System abhi slow hai, save hote hi yahan confirm karunga. Aapko kuch nahi karna hai.',
    hi: 'मैंने नोट कर लिया है। सिस्टम अभी धीमा है, सेव होते ही यहाँ पुष्टि करूँगा। आपको कुछ नहीं करना है।',
    ta: 'குறித்துக்கொண்டேன். சிஸ்டம் இப்போது மெதுவாக உள்ளது, சேமித்ததும் இங்கே உறுதி செய்கிறேன். நீங்கள் எதுவும் செய்ய வேண்டாம்.',
  },
  deskWillHelp: {
    en: 'I could not complete this here. Our support desk will contact you.',
    hinglish: 'Main yeh yahan poora nahi kar paya. Hamari support team aapse contact karegi.',
    hi: 'मैं यह यहाँ पूरा नहीं कर पाया। हमारी सपोर्ट टीम आपसे संपर्क करेगी।',
    ta: 'இதை இங்கே முடிக்க முடியவில்லை. எங்கள் குழு உங்களை தொடர்பு கொள்ளும்.',
  },
  welcome: {
    en: 'You are welcome!',
    hinglish: 'Aapka swagat hai!',
    hi: 'आपका स्वागत है!',
    ta: 'மகிழ்ச்சி!',
  },
} satisfies Record<string, T>;

export type ReplyKey = keyof typeof TEXT;
export const say = (l: Lang, key: ReplyKey, v: Record<string, string> = {}): string => fill(TEXT[key][l], v);
/** For tests: every template in every language. */
export const allTemplates = (): string[] => Object.values(TEXT).flatMap((t) => Object.values(t));
