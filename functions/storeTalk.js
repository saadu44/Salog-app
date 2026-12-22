'use strict';
// What the company's shop (store.js) SAYS to a buyer, in the app's second language.
//
// The shop's server writes every sentence in English, once, where it is decided. The Salog Store app
// has two languages, and a person reading it in Hausa was being answered in English whenever the
// server refused something. The app now says which language it is showing (the "X-Lang" header), and
// what is sent back to it passes through hausa() below. A sentence with no Hausa here is sent as it
// is: English is better than nothing, and a test (STORE-23) fails when a sentence the shop can say to
// a buyer has been left out.
//
// The same for the notices pushed to a phone (notice()): each is written here in both languages, and
// sent in the one the phone registered with.
//
// Since 22 December 2026 the app has four more languages (French, Arabic, Yoruba, Igbo). Their words are in
// storeTalkMore.js, keyed by the English here; say(sentence, lang) and notice(kind, lang, v) pick the language.

// Sentences that are always the same.
const SAME = {
  'Something went wrong. Please try again.': 'An sami matsala. Don Allah ka sake gwadawa.',
  'This product is not available': 'Wannan kayan ba ya samuwa',
  'Your account needs an e-mail address to pay': 'Asusunka yana buƙatar adireshin imel kafin a biya',
  'The shop is not taking orders right now.': 'Shagon ba ya karɓar oda a yanzu.',
  'Write your name': 'Rubuta sunanka',
  'We do not deliver to that country. Choose another way to receive your order.': 'Ba ma kai kaya zuwa wannan ƙasar. Zaɓi wata hanyar karɓar odarka.',
  'Choose the country to deliver to': 'Zaɓi ƙasar da za a kai kaya',
  'Write the town or city': 'Rubuta gari ko birni',
  'Everything Salog Store keeps about you, made on request. Amounts are in kobo (100 kobo = 1 naira).': 'Duk abin da Salog Store ke ajiye game da kai, an yi shi bisa buƙatarka. Kuɗi suna a kobo (kobo 100 = naira 1).',
  'This number is on a customer record at the shop. The shop has been told: once it sees it is you, it will join that record to this account. The rest of your details are saved.': 'Wannan lambar tana a rikodin abokin ciniki a shago. An sanar da shagon: idan ya tabbatar kai ne, zai haɗa wannan rikodin da wannan asusun. Sauran bayananka an ajiye su.',
  'Your account is being deleted, so this cannot be done now': 'Ana goge asusunka, don haka ba za a iya yin wannan yanzu ba',
  'Write a mobile number we can reach you on, like 08031234567 (outside Nigeria, with its country code: +44 7700 900123)': 'Rubuta lambar wayar da za a same ka, kamar 08031234567 (a wajen Najeriya, da lambar ƙasar: +44 7700 900123)',
  'Please choose your country.': 'Zaɓi ƙasarka.',
  'Write a phone number we can reach you on': 'Rubuta lambar wayar da za mu same ka',
  'The price has changed. Check the new total.': 'Farashin ya canza. Duba sabon jimillar.',
  'Buying on credit is not available right now': 'Sayen bashi ba ya samuwa a yanzu',
  'Paying when you collect is not offered. Pay in the app.': 'Ba a bayar da biya lokacin ɗauka. Biya a app.',
  'Paying when you collect is only for orders you collect from the shop': 'Biya lokacin ɗauka na odojin da za ka zo ka ɗauka a shago ne kawai',
  'Read the credit terms and accept them first': 'Fara karanta sharuɗɗan bashi ka amince da su',
  'You are already waiting for too many products. Let go of one first.': 'Kana jiran kaya da yawa tuni. Ka bar ɗaya tukuna.',
  'Your saved list is full. Remove one first.': 'Jerin kayan da ka ajiye ya cika. Cire ɗaya tukuna.',
  'You have an order whose payment is overdue. Pay for it before taking more on credit.': 'Kana da odar da lokacin biyanta ya wuce. Ka biya ta kafin ka ƙara karɓar bashi.',
  'Payment could not be started. Please try again.': 'Ba a iya fara biyan ba. Don Allah ka sake gwadawa.',
  'Order not found': 'Ba a sami odar ba',
  'Your order is still being made. Look in your orders in a moment.': 'Ana kan yin odarka. Duba odarka nan da ɗan lokaci.',
  'This order has already been made. Look in your orders.': 'An riga an yi wannan odar. Duba odarka.',
  'Return not found': 'Ba a sami mayarwar ba',
  'Customer not found': 'Ba a sami abokin cinikin ba',
  'Only goods that were handed over can be brought back': 'Kayan da aka riga aka bayar ne kaɗai ake iya mayarwa',
  'A return is already open on this order. Finish it first.': 'Akwai mayarwa a buɗe a kan wannan oda. A gama ta tukuna.',
  'The days for returning goods from this order have passed. Only the owner can take them back now.': 'Kwanakin mayar da kayan wannan oda sun wuce. Mai kamfani ne kaɗai zai iya karɓa yanzu.',
  'There is no money of this order for the company to hand back': 'Babu kuɗin wannan oda da kamfani zai mayar',
  'Only the owner can give a shop customer this much credit': 'Mai kamfani ne kaɗai zai iya ba abokin cinikin shago wannan yawan bashi',
  'This phone number cannot be used here. If it is yours, ask the shop to join your records.': 'Ba za a iya amfani da wannan lambar a nan ba. Idan taka ce, ka tambayi shagon ya haɗa rikodinka.',
  'Choose the customer who is taking it on credit': 'Zaɓi abokin cinikin da yake ɗaukar bashin',
  'Only a manager or the owner can sell on credit at the counter': 'Manaja ko mai kamfani ne kaɗai zai iya sayarwa bashi a shago',
  'This customer has not been allowed credit': 'Ba a ba wa wannan abokin cinikin damar bashi ba',
  'All of it is being paid now: sell it as a paid sale, not on credit': 'Ana biyan duka yanzu: sayar da shi a matsayin wanda aka biya, ba bashi ba',
  'Write the customer\'s name': 'Rubuta sunan abokin cinikin',
  'Write the customer\'s phone number (11 digits, like 08031234567)': 'Rubuta lambar wayar abokin cinikin (lamba 11, kamar 08031234567)',
  'Give the most this customer may owe at one time': 'Rubuta mafi yawan bashin da za a bi shi a lokaci ɗaya',
  'There is no credit note for this order': 'Babu takardar credit note ta wannan odar',
  'There is no credit note for this return yet': 'Babu takardar credit note ta wannan mayarwar tukuna',
  'This order has not been sent yet': 'Ba a aika wannan odar ba tukuna',
  'There is no invoice for an order that has not been paid for': 'Babu takardar oda ga odar da ba a biya ba',
  'This order can no longer be cancelled here. Contact us for help.': 'Ba za a iya soke wannan odar a nan ba yanzu. Tuntuɓe mu don taimako.',
  'This order was paid to the shop directly. Contact the shop to cancel it.': 'An biya wannan odar kai tsaye ga shagon. Tuntuɓi shagon don soke ta.',
  'The shop is not taking returns in the app. Contact the shop.': 'Shagon ba ya karɓar mayar da kaya ta manhaja. Tuntuɓi shagon.',
  'Choose why you are returning the goods': 'Zaɓi dalilin da ya sa kake mayar da kayan',
  'Describe what is wrong with the goods': 'Bayyana abin da ke damun kayan',
  'A return has already been asked for on this order': 'An riga an nemi mayar da kaya a wannan odar',
  'Only an order that has been delivered can be returned': 'Sai odar da aka kai ne kawai za a iya mayar da kayanta',
  'The time for returning goods from this order has passed': 'Lokacin mayar da kayan wannan odar ya wuce',
  'You cannot return more of something than you bought': 'Ba za ka iya mayar da fiye da abin da ka saya ba',
  'Choose the goods you are returning': 'Zaɓi kayan da kake mayarwa',
  'Send a JPEG, PNG or WebP picture': 'Aika hoto na JPEG, PNG ko WebP',
  // returns: asking again, taking a request back, sending the goods, a video
  'This order has had too many return requests. Contact the shop.': 'An nemi mayar da kaya a wannan odar sau da yawa. Tuntuɓi shagon.',
  'There is no return on this order': 'Babu buƙatar mayar da kaya a wannan odar',
  'This return can no longer be cancelled here. Contact the shop.': 'Ba za a iya soke wannan buƙatar a nan ba yanzu. Tuntuɓi shagon.',
  'This return has not been approved': 'Ba a amince da wannan mayarwar ba',
  'Write how you sent the goods back': 'Rubuta yadda ka aika da kayan',
  'Video upload is not available right now': 'Ɗora bidiyo ba ya samuwa a yanzu',
  'Send an MP4 or WebM video': 'Aika bidiyo na MP4 ko WebM',
  'The video is too big (maximum 15 MB)': 'Bidiyon ya yi nauyi (iyaka 15 MB)',
  'The video could not be stored. Try again.': 'Ba a iya adana bidiyon ba. Sake gwadawa.',
  // complaints and support (storeCare.js)
  'Choose what the complaint is about': 'Zaɓi abin da ƙorafin ya shafa',
  'Choose what is wrong with the order': 'Zaɓi abin da ke damun odar',
  'Choose the order you are reporting': 'Zaɓi odar da kake kai ƙara a kanta',
  'Write a short subject': 'Rubuta taƙaitaccen take',
  'Describe the problem in a few words': 'Bayyana matsalar a taƙaice',
  'Only an order that was paid for can be reported': 'Sai odar da aka biya ne kawai za a iya kai ƙara a kanta',
  'You have already reported this order. Open that report to add to it.': 'Ka riga ka kai ƙarar wannan odar. Buɗe waccan ƙarar don ƙara bayani.',
  'You have several complaints still open. Write in one of them, or wait for an answer.': 'Kana da ƙorafe-ƙorafe da dama da ba a gama ba. Rubuta a ɗaya daga cikinsu, ko ka jira amsa.',
  'Your account is being deleted, so it cannot buy on credit now. Try again later if you keep the account.': 'Ana goge asusunka, don haka ba zai iya sayen bashi yanzu ba. Sake gwadawa daga baya idan ka ci gaba da asusun.',
  'Complaint not found': 'Ba a sami ƙorafin ba',
  'Document not found': 'Ba a sami takardar ba',
  'Document upload is not available right now': 'Ɗora takarda ba ya samuwa a yanzu',
  'Send a PDF document': 'Aika takardar PDF',
  'The document is too big (maximum 5 MB)': 'Takardar ta yi nauyi (iyaka 5 MB)',
  'The document could not be stored. Try again.': 'Ba a iya adana takardar ba. Sake gwadawa.',
  'Write a message': 'Rubuta saƙo',
  'This complaint is closed. Open a new one if you still need help.': 'An rufe wannan ƙorafin. Buɗe sabo idan har yanzu kana buƙatar taimako.',
  'This conversation is full. Open a new complaint.': 'Wannan hirar ta cika. Buɗe sabon ƙorafi.',
  'The picture is too big (maximum 6 MB)': 'Hoton ya yi girma (iyaka 6 MB)',
  'The picture could not be stored. Try again.': 'Ba a iya adana hoton ba. Sake gwadawa.',
  'Photo upload is not available right now': 'Ba a iya ɗora hoto a yanzu',
  'This order comes to nothing with that discount code. Contact the shop.': 'Wannan odar ba ta kai komai ba da wannan lambar rangwame. Tuntuɓi shagon.',
  'That discount code is not one of ours': 'Wannan lambar rangwame ba tamu ba ce',
  'That discount code has not started yet': 'Wannan lambar rangwame ba ta fara aiki ba tukuna',
  'That discount code has ended': 'Wannan lambar rangwame ta ƙare',
  'That discount code has been used up': 'An gama amfani da wannan lambar rangwame',
  'You have already used that discount code': 'Ka riga ka yi amfani da wannan lambar rangwame',
  'You have an unpaid order with that discount code. Pay for it or cancel it first.': 'Kana da odar da ba a biya ba mai wannan lambar rangwame. Ka biya ta ko ka soke ta tukuna.',
  'That discount code takes nothing off this order': 'Wannan lambar rangwame ba ta rage komai a wannan odar ba',
  'There is nothing to pay on this order':'Babu abin da za a biya a wannan odar',
  'Write how much you are paying': 'Rubuta adadin da za ka biya',
  'You owe nothing': 'Ba a binka komai',
  'Payment not found': 'Ba a sami biyan ba',
  'Receipt not found': 'Ba a sami rasit ɗin ba',
  'Write the name of your shop or business': 'Rubuta sunan shagonka ko kasuwancinka',
  'A product in your basket is no longer sold. Remove it to continue.': 'Wani kaya a kwandonka ba a sayar da shi yanzu. Cire shi don ci gaba.',
  'This order is too large to make here. Please contact us.': 'Wannan odar ta yi girma da yawa a nan. Don Allah tuntuɓe mu.',
  'Choose how you want to receive your order': 'Zaɓi yadda kake so ka karɓi odarka',
  'That way of receiving an order is not available right now': 'Wannan hanyar karɓar oda ba ta samuwa a yanzu',
  'Choose your state': 'Zaɓi jiharka',
  'Write the address to deliver to': 'Rubuta adireshin da za a kai',
  'Could not get a delivery price right now. Please try again shortly.': 'Ba a iya samun kuɗin kai kaya a yanzu ba. Ka sake gwadawa an jima.',
  'Could not get a delivery price right now.': 'Ba a iya samun kuɗin kai kaya a yanzu ba.',
  'Choose the GIG Logistics branch you will collect from': 'Zaɓi ofishin GIG Logistics da za ka ɗauka',
  'GIG Logistics delivery is not available right now. Choose another way to receive your order.': 'Kawowar GIG Logistics ba ta samuwa a yanzu. Zaɓi wata hanyar karɓar odarka.',
  'Your request is already with us': 'Bukatarka tana hannunmu tuni',
  'You can already buy on credit': 'Ka riga ka sami damar sayen bashi',
  'First tell us about your shop': 'Ka fara gaya mana bayanan shagonka',
  'Your credit is on hold. Contact us for help.': 'An dakatar da bashinka. Tuntuɓe mu don taimako.',
  'You can ask again a week after the last answer': 'Za ka iya sake nema mako guda bayan amsar ƙarshe',
  'You have not been allowed to buy on credit': 'Ba a ba ka damar sayen bashi ba',
  'Something in your basket has just sold out. Check your basket.': 'Wani abu a kwandonka ya ƙare yanzun nan. Duba kwandonka.',
  'This phone could not be set up for notices': 'Ba a iya saita wannan wayar don sanarwa ba',
  // why an account cannot be deleted yet (POST /api/account/delete asks the shop)
  'You still owe money on a Salog Store order. Pay it first, then delete your account.': 'Har yanzu kana da bashin odar Salog Store. Ka fara biya, sannan ka goge asusunka.',
  'You still have a Salog Store order on its way. Wait until it is delivered or cancelled, then delete your account.': 'Har yanzu kana da odar Salog Store da ke kan hanya. Jira sai an kai ta ko an soke ta, sannan ka goge asusunka.',
  'A Salog Store refund is still on its way to you. Try again once it has arrived.': 'Har yanzu ana mayar maka da kuɗin Salog Store. Ka sake gwadawa idan sun iso.',
  'A Salog Store payment is still being returned to you. Try again once it has arrived.': 'Har yanzu ana mayar maka da wani biyan Salog Store. Ka sake gwadawa idan ya iso.',
};

