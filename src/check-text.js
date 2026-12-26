/** Every word on the 2-minute check, in both languages. Keep the two in step. */

const inr = (v, d = 0) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d }).format(v);
/** Rounded down, so a price limit never overstates what the van is worth. */
const lakhs = (v) => inr(Math.floor(v / 1000) / 100, 2);
const money = (v) => `₹${inr(v)}`;

export const TEXT = {
  en: {
    pageTitle: 'Will an electric van pay? — CarbonRoute',
    title: 'Will an electric van pay for you?',
    lede: 'Four questions about one of your vans. Free. If the answer is no, we will say no.',
    km: 'km', kg: 'kg', money,
    lakh: (v) => `₹${lakhs(v)} lakh`,
    tonnes: (v) => `${inr(v, 1)} t`,
    time: (m) => (m === 0 ? 'Day one' : m > 240 ? 'Never' : m < 24 ? `${Math.ceil(m)} months` : `${inr(m / 12, 1)} years`),
    ask: {
      km: 'How far does it drive in a day?', load: 'What is the heaviest load it carries?', fuelSpend: 'What do you spend on its fuel in a month?',
      days: 'How many days a month does it work?', evPrice: 'Electric van price', oldPrice: 'Price of the new fuel van you would buy instead',
      resale: 'What your old van would sell for', charger: 'Charger and wiring', years: 'Years you would keep it', rate: 'Loan interest a year',
    },
    hint: {
      load: 'An electric van of this size takes 1,000 kg.', evPrice: 'Starts at a website price for a Tata Ace EV 1000. Type your dealer’s quote.',
      oldPrice: 'Starts at a website price for a Tata Intra V30.', guess: 'Our guess. Change it.',
    },
    fuelType: 'Fuel', carrier: { diesel: 'Diesel', petrol: 'Petrol', cng: 'CNG' },
    more: 'Prices and loan', modeName: 'What you are deciding', mode: { new: 'Buying a van anyway', replace: 'Selling a working van' },
    range: (lo, hi) => `Enter a number from ${inr(lo)} to ${inr(hi)}.`,
    waiting: 'Fill in the questions and your answer appears here.',
    saves: 'saved a month', costs: 'extra cost a month', back: 'to earn back, with interest', most: 'is the most it is worth to you', co2: 'CO₂e a year',
    odd: (kmpl) => `Your numbers work out to ${inr(kmpl, 1)} km for each litre or kilo of fuel. That looks unusual. Please check the distance and the fuel money.`,
    stop: (n) => `It would need ${n} fast-charging stop${n > 1 ? 's' : ''} during the day. We have counted the cost and the time. Make sure there is a charger on your way.`,
    wrong: (ok, all) => `What if we are wrong? It still pays in ${ok} of ${all} tests`,
    stress: {
      fuel: 'Fuel gets 10% cheaper', mileage: 'You really burn 17% less fuel than you entered', power: 'Electricity gets 20% dearer',
      price: 'The electric van costs 10% more', days: 'It works one day in five less', upkeep: 'It saves nothing on repairs', driver: 'Driver time saved is worth nothing',
    },
    share: 'Send on WhatsApp',
    diary: 'Want a surer answer? Write down two real weeks in the Van Diary.',
    full: 'Have a whole fleet? Plan it in the full app.',
    limits: 'This is an estimate. The fuel money is yours; the electric side is calculated for a loaded van in town traffic. Insurance, tax, subsidies, a new battery and the final resale value are not counted. Get a written quote before you buy.',
    privacy: 'Your numbers stay on this phone and in the link you choose to share.',
    answer: (r, a) => {
      if (r.blockers.includes('load')) return { title: 'No. It is too heavy.', text: `Your van carries ${inr(a.load)} kg. This electric van takes ${inr(r.capacityKg)} kg. You would need a second trip or a bigger one.` };
      if (r.verdict === 'cannot') return { title: 'No. There is not enough time to charge.', text: 'It could not be full again by the next morning.' };
      if (r.verdict === 'switch') return { title: 'Yes. Go electric.', text: `It earns back the extra money, and still does in all ${r.tests.length} of our tests.` };
      if (r.verdict === 'close') return { title: 'Yes, at the right price.', text: r.safePrice > 0 ? `Try to pay under ₹${lakhs(r.safePrice)} lakh. Then it pays back within ${a.years} years even if one thing goes wrong.` : 'It only pays if everything goes to plan.' };
      return { title: 'Not yet. Keep your van.', text: r.kmNeeded && r.kmNeeded < 100
        ? `At ${inr(a.km)} km a day it does not pay back within ${a.years} years. It would need about ${inr(Math.ceil(r.kmNeeded))} km a day.`
        : `It does not pay back within ${a.years} years.` };
    },
  },
  hi: {
    pageTitle: 'क्या इलेक्ट्रिक वैन फ़ायदे की है? — CarbonRoute',
    title: 'क्या इलेक्ट्रिक वैन आपके लिए फ़ायदे की है?',
    lede: 'अपनी एक वैन के बारे में चार सवालों के जवाब दें। मुफ़्त। अगर जवाब "नहीं" है, तो हम "नहीं" ही कहेंगे।',
    km: 'किमी', kg: 'किलो', money,
    lakh: (v) => `₹${lakhs(v)} लाख`,
    tonnes: (v) => `${inr(v, 1)} टन`,
    time: (m) => (m === 0 ? 'पहले दिन से' : m > 240 ? 'कभी नहीं' : m < 24 ? `${Math.ceil(m)} महीने` : `${inr(m / 12, 1)} साल`),
    ask: {
      km: 'वैन एक दिन में कितना चलती है?', load: 'सबसे ज़्यादा कितना वज़न उठाती है?', fuelSpend: 'महीने में इसके ईंधन पर कितना खर्च होता है?',
      days: 'महीने में कितने दिन चलती है?', evPrice: 'इलेक्ट्रिक वैन की कीमत', oldPrice: 'इसकी जगह जो नई ईंधन वाली वैन लेते, उसकी कीमत',
      resale: 'पुरानी वैन कितने में बिकेगी', charger: 'चार्जर और वायरिंग', years: 'कितने साल रखेंगे', rate: 'लोन पर सालाना ब्याज',
    },
    hint: {
      load: 'इस साइज़ की इलेक्ट्रिक वैन 1,000 किलो उठाती है।', evPrice: 'यह Tata Ace EV 1000 की वेबसाइट वाली कीमत है। अपने डीलर की कीमत लिखें।',
      oldPrice: 'यह Tata Intra V30 की वेबसाइट वाली कीमत है।', guess: 'यह हमारा अंदाज़ा है। इसे बदल लें।',
    },
    fuelType: 'ईंधन', carrier: { diesel: 'डीज़ल', petrol: 'पेट्रोल', cng: 'CNG' },
    more: 'कीमत और लोन', modeName: 'आप क्या सोच रहे हैं', mode: { new: 'नई वैन लेनी ही है', replace: 'चलती वैन बेचनी है' },
    range: (lo, hi) => `${inr(lo)} से ${inr(hi)} के बीच की संख्या लिखें।`,
    waiting: 'सवालों के जवाब भरें, नतीजा यहाँ दिखेगा।',
    saves: 'हर महीने की बचत', costs: 'हर महीने का अतिरिक्त खर्च', back: 'में पैसा वसूल, ब्याज समेत', most: 'से ज़्यादा न दें', co2: 'CO₂e हर साल',
    odd: (kmpl) => `आपके हिसाब से वैन एक लीटर या एक किलो ईंधन में ${inr(kmpl, 1)} किमी चलती है। यह अजीब लगता है। दूरी और ईंधन का खर्च फिर से देख लें।`,
    stop: (n) => `दिन में ${n} बार फ़ास्ट चार्ज करना होगा। इसका खर्च और समय हमने जोड़ लिया है। देख लें कि रास्ते में चार्जर हो।`,
    wrong: (ok, all) => `अगर हम ग़लत हों तो? ${all} में से ${ok} जाँच में फिर भी फ़ायदा`,
    stress: {
      fuel: 'ईंधन 10% सस्ता हो जाए', mileage: 'असल में ईंधन 17% कम लगता हो', power: 'बिजली 20% महंगी हो जाए',
      price: 'इलेक्ट्रिक वैन 10% महंगी मिले', days: 'पाँच में से एक दिन काम कम हो', upkeep: 'मरम्मत में कोई बचत न हो', driver: 'ड्राइवर के बचे समय से कोई फ़ायदा न हो',
    },
    share: 'WhatsApp पर भेजें',
    diary: 'और पक्का जवाब चाहिए? वैन डायरी में अपने दो असली हफ़्ते लिखें।',
    full: 'कई गाड़ियाँ हैं? पूरे ऐप में प्लान बनाएँ (अंग्रेज़ी में)।',
    limits: 'यह एक अनुमान है। ईंधन का खर्च आपका अपना है; बिजली का खर्च शहर में लदी हुई वैन के हिसाब से निकाला गया है। बीमा, टैक्स, सब्सिडी, नई बैटरी और बाद में बेचने की कीमत इसमें नहीं है। खरीदने से पहले लिखित कोटेशन लें।',
    privacy: 'आपके नंबर इसी फ़ोन में और आपके भेजे गए लिंक में ही रहते हैं।',
    answer: (r, a) => {
      if (r.blockers.includes('load')) return { title: 'नहीं। वज़न ज़्यादा है।', text: `आपकी वैन ${inr(a.load)} किलो उठाती है। यह इलेक्ट्रिक वैन ${inr(r.capacityKg)} किलो तक उठाती है। दूसरा चक्कर या बड़ी गाड़ी चाहिए होगी।` };
      if (r.verdict === 'cannot') return { title: 'नहीं। चार्ज करने का समय कम है।', text: 'अगली सुबह तक बैटरी पूरी नहीं भर पाएगी।' };
      if (r.verdict === 'switch') return { title: 'हाँ। इलेक्ट्रिक ले लें।', text: `अतिरिक्त पैसा वसूल हो जाता है, और हमारी सभी ${r.tests.length} जाँचों में भी।` };
      if (r.verdict === 'close') return { title: 'हाँ, अगर कीमत सही हो।', text: r.safePrice > 0 ? `₹${lakhs(r.safePrice)} लाख से कम में लेने की कोशिश करें। तब एक चीज़ गड़बड़ हो जाए, तो भी ${a.years} साल में पैसा वसूल है।` : 'फ़ायदा तभी है जब सब कुछ ठीक चले।' };
      return { title: 'अभी नहीं। अपनी वैन रखें।', text: r.kmNeeded && r.kmNeeded < 100
        ? `रोज़ ${inr(a.km)} किमी पर ${a.years} साल में पैसा वसूल नहीं होता। रोज़ करीब ${inr(Math.ceil(r.kmNeeded))} किमी चलना चाहिए।`
        : `${a.years} साल में पैसा वसूल नहीं होता।` };
    },
  },
};