// Sentences with something in them that changes. $1, $2: what the pattern caught, put back as it was.
const SHAPED = [
  [/^A basket can hold at most (\d+) different products$/, 'Kwando ba ya ɗaukar fiye da kaya iri $1'],
  [/^"(.*)" cannot be bought right now\.$/, 'Ba za a iya sayen "$1" a yanzu ba.'],
  [/^That discount code is for orders of (.*) or more of goods$/, 'Wannan lambar rangwame ta odar kaya ne daga $1 zuwa sama'],
  [/^"(.*)" is sold out\.$/, '"$1" ya ƙare.'],
  [/^Only (\d+) of "(.*)" left\.$/, 'Saura $1 kawai na "$2".'],
  [/^"(.*)" is sold from (\d+) up\.$/, 'Ana sayar da "$1" daga $2 zuwa sama.'],
  [/^We do not deliver to (.*) ourselves yet\. Choose another way to receive your order\.$/, 'Ba ma kai kaya zuwa $1 da kanmu tukuna. Zaɓi wata hanyar karɓar odarka.'],
  [/^You still owe (₦[\d,.]+) on Salog Store\. Pay it in full first, then delete your account\.$/, 'Har yanzu ana bin ka $1 a Salog Store. Ka biya duka tukuna, sannan ka goge asusunka.'],
  [/^Only (₦[\d,.]+) is left to pay on this order$/, '$1 kawai ya rage a biya a wannan odar'],
  [/^Pay at least (₦[\d,.]+) at a time, or all that is left$/, 'Ka biya aƙalla $1 a lokaci guda, ko duk abin da ya rage'],
  [/^You owe (₦[\d,.]+)\. Pay that or less\.$/, 'Ana binka $1. Ka biya wannan ko ƙasa da shi.'],
  [/^Pay at least (₦[\d,.]+) at a time, or all you owe$/, 'Ka biya aƙalla $1 a lokaci guda, ko duk abin da ake binka'],
  [/^Some of your orders have been paid in many parts\. Pay (₦[\d,.]+), all you owe, at once\.$/, 'Wasu odojinka an biya su kashi-kashi da yawa. Ka biya $1, duk abin da ake binka, a lokaci guda.'],
  [/^This order has been paid in many parts\. Pay the (₦[\d,.]+) that is left at once\.$/, 'An biya wannan odar kashi-kashi da yawa. Ka biya $1 da ya rage gaba ɗaya.'],
  [/^This order is more than the credit you have left \((\d+) naira\)$/, 'Wannan odar ta fi bashin da ya rage maka (naira $1)'],
];

function hausa(sentence) {
  const s = String(sentence == null ? '' : sentence);
  if (Object.prototype.hasOwnProperty.call(SAME, s)) return SAME[s];
  for (const [shape, ha] of SHAPED) {
    const m = shape.exec(s);
    if (m) return ha.replace(/\$(\d)/g, (_, n) => m[Number(n)]);
  }
  return s;
}
const known = (sentence) => hausa(sentence) !== String(sentence);

// THE OTHER FOUR (French, Arabic, Yoruba, Igbo: storeTalkMore.js). The app sends the one it shows (X-Lang); anything
// else is English.
const more = require('./storeTalkMore');
const LANGS = ['en', 'ha', 'fr', 'ar', 'yo', 'ig'];
const langOf = (x) => { const l = String(x == null ? '' : x).trim().toLowerCase().slice(0, 2); return LANGS.includes(l) ? l : 'en'; };
function say(sentence, lang) {
  const l = langOf(lang), s = String(sentence == null ? '' : sentence);
  if (l === 'en') return s;
  if (l === 'ha') return hausa(s);
  if (Object.prototype.hasOwnProperty.call(more.SAME, s)) return more.SAME[s][l] || s;
  for (const [shape] of SHAPED) {
    const m = shape.exec(s), w = m && more.SHAPED[shape.source];
    if (m) return w && w[l] ? w[l].replace(/\$(\d)/g, (_, n) => m[Number(n)]) : s;
  }
  return s;
}

// What an answer to the app looks like, with its sentences in Hausa: the refusal itself (error,
// message) and, in a priced basket, the list of what is wrong with it.
function answerIn(body, lang) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || langOf(lang) === 'en') return body;
  const w = (x) => say(x, lang);
  const out = Object.assign({}, body);
  if (typeof out.error === 'string') out.error = w(out.error);
  if (typeof out.message === 'string') out.message = w(out.message);
  if (Array.isArray(out.problems)) out.problems = out.problems.map(w);
  if (out.quote && typeof out.quote === 'object' && Array.isArray(out.quote.problems)) out.quote = Object.assign({}, out.quote, { problems: out.quote.problems.map(w) });
  return out;
}
const hausaAnswer = (body) => answerIn(body, 'ha');

// The notices pushed to a phone. v: { amount, days, shop } as words already (amount is "₦5,000").
const NOTICES = {
  PAID: { en: ['Payment received', 'We have your payment. We will start preparing your order.'], ha: ['An karɓi biyanka', 'Mun karɓi kuɗinka. Za mu fara shirya odarka.'] },
  PROCESSING: { en: ['Your order is being prepared', 'We are getting your goods ready.'], ha: ['Ana shirya odarka', 'Muna shirya kayanka.'] },
  SHIPPED: { en: ['Your order is on its way', 'Your goods have left the shop.'], ha: ['Odarka tana kan hanya', 'Kayanka sun bar shago.'] },
  READY_FOR_PICKUP: { en: ['Ready to collect', 'Your order is ready. Come and collect it.'], ha: ['A shirye take', 'Odarka ta shirya. Zo ka ɗauka.'] },
  DELIVERED: { en: ['Order delivered', 'Your order has been delivered. Thank you.'], ha: ['An kai odarka', 'An kai maka odarka. Mun gode.'] },
  CANCELLED: { en: ['Order cancelled', 'Your order has been cancelled. Open the app for details.'], ha: ['An soke odarka', 'An soke odarka. Buɗe manhajar don ganin bayani.'] },
  REFUNDED: { en: ['Money returned', 'Your money has been returned to you.'], ha: ['An mayar da kuɗi', 'An mayar maka da kuɗinka.'] },
  REPAID: { en: ['Payment received', (v) => `We have received ${v.amount} towards your order.`], ha: ['An karɓi biyanka', (v) => `Mun karɓi ${v.amount} na odarka.`] },
  CREDIT_APPROVED: { en: ['You can now buy on credit', (v) => `You may owe up to ${v.amount}, to be paid within ${v.days} days.`], ha: ['Yanzu za ka iya sayen bashi', (v) => `Za ka iya karɓar bashi har ${v.amount}, a biya cikin kwana ${v.days}.`] },
  CREDIT_REFUSED: { en: ['Credit request not approved', 'We could not give you credit this time. You can still buy and pay at once.'], ha: ['Ba a amince da neman bashinka ba', 'Ba mu iya ba ka bashi a wannan karon ba. Za ka iya saya ka biya nan take.'] },
  DAY_SUMMARY: { en: ['The day at the shop', (v) => `${v.day || 'Today'}, up to 8 pm: ${v.amount} received (${v.hand || '₦0'} by hand, ${v.app || '₦0'} in the app). Sales at the counter: ${v.sales || 0}. Past its day on credit: ${v.late || '₦0'}.${v.gaps ? ` ${v.gaps} till(s) closed with a gap.` : ''}`],
    ha: ['Yadda rana ta kasance a shago', (v) => `${v.day || 'Yau'}, zuwa ƙarfe 8 na dare: an karɓi ${v.amount} (${v.hand || '₦0'} da hannu, ${v.app || '₦0'} a app). Sayarwa a shago: ${v.sales || 0}. Bashin da lokacinsa ya wuce: ${v.late || '₦0'}.${v.gaps ? ` Kuɗin masu sayarwa ${v.gaps} bai dace ba.` : ''}`] },
  TILL_SHORT: { en: ['A till did not match', (v) => `A till closed for ${v.day || 'today'} did not come to what was expected. See the tills on the admin page.`],
    ha: ['Kuɗin wani mai sayarwa bai dace ba', (v) => `An rufe kuɗin rana ta ${v.day || 'yau'} amma bai kai abin da ake tsammani ba. Duba a shafin admin.`] },
  ACCOUNT_JOINED: { en: ['Your account at the shop is now in the app', (v) => `What you took on credit at the shop is now shown here, and ${v.amount} of it is added to what you owe in the app.`],
    ha: ['Asusunka na shago yanzu yana cikin app', (v) => `Abin da ka ɗauka bashi a shago yanzu yana nan, kuma an ƙara ${v.amount} a kan bashinka a app.`] },
  COUNTER_SOLD: { en: ['Bought at the shop', (v) => `Your purchase of ${v.amount} at the shop is in your orders, with its receipt. If you did not buy these goods, contact the shop at once.`],
    ha: ['Sayayya a shago', (v) => `Sayayyarka ta ${v.amount} a shago tana cikin odojinka, tare da rasit ɗinta. Idan ba kai ka saya ba, tuntuɓi shagon nan take.`] },
  COUNTER_CREDIT: { en: ['Goods taken on credit at the shop', (v) => `${v.amount} has been added to what you owe, to be paid within ${v.days} days. If you did not take these goods, contact the shop at once.`],
    ha: ['An ɗauki kaya bashi a shago', (v) => `An ƙara ${v.amount} a kan bashinka, a biya cikin kwana ${v.days}. Idan ba kai ka ɗauki kayan ba, tuntuɓi shagon nan take.`] },
  BACK_IN_STOCK: { en: ['Back in stock', (v) => `${v.title || 'A product you asked about'} can be bought again. Order it before it runs out.`],
    ha: ['Ya dawo', (v) => `${v.title || 'Kayan da ka nema'} ya dawo, ana iya saya. Yi oda kafin ya sake ƙarewa.`] },
  LOW_STOCK: { en: ['Running low', (v) => `${v.title || 'A product'}: ${v.left || 'few'} left${v.out ? ' - sold out' : ''}. Order more before buyers find it gone.${v.waiting ? ` ${v.waiting} buyer(s) asked to be told when it is back.` : ''}`],
    ha: ['Kaya ya kusa ƙarewa', (v) => `${v.title || 'Wani kaya'}: saura ${v.left || 'kaɗan'}${v.out ? ' - ya ƙare' : ''}. Ƙara kaya kafin masu saye su same shi babu.${v.waiting ? ` Masu saye ${v.waiting} sun nemi a sanar da su idan ya dawo.` : ''}`] },
  TRADER_DETAILS_CHANGED: { en: ['A trader on credit changed their details', (v) => `${v.who || 'A trader'} changed their name or number${v.was ? ` (number ${v.was})` : ''}${v.owed && v.owed !== '₦0' ? `; they owe ${v.owed}` : ''}. What it was is kept on their record.`],
    ha: ['Ɗan kasuwa mai bashi ya canza bayanansa', (v) => `${v.who || 'Wani ɗan kasuwa'} ya canza sunansa ko lambarsa${v.was ? ` (lamba ${v.was})` : ''}${v.owed && v.owed !== '₦0' ? `; ana binsa ${v.owed}` : ''}. Abin da yake a da an ajiye shi a rikodinsa.`] },
  JOIN_ASKED: { en: ['A customer of the shop opened the app', (v) => `${v.who || 'Someone'} gave the number ${v.phone || ''} in the app, which a shop customer's record has. If it is the same person, join the two (Traders > Ask to be joined).`],
    ha: ['Abokin cinikin shago ya buɗe app', (v) => `${v.who || 'Wani'} ya ba da lambar ${v.phone || ''} a app, wadda rikodin abokin cinikin shago yake da ita. Idan mutum ɗaya ne, haɗa su biyu ('Yan kasuwa > Masu neman haɗawa).`] },
  CREDIT_SUSPENDED: { en: ['Your credit is on hold', 'Contact us about your credit.'], ha: ['An dakatar da bashinka', 'Tuntuɓe mu game da bashinka.'] },
  // goods returned
  RETURN_APPROVED: { en: ['Return approved', 'Send or bring the goods back to the shop. Open the app for details.'], ha: ['An amince da mayar da kaya', 'Aika ko kawo kayan shago. Buɗe manhajar don ganin bayani.'] },
  RETURN_REJECTED: { en: ['Return not approved', 'The shop could not accept your return. Open the app to read why.'], ha: ['Ba a amince da mayar da kaya ba', 'Shagon bai karɓi buƙatarka ta mayar da kaya ba. Buɗe manhajar don ganin dalili.'] },
  RETURN_RECEIVED: { en: ['Returned goods received', (v) => (v.hand ? `The shop will return ${v.amount} to you.` : 'The shop has received the goods you returned.')],
    ha: ['An karɓi kayan da ka mayar', (v) => (v.hand ? `Shagon zai mayar maka da ${v.amount}.` : 'Shagon ya karɓi kayan da ka mayar.')] },
  RETURN_REFUNDED: { en: ['Money returned', (v) => `${v.amount} for the goods you returned has been sent back to you.`], ha: ['An mayar da kuɗi', (v) => `An mayar maka da ${v.amount} na kayan da ka mayar.`] },
  NEW_RETURN: { en: ['A buyer wants to return goods', (v) => `${v.who ? v.who + ' has' : 'A buyer has'} asked to return goods. Open the admin page to answer.`],
    ha: ['Mai saye yana son mayar da kaya', (v) => `${v.who ? v.who + ' ya' : 'Wani mai saye ya'} nemi mayar da kaya. Buɗe shafin admin don amsawa.`] },
  RETURN_REQUESTED: { en: ['Return request received', 'The shop has your request to return goods and will answer it. Nothing is refunded until the goods are back and checked.'],
    ha: ['An karɓi buƙatar mayar da kaya', 'Shagon ya karɓi buƙatarka ta mayar da kaya, zai ba ka amsa. Ba a mayar da kuɗi sai kayan sun dawo an duba su.'] },
  // where an order is
  ORDER_PACKED: { en: ['Your order is packed', 'Your goods are packed and waiting to leave the shop.'], ha: ['An ɗaure odarka', 'An ɗaure kayanka, suna jiran fita daga shago.'] },
  ORDER_OUT: { en: ['Out for delivery', 'Your order is on its way to you today. Keep your phone near.'], ha: ['Odarka tana hanyar isowa', 'Odarka tana kan hanyar zuwa gare ka yau. Ka ajiye wayarka kusa.'] },
  // complaints and support (storeCare.js)
  TICKET_OPENED: { en: ['Complaint received', (v) => `We have your complaint${v.ref ? ' ' + v.ref : ''}. Our team will answer you in the app.`], ha: ['An karɓi ƙorafinka', (v) => `Mun karɓi ƙorafinka${v.ref ? ' ' + v.ref : ''}. Ma'aikatanmu za su ba ka amsa a cikin manhaja.`] },
  SUPPORT_REPLY: { en: ['Support has answered', (v) => `There is a new answer on your complaint${v.ref ? ' ' + v.ref : ''}. Open the app to read it.`], ha: ['Support sun ba da amsa', (v) => `Akwai sabuwar amsa a ƙorafinka${v.ref ? ' ' + v.ref : ''}. Buɗe manhajar don karantawa.`] },
  TICKET_RESOLVED: { en: ['Complaint settled', (v) => `Your complaint${v.ref ? ' ' + v.ref : ''} has been settled. Open the app to read how.`], ha: ['An warware ƙorafinka', (v) => `An warware ƙorafinka${v.ref ? ' ' + v.ref : ''}. Buɗe manhajar don ganin yadda aka yi.`] },
  NEW_TICKET: { en: ['New complaint', (v) => `${v.who ? v.who + ' has' : 'A buyer has'} opened a complaint${v.ref ? ' (' + v.ref + ')' : ''}. Open the admin page to answer.`],
    ha: ['Sabon ƙorafi', (v) => `${v.who ? v.who + ' ya' : 'Wani mai saye ya'} buɗe ƙorafi${v.ref ? ' (' + v.ref + ')' : ''}. Buɗe shafin admin don amsawa.`] },
  NEW_MESSAGE: { en: ['A buyer has written', (v) => `There is a new message on a complaint${v.ref ? ' (' + v.ref + ')' : ''}. Open the admin page to answer.`],
    ha: ['Mai saye ya rubuta', (v) => `Akwai sabon saƙo a wani ƙorafi${v.ref ? ' (' + v.ref + ')' : ''}. Buɗe shafin admin don amsawa.`] },
  // a refund through Paystack that went wrong, or is taking long: the buyer is told plainly and need do nothing
  REFUND_FAILED: { en: ['Your refund did not go through', (v) => `${v.amount} could not be sent back to you yet. You do not need to do anything: the shop has been told and will return it another way or try again.`],
    ha: ['Mayar da kuɗinka bai tafi ba', (v) => `Ba a iya mayar maka da ${v.amount} ba tukuna. Ba sai ka yi komai ba: an sanar da shago, zai mayar ta wata hanya ko ya sake gwadawa.`] },
  REFUND_SLOW: { en: ['Your refund is taking longer than usual', (v) => `${v.amount} is still on its way back to you. The shop is following it up.`],
    ha: ['Mayar da kuɗinka yana ɗaukar lokaci', (v) => `${v.amount} har yanzu yana kan hanyar dawowa gare ka. Shago yana bin sawu.`] },
  REFUND_FAILED_ADMIN: { en: ['A refund failed', (v) => `Paystack could not refund ${v.amount}${v.ref ? ' for ' + v.ref : ''}. Open the admin page: ask Paystack again, or return it yourself.`],
    ha: ['Mayar da kuɗi ya kasa', (v) => `Paystack ya kasa mayar da ${v.amount}${v.ref ? ' na ' + v.ref : ''}. Buɗe shafin admin: sake tambayar Paystack, ko ka mayar da kanka.`] },
  REFUND_SLOW_ADMIN: { en: ['A refund is still pending', (v) => `${v.amount}${v.ref ? ' for ' + v.ref : ''} has not arrived after two days. Open the admin page to follow it up.`],
    ha: ['Mayar da kuɗi yana jira har yanzu', (v) => `${v.amount}${v.ref ? ' na ' + v.ref : ''} bai isa ba bayan kwana biyu. Buɗe shafin admin don bin sawu.`] },
  REFUND_ATTENTION_ADMIN: { en: ['A refund needs attention', (v) => `Paystack needs something from you to refund ${v.amount}${v.ref ? ' for ' + v.ref : ''}. Check your Paystack dashboard.`],
    ha: ['Mayar da kuɗi yana buƙatar kulawa', (v) => `Paystack yana buƙatar wani abu daga gare ka kafin ya mayar da ${v.amount}${v.ref ? ' na ' + v.ref : ''}. Duba dashboard ɗin Paystack.`] },
  TICKET_OVERDUE: { en: ['A buyer has waited too long', (v) => `Complaint${v.ref ? ' ' + v.ref : ''} is past its response target. Open the admin page to answer.`],
    ha: ['Mai saye ya daɗe yana jira', (v) => `Ƙorafi${v.ref ? ' ' + v.ref : ''} ya wuce lokacin amsarsa. Buɗe shafin admin don amsawa.`] },
  TICKET_ESCALATED: { en: ['A complaint was escalated', (v) => `Complaint${v.ref ? ' ' + v.ref : ''} has been made urgent. Open the admin page to see why.`],
    ha: ['An ɗaga wani ƙorafi', (v) => `An mayar da ƙorafi${v.ref ? ' ' + v.ref : ''} na gaggawa. Buɗe shafin admin don ganin dalili.`] },
  CHARGEBACK_OPENED: { en: ['A bank is disputing a payment', (v) => `A chargeback of ${v.amount}${v.ref ? ' on ' + v.ref : ''} was opened. Answer it in your Paystack dashboard before its date, with the invoice and proof of delivery.`],
    ha: ['Banki yana ƙalubalantar wani biya', (v) => `An buɗe chargeback na ${v.amount}${v.ref ? ' a ' + v.ref : ''}. Ka amsa shi a dashboard ɗin Paystack kafin lokacinsa, da takardar oda da shaidar kaiwa.`] },
  CHARGEBACK_RESOLVED: { en: ['A chargeback was resolved', (v) => `The dispute of ${v.amount}${v.ref ? ' on ' + v.ref : ''} has ended at Paystack. Open the admin page and record whether it was won or lost.`],
    ha: ['An kammala wani chargeback', (v) => `Ƙalubalen ${v.amount}${v.ref ? ' a ' + v.ref : ''} ya ƙare a Paystack. Buɗe shafin admin ka rubuta ko an ci ko an faɗi.`] },
  OPS_ALERT: { en: ['The shop\'s server had a problem', (v) => `Something failed${v.ref ? ' (' + v.ref + ')' : ''}. Open the admin page, Settings, to see what and when.`],
    ha: ['Server ɗin shago ya sami matsala', (v) => `Wani abu ya kasa${v.ref ? ' (' + v.ref + ')' : ''}. Buɗe shafin admin, Settings, don ganin me da yaushe.`] },
  // to the company's own people (store.js: tellCompany)
  NEW_ORDER: { en: [(v) => (v.credit ? 'New order on credit' : 'New order, paid'), (v) => `${v.amount}${v.who ? ' from ' + v.who : ''}. Open the admin page to prepare it.`],
    ha: [(v) => (v.credit ? 'Sabuwar oda ta bashi' : 'Sabuwar oda, an biya'), (v) => `${v.amount}${v.who ? ' daga ' + v.who : ''}. Buɗe shafin admin don shirya ta.`] },
  DUE_SOON: { en: ['Payment due soon', (v) => `${v.amount} is due in ${v.days} day${v.days === 1 ? '' : 's'}.`], ha: ['Lokacin biya ya kusa', (v) => `Saura kwana ${v.days} a biya ${v.amount}.`] },
  OVERDUE: { en: ['Payment overdue', (v) => `${v.amount} is past its date. Please pay now.`], ha: ['Lokacin biya ya wuce', (v) => `Lokacin biyan ${v.amount} ya wuce. Don Allah ka biya yanzu.`] },
};
function notice(kind, lang, v) {
  const n = NOTICES[kind];
  if (!n) return null;
  const l = langOf(lang);
  const [title, body] = (l === 'en' || l === 'ha') ? n[l] : ((more.NOTICES[l] || {})[kind] || n.en);
  const words = (w) => (typeof w === 'function' ? w(v || {}) : w);
  return { title: words(title), body: words(body) };
}

module.exports = { hausa, hausaAnswer, known, notice, NOTICES, SAME, LANGS, langOf, say, answerIn, SHAPED, PAID_PAGE: more.PAID_PAGE };
