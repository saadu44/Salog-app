'use strict';
const { qrRows } = require('./qr');
const { nairaWords } = require('./words');
const { paperMail, ADDRESS: MAIL_ADDRESS } = require('./storeMail');
// THE COMPANY'S OWN SHOP ("Salog Store"), 10 December 2026.
//
// A second app, on the same accounts as Salog, in which only the company sells. That makes it a
// much smaller thing than the marketplace in index.js, and this file keeps it apart from it:
//   - one seller, so no seller accounts, no payouts, no commission;
//   - the buyer's money goes to the company, which is also who sends the goods, so nothing is held
//     for anyone (no escrow, no release, no disputes between two users). A payment that cannot
//     become an order is refunded; so is a paid order the company cancels.
//   - the goods (store_products) and the shop's settings (store_settings/main) are written only
//     through the admin routes here; a client reads them through this server and can write nothing.
//
// What it shares with the marketplace is handed in by index.js (createStore(deps)): the database,
// the Paystack call and the refund helpers, the GIG Logistics price quote, and the photo store.
// Nothing here reads a secret or the environment.
//
// MONEY is in kobo, whole numbers, everywhere in this file. Every price and every delivery fee a
// buyer is charged is worked out here from what the database says at that moment - what the app
// sends is a list of product ids and quantities and where the goods are going, never an amount.
//
// AN ORDER (store_orders/{id}; the id is also its Paystack reference, "STO-...") goes:
//   AWAITING_PAYMENT -> PAID -> PROCESSING -> SHIPPED | READY_FOR_PICKUP -> DELIVERED
//   AWAITING_PAYMENT -> EXPIRED (not paid in time) | CANCELLED (by the buyer, before paying)
//   paid, but cannot be an order / cancelled by the company -> REFUND_PENDING -> REFUNDED
// Stock is taken when the payment arrives, in the same transaction that marks the order PAID; if
// there is not enough left by then, the payment is given back.
//
// An order taken ON CREDIT (pay: 'CREDIT') skips AWAITING_PAYMENT: it is accepted at checkout and
// starts at PAID - "accepted, to be prepared" - with its debt beside it (creditState: OWED, then
// SETTLED when paid for, or VOID if the company cancels it first). See CREDIT below.

const STATUSES = ['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED', 'CANCELLED', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED'];
// what the company may move an order to, from where it stands
const NEXT = {
  PAID: ['PROCESSING'],
  PROCESSING: ['SHIPPED', 'READY_FOR_PICKUP'],
  SHIPPED: ['DELIVERED'],
  READY_FOR_PICKUP: ['DELIVERED'],
};
const METHODS = ['GIGL', 'COMPANY', 'PICKUP', 'ABROAD'];
// WHOLESALE (10 December 2026). The company sells to traders, by the carton, the dozen, the bag. So a
// product says what ONE of it is (`unit`, and `unitSize`: how many pieces are in it), the fewest that
// can be ordered (`minQty`), and may give a lower price from a certain number up (`tiers`). A
// quantity, a price and stock are always counted in units, never in pieces.
const UNITS = ['piece', 'carton', 'dozen', 'pack', 'bag', 'bundle', 'roll', 'crate'];
const MAX_LINES = 30, MAX_QTY = 10000, MAX_PRICE_KOBO = 100000000000;   // a thousand million naira
const MAX_ORDER_KOBO = 100000000000000;   // a million million naira: far below where whole numbers stop being exact
const MAX_TIERS = 5;
// CREDIT. A trader may ask to buy now and pay later; only the company can allow it, with a limit and
// a number of days to pay. What a buyer owes is the sum of their orders taken on credit and not yet
// paid for (store_buyers/{uid}.owedKobo, changed only together with the order it comes from).
const CREDIT_STATES = ['NONE', 'REQUESTED', 'APPROVED', 'REFUSED', 'SUSPENDED'];
const MAX_WAITS = 50, MAX_SAVED = 200;   // "tell me when it is back" asks, and saved products, per buyer
const waitId = (productId, uid) => `${productId}__${uid}`;
// An order on credit may be paid off in parts: at most this many payments, none smaller than this
// (unless it is all that is left). The last payment allowed must be for everything still owed.
const MAX_PAYMENTS = 40, MIN_PART_KOBO = 100000;   // 1,000 naira
// the Paystack reference of a payment that settles an order taken on credit: the order's id and a tail
const REPAY = /^(STO-[0-9A-Z]+-[0-9A-F]{10})-R[0-9a-f]{8}$/;
// the Paystack reference of ONE payment towards everything a trader owes ("Pay what I owe"): spread over their orders when it arrives
const DEBT = /^STO-DEBT-[0-9A-F]{16}$/;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}$/;
const WEBSITE = /^https?:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/[^\s"'<>]*)?$/;
const REFUND_IN_FLIGHT = ['pending', 'processing', 'needs-attention'];
const MAX_REFUND_ATTEMPTS = 12;

const DEFAULT_SETTINGS = {
  storeName: 'Salog Store',
  open: true,                    // false: the shop shows its goods but takes no orders
  closedNote: '',
  notice: '',                    // a short line the app shows at the top of its front page, to everyone ('' = none)
  categories: [],
  payWindowHours: 24,            // an order not paid within this long is EXPIRED
  // payLater: buyers who collect may choose to pay at the shop when they come (the order is held holdHours for them;
  // its goods are NOT set aside until it is paid - paid-by-hand at the counter refuses what is no longer in stock)
  pickup: { enabled: false, address: '', note: '', payLater: false, holdHours: 48 },
  company: { enabled: false, fees: [], otherStatesKobo: null, note: '', includedKg: 0, perKgKobo: 0 },   // fees: [{ state, feeKobo }]
  gigl: { enabled: false, sellerUid: '' },   // sellerUid: the Salog account whose GIGL pickup details the parcels leave from
  // DELIVERY OUTSIDE NIGERIA (22 Dec 2026): the countries the company sends to - each with its fee (up to includedKg; each kilo
  // above it perKgKobo more) and how long it takes, in its own words. Only the countries chosen here are offered; none, none.
  abroad: { enabled: false, countries: [], note: '', includedKg: 0, perKgKobo: 0 },   // countries: [{ code: 'NE', feeKobo, days }]
  credit: { enabled: false, minPartKobo: MIN_PART_KOBO, terms: '' },    // true: traders may ask to buy on credit (each one still has to be allowed);
  // terms: the company's credit terms - when there are any, a trader asks for credit only by accepting them (see /credit/request)
  // how the app shows how many are in stock: 'EXACT' (88 bags), 'FEW' ("In stock", and "Only 4 left" when few remain), 'HIDDEN' ("In stock")
  stockShow: 'EXACT',
  app: { minVersion: 0 },
  // true: the Salog app shows a row of the shop's goods in its marketplace, each opening the shop
  // inside Salog (the same screens as the Salog Store app, without credit). Off until the company
  // is ready to take orders from there.
  salog: { showShelf: false },
  // how a buyer reaches the shop about an order: a number to call, and one for WhatsApp (digits, with the country code)
  contact: { phone: '', whatsapp: '' },
  // what stands at the head and foot of every invoice and receipt: the company's registered name,
  // its address, its tax number if it has one, and a closing line ("Goods sold are not returnable")
  // payInstructions: how to pay what is owed (printed only while something is owed);
  // returnPolicy: the company's words on returns and refunds
  // rollMm: how wide the paper of the shop's receipt printer is, in millimetres - ANY width from 40 to 120 (58 and 80 are the
  //   common ones; the company is not tied to either) - for the small receipt printed at the counter.
  // printAs: which paper a sale at the counter opens on, ready to print: 'ROLL' (the small receipt) or 'PAGE' (the full page,
  //   for an ordinary printer). Both can always be printed, whichever this says.
  invoice: { legalName: '', address: '', taxId: '', footer: '', payInstructions: '', returnPolicy: '', rollMm: 80, printAs: 'PAGE' },
  // The rest of who the company is, as it stands on its papers. Every word of it is the
  // administrator's: nothing here has a value until one is typed. `logo`: the address of a picture
  // sent through the shop's own image upload. `officer`: the name printed under "Authorised by".
  profile: { rcNo: '', businessAddress: '', state: '', country: '', email: '', website: '', logo: '', seal: '', officer: '' },
  // Returns asked for in the app. Off until the company switches it on; `days`: how long after an
  // order was delivered its buyer may still ask to return goods from it. Both are the company's to set.
  returns: { enabled: false, days: 7 },
  // VAT. OFF unless the company's accountant says it must be charged. When on, the shop's prices are
  // taken to INCLUDE it: nothing a buyer pays changes - each order records how much of its total is
  // VAT (not on goods marked zero-rated; on the delivery fee only if said), its invoice says so, and
  // the books keep that part apart from sales. vatBp: the rate in hundredths of a percent (750 = 7.5%).
  tax: { vatEnabled: false, vatBp: 750, vatOnDelivery: false },
  // What waits for a second person. purchaseOrders: goods are received only against an approved purchase order (the owner
  // excepted). expensesAboveKobo: an expense of this much or more, recorded by anyone but the owner, waits for the owner -
  // null: none waits. Both off until the company wants them.
  approvals: { purchaseOrders: false, expensesAboveKobo: null },
  // CUSTOMER SERVICE: within how many hours a buyer who is waiting should have an answer, by the ticket's priority (storeCare.js)
  support: { urgentHours: 1, highHours: 2, normalHours: 24, lowHours: 48 },
  // WHO MAY MOVE MONEY, AND HOW SURELY IT IS THEM (see "the second step", at the gate):
  //   require2fa: every change that touches money or the shop's settings needs a sign-in with a second step;
  //   twoPeopleAboveKobo: a hand-back of this much or more is recorded by someone OTHER than whoever completed the return (null: no such rule).
  //   ownerCreditAboveKobo: a customer of the shop alone (no app) given a limit of this much or more - when made, or
  //     when their credit is given or raised - waits for the OWNER: anyone else's word is not enough (0: every one;
  //     null: no such rule). Staff could otherwise make up a customer, give them credit and hand the goods out.
  security: { require2fa: false, twoPeopleAboveKobo: null, ownerCreditAboveKobo: 0 },
};
// The longest each written setting may be, and what the admin page calls it (for "... is too long").
const SETTING_LENGTHS = {
  storeName: [60, 'The store name'], closedNote: [300, 'The note shown while the shop is closed'], notice: [200, 'The notice at the top of the app'],
  'invoice.legalName': [120, 'The registered company name'], 'invoice.address': [200, 'The registered office address'], 'invoice.taxId': [40, 'The TIN'],
  'invoice.footer': [200, 'The invoice footer'], 'invoice.payInstructions': [400, 'The payment instructions'], 'invoice.returnPolicy': [400, 'The return and refund policy'],
  'profile.rcNo': [30, 'The registration number (RC)'], 'profile.businessAddress': [200, 'The business address'], 'profile.state': [60, 'The state'], 'profile.country': [60, 'The country'],
  'profile.email': [120, 'The e-mail address'], 'profile.website': [120, 'The website'], 'profile.logo': [400, 'The logo'], 'profile.seal': [400, 'The company seal'], 'profile.officer': [80, 'The authorised officer\'s name'],
  'contact.phone': [20, 'The telephone number'], 'contact.whatsapp': [20, 'The WhatsApp number'],
  'pickup.address': [300, 'The pickup address'], 'pickup.note': [300, 'The pickup note'], 'company.note': [300, 'The delivery note'],
};
// How a payment the company received itself came: in cash, into its bank account, or on its POS machine.
const HAND_METHODS = ['CASH', 'TRANSFER', 'POS'];
// RETURNING GOODS. Why a buyer says they are returning them; and the states a return goes through:
//   REQUESTED -> APPROVED (bring them back) or REJECTED
//   APPROVED  -> the goods come back and are looked at -> the money goes back THE WAY IT CAME:
//                REFUNDING  (paid through Paystack: refunded there, followed up until it arrives)
//                REFUND_DUE (paid to the company by hand: the company returns it and records that)
//                REFUNDED   (taken on credit and still owed: taken off the debt - nothing to send)
//   REFUNDING, REFUND_DUE -> REFUNDED
const RETURN_REASONS = ['DAMAGED', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'WRONG_SIZE', 'MISSING_ITEMS', 'NOT_WORKING', 'CHANGED_MIND', 'OTHER'];
const RETURN_STATES = ['REQUESTED', 'APPROVED', 'REJECTED', 'REFUNDING', 'REFUND_DUE', 'REFUNDED', 'CANCELLED'];   // (CANCELLED: taken back by the buyer before the company answered)
// A return that ended with nothing given back: another may be asked for on the same order (at most MAX_RETURN_TRIES in all).
const RETURN_OVER = ['REJECTED', 'CANCELLED'], MAX_RETURN_TRIES = 3;
// SEVERAL RETURNS FROM ONE ORDER, one after another: when a return is finished (REFUNDED) what is left of the
// order may be asked about again - never more of anything, in all, than was bought (order.returnedQty counts
// what has come back), and never more money, in all, than was paid. One return is open at a time.
const RETURN_DONE = ['REJECTED', 'CANCELLED', 'REFUNDED'], MAX_RETURNS = 12;
const UNDONE_STATES = ['CANCELLED', 'REFUND_PENDING', 'REFUNDED'];   // an order that was cancelled: its money goes back, or has
// a refund through Paystack still not arrived after this long is said to the company's people (once)
const REFUND_SLOW_MS = 48 * 3600000;
// WHERE AN ORDER IS, between two of its states: packed (while being prepared), out for delivery (once sent).
const STAGES = ['PACKED', 'OUT_FOR_DELIVERY'];
const RETURN_OPEN = ['REQUESTED', 'APPROVED', 'REFUNDING', 'REFUND_DUE'];
const DAY_MS = 86400000;

const talk = require('./storeTalk');

function createStore(deps) {
  const { db, paystack, askForRefund, verifyRefundByReference, refundRowState, quoteGiglDelivery, listInOrder, r2Config, presign, crypto, nowMs } = deps;
  // WHAT A PERSON WRITES IS TEXT: a string, or a number written as one. Anything else sent where text is asked for - an
  // object, a list, true - is nothing, not "[object Object]" or "true" kept on an order, a product or a note (22 Dec 2026:
  // the audit sent every field of every route the wrong kind of value, and found 163 such places).
  const asText = (v) => (typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : ''));
  const clip = (v, n) => deps.clip(asText(v), n);
  const log = deps.log || console;
  const fetchFn = deps.fetch || fetch;
  // The app says which of its languages it is showing (the X-Lang header: en, ha, fr, ar, yo or ig); what it is told is
  // said in that one (storeTalk.js). The admin page sends no such header and is answered in English.
  const langIn = (res) => { try { return talk.langOf(res && res.req && typeof res.req.get === 'function' ? res.req.get('x-lang') : ''); } catch (e) { return 'en'; } };
  const fail = (res, code, msg) => deps.fail(res, code, talk.say(msg, langIn(res)));
  const answer = (res, body) => talk.answerIn(body, langIn(res));

  // (a whole number of kobo that a computer holds exactly: 1e21 is "whole" to JavaScript but not exact, and is no amount)
  const wholeKobo = (v) => { const n = Number(v); return Number.isSafeInteger(n) ? n : NaN; };
  // A DAY as the admin page sends one ("2026-02-28") - and a real one: "2026-02-31" and "2026-13-45" have its shape, and
  // were taken (the first as the 3rd of March, the second as no time at all) until the audit of 22 December 2026.
  const realDay = (v) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const t = Date.parse(v + 'T00:00:00Z');
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
  };
  const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const idOk = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);

  // ---------------------------------------------------------------- settings
  let settingsCache = null, settingsAt = 0;
  function cleanSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const pickup = obj(r.pickup), company = obj(r.company), gigl = obj(r.gigl), abroad = obj(r.abroad);
    const codes = new Set();
    const countries = (Array.isArray(abroad.countries) ? abroad.countries : []).map((c) => ({ code: String((c && c.code) || '').toUpperCase(), feeKobo: wholeKobo(c && c.feeKobo), days: clip(c && c.days, 60) }))
      .filter((c) => c.code !== 'NG' && countryName(c.code) && c.feeKobo >= 0 && c.feeKobo <= MAX_PRICE_KOBO && !codes.has(c.code) && codes.add(c.code)).slice(0, 100);
    const seen = new Set();
    const fees = (Array.isArray(company.fees) ? company.fees : []).map((f) => ({ state: clip(f && f.state, 60), feeKobo: wholeKobo(f && f.feeKobo) }))
      .filter((f) => f.state && f.feeKobo >= 0 && f.feeKobo <= MAX_PRICE_KOBO && !seen.has(fold(f.state)) && seen.add(fold(f.state))).slice(0, 60);
    const other = company.otherStatesKobo === null || company.otherStatesKobo === undefined || company.otherStatesKobo === '' ? null : wholeKobo(company.otherStatesKobo);
    const cats = new Set();
    // a whole number from `least` to `most`, or `otherwise` when it is anything else
    const within = (v, least, most, otherwise) => { const n = v === '' || v === null || v === undefined ? NaN : wholeKobo(v); return n >= least && n <= most ? n : otherwise; };
    const hours = Math.floor(Number(r.payWindowHours));
    return {
      storeName: clip(r.storeName, 60) || DEFAULT_SETTINGS.storeName,
      open: r.open !== false,
      closedNote: clip(r.closedNote, 300),
      notice: clip(r.notice, 200),
      categories: (Array.isArray(r.categories) ? r.categories : []).map((c) => clip(c, 40)).filter((c) => c && !cats.has(fold(c)) && cats.add(fold(c))).slice(0, 40),
      payWindowHours: hours >= 1 && hours <= 168 ? hours : DEFAULT_SETTINGS.payWindowHours,
      pickup: { enabled: pickup.enabled === true, address: clip(pickup.address, 300), note: clip(pickup.note, 300), payLater: pickup.payLater === true, holdHours: within(pickup.holdHours, 1, 168, 48) },
      stockShow: ['EXACT', 'FEW', 'HIDDEN'].includes(r.stockShow) ? r.stockShow : 'EXACT',
      company: { enabled: company.enabled === true, fees, otherStatesKobo: other !== null && other >= 0 && other <= MAX_PRICE_KOBO ? other : null, note: clip(company.note, 300),
        includedKg: within(company.includedKg, 0, 10000, 0), perKgKobo: within(company.perKgKobo, 0, 10000000, 0) },
      gigl: { enabled: gigl.enabled === true, sellerUid: idOk(gigl.sellerUid) ? gigl.sellerUid : '' },
      abroad: { enabled: abroad.enabled === true, countries, note: clip(abroad.note, 300), includedKg: within(abroad.includedKg, 0, 10000, 0), perKgKobo: within(abroad.perKgKobo, 0, 100000000, 0) },
      // minPartKobo: the least a trader may pay at one time towards an order on credit (unless it is all that is left)
      credit: { enabled: obj(r.credit).enabled === true, minPartKobo: within(obj(r.credit).minPartKobo, 10000, 100000000, MIN_PART_KOBO), terms: typeof obj(r.credit).terms === 'string' ? obj(r.credit).terms.trim().slice(0, 8000) : '' },
      // The oldest build of the Salog Store app (its version code, a whole number) that may still be
      // used. An older one shows only "update the app". 0: every build may be used.
      app: { minVersion: within(obj(r.app).minVersion, 0, 100000000, 0) },
      salog: { showShelf: obj(r.salog).showShelf === true },
      tax: { vatEnabled: obj(r.tax).vatEnabled === true, vatBp: within(obj(r.tax).vatBp, 1, 5000, DEFAULT_SETTINGS.tax.vatBp), vatOnDelivery: obj(r.tax).vatOnDelivery === true },
      returns: { enabled: obj(r.returns).enabled === true, days: within(obj(r.returns).days, 1, 90, DEFAULT_SETTINGS.returns.days) },
      security: { require2fa: obj(r.security).require2fa === true, twoPeopleAboveKobo: wholeKobo(obj(r.security).twoPeopleAboveKobo) > 0 ? wholeKobo(obj(r.security).twoPeopleAboveKobo) : null,
        ownerCreditAboveKobo: obj(r.security).ownerCreditAboveKobo === null ? null : (wholeKobo(obj(r.security).ownerCreditAboveKobo) >= 0 ? wholeKobo(obj(r.security).ownerCreditAboveKobo) : 0) },
      support: (() => { const g = obj(r.support), d = DEFAULT_SETTINGS.support, h = (v, was) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 && n <= 720 ? n : was; };
        return { urgentHours: h(g.urgentHours, d.urgentHours), highHours: h(g.highHours, d.highHours), normalHours: h(g.normalHours, d.normalHours), lowHours: h(g.lowHours, d.lowHours) }; })(),
      approvals: { purchaseOrders: obj(r.approvals).purchaseOrders === true,
        expensesAboveKobo: obj(r.approvals).expensesAboveKobo === null || obj(r.approvals).expensesAboveKobo === undefined || obj(r.approvals).expensesAboveKobo === '' || !(wholeKobo(obj(r.approvals).expensesAboveKobo) >= 0) ? null : wholeKobo(obj(r.approvals).expensesAboveKobo) },
      invoice: { legalName: clip(obj(r.invoice).legalName, 120), address: clip(obj(r.invoice).address, 200), taxId: clip(obj(r.invoice).taxId, 40), footer: clip(obj(r.invoice).footer, 200),
        payInstructions: clip(obj(r.invoice).payInstructions, 400), returnPolicy: clip(obj(r.invoice).returnPolicy, 400), rollMm: within(obj(r.invoice).rollMm, 40, 120, 80), printAs: obj(r.invoice).printAs === 'ROLL' ? 'ROLL' : 'PAGE' },
      profile: { rcNo: clip(obj(r.profile).rcNo, 30), businessAddress: clip(obj(r.profile).businessAddress, 200), state: clip(obj(r.profile).state, 60), country: clip(obj(r.profile).country, 60),
        email: EMAIL.test(clip(obj(r.profile).email, 120)) ? clip(obj(r.profile).email, 120) : '', website: WEBSITE.test(clip(obj(r.profile).website, 120)) ? clip(obj(r.profile).website, 120) : '',
        // (whether the picture is one of the shop's own uploads is asked when it is saved - settingsProblem)
        logo: /^https:\/\/[^\s"'<>]+$/.test(clip(obj(r.profile).logo, 400)) ? clip(obj(r.profile).logo, 400) : '',
        // the company's seal (its stamp): a picture, kept as the logo is, and set on an invoice beside the officer's name
        seal: /^https:\/\/[^\s"'<>]+$/.test(clip(obj(r.profile).seal, 400)) ? clip(obj(r.profile).seal, 400) : '', officer: clip(obj(r.profile).officer, 80) },
      // only what a phone number is made of is kept: these become "tel:" and "wa.me/" links in the app
      contact: { phone: clip(obj(r.contact).phone, 20).replace(/[^0-9+]/g, ''), whatsapp: clip(obj(r.contact).whatsapp, 20).replace(/[^0-9]/g, '') },
    };
  }
  // What is wrong with settings an administrator sent, in words for the administrator - or '' if
  // nothing is. Only what was sent is looked at. `cfg`: where the shop's pictures are kept (a logo
  // has to be one of them).
  function settingsProblem(given, cfg) {
    const at = (path) => path.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), given);
    for (const path of Object.keys(SETTING_LENGTHS)) {
      const v = at(path), [most, name] = SETTING_LENGTHS[path];
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string') return `${name} must be written as text`;
      if (v.trim().length > most) return `${name} is too long: ${most} characters at most`;
    }
    const text = (path) => (typeof at(path) === 'string' ? at(path).trim() : '');
    if (text('profile.email') && !EMAIL.test(text('profile.email'))) return 'That e-mail address is not a complete one (like name@company.com)';
    if (text('profile.website') && !WEBSITE.test(text('profile.website'))) return 'Write the website in full, starting with https:// (like https://company.com)';
    const digits = (path) => text(path).replace(/[\s()-]/g, '');
    if (text('contact.phone') && !/^\+?[0-9]{7,15}$/.test(digits('contact.phone'))) return 'The telephone number may hold only digits (7 to 15 of them), with + in front if you wish';
    if (text('contact.whatsapp') && !/^[0-9]{10,15}$/.test(digits('contact.whatsapp'))) return 'Write the WhatsApp number in digits only, with the country code and no + (like 2348012345678)';
    const logo = text('profile.logo'), base = cfg && cfg.publicUrl ? cfg.publicUrl + '/store/' : null;
    if (logo && !(base && logo.startsWith(base) && /^[A-Za-z0-9._/-]+$/.test(logo.slice(base.length)))) return 'The logo has to be a picture uploaded from this page';
    const seal = text('profile.seal');
    if (seal && !(base && seal.startsWith(base) && /^[A-Za-z0-9._/-]+$/.test(seal.slice(base.length)))) return 'The company seal has to be a picture uploaded from this page';
    return '';
  }
  // What was sent, laid over what is saved: a section that was sent replaces only the parts of it
  // that were sent; a section that was not sent stays as it is.
  function overSaved(saved, given) {
    const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const out = Object.assign({}, saved);
    Object.keys(given).forEach((k) => { out[k] = plain(given[k]) && plain(saved[k]) ? Object.assign({}, saved[k], given[k]) : given[k]; });
    return out;
  }
  async function getStoreSettings(force) {
    if (!force && settingsCache && nowMs() - settingsAt < 30000) return settingsCache;
    const snap = await db.doc('store_settings/main').get();
    settingsCache = cleanSettings(snap.exists ? snap.data() : {});
    settingsAt = nowMs();
    return settingsCache;
  }
  // which wording of the credit terms: the same words are the same version, a change of one letter a new one
  const termsVersion = (text) => (text ? crypto.createHash('sha256').update(text).digest('hex').slice(0, 12) : '');
  // what the app is told: everything a buyer needs to choose a delivery, and nothing else
  function publicSettings(s) {
    const methods = [];
    if (s.gigl.enabled && s.gigl.sellerUid) methods.push('GIGL');
    if (s.company.enabled && (s.company.fees.length || s.company.otherStatesKobo !== null)) methods.push('COMPANY');
    if (s.pickup.enabled && s.pickup.address) methods.push('PICKUP');
    if (s.abroad && s.abroad.enabled && s.abroad.countries.length) methods.push('ABROAD');
    return {
      storeName: s.storeName, open: s.open, closedNote: s.closedNote, notice: s.notice, categories: s.categories, methods, credit: s.credit.enabled, units: UNITS, contact: s.contact,
      stockShow: s.stockShow,
      // the credit terms a trader accepts when asking for credit, and which version they are ('' = none written)
      creditTerms: s.credit.terms, creditTermsVersion: termsVersion(s.credit.terms),
      minVersion: s.app.minVersion,
      // whether goods can be returned through the app, for how long after delivery, and the company's own words on returns
      returns: s.returns.enabled ? { days: s.returns.days } : null, returnPolicy: s.invoice.returnPolicy,
      pickup: methods.includes('PICKUP') ? { address: s.pickup.address, note: s.pickup.note, payLater: s.pickup.payLater, holdHours: s.pickup.holdHours } : null,
      company: methods.includes('COMPANY') ? { fees: s.company.fees, otherStatesKobo: s.company.otherStatesKobo, note: s.company.note, includedKg: s.company.includedKg, perKgKobo: s.company.perKgKobo } : null,
      // outside Nigeria: the countries offered, each by its name, with its fee and how long it takes
      abroad: methods.includes('ABROAD') ? { countries: s.abroad.countries.map((c) => ({ code: c.code, name: countryName(c.code), feeKobo: c.feeKobo, days: c.days })), note: s.abroad.note,
        includedKg: s.abroad.includedKg, perKgKobo: s.abroad.perKgKobo } : null,
    };
  }

  // ---------------------------------------------------------------- the goods
  // The shop's goods are the company's own and few (hundreds, not millions): the whole list is kept
  // in memory for half a minute and every listing, search and category is answered from it.
  let productsCache = null, productsAt = 0;
  // (every change to the goods - a product saved, stock taken or put back - also sends the
  // catalogue out again: see "the catalogue on the phone", below)
  // one code, one product: whether another product (not `except`) already carries this code
  const skuTaken = async (sku, except) => { if (!sku) return false; productsCache = null; return (await allProducts()).some((p) => p.id !== except && (p.sku || '') === sku); };
  const forgetProducts = () => { productsCache = null; catalogueDue(); forYouSeen.clear(); soldCache = null; };
  async function allProducts() {
    if (productsCache && nowMs() - productsAt < 30000) return productsCache;
    const snap = await db.collection('store_products').limit(3000).get();
    productsCache = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    productsAt = nowMs();
    return productsCache;
  }
  // How a product is sold. Read through these everywhere, so that a product saved before wholesale
  // (no unit, no minimum, no tiers) is simply one sold by the piece, from one up, at one price.
  const unitOf = (p) => (UNITS.includes(p.unit) ? p.unit : 'piece');
  const unitSizeOf = (p) => { const n = Math.floor(Number(p.unitSize)); return n >= 1 ? n : 1; };
  const minQtyOf = (p) => { const n = Math.floor(Number(p.minQty)); return n >= 1 ? Math.min(n, MAX_QTY) : 1; };
  const tiersOf = (p) => (Array.isArray(p.tiers) ? p.tiers : []).map((t) => ({ minQty: Math.floor(Number(t && t.minQty)), priceKobo: wholeKobo(t && t.priceKobo) }))
    .filter((t) => t.minQty > 1 && t.priceKobo > 0).sort((a, b) => a.minQty - b.minQty).slice(0, MAX_TIERS);
  // the price of ONE unit when `qty` of them are bought: the last tier reached, or the plain price
  function unitPriceFor(p, qty) {
    let price = wholeKobo(p.priceKobo);
    for (const t of tiersOf(p)) if (qty >= t.minQty && t.priceKobo < price) price = t.priceKobo;
    return price;
  }
  const productView = (p) => ({
    id: p.id, title: p.title || '', description: p.description || '', category: p.category || '',
    priceKobo: p.priceKobo || 0, compareAtKobo: p.compareAtKobo > p.priceKobo ? p.compareAtKobo : 0,
    images: Array.isArray(p.images) ? p.images : [], stock: Math.max(0, Number(p.stock) || 0),
    // the small copy of the first picture, for lists; '' for a product saved before there were any (lists then show the picture itself)
    thumb: (Array.isArray(p.thumbs) && typeof p.thumbs[0] === 'string' && p.thumbs[0]) || '',
    weightKg: Number(p.weightKg) || 0, createdAt: p.createdAt || 0,
    unit: unitOf(p), unitSize: unitSizeOf(p), minQty: minQtyOf(p), tiers: tiersOf(p),
    // WHAT IS IN THE PACK, for goods sold by the bag or carton with a run of sizes (shoes, clothes): the sizes it holds, as the
    // company writes them ("36 - 41"), and its colours. How many pieces it holds is unitSize, and the price of each is the
    // price divided by that. Both empty for goods that have neither.
    sizes: typeof p.sizes === 'string' ? p.sizes : '', colours: Array.isArray(p.colours) ? p.colours.filter((c) => typeof c === 'string') : [],
  });
  // what an admin sent, as a product - or the reason it cannot be one
  function cleanProduct(b, cfg) {
    const body = b && typeof b === 'object' ? b : {};
    const title = clip(body.title, 140);
    if (title.length < 2) return { error: 'Give the product a name' };
    const priceKobo = wholeKobo(body.priceKobo);
    if (!(priceKobo > 0 && priceKobo <= MAX_PRICE_KOBO)) return { error: 'Give the product a price' };
    const compareAtKobo = body.compareAtKobo === undefined || body.compareAtKobo === null || body.compareAtKobo === '' ? 0 : wholeKobo(body.compareAtKobo);
    if (!(compareAtKobo >= 0 && compareAtKobo <= MAX_PRICE_KOBO)) return { error: 'The old price is not a valid amount' };
    if (compareAtKobo && compareAtKobo <= priceKobo) return { error: 'The old price must be higher than the price' };
    const stock = Number(body.stock);
    if (!(Number.isInteger(stock) && stock >= 0 && stock <= 1000000)) return { error: 'Say how many are in stock (0 or more)' };
    const weightKg = body.weightKg === undefined || body.weightKg === null || body.weightKg === '' ? 0 : Number(body.weightKg);
    if (!(Number.isFinite(weightKg) && weightKg >= 0 && weightKg <= 1000)) return { error: 'The weight is not valid' };
    // only pictures this server stored itself (uploadImage below) - never an address someone typed
    const base = cfg && cfg.publicUrl ? cfg.publicUrl + '/store/' : null;
    // (the exact shape uploadImage gives a picture's address: a month and 32 hex digits - nothing else,
    // so not "store/../something" either)
    const images = (Array.isArray(body.images) ? body.images : []).map((u) => String(u || '')).filter((u) => base && u.startsWith(base) && /^\d{6}\/[0-9a-f]{32}\.(jpg|png|webp)$/.test(u.slice(base.length)));
    if (images.length > 8) return { error: 'At most 8 pictures' };
    // thumbs: a small copy of each picture (480 pixels, made by the admin page), for lists - a grid
    // of full-size photos is megabytes to a phone on mobile data. Matched to its picture by place in
    // the list as sent; '' where there is none, or where what was sent is not an address of ours.
    const ours = (u) => typeof u === 'string' && !!base && u.startsWith(base) && /^\d{6}\/[0-9a-f]{32}\.(jpg|png|webp)$/.test(u.slice(base.length));
    const sentImages = Array.isArray(body.images) ? body.images : [], sentThumbs = Array.isArray(body.thumbs) ? body.thumbs : [];
    const smallOf = new Map();
    sentImages.forEach((u, i) => { if (ours(sentThumbs[i]) && sentThumbs[i] !== u && !smallOf.has(String(u))) smallOf.set(String(u), sentThumbs[i]); });
    // how it is sold
    const unit = body.unit === undefined || body.unit === null || body.unit === '' ? 'piece' : String(body.unit);
    if (!UNITS.includes(unit)) return { error: 'Choose what one of this product is: a piece, a carton, a dozen...' };
    const unitSize = body.unitSize === undefined || body.unitSize === null || body.unitSize === '' ? 1 : Number(body.unitSize);
    if (!(Number.isInteger(unitSize) && unitSize >= 1 && unitSize <= 100000)) return { error: 'Say how many pieces are in one ' + unit };
    if (unit === 'piece' && unitSize !== 1) return { error: 'A product sold by the piece has one piece in it' };
    const minQty = body.minQty === undefined || body.minQty === null || body.minQty === '' ? 1 : Number(body.minQty);
    if (!(Number.isInteger(minQty) && minQty >= 1 && minQty <= MAX_QTY)) return { error: 'The fewest that can be ordered must be 1 or more' };
    // each lower price starts at a larger number than the one before, and is lower than the one before
    const tiers = [];
    const sent = Array.isArray(body.tiers) ? body.tiers : [];
    if (sent.length > MAX_TIERS) return { error: `At most ${MAX_TIERS} prices by quantity` };
    let lastQty = minQty, lastPrice = priceKobo;
    for (const t of sent.slice().sort((a, b) => Number(a && a.minQty) - Number(b && b.minQty))) {
      const q = Number(t && t.minQty), k = wholeKobo(t && t.priceKobo);
      if (!(Number.isInteger(q) && q > lastQty && q <= MAX_QTY)) return { error: 'Each price by quantity must start at a larger number than the one before it (and than the fewest that can be ordered)' };
      if (!(k > 0 && k < lastPrice)) return { error: 'Each price by quantity must be lower than the one before it' };
      tiers.push({ minQty: q, priceKobo: k }); lastQty = q; lastPrice = k;
    }
    // SKU: the product's own code - the number under its barcode, or one the company gives it. The till finds a product
    // by it (typed, or read by a scanner or the phone's camera). Letters, digits, dash, dot and underscore; upper case.
    const sku = clip(body.sku, 40).toUpperCase();
    if (sku && !/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(sku)) return { error: 'A product code (SKU) may hold only letters, digits, dash, dot and underscore' };
    const sizes = clip(body.sizes, 40);
    const colours = [...new Set((Array.isArray(body.colours) ? body.colours : asText(body.colours).split(',')).map((c) => clip(c, 24)).filter(Boolean))];
    if (colours.length > 12) return { error: 'A product can list at most 12 colours' };
    return { product: {
      sku, sizes, colours,
      title, description: clip(body.description, 4000), category: clip(body.category, 40),
      priceKobo, compareAtKobo, stock, weightKg, images: [...new Set(images)], thumbs: [...new Set(images)].map((u) => smallOf.get(u) || ''), unit, unitSize, minQty, tiers,
      active: body.active !== false, searchFold: fold([title, clip(body.category, 40), sizes, colours.join(' ')].filter(Boolean).join(' ')),
    } };
  }

  // ---------------------------------------------------------------- pricing a basket
  // items: [{ productId, qty }]; delivery: { method, state, city, address, giglStationId, giglStationName,
  // giglStateName, giglPickupMode }. Answers { lines, subtotalKobo, deliveryKobo, totalKobo, delivery, problems }.
  // `problems` is a list of sentences for the buyer; an order is only ever made from a basket with none.
  // Inside a transaction the products are read through it (tx), so that what is priced is what is locked.
  function readBasket(items) {
    const wanted = new Map();
    for (const it of (Array.isArray(items) ? items : []).slice(0, 200)) {
      const id = it && it.productId, qty = Math.floor(Number(it && it.qty));
      if (!idOk(id) || !(qty >= 1)) continue;
      wanted.set(id, Math.min(MAX_QTY, (wanted.get(id) || 0) + qty));
    }
    return wanted;
  }
  async function priceBasket(items, deliveryIn, settings) {
    const problems = [];
    const wanted = readBasket(items);
    if (!wanted.size) return { lines: [], subtotalKobo: 0, deliveryKobo: 0, totalKobo: 0, delivery: null, problems: ['Your basket is empty'] };
    if (wanted.size > MAX_LINES) problems.push(`A basket can hold at most ${MAX_LINES} different products`);
    const ids = [...wanted.keys()].slice(0, MAX_LINES);
    const snaps = await db.getAll(...ids.map((id) => db.doc(`store_products/${id}`)));
    const lines = [];
    let subtotalKobo = 0, weightKg = 0;
    snaps.forEach((s, i) => {
      const p = s.exists ? s.data() : null, qty = wanted.get(ids[i]);
      if (!p || p.active === false) { problems.push('A product in your basket is no longer sold. Remove it to continue.'); lines.push({ productId: ids[i], gone: true, qty }); return; }
      const stock = Math.max(0, Number(p.stock) || 0), price = unitPriceFor(p, qty), least = minQtyOf(p);
      if (!(price > 0)) { problems.push(`"${clip(p.title, 60)}" cannot be bought right now.`); return; }
      if (stock < qty) problems.push(stock === 0 ? `"${clip(p.title, 60)}" is sold out.` : `Only ${stock} of "${clip(p.title, 60)}" left.`);
      else if (qty < least) problems.push(`"${clip(p.title, 60)}" is sold from ${least} up.`);
      // the next lower price, if a few more would reach it: the app says "add 2 more and pay less"
      const next = tiersOf(p).find((t) => t.minQty > qty && t.priceKobo < price) || null;
      lines.push({ productId: ids[i], title: clip(p.title, 140), image: (Array.isArray(p.images) && p.images[0]) || '', unitPriceKobo: price, qty, lineKobo: price * qty, stock,
        unit: unitOf(p), unitSize: unitSizeOf(p), minQty: least, listPriceKobo: wholeKobo(p.priceKobo), next, vatZero: p.vatZero === true });
      subtotalKobo += price * qty;
      weightKg += (Number(p.weightKg) > 0 ? Number(p.weightKg) : 0.5) * qty;
    });
    if (subtotalKobo > MAX_ORDER_KOBO) problems.push('This order is too large to make here. Please contact us.');

    const d = deliveryIn && typeof deliveryIn === 'object' ? deliveryIn : {};
    const method = METHODS.includes(d.method) ? d.method : '';
    const offered = publicSettings(settings).methods;
    let deliveryKobo = 0, delivery = null;
    if (!method) problems.push('Choose how you want to receive your order');
    else if (!offered.includes(method)) problems.push('That way of receiving an order is not available right now');
    else if (method === 'PICKUP') {
      delivery = { method, address: settings.pickup.address, note: settings.pickup.note };
    } else if (method === 'COMPANY') {
      // (one clean line each, as names are: an address goes on papers, to the courier and to the shop's own people - textOf)
      const state = textOf(d.state, 60), city = textOf(d.city, 80), address = textOf(d.address, 300);
      if (!state) problems.push('Choose your state');
      if (address.length < 5) problems.push('Write the address to deliver to');
      const fee = settings.company.fees.find((f) => fold(f.state) === fold(state));
      if (state && !fee && settings.company.otherStatesKobo === null) problems.push(`We do not deliver to ${state} ourselves yet. Choose another way to receive your order.`);
      // The fee for the state covers an order up to `includedKg`; what is heavier pays `perKgKobo` for
      // each kilo (or part of one) above it. With perKgKobo 0 - as it is until the company sets it -
      // every order to a state costs the same, as before.
      const extraKg = Math.max(0, Math.ceil(weightKg - settings.company.includedKg - 1e-9));
      deliveryKobo = (fee ? fee.feeKobo : (settings.company.otherStatesKobo || 0)) + extraKg * settings.company.perKgKobo;
      delivery = { method, state, city, address };
    } else if (method === 'ABROAD') {
      // OUTSIDE NIGERIA: only a country the company chose (Settings > Delivery outside Nigeria), its fee, and an address there
      const code = String(d.country || '').toUpperCase(), to = settings.abroad.countries.find((c) => c.code === code);
      const region = textOf(d.state, 60), city = textOf(d.city, 80), address = textOf(d.address, 300);
      if (!to) problems.push(code ? 'We do not deliver to that country. Choose another way to receive your order.' : 'Choose the country to deliver to');
      if (!city) problems.push('Write the town or city');
      if (address.length < 5) problems.push('Write the address to deliver to');
      const extraKg = Math.max(0, Math.ceil(weightKg - settings.abroad.includedKg - 1e-9));
      deliveryKobo = to ? to.feeKobo + extraKg * settings.abroad.perKgKobo : 0;
      delivery = { method, country: to ? to.code : code, countryName: countryName(code), state: region, city, address };
    } else {   // GIGL
      const home = d.giglPickupMode === 'HOME';
      const input = {
        sellerId: settings.gigl.sellerUid,
        buyerGiglStationId: home ? '' : clip(d.giglStationId, 40), buyerGiglStationName: home ? '' : textOf(d.giglStationName, 100),
        buyerGiglStateName: textOf(d.giglStateName || d.state, 60), buyerGiglPickupMode: home ? 'HOME' : 'BRANCH',
        buyerHomeAddress: home ? textOf(d.address, 300) : '',
        totalWeightKg: Math.max(0.1, Math.round(weightKg * 100) / 100), totalValueNgn: Math.ceil(subtotalKobo / 100),
        itemName: lines.filter((l) => !l.gone).map((l) => l.title).join(', ').slice(0, 120) || 'Order',
      };
      delivery = { method, state: input.buyerGiglStateName, address: input.buyerHomeAddress, giglPickupMode: input.buyerGiglPickupMode,
        giglStationId: input.buyerGiglStationId, giglStationName: input.buyerGiglStationName };
      // what GIG needs to be told, asked for here in the shop's own words - before GIG is asked anything
      if (!input.buyerGiglStateName) problems.push('Choose your state');
      else if (home && input.buyerHomeAddress.length < 5) problems.push('Write the address to deliver to');
      else if (!home && !input.buyerGiglStationId) problems.push('Choose the GIG Logistics branch you will collect from');
      // a price is only asked for when there is a basket worth pricing: it is a call to another company
      if (!problems.length && subtotalKobo > 0) {
        let q;
        try { q = await quoteGiglDelivery(input); } catch (e) { log.error('store: gigl quote', e.message); q = { ok: false, message: 'Could not get a delivery price right now. Please try again shortly.' }; }
        // quoteGiglDelivery is the marketplace's, and when the account the parcels leave from has no
        // pickup place it says "This seller has not set up..." - true of a marketplace seller, and
        // nonsense to someone buying from the company (11 December 2026: the first order tried on
        // a phone was met with it). The fault is the company's to mend, in its Salog account; the
        // buyer is told what they can do, and the log says what is wrong.
        if (!q.ok && /has not set up a GIG Logistics/i.test(String(q.message))) {
          log.error('store: GIG Logistics is switched on, but the Salog account the parcels leave from (settings.gigl.sellerUid) has no GIG pickup branch or address');
          problems.push('GIG Logistics delivery is not available right now. Choose another way to receive your order.');
        } else if (!q.ok) problems.push(clip(q.message, 300) || 'Could not get a delivery price right now.');
        else {
          const fee = Math.round(Number(q.deliveryFeeNgn) * 100);
          if (!(fee >= 0 && fee <= MAX_PRICE_KOBO)) problems.push('Could not get a delivery price right now.');
          else { deliveryKobo = fee; delivery.quote = { vehicleType: q.giglVehicleType || '', pickUpOptions: q.giglPickUpOptions || '', weightKg: input.totalWeightKg, sellerPickupMode: q.sellerGiglPickupMode || '' }; }
        }
      }
    }
    return { lines, subtotalKobo, deliveryKobo, totalKobo: subtotalKobo + deliveryKobo, delivery, problems: [...new Set(problems)] };
  }

  // The name a refund is asked for under: "storerefund_<the payment's own name>_<16 hex>". The SHAPE
  // is not free. The lookup that later asks Paystack "what became of this refund?" (lookUpRefund and
  // refundRowIsFor in index.js, shared with the marketplace) recognises a refund's name by exactly
  // this shape - <kind>_<payment>_<16 hex> - and uses it to tell a record that names the REFUND from
  // one that only names the PAYMENT. Until 10 December 2026 the shop made names with 12 hex digits:
  // such a record would have been taken for some other refund's, the lookup would have answered
  // "unclear" every time, and a refund Paystack had long paid out would have stayed "on its way" here
  // for ever.
  const refundName = (paymentReference) => `storerefund_${paymentReference}_${crypto.randomBytes(8).toString('hex')}`;

  // THE SHOP'S OWN PAYSTACK ACCOUNT. When the company gives the shop an account of its own (index.js:
  // STORE_PAYSTACK_SECRET_KEY), that account's notices come to their own address, and this is what
  // receives them: `rawBody` exactly as it arrived, Paystack's signature of it, and that account's
  // secret key. Answers the HTTP status to give. A notice is believed only if the signature is the
  // one that key makes of that body - with no key there is nothing to check against, and nothing is
  // believed. Only what concerns the shop is acted on; anything else is acknowledged and left.
  async function webhook(rawBody, signature, secretKey) {
    if (!secretKey) return 503;
    if (!Buffer.isBuffer(rawBody)) return 400;
    const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
    const a = Buffer.from(String(signature || ''), 'utf8'), b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return 401;
    let event;
    try { event = JSON.parse(rawBody.toString('utf8')); } catch (e) { return 400; }
    try {
      if (event && event.event === 'charge.success') await onPaid(event.data);
      else if (event && (event.event === 'refund.processed' || event.event === 'refund.failed')) await onRefundEvent(event.data);
      else if (event && /^charge\.dispute\.(create|remind|resolve)$/.test(String(event.event))) await onDispute(String(event.event).split('.')[2], event.data || {});
      return 200;
    } catch (e) { log.error('store: webhook', event && event.event, e.message); await trouble('Paystack notice ' + clip(event && event.event, 30), e); return 500; }   // Paystack sends it again; every handler is safe to repeat
  }

  // ---------------------------------------------------------------- orders
  const newOrderId =() => `STO-${nowMs().toString(36).toUpperCase()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const orderView = (id, o) => ({
    id, status: o.status, createdAt: o.createdAt || 0, updatedAt: o.updatedAt || 0, paidAt: o.paidAt || 0,
    items: Array.isArray(o.items) ? o.items : [], subtotalKobo: o.subtotalKobo || 0, deliveryKobo: o.deliveryKobo || 0, totalKobo: o.totalKobo || 0,
    delivery: o.delivery || null, tracking: o.tracking || '', buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '',
    timeline: Array.isArray(o.timeline) ? o.timeline : [], refundState: (o.refund && o.refund.state) || '',
    // bought at the shop's counter (not in the app): nothing was sent or collected, so the app shows no journey for it
    channel: o.channel === 'COUNTER' ? 'COUNTER' : '',
    invoiceNo: o.invoiceNo || '',   // '' until the order is sold: there is an invoice to open only when this is set
    // every credit note given on it: for goods returned (returnId) - and, returnId '', the one that cancels its invoice
    creditNotes: (Array.isArray(o.creditNotes) ? o.creditNotes : []).filter((n) => n && n.no).map((n) => ({ number: String(n.no), returnId: n.returnId || '' })),
    // a cancelled order that HAD an invoice has a credit note to open (numbered when first asked for, if not yet)
    cancelNote: UNDONE_STATES.includes(o.status) && !!o.invoiceNo,
    // why the company cancelled it, in the company's words - or the buyer is left to guess (the app shows a state's name, not the history's text)
    cancelReason: (o.status === 'CANCELLED' || o.status === 'REFUND_PENDING' || o.status === 'REFUNDED') && typeof o.note === 'string' ? o.note : '',
    payBy: o.status === 'AWAITING_PAYMENT' ? (o.payBy || 0) : 0,
    // Paystack's page for this order's payment, while it is still to be paid: so that someone who
    // closed the page, or whose browser never opened it, can go back and pay. Without it an unpaid
    // order could only be cancelled and made again (found on 11 December 2026, reading the whole path).
    payAtPickup: o.payAtPickup === true,   // to be paid at the shop when it is collected (see checkout)
    payUrl: o.status === 'AWAITING_PAYMENT' && /^https:\/\/([a-z0-9-]+\.)*paystack\.com\//.test(String(o.payUrl || '')) ? o.payUrl : '',
    // how it is paid for: 'PAYSTACK' (before it is sent) or 'CREDIT' (after); for credit, where the debt stands
    pay: o.pay === 'CREDIT' ? 'CREDIT' : 'PAYSTACK', creditState: o.creditState || '', creditDueAt: o.creditDueAt || 0, creditSettledAt: o.creditSettledAt || 0,
    creditPaidKobo: o.pay === 'CREDIT' ? paidOf(o) : 0, creditRemainingKobo: o.creditState === 'OWED' ? remainingOf(o) : 0,
    creditPayments: Array.isArray(o.creditPayments) ? o.creditPayments : [], minPartKobo: o.creditState === 'OWED' ? Math.min(settingsCache ? settingsCache.credit.minPartKobo : MIN_PART_KOBO, remainingOf(o)) : 0,
    shopName: o.shopName || '',
    // a discount taken off the goods (by a code, or at the counter)
    discountKobo: o.discountKobo || 0, coupon: o.coupon || '',
    // RETURNS. returnBy: until when goods of this order may still be asked to be returned (0: they
    // cannot - not delivered, returns are off, the time has passed, or one was already asked for).
    // ret: the return asked for on this order, if there is one, and where it stands.
    returnBy: settingsCache ? returnableUntil(o, settingsCache) : 0,
    ret: o.returnId ? { id: o.returnId, status: RETURN_STATES.includes(o.returnStatus) ? o.returnStatus : 'REQUESTED', refundKobo: o.returnRefundKobo || 0, note: o.returnNote || '', sentBack: o.returnSentAt > 0,
      // the number of the credit note given for it, once its goods are back ("CN-000004"; '' before that, or when nothing was given back)
      noteNo: ((Array.isArray(o.creditNotes) ? o.creditNotes : []).find((n) => n && n.returnId === o.returnId) || {}).no || '' } : null,
    // WHERE IT IS: stage (packed / out for delivery), who carries it, when it is expected, and the picture taken when it was handed over
    stage: STAGES.includes(o.stage) ? o.stage : '',
    track: { carrier: (o.track && o.track.carrier) || '', etaAt: (o.track && o.track.etaAt) || 0, note: (o.track && o.track.note) || '', proof: showFile((o.track && o.track.proof) || '') },
    // the report made of this order (storeCare.js), if there is one, and whether it is still open
    disputeId: o.disputeId || '', disputeOpen: o.disputeOpen === true,
  });
  // when an order was delivered: written on it since returns were added; before that, the time of that step in its history
  const deliveredAtOf = (o) => o.deliveredAt || (Array.isArray(o.timeline) ? o.timeline : []).filter((t) => t && t.status === 'DELIVERED').map((t) => t.at || 0)[0] || 0;
  function returnableUntil(o, s) {
    // (a return that ended with nothing given back - refused, or taken back - leaves the order able to be asked about again, a few times)
    const left = (Array.isArray(o.items) ? o.items : []).some((it) => (it.qty || 0) > ((o.returnedQty || {})[it.productId] || 0));
    const again = RETURN_DONE.includes(o.returnStatus) && left && (o.returnTries || 1) - (o.returnsDone || 0) < MAX_RETURN_TRIES && (o.returnTries || 1) < MAX_RETURNS;
    if (!s.returns.enabled || o.status !== 'DELIVERED' || (o.returnId && !again) || !deliveredAtOf(o)) return 0;
    const until = deliveredAtOf(o) + s.returns.days * DAY_MS;
    return until > nowMs() ? until : 0;
  }
  const adminOrderView = (id, o) => Object.assign(orderView(id, o), { buyerId: o.buyerId || '', buyerEmail: o.buyerEmail || '', refund: o.refund || null, note: o.note || '', paidKobo: o.paidKobo || 0,
    // for an order the company was paid for by hand: how, under what reference, what was noted, and what has to go back by hand if it was cancelled
    // sold at the counter (not through the app): who sold it, and any discount given
    channel: o.channel === 'COUNTER' ? 'COUNTER' : '', soldByUid: o.soldByUid || '', discountKobo: o.discountKobo || 0,
    paidBy: o.paidBy === 'HAND' ? 'HAND' : '', paidMethod: o.paidMethod || '', paidReference: o.paidReference || '', paidNote: o.paidNote || '', returnByHandKobo: o.returnByHandKobo || 0,
    // what has come back of each line already, and whether a return is open on it now (for goods brought back to the shop)
    returnedQty: o.returnedQty || {}, returnOpen: !!o.returnId && !RETURN_DONE.includes(o.returnStatus), handedBack: o.handedBack && o.handedBack.at ? { at: o.handedBack.at, amountKobo: o.handedBack.amountKobo || 0, method: o.handedBack.method || '' } : null,
    creditSettledBy: o.creditSettledBy || '', market: o.market || '' });

  // ---------------------------------------------------------------- the trader, and credit
  const buyerRef = (uid) => db.doc(`store_buyers/${uid}`);
  // A CUSTOMER OF THE SHOP ALONE: someone who buys at the shop and has no app account - a record the company keeps for
  // them (store_buyers/SHOP-<20 hex>, `offline: true`), so that what they take on credit is owed, limited, paid off and
  // shown on a statement exactly as a trader's in the app is. A name an app account can never have (Firebase's are
  // letters and digits alone): nothing kept for an account - its notices, its deletion - ever reaches one of these.
  const shopOnly = (uid) => typeof uid === 'string' && /^SHOP-[0-9A-F]{20}$/.test(uid);
  // A phone number as the shop keeps it: 0 and the last ten digits ("08031234567"), however it was written; '' if it is not one.
  // (phone numbers of every country, in one form each: phones.js - phoneOf reads what is kept, mobileOf takes a number in, formsOf finds it)
  const { phoneOf, mobileOf, formsOf } = require('./phones');
  const { COUNTRIES, countryName, countryCode, countryOfPhone } = require('./countries');
  // A NAME WRITTEN IN (a person's, a shop's, a market's): one line of text as people write it - letters of any language,
  // Hausa's included, digits, spaces and the usual marks. Gone: line breaks and other control characters, the invisible
  // characters that reverse or hide text (a name that reads one way on a receipt and another in the list), and runs of
  // spaces. A person's name must have letters in it.
  const textOf = (v, n) => asText(v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n).trim();
  const isName = (v) => v.length >= 2 && /\p{L}.*\p{L}/u.test(v);
  const creditStateOf = (b) => (b && CREDIT_STATES.includes(b.creditState) ? b.creditState : 'NONE');
  const owedOf = (b) => Math.max(0, wholeKobo(b && b.owedKobo) || 0);
  function buyerView(b) {
    const x = b || {}, state = creditStateOf(x), limit = Math.max(0, wholeKobo(x.creditLimitKobo) || 0), owed = owedOf(x);
    return {
      profile: { name: x.name || '', shopName: x.shopName || '', market: x.market || '', state: x.state || '', phone: x.phone || '' },
      credit: { state, limitKobo: state === 'APPROVED' ? limit : 0, termDays: state === 'APPROVED' ? (x.creditTermDays || 0) : 0, owedKobo: owed,
        availableKobo: state === 'APPROVED' ? Math.max(0, limit - owed) : 0, note: state === 'REFUSED' || state === 'SUSPENDED' ? (x.creditNote || '') : '' },
    };
  }
  const adminBuyerView = (uid, b) => Object.assign({ uid, offline: b.offline === true && shopOnly(uid), erased: b.erased === true, name: b.name || '', address: b.address || '', joinAsk: b.joinAsk && b.joinAsk.shopUid ? b.joinAsk : null, maybeSame: b.maybeSame && Array.isArray(b.maybeSame.shopUids) && b.maybeSame.shopUids.length ? b.maybeSame : null, profileWas: Array.isArray(b.profileWas) ? b.profileWas.slice(-10) : [], otherPhones: Array.isArray(b.otherPhones) ? b.otherPhones : [], joinedTo: b.joinedTo || '', email: b.email || '', creditMessage: b.creditMessage || '', creditRequestedAt: b.creditRequestedAt || 0, creditDecidedAt: b.creditDecidedAt || 0,
    creditNote: b.creditNote || '', creditLimitKobo: b.creditLimitKobo || 0, creditTermDays: b.creditTermDays || 0 }, buyerView(b));
  // orders this buyer took on credit, has not paid for, and whose day to pay has passed
  async function overdueOrders(uid) {
    const docs = await listInOrder('store_orders', 'buyerId', uid, 'createdAt', 'desc', 200, 400);
    return docs.filter((d) => d.data().creditState === 'OWED' && (d.data().creditDueAt || 0) < nowMs());
  }

  // PAYING OFF AN ORDER TAKEN ON CREDIT - a part at a time, or all at once, until its day to pay.
  //
  // Every payment has a record of its own (store_payments/{its name}), made in the same transaction
  // that takes it off the debt: a payment told twice is counted once. A payment through Paystack is
  // named "<order id>-R<8 hex>"; one the company received itself (cash, a transfer) and recorded on
  // the admin page is named "HAND-...". What a payment brings beyond what was still owed - or all of
  // it, if nothing was owed any more - is not ours to keep and is given back (returnPayment).
  const paidOf = (o) => Math.min(o.totalKobo || 0, Math.max(0, wholeKobo(o.creditPaidKobo) || 0));
  const remainingOf = (o) => Math.max(0, (o.totalKobo || 0) - paidOf(o));
  // (an amount with kobo is written with both its digits - "₦1,234.50", as the app's papers write it - never "₦1,234.5")
  const naira = (kobo) => '₦' + (kobo / 100).toLocaleString('en-NG', kobo % 100 === 0 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // A DAY AS A PAPER WRITES IT: "05 Dec 2025", the day it is in Nigeria - the same on the admin page's paper, the app's
  // and the page a paper is checked on, whatever clock or language the device keeps. (They used to differ: a paper
  // made near midnight, or read on a phone set to another country, carried another date than the page it is checked against.)
  const PAPER_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const paperDay = (at) => { if (!(at > 0)) return ''; const d = new Date(at + 3600000); return `${String(d.getUTCDate()).padStart(2, '0')} ${PAPER_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  // what changes on an order when `applied` more is paid on it
  // `how`: for a payment the company received itself, { method, reference } - how it came
  function afterPayment(o, applied, by, how, of) {
    const paid = paidOf(o) + applied, done = paid >= o.totalKobo;
    const entry = Object.assign({ amountKobo: applied, by, at: nowMs() }, how && how.method ? { method: how.method, reference: how.reference || '' } : {}, of ? { of } : {});
    return Object.assign({ creditPaidKobo: paid, updatedAt: nowMs(),
      creditPayments: (Array.isArray(o.creditPayments) ? o.creditPayments : []).concat([entry]).slice(-MAX_PAYMENTS),
      timeline: step(o, o.status, done ? 'Payment received. This order is paid for.' : `Payment received: ${naira(applied)}. ${naira(o.totalKobo - paid)} left to pay.`) },
    done ? { creditState: 'SETTLED', creditSettledAt: nowMs(), creditSettledBy: by, paidAt: nowMs() } : {});
  }
  // How a payment the company received itself came, from what the admin page sent: { method,
  // reference } - or, in words, what is missing. The method is always asked; a transfer or a POS
  // payment has a reference of the bank's or the machine's, and it is asked for too, so that the
  // entry can be found again in the bank statement.
  function handHow(body) {
    const method = String((body && body.method) || '').toUpperCase(), reference = clip(body && body.reference, 60);
    if (!HAND_METHODS.includes(method)) return 'Choose how the payment was received: cash, bank transfer or POS';
    if (method !== 'CASH' && reference.length < 3) return 'Write the reference of the transfer or the POS payment';
    return { method, reference };
  }
  // ONE PAYMENT, EVERYTHING OWED ("Pay what I owe" in the app; "Receive a debt payment" on a trader's page). The
  // money goes first to the order whose day to pay came (or comes) first, then the next, until it is used up - so
  // what is overdue, which stops the trader buying on credit, is cleared first. Each order gets its own line of
  // payment and its own record (store_payments/<order>-R... or HAND-<order>-...), exactly as if that part had been
  // paid on it alone: cancelling an order, a return, the till, the books and the receipts all go on working from those.
  // An order that has been paid in so many parts that one more would be its last allowed (MAX_PAYMENTS) takes a part
  // only if it settles it; otherwise the money goes past it. Answers the parts and what is left over.
  const dueOrder = (a, b) => ((a.o.creditDueAt || 0) - (b.o.creditDueAt || 0)) || ((a.o.createdAt || 0) - (b.o.createdAt || 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function spread(owed, amount) {
    const parts = []; let left = amount;
    for (const x of owed.slice().sort(dueOrder)) {
      if (!(left > 0)) break;
      const rem = remainingOf(x.o);
      if (!(rem > 0)) continue;
      const take = Math.min(left, rem);
      if (take < rem && (Array.isArray(x.o.creditPayments) ? x.o.creditPayments.length : 0) >= MAX_PAYMENTS - 1) continue;
      parts.push({ orderId: x.id, amountKobo: take, settles: take === rem });
      left -= take;
    }
    return { parts, left };
  }
  const owesOn = (o) => o && o.pay === 'CREDIT' && o.creditState === 'OWED' && remainingOf(o) > 0;
  // the ids of a trader's orders still owed (read outside a transaction; each is read again inside it)
  async function owedIdsOf(uid) {
    const snap = await db.collection('store_orders').where('buyerId', '==', uid).where('creditState', '==', 'OWED').limit(300).get();
    return snap.docs.filter((d) => owesOn(d.data())).map((d) => d.id);
  }
  // ---------------------------------------------------------------- notices to the buyer's phone
  // The Salog Store app gives this server the address its phone can be reached at (a Firebase
  // Cloud Messaging token) and the language it is showing; `store_device_tokens/<hash of the token>`
  // keeps them. The shop's phones are kept apart from the marketplace's (`device_tokens`): the
  // account is the same one in both apps, and a notice about a shop order sent to the Salog app
  // would open an order that app does not have.
  //
  // A notice is a courtesy, never part of the work: tell() does not throw, and nothing waits on what
  // it did. `deps.sendPush(token, data)` answers 'ok', 'dead' (that phone is gone: forget it) or
  // anything else (not sent this time). Without it - as in most tests - nothing is sent.
  const sendPush = deps.sendPush || null;
  // sends one e-mail (storeMail.js) - or null: the server has no e-mail service set up, and the shop says so
  const mail = typeof deps.mail === 'function' ? deps.mail : null;
  const tokenId = (token) => crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 40);
  const tokenOk = (t) => typeof t === 'string' && t.length >= 20 && t.length <= 4096 && !/\s/.test(t);
  const MAX_PHONES = 5;
  async function rememberPhone(uid, token, lang) {
    await db.doc(`store_device_tokens/${tokenId(token)}`).set({ uid, token, lang: talk.langOf(lang), updatedAt: nowMs() });
    // an account keeps its newest few phones: one that is no longer used does not go on being written to
    const mine = (await db.collection('store_device_tokens').where('uid', '==', uid).limit(30).get()).docs;
    const old = mine.sort((a, b) => (b.data().updatedAt || 0) - (a.data().updatedAt || 0)).slice(MAX_PHONES);
    for (const d of old) await d.ref.delete();
  }
  async function forgetPhone(uid, token) {
    const ref = db.doc(`store_device_tokens/${tokenId(token)}`);
    const snap = await ref.get();
    if (snap.exists && snap.data().uid === uid) await ref.delete();   // only one's own
  }
  async function push(uid, kind, v, orderId) {
    try {
      if (!sendPush || !idOk(uid)) return 0;
      const phones = (await db.collection('store_device_tokens').where('uid', '==', uid).limit(MAX_PHONES + 5).get()).docs;
      // ...and the phones where the shop is used INSIDE SALOG: Salog's own registrations (device_tokens) of an app that
      // shows the shop's notices (storeNotices). In English, as Salog is. (Until 17 December 2026 a buyer who used the
      // shop only through Salog was never told on their phone that an order was on its way, or money given back.)
      const inSalog = (await db.collection('device_tokens').where('uid', '==', uid).limit(MAX_PHONES + 5).get()).docs.filter((d) => d.data().storeNotices === true);
      let sent = 0;
      for (const [d, lang, app] of phones.map((x) => [x, x.data().lang, '']).concat(inSalog.map((x) => [x, 'en', 'salog']))) {
        const n = talk.notice(kind, lang, v);
        if (!n) return 0;
        const said = await sendPush(d.data().token, Object.assign({ type: 'store', kind, title: n.title, body: n.body, order_id: String(orderId || ''), ref: clip(v && v.ref, 40) }, app ? { app } : {})).catch(() => 'failed');
        if (said === 'ok') sent++;
        else if (said === 'dead' && !app) await d.ref.delete().catch(() => {});   // (Salog's own registrations are Salog's to clear)
      }
      return sent;
    } catch (e) { log.error('store: notice', kind, e && e.message); return 0; }
  }
  // IN THE APP TOO. What a buyer is told is also kept (`store_notices`), in both languages, so that
  // the app can list it: a phone that was off, or that never allowed notices, still shows it. The
  // server's alone to write; a buyer is given only their own (GET /api/store/notices).
  //   key: what makes this event itself - told twice with the same key, it is kept and sent once.
  //   Without one, every telling is its own (a part payment, and the next, are two notices).
  async function tell(uid, kind, v, orderId, key) {
    try {
      if (!idOk(uid) || shopOnly(uid)) return 0;   // (a customer of the shop alone has no app to be told in)
      const en = talk.notice(kind, 'en', v);
      if (!en) return 0;
      const id = key ? 'N' + crypto.createHash('sha256').update(`${uid}|${kind}|${key}`).digest('hex').slice(0, 32) : `N${nowMs().toString(36)}${crypto.randomBytes(8).toString('hex')}`;
      const ref = db.doc(`store_notices/${id}`);
      if (key && (await ref.get()).exists) return 0;   // said already
      await ref.set({ uid, kind, orderId: String(orderId || ''), ref: clip(v && v.ref, 40), en, ha: talk.notice(kind, 'ha', v) || en, fr: talk.notice(kind, 'fr', v) || en, ar: talk.notice(kind, 'ar', v) || en, yo: talk.notice(kind, 'yo', v) || en, ig: talk.notice(kind, 'ig', v) || en, read: false, at: nowMs() });
    } catch (e) { log.error('store: notice kept', kind, e && e.message); }
    return push(uid, kind, v, orderId);
  }
  // The same, to whoever made the order.
  async function tellOrder(orderId, kind, v, key) {
    try {
      const snap = await db.doc(`store_orders/${orderId}`).get();
      return snap.exists ? tell(snap.data().buyerId, kind, v, orderId, key) : 0;
    } catch (e) { log.error('store: notice', kind, e && e.message); return 0; }
  }
  // ---------------------------------------------------------------- invoices and receipts
  // Every order that is SOLD (paid for, or accepted on credit) has an invoice, and every payment
  // towards it a receipt. Each carries a number of its own from one unbroken run - INV-000001,
  // INV-000002...; RCT-000001... - which is what makes them documents a trader and the company can
  // both keep and refer to: an order's own name ("STO-MIZ3K9QA-0A1B2C3D4E") says nothing of order
  // or count, and a run with gaps in it is what an auditor asks about.
  //
  // The numbers are given HERE and nowhere else, in one transaction with the counter
  // (`store_counters/documents`), so no number is given twice and none is skipped. They are given
  // after the sale or payment has been written, not inside those transactions: numbering must never
  // be able to stop money being counted. If it fails then, it is done the next time the invoice is
  // asked for. Once given, a number is never changed or taken back - a cancelled order keeps its
  // invoice, marked cancelled, and a receipt whose payment was returned stays in the record.
  //
  // Nothing here is a new record of money. An invoice is drawn, each time it is asked for, from
  // the order and its payments as they stand; only the numbers are kept.
  const SOLD_STATES = ['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED'];
  const docNo = (prefix, n) => `${prefix}-${String(n).padStart(6, '0')}`;
  //
  // WHO ISSUED IT IS KEPT WITH THE NUMBER (`paper`). An invoice is a paper of the day it was issued: the company's
  // name, address and registration as they were, the officer who stood behind it, its seal, its words on returns.
  // These used to be read from the settings each time the invoice was drawn - so the day the company changed its
  // authorised officer, or moved, every invoice it had ever issued changed with it. They are now written onto the
  // order once, in the transaction that gives the invoice its number, and read from there ever after (invoiceOf).
  // An invoice issued before this was so takes them as they are the first time it is asked for, and keeps them:
  // what they were on its own day was never recorded, and cannot be recovered.
  // NOT kept: how to pay. That is an instruction for money still owed - it must be the account that is right today.
  const paperNow = (s) => ({ at: nowMs(), seller: sellerOf(s), officer: s.profile.officer || '', returnPolicy: s.invoice.returnPolicy || '', footer: s.invoice.footer || '' });
  const paperKept = (o) => (o && o.paper && typeof o.paper === 'object' && o.paper.seller && typeof o.paper.seller === 'object' ? o.paper : null);
  async function numberDocs(orderId) {
    const oRef = db.doc(`store_orders/${orderId}`), cRef = db.doc('store_counters/documents');
    const settings = await getStoreSettings();
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(oRef), cSnap = await tx.get(cRef);
      if (!snap.exists) return null;
      const o = snap.data();
      // an order that was never sold has no invoice: one waiting for payment, run out of time, or
      // whose late payment went straight back
      if (!o.invoiceNo && !SOLD_STATES.includes(o.status)) return o;
      const c = cSnap.exists ? cSnap.data() : {};
      let inv = Number.isInteger(c.invoice) && c.invoice > 0 ? c.invoice : 0, rct = Number.isInteger(c.receipt) && c.receipt > 0 ? c.receipt : 0;
      const change = {};
      if (!o.invoiceNo) change.invoiceNo = docNo('INV', ++inv);
      if (o.pay !== 'CREDIT' && o.paidAt && !o.receiptNo) change.receiptNo = docNo('RCT', ++rct);
      const parts = Array.isArray(o.creditPayments) ? o.creditPayments : [];
      // (goods returned and taken off the debt - by: 'RETURN' - are not money received: no receipt)
      // (a part of ONE payment towards everything owed - `of` - has that payment's receipt and its number: numberDebtReceipt)
      if (o.pay === 'CREDIT' && parts.some((p) => !p.no && p.by !== 'RETURN' && !p.of)) change.creditPayments = parts.map((p) => (p.no || p.by === 'RETURN' || p.of ? p : Object.assign({}, p, { no: docNo('RCT', ++rct) })));
      // (with the number, or - for an invoice numbered before this was kept - now: once, and never again)
      if (!paperKept(o)) change.paper = paperNow(settings);
      if (!Object.keys(change).length) return o;
      // (the whole record is written: the count of credit notes - numberNote - is carried over, never dropped)
      if (change.invoiceNo || change.receiptNo || change.creditPayments) tx.set(cRef, Object.assign({ invoice: inv, receipt: rct, updatedAt: nowMs() }, Number.isInteger(c.note) && c.note > 0 ? { note: c.note } : {}));
      tx.update(oRef, change);
      return Object.assign({}, o, change);
    });
  }
  // THE RECEIPT OF ONE PAYMENT TOWARDS EVERYTHING OWED (store_debt_receipts/<its name>): one paper, one number, for
  // a payment that was spread over several orders - what each order owed before it, what it paid on each, what is
  // left, and the totals. Written with the payment, in its transaction (receiptOf), as things stood at that moment:
  // a receipt says what happened, and does not change when the debts do later. Numbered here, after, in the same row
  // as every other receipt (RCT-), and the parts on the orders are given the SAME number - one payment, one receipt.
  // Retried by the sweep if it failed, as an invoice's numbering is.
  const goodsOf = (o) => (Array.isArray(o.items) ? o.items : []).slice(0, 12).map((it) => ({ title: clip(it.title, 80), qty: it.qty || 0, unit: UNITS.includes(it.unit) ? it.unit : 'piece' }));
  function receiptOf(owed, split, at) {
    const paidOn = new Map(split.parts.map((p) => [p.orderId, p.amountKobo]));
    const rows = owed.slice().sort(dueOrder).map((x) => {
      const before = remainingOf(x.o), paid = paidOn.get(x.id) || 0;
      return { orderId: x.id, invoiceNo: x.o.invoiceNo || '', goods: goodsOf(x.o), dueAt: x.o.creditDueAt || 0, beforeKobo: before, paidKobo: paid, afterKobo: before - paid };
    });
    const first = owed[0] ? owed[0].o : {};
    return { rows, beforeKobo: rows.reduce((t, r) => t + r.beforeKobo, 0), amountKobo: rows.reduce((t, r) => t + r.paidKobo, 0), afterKobo: rows.reduce((t, r) => t + r.afterKobo, 0),
      buyer: billedTo(first), no: '', at };
  }
  async function numberDebtReceipt(id) {
    const rRef = db.doc(`store_debt_receipts/${id}`), cRef = db.doc('store_counters/documents');
    const first = await rRef.get();
    if (!first.exists) return null;
    const settings = await getStoreSettings();
    const paidIds = (first.data().rows || []).filter((r) => r.paidKobo > 0).map((r) => r.orderId).filter(idOk);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(rRef), cSnap = await tx.get(cRef);
      const oSnaps = [];
      for (const oid of paidIds) oSnaps.push(await tx.get(db.doc(`store_orders/${oid}`)));
      if (!snap.exists) return null;
      const r = snap.data(), c = cSnap.exists ? cSnap.data() : {};
      let rct = Number.isInteger(c.receipt) && c.receipt > 0 ? c.receipt : 0;
      const no = r.no || docNo('RCT', ++rct);
      // the orders' own invoice numbers, for an order numbered after the payment was written
      const rows = (r.rows || []).map((row) => { if (row.invoiceNo) return row; const k = paidIds.indexOf(row.orderId), o = k >= 0 && oSnaps[k].exists ? oSnaps[k].data() : null; return o && o.invoiceNo ? Object.assign({}, row, { invoiceNo: o.invoiceNo }) : row; });
      const change = {};
      if (!r.no) change.no = no;
      if (!paperKept(r)) change.paper = paperNow(settings);
      if (rows.some((row, i) => row.invoiceNo !== (r.rows[i] || {}).invoiceNo)) change.rows = rows;
      oSnaps.forEach((os, i) => {
        if (!os.exists) return;
        const parts = Array.isArray(os.data().creditPayments) ? os.data().creditPayments : [];
        if (parts.some((p) => p.of === id && p.no !== no)) tx.update(db.doc(`store_orders/${paidIds[i]}`), { creditPayments: parts.map((p) => (p.of === id ? Object.assign({}, p, { no }) : p)) });
      });
      if (!r.no) tx.set(cRef, Object.assign({}, c, { receipt: rct, updatedAt: nowMs() }));
      if (Object.keys(change).length) tx.update(rRef, change);
      return Object.assign({}, r, change);
    });
  }
  // The receipt as a paper: the shape the app and the admin page draw it from
  function debtPaperOf(id, r, s) {
    const kept = paperKept(r);
    return { kind: 'DEBT_RECEIPT', title: 'PAYMENT RECEIPT', id, number: r.no || '', date: r.at || 0, seller: kept ? kept.seller : sellerOf(s), officer: kept ? kept.officer || '' : s.profile.officer, footer: kept ? kept.footer || '' : s.invoice.footer,
      buyer: r.buyer || { name: '', shopName: '', phone: '', address: '' }, by: r.by === 'HAND' ? 'HAND' : 'PAYSTACK', receivedBy: r.by === 'HAND' ? clip(r.receivedBy, 60) : '', method: r.by === 'HAND' ? (HAND_METHODS.includes(r.method) ? r.method : '') : 'PAYSTACK', reference: clip(r.reference, 60),
      rows: (r.rows || []).map((x) => ({ orderId: x.orderId, invoiceNo: x.invoiceNo || '', goods: Array.isArray(x.goods) ? x.goods : [], dueAt: x.dueAt || 0, beforeKobo: x.beforeKobo || 0, paidKobo: x.paidKobo || 0, afterKobo: x.afterKobo || 0 })),
      beforeKobo: r.beforeKobo || 0, amountKobo: r.amountKobo || 0, afterKobo: r.afterKobo || 0, returnKobo: r.returnKobo || 0, words: nairaWords(r.amountKobo || 0),
      verifyUrl: r.no ? checkUrl(id) : '', qr: r.no ? (qrRows(checkUrl(id)) || []) : [] };
  }
  const numberQuietly = async (orderId) => {
    // (every sale comes through here: the order's discount code, if it has one, is counted as used - once)
    await couponUsed(orderId).catch((e) => log.error('store: coupon use', orderId, e && e.message));
    return numberDocs(orderId).catch((e) => { log.error('store: numbering', orderId, e && e.message); return null; });
  };
  // A CREDIT NOTE: the paper a company gives when it takes goods back - what came back, what it was worth, and what
  // became of the money (taken off the debt, refunded, or still to be refunded). It has a number of its own, in its
  // own unbroken row (CN-000001, ...), given ONCE - when the goods have come back and what is given for them is
  // fixed (the return is REFUNDING, REFUND_DUE or REFUNDED, for more than nothing). Like an invoice it keeps who
  // issued it (`paper`). The order is told the number too (`creditNotes`), so that its invoice can name it.
  // Nothing here moves money or changes what was given back: only the number and the names are written.
  const NOTE_STATES = ['REFUNDING', 'REFUND_DUE', 'REFUNDED'];
  async function numberNote(returnId) {
    const rRef = db.doc(`store_returns/${returnId}`), cRef = db.doc('store_counters/documents');
    const first = await rRef.get();
    if (!first.exists) return null;
    if (first.data().noteNo) return first.data();
    const oRef = db.doc(`store_orders/${first.data().orderId}`);
    const settings = await getStoreSettings();
    return db.runTransaction(async (tx) => {
      const rs = await tx.get(rRef), os = await tx.get(oRef), cs = await tx.get(cRef);
      if (!rs.exists) return null;
      const r = rs.data();
      if (r.noteNo || !NOTE_STATES.includes(r.status) || !(r.receivedAt > 0) || !(wholeKobo(r.refundKobo) > 0)) return r;
      const c = cs.exists ? cs.data() : {};
      const n = (Number.isInteger(c.note) && c.note > 0 ? c.note : 0) + 1;
      const change = { noteNo: docNo('CN', n), paper: paperNow(settings) };
      tx.set(cRef, { invoice: Number.isInteger(c.invoice) && c.invoice > 0 ? c.invoice : 0, receipt: Number.isInteger(c.receipt) && c.receipt > 0 ? c.receipt : 0, note: n, updatedAt: nowMs() });
      tx.update(rRef, change);
      if (os.exists) {
        const o = os.data(), more = { creditNotes: (Array.isArray(o.creditNotes) ? o.creditNotes : []).concat([{ no: change.noteNo, at: r.receivedAt, amountKobo: r.refundKobo, returnId }]).slice(-20) };
        // what came off the debt for these goods is a row of the trader's account: it is told the note's number too, so that
        // the statement can name it (the newest such row of that amount not yet named - nothing else of the row is touched)
        const parts = Array.isArray(o.creditPayments) ? o.creditPayments : [], off = wholeKobo(r.offDebtKobo) || 0;
        let at = -1;
        if (off > 0) parts.forEach((p, i) => { if (p && p.by === 'RETURN' && !p.note && p.amountKobo === off) at = i; });
        if (at >= 0) more.creditPayments = parts.map((p, i) => (i === at ? Object.assign({}, p, { note: change.noteNo }) : p));
        tx.update(oRef, more);
      }
      return Object.assign({}, r, change);
    });
  }
  const noteDue = (r) => !!r && !r.noteNo && NOTE_STATES.includes(r.status) && r.receivedAt > 0 && wholeKobo(r.refundKobo) > 0;
  // IN ORDER OF TIME. A note is numbered the moment its goods come back - but a return from before credit notes had
  // numbers gets its number when it is first asked for. So that the row of numbers still follows the days, every
  // older return that is due a number is given one first, oldest first.
  async function numberNoteInOrder(returnId) {
    const first = await db.doc(`store_returns/${returnId}`).get();
    if (!first.exists) return null;
    if (noteDue(first.data())) {
      const older = [];
      for (const state of NOTE_STATES) (await db.collection('store_returns').where('status', '==', state).limit(300).get()).docs.forEach((d) => { if (d.id !== returnId && noteDue(d.data()) && d.data().receivedAt < first.data().receivedAt) older.push({ id: d.id, at: d.data().receivedAt }); });
      older.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      for (const one of older) await numberNote(one.id);
    }
    return numberNote(returnId);
  }
  const noteQuietly = (returnId) => numberNoteInOrder(returnId).catch((e) => { log.error('store: credit note', returnId, e && e.message); return null; });

  // THE CREDIT NOTE OF A CANCELLED ORDER. An invoice that was issued and then undone (the order cancelled, its money
  // going back or its debt wiped) is answered by a credit note for the whole of it - so the books show the invoice AND
  // the paper that cancels it, not an invoice that simply stops. Numbered in the same row as the other credit notes,
  // once; only for an order that HAS an invoice (one never sold has nothing to cancel). Kept on the order
  // (`cancelNote`: its number, the day of the cancelling, who issued it) and named in `creditNotes` like the others.
  const UNDONE = UNDONE_STATES;
  async function numberCancelNote(orderId) {
    const oRef = db.doc(`store_orders/${orderId}`), cRef = db.doc('store_counters/documents');
    const first = await oRef.get();
    if (!first.exists) return null;
    if (first.data().cancelNote && first.data().cancelNote.no) return first.data();
    const settings = await getStoreSettings();
    return db.runTransaction(async (tx) => {
      const os = await tx.get(oRef), cs = await tx.get(cRef);
      if (!os.exists) return null;
      const o = os.data();
      if ((o.cancelNote && o.cancelNote.no) || !UNDONE.includes(o.status) || !o.invoiceNo || !(wholeKobo(o.totalKobo) > 0)) return o;
      const c = cs.exists ? cs.data() : {};
      const n = (Number.isInteger(c.note) && c.note > 0 ? c.note : 0) + 1, no = docNo('CN', n);
      // the day it was cancelled: the first step of its story that says so
      const when = ((Array.isArray(o.timeline) ? o.timeline : []).find((t) => t && UNDONE.includes(t.status)) || {}).at || nowMs();
      const change = { cancelNote: { no, at: when, paper: paperNow(settings) }, creditNotes: (Array.isArray(o.creditNotes) ? o.creditNotes : []).concat([{ no, at: when, amountKobo: o.totalKobo, returnId: '' }]).slice(-20) };
      tx.set(cRef, { invoice: Number.isInteger(c.invoice) && c.invoice > 0 ? c.invoice : 0, receipt: Number.isInteger(c.receipt) && c.receipt > 0 ? c.receipt : 0, note: n, updatedAt: nowMs() });
      tx.update(oRef, change);
      return Object.assign({}, o, change);
    });
  }
  const cancelNoteQuietly = (orderId) => numberCancelNote(orderId).catch((e) => { log.error('store: cancel note', orderId, e && e.message); return null; });
  const REASON_WORDS = { DAMAGED: 'Damaged goods', WRONG_ITEM: 'Wrong item sent', NOT_AS_DESCRIBED: 'Not as described', WRONG_SIZE: 'Wrong size', MISSING_ITEMS: 'Items missing', NOT_WORKING: 'Not working', CHANGED_MIND: 'Customer changed their mind', OTHER: 'Other' };
  // Who a paper of an order is made out to.
  const billedTo = (o) => { const d = o.delivery || {}; return o.channel === 'COUNTER' && !o.buyerId ? { name: o.buyerName || 'Walk-in customer', shopName: '', phone: o.buyerPhone || '', address: '' }
    : { name: o.buyerName || '', shopName: o.shopName || '', phone: o.buyerPhone || '', address: [d.address, d.city, d.state, d.method === 'ABROAD' ? d.countryName || countryName(d.country) : ''].filter(Boolean).join(', ') }; };
  // The credit note of a return (`r`), of the order `o`. IT HAS THE SHAPE OF AN INVOICE (invoiceOf), so that the
  // admin page and the app draw it with the drawing they already have - `kind` tells them which words to use:
  //   subtotalKobo  what the goods that came back were worth        discountKobo  taken off that by the company (it gave back less)
  //   deliveryKobo  the delivery fee given back with them           totalKobo     what was given back in all
  //   settled       what became of it, line by line: taken off the debt, refunded, or still to be refunded
  function noteOf(id, r, o, s) {
    const kept = paperKept(r);
    const lines = (Array.isArray(r.items) ? r.items : []).map((it) => ({ title: it.title || '', qty: it.qty || 0, unit: UNITS.includes(it.unit) ? it.unit : 'piece', unitPriceKobo: it.unitPriceKobo || 0, lineKobo: it.lineKobo || 0 }));
    const goods = lines.reduce((sum, l) => sum + l.lineKobo, 0), total = Math.max(0, wholeKobo(r.refundKobo) || 0);
    const offDebt = Math.min(total, Math.max(0, wholeKobo(r.offDebtKobo) || 0)), back = total - offDebt, done = r.status === 'REFUNDED';
    const settled = [];
    if (offDebt > 0) settled.push({ label: 'Taken off what is owed', amountKobo: offDebt });
    if (back > 0) settled.push({ label: r.way === 'PAYSTACK' ? (done ? 'Refunded through Paystack' : 'Being refunded through Paystack') : (done ? 'Refunded by the company' : 'To be refunded by the company'), amountKobo: back });
    return {
      kind: 'CREDIT_NOTE', title: 'CREDIT NOTE', number: r.noteNo || '', orderId: r.orderId || '', returnId: id, against: o.invoiceNo || '', date: r.receivedAt || 0,
      // CREDITED: all of it came off the debt. REFUNDED: the money has gone back. REFUNDING / REFUND_DUE: it is on its way / the company has still to hand it back.
      status: done ? (back > 0 ? 'REFUNDED' : 'CREDITED') : (r.way === 'PAYSTACK' ? 'REFUNDING' : 'REFUND_DUE'),
      onCredit: o.pay === 'CREDIT', dueAt: 0, seller: kept ? kept.seller : sellerOf(s), buyer: billedTo(o), lines,
      subtotalKobo: goods, discountKobo: Math.max(0, goods - total), deliveryKobo: Math.max(0, total - goods), deliveryMethod: '', totalKobo: total,
      paidKobo: 0, balanceKobo: 0, returnedKobo: 0, receipts: [], settled, reason: REASON_WORDS[r.reason] || '', words: nairaWords(total), creditNotes: [], receiptNo: '',
      // what the three lines above its total are called on this note
      sumLabels: ['Goods returned', 'Deduction', 'Delivery fee returned'],
      footer: kept ? kept.footer || '' : s.invoice.footer, vatKobo: 0, vatBp: 0, payInstructions: '', returnPolicy: '', officer: kept ? kept.officer || '' : s.profile.officer,
      verifyUrl: r.noteNo ? checkUrl(id) : '', qr: r.noteNo ? (qrRows(checkUrl(id)) || []) : [],
    };
  }
  // The VAT inside a priced basket's total, when the company charges it: prices include it, so of
  // what is taxable (goods not zero-rated; delivery only if the company says so) it is rate/(100+rate).
  function vatIn(q, settings) {
    if (!settings.tax.vatEnabled) return 0;
    const taxable = q.lines.filter((l) => !l.gone && !l.vatZero).reduce((sum, l) => sum + (l.lineKobo || 0), 0) + (settings.tax.vatOnDelivery ? (q.deliveryKobo || 0) : 0);
    return Math.round(taxable * settings.tax.vatBp / (10000 + settings.tax.vatBp));
  }
  // The credit note of a cancelled order (numberCancelNote): the whole invoice, undone. An invoice's shape, as noteOf's.
  //   settled: what became of the money - what was still owed is taken off the debt; what had been paid goes back.
  //   Through Paystack the shop knows whether it HAS gone back. By hand it does not (nothing records the handing
  //   back of a cancelled order's money), so the note says only that it is the company's to return.
  function cancelNoteOf(id, o, s) {
    const inv = invoiceOf(id, o, s), kept = o.cancelNote && paperKept(o.cancelNote), total = inv.totalKobo;
    const credit = o.pay === 'CREDIT', paystack = !credit && o.paidBy !== 'HAND';
    const paid = credit ? Math.min(total, Math.max(0, wholeKobo(o.creditReturnedKobo) || 0)) : total, off = total - paid;
    const settled = [];
    if (off > 0) settled.push({ label: 'Taken off what is owed', amountKobo: off });
    const handed = !paystack && !!(o.handedBack && o.handedBack.at);
    if (paid > 0) settled.push({ label: paystack ? (o.status === 'REFUNDED' ? 'Refunded through Paystack' : 'Being refunded through Paystack') : (handed ? 'Refunded by the company' : 'Amount paid, for the company to return'), amountKobo: paid });
    return Object.assign({}, inv, {
      kind: 'CREDIT_NOTE', title: 'CREDIT NOTE', number: (o.cancelNote && o.cancelNote.no) || '', returnId: '', against: inv.number, date: (o.cancelNote && o.cancelNote.at) || 0,
      // VOIDED: the invoice is cancelled and nothing more is said of the money here (see `settled`)
      status: paid === 0 ? 'CREDITED' : (paystack ? (o.status === 'REFUNDED' ? 'REFUNDED' : 'REFUNDING') : (handed ? 'REFUNDED' : 'VOIDED')),
      dueAt: 0, paidKobo: 0, balanceKobo: 0, returnedKobo: 0, receipts: [], settled, reason: clip(o.note, 200) || 'Order cancelled', creditNotes: [], receiptNo: '',
      sumLabels: ['Goods', 'Discount', 'Delivery'], payInstructions: '', returnPolicy: '',
      seller: kept ? kept.seller : inv.seller, officer: kept ? kept.officer || '' : inv.officer, footer: kept ? kept.footer || '' : inv.footer,
    });
  }
  // The invoice of an order, as it stands now. `s`: the shop's settings (whose name and address head it).
  function invoiceOf(id, o, s) {
    const kept = paperKept(o);   // who issued it, as kept with its number (see numberDocs); null for one not yet asked for since that was kept
    const credit = o.pay === 'CREDIT', total = o.totalKobo || 0;
    const undone = o.status === 'CANCELLED' || o.status === 'REFUND_PENDING' || o.status === 'REFUNDED';
    // goods returned: on credit, what was taken off the debt for them; otherwise what was refunded for them
    const offDebt = credit ? (Array.isArray(o.creditPayments) ? o.creditPayments : []).filter((p) => p.by === 'RETURN').reduce((sum, p) => sum + (p.amountKobo || 0), 0) : 0;
    const returned = credit ? offDebt : Math.max(0, wholeKobo(o.returnedKobo) || 0);
    const covered = credit ? paidOf(o) : (o.paidAt ? total : 0);   // of the total: what no longer has to be paid
    const paid = covered - offDebt;                                // ...and what of that was money received
    const d = o.delivery || {};
    // `by`: 'PAYSTACK' (paid in the app) or 'HAND' (the company received it itself). For one by hand,
    // `method` says how it came ('CASH', 'TRANSFER', 'POS'; '' for one recorded before that was asked)
    // and `reference` is the bank's or the till's, if one was written.
    const how = (by, method, reference) => (by === 'PAYSTACK' ? { by: 'PAYSTACK', method: 'PAYSTACK', reference: '' }
      : { by: 'HAND', method: HAND_METHODS.includes(method) ? method : '', reference: clip(reference, 60) });
    const receipts = credit
      ? (Array.isArray(o.creditPayments) ? o.creditPayments : []).filter((p) => p.by !== 'RETURN').map((p) => Object.assign({ number: p.no || '', at: p.at || 0, amountKobo: p.amountKobo || 0 }, how(p.by, p.method, p.reference)))
      : (o.paidAt ? [Object.assign({ number: o.receiptNo || '', at: o.paidAt, amountKobo: total }, how(o.paidBy === 'HAND' ? 'HAND' : 'PAYSTACK', o.paidMethod, o.paidReference))] : []);
    return {
      // THE DATE OF AN INVOICE DOES NOT MOVE. Paid for at once: the day it was paid. On credit: the day the goods were
      // taken - not the day the last of the debt came in (that day is the last receipt's). It used to become that day
      // when the debt was settled: the same invoice then carried one date before and another after.
      number: o.invoiceNo || '', orderId: id, date: (credit ? o.createdAt : (o.paidAt || o.createdAt)) || 0,
      // WHAT THE PAPER IS CALLED. Goods paid for in full when they were sold (in the app, or at the counter): the paper is
      // the buyer's proof of having paid - a SALES RECEIPT. Goods on credit: an INVOICE, which asks for payment and lists
      // what has come in - and stays one when the last of it is paid. An order undone: an invoice, marked cancelled.
      title: !credit && !undone && covered >= total ? 'SALES RECEIPT' : 'INVOICE', kind: 'INVOICE',
      // THE TOTAL IN WORDS, beside its figures - figures can be altered with a stroke; the words say what was meant
      words: nairaWords(total),
      // the credit notes given for goods returned from this order: their numbers, so that the invoice names them
      creditNotes: (Array.isArray(o.creditNotes) ? o.creditNotes : []).filter((n) => n && n.no).map((n) => ({ number: String(n.no), at: n.at || 0, amountKobo: wholeKobo(n.amountKobo) || 0 })),
      against: '', settled: [], reason: '', sumLabels: [],
      // A SALES RECEIPT'S OWN NUMBER: paid in full by ONE payment, the paper is that payment's receipt - and says its number first
      // (the invoice's follows). Paid in parts, each part has a receipt of its own, listed on the paper: none stands for the whole.
      receiptNo: !credit && !undone && covered >= total && receipts.length === 1 && receipts[0].number ? receipts[0].number : '',
      // CANCELLED: undone, nothing was kept. Otherwise by what has been paid of it.
      status: undone ? 'CANCELLED' : (covered >= total ? 'PAID' : (covered > 0 ? 'PART_PAID' : 'UNPAID')),
      onCredit: credit, dueAt: credit && !undone && covered < total ? (o.creditDueAt || 0) : 0,
      seller: kept ? kept.seller : sellerOf(s),
      buyer: billedTo(o),
      lines: (Array.isArray(o.items) ? o.items : []).map((it) => ({ title: it.title || '', qty: it.qty || 0, unit: UNITS.includes(it.unit) ? it.unit : 'piece', unitPriceKobo: it.unitPriceKobo || 0, lineKobo: it.lineKobo || 0 })),
      // (sold at the counter: nothing was delivered, and a discount may have been given)
      subtotalKobo: o.subtotalKobo || 0, discountKobo: Math.max(0, wholeKobo(o.discountKobo) || 0), deliveryKobo: o.deliveryKobo || 0, deliveryMethod: o.channel === 'COUNTER' ? 'COUNTER' : (d.method || ''), totalKobo: total,
      paidKobo: undone ? 0 : paid, balanceKobo: undone ? 0 : Math.max(0, total - covered), returnedKobo: undone ? 0 : returned, receipts, footer: kept ? kept.footer || '' : s.invoice.footer,
      // VAT inside the total, as fixed when the order was made (0: none was charged)
      vatKobo: Math.max(0, wholeKobo(o.vatKobo) || 0), vatBp: Math.max(0, wholeKobo(o.vatBp) || 0),
      // how to pay is said only while there is something to pay
      payInstructions: !undone && covered < total ? s.invoice.payInstructions : '', returnPolicy: kept ? kept.returnPolicy || '' : s.invoice.returnPolicy, officer: kept ? kept.officer || '' : s.profile.officer,
      // WHERE THIS PAPER CAN BE CHECKED, and that address as a QR code (its squares, row by row: the phone and the
      // admin page only draw them). Whoever is handed the paper scans it and is shown, by the shop's own server,
      // what the paper should say - so a paper that was altered, or made up, shows itself. See checkPage.
      verifyUrl: o.invoiceNo ? checkUrl(id) : '', qr: o.invoiceNo ? (qrRows(checkUrl(id)) || []) : [],
    };
  }
  // The company, as it heads a paper. All of it is what the administrator wrote in the settings;
  // what was left empty is empty here, and the paper leaves that line out.
  function sellerOf(s) {
    return { name: s.storeName, legalName: s.invoice.legalName, address: s.invoice.address, taxId: s.invoice.taxId, phone: s.contact.phone,
      rcNo: s.profile.rcNo, businessAddress: s.profile.businessAddress, state: s.profile.state, country: s.profile.country, email: s.profile.email, website: s.profile.website, logo: s.profile.logo, seal: s.profile.seal || '' };
  }
  // What a trader has taken on credit and paid, in order of time, with what was owed after each:
  // the statement of their account. Cancelled orders are left out - their payments went back.
  async function statementOf(uid) {
    const snap = await db.collection('store_orders').where('buyerId', '==', uid).orderBy('createdAt', 'desc').limit(200).get();
    const rows = [], joined = new Map();
    snap.docs.forEach((d) => {
      const o = d.data();
      if (o.pay !== 'CREDIT' || o.creditState === 'VOID' || !SOLD_STATES.includes(o.status)) return;
      rows.push({ at: o.createdAt || 0, kind: 'INVOICE', number: o.invoiceNo || '', orderId: d.id, amountKobo: o.totalKobo || 0 });
      (Array.isArray(o.creditPayments) ? o.creditPayments : []).forEach((p) => {
        // the parts of ONE payment towards everything owed are one line, under its one receipt
        if (p.of && p.by !== 'RETURN') { const g = joined.get(p.of); if (g) { g.amountKobo += p.amountKobo || 0; g.at = Math.min(g.at, p.at || 0); if (!g.number && p.no) g.number = p.no; return; }
          const row = { at: p.at || 0, kind: 'PAYMENT', number: p.no || '', orderId: '', receiptId: p.of, amountKobo: p.amountKobo || 0 }; joined.set(p.of, row); rows.push(row); return; }
        rows.push({ at: p.at || 0, kind: p.by === 'RETURN' ? 'RETURN' : 'PAYMENT', number: p.by === 'RETURN' ? (p.note || '') : (p.no || ''), orderId: d.id, amountKobo: p.amountKobo || 0 });
      });
    });
    rows.sort((a, b) => a.at - b.at || (a.kind === 'INVOICE' ? -1 : 1));
    let balance = 0;
    rows.forEach((r) => { balance += r.kind === 'INVOICE' ? r.amountKobo : -r.amountKobo; r.balanceKobo = Math.max(0, balance); });
    return { rows, owedKobo: Math.max(0, balance) };
  }

  // THE COMPANY is told too, when there is an order to prepare (paid for, or accepted on credit) -
  // or it would lie unseen until somebody happened to open the admin page. Who is told: each admin
  // who has asked to be, on the "Me" page of the Salog Store app on their own phone
  // (`store_alerts/<uid>`; only an admin can ask - POST /api/admin/store/alerts). The notice carries
  // no order to open: the order is the buyer's, and it is the admin page that it is worked from.
  async function tellCompany(orderId) {
    try {
      if (!sendPush) return 0;
      const snap = await db.doc(`store_orders/${orderId}`).get();
      if (!snap.exists) return 0;
      const o = snap.data();
      const who = clip(o.shopName || o.buyerName || '', 60);
      const asked = (await db.collection('store_alerts').limit(10).get()).docs;
      let sent = 0;
      for (const d of asked) sent += await push(d.id, 'NEW_ORDER', { amount: naira(o.totalKobo || 0), who, credit: o.pay === 'CREDIT' }, '');
      return sent;
    } catch (e) { log.error('store: company notice', e && e.message); return 0; }
  }

  // The same people, told of something else that waits for the company (a return asked for).
  async function tellAdmins(kind, v) {
    try {
      if (!sendPush) return 0;
      const asked = (await db.collection('store_alerts').limit(10).get()).docs;
      let sent = 0;
      for (const d of asked) sent += await push(d.id, kind, v || {}, '');
      return sent;
    } catch (e) { log.error('store: company notice', e && e.message); return 0; }
  }

  // WHERE PAYSTACK SENDS THE BUYER AFTER PAYING: a small page of this server's (GET /store/paid)
  // that says "go back to the app" and, in the Salog Store app's case, has a button that opens it at
  // the order. Without it the buyer was left on Paystack's last screen, not knowing whether to wait.
  // The page learns nothing and changes nothing: whether a payment counted is decided by Paystack's
  // own notice and by asking Paystack, never by anyone arriving here.
  const PUBLIC_BASE = String(deps.publicBase || 'https://api.salogapp.com').replace(/\/+$/, '');
  // THE PAGE A PAPER'S QR CODE LEADS TO. Public: it is opened by whoever was handed the paper - a customer's
  // accountant, a bank, a buyer of the buyer. The address holds the order's own name, which nobody can guess
  // (ten random hex digits and the moment it was made) - and the page says only what the paper itself says:
  // whose it is, its number and date, the customer's name, what it came to, what has been paid. No phone number,
  // no address, no goods. A name that is not an order's, or an order with no invoice, is "not known": the same
  // answer for both, so that nothing is learned by trying names.
  const checkUrl = (id) => `${PUBLIC_BASE}/store/check/${id}`;
  // (an order made in the app: STO-<time>-<10 random hex>. A SALE AT THE COUNTER has a name of another make - STO-C<16 to 32
  // random hex>, see counter-sale - and its paper carries the same code: it is checked here like any other.)
  const CHECK_ID = /^STO-(?:[0-9A-Z]{1,20}-[0-9A-F]{10}|C[0-9A-F]{16,32})$/;
  const web = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  // The customer's name on the public check page, only enough of it to compare with the paper: the first two letters
  // of each word ("Be••• St•••"). Whoever holds the paper reads the whole name on it; whoever has only a photograph
  // of a QR code learns no more than that a paper of this shop is genuine.
  const hideName = (v) => String(v || '').split(/\s+/).filter(Boolean).map((w) => { const c = Array.from(w); return c.length <= 2 ? w : c.slice(0, 2).join('') + '•'.repeat(Math.min(3, c.length - 2)); }).join(' ');
  async function checkPage(id) {
    let v = null, cancelledBy = '';
    if (typeof id === 'string' && CHECK_ID.test(id)) {
      const snap = await db.collection('store_orders').doc(id).get();
      if (snap.exists && snap.data().invoiceNo) v = invoiceOf(id, snap.data(), await getStoreSettings());
      if (v && snap.data().cancelNote && snap.data().cancelNote.no) cancelledBy = String(snap.data().cancelNote.no);
    } else if (typeof id === 'string' && DEBT.test(id)) {
      // the receipt of a payment towards everything owed: its name is as hard to guess as an order's
      const snap = await db.doc(`store_debt_receipts/${id}`).get();
      if (snap.exists && snap.data().no) v = debtPaperOf(id, snap.data(), await getStoreSettings());
    } else if (retIdOk(id)) {
      // a credit note's code holds its return's name - as hard to guess as an order's
      const snap = await db.collection('store_returns').doc(id).get();
      if (snap.exists && snap.data().noteNo) {
        const o = await db.collection('store_orders').doc(String(snap.data().orderId || '')).get();
        if (o.exists) v = noteOf(id, snap.data(), o.data(), await getStoreSettings());
      }
    }
    const note = !!v && v.kind === 'CREDIT_NOTE', receipt = !!v && v.kind === 'DEBT_RECEIPT';
    const day = paperDay;
    const state = receipt ? ['Payment received', '#15803d'] : v ? { PAID: ['Paid in full', '#15803d'], PART_PAID: ['Part paid', '#b45309'], CANCELLED: ['Cancelled', '#b91c1c'], UNPAID: ['Not yet paid', '#b45309'],
      CREDITED: ['Taken off what is owed', '#15803d'], REFUNDED: ['Refunded', '#15803d'], REFUNDING: ['Refund on its way', '#b45309'], REFUND_DUE: ['Refund not yet paid', '#b45309'], VOIDED: ['Invoice cancelled', '#b91c1c'] }[v.status] : null;
    const row = (k, val) => (val ? `<div><span>${web(k)}</span><b>${web(val)}</b></div>` : '');
    const body = v
      ? `<p class="ok">Genuine</p><h1>This paper was issued by ${web(v.seller.legalName || v.seller.name || 'Salog Store')}</h1>
<p>Compare what is written here with the paper in your hand. If they differ, the paper has been changed.</p>
<div class="f">${receipt ? row('Receipt number', v.number) + row('Date', day(v.date)) + row('Customer', hideName(v.buyer.shopName || v.buyer.name)) + row('Amount paid', naira(v.amountKobo)) + row('Owed before', naira(v.beforeKobo)) + row('Owed after', naira(v.afterKobo)) : ''}${receipt ? '' : `${note ? row('Credit note number', v.number) + row('Date', day(v.date)) + row('Customer', hideName(v.buyer.shopName || v.buyer.name)) + row('Against invoice', v.against) + row('Total credit', naira(v.totalKobo)) : ''}${note ? '' : row('Invoice number', v.number) + row('Date', day(v.date)) + row('Customer', hideName(v.buyer.shopName || v.buyer.name)) + row('Total', naira(v.totalKobo)) + row('Paid', naira(v.paidKobo))}${row(v.onCredit ? 'Goods returned' : 'Refunded for goods returned', v.returnedKobo > 0 ? naira(v.returnedKobo) : '')}${row('Balance due', v.balanceKobo > 0 ? naira(v.balanceKobo) : '')}`}
${row('Cancelled by credit note', cancelledBy)}<div><span>Status</span><b style="color:${state[1]}">${state[0]}</b></div></div>
<p class="ha">Ka kwatanta abin da ke nan da takardar da ke hannunka. Idan sun bambanta, an canza takardar.</p>`
      : `<p class="no">Not known</p><h1>This paper is not known to Salog Store</h1>
<p>No invoice of ours has this code. Do not rely on the paper; ask the shop.</p><p class="ha">Babu takardarmu mai wannan lambar. Kada ka dogara da ita; ka tambayi shagon.</p>`;
    return { found: !!v, html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Salog Store - check a paper</title>
<style>body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14171a;background:#f9fafb}
main{max-width:28rem;margin:0 auto;padding:2rem 1.25rem}h1{font-size:1.3rem;line-height:1.3;margin:.5rem 0 .6rem}p{color:#657786;margin:0 0 1.1rem}
.ok,.no{display:inline-block;font-weight:700;font-size:.85rem;padding:.25rem .7rem;border-radius:999px;margin:0;color:#fff}.ok{background:#15803d}.no{background:#b91c1c}
.f{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:.4rem 1rem;margin:0 0 1.1rem}.f div{display:flex;justify-content:space-between;gap:1rem;padding:.6rem 0;border-bottom:1px solid #e5e7eb}
.f div:last-child{border-bottom:0}.f span{color:#657786}.f b{text-align:right;overflow-wrap:anywhere}.ha{font-size:.9rem}
@media(prefers-color-scheme:dark){body{background:#0a0a0a;color:#f8fafc}p,.f span{color:#cbd5e1}.f{background:#141414;border-color:#2a2a2a}.f div{border-color:#2a2a2a}}</style></head>
<body><main>${body}</main></body></html>` };
  }
  // ---- THE SHOP ON THE WEB (18 December 2026). Until then the shop's goods were inside the app only, behind a sign-in,
  // so a person searching Google for "rice wholesale Kano" could never come upon them. Now each product that is for
  // sale has a public page of its own (/shop/p/<id>) and the shop a list of them by category (/shop), both in the
  // sitemap: the picture, the price of one and the lower prices for more, what it is sold by, the least order, and
  // whether it is in stock (never how many). Buying is still done in the app: the page's button opens it on that
  // product (salogstore://product/<id>), or Google Play for it on a phone without it. Hausa at ?lang=ha.
  // A product switched off, or with no price, has no page (404) - and is not in the sitemap.
  const UNIT_WORDS = { piece: ['piece', 'guda'], carton: ['carton', 'katan'], dozen: ['dozen', 'dozin'], pack: ['pack', 'fakiti'], bag: ['bag', 'buhu'],
    bundle: ['bundle', 'dami'], roll: ['roll', 'nadi'], crate: ['crate', 'kireti'] };
  const onWeb = (p) => p && p.active !== false && wholeKobo(p.priceKobo) > 0 && typeof p.title === 'string' && p.title.trim() !== '';
  const webImage = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '');
  const shopStyle = `<style>body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14171a;background:#f9fafb}
a{color:inherit}main{max-width:60rem;margin:0 auto;padding:1rem 1rem 3rem}header{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.4rem 0 1rem}
header a.n{font-weight:800;font-size:1.15rem;text-decoration:none}header a.l{font-size:.9rem;color:#5b21b6}h1{font-size:1.45rem;line-height:1.25;margin:.2rem 0 .5rem}
.cats{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 1rem}.cats a{text-decoration:none;border:1px solid #d1d5db;border-radius:999px;padding:.3rem .8rem;font-size:.9rem;background:#fff}
.cats a.on{background:#5b21b6;border-color:#5b21b6;color:#fff}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr));gap:.8rem}
.card{display:block;text-decoration:none;background:#fff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden}.card img,.card .ph{width:100%;aspect-ratio:1;object-fit:cover;background:#eef0f3;display:block}
.card div{padding:.55rem .7rem .7rem}.card p{margin:0}.t{font-weight:600;font-size:.95rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.pr{font-weight:800;margin-top:.25rem!important}.mut{color:#5f6b7a;font-size:.88rem}.out{color:#b91c1c;font-weight:600;font-size:.88rem}
.pg{display:flex;justify-content:space-between;margin-top:1.4rem}.pg a{text-decoration:none;font-weight:600;color:#5b21b6}
.prod{display:grid;gap:1.2rem}@media(min-width:44rem){.prod{grid-template-columns:1fr 1fr}}.pics img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:14px;background:#eef0f3;display:block;margin-bottom:.6rem}
.big{font-size:1.7rem;font-weight:800;margin:.2rem 0}.was{text-decoration:line-through;color:#5f6b7a;font-weight:400;font-size:1rem;margin-left:.5rem}
table{border-collapse:collapse;margin:.6rem 0 1rem;width:100%;max-width:22rem}td{padding:.4rem .2rem;border-bottom:1px solid #e5e7eb}td:last-child{text-align:right;font-weight:700}
.b{display:block;text-align:center;background:#5b21b6;color:#fff;text-decoration:none;font-weight:700;padding:.9rem 1rem;border-radius:999px;margin:1rem 0 .4rem}
.d{white-space:pre-line}footer{margin-top:2.5rem;color:#5f6b7a;font-size:.85rem}
@media(prefers-color-scheme:dark){body{background:#0a0a0a;color:#f8fafc}.card,.cats a{background:#141414;border-color:#2a2a2a}.mut,footer,.was{color:#cbd5e1}td{border-color:#2a2a2a}
header a.l,.pg a{color:#c4b5fd}.cats a.on{background:#7c3aed;border-color:#7c3aed}.b{background:#7c3aed}.card img,.card .ph,.pics img{background:#1f1f1f}}</style>`;
  function shopHead({ title, description, url, alt, ha, image, jsonLd, index }) {
    return `<!doctype html><html lang="${ha ? 'ha' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${web(title)}</title><meta name="description" content="${web(clip(description, 160))}">${index ? '' : '<meta name="robots" content="noindex">'}
<link rel="canonical" href="${web(url)}"><link rel="alternate" hreflang="${ha ? 'en' : 'ha'}" href="${web(alt)}"><link rel="alternate" hreflang="${ha ? 'ha' : 'en'}" href="${web(url)}">
<meta property="og:type" content="website"><meta property="og:title" content="${web(title)}"><meta property="og:description" content="${web(clip(description, 200))}"><meta property="og:url" content="${web(url)}">
${image ? `<meta property="og:image" content="${web(image)}">` : ''}${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
${shopStyle}</head>`;
  }
  // what one costs, said for people: "₦12,000 a bag" / "₦12,000 kowane buhu"
  const perUnit = (kobo, p, ha) => { const u = UNIT_WORDS[unitOf(p)] || UNIT_WORDS.piece; return ha ? `${naira(kobo)} kowane ${u[1]}` : `${naira(kobo)} a ${u[0]}`; };
  const lowest = (p) => Math.min(wholeKobo(p.priceKobo), ...tiersOf(p).map((t) => t.priceKobo));
  async function shopListPage(query) {
    const q = query || {}, ha = q.lang === 'ha', say = (en, h) => (ha ? h : en);
    const settings = await getStoreSettings(), name = settings.storeName || 'Salog Store';
    const all = (await allProducts()).filter(onWeb);
    const cats = settings.categories.filter((c) => all.some((p) => fold(p.category) === fold(c)));
    const cat = typeof q.c === 'string' ? cats.find((c) => fold(c) === fold(clip(q.c, 40))) || '' : '';
    const list = all.filter((p) => !cat || fold(p.category) === fold(cat)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const size = 48, pages = Math.max(1, Math.ceil(list.length / size)), page = Math.min(Math.max(0, Math.floor(Number(q.page)) || 0), pages - 1);
    const link = (o) => { const u = new URLSearchParams(); if (o.c) u.set('c', o.c); if (o.page) u.set('page', String(o.page)); if (o.ha) u.set('lang', 'ha'); const t = u.toString(); return `${PUBLIC_BASE}/shop${t ? '?' + t : ''}`; };
    const here = link({ c: cat, page, ha }), alt = link({ c: cat, page, ha: !ha });
    const cards = list.slice(page * size, page * size + size).map((p) => {
      const img = webImage((Array.isArray(p.thumbs) && p.thumbs[0]) || (Array.isArray(p.images) && p.images[0]));
      const out = (Number(p.stock) || 0) < minQtyOf(p);
      return `<a class="card" href="${web(PUBLIC_BASE + '/shop/p/' + encodeURIComponent(p.id) + (ha ? '?lang=ha' : ''))}">${img ? `<img src="${web(img)}" alt="${web(clip(p.title, 80))}" loading="lazy">` : '<span class="ph"></span>'}
<div><p class="t">${web(clip(p.title, 90))}</p><p class="pr">${web(perUnit(wholeKobo(p.priceKobo), p, ha))}</p>${out ? `<p class="out">${say('Sold out', 'Ya ƙare')}</p>` : lowest(p) < wholeKobo(p.priceKobo) ? `<p class="mut">${say('Less for more: from ', 'Ƙasa idan da yawa: daga ')}${web(naira(lowest(p)))}</p>` : ''}</div></a>`;
    }).join('\n');
    const title = cat ? `${cat} - ${name}` : say(`${name} - wholesale goods`, `${name} - kayan sari`);
    const about = say(`${list.length} products${cat ? ' in ' + cat : ''} at ${name}. See the price of each, and the lower price for more. Buy in the Salog Store app.`,
      `Kaya ${list.length}${cat ? ' a ' + cat : ''} a ${name}. Duba farashin kowanne, da farashin rangwame idan da yawa. Saya a manhajar Salog Store.`);
    return shopHead({ title, description: about, url: here, alt, ha, index: list.length > 0 }) + `<body><main><header><a class="n" href="${web(link({ ha }))}">${web(name)}</a><a class="l" href="${web(alt)}">${ha ? 'English' : 'Hausa'}</a></header>
<h1>${web(cat || say('All goods', 'Duk kaya'))}</h1><p class="mut">${web(about)}</p>
${cats.length ? `<nav class="cats"><a href="${web(link({ ha }))}"${cat ? '' : ' class="on"'}>${say('All', 'Duka')}</a>${cats.map((c) => `<a href="${web(link({ c, ha }))}"${c === cat ? ' class="on"' : ''}>${web(c)}</a>`).join('')}</nav>` : ''}
${list.length ? `<div class="grid">${cards}</div>` : `<p>${say('Nothing here yet.', 'Babu komai a nan tukuna.')}</p>`}
<div class="pg">${page > 0 ? `<a href="${web(link({ c: cat, page: page - 1, ha }))}">${say('Previous', 'Na baya')}</a>` : '<span></span>'}${page + 1 < pages ? `<a href="${web(link({ c: cat, page: page + 1, ha }))}">${say('Next', 'Na gaba')}</a>` : ''}</div>
<footer>${say('Prices may change; the price of an order is the one shown in the app when it is made.', 'Farashi na iya canzawa; farashin oda shi ne wanda app ya nuna lokacin da aka yi ta.')}</footer></main></body></html>`;
  }
  async function shopProductPage(id, query) {
    const q = query || {}, ha = q.lang === 'ha', say = (en, h) => (ha ? h : en);
    const settings = await getStoreSettings(), name = settings.storeName || 'Salog Store';
    let p = null;
    if (idOk(id)) { const snap = await db.doc(`store_products/${id}`).get(); if (snap.exists) p = Object.assign({ id: snap.id }, snap.data()); }
    if (!onWeb(p)) {
      return { found: false, html: shopHead({ title: name, description: name, url: `${PUBLIC_BASE}/shop`, alt: `${PUBLIC_BASE}/shop?lang=ha`, ha }) + `<body><main><header><a class="n" href="${web(PUBLIC_BASE + '/shop' + (ha ? '?lang=ha' : ''))}">${web(name)}</a></header>
<h1>${say('This product is not for sale now', 'Ba a sayar da wannan kayan a yanzu')}</h1><p><a href="${web(PUBLIC_BASE + '/shop' + (ha ? '?lang=ha' : ''))}">${say('See the goods that are', 'Duba kayan da ake sayarwa')}</a></p></main></body></html>` };
    }
    const url = `${PUBLIC_BASE}/shop/p/${encodeURIComponent(p.id)}${ha ? '?lang=ha' : ''}`, alt = `${PUBLIC_BASE}/shop/p/${encodeURIComponent(p.id)}${ha ? '' : '?lang=ha'}`;
    const price = wholeKobo(p.priceKobo), tiers = tiersOf(p).filter((t) => t.priceKobo < price).sort((a, b) => a.minQty - b.minQty);
    const u = UNIT_WORDS[unitOf(p)] || UNIT_WORDS.piece, least = minQtyOf(p), inStock = (Number(p.stock) || 0) >= least, size = unitSizeOf(p);
    const pics = (Array.isArray(p.images) ? p.images : []).map(webImage).filter(Boolean).slice(0, 6);
    const was = Number(p.compareAtKobo) > price ? wholeKobo(p.compareAtKobo) : 0;
    const description = clip(p.description, 3000);
    const about = clip(description || `${p.title} - ${perUnit(price, p, ha)}`, 300);
    const open = `intent://product/${encodeURIComponent(p.id)}#Intent;scheme=salogstore;package=com.salog.store;end`;
    const jsonLd = { '@context': 'https://schema.org', '@type': 'Product', name: clip(p.title, 150), sku: p.id, image: pics, description: clip(description || p.title, 1000), category: p.category || undefined,
      offers: { '@type': 'Offer', url, priceCurrency: 'NGN', price: (price / 100).toFixed(2), availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        seller: { '@type': 'Organization', name } } };
    const facts = [
      size > 1 ? say(`One ${u[0]} holds ${size}`, `${u[1]} ɗaya na ɗauke da ${size}`) : '',
      least > 1 ? say(`Least order: ${least} ${u[0]}s`, `Mafi ƙarancin oda: ${u[1]} ${least}`) : '',
      typeof p.sizes === 'string' && p.sizes ? say('Sizes: ', 'Girma: ') + p.sizes : '',
      Array.isArray(p.colours) && p.colours.length ? say('Colours: ', 'Kaloli: ') + p.colours.filter((c) => typeof c === 'string').slice(0, 12).join(', ') : '',
    ].filter(Boolean);
    return { found: true, html: shopHead({ title: `${clip(p.title, 90)} - ${name}`, description: about, url, alt, ha, image: pics[0], jsonLd, index: true }) + `<body><main>
<header><a class="n" href="${web(PUBLIC_BASE + '/shop' + (ha ? '?lang=ha' : ''))}">${web(name)}</a><a class="l" href="${web(alt)}">${ha ? 'English' : 'Hausa'}</a></header>
<div class="prod"><div class="pics">${pics.length ? pics.map((src, i) => `<img src="${web(src)}" alt="${web(clip(p.title, 80))}"${i ? ' loading="lazy"' : ''}>`).join('') : ''}</div><div>
${p.category ? `<p class="mut"><a href="${web(PUBLIC_BASE + '/shop?c=' + encodeURIComponent(p.category) + (ha ? '&lang=ha' : ''))}">${web(p.category)}</a></p>` : ''}<h1>${web(p.title)}</h1>
<p class="big">${web(perUnit(price, p, ha))}${was ? `<span class="was">${web(naira(was))}</span>` : ''}</p>
${tiers.length ? `<table>${tiers.map((t) => `<tr><td>${say(`${t.minQty} ${u[0]}s or more`, `${u[1]} ${t.minQty} ko fiye`)}</td><td>${web(perUnit(t.priceKobo, p, ha))}</td></tr>`).join('')}</table>` : ''}
<p class="${inStock ? 'mut' : 'out'}">${inStock ? say('In stock', 'Akwai shi') : say('Sold out for now', 'Ya ƙare a yanzu')}</p>
${facts.map((x) => `<p class="mut">${web(x)}</p>`).join('')}
<a class="b" href="${web(open)}">${say('Buy in the Salog Store app', 'Saya a manhajar Salog Store')}</a>
<p class="mut">${say('Delivery, collection and paying are chosen in the app.', 'Kawowa, zuwa ɗauka da biya ana zaɓa su a app.')}</p>
${description ? `<h2>${say('About it', 'Bayani')}</h2><p class="d">${web(description)}</p>` : ''}</div></div>
<footer>${say('Prices may change; the price of an order is the one shown in the app when it is made.', 'Farashi na iya canzawa; farashin oda shi ne wanda app ya nuna lokacin da aka yi ta.')}</footer></main></body></html>` };
  }
  // for the sitemap (index.js): the shop's list, each category's, and every product that has a page
  async function shopPaths() {
    const settings = await getStoreSettings(), all = (await allProducts()).filter(onWeb);
    const out = [{ path: '/shop', at: Math.max(0, ...all.map((p) => p.updatedAt || p.createdAt || 0)) }];
    for (const c of settings.categories) if (all.some((p) => fold(p.category) === fold(c))) out.push({ path: '/shop?c=' + encodeURIComponent(c), at: 0 });
    for (const p of all.slice(0, 5000)) out.push({ path: '/shop/p/' + encodeURIComponent(p.id), at: p.updatedAt || p.createdAt || 0 });
    return out;
  }
  const backTo = (req, res) => `${PUBLIC_BASE}/store/paid?app=${req.body && req.body.from === 'salog' ? 'salog' : 'store'}&lang=${langIn(res)}`;
  const PAID_REF = /^(STO-[0-9A-Z]{1,20}-[0-9A-F]{10})(-R[0-9a-f]{8})?$/;
  function paidPage(query) {
    const q = query || {};
    const lang = talk.langOf(q.lang), ha = lang === 'ha', inSalog = q.app === 'salog', other = talk.PAID_PAGE[lang];
    // Paystack adds ?reference=<the payment's name>; a credit part-payment's name is its order's with a tail
    const m = PAID_REF.exec(typeof q.reference === 'string' ? q.reference : (typeof q.trxref === 'string' ? q.trxref : ''));
    const say = (en, h, w) => (other ? other[w] : ha ? h : en);
    const appName = inSalog ? 'Salog' : 'Salog Store';
    // the only thing from the address that reaches the page is an order's name, and only if it has exactly that shape
    const button = !inSalog && m ? `<a class="b" href="salogstore://order/${m[1]}">${say('Open Salog Store', 'Buɗe Salog Store', 'open')}</a>` : '';
    return `<!doctype html><html lang="${lang}"${lang === 'ar' ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${appName}</title>
<style>body{margin:0;font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14171a;background:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{max-width:26rem;padding:2rem 1.5rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .6rem}p{color:#657786;margin:0 0 1.5rem}
.b{display:block;background:#6d28d9;color:#fff;text-decoration:none;font-weight:600;padding:.9rem 1rem;border-radius:999px}
@media(prefers-color-scheme:dark){body{background:#0a0a0a;color:#f8fafc}p{color:#cbd5e1}.b{background:#8b5cf6}}</style></head>
<body><main><h1>${other ? other.back(appName) : say('Go back to ' + appName, 'Koma ' + appName)}</h1>
<p>${say('If your payment went through, your order now shows it. Open the app to see where it stands.', 'Idan biyanka ya shiga, odarka za ta nuna haka. Buɗe manhajar don ganin inda take.', 'went')}</p>${button}</main></body></html>`;
  }

  // Reminders about an order on credit: once when three days or fewer are left, once when the day
  // has passed. Each is marked on the order BEFORE it is sent, so that a server that stops half-way
  // reminds nobody twice (a reminder lost is better than one repeated every ten minutes).
  // EVERY order still owed on credit, read a thousand at a time in the order of their names until there are no more
  // (a ceiling far above any shop's size stays). The reminders, the admin's first page, debt by age and the day's line
  // all count from this: until 17 December 2026 each read the first 300 to 5,000 in no set order, and once there were
  // more, some debts were never reminded of and the totals came out short.
  const owedOrders = () => everyWhere('store_orders', 'creditState', 'OWED');
  async function everyWhere(col, field, value) {
    const out = []; let last = null;
    for (let i = 0; i < 50; i++) {
      let q = db.collection(col).where(field, '==', value).orderBy('__name__').limit(1000);
      if (last) q = q.startAfter(last);
      const docs = (await q.get()).docs;
      out.push(...docs);
      if (docs.length < 1000) break;
      last = docs[docs.length - 1];
    }
    return out;
  }
  const REMIND_DAYS = 3;
  let remindedAt = 0;
  async function remindDebts() {
    if (!sendPush) return;
    for (const d of await owedOrders()) {
      const o = d.data(), due = o.creditDueAt || 0, now = nowMs();
      if (!(due > 0) || !(remainingOf(o) > 0)) continue;
      const kind = now > due ? 'OVERDUE' : (due - now <= REMIND_DAYS * 86400000 ? 'DUE_SOON' : '');
      const mark = kind === 'OVERDUE' ? 'remindedOverdueAt' : 'remindedSoonAt';
      if (!kind || o[mark]) continue;
      const mine = await db.runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        if (!s.exists || s.data().creditState !== 'OWED' || s.data()[mark]) return false;
        tx.update(d.ref, { [mark]: now });
        return true;
      });
      if (mine) await tell(o.buyerId, kind, { amount: naira(remainingOf(o)), days: Math.max(1, Math.ceil((due - now) / 86400000)) }, d.id);
    }
  }

  async function onRepaid(orderId, payRef, data) {
    const oRef = db.doc(`store_orders/${orderId}`), pRef = db.doc(`store_payments/${payRef}`);
    let giveBack = false, counted = 0;
    await db.runTransaction(async (tx) => {
      giveBack = false; counted = 0;
      const snap = await tx.get(oRef), had = await tx.get(pRef);
      const o = snap.exists ? snap.data() : null;
      const bSnap = o && idOk(o.buyerId) ? await tx.get(buyerRef(o.buyerId)) : null;
      if (had.exists) { giveBack = had.data().open === true; return; }   // this very payment, told again
      const amount = wholeKobo(data.amount) > 0 ? wholeKobo(data.amount) : 0;
      const owes = o && o.pay === 'CREDIT' && o.creditState === 'OWED' && data.currency === 'NGN';
      const applied = owes ? Math.min(amount, remainingOf(o)) : 0, excess = amount - applied;
      tx.set(pRef, { orderId, buyerId: (o && o.buyerId) || '', by: 'PAYSTACK', amountKobo: amount, appliedKobo: applied, returnKobo: excess, laterKobo: 0, returnedKobo: 0,
        open: excess > 0, state: '', refundRef: '', attempts: 0, askedAt: 0, at: nowMs() });
      if (applied > 0) {
        tx.update(oRef, afterPayment(o, applied, 'PAYSTACK'));
        if (bSnap && bSnap.exists) tx.update(buyerRef(o.buyerId), { owedKobo: Math.max(0, owedOf(bSnap.data()) - applied), updatedAt: nowMs() });
      }
      giveBack = excess > 0; counted = applied;
    });
    if (counted > 0) { await numberQuietly(orderId); await tellOrder(orderId, 'REPAID', { amount: naira(counted) }); }
    if (giveBack) await returnPayment(payRef).catch((e) => log.error('store: return payment', payRef, e.message));
    return true;
  }
  // A payment towards everything a trader owes has arrived (POST /api/store/owed/pay named it). Spread over what is owed
  // NOW, in one transaction with the orders, the trader's total and its own record - so a payment taken at the shop
  // meanwhile is counted first, and what this one brings beyond what is still owed is given back. Told twice, counted once.
  async function onDebtPaid(payRef, data) {
    const mRef = db.doc(`store_payments/${payRef}`);
    const start = await db.doc(`store_debt_starts/${payRef}`).get();
    const buyerId = start.exists && idOk(start.data().buyerId) ? start.data().buyerId : '';
    const ids = buyerId ? await owedIdsOf(buyerId) : [];
    let giveBack = false, parts = [];
    await db.runTransaction(async (tx) => {
      giveBack = false; parts = [];
      const had = await tx.get(mRef);
      if (had.exists) { giveBack = had.data().open === true; return; }   // this very payment, told again
      const snaps = [];
      for (const id of ids) snaps.push(await tx.get(db.doc(`store_orders/${id}`)));
      const bSnap = buyerId ? await tx.get(buyerRef(buyerId)) : null;
      const amount = wholeKobo(data.amount) > 0 ? wholeKobo(data.amount) : 0;
      const owed = data.currency === 'NGN' ? snaps.map((sn, i) => ({ id: ids[i], o: sn.exists ? sn.data() : null })).filter((x) => owesOn(x.o) && x.o.buyerId === buyerId) : [];
      const split = spread(owed, amount), applied = amount - split.left;
      split.parts.forEach((p, i) => {
        const o = owed.find((x) => x.id === p.orderId).o, partRef = `${p.orderId}-R${crypto.randomBytes(4).toString('hex')}`;
        tx.update(db.doc(`store_orders/${p.orderId}`), afterPayment(o, p.amountKobo, 'PAYSTACK', null, payRef));
        // the part's own record: what cancelling the order, or anything else that gives money back, works from.
        // Paystack knows only the whole payment: a part is given back as a refund of THAT (paystackRef).
        tx.set(db.doc(`store_payments/${partRef}`), { orderId: p.orderId, buyerId, by: 'PAYSTACK', paystackRef: payRef, amountKobo: p.amountKobo, appliedKobo: p.amountKobo, returnKobo: 0, laterKobo: 0, returnedKobo: 0,
          open: false, state: '', refundRef: '', attempts: 0, askedAt: 0, at: nowMs() + i });
      });
      if (applied > 0 && bSnap && bSnap.exists) tx.update(buyerRef(buyerId), { owedKobo: Math.max(0, owedOf(bSnap.data()) - applied), updatedAt: nowMs() });
      // its receipt, as things stood (only if something was counted: a payment that all goes back has none)
      if (applied > 0) tx.set(db.doc(`store_debt_receipts/${payRef}`), Object.assign(receiptOf(owed, split, nowMs()), { buyerId, by: 'PAYSTACK', method: 'PAYSTACK', reference: payRef, returnKobo: split.left }));
      // the whole payment's own record: how it was spread, and what of it is not ours to keep
      tx.set(mRef, { orderId: '', buyerId, by: 'PAYSTACK', debt: true, parts: split.parts.map((p) => ({ orderId: p.orderId, amountKobo: p.amountKobo })), amountKobo: amount, appliedKobo: 0, spreadKobo: applied,
        returnKobo: split.left, laterKobo: 0, returnedKobo: 0, open: split.left > 0, state: '', refundRef: '', attempts: 0, askedAt: 0, at: nowMs() });
      giveBack = split.left > 0; parts = split.parts;
    });
    for (const p of parts) await numberQuietly(p.orderId);
    if (parts.length) await numberDebtReceipt(payRef).catch((e) => log.error('store: debt receipt', payRef, e && e.message));
    if (parts.length) {
      const total = parts.reduce((t, p) => t + p.amountKobo, 0);
      await tellOrder(parts[0].orderId, 'REPAID', { amount: naira(total) });
    }
    if (giveBack) await returnPayment(payRef).catch((e) => log.error('store: return payment', payRef, e.message));
    return true;
  }
  // Gives back `returnKobo` of one Paystack payment. As with an order's refund: one name per attempt,
  // written down before Paystack is asked. If more of the same payment came to be owed back while one
  // refund was on its way (laterKobo), that is asked for next, as a refund of its own.
  // WHAT PAYSTACK SAID ABOUT EACH ATTEMPT, kept: the name it was asked under, the answer, when. An attempt
  // that failed is asked again under a new name (never the same one twice); every name stays on record.
  const trailOf = (had, reference, state) => {
    const list = Array.isArray(had) ? had : [], last = list[list.length - 1];
    return last && last.reference === reference && last.state === state ? list : list.concat([{ reference, state, at: nowMs() }]).slice(-40);
  };
  // A refund has gone wrong, or waits too long: the company's people are told (they can ask Paystack again
  // from the admin page, or return the money themselves); the buyer is told plainly, once, and nothing of the payment's inside.
  async function refundNews(n) {
    try {
      const v = { amount: naira(n.amountKobo || 0), ref: n.orderId || '' };
      await tellAdmins(n.kind === 'failed' ? 'REFUND_FAILED_ADMIN' : (n.kind === 'slow' ? 'REFUND_SLOW_ADMIN' : 'REFUND_ATTENTION_ADMIN'), v);
      if (n.buyerId && n.kind !== 'attention') await tell(n.buyerId, n.kind === 'failed' ? 'REFUND_FAILED' : 'REFUND_SLOW', v, n.orderId, `${n.kind}|${n.orderId}|${n.reference || ''}`);
    } catch (e) { log.error('store: refund news', e && e.message); }
  }
  async function returnPayment(payRef) {
    const pRef = db.doc(`store_payments/${payRef}`);
    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(pRef);
      if (!snap.exists || snap.data().open !== true || snap.data().by !== 'PAYSTACK') return null;
      const r = snap.data();
      if (r.refundRef && r.state !== 'failed') return { reference: r.refundRef, known: true };
      if (!(r.returnKobo > 0)) { tx.update(pRef, { open: false }); return null; }
      if ((r.attempts || 0) >= MAX_REFUND_ATTEMPTS) return null;   // left for a person: the admin page lists it
      const reference = refundName(payRef);
      tx.update(pRef, { refundRef: reference, state: '', attempts: (r.attempts || 0) + 1, askedAt: nowMs() });
      // (a part of a payment towards everything owed is given back out of THAT payment, under Paystack's name for it)
      return { reference, known: false, amountKobo: r.returnKobo, paystackRef: DEBT.test(String(r.paystackRef || '')) ? r.paystackRef : '' };
    });
    if (!claim) return '';
    const state = claim.known ? refundRowState(await verifyRefundByReference(claim.reference))
      : await askForRefund({ transaction: claim.paystackRef || payRef, reference: claim.reference, amount: claim.amountKobo });
    let more = false, news = null;
    await db.runTransaction(async (tx) => {
      more = false; news = null;
      const snap = await tx.get(pRef);
      if (!snap.exists || snap.data().refundRef !== claim.reference || snap.data().open !== true) return;
      const r = snap.data(), later = Math.max(0, r.laterKobo || 0);
      if (state === 'processed') {
        tx.update(pRef, Object.assign({ returnedKobo: (r.returnedKobo || 0) + (r.returnKobo || 0), returnKobo: later, laterKobo: 0, doneAt: nowMs(), trail: trailOf(r.trail, claim.reference, state) },
          later > 0 ? { state: '', refundRef: '', attempts: 0, askedAt: 0 } : { state, open: false }));
        more = later > 0;
      } else if (state === 'failed' || REFUND_IN_FLIGHT.includes(state)) {
        // said ONCE for a payment, however many times Paystack is asked again: that it failed; that it needs a person
        if (state === 'failed' && !r.toldFailed) news = { kind: 'failed', orderId: r.orderId || '', buyerId: r.buyerId || '', amountKobo: r.returnKobo || 0, reference: claim.reference };
        else if (state === 'needs-attention' && !r.toldAttention) news = { kind: 'attention', orderId: r.orderId || '', buyerId: '', amountKobo: r.returnKobo || 0, reference: claim.reference };
        tx.update(pRef, Object.assign({ state, trail: trailOf(r.trail, claim.reference, state) }, state === 'failed' ? { failedAt: nowMs(), toldFailed: true } : {}, state === 'needs-attention' ? { toldAttention: true } : {}));
      }
    });
    if (news) await refundNews(news);
    if (more) return returnPayment(payRef);
    return state;
  }
  // EVERY CHANGE TO A PRODUCT'S STOCK IS WRITTEN DOWN, in the transaction that makes it: what, how
  // many (+ in, - out), why (`kind`), what it left, and what each cost the company at that moment
  // (the product's cost price then; 0 if none has been given). store_stock_moves is the stock's
  // history and what the books work the cost of goods sold from (storeBooks.js). Call it beside the
  // update of the stock, with the products as they were read BEFORE the update.
  //   kind: SOLD, CANCELLED (a sale undone), RETURNED (goods back from a buyer), PURCHASED (from a
  //   supplier), OPENING (stock a product began with), RECEIVED, ADJUSTED, DAMAGED (by hand).
  const moveId = () => `${nowMs().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  function logMoves(tx, items, snaps, kind, sign, ref, uid, note) {
    (Array.isArray(items) ? items : []).forEach((it, i) => {
      const p = snaps[i];
      if (!p || !p.exists || !(it.qty > 0)) return;
      const before = Math.max(0, Number(p.data().stock) || 0), cost = wholeKobo(p.data().costKobo) > 0 ? wholeKobo(p.data().costKobo) : 0;
      tx.set(db.doc(`store_stock_moves/${moveId()}`), { productId: it.productId, title: clip(it.title || p.data().title, 140), kind, qty: sign * it.qty, after: Math.max(0, before + sign * it.qty),
        unitCostKobo: Number.isFinite(it.unitCostKobo) && it.unitCostKobo >= 0 ? it.unitCostKobo : cost, valueKobo: (Number.isFinite(it.unitCostKobo) && it.unitCostKobo >= 0 ? it.unitCostKobo : cost) * it.qty,
        ref: ref || '', byUid: uid || '', note: clip(note, 200), at: nowMs() });
    });
  }
  const step = (o, status, text) => (Array.isArray(o.timeline) ? o.timeline : []).concat([{ status, text: clip(text, 200), at: nowMs() }]).slice(-40);

  // A payment has arrived for `data.reference`. Makes the order PAID and takes its goods out of
  // stock, in one transaction - or, if the payment cannot become an order, marks it to be given back.
  // Safe to call any number of times for the same payment (the webhook, and the app asking after it).
  async function onPaid(data) {
    const id = String((data && data.reference) || '');
    if (!id.startsWith('STO-') || !idOk(id)) return false;
    const repay = REPAY.exec(id);
    if (repay) return onRepaid(repay[1], id, data);
    if (DEBT.test(id)) return onDebtPaid(id, data);
    const oRef = db.doc(`store_orders/${id}`);
    let refund = false, nowPaid = false, second = false;
    await db.runTransaction(async (tx) => {
      refund = false; nowPaid = false; second = false;   // a transaction may run more than once: nothing of an abandoned try may be kept
      const snap = await tx.get(oRef);
      if (!snap.exists) return;
      const o = snap.data();
      // THE COMPANY HAS ALREADY BEEN PAID FOR THIS ORDER BY HAND, and now a payment through Paystack
      // has arrived for it too (the buyer still had the page to pay on). The order's own refund
      // (requestRefund) cannot give it back - that would undo an order that is rightly paid - so
      // it gets a record of its own and goes back whole (secondPayment). Whatever the order's state.
      if (o.paidBy === 'HAND') { second = true; return; }
      const giveBack = (reason) => {
        tx.update(oRef, { status: 'REFUND_PENDING', paidAt: nowMs(), paidKobo: Number(data.amount) || 0, updatedAt: nowMs(),
          refund: { reason, state: '', reference: '', attempts: 0, askedAt: 0 }, timeline: step(o, 'REFUND_PENDING', 'Payment received but the order could not be made. Your money is being returned.') });
        refund = true;
      };
      // paid after the order had stopped waiting (expired, or cancelled by the buyer): the money is not ours to keep
      if (o.status === 'EXPIRED' || o.status === 'CANCELLED') { if (!o.paidAt) giveBack('paid_after_' + o.status.toLowerCase()); return; }
      if (o.status !== 'AWAITING_PAYMENT') return;   // already dealt with
      if (data.currency !== 'NGN' || Number(data.amount) !== o.totalKobo) { giveBack('amount_mismatch'); return; }
      const items = Array.isArray(o.items) ? o.items : [];
      const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
      const snaps = [];
      for (const r of refs) snaps.push(await tx.get(r));
      const short = snaps.some((s, i) => !s.exists || Math.max(0, Number(s.data().stock) || 0) < items[i].qty);
      if (short) { giveBack('out_of_stock'); return; }
      snaps.forEach((s, i) => tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) - items[i].qty, updatedAt: nowMs() }));
      logMoves(tx, items, snaps, 'SOLD', -1, id, '');
      tx.update(oRef, { status: 'PAID', paidAt: nowMs(), paidKobo: Number(data.amount) || 0, updatedAt: nowMs(), stockTaken: true, timeline: step(o, 'PAID', 'Payment received') });
      nowPaid = true;
    });
    forgetProducts();
    if (nowPaid) { await numberQuietly(id); await tellOrder(id, 'PAID'); await tellCompany(id); }
    if (refund) await requestRefund(id).catch((e) => log.error('store: refund after payment', id, e.message));
    if (second) await secondPayment(id, data).catch((e) => log.error('store: second payment', id, e.message));
    return true;
  }
  // A Paystack payment for an order the company was already paid for by hand: none of it is ours.
  // It is written down once, under the payment's own name (which is the order's id), as money to
  // give back - and from there it is followed up exactly like any other payment being returned
  // (returnPayment; the sweep; the admin page's list of returns). Told twice, it is still one.
  async function secondPayment(orderId, data) {
    const pRef = db.doc(`store_payments/${orderId}`);
    const amount = wholeKobo(data.amount) > 0 ? wholeKobo(data.amount) : 0;
    const open = await db.runTransaction(async (tx) => {
      const had = await tx.get(pRef), oSnap = await tx.get(db.doc(`store_orders/${orderId}`));
      if (had.exists) return had.data().open === true;
      tx.set(pRef, { orderId, buyerId: (oSnap.exists && oSnap.data().buyerId) || '', by: 'PAYSTACK', second: true, amountKobo: amount, appliedKobo: 0, returnKobo: amount, laterKobo: 0, returnedKobo: 0,
        open: amount > 0, state: '', refundRef: '', attempts: 0, askedAt: 0, at: nowMs() });
      return amount > 0;
    });
    if (open) await returnPayment(orderId);
  }

  // Asks Paystack to give an order's payment back, under one name per attempt that is written down
  // BEFORE Paystack is asked - so that whatever happens to this server next, the same refund is asked
  // about again and never a second one made. Paystack makes one refund per name.
  async function requestRefund(id) {
    const oRef = db.doc(`store_orders/${id}`);
    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(oRef);
      if (!snap.exists) return null;
      const o = snap.data(), r = o.refund || {};
      if (o.status !== 'REFUND_PENDING') return null;
      if (r.reference && r.state !== 'failed') return { reference: r.reference, known: true };
      if ((r.attempts || 0) >= MAX_REFUND_ATTEMPTS) return null;   // left for a person: the admin sees it as REFUND_PENDING
      const reference = refundName(id);
      tx.update(oRef, { refund: Object.assign({}, r, { reference, state: '', attempts: (r.attempts || 0) + 1, askedAt: nowMs(), firstAskedAt: r.firstAskedAt || nowMs() }), updatedAt: nowMs() });
      return { reference, known: false, amountKobo: o.paidKobo || 0 };
    });
    if (!claim) return '';
    const state = claim.known ? refundRowState(await verifyRefundByReference(claim.reference))
      : await askForRefund(Object.assign({ transaction: id, reference: claim.reference }, claim.amountKobo > 0 ? { amount: claim.amountKobo } : {}));
    return settleRefund(id, claim.reference, state);
  }
  // Writes down what Paystack said about one refund. Only about the refund the order is tracking now.
  async function settleRefund(id, reference, state) {
    const oRef = db.doc(`store_orders/${id}`);
    let returned = false, news = null;
    await db.runTransaction(async (tx) => {
      returned = false; news = null;
      const snap = await tx.get(oRef);
      if (!snap.exists) return;
      const o = snap.data(), r = o.refund || {};
      if (o.status !== 'REFUND_PENDING' || r.reference !== reference) return;
      returned = state === 'processed';
      if (state === 'processed') tx.update(oRef, { status: 'REFUNDED', updatedAt: nowMs(), refund: Object.assign({}, r, { state, doneAt: nowMs(), trail: trailOf(r.trail, reference, state) }), timeline: step(o, 'REFUNDED', 'Your money has been returned') });
      else if (state === 'failed' || REFUND_IN_FLIGHT.includes(state)) {
        if (state === 'failed' && !r.toldFailed) news = { kind: 'failed', orderId: id, buyerId: o.buyerId || '', amountKobo: o.paidKobo || 0, reference };
        else if (state === 'needs-attention' && !r.toldAttention) news = { kind: 'attention', orderId: id, buyerId: '', amountKobo: o.paidKobo || 0, reference };
        tx.update(oRef, { refund: Object.assign({}, r, { state, trail: trailOf(r.trail, reference, state) }, state === 'failed' ? { failedAt: nowMs(), toldFailed: true } : {}, state === 'needs-attention' ? { toldAttention: true } : {}), updatedAt: nowMs() });
      }
      // '' : no answer about this refund - nothing is known, so nothing is written; it is asked about again
    });
    if (news) await refundNews(news);
    if (returned) await tellOrder(id, 'REFUNDED');
    return state;
  }
  // A CHARGEBACK: the buyer's bank is disputing a payment (Paystack: charge.dispute.create, .remind every
  // few hours while it is open, .resolve). It is written down (store_chargebacks/<Paystack's id of it>),
  // marked on its order, and said to the company's people when it opens and when it is resolved - not at
  // every reminder. Paystack is where it is ANSWERED (with evidence, before its date): nothing here answers
  // it. While one is open, no money goes back on that order through a return - the bank may be about to
  // take it. What it cost is not guessed from Paystack's words: a person records how it ended
  // (POST /chargebacks/:id/outcome), and only a LOST one is posted to the accounts.
  const cbIdOk = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
  async function onDispute(kind, data) {
    const reference = String((data.transaction && data.transaction.reference) || data.transaction_reference || '');
    const m = REPAY.exec(reference), id = String(data.id || '');
    let orderId = m ? m[1] : reference, orderIds = [orderId];
    // a payment towards everything owed (spread over several orders): marked on EVERY order it paid - each of them
    // then holds back a return's money while the bank decides (it was the first order alone, until 21 Dec 2026)
    if (DEBT.test(reference)) {
      const p = await db.doc(`store_payments/${reference}`).get();
      orderIds = [...new Set((p.exists && Array.isArray(p.data().parts) ? p.data().parts : []).map((x) => x && x.orderId).filter(idOk))].slice(0, 100);
      orderId = orderIds[0] || '';
    }
    if (!reference.startsWith('STO-') || !idOk(orderId) || !cbIdOk(id)) return false;
    const cRef = db.doc(`store_chargebacks/${id}`), oRefs = orderIds.map((o) => db.doc(`store_orders/${o}`));
    const amount = wholeKobo(data.refund_amount) > 0 ? wholeKobo(data.refund_amount) : (wholeKobo(data.transaction && data.transaction.amount) > 0 ? wholeKobo(data.transaction.amount) : 0);
    let news = '';
    await db.runTransaction(async (tx) => {
      news = '';
      const cs = await tx.get(cRef), oss = await Promise.all(oRefs.map((r) => tx.get(r))), had = cs.exists ? cs.data() : null;
      const state = kind === 'resolve' ? 'RESOLVED' : (had && had.state === 'RESOLVED' ? 'RESOLVED' : 'OPEN');   // (a reminder that arrives late does not open it again)
      if (!had) news = state === 'RESOLVED' ? 'CHARGEBACK_RESOLVED' : 'CHARGEBACK_OPENED';
      else if (had.state !== 'RESOLVED' && state === 'RESOLVED') news = 'CHARGEBACK_RESOLVED';
      // (one that has ended is not written over by a reminder that arrives late)
      if (had && had.state === 'RESOLVED' && kind !== 'resolve') { tx.update(cRef, { remindedAt: nowMs() }); return; }
      tx.set(cRef, Object.assign({}, had || { orderId, reference, at: nowMs(), outcome: '' }, { orderIds, state, amountKobo: amount || (had && had.amountKobo) || 0, paystackStatus: clip(data.status, 40), paystackResolution: clip(data.resolution, 60),
        category: clip(data.category, 40), dueAt: Date.parse(data.due_at || '') || (had && had.dueAt) || 0, updatedAt: nowMs() }, kind === 'remind' ? { remindedAt: nowMs() } : {}, state === 'RESOLVED' && !(had && had.resolvedAt) ? { resolvedAt: nowMs() } : {}));
      oss.forEach((os, i) => { if (os.exists) tx.update(oRefs[i], { chargebackId: id, chargebackOpen: state === 'OPEN', updatedAt: nowMs() }); });
    });
    if (news) await tellAdmins(news, { ref: orderId, amount: naira(amount) });
    return true;
  }
  const cbOrders = (c) => (Array.isArray(c.orderIds) && c.orderIds.length ? c.orderIds : [c.orderId]).filter(idOk);
  const chargebackView = (id, c) => ({ id, orderId: c.orderId || '', orderIds: cbOrders(c), reference: c.reference || '', state: c.state === 'RESOLVED' ? 'RESOLVED' : 'OPEN', amountKobo: c.amountKobo || 0, paystackStatus: c.paystackStatus || '', paystackResolution: c.paystackResolution || '',
    category: c.category || '', dueAt: c.dueAt || 0, at: c.at || 0, resolvedAt: c.resolvedAt || 0, outcome: c.outcome || '', outcomeNote: c.outcomeNote || '', decidedAt: c.decidedAt || 0, decidedBy: c.decidedBy || '' });
  // Paystack says something happened to a refund of `data`'s payment. Answers whether it was one of ours.
  async function onRefundEvent(data) {
    const id = String((data && (data.transaction_reference || (data.transaction && data.transaction.reference))) || '');
    if (!id.startsWith('STO-') || !idOk(id)) return false;
    // a payment towards an order on credit is given back, when it is, under its own record (returnPayment)
    if (REPAY.test(id)) { await returnPayment(id); return true; }
    // ...and one towards everything owed: what of it is going back, and any of its parts an order's cancelling sent back
    if (DEBT.test(id)) {
      await returnPayment(id);
      const parts = await db.collection('store_payments').where('paystackRef', '==', id).limit(100).get();
      for (const d of parts.docs) if (d.data().open === true) await returnPayment(d.id);
      return true;
    }
    const orderId = id;
    const snap = await db.doc(`store_orders/${orderId}`).get();
    const r = snap.exists ? snap.data().refund : null;
    // an order paid by hand has no refund of its own through Paystack: a refund under its name is
    // of a second payment that came for it (secondPayment)
    // ...and for an order with goods returned, of the part given back for them (see the returns, below)
    if (snap.exists && (snap.data().paidBy === 'HAND' || snap.data().returnStatus === 'REFUNDING')) { await returnPayment(orderId); if (snap.data().returnId) await syncReturn(snap.data().returnId); return true; }
    // the event is only the cue to ask about the refund this order is tracking; what Paystack says about THAT is written
    if (r && r.reference && snap.data().status === 'REFUND_PENDING') await settleRefund(orderId, r.reference, refundRowState(await verifyRefundByReference(r.reference)));
    return true;
  }

  // ONE PAYSTACK ACCOUNT, TWO BUSINESSES. The marketplace's payments (held for sellers) and the
  // shop's (the company's own) arrive in the same Paystack account. The marketplace's money pages in
  // index.js look at that one account, so they have to be told which of what they see is the shop's.
  //
  // Is this payment one the shop has on record? null: not the shop's at all (not an "STO-" name).
  // true: yes. false: it is named as the shop's, and the shop knows nothing of it - money that arrived
  // and was not counted, which the reconciliation report must show.
  async function knowsPayment(reference) {
    const ref = String(reference || '');
    if (!ref.startsWith('STO-') || !idOk(ref)) return null;
    if (REPAY.test(ref) || DEBT.test(ref)) return (await db.doc(`store_payments/${ref}`).get()).exists;
    const snap = await db.doc(`store_orders/${ref}`).get();
    return snap.exists && Number(snap.data().paidAt) > 0;
  }
  // Money of the shop's that is in the Paystack account now and is not staying: what is being
  // refunded on orders, and what is being returned of payments towards credit. The marketplace's
  // "is the account short?" sum has to count it, or it would call money available that is leaving.
  async function moneyOnItsWayBack() {
    const [orders, payments] = await Promise.all([
      db.collection('store_orders').where('status', '==', 'REFUND_PENDING').limit(500).get(),
      db.collection('store_payments').where('open', '==', true).limit(500).get(),
    ]);
    let kobo = 0;
    orders.docs.forEach((d) => { const o = d.data(); kobo += Math.max(0, wholeKobo(o.paidKobo) || wholeKobo(o.totalKobo) || 0); });
    payments.docs.forEach((d) => { const p = d.data(); kobo += Math.max(0, wholeKobo(p.returnKobo) || 0) + Math.max(0, wholeKobo(p.laterKobo) || 0); });
    return { kobo, count: orders.docs.length + payments.docs.length };
  }

  // DELETING AN ACCOUNT (POST /api/account/delete in index.js - the account is one and the same in
  // Salog and in Salog Store, so deleting it is one act). Two questions are asked of the shop.
  //
  // May it go? Not while the person owes the shop money, has an order on its way to them, or has
  // money on its way back to them: each of those needs the account to finish. Answers '' for yes,
  // or the sentence to show.
  // WHAT AN ACCOUNT OWES THE SHOP, from the shop's own records - the same figures a repayment pays down, the
  // app shows and the books carry as trade debtors; nothing is worked out afresh here:
  //   - every order of theirs taken on credit that is still OWED, and what is left on each
  //     (remainingOf: the order's total less what has been paid towards it);
  //   - beside it the trader's running total (store_buyers.owedKobo), which every credit sale and every
  //     repayment changes in the same transaction as the order.
  // If either says money is owed, it is owed; the figure shown is the larger. EVERY order is read (five
  // hundred at a time), not the newest few hundred. An order merely waiting to be paid for is not a debt.
  async function debtOf(uid) {
    let owed = 0, orders = 0, last = null;
    const all = [];
    for (;;) {
      let q = db.collection('store_orders').where('buyerId', '==', uid).orderBy('__name__').limit(500);
      if (last) q = q.startAfter(last);
      const docs = (await q.get()).docs;
      docs.forEach((d) => { const o = d.data(); all.push(o); if (o.pay === 'CREDIT' && o.creditState === 'OWED') { owed += remainingOf(o); orders++; } });
      if (docs.length < 500) break;
      last = docs[docs.length - 1];
    }
    const b = await buyerRef(uid).get();
    return { owedKobo: Math.max(owed, b.exists ? owedOf(b.data()) : 0), orders, all };
  }
  // BEING DELETED is a STATE of the trader's record (`deleting: { at }`), not a length of time. It is set in
  // the transaction that answers "nothing is owed", and while it stands the account takes nothing on credit -
  // however long the deletion takes. It ends in one of three ways, and no other:
  //   - the deletion finishes: the record itself is removed (accountErase), and with it any way to buy on credit;
  //   - the deletion is refused, called off or fails: accountKeep() takes the state off (the route that
  //     deletes accounts calls it wherever it stops short);
  //   - the server died in the middle and nobody called either: a state a whole day old belongs to no
  //     deletion still running (one is a single request), so the next purchase on credit takes it off -
  //     in its own transaction on this same record.
  // THE LOCK is that record. A purchase on credit reads it and writes the new total owed to it in one
  // transaction; so do the answer above and the removal below. The database lets only one of two such
  // transactions through at a time and makes the other read again, so they cannot cross: whichever comes
  // second sees what the first did - a debt, a deletion under way, or no record at all - and stops.
  const ABANDONED_MS = 24 * 3600000;
  const deletingNow = (b) => !!(b && b.deleting && b.deleting.at > 0 && nowMs() - b.deleting.at < ABANDONED_MS);
  // WHAT IF THE DELETION FAILS AFTER THE SHOP HAS DONE ITS PART? The trader's record - the shop's name, the
  // phone, and above all the credit the company allowed - would be gone from an account that still exists.
  // So the record is not thrown away when it is removed: it is set aside (store_buyers_gone/<uid>, the
  // server's alone) in the same transaction, and
  //   - accountKeep() puts it back, exactly as it was, when the deletion stops short;
  //   - accountGone() destroys it when the deletion has really finished (the route calls it last);
  //   - if neither was called (the server died; accountKeep itself failed): the account's own next visit
  //     to the shop puts it back (accountHeal - not in the first quarter of an hour, while a deletion may
  //     still be finishing; and MARKED as being deleted from the moment it comes back, so that it buys nothing
  //     on credit for a day from then: a deletion that is, after all, still running cannot be overtaken by a debt),
  //     however long it is until that visit. TIME ALONE NEVER DESTROYS what was set aside: once a day old, the
  //     job asks the sign-in service whether the account still exists (deps.accountLookup) - gone: destroyed
  //     (accountGone); still there: put back (marked, as above); the service could not say: kept, asked again later.
  // A record is only ever set aside for an account that owed nothing, so putting one back restores no debt and hides none.
  const goneRef = (uid) => db.doc(`store_buyers_gone/${uid}`);
  const GONE_ASK_MS = 86400000, HEAL_AFTER_MS = 15 * 60000;
  // The deletion did not happen: the account is an ordinary account again. Answers whether anything had to be put right.
  //   healing: true - nobody SAID the deletion stopped (see accountHeal): the record comes back still marked as being deleted.
  async function accountKeep(uid, healing) {
    if (!idOk(uid)) return false;
    const ref = buyerRef(uid), gRef = goneRef(uid);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref), gone = await tx.get(gRef);
      if (snap.exists) {
        if (gone.exists) tx.delete(gRef);                 // (a copy set aside by an earlier attempt: the live record is the one that counts)
        if (!snap.data().deleting || healing === true) return gone.exists;
        tx.update(ref, { deleting: null });
        return true;
      }
      if (!gone.exists) return false;
      // healing: the mark is made NOW, not when the deletion began - what was set aside may be a day or a year old, and a
      // mark that old would already have run out (deletingNow): the record would come back able to buy on credit at once.
      const was = Object.assign({}, gone.data(), { deleting: healing === true ? { at: nowMs() } : null, updatedAt: nowMs() });
      delete was.goneAt;
      tx.set(ref, was);
      tx.delete(gRef);
      return true;
    });
  }
  // The deletion finished: nothing of the trader is kept.
  // (If the record had meanwhile been put back by a visit of the account - see accountHeal - it goes too: unless
  // it shows a debt, which is kept and reported. The mark it came back with has let it take none.)
  async function accountGone(uid) {
    if (!idOk(uid)) return;
    const ref = buyerRef(uid), gRef = goneRef(uid);
    const owed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref), gone = await tx.get(gRef);
      if (gone.exists) tx.delete(gRef);
      if (!snap.exists) return 0;
      if (owedOf(snap.data()) > 0) return owedOf(snap.data());
      tx.delete(ref);
      return 0;
    });
    if (owed > 0) await trouble('account gone with a debt', new Error(`${uid}: ${naira(owed)}`));
    // THE SHOP RECORDS JOINED TO THIS ACCOUNT (a customer of the shop who later opened the app) were closed, not removed:
    // what the person was - name, shop, numbers, address - goes with the account now; the record stays, marked, for the
    // books (its orders and payments are the account's and keep what papers say). The numbers held for them are let go.
    try {
      for (const d of (await db.collection('store_buyers').where('joinedTo', '==', uid).limit(50).get()).docs) {
        if (d.data().erased === true) continue;
        await buyerRef(d.id).update({ name: '', shopName: '', phone: '', otherPhones: [], address: '', market: '', state: '', erased: true, erasedAt: nowMs() });
      }
      for (const d of (await db.collection('store_shop_phones').where('uid', '==', uid).limit(50).get()).docs) await db.doc(`store_shop_phones/${d.id}`).delete();
    } catch (e) { log.error('store: account gone, joined records', uid, e.message); }
  }
  // The account is here, signed in, and its record was set aside by a deletion that never finished and never said so.
  async function accountHeal(uid) {
    try {
      if (!idOk(uid)) return false;
      const gone = await goneRef(uid).get();
      if (!gone.exists || nowMs() - (gone.data().goneAt || 0) < HEAL_AFTER_MS) return false;
      return await accountKeep(uid, true);
    } catch (e) { log.error('store: account heal', e && e.message); return false; }
  }
  async function accountBlock(uid) {
    const debt = await debtOf(uid), orders = debt.all;
    // A DEBT STAYS WITH ITS ACCOUNT. While anything is owed the account cannot be deleted - it stays open, with
    // its invoices, its payments and what is left to pay, until the last kobo is in. Nothing of the debt is touched by asking.
    if (debt.owedKobo > 0 || debt.orders > 0) return `You still owe ${naira(debt.owedKobo)} on Salog Store. Pay it in full first, then delete your account.`;
    if (orders.some((o) => ['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP'].includes(o.status))) return 'You still have a Salog Store order on its way. Wait until it is delivered or cancelled, then delete your account.';
    if (orders.some((o) => o.status === 'REFUND_PENDING')) return 'A Salog Store refund is still on its way to you. Try again once it has arrived.';
    const paying = await db.collection('store_payments').where('buyerId', '==', uid).limit(200).get();
    if (paying.docs.some((d) => d.data().open === true)) return 'A Salog Store payment is still being returned to you. Try again once it has arrived.';
    // THE ANSWER AND THE DOOR, TOGETHER: in one transaction the trader's running total is read again and - only
    // if it is still nothing - the account is marked as going, which shuts it to credit (checkout reads the same
    // record in its own transaction). So a purchase on credit made at the same moment either comes first, and
    // deletion is refused, or comes second, and is refused itself. A payment arriving meanwhile only lowers a debt.
    const ref = buyerRef(uid);
    const owes = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return 0;
      if (owedOf(snap.data()) > 0) return owedOf(snap.data());
      tx.update(ref, { deleting: { at: nowMs() } });
      return 0;
    });
    if (owes > 0) return `You still owe ${naira(owes)} on Salog Store. Pay it in full first, then delete your account.`;
    return '';
  }
  // (said in the language the app that asked is showing: the account screen of Salog Store has two)
  const accountBlockIn = async (uid, lang) => { const s = await accountBlock(uid); return s ? talk.say(s, lang) : s; };
  // What goes with it: the trader's own record (shop name, market, phone, credit) is deleted, and
  // orders never paid for are closed so that nothing can be paid into them afterwards. Finished
  // orders are kept, as the marketplace's are: they are the company's sales records.
  // Answers 'DEBT' - and removes NOTHING, of any kind - if the account owes the shop; otherwise removes what is the person's.
  async function accountErase(uid) {
    // THE LAST CHECK IS THE SAME CHECK: every order of the account (all of them, by pages) and the trader's
    // running total, exactly as accountBlock() asked (debtOf). If either says money is owed, nothing here is
    // removed or changed - not the trader's record, not an order, a payment, a notice, a complaint or a return -
    // the account is put back to an ordinary one, and it is written down and said to the company's people.
    const owes = async (why, kobo) => { log.error('store: account erase refused -', why, uid); await trouble('account erase with a debt', new Error(`${uid}: ${why}, ${naira(kobo)}`)); await accountKeep(uid).catch(() => {}); return 'DEBT'; };
    const debt = await debtOf(uid);
    if (debt.owedKobo > 0 || debt.orders > 0) return owes('an order on credit is still owed, or the running total says so', debt.owedKobo);
    // ...and the removal itself reads the record once more, in the transaction that removes it: a purchase on
    // credit that got in after the reading above has written its debt to this record (it can do so nowhere
    // else), and is seen here. Whichever of the two transactions is second sees the other's work.
    const ref = buyerRef(uid);
    const late = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return 0;                       // (done before: this is a second attempt, which carries on below)
      if (owedOf(snap.data()) > 0) return owedOf(snap.data());
      tx.set(goneRef(uid), Object.assign({}, snap.data(), { goneAt: nowMs() }));   // set aside, not thrown away (see accountKeep)
      tx.delete(ref);
      return 0;
    });
    if (late > 0) return owes('a debt was taken on while the account was being deleted', late);
    const waiting = await listInOrder('store_orders', 'buyerId', uid, 'createdAt', 'desc', 300, 400);
    for (const d of waiting) {
      if (d.data().status !== 'AWAITING_PAYMENT') continue;
      const oRef = db.doc(`store_orders/${d.id}`);
      await db.runTransaction(async (tx) => {
        const os = await tx.get(oRef);
        if (os.exists && os.data().status === 'AWAITING_PAYMENT') tx.update(oRef, { status: 'CANCELLED', updatedAt: nowMs(), timeline: step(os.data(), 'CANCELLED', 'Account deleted') });
      });
    }
    await db.doc(`store_alerts/${uid}`).delete();
    // what they saved for later, and the products they asked to be told about, are theirs and go with them
    await db.doc(`store_saved/${uid}`).delete();
    for (const d of (await db.collection('store_stock_waits').where('uid', '==', uid).limit(MAX_WAITS + 10).get()).docs) await d.ref.delete();
    // what the account was told is its own, and goes with it (its complaints stay: they are the company's record of what was said and decided)
    // EVERY one, however many: read a few hundred at a time until none is left. Done again after a failure
    // half-way, it carries on - what is already gone or already cleaned is simply not there to do.
    for (;;) {
      const told = await db.collection('store_notices').where('uid', '==', uid).limit(300).get();
      if (!told.docs.length) break;
      for (const d of told.docs) await d.ref.delete();
    }
    // COMPLAINTS AND RETURNS are the company's record of what was said, decided and paid: they stay. WHO the
    // buyer was does not: the name, the shop's name and the phone number are taken off each, and it is marked.
    for (const col of ['store_tickets', 'store_returns']) {
      let last = null;
      for (;;) {
        let q = db.collection(col).where('buyerId', '==', uid).orderBy('__name__').limit(300);
        if (last) q = q.startAfter(last);
        const docs = (await q.get()).docs;
        for (const d of docs) if (d.data().erased !== true) await d.ref.update({ buyerName: '', shopName: '', buyerPhone: '', erased: true, erasedAt: nowMs() });
        if (docs.length < 300) break;
        last = docs[docs.length - 1];
      }
    }
    // (an account keeps a handful of phones at most - rememberPhone() - but every one is removed, however many there are)
    for (;;) {
      const phones = await db.collection('store_device_tokens').where('uid', '==', uid).limit(100).get();
      if (!phones.docs.length) break;
      for (const d of phones.docs) await d.ref.delete();
    }
  }

  // Every ten minutes (index.js): orders nobody paid for are closed, and refunds still open are followed up.
  // WHEN SOMETHING GOES WRONG WHERE NOBODY IS LOOKING - the ten-minute job, a notice from Paystack, a route
  // that failed - it is written down (store_ops/state: the newest forty) and said to the company's people,
  // at most once an hour for each kind of trouble. The job also writes when it last ran to the end: the admin
  // page shows it, and says so when that was too long ago (a server asleep does no work).
  async function trouble(where, e) {
    try {
      const ref = db.doc('store_ops/state');
      let say = false;
      await db.runTransaction(async (tx) => {
        say = false;
        const snap = await tx.get(ref), had = snap.exists ? snap.data() : {}, told = Object.assign({}, had.told || {}), kind = clip(where, 60).replace(/[^A-Za-z0-9 _-]/g, '_');
        if (!(told[kind] > nowMs() - 3600000)) { told[kind] = nowMs(); say = true; }
        tx.set(ref, Object.assign({}, had, { told, problems: (Array.isArray(had.problems) ? had.problems : []).concat([{ at: nowMs(), where: clip(where, 60), what: clip(e && e.message, 200) }]).slice(-40) }));
      });
      if (say) await tellAdmins('OPS_ALERT', { ref: clip(where, 40) });
    } catch (x) { log.error('store: trouble', where, x && x.message); }
  }
  async function sweep() {
    try {
      await sweepWork();
      const ref = db.doc('store_ops/state');
      await db.runTransaction(async (tx) => { const snap = await tx.get(ref); tx.set(ref, Object.assign({}, snap.exists ? snap.data() : {}, { sweepAt: nowMs() })); });
    } catch (e) { await trouble('scheduled job', e); throw e; }
  }
  // BACK IN STOCK, and RUNNING LOW (21 Dec 2026), at each sweep: whoever asked to be told about a product that can now be
  // bought is told (and the ask forgotten); and the company is told once when a product runs low (fewer than three times
  // its least order) or out, and again only after it has been stocked up past that.
  async function stockNews() {
    const all = new Map((await allProducts()).map((p) => [p.id, p]));
    const waits = (await db.collection('store_stock_waits').limit(1000).get()).docs;
    const waitingFor = new Map();
    for (const d of waits) {
      const w = d.data(), p = all.get(w.productId);
      if (!p || p.active === false) { if (!p) await d.ref.delete().catch(() => {}); continue; }
      if ((Number(p.stock) || 0) >= minQtyOf(p) && wholeKobo(p.priceKobo) > 0) {
        await tell(w.uid, 'BACK_IN_STOCK', { title: clip(p.title, 80), ref: p.id }, '', `${p.id}|${p.restockedAt || p.updatedAt || 0}`);
        await d.ref.delete().catch((e) => log.error('store: wait', d.id, e.message));
      } else waitingFor.set(w.productId, (waitingFor.get(w.productId) || 0) + 1);
    }
    for (const p of all.values()) {
      if (p.active === false) continue;
      const left = Number(p.stock) || 0, low = left < minQtyOf(p) * 3;
      if (low && !p.lowToldAt) {
        await tellAdmins('LOW_STOCK', { title: clip(p.title, 80), left: String(left), out: left < minQtyOf(p), waiting: waitingFor.get(p.id) || 0, ref: p.id });
        await db.doc(`store_products/${p.id}`).update({ lowToldAt: nowMs() }).catch((e) => log.error('store: low', p.id, e.message));
      } else if (!low && p.lowToldAt) await db.doc(`store_products/${p.id}`).update({ lowToldAt: null, restockedAt: nowMs() }).catch((e) => log.error('store: low', p.id, e.message));
    }
  }
  async function sweepWork() {
    const settings = await getStoreSettings();
    await stockNews().catch((e) => log.error('store: stock news', e && e.message));
    const waiting = await db.collection('store_orders').where('status', '==', 'AWAITING_PAYMENT').limit(300).get();
    for (const d of waiting.docs) {
      const o = d.data();
      if (nowMs() < (o.payBy || (o.createdAt || 0) + settings.payWindowHours * 3600000)) continue;
      await db.runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        if (s.exists && s.data().status === 'AWAITING_PAYMENT') tx.update(d.ref, { status: 'EXPIRED', updatedAt: nowMs(), timeline: step(s.data(), 'EXPIRED', 'Not paid in time') });
      });
    }
    const refunds = await db.collection('store_orders').where('status', '==', 'REFUND_PENDING').limit(100).get();
    for (const d of refunds.docs) {
      const r = d.data().refund || {};
      if (nowMs() - (r.askedAt || 0) < 5 * 60000) continue;
      await requestRefund(d.id).catch((e) => log.error('store: sweep refund', d.id, e.message));
    }
    const returning = await db.collection('store_payments').where('open', '==', true).limit(50).get();
    for (const d of returning.docs) {
      if (nowMs() - (d.data().askedAt || 0) < 5 * 60000) continue;
      await returnPayment(d.id).catch((e) => log.error('store: sweep payment', d.id, e.message));
    }
    // a receipt of a payment towards everything owed whose numbering failed at the time
    const unnumbered = await db.collection('store_debt_receipts').where('no', '==', '').limit(50).get();
    for (const d of unnumbered.docs) await numberDebtReceipt(d.id).catch((e) => log.error('store: sweep debt receipt', d.id, e && e.message));
    const refunding = await db.collection('store_returns').where('status', '==', 'REFUNDING').limit(50).get();
    for (const d of refunding.docs) await syncReturn(d.id).catch((e) => log.error('store: sweep return', d.id, e.message));
    // a refund that has still not arrived two days after it was first asked for: said once
    for (const d of returning.docs) {
      const p = d.data(), since = p.openedAt || p.at || 0;
      if (p.toldSlow || p.state === 'failed' || !(since > 0) || nowMs() - since < REFUND_SLOW_MS) continue;
      const mine = await db.runTransaction(async (tx) => { const s = await tx.get(d.ref); if (!s.exists || s.data().open !== true || s.data().toldSlow) return false; tx.update(d.ref, { toldSlow: true }); return true; });
      if (mine) await refundNews({ kind: 'slow', orderId: p.orderId || '', buyerId: p.buyerId || '', amountKobo: p.returnKobo || 0, reference: p.refundRef || '' });
    }
    for (const d of refunds.docs) {
      const o = d.data(), r = o.refund || {}, since = r.firstAskedAt || r.askedAt || 0;
      if (r.toldSlow || r.state === 'failed' || !(since > 0) || nowMs() - since < REFUND_SLOW_MS) continue;
      const mine = await db.runTransaction(async (tx) => { const s = await tx.get(d.ref); const now = s.exists ? (s.data().refund || {}) : {}; if (!s.exists || s.data().status !== 'REFUND_PENDING' || now.toldSlow) return false; tx.update(d.ref, { refund: Object.assign({}, now, { toldSlow: true }) }); return true; });
      if (mine) await refundNews({ kind: 'slow', orderId: d.id, buyerId: o.buyerId || '', amountKobo: o.paidKobo || 0, reference: r.reference || '' });
    }
    await care.remind().catch((e) => log.error('store: sweep support', e.message));
    // a trader's record set aside by a deletion nobody reported the end of: never destroyed for its age. The sign-in
    // service is asked - the account is gone (exactly false): destroyed; it exists: put back; no answer: kept.
    const aside = await db.collection('store_buyers_gone').limit(300).get();
    for (const d of aside.docs) {
      if ((d.data().goneAt || 0) >= nowMs() - GONE_ASK_MS || !deps.accountLookup) continue;
      try {
        // gone: ONLY the service's own "there is no such user". Any other failure says nothing about the account.
        let there = null;
        try { const u = await deps.accountLookup(d.id); if (u && u.uid === d.id) there = true; }
        catch (e) { if (e && e.code === 'auth/user-not-found') there = false; else throw e; }
        if (there === false) await accountGone(d.id);
        else if (there === true) await accountKeep(d.id, true);
      } catch (e) { log.error('store: sweep set-aside', d.id, e.message); }
    }
    // what a buyer was told and has read is kept three months, then goes (a few hundred at a time)
    // notices read more than 90 days ago go, asked of Firestore by their age (until 17 December 2026: any 300 read ones,
    // which once there were more than 300 younger ones never reached the old)
    const old = await db.collection('store_notices').where('at', '<', nowMs() - 90 * 86400000).limit(300).get();
    for (const d of old.docs) if (d.data().read === true) await d.ref.delete();
    // the keys of checkouts pressed more than a week ago: their answer has long come back, or never will
    const keys = await db.collection('store_checkout_keys').where('at', '<', nowMs() - 7 * 86400000).limit(300).get();
    for (const d of keys.docs) await d.ref.delete().catch(() => {});
    if (catalogueDirty) await publishCatalogue();
    // the reminders read every debt there is: once an hour is enough for a reminder given days ahead (every sweep, every
    // ten minutes or sooner, would read them all 150 times a day and more - Firestore's free reads are 50,000 a day)
    if (nowMs() - remindedAt >= 3600000) { remindedAt = nowMs(); await remindDebts().catch((e) => log.error('store: sweep reminders', e.message)); }
    await daySummary().catch((e) => log.error('store: sweep day summary', e.message));
  }
  // THE DAY IN ONE LINE, to whoever at the company asked to be told (store_alerts): once a Lagos day, from eight in the
  // evening - what came in (by hand and in the app), how many sales at the counter, what owed on credit is past its
  // day, and the tills closed with a gap. Worked out from what is recorded; nothing new is kept but the day it was said.
  const SUMMARY_HOUR = 20;
  async function daySummary() {
    const now = nowMs(), lagos = new Date(now + 3600000), day = lagos.toISOString().slice(0, 10);
    if (lagos.getUTCHours() < SUMMARY_HOUR) return false;
    const ref = db.doc('store_ops/state');
    const mine = await db.runTransaction(async (tx) => { const s = await tx.get(ref); if (s.exists && s.data().summaryDay === day) return false; tx.set(ref, Object.assign({}, s.exists ? s.data() : {}, { summaryDay: day })); return true; });
    if (!mine) return false;
    const from = Date.parse(day + 'T00:00:00Z') - 3600000;
    const [pays, owed, tills] = await Promise.all([db.collection('store_payments').where('at', '>=', from).limit(5000).get(),
      owedOrders().then((docs) => ({ docs })), db.collection('store_tills').where('day', '==', day).limit(200).get()]);
    let hand = 0, app = 0, sales = 0, late = 0, gaps = 0;
    // up to 8 in the evening, as the line says, whenever it is sent
    pays.docs.forEach((d) => { const p = d.data(); if (!(p.at >= from && p.at < from + SUMMARY_HOUR * 3600000)) return; const k = wholeKobo(p.appliedKobo) || 0;
      if (p.by === 'ADMIN') { hand += k; if (p.note === 'Sold at the counter') sales += 1; } else if (p.by === 'PAYSTACK') app += k; });
    owed.docs.forEach((d) => { const o = d.data(); if (o.pay === 'CREDIT' && (o.creditDueAt || 0) < now) late += remainingOf(o); });
    tills.docs.forEach((d) => { const g = d.data().difference || {}; if (Object.values(g).some((x) => x !== 0)) gaps += 1; });
    await tellAdmins('DAY_SUMMARY', { day, amount: naira(hand + app), hand: naira(hand), app: naira(app), sales, late: naira(late), gaps });
    return true;
  }

  // A picture for a product, sent by an admin as the body of the request. Stored by this server (the
  // admin page is a web page: it could not write to the photo store itself). Answers its address.
  function imageKind(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    return '';
  }
  // THE COMPANY'S LOGO AND SEAL, AS DATA, for the admin page to draw into the PICTURE of a paper. A browser may show
  // a picture from the file server but may not copy it into a picture of its own unless that server says so (it does
  // not) - so the seal and the logo were missing from every paper saved as a picture. The server fetches the two
  // itself and hands them over: only those two addresses, from the saved settings, and only if they are the shop's
  // own uploads and really pictures (by their bytes), of at most 2 MB each. Kept in memory once fetched.
  const pictureData = new Map();
  // [more]: the logo and seal an invoice was ISSUED with, when they are no longer the ones in the settings.
  async function paperPictures(s, more) {
    const cfg = r2Config(), base = cfg && cfg.publicUrl ? cfg.publicUrl + '/store/' : null, out = {};
    for (const url of [...new Set([s.profile.logo, s.profile.seal].concat(Array.isArray(more) ? more.slice(0, 2) : []))]) {
      if (!url || !base || !url.startsWith(base) || !/^[A-Za-z0-9._/-]+$/.test(url.slice(base.length)) || url.includes('..')) continue;
      if (!pictureData.has(url)) {
        try {
          const got = await fetchFn(url, { method: 'GET', headers: {} });
          if (!got.ok) continue;
          const bytes = Buffer.from(await got.arrayBuffer()), kind = imageKind(bytes);
          if (!kind || bytes.length > 2 * 1024 * 1024) continue;
          if (pictureData.size >= 8) pictureData.clear();
          pictureData.set(url, `data:${kind};base64,${bytes.toString('base64')}`);
        } catch (e) { log.error('store: paper picture', e && e.message); continue; }
      }
      out[url] = pictureData.get(url);
    }
    return out;
  }
  // `folder`: '' for the shop's own pictures; 'returns' for a buyer's pictures of goods being returned (kept apart)
  // EVIDENCE IS KEPT WHERE ONLY THIS SERVER CAN FETCH IT, when the company has a bucket with no public
  // address (R2_PRIVATE_BUCKET): pictures and videos of returned goods, pictures sent with a complaint,
  // proofs of a refund or a delivery. The app and the admin page are not changed by this: after an upload
  // they are handed an address that works for an hour (signed by this server); they send it back with the
  // request as before; what is KEPT is the object's name ("r2key:..."), and whoever is later allowed to see
  // the record is handed a fresh address that works for fifteen minutes. Evidence kept before the private
  // bucket was set stays where it was put, at its public address. The shop's own product pictures are public, as they must be.
  const privCfg = () => (deps.r2PrivateConfig ? deps.r2PrivateConfig() : null);
  const SAFE_NAME = /^[A-Za-z0-9._/-]+$/;
  function keepFile(u, folder) {
    if (typeof u !== 'string' || !u || u.length > 2000) return '';
    const under = `store/${folder ? folder + '/' : ''}`, cfg = r2Config(), base = cfg && cfg.publicUrl ? `${cfg.publicUrl}/${under}` : null;
    const p = privCfg();
    // (once there is a private bucket, a new record is never given - and never keeps - a PUBLIC address of evidence:
    //  every upload since then answers with a private one. That is what lets old public copies be removed safely.)
    if (!p) return base && u.startsWith(base) && SAFE_NAME.test(u.slice(base.length)) && !u.includes('..') ? u : '';
    try {
      const path = decodeURIComponent(new URL(u).pathname), lead = `/${p.bucket}/${under}`;
      return path.startsWith(lead) && SAFE_NAME.test(path.slice(lead.length)) && !path.includes('..') ? 'r2key:' + path.slice(p.bucket.length + 2) : '';
    } catch (e) { return ''; }
  }
  const showFile = (v) => {
    if (typeof v !== 'string' || !v.startsWith('r2key:')) return typeof v === 'string' ? v : '';
    const p = privCfg();
    return p && SAFE_NAME.test(v.slice(6)) ? presign(p, { method: 'GET', key: v.slice(6), expires: 900, headers: {} }) : '';
  };
  // EVIDENCE STORED BEFORE THE PRIVATE BUCKET EXISTED is still at its public address. Moving it is the
  // owner's act, a few at a time, and never loses anything:
  //   1. the file is read from its public address, written to the private bucket under the same name,
  //      and read back from there - its size and SHA-256 must be the same, or nothing else is done;
  //   2. only then is the record changed to name the private copy (in a transaction: only that address,
  //      wherever it stands in the record), and the move is written down (store_evidence_moves);
  //   3. the public copy is LEFT. It is removed separately (purge), not before a week has passed, and only
  //      after the private copy has been read again and found the same, and the record seen to no longer use it.
  // A file that cannot be read, is not a picture or a video, or does not come back the same is left exactly as it was, and said.
  const EVIDENCE_FOLDERS = ['returns', 'return-videos', 'support', 'proofs'];
  // WHAT A FILE IS, is decided by WHERE A RECORD USES IT - not only by the folder it sits in. The admin page
  // has always stored a proof of a refund or of a delivery under store/proofs/; but until 14 December 2026
  // the server took, as a proof, any address of this shop's storage - so a proof may sit elsewhere (under
  // store/products/, say). A file named in a record's PROOF field is a proof wherever it sits, and is moved.
  // A picture that only a PRODUCT uses is never looked at by this tool at all: no record of evidence names it.
  const inEvidenceFolder = (key) => EVIDENCE_FOLDERS.some((f) => key.startsWith(`store/${f}/`));
  const publicEvidenceKey = (u, isProof) => {
    const cfg = r2Config(), base = cfg && cfg.publicUrl ? cfg.publicUrl + '/' : null;
    if (typeof u !== 'string' || !base || !u.startsWith(base)) return '';
    const key = u.slice(base.length);
    return SAFE_NAME.test(key) && !key.includes('..') && (inEvidenceFolder(key) || (isProof === true && key.startsWith('store/'))) ? key : '';
  };
  const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  // where a record keeps addresses of evidence: [collection, (data) => addresses, (data, from, to) => the fields to write, (data) => which of them are PROOFS]
  const swap = (list, from, to) => (Array.isArray(list) ? list : []).map((x) => (x === from ? to : x));
  const EVIDENCE_PLACES = [
    ['store_returns', (r) => [].concat(r.photos || [], r.videos || [], r.given && r.given.proof ? [r.given.proof] : []),
      (r, from, to) => Object.assign({ photos: swap(r.photos, from, to), videos: swap(r.videos, from, to) }, r.given && r.given.proof === from ? { given: Object.assign({}, r.given, { proof: to }) } : {}), (r) => (r.given && r.given.proof ? [r.given.proof] : [])],
    ['store_ticket_messages', (m) => [].concat(m.files || []), (m, from, to) => ({ files: swap(m.files, from, to) }), () => []],
    ['store_orders', (o) => (o.track && o.track.proof ? [o.track.proof] : []), (o, from, to) => (o.track && o.track.proof === from ? { track: Object.assign({}, o.track, { proof: to }) } : {}), (o) => (o.track && o.track.proof ? [o.track.proof] : [])],
  ];
  async function eachDoc(col, fn) {
    let last = null;
    for (;;) {
      let q = db.collection(col).orderBy('__name__').limit(500);
      if (last) q = q.startAfter(last);
      const docs = (await q.get()).docs;
      for (const d of docs) if ((await fn(d)) === false) return;
      if (docs.length < 500) return;
      last = docs[docs.length - 1];
    }
  }
  // What there is: how many addresses are still public, already private, or not evidence this tool moves.
  async function evidenceCount() {
    const n = { toMove: 0, alreadyPrivate: 0, elsewhere: 0 };
    for (const [col, find, , proofs] of EVIDENCE_PLACES) await eachDoc(col, (d) => { const isProof = proofs(d.data()); find(d.data()).forEach((u) => { if (typeof u === 'string' && u.startsWith('r2key:')) n.alreadyPrivate++; else if (publicEvidenceKey(u, isProof.includes(u))) n.toMove++; else if (u) n.elsewhere++; }); });
    return n;
  }
  async function evidenceMove(limit, uid) {
    const hidden = privCfg(), out = { moved: 0, failed: [] };
    if (!hidden) return Object.assign(out, { error: 'There is no private bucket: set R2_PRIVATE_BUCKET first' });
    let tried = 0;
    for (const [col, find, write, proofs] of EVIDENCE_PLACES) {
      await eachDoc(col, async (d) => {
        const isProof = proofs(d.data());
        for (const url of [...new Set(find(d.data()))]) {
          const key = publicEvidenceKey(url, isProof.includes(url));
          if (!key) continue;
          if (tried >= limit) return false;
          tried++;
          try {
            const got = await fetchFn(url, { method: 'GET', headers: {} });
            if (!got.ok) throw new Error('it could not be read at its public address');
            const bytes = Buffer.from(await got.arrayBuffer()), type = imageKind(bytes) || videoKind(bytes);
            if (!bytes.length || bytes.length > 20 * 1024 * 1024 || !type) throw new Error('it is not a picture or a video this tool can move');
            const headers = { 'content-type': type, 'content-length': String(bytes.length) }, sum = sha256(bytes);
            const put = await fetchFn(presign(hidden, { method: 'PUT', key, expires: 300, headers }), { method: 'PUT', headers, body: bytes });
            if (!put.ok) throw new Error('the private bucket did not take it');
            const back = await fetchFn(presign(hidden, { method: 'GET', key, expires: 60, headers: {} }), { method: 'GET', headers: {} });
            const copy = back.ok ? Buffer.from(await back.arrayBuffer()) : null;
            if (!copy || copy.length !== bytes.length || sha256(copy) !== sum) throw new Error('the private copy did not come back the same');
            // only now is the record changed - and only where it still names that very address
            const ref = db.doc(`${col}/${d.id}`), to = 'r2key:' + key;
            const changed = await db.runTransaction(async (tx) => {
              const s = await tx.get(ref);
              if (!s.exists || !find(s.data()).includes(url)) return false;
              tx.update(ref, write(s.data(), url, to));
              tx.set(db.doc(`store_evidence_moves/${sha256(col + '/' + d.id + '|' + url).slice(0, 40)}`), { url, key, bytes: bytes.length, sha256: sum, doc: `${col}/${d.id}`, proof: isProof.includes(url), at: nowMs(), by: uid || '', purgedAt: 0 });
              return true;
            });
            if (changed) out.moved++;
          } catch (e) { out.failed.push({ doc: `${col}/${d.id}`, why: clip(e && e.message, 120) }); }
        }
        return true;
      });
    }
    return out;
  }
  const PURGE_AFTER_MS = 7 * 86400000;
  async function evidencePurge(limit) {
    const hidden = privCfg(), pub = r2Config(), out = { removed: 0, kept: [] };
    if (!hidden || !pub) return Object.assign(out, { error: 'There is no private bucket: set R2_PRIVATE_BUCKET first' });
    const pending = (await db.collection('store_evidence_moves').where('purgedAt', '==', 0).limit(Math.max(1, limit) * 20).get()).docs;
    // ONE FILE MAY BE NAMED BY MORE THAN ONE RECORD (the same picture sent with two returns, one slip used as
    // the proof of two refunds), and each record's move is written down on its own. So the work here is done
    // FILE BY FILE, not move by move:
    //   - every record that can hold evidence is read first, and a public copy goes only when no record
    //     anywhere still names its public address - not merely the record whose move is being looked at;
    //   - the week is counted from the LAST move of that file, not the first;
    //   - the file is removed ONCE, and then every move of it is marked done together; if removing fails,
    //     none is marked, and it is tried again next time;
    //   - a move of a file that was already removed (a mark that did not get written) is marked without asking again.
    // CAN A RECORD COME TO NAME THE PUBLIC ADDRESS between that reading and the removing? No: from the moment
    // there is a private bucket - and nothing is purged without one - no new record is given a public
    // address of evidence, and none sent in is kept (keepFile). Records only ever LEAVE the public address.
    const stillPublic = new Set();
    for (const [col, find] of EVIDENCE_PLACES) await eachDoc(col, (d) => { find(d.data()).forEach((u) => { if (typeof u === 'string' && u && !u.startsWith('r2key:')) stillPublic.add(u); }); });
    const keys = [...new Set(pending.map((m) => m.data().key))];
    for (const key of keys) {
      if (out.removed >= limit) break;
      const all = (await db.collection('store_evidence_moves').where('key', '==', key).limit(500).get()).docs, v = all[0].data();
      const mark = async (at) => { for (const m of all) if (!(m.data().purgedAt > 0)) await m.ref.update({ purgedAt: at }); };
      const before = all.map((m) => m.data().purgedAt || 0).filter((x) => x > 0)[0];
      if (before) { await mark(before); continue; }                                              // removed already: nothing is asked of the storage again
      if (all.some((m) => nowMs() - (m.data().at || 0) < PURGE_AFTER_MS)) continue;               // a week from the last move of it
      try {
        const back = await fetchFn(presign(hidden, { method: 'GET', key, expires: 60, headers: {} }), { method: 'GET', headers: {} });
        const copy = back.ok ? Buffer.from(await back.arrayBuffer()) : null;
        if (!copy || copy.length !== v.bytes || sha256(copy) !== v.sha256) throw new Error('the private copy is not there, or not the same');
        if (all.some((m) => m.data().url !== v.url || m.data().sha256 !== v.sha256)) throw new Error('the moves of this file do not agree');
        if (stillPublic.has(v.url)) throw new Error('a record still uses the public address');
        // a proof that sat outside the evidence folders: its public copy goes only if no product shows that very picture
        if (!inEvidenceFolder(key)) { forgetProducts(); if ((await allProducts()).some((p) => [].concat(p.images || [], p.thumbs || []).includes(v.url))) throw new Error('a product still shows this picture'); }
        const gone = await fetchFn(presign(pub, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' });
        if (!gone.ok) throw new Error('the public copy could not be removed');
        await mark(nowMs());
        out.removed++;
      } catch (e) { out.kept.push({ doc: all.map((m) => m.data().doc).join(', '), why: clip(e && e.message, 120) }); }
    }
    return out;
  }
  async function uploadImage(buf, folder, secret) {
    const hidden = secret ? privCfg() : null;
    const cfg = hidden || r2Config();
    if (!cfg) return { status: 503, error: 'Photo upload is not available right now' };
    // what the bytes ARE decides what it is stored as - not what the request said it was
    const type = imageKind(buf);
    if (!type) return { status: 400, error: 'Send a JPEG, PNG or WebP picture' };
    if (buf.length > 6 * 1024 * 1024) return { status: 400, error: 'The picture is too big (maximum 6 MB)' };
    const key = `store/${folder ? folder + '/' : ''}${new Date(nowMs()).toISOString().slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.${IMAGE_TYPES[type]}`;
    const headers = { 'content-type': type, 'content-length': String(buf.length) };
    const put = await fetchFn(presign(cfg, { method: 'PUT', key, expires: 120, headers }), { method: 'PUT', headers, body: buf });
    if (!put.ok) { log.error('store: image upload', put.status); return { status: 502, error: 'The picture could not be stored. Try again.' }; }
    return { url: hidden ? presign(hidden, { method: 'GET', key, expires: 3600, headers: {} }) : `${cfg.publicUrl}/${key}` };
  }
  // A short video of goods being returned. As for a picture: what the bytes are decides what it is
  // (an MP4 file says "ftyp" from its fifth byte; a WebM one begins 1A 45 DF A3), and its size is limited.
  const videoKind = (buf) => (!Buffer.isBuffer(buf) || buf.length < 16 ? '' : (buf.slice(4, 8).toString('latin1') === 'ftyp' ? 'video/mp4' : (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3 ? 'video/webm' : '')));
  async function uploadVideo(buf, folder) {
    const hidden = privCfg(), cfg = hidden || r2Config();
    if (!cfg) return { status: 503, error: 'Video upload is not available right now' };
    const type = videoKind(buf);
    if (!type) return { status: 400, error: 'Send an MP4 or WebM video' };
    if (buf.length > 15 * 1024 * 1024) return { status: 400, error: 'The video is too big (maximum 15 MB)' };
    const key = `store/${folder}/${new Date(nowMs()).toISOString().slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.${type === 'video/mp4' ? 'mp4' : 'webm'}`;
    const headers = { 'content-type': type, 'content-length': String(buf.length) };
    const put = await fetchFn(presign(cfg, { method: 'PUT', key, expires: 300, headers }), { method: 'PUT', headers, body: buf });
    if (!put.ok) { log.error('store: video upload', put.status); return { status: 502, error: 'The video could not be stored. Try again.' }; }
    return { url: hidden ? presign(hidden, { method: 'GET', key, expires: 3600, headers: {} }) : `${cfg.publicUrl}/${key}` };
  }

  // ---------------------------------------------------------------- the catalogue on the phone
  // WHY THE SHOP USED TO OPEN ON A TURNING CIRCLE: every list of goods was asked of this server,
  // which sleeps when idle and is far from the buyer; Salog's own lists are read by the app straight
  // from the database, which keeps a copy on the phone and so shows at once, even with no network.
  // So the shop's goods are now put where the app can read them the same way:
  //
  //   store_public/goods      { parts, count, at }        how many pieces the catalogue is in
  //   store_public/goods_<i>  { json, at }                a piece: the goods, as text (a JSON list)
  //   store_public/config     { json, at }                the shop's public settings
  //
  // Each product there is EXACTLY what the list route answers (productView) - never the product's
  // own record, which holds what the goods cost the company - plus `s`, its title folded for search.
  // Only this server writes there; the rules let a signed-in account read and nobody write. What a
  // phone shows from it decides nothing: an order is priced, and its stock checked, here.
  //
  // It is sent out again a few seconds after anything about the goods or the settings changes (one
  // sending for a burst of changes), and whenever the server has started and something asks for goods.
  const CATALOGUE_PIECE = 600000;   // characters of JSON in one piece (a document may hold about a million bytes)
  let catalogueDirty = true, catalogueTimer = null, cataloguePieces = 0;
  async function publishCatalogue() {
    catalogueDirty = false;
    try {
      const settings = await getStoreSettings();
      const list = (await allProducts()).filter((p) => p.active !== false).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .map((p) => Object.assign(productView(p), { s: p.searchFold || fold(p.title), c: fold(p.category) }));
      const pieces = [];
      let now = [], size = 0;
      list.forEach((p) => { const text = JSON.stringify(p); if (now.length && size + text.length > CATALOGUE_PIECE) { pieces.push(now); now = []; size = 0; } now.push(text); size += text.length + 1; });
      if (now.length || !pieces.length) pieces.push(now);
      const at = nowMs();
      // the pieces first, and the count of them last: a phone that reads in between sees the old count with pieces that all exist
      for (let i = 0; i < pieces.length; i += 1) await db.doc(`store_public/goods_${i}`).set({ json: '[' + pieces[i].join(',') + ']', at });
      await db.doc('store_public/goods').set({ parts: pieces.length, count: list.length, at });
      await db.doc('store_public/config').set({ json: JSON.stringify(publicSettings(settings)), at });
      for (let i = pieces.length; i < cataloguePieces; i += 1) await db.doc(`store_public/goods_${i}`).delete();
      cataloguePieces = pieces.length;
      return list.length;
    } catch (e) { catalogueDirty = true; log.error('store: catalogue', e && e.message); return -1; }
  }
  function catalogueDue() {
    catalogueDirty = true;
    if (catalogueTimer || deps.noCatalogueTimer) return;
    catalogueTimer = setTimeout(() => { catalogueTimer = null; publishCatalogue(); }, 3000);
    if (catalogueTimer.unref) catalogueTimer.unref();
  }

  // ---------------------------------------------------------------- goods for this buyer
  // WHAT A BUYER IS LIKELY TO WANT, worked out here from their OWN orders and from nothing else
  // about them - no record is kept of what anyone looks at, searches for or taps:
  //   again   goods they have bought before (most often first, then most lately) - "Buy again"
  //   picked  other goods of the kinds they buy, the best-selling first; for someone who has
  //           bought nothing yet, simply what sells best in the shop
  // Only what can be bought right now (on sale, in stock from its least number up). Each product is
  // what the list route answers (productView). It is one person's, so it is answered to them alone,
  // through this server - it is NOT part of the catalogue the phones read, which is the same for all.
  let soldCache = null, soldAt = 0;
  // units of each product sold in the last 60 days, from the stock's own history (remembered for ten minutes)
  async function soldLately() {
    if (soldCache && nowMs() - soldAt < 600000) return soldCache;
    // the last 60 days asked of Firestore by time (until 17 December 2026: any 3,000 sales ever, in no set order - once
    // there were more, "lately" was whatever came back)
    const since = nowMs() - 60 * DAY_MS, out = {};
    const snap = await db.collection('store_stock_moves').where('at', '>=', since).limit(50000).get();
    snap.docs.forEach((d) => { const m = d.data(); if (m.kind === 'SOLD' && (m.at || 0) >= since && m.productId) out[m.productId] = (out[m.productId] || 0) + Math.abs(Number(m.qty) || 0); });
    soldCache = out; soldAt = nowMs();
    return out;
  }
  const forYouSeen = new Map();   // a buyer's answer, for five minutes (and forgotten whenever the goods change)
  async function forYou(uid) {
    const had = forYouSeen.get(uid);
    if (had && nowMs() - had.at < 300000) return had.answer;
    const [orders, all, sold] = await Promise.all([listInOrder('store_orders', 'buyerId', uid, 'createdAt', 'desc', 50, 200), allProducts(), soldLately()]);
    const byId = new Map(all.map((p) => [p.id, p]));
    const bought = {}, kinds = {};
    orders.forEach((d) => {
      const o = d.data();
      if (!SOLD_STATES.includes(o.status)) return;   // an order that was cancelled, or never paid for, says nothing of what they want
      (Array.isArray(o.items) ? o.items : []).forEach((it) => {
        const p = byId.get(it.productId);
        if (!p) return;
        const b = bought[p.id] = bought[p.id] || { times: 0, last: 0 };
        b.times += 1; b.last = Math.max(b.last, o.createdAt || 0);
        const kind = fold(p.category);
        if (kind) kinds[kind] = (kinds[kind] || 0) + 1;
      });
    });
    const buyable = (p) => p && p.active !== false && (Number(p.stock) || 0) >= minQtyOf(p) && wholeKobo(p.priceKobo) > 0;
    const again = Object.keys(bought).map((id) => byId.get(id)).filter(buyable)
      .sort((a, b) => bought[b.id].times - bought[a.id].times || bought[b.id].last - bought[a.id].last).slice(0, 12);
    const score = (p) => (kinds[fold(p.category)] || 0) * 100000 + (sold[p.id] || 0);
    const picked = all.filter((p) => buyable(p) && !bought[p.id] && score(p) > 0)
      .sort((a, b) => score(b) - score(a) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 12);
    // because: 'YOURS' - chosen from what this buyer buys; 'POPULAR' - they have bought nothing yet, so it is what sells best
    const answer = { again: again.map(productView), picked: picked.map(productView), because: Object.keys(bought).length ? 'YOURS' : 'POPULAR' };
    forYouSeen.set(uid, { answer, at: nowMs() });
    if (forYouSeen.size > 1000) forYouSeen.clear();
    return answer;
  }

  // ---------------------------------------------------------------- discount codes
  // A CODE THE COMPANY GIVES OUT (store_coupons/<CODE>): so much per cent, or so much money, off the
  // GOODS of an order made in the app - never off delivery. The company sets what bounds it: the
  // least the goods must come to, the most it may take off, the days it runs, how many orders in
  // all may use it; and each buyer uses a code once.
  //
  // The server works the discount out when a basket is priced and again when the order is made -
  // an app only sends the code. A use is COUNTED when the order is sold (paid for, or accepted on
  // credit), once per order (store_coupon_uses/<order id>); an order that is never paid for uses
  // nothing up. While a buyer has an unpaid order carrying a code, they cannot put that code on
  // another. (The count is checked when the order is made, not again when it is paid: two buyers
  // paying at the same moment for the last use of a code both keep their discount.)
  const couponCodeOk = (c) => typeof c === 'string' && /^[A-Z0-9]{3,20}$/.test(c);
  const couponView = (code, c) => ({ code, kind: c.kind === 'AMOUNT' ? 'AMOUNT' : 'PERCENT', value: c.value || 0, minSubtotalKobo: c.minSubtotalKobo || 0, maxDiscountKobo: c.maxDiscountKobo || 0,
    startsAt: c.startsAt || 0, endsAt: c.endsAt || 0, maxUses: c.maxUses || 0, uses: c.uses || 0, active: c.active !== false, note: c.note || '' });
  // What a code takes off this basket for this buyer: { code, discountKobo } - or { problem }, in words for the buyer.
  async function couponFor(raw, uid, q) {
    const code = clip(raw, 20).toUpperCase().replace(/\s+/g, '');
    if (!couponCodeOk(code)) return { problem: 'That discount code is not one of ours' };
    const snap = await db.doc(`store_coupons/${code}`).get();
    if (!snap.exists || snap.data().active === false) return { problem: 'That discount code is not one of ours' };
    const c = couponView(code, snap.data()), at = nowMs();
    if (c.startsAt && at < c.startsAt) return { problem: 'That discount code has not started yet' };
    if (c.endsAt && at >= c.endsAt) return { problem: 'That discount code has ended' };
    if (c.maxUses && c.uses >= c.maxUses) return { problem: 'That discount code has been used up' };
    if (q.subtotalKobo < c.minSubtotalKobo) return { problem: `That discount code is for orders of ${naira(c.minSubtotalKobo)} or more of goods` };
    const used = await db.collection('store_coupon_uses').where('buyerId', '==', uid).limit(300).get();
    if (used.docs.some((d) => d.data().code === code)) return { problem: 'You have already used that discount code' };
    const waiting = await listInOrder('store_orders', 'buyerId', uid, 'createdAt', 'desc', 50, 200);
    if (waiting.some((d) => d.data().status === 'AWAITING_PAYMENT' && d.data().coupon === code)) return { problem: 'You have an unpaid order with that discount code. Pay for it or cancel it first.' };
    let off = c.kind === 'AMOUNT' ? c.value : Math.floor(q.subtotalKobo * c.value / 100);
    if (c.maxDiscountKobo > 0) off = Math.min(off, c.maxDiscountKobo);
    off = Math.max(0, Math.min(off, q.subtotalKobo));
    return off > 0 ? { code, discountKobo: off } : { problem: 'That discount code takes nothing off this order' };
  }
  // A priced basket with a code on it, if one was sent: the total comes down by the discount, or the basket says why not (couponProblem).
  async function withCoupon(q, raw, uid) {
    q.discountKobo = 0; q.coupon = ''; q.couponProblem = '';
    if (raw === undefined || raw === null || String(raw).trim() === '' || !q.lines.length) return q;
    const c = await couponFor(raw, uid, q);
    if (c.problem) { q.couponProblem = c.problem; return q; }
    q.discountKobo = c.discountKobo; q.coupon = c.code; q.totalKobo = q.subtotalKobo - c.discountKobo + q.deliveryKobo;
    return q;
  }
  // The order was sold: its code, if it carries one, has been used once. Safe to call again for the same order.
  async function couponUsed(orderId) {
    const oSnap = await db.doc(`store_orders/${orderId}`).get();
    if (!oSnap.exists || !couponCodeOk(oSnap.data().coupon) || !SOLD_STATES.includes(oSnap.data().status)) return false;
    const o = oSnap.data(), uRef = db.doc(`store_coupon_uses/${orderId}`), cRef = db.doc(`store_coupons/${o.coupon}`);
    return db.runTransaction(async (tx) => {
      const had = await tx.get(uRef), c = await tx.get(cRef);
      if (had.exists) return false;
      tx.set(uRef, { code: o.coupon, buyerId: o.buyerId || '', orderId, discountKobo: o.discountKobo || 0, at: nowMs() });
      if (c.exists) tx.update(cRef, { uses: (Math.max(0, Math.floor(Number(c.data().uses)) || 0)) + 1 });
      return true;
    });
  }

  // ---------------------------------------------------------------- goods returned
  // A buyer asks, in the app, to return goods of an order that was delivered; the company answers;
  // when the goods are back and have been looked at, the money for them goes back the way it came
  // (see RETURN_STATES). One return per order. The request is a record of its own
  // (store_returns/RET-...), and where it stands is also written on the order, in the same
  // transaction, so that the order's page needs nothing else.
  //
  // What makes a refund here safe to repeat: every step is a move from ONE state to the next, made
  // in a transaction that first checks the state - a second tap, or the same request again, finds
  // the state already moved and does nothing. The refund through Paystack is a record under the
  // payment's own name (store_payments/<order id>), asked for and followed up by returnPayment like
  // every other payment being returned: one name per attempt, written down before Paystack is asked.
  // WHO DID WHAT to a return, kept on it: who, when, what, from which state to which, and the reason given.
  const did = (r, uid, what, from, to, why) => (Array.isArray(r.log) ? r.log : []).concat([{ at: nowMs(), by: uid || '', what, from: from || '', to: to || '', why: clip(why, 200) }]).slice(-40);
  const retIdOk = (id) => typeof id === 'string' && /^RET-[0-9A-Z]{6,14}-[0-9A-F]{8}$/.test(id);
  // The goods of order [o] that [asked] ([{ productId, qty }]) says are coming back, each at what was paid for it - or what
  // is wrong. [back]: how many of each have come back already. (An order with a discount: what goes back for its goods
  // is what was paid for them - the discount spread over the goods.)
  function linesBack(o, asked, back) {
    const lines = [];
    const paidShare = (o.subtotalKobo || 0) > 0 && (o.discountKobo || 0) > 0 ? Math.max(0, (o.subtotalKobo - o.discountKobo) / o.subtotalKobo) : 1;
    for (const it of (Array.isArray(o.items) ? o.items : [])) {
      const want = asked.find((x) => x.productId === it.productId);
      if (!want) continue;
      const qty = wholeKobo(want.qty);
      if (!(qty >= 1 && qty <= it.qty - ((back || {})[it.productId] || 0))) return 'You cannot return more of something than you bought';
      lines.push({ productId: it.productId, title: it.title || '', unit: it.unit || 'piece', qty, unitPriceKobo: it.unitPriceKobo || 0, lineKobo: Math.round((it.lineKobo || 0) * qty / it.qty * paidShare) });
    }
    return lines.length ? lines : 'Choose the goods you are returning';
  }
  const returnView = (id, r) => ({
    id, orderId: r.orderId || '', status: RETURN_STATES.includes(r.status) ? r.status : 'REQUESTED', createdAt: r.createdAt || 0,
    shopName: r.shopName || '', buyerName: r.buyerName || '', buyerPhone: r.buyerPhone || '', buyerId: r.buyerId || '',
    items: Array.isArray(r.items) ? r.items : [], valueKobo: (Array.isArray(r.items) ? r.items : []).reduce((sum, it) => sum + (it.lineKobo || 0), 0),
    reason: RETURN_REASONS.includes(r.reason) ? r.reason : 'OTHER', note: r.note || '', photos: (Array.isArray(r.photos) ? r.photos : []).map(showFile).filter(Boolean),
    answer: r.answer || '', way: r.way || '', noteNo: r.noteNo || '', refundKobo: r.refundKobo || 0, offDebtKobo: r.offDebtKobo || 0, handKobo: r.handKobo || 0, restocked: r.restocked === true,
    inspectNote: r.inspectNote || '', given: r.given ? Object.assign({}, r.given, { proof: showFile(r.given.proof || '') }) : null, log: Array.isArray(r.log) ? r.log : [], videos: (Array.isArray(r.videos) ? r.videos : []).map(showFile).filter(Boolean), sentBack: r.sentBack || null, refundBy: r.refundBy || '',
    // of the order: how it was paid for, so that the admin sees how the money will go back before deciding
    paidHow: r.paidHow || '', deliveryKobo: r.deliveryKobo || 0,
  });
  // A refund through Paystack for returned goods has arrived (or has not yet): the return is
  // REFUNDED once its payment record says all of it went back. Safe to call at any time.
  async function syncReturn(id) {
    if (!retIdOk(id)) return false;
    const rRef = db.doc(`store_returns/${id}`);
    const first = await rRef.get();
    if (!first.exists || first.data().status !== 'REFUNDING') return false;
    const r0 = first.data(), oRef = db.doc(`store_orders/${r0.orderId}`);
    const pay = await db.doc(`store_payments/${r0.orderId}`).get();
    if (!pay.exists || pay.data().open === true || (pay.data().returnedKobo || 0) < (r0.refundKobo || 0) || (pay.data().returnId && pay.data().returnId !== id)) return false;
    let done = false;
    await db.runTransaction(async (tx) => {
      done = false;
      const rs = await tx.get(rRef), os = await tx.get(oRef);
      if (!rs.exists || rs.data().status !== 'REFUNDING') return;
      tx.update(rRef, { status: 'REFUNDED', refundedAt: nowMs(), updatedAt: nowMs() });
      if (os.exists) tx.update(oRef, { returnStatus: 'REFUNDED', updatedAt: nowMs(), timeline: step(os.data(), os.data().status, 'The money for the goods you returned has been sent back') });
      done = true;
    });
    if (done) await tell(r0.buyerId, 'RETURN_REFUNDED', { amount: naira(r0.refundKobo || 0) }, r0.orderId);
    return done;
  }

  // ---------------------------------------------------------------- the company's staff
  // WHO MAY DO WHAT on the shop's admin page. The owner - an administrator of Salog itself - may do
  // everything, and alone decides who else comes in: each member of staff is a record
  // (store_staff/<their account's uid>) with one ROLE. What a role may do is fixed here, in the
  // server, and checked on every admin request before its work begins (see `gate` in register) -
  // the page hides what a role cannot use, but hiding is a courtesy; this is the lock.
  //
  // A permission is named for the work, not the page: reading orders is not moving them, moving
  // them is not cancelling them (which sends money back), and nothing about money received or
  // returned is open to a role that does not handle money. An admin route that is not placed in
  // permOf() below is the owner's alone - so a route added later is closed until someone decides.
  const PERMISSIONS = {
    MANAGER: ['orders.read', 'orders', 'orders.cancel', 'payments', 'goods.read', 'goods', 'traders.read', 'credit', 'returns.read', 'returns', 'report', 'settings.read', 'stock.read', 'stock', 'suppliers.read', 'purchases', 'purchases.approve', 'books.read', 'counter', 'counter.discount', 'counter.credit', 'promos', 'support.read', 'support'],
    SALES: ['orders.read', 'orders', 'goods.read', 'traders.read', 'returns.read', 'counter', 'support.read'],
    INVENTORY: ['orders.read', 'goods.read', 'goods', 'stock.read', 'stock', 'suppliers.read', 'purchases'],
    ACCOUNTANT: ['orders.read', 'payments', 'goods.read', 'traders.read', 'returns.read', 'report', 'stock.read', 'suppliers.read', 'books.read', 'books'],
    SUPPORT: ['orders.read', 'traders.read', 'returns.read', 'returns', 'support.read', 'support'],
  };
  const STAFF_ROLES = Object.keys(PERMISSIONS);
  // Every permission under which a change moves money, or changes what money is owed, counted or charged:
  // taking and returning payments, the books, credit, buying in, stock, discount codes, PRICES (goods),
  // SALES AT THE COUNTER (money taken by hand), CANCELLING A PAID ORDER (its money goes back), the settings,
  // and everything that is the owner's alone. Not: moving an order along, answering a return or a complaint.
  const SECOND_STEP = ['payments', 'books', 'settings', 'credit', 'purchases', 'purchases.approve', 'stock', 'promos', 'goods', 'counter', 'orders.cancel', 'owner'];
  const secondStep = (req) => !!(req && req.claims && req.claims.firebase && req.claims.firebase.sign_in_second_factor);
  function permOf(method, path) {
    const p = String(path).replace('/api/admin/store', ''), get = String(method).toLowerCase() === 'get';
    if (p === '/who' || p === '/summary' || p === '/alerts' || p === '/proof') return 'any';   // (/proof: a picture kept as evidence - a transfer slip, goods handed over - by whoever of the staff is recording it)
    if (p === '/settings') return get ? 'settings.read' : 'settings';
    if (p === '/orders' || p === '/orders/:id/invoice' || p === '/orders/:id/credit-note') return 'orders.read';
    // (sending a paper by e-mail speaks for the company to a customer: for those who work the orders)
    if (p === '/orders/:id/status' || p === '/orders/:id/track' || p === '/orders/:id/email') return 'orders';
    // customer service (storeCare.js): reading the tickets and a buyer's history; answering and deciding
    if (p === '/care' || p === '/tickets' || p === '/tickets/:id' || p === '/customers/:id/history' || p === '/tickets/:id/messages/:mid/docs/:n') return 'support.read';
    if (p === '/tickets/:id/reply' || p === '/tickets/:id/update' || p === '/tickets-file') return 'support';
    if (p === '/orders/:id/cancel') return 'orders.cancel';
    if (['/orders/:id/settle', '/buyers/:uid/receive', '/buyers/:uid/receive-preview', '/orders/:id/paid-by-hand', '/orders/:id/refund-retry', '/returns', '/returns/:ref/retry', '/goods-returns/:id/received', '/goods-returns/:id/refunded'].includes(p)) return 'payments';
    if (p === '/products') return get ? 'goods.read' : 'goods';
    if (p === '/stock-waits') return 'goods.read';
    if (p === '/products/:id' || p === '/image') return 'goods';
    if (p === '/buyers' || p === '/buyers/:uid/statement' || p === '/buyers/:uid/alike' || p === '/buyers/:uid/debt-receipts' || p === '/debt-receipts/:id') return 'traders.read';
    if (p === '/buyers/:uid/join' || p === '/buyers/:uid/join-ask') return 'credit';
    if (p === '/buyers/:uid/walk-ins') return get ? 'traders.read' : 'credit';
    if (p === '/buyers/:uid/credit') return 'credit';
    // a customer of the shop who has no app account: making one, or changing their details, is giving credit
    if (p === '/shop-customers' || p === '/shop-customers/:uid') return 'credit';
    if (p === '/goods-returns' || p === '/goods-returns/:id/credit-note') return 'returns.read';
    if (p === '/orders/:id/take-back') return 'returns';
    // the till: one's own day, for any of the staff who took money by hand - at the counter, for a debt, handing some back
    // (anyone else's is for those who handle money: checked in the route); every till of a day, for those who handle money
    if (p === '/till' || p === '/till/close') return 'any';
    if (p === '/tills') return 'payments';
    if (p === '/credit-ageing') return 'traders.read';
    if (p === '/orders/:id/handed-back') return 'payments';
    if (p === '/goods-returns/:id/decide') return 'returns';
    if (p === '/report') return 'report';
    if (p === '/coupons') return 'promos';
    if (p === '/chargebacks' || p === '/chargebacks/:id/outcome') return 'payments';
    if (p === '/periods') return 'books.read';   // (closing and opening a month are placed nowhere: the owner's alone)
    if (p === '/ops') return 'settings.read';   // discount codes: the manager's (and the owner's)
    // selling at the counter takes money by hand: the manager's and the sales officer's (a discount: the manager's - checked in the route)
    if (p === '/counter-quote' || p === '/counter-sale') return 'counter';
    // stock, suppliers and the books (storeBooks.js). Paying a supplier is handling money; what the
    // goods cost the company, and its accounts, are for those who keep the books.
    if (p === '/stock-moves') return 'stock.read';
    if (p === '/products/:id/stock') return 'stock';
    if (p === '/suppliers' || p === '/purchases' || p === '/purchase-orders') return get ? 'suppliers.read' : 'purchases';
    if (p === '/purchase-orders/:id/decide') return 'purchases.approve';   // (and never one's own request, unless the owner: checked in the route)
    if (p === '/purchases/:id/pay') return 'payments';
    if (p === '/expenses' || p === '/funds' || p === '/books' || p === '/bank') return get ? 'books.read' : 'books';
    if (p === '/bank/tick') return 'books';
    if (p === '/expenses/:id/void' || p === '/funds/:id/void' || p === '/products/:id/books') return 'books';
    return 'owner';
  }
  // The role a request comes with: set by the server's own check of who is calling (index.js,
  // storeStaffAuth). An administrator of Salog is the owner whatever else is said.
  const roleOf = (req) => (req.isAdmin === true ? 'OWNER' : (STAFF_ROLES.includes(req.storeRole) ? req.storeRole : ''));
  const may = (req, perm) => { const role = roleOf(req); return role === 'OWNER' || (!!role && (perm === 'any' || (PERMISSIONS[role] || []).includes(perm))); };
  // The role of one account, as the staff list has it now: '' for someone who is not staff, or was
  // suspended. Remembered for a few seconds only, and forgotten at once when the list changes -
  // a suspended member is out at their next request.
  const staffSeen = new Map();
  async function staffRole(uid) {
    if (!idOk(uid)) return '';
    const had = staffSeen.get(uid);
    if (had && nowMs() - had.at < 15000) return had.role;
    const snap = await db.doc(`store_staff/${uid}`).get();
    const role = snap.exists && snap.data().active !== false && STAFF_ROLES.includes(snap.data().role) ? snap.data().role : '';
    staffSeen.set(uid, { role, at: nowMs() });
    if (staffSeen.size > 500) staffSeen.clear();
    return role;
  }
  const staffView = (uid, s) => ({ uid, name: s.name || '', email: s.email || '', role: STAFF_ROLES.includes(s.role) ? s.role : '', active: s.active !== false, addedAt: s.addedAt || 0, lastSeenAt: s.lastSeenAt || 0 });

  const books = require('./storeBooks').createBooks({ db, crypto, nowMs, clip, fail, log, wholeKobo, idOk, naira, logMoves, moveId, forgetProducts, getStoreSettings, handHow, paidOf, HAND_METHODS, roleOf: (req) => roleOf(req) });

  const care = require('./storeCare').createCare({ db, crypto, nowMs, clip, fail, log, idOk, tell, tellStaff: tellAdmins, uploadImage, r2Config, listInOrder, getStoreSettings, presign, fetchFn, r2PrivateConfig: deps.r2PrivateConfig || (() => null), keepFile, showFile });

  // ---------------------------------------------------------------- routes
  // mw: { auth, adminAuth, adminAudit, adminLimit, readLimit, payLimit, rawImage }
  // WHAT WAS SENT, MADE SAFE TO READ. JSON can carry a field named "toString" or "valueOf" ({"toString":"x"}), and an
  // address can too (?q[toString]=x): such a value cannot even be turned into text - String() throws - and 34 routes
  // answered 500 to it (22 Dec 2026, audit); "__proto__" and "constructor" are no names of ours either. They are taken
  // out of what was sent, at any depth; a query's values are its text alone (the first, when one is given twice).
  // A file sent as it is (a picture, a video, a PDF: a Buffer) is not touched.
  const ODD_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'toJSON', 'toLocaleString', 'hasOwnProperty', 'isPrototypeOf']);
  function defused(v, depth) {
    if (v === null || typeof v !== 'object' || Buffer.isBuffer(v) || ArrayBuffer.isView(v)) return v;
    if (depth > 12) return null;
    if (Array.isArray(v)) return v.map((x) => defused(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) if (!ODD_KEYS.has(k)) out[k] = defused(v[k], depth + 1);
    return out;
  }
  function defuse(req) {
    if (!req || typeof req !== 'object') return;
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = defused(req.body, 0);
    const q = req.query && typeof req.query === 'object' ? req.query : {}, flat = {};
    for (const k of Object.keys(q)) {
      if (ODD_KEYS.has(k)) continue;
      const v = q[k];
      flat[k] = typeof v === 'string' ? v : (Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
    }
    Object.defineProperty(req, 'query', { value: flat, writable: true, configurable: true, enumerable: true });
  }

  function register(app, mw) {
    const { auth, adminAuth, adminAudit, adminLimit, readLimit, payLimit, rawImage } = mw;
    const rawVideo = mw.rawVideo || rawImage;
    const oops = (res, where, e) => { log.error('store:', where, e && e.message); trouble('route ' + where, e); fail(res, 500, 'Something went wrong. Please try again.'); };
    // THE GATE. Every admin route of the shop is registered through this: its work is wrapped so
    // that it begins only if the caller's role holds the permission the route is placed under
    // (permOf). The routes below are written as before - app.get(...), app.post(...) - and none of
    // them can forget the check, because none of them makes it.
    const real = app;
    const gate = (method) => (path, ...handlers) => {
      // EVERY ROUTE, the buyers' too: what was sent is made safe to read before the work begins (defuse)
      const last = handlers.pop();
      handlers.push((req, res, next) => { defuse(req); return last(req, res, next); });
      if (!String(path).startsWith('/api/admin/store/')) return real[method](path, ...handlers);
      const work = handlers.pop(), perm = permOf(method, path);
      // THE SECOND STEP. With "require2fa" on (the owner's switch), every CHANGE under a permission that
      // touches money or the shop's settings is refused unless this very sign-in passed a second step
      // (an authenticator code: Firebase puts that in the token, where no client can write it). Reading is not held back.
      const guarded = method !== 'get' && SECOND_STEP.includes(perm);
      return real[method](path, ...handlers, async (req, res) => {
        if (!may(req, perm)) return fail(res, 403, 'Your role does not allow this');
        try { if (guarded && (await getStoreSettings()).security.require2fa && !secondStep(req)) return fail(res, 403, 'This needs a sign-in with your second step (authenticator code). Sign out, sign in with the code, and try again.'); }
        catch (e) { return fail(res, 500, 'Something went wrong. Please try again.'); }
        return work(req, res);
      });
    };
    app = { get: gate('get'), post: gate('post'), put: gate('put'), delete: gate('delete') };

    // ---- for buyers
    app.get('/api/store/config', readLimit, auth, async (req, res) => {
      try { if (catalogueDirty) catalogueDue(); res.json(publicSettings(await getStoreSettings())); } catch (e) { oops(res, 'config', e); }
    });

    // Where Paystack sends the buyer after paying (see backTo). Public: it is opened by a browser
    // that knows nothing of the app's sign-in. It reads nothing and changes nothing.
    app.get('/store/paid', readLimit, (req, res) => {
      res.set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      res.type('html').send(paidPage(req.query));
    });

    // The shop on the web (see shopListPage): public, read-only, for people and search engines alike
    const shopHeaders = { 'Content-Security-Policy': "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'Cache-Control': 'public, max-age=300', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Content-Type-Options': 'nosniff' };
    app.get('/shop', readLimit, async (req, res) => {
      res.set(shopHeaders);
      try { res.type('html').send(await shopListPage(req.query)); }
      catch (e) { log.error('store: shop page', e && e.message); res.status(500).type('text').send('Something went wrong. Please try again.'); }
    });
    app.get('/shop/p/:id', readLimit, async (req, res) => {
      res.set(shopHeaders);
      try { const page = await shopProductPage(req.params.id, req.query); res.status(page.found ? 200 : 404).type('html').send(page.html); }
      catch (e) { log.error('store: shop product page', e && e.message); res.status(500).type('text').send('Something went wrong. Please try again.'); }
    });

    // Where the QR code on a paper leads (see checkPage). Public; it reads one order and changes nothing.
    app.get('/store/check/:id', readLimit, async (req, res) => {
      res.set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      try { const page = await checkPage(req.params.id); res.status(page.found ? 200 : 404).type('html').send(page.html); }
      catch (e) { log.error('store: check page', e && e.message); res.status(500).type('text').send('Something went wrong. Please try again.'); }
    });

    // The invoice of one's own order, with the receipts of what has been paid on it. The app draws
    // it, and makes the PDF, from this.
    app.get('/api/store/orders/:id/invoice', readLimit, auth, async (req, res) => {
      try {
        const s = await myOrder(req);
        if (!s) return fail(res, 404, 'Order not found');
        const o = (await numberQuietly(s.id)) || s.data();   // numbered now if it was not (an order sold before invoices had numbers)
        if (!o.invoiceNo) return fail(res, 400, 'There is no invoice for an order that has not been paid for');
        res.json({ invoice: invoiceOf(s.id, o, await getStoreSettings()) });
      } catch (e) { oops(res, 'invoice', e); }
    });
    // The credit note that cancels the invoice of one's own cancelled order.
    app.get('/api/store/orders/:id/credit-note', readLimit, auth, async (req, res) => {
      try {
        const s = await myOrder(req);
        if (!s) return fail(res, 404, 'Order not found');
        const o = (await cancelNoteQuietly(s.id)) || s.data();
        if (!o.cancelNote || !o.cancelNote.no) return fail(res, 400, 'There is no credit note for this order');
        res.json({ invoice: cancelNoteOf(s.id, o, await getStoreSettings()) });
      } catch (e) { oops(res, 'order credit note', e); }
    });
    // One's account with the shop: every order taken on credit and every payment, and what is owed.
    app.get('/api/store/statement', readLimit, auth, async (req, res) => {
      try {
        const st = await statementOf(req.uid), s = await getStoreSettings();
        const b = await buyerRef(req.uid).get();
        res.json({ statement: Object.assign(st, { at: nowMs(), seller: sellerOf(s),
          buyer: { shopName: (b.exists && b.data().shopName) || '', phone: (b.exists && b.data().phone) || '' }, limitKobo: (b.exists && wholeKobo(b.data().creditLimitKobo)) || 0 }) });
      } catch (e) { oops(res, 'statement', e); }
    });
    // The same invoice, for the company: to print and send with the goods.
    app.get('/api/admin/store/orders/:id/invoice', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const o = await numberQuietly(req.params.id);
        if (!o) return fail(res, 404, 'Order not found');
        if (!o.invoiceNo) return fail(res, 400, 'There is no invoice for an order that has not been paid for');
        // ?pictures=1: with the logo and seal as data (paperPictures), for the paper saved as a picture
        const s = await getStoreSettings(), invoice = invoiceOf(req.params.id, o, s);
        // rollMm: how wide the shop's receipt printer's paper is; mail: whether this server can send a paper by e-mail
        res.json(Object.assign({ invoice, rollMm: s.invoice.rollMm, printAs: s.invoice.printAs, mail: !!mail }, req.query.pictures === '1' ? { pictures: await paperPictures(s, [invoice.seller.logo, invoice.seller.seal]) } : {}));
      } catch (e) { oops(res, 'admin invoice', e); }
    });

    // THE CREDIT NOTE of a return of one's own (the paper for goods taken back): the app draws it as it draws an invoice.
    app.get('/api/store/returns/:id/credit-note', readLimit, auth, async (req, res) => {
      try {
        if (!retIdOk(req.params.id)) return fail(res, 404, 'Return not found');
        const snap = await db.doc(`store_returns/${req.params.id}`).get();
        if (!snap.exists || snap.data().buyerId !== req.uid) return fail(res, 404, 'Return not found');
        const r = (await noteQuietly(req.params.id)) || snap.data();
        if (!r.noteNo) return fail(res, 400, 'There is no credit note for this return yet');
        const o = await db.doc(`store_orders/${r.orderId}`).get();
        if (!o.exists) return fail(res, 404, 'Return not found');
        res.json({ invoice: noteOf(req.params.id, r, o.data(), await getStoreSettings()) });
      } catch (e) { oops(res, 'credit note', e); }
    });
    // The buyer says the goods are in their hands. Only for an order that has been sent or is ready
    // to collect: it closes the order, exactly as the company marking it delivered does.
    app.post('/api/store/orders/:id/received', payLimit, auth, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const ref = db.doc(`store_orders/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists || snap.data().buyerId !== req.uid) return 'missing';
          const o = snap.data();
          if (o.status === 'DELIVERED') return '';   // said twice
          if (o.status !== 'SHIPPED' && o.status !== 'READY_FOR_PICKUP') return 'not yet';
          tx.update(ref, { status: 'DELIVERED', updatedAt: nowMs(), receivedByBuyerAt: nowMs(), deliveredAt: nowMs(), timeline: step(o, 'DELIVERED', 'Received: confirmed by the buyer') });
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out) return fail(res, 400, 'This order has not been sent yet');
        res.json({ order: orderView(req.params.id, (await ref.get()).data()) });
      } catch (e) { oops(res, 'received', e); }
    });

    // An admin asks to be told (or to stop being told) about new orders, on the phone they are signed in on.
    app.post('/api/admin/store/alerts', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const ref = db.doc(`store_alerts/${req.uid}`);
        if (req.body.on === true) await ref.set({ at: nowMs() }); else await ref.delete();
        res.json({ ok: true, alerts: req.body.on === true });
      } catch (e) { oops(res, 'alerts', e); }
    });

    // The phone this account is signed in on: where to send its notices, and in which language.
    // Sent again whenever the app starts or its language changes; forgotten on signing out.
    app.post('/api/store/device', payLimit, auth, async (req, res) => {
      try {
        if (!tokenOk(req.body.token)) return fail(res, 400, 'This phone could not be set up for notices');
        await rememberPhone(req.uid, req.body.token, req.body.lang);
        res.json({ ok: true });
      } catch (e) { oops(res, 'device', e); }
    });
    app.post('/api/store/device/forget', payLimit, auth, async (req, res) => {
      try {
        if (tokenOk(req.body.token)) await forgetPhone(req.uid, req.body.token);
        res.json({ ok: true });
      } catch (e) { oops(res, 'device forget', e); }
    });

    // ?category=&q=&sort=new|price_asc|price_desc&page=0 - 24 to a page
    app.get('/api/store/products', readLimit, auth, async (req, res) => {
      try {
        if (catalogueDirty) catalogueDue();   // (the server has started, or the goods changed: the phones' copy goes out again)
        const category = fold(clip(req.query.category, 40)), terms = fold(clip(req.query.q, 80)).split(' ').filter(Boolean).slice(0, 6);
        let list = (await allProducts()).filter((p) => p.active !== false);
        if (category) list = list.filter((p) => fold(p.category) === category);
        if (terms.length) list = list.filter((p) => { const hay = p.searchFold || fold(p.title); return terms.every((t) => hay.includes(t)); });
        const sort = String(req.query.sort || 'new');
        list = list.slice().sort(sort === 'price_asc' ? (a, b) => a.priceKobo - b.priceKobo : sort === 'price_desc' ? (a, b) => b.priceKobo - a.priceKobo : (a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        const page = Math.max(0, Math.floor(Number(req.query.page)) || 0), size = 24;
        res.json({ products: list.slice(page * size, page * size + size).map(productView), total: list.length, page, more: (page + 1) * size < list.length });
      } catch (e) { oops(res, 'products', e); }
    });

    app.get('/api/store/products/:id', readLimit, auth, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'This product is not available');
        const snap = await db.doc(`store_products/${req.params.id}`).get();
        if (!snap.exists || snap.data().active === false) return fail(res, 404, 'This product is not available');
        const [wait, saved] = await Promise.all([db.doc(`store_stock_waits/${waitId(req.params.id, req.uid)}`).get(), db.doc(`store_saved/${req.uid}`).get()]);
        res.json({ product: productView(Object.assign({ id: snap.id }, snap.data())), waiting: wait.exists, saved: saved.exists && Array.isArray(saved.data().ids) && saved.data().ids.includes(req.params.id) });
      } catch (e) { oops(res, 'product', e); }
    });

    // "TELL ME WHEN IT IS BACK" (21 Dec 2026): a buyer of a sold-out product asks to be told; the sweep tells them once
    // it can be bought again, and forgets the ask. The company sees how many are waiting for each product.
    // AN ACCOUNT BEING DELETED keeps nothing new at the shop: between the shop's part of a deletion and the sign-in being
    // removed, the app may still be open - what it saved then would outlive the person (the shop's part has already run)
    async function leaving(uid) {
      const me = await buyerRef(uid).get();
      return me.exists ? deletingNow(me.data()) : (await goneRef(uid).get()).exists;
    }
    const LEAVING = 'Your account is being deleted, so this cannot be done now';
    app.post('/api/store/products/:id/wait', payLimit, auth, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'This product is not available');
        if (req.body.on !== false && await leaving(req.uid)) return fail(res, 409, LEAVING);
        const ref = db.doc(`store_stock_waits/${waitId(req.params.id, req.uid)}`);
        if (req.body.on === false) { await ref.delete(); return res.json({ waiting: false }); }
        const snap = await db.doc(`store_products/${req.params.id}`).get();
        if (!snap.exists || snap.data().active === false) return fail(res, 404, 'This product is not available');
        const mine = await db.collection('store_stock_waits').where('uid', '==', req.uid).limit(MAX_WAITS + 1).get();
        if (mine.size >= MAX_WAITS && !mine.docs.some((d) => d.id === ref.id)) return fail(res, 400, 'You are already waiting for too many products. Let go of one first.');
        await ref.set({ uid: req.uid, productId: req.params.id, at: nowMs() });
        res.json({ waiting: true });
      } catch (e) { oops(res, 'wait', e); }
    });

    // SAVED FOR LATER (21 Dec 2026): products a buyer keeps aside without putting them in the basket - one short list each
    app.get('/api/store/saved', readLimit, auth, async (req, res) => {
      try {
        const snap = await db.doc(`store_saved/${req.uid}`).get(), ids = snap.exists && Array.isArray(snap.data().ids) ? snap.data().ids : [];
        const all = new Map((await allProducts()).map((p) => [p.id, p]));
        res.json({ products: ids.map((id) => all.get(id)).filter((p) => p && p.active !== false).map(productView) });
      } catch (e) { oops(res, 'saved', e); }
    });
    app.post('/api/store/saved', payLimit, auth, async (req, res) => {
      try {
        const id = String(req.body.productId || '');
        if (!idOk(id)) return fail(res, 404, 'This product is not available');
        if (req.body.on !== false && await leaving(req.uid)) return fail(res, 409, LEAVING);
        const ref = db.doc(`store_saved/${req.uid}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref), ids = (snap.exists && Array.isArray(snap.data().ids) ? snap.data().ids : []).filter((x) => x !== id);
          if (req.body.on !== false) { if (ids.length >= MAX_SAVED) return 'full'; ids.unshift(id); }
          tx.set(ref, { ids, updatedAt: nowMs() });
          return '';
        });
        if (out === 'full') return fail(res, 400, 'Your saved list is full. Remove one first.');
        res.json({ saved: req.body.on !== false });
      } catch (e) { oops(res, 'save', e); }
    });

    // For the SALOG app's marketplace: a few of the shop's goods to show in a row there - the newest
    // twelve that can be bought right now. Nothing at all unless the company has switched the row on
    // (and the shop is open). The row opens the shop inside Salog.
    app.get('/api/store/shelf', readLimit, auth, async (req, res) => {
      try {
        const settings = await getStoreSettings();
        if (!settings.salog.showShelf || !settings.open) return res.json({ show: false, storeName: settings.storeName, products: [] });
        const list = (await allProducts()).filter((p) => p.active !== false && (Number(p.stock) || 0) >= minQtyOf(p) && wholeKobo(p.priceKobo) > 0)
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 12);
        res.json({ show: list.length > 0, storeName: settings.storeName, products: list.map(productView) });
      } catch (e) { oops(res, 'shelf', e); }
    });

    // Goods for this buyer: what they buy again, and what else they are likely to want (see "goods for this buyer").
    app.get('/api/store/for-you', readLimit, auth, async (req, res) => {
      try { res.json(await forYou(req.uid)); } catch (e) { oops(res, 'for you', e); }
    });

    // What this basket costs, delivered that way. Changes nothing.
    app.post('/api/store/quote', readLimit, auth, async (req, res) => {
      try {
        const settings = await getStoreSettings();
        const q = await withCoupon(await priceBasket(req.body.items, req.body.delivery, settings), req.body.coupon, req.uid);
        // A closed shop SAYS it is closed, and then gives the company's own note. The note alone was
        // what used to be sent: on 11 December 2026 a note that read "Salog" was all a buyer saw
        // under their total, with nothing to say what it meant or what to do.
        if (!settings.open) q.problems.unshift('The shop is not taking orders right now.', ...(settings.closedNote ? [settings.closedNote] : []));
        res.json(answer(res, q));
      } catch (e) { oops(res, 'quote', e); }
    });

    // Makes the order (AWAITING_PAYMENT) and starts its payment. `expectTotalKobo` is what the buyer was
    // last shown: if it is no longer the price, nothing is made and the new price is sent back instead.
    app.post('/api/store/checkout', payLimit, auth, async (req, res) => {
      try {
        if (!req.email) return fail(res, 400, 'Your account needs an e-mail address to pay');
        const settings = await getStoreSettings(true);
        if (!settings.open) {
          const closed = 'The shop is not taking orders right now.';
          return deps.fail(res, 400, talk.say(closed, langIn(res)) + (settings.closedNote ? ' ' + settings.closedNote : ''));   // the note is the company's own words: as written
        }
        const buyerName = textOf(req.body.name, 80), buyerPhone = clip(req.body.phone, 20).replace(/[^0-9+]/g, '');
        if (!isName(buyerName)) return fail(res, 400, 'Write your name');
        if (!mobileOf(buyerPhone)) return fail(res, 400, 'Write a mobile number we can reach you on, like 08031234567 (outside Nigeria, with its country code: +44 7700 900123)');
        const q = await withCoupon(await priceBasket(req.body.items, req.body.delivery, settings), req.body.coupon, req.uid);
        if (q.problems.length) return res.status(400).json(answer(res, { error: q.problems[0], message: q.problems[0], quote: q }));
        // a code that cannot be used is said, not quietly dropped: the buyer takes it off, or pays what the order really comes to knowingly
        if (q.couponProblem) return res.status(400).json(answer(res, { error: q.couponProblem, message: q.couponProblem, quote: q }));
        // (a code that would take the whole of an order off: there is then nothing to pay and no payment to make - that is a gift, and is made at the counter)
        if (!(q.totalKobo > 0)) return fail(res, 400, 'This order comes to nothing with that discount code. Contact the shop.');
        if (req.body.expectTotalKobo !== undefined && wholeKobo(req.body.expectTotalKobo) !== q.totalKobo) {
          return res.status(409).json(answer(res, { error: 'The price has changed. Check the new total.', message: 'The price has changed. Check the new total.', quote: q }));
        }
        const id = newOrderId();
        const at = nowMs(), onCredit = req.body.pay === 'CREDIT';
        // PAY WHEN COLLECTING (21 Dec 2026): offered only for collection, and only when the company has switched it on
        const payLater = req.body.pay === 'AT_PICKUP';
        if (payLater && !settings.pickup.payLater) return fail(res, 400, 'Paying when you collect is not offered. Pay in the app.');
        if (payLater && (q.delivery || {}).method !== 'PICKUP') return fail(res, 400, 'Paying when you collect is only for orders you collect from the shop');
        // THE SAME PRESS, SENT AGAIN. The app gives each try at checkout a `key` (16-64 hex) and keeps it until the order
        // is made. When an answer is lost on the way back - a phone that loses its signal, a server waking from sleep
        // longer than the app waits - the buyer presses again with the same key, and gets the order already made, not a
        // second one: no second debt on credit, no goods taken twice. (Before 17 December 2026 there was no key.)
        const key = /^[0-9a-f]{16,64}$/i.test(String(req.body.key || '')) ? String(req.body.key).toLowerCase() : '';
        const claim = key ? db.doc(`store_checkout_keys/${crypto.createHash('sha256').update(req.uid + ':' + key).digest('hex')}`) : null;
        if (claim) {
          const was = await db.runTransaction(async (tx) => {
            const c = await tx.get(claim);
            if (c.exists) {
              // a try that died half-way (the server stopped) leaves a claim with no order: after a minute it is taken again
              const had = c.data(), o = had.orderId ? await tx.get(db.doc(`store_orders/${had.orderId}`)) : null;
              if ((o && o.exists) || at - (had.at || 0) <= 60000) return had.orderId || '';
            }
            tx.set(claim, { uid: req.uid, orderId: id, at });
            return null;
          });
          if (was !== null) {
            const o = was ? await db.doc(`store_orders/${was}`).get() : null;
            if (!o || !o.exists || o.data().buyerId !== req.uid) return fail(res, 409, 'Your order is still being made. Look in your orders in a moment.');
            const v = o.data();
            if (v.pay === 'CREDIT') return res.json({ orderId: was, reference: '', authorizationUrl: '', accessCode: '', totalKobo: v.totalKobo, onCredit: true, again: true });
            if (v.payAtPickup) return res.json({ orderId: was, reference: '', authorizationUrl: '', accessCode: '', totalKobo: v.totalKobo, payAtPickup: true, again: true });
            if (v.status !== 'AWAITING_PAYMENT' || !v.payUrl) return fail(res, 409, v.status === 'AWAITING_PAYMENT' ? 'Your order is still being made. Look in your orders in a moment.' : 'This order has already been made. Look in your orders.');
            return res.json({ orderId: was, reference: was, authorizationUrl: v.payUrl, accessCode: '', totalKobo: v.totalKobo, again: true });
          }
        }
        // a try that ends without an order lets go of its key, so that pressing again makes one
        const letGo = () => (claim ? claim.delete().catch((e) => log.error('store: checkout key', e.message)) : null);
        const mine = await buyerRef(req.uid).get();
        const trader = mine.exists ? mine.data() : {};
        const order = {
          buyerId: req.uid, buyerEmail: req.email, buyerName, buyerPhone: mobileOf(buyerPhone) || buyerPhone, shopName: clip(trader.shopName, 80), market: clip(trader.market, 80),
          items: q.lines.map((l) => ({ productId: l.productId, title: l.title, image: l.image, unitPriceKobo: l.unitPriceKobo, qty: l.qty, lineKobo: l.lineKobo, unit: l.unit, unitSize: l.unitSize })),
          subtotalKobo: q.subtotalKobo, deliveryKobo: q.deliveryKobo, totalKobo: q.totalKobo, delivery: q.delivery, discountKobo: q.discountKobo, coupon: q.coupon,
          status: 'AWAITING_PAYMENT', createdAt: at, updatedAt: at, payBy: at + settings.payWindowHours * 3600000,
          // how much of the total is VAT (0 while the company does not charge it) and at what rate - fixed now, whatever the settings say later
          // (VAT, if charged, is inside what is actually paid: it comes down with a discount)
          vatKobo: q.discountKobo > 0 && q.subtotalKobo + q.deliveryKobo > 0 ? Math.round(vatIn(q, settings) * q.totalKobo / (q.subtotalKobo + q.deliveryKobo)) : vatIn(q, settings), vatBp: settings.tax.vatEnabled ? settings.tax.vatBp : 0,
          timeline: [{ status: 'AWAITING_PAYMENT', text: 'Order made', at }],
        };
        await fillWho(req.uid, buyerName, mobileOf(buyerPhone), req.email);
        if (onCredit) {
          // ON CREDIT: nothing is paid now. The order is accepted at once - its goods leave stock and
          // its total is added to what the trader owes, all in one transaction, and only if the company
          // has allowed this trader credit, the total fits in what is left of their limit, and they
          // have no order whose day to pay has passed.
          if (!settings.credit.enabled) { await letGo(); return fail(res, 400, 'Buying on credit is not available right now'); }
          await accountHeal(req.uid);
          if ((await overdueOrders(req.uid)).length) { await letGo(); return fail(res, 400, 'You have an order whose payment is overdue. Pay for it before taking more on credit.'); }
          const out = await db.runTransaction(async (tx) => {
            const bSnap = await tx.get(buyerRef(req.uid));
            const b = bSnap.exists ? bSnap.data() : {};
            const refs = order.items.map((it) => db.doc(`store_products/${it.productId}`));
            const snaps = [];
            for (const r of refs) snaps.push(await tx.get(r));
            if (deletingNow(b)) return 'Your account is being deleted, so it cannot buy on credit now. Try again later if you keep the account.';
            if (creditStateOf(b) !== 'APPROVED') return 'You have not been allowed to buy on credit';
            const limit = Math.max(0, wholeKobo(b.creditLimitKobo) || 0), owed = owedOf(b);
            if (owed + order.totalKobo > limit) return `This order is more than the credit you have left (${Math.floor(Math.max(0, limit - owed) / 100)} naira)`;
            if (snaps.some((s, i) => !s.exists || s.data().active === false || Math.max(0, Number(s.data().stock) || 0) < order.items[i].qty)) return 'Something in your basket has just sold out. Check your basket.';
            const days = Math.min(90, Math.max(1, Math.floor(Number(b.creditTermDays)) || 7));
            snaps.forEach((s, i) => tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) - order.items[i].qty, updatedAt: at }));
            logMoves(tx, order.items, snaps, 'SOLD', -1, id, '');
            tx.set(db.doc(`store_orders/${id}`), Object.assign({}, order, { status: 'PAID', pay: 'CREDIT', creditState: 'OWED', creditDueAt: at + days * 86400000, creditTermDays: days, creditPaidKobo: 0, creditPayments: [], stockTaken: true, payBy: 0,
              timeline: [{ status: 'PAID', text: `Order accepted on credit. To be paid within ${days} days.`, at }] }));
            tx.update(buyerRef(req.uid), Object.assign({ owedKobo: owed + order.totalKobo, updatedAt: at }, b.deleting ? { deleting: null } : {}));   // (a deletion that was abandoned a day ago is over)
            return '';
          });
          if (out) { await letGo(); return fail(res, 400, out); }
          forgetProducts();
          await numberQuietly(id);
          await tellCompany(id);
          return res.json({ orderId: id, reference: '', authorizationUrl: '', accessCode: '', totalKobo: q.totalKobo, onCredit: true });
        }
        if (payLater) {
          // held for the buyer to come and pay at the counter (paid-by-hand); it ends by itself if they do not come in time
          await db.doc(`store_orders/${id}`).set(Object.assign({}, order, { payAtPickup: true, payBy: at + settings.pickup.holdHours * 3600000,
            timeline: [{ status: 'AWAITING_PAYMENT', text: `Order made: to be paid at the shop when collected, within ${settings.pickup.holdHours} hours`, at }] }));
          await tellCompany(id);
          return res.json({ orderId: id, reference: '', authorizationUrl: '', accessCode: '', totalKobo: q.totalKobo, payAtPickup: true });
        }
        // the order is written BEFORE Paystack is asked: a payment must never arrive for something not on record
        await db.doc(`store_orders/${id}`).set(order);
        const init = await paystack('POST', '/transaction/initialize', { email: req.email, amount: q.totalKobo, currency: 'NGN', reference: id, callback_url: backTo(req, res), metadata: { buyerId: req.uid, store: true, items: order.items.length } });
        if (!init.ok) {
          await db.doc(`store_orders/${id}`).update({ status: 'CANCELLED', updatedAt: nowMs(), timeline: step(order, 'CANCELLED', 'Payment could not be started') }).catch(() => {});
          await letGo();
          return fail(res, 502, 'Payment could not be started. Please try again.');
        }
        // kept with the order, for "Pay" on the order's own page (see orderView). If it cannot be written the order still stands.
        await db.doc(`store_orders/${id}`).update({ payUrl: String(init.json.data.authorization_url || '') }).catch((e) => log.error('store: pay url', id, e.message));
        res.json({ orderId: id, reference: id, authorizationUrl: init.json.data.authorization_url, accessCode: init.json.data.access_code || '', totalKobo: q.totalKobo });
      } catch (e) { oops(res, 'checkout', e); }
    });

    // my orders, the newest first
    // EVERYTHING THE SHOP KEEPS ABOUT ONE PERSON, as one file they can keep (the right to see one's own data): their
    // record (who they are, their credit, what they changed), the credit terms they accepted, every order, payment,
    // receipt for a debt payment, return and complaint (with what was written in it), what they saved or asked to be told
    // about, and what they were told. Nothing of the company's own (who of its staff did what, notes kept for itself),
    // nobody else's, and no secret (no phone's push token).
    async function myData(uid) {
      const pick = (o, keys) => keys.reduce((a, k) => { if (o[k] !== undefined && o[k] !== null && o[k] !== '') a[k] = o[k]; return a; }, {});
      const snap = await buyerRef(uid).get(), B = snap.exists ? snap.data() : {};
      const all = async (col, field) => {
        const out = []; let last = null;
        for (let i = 0; i < 20; i++) {
          let q = db.collection(col).where(field, '==', uid).orderBy('__name__').limit(500);
          if (last) q = q.startAfter(last);
          const docs = (await q.get()).docs;
          out.push(...docs);
          if (docs.length < 500) break;
          last = docs[docs.length - 1];
        }
        return out;
      };
      const [orders, pays, rcpts, rets, tickets, msgs, notices, waits, saved] = await Promise.all([
        all('store_orders', 'buyerId'), all('store_payments', 'buyerId'), all('store_debt_receipts', 'buyerId'), all('store_returns', 'buyerId'),
        all('store_tickets', 'buyerId'), all('store_ticket_messages', 'buyerId'), all('store_notices', 'uid'), all('store_stock_waits', 'uid'), db.doc(`store_saved/${uid}`).get()]);
      const terms = B.creditTermsVersion ? await db.doc(`store_credit_terms/${B.creditTermsVersion}`).get() : null;
      // the country they live in, as the shop reads it (from the account's own details: GET /api/store/me)
      let lives = '';
      try { const p = await db.doc(`users/${uid}/private/profile`).get(); if (p.exists) lives = countryCode(p.data().country); } catch (e) { /* not known */ }
      const byTicket = new Map();
      msgs.forEach((d) => { const m = d.data(); if (!byTicket.has(m.ticketId)) byTicket.set(m.ticketId, []); byTicket.get(m.ticketId).push({ from: m.from === 'BUYER' ? 'YOU' : 'SHOP', text: m.text || '', at: m.at || 0 }); });
      return {
        about: 'Everything Salog Store keeps about you, made on request. Amounts are in kobo (100 kobo = 1 naira).',
        madeAt: new Date(nowMs()).toISOString(),
        account: Object.assign({ id: uid }, pick(B, ['name', 'shopName', 'market', 'state', 'address', 'phone', 'otherPhones', 'email', 'createdAt', 'updatedAt', 'creditState', 'creditLimitKobo', 'creditTermDays',
          'owedKobo', 'creditMessage', 'creditRequestedAt', 'creditDecidedAt', 'creditTermsVersion', 'creditTermsAt', 'profileWas', 'joined']), lives ? { country: lives, countryName: countryName(lives) } : {}),
        creditTermsAccepted: terms && terms.exists ? { version: B.creditTermsVersion, acceptedAt: B.creditTermsAt || 0, text: terms.data().text || '' } : null,
        orders: orders.map((d) => orderView(d.id, d.data())).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)),
        payments: pays.map((d) => Object.assign({ id: d.id }, pick(d.data(), ['orderId', 'amountKobo', 'appliedKobo', 'method', 'by', 'at', 'reference']))),
        debtPaymentReceipts: rcpts.map((d) => Object.assign({ id: d.id }, pick(d.data(), ['no', 'at', 'amountKobo', 'afterKobo', 'method', 'by']))),
        returns: rets.map((d) => Object.assign({ id: d.id }, pick(d.data(), ['orderId', 'status', 'reason', 'note', 'createdAt', 'amountKobo', 'items']))),
        complaints: tickets.map((d) => Object.assign({ id: d.id }, pick(d.data(), ['number', 'kind', 'category', 'subject', 'orderId', 'status', 'createdAt', 'resolution', 'outcome']), { messages: (byTicket.get(d.id) || []).sort((a, c) => a.at - c.at) })),
        savedForLater: snap.exists || saved.exists ? (saved.exists && Array.isArray(saved.data().ids) ? saved.data().ids : []) : [],
        askedToBeToldWhenBack: waits.map((d) => d.data().productId),
        noticesSent: notices.map((d) => ({ kind: d.data().kind, text: d.data().en || '', at: d.data().at || 0 })).sort((a, c) => c.at - a.at),
      };
    }
    app.get('/api/store/my-data', payLimit, auth, async (req, res) => {
      try {
        res.set('Content-Disposition', 'attachment; filename="salog-store-my-data.json"');
        res.json(await myData(req.uid));
      } catch (e) { oops(res, 'my data', e); }
    });
    app.get('/api/store/orders', readLimit, auth, async (req, res) => {
      try { res.json({ orders: (await listInOrder('store_orders', 'buyerId', req.uid, 'createdAt', 'desc', 50, 200)).map((d) => orderView(d.id, d.data())) }); } catch (e) { oops(res, 'orders', e); }
    });
    // EVERY order this buyer still owes on credit, however old - the "Pay what I owe" page (the list above is the last 50
    // orders, and an old debt could fall off its end): the one due first at the top.
    // (in the order a payment towards all of it pays them: see spread)
    async function owedList(uid) {
      const snap = await db.collection('store_orders').where('buyerId', '==', uid).where('creditState', '==', 'OWED').limit(300).get();
      return snap.docs.filter((d) => owesOn(d.data())).map((d) => ({ id: d.id, o: d.data() })).sort(dueOrder);
    }
    app.get('/api/store/owed', readLimit, auth, async (req, res) => {
      try {
        const owed = await owedList(req.uid), total = owed.reduce((t, x) => t + remainingOf(x.o), 0);
        res.json({ orders: owed.map((x) => orderView(x.id, x.o)), owedKobo: total, minPartKobo: Math.min(total, (await getStoreSettings()).credit.minPartKobo) });
      } catch (e) { oops(res, 'owed', e); }
    });
    // "Pay what I owe": starts ONE payment towards everything owed - all of it, or { amountKobo } of it. Nothing is counted
    // here: it is spread over the orders when the payment arrives (onDebtPaid), by what is owed then.
    app.post('/api/store/owed/pay', payLimit, auth, async (req, res) => {
      try {
        if (!req.email) return fail(res, 400, 'Your account needs an e-mail address to pay');
        const owed = await owedList(req.uid), total = owed.reduce((t, x) => t + remainingOf(x.o), 0);
        if (!(total > 0)) return fail(res, 400, 'You owe nothing');
        const whole = req.body.amountKobo === undefined || req.body.amountKobo === null || req.body.amountKobo === '';
        const amount = whole ? total : wholeKobo(req.body.amountKobo);
        if (!(amount > 0)) return fail(res, 400, 'Write how much you are paying');
        if (amount > total) return fail(res, 400, `You owe ${naira(total)}. Pay that or less.`);
        const least = Math.min(total, (await getStoreSettings()).credit.minPartKobo);
        if (amount < least) return fail(res, 400, `Pay at least ${naira(least)} at a time, or all you owe`);
        if (spread(owed, amount).left > 0) return fail(res, 400, `Some of your orders have been paid in many parts. Pay ${naira(total)}, all you owe, at once.`);
        const reference = `STO-DEBT-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
        // whose it is, written BEFORE Paystack is asked: the payment is spread over this trader's debts and no one else's
        await db.doc(`store_debt_starts/${reference}`).set({ buyerId: req.uid, amountKobo: amount, at: nowMs() });
        const init = await paystack('POST', '/transaction/initialize', { email: req.email, amount, currency: 'NGN', reference, callback_url: backTo(req, res), metadata: { buyerId: req.uid, store: true, debt: true } });
        if (!init.ok) return fail(res, 502, 'Payment could not be started. Please try again.');
        res.json({ reference, authorizationUrl: init.json.data.authorization_url, accessCode: init.json.data.access_code || '', totalKobo: amount, owedKobo: total });
      } catch (e) { oops(res, 'owed pay', e); }
    });
    // "I have paid": asks Paystack about the payment named, and answers how it was spread - { paid, parts, returnKobo }
    app.post('/api/store/owed/verify', payLimit, auth, async (req, res) => {
      try {
        const ref = String((req.body && req.body.reference) || '');
        if (!DEBT.test(ref)) return fail(res, 404, 'Payment not found');
        const start = await db.doc(`store_debt_starts/${ref}`).get();
        if (!start.exists || start.data().buyerId !== req.uid) return fail(res, 404, 'Payment not found');
        let rec = await db.doc(`store_payments/${ref}`).get();
        if (!rec.exists) {
          const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(ref)}`);
          if (v.ok && v.json.data && v.json.data.status === 'success' && v.json.data.reference === ref) { await onPaid(v.json.data); rec = await db.doc(`store_payments/${ref}`).get(); }
        }
        const r = rec.exists ? rec.data() : null;
        const receipt = r ? await db.doc(`store_debt_receipts/${ref}`).get() : null;
        res.json({ paid: !!r, amountKobo: r ? r.amountKobo || 0 : 0, parts: r && Array.isArray(r.parts) ? r.parts : [], returnKobo: r ? (r.returnKobo || 0) + (r.returnedKobo || 0) : 0, receiptId: receipt && receipt.exists ? ref : '' });
      } catch (e) { oops(res, 'owed verify', e); }
    });
    // MY RECEIPTS of payments towards everything owed, newest first; and one of them as its paper
    app.get('/api/store/debt-receipts', readLimit, auth, async (req, res) => {
      try {
        const snap = await db.collection('store_debt_receipts').where('buyerId', '==', req.uid).limit(300).get();
        res.json({ receipts: snap.docs.map((d) => ({ id: d.id, number: d.data().no || '', at: d.data().at || 0, amountKobo: d.data().amountKobo || 0, afterKobo: d.data().afterKobo || 0, by: d.data().by === 'HAND' ? 'HAND' : 'PAYSTACK' })).sort((a, b) => b.at - a.at) });
      } catch (e) { oops(res, 'debt receipts', e); }
    });
    app.get('/api/store/debt-receipts/:id', readLimit, auth, async (req, res) => {
      try {
        if (!DEBT.test(String(req.params.id))) return fail(res, 404, 'Receipt not found');
        let snap = await db.doc(`store_debt_receipts/${req.params.id}`).get();
        if (!snap.exists || snap.data().buyerId !== req.uid) return fail(res, 404, 'Receipt not found');
        const r = snap.data().no ? snap.data() : ((await numberDebtReceipt(req.params.id).catch(() => null)) || snap.data());
        res.json({ receipt: debtPaperOf(req.params.id, r, await getStoreSettings()) });
      } catch (e) { oops(res, 'owed verify', e); }
    });
    const myOrder = async (req) => {
      if (!idOk(req.params.id)) return null;
      const snap = await db.doc(`store_orders/${req.params.id}`).get();
      return snap.exists && snap.data().buyerId === req.uid ? snap : null;   // someone else's order is, to me, no order
    };
    app.get('/api/store/orders/:id', readLimit, auth, async (req, res) => {
      try { const s = await myOrder(req); if (!s) return fail(res, 404, 'Order not found'); res.json({ order: orderView(s.id, s.data()) }); } catch (e) { oops(res, 'order', e); }
    });
    // "I have paid": the app asks on coming back from the payment page, in case Paystack's own word has not arrived yet
    app.post('/api/store/orders/:id/verify', payLimit, auth, async (req, res) => {
      try {
        let s = await myOrder(req);
        if (!s) return fail(res, 404, 'Order not found');
        if (s.data().status === 'AWAITING_PAYMENT' && !s.data().payAtPickup) {   // (one to be paid at the shop was never sent to Paystack)
          const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(s.id)}`);
          if (v.ok && v.json.data && v.json.data.status === 'success') { await onPaid(v.json.data); s = await myOrder(req); }
        } else if (s.data().creditState === 'OWED') {
          // paying off an order taken on credit: the app says under which name it paid (from /repay)
          const m = REPAY.exec(String((req.body && req.body.reference) || ''));
          if (m && m[1] === s.id) {
            const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(m[0])}`);
            if (v.ok && v.json.data && v.json.data.status === 'success' && v.json.data.reference === m[0]) { await onPaid(v.json.data); s = await myOrder(req); }
          }
        }
        res.json({ order: orderView(s.id, s.data()) });
      } catch (e) { oops(res, 'verify', e); }
    });
    // the buyer changes their mind before paying
    app.post('/api/store/orders/:id/cancel', payLimit, auth, async (req, res) => {
      try {
        const s = await myOrder(req);
        if (!s) return fail(res, 404, 'Order not found');
        const done = await db.runTransaction(async (tx) => {
          const snap = await tx.get(s.ref || db.doc(`store_orders/${s.id}`));
          if (!snap.exists) return false;
          const o = snap.data();
          // taken on credit, nothing paid on it yet, and the shop has not begun to prepare it: the
          // trader may still change their mind - the goods go back into stock and the debt is taken off
          if (o.pay === 'CREDIT' && o.status === 'PAID' && o.creditState === 'OWED' && paidOf(o) === 0) {
            const bSnap = await tx.get(buyerRef(req.uid));
            const items = Array.isArray(o.items) ? o.items : [];
            const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
            const snaps = [];
            for (const r of refs) snaps.push(await tx.get(r));
            if (o.stockTaken) snaps.forEach((p, i) => { if (p.exists) tx.update(refs[i], { stock: Math.max(0, Number(p.data().stock) || 0) + items[i].qty, updatedAt: nowMs() }); });
            if (o.stockTaken) logMoves(tx, items, snaps, 'CANCELLED', 1, s.id, '');
            if (bSnap.exists) tx.update(buyerRef(req.uid), { owedKobo: Math.max(0, owedOf(bSnap.data()) - o.totalKobo), updatedAt: nowMs() });
            tx.update(db.doc(`store_orders/${s.id}`), { status: 'CANCELLED', creditState: 'VOID', stockTaken: false, updatedAt: nowMs(), timeline: step(o, 'CANCELLED', 'Cancelled by you. Nothing is owed for it.') });
            return true;
          }
          // PAID FOR, AND NOBODY HAS BEGUN ON IT: the buyer may change their mind. The goods go back
          // on the shelf and the money goes back the way it came - exactly what the company's own
          // cancel does. Once the company has started preparing it (PROCESSING) the buyer has to ask.
          if (o.pay !== 'CREDIT' && o.status === 'PAID') {
            // paid to the company itself: there is nothing in Paystack to send back, and only the
            // company can return what it received - so it is the company that cancels this one
            if (o.paidBy === 'HAND') return 'hand';
            if (o.stockTaken) {
              const items = Array.isArray(o.items) ? o.items : [];
              const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
              const snaps = [];
              for (const r of refs) snaps.push(await tx.get(r));
              snaps.forEach((p, i) => { if (p.exists) tx.update(refs[i], { stock: Math.max(0, Number(p.data().stock) || 0) + items[i].qty, updatedAt: nowMs() }); });
              logMoves(tx, items, snaps, 'CANCELLED', 1, s.id, '');
            }
            tx.update(db.doc(`store_orders/${s.id}`), { status: 'REFUND_PENDING', stockTaken: false, updatedAt: nowMs(),
              refund: { reason: 'cancelled_by_buyer', state: '', reference: '', attempts: 0, askedAt: 0 }, timeline: step(o, 'REFUND_PENDING', 'Cancelled by you. Your money is being returned.') });
            return 'refund';
          }
          if (o.status !== 'AWAITING_PAYMENT') return false;
          tx.update(db.doc(`store_orders/${s.id}`), { status: 'CANCELLED', updatedAt: nowMs(), timeline: step(o, 'CANCELLED', 'Cancelled by you') });
          return true;
        });
        forgetProducts();
        if (done === 'hand') return fail(res, 400, 'This order was paid to the shop directly. Contact the shop to cancel it.');
        if (!done) return fail(res, 400, 'This order can no longer be cancelled here. Contact us for help.');
        if (done === 'refund') await requestRefund(s.id).catch((e) => log.error('store: buyer cancel refund', s.id, e.message));   // not asked now: the sweep asks
        await cancelNoteQuietly(s.id);
        res.json({ ok: true, refunding: done === 'refund' });
      } catch (e) { oops(res, 'cancel', e); }
    });
    // Starts a payment towards an order taken on credit: { amountKobo } - a part of what is left, or,
    // with no amount, all of it. Nothing is counted here; it is counted when the payment arrives.
    app.post('/api/store/orders/:id/repay', payLimit, auth, async (req, res) => {
      try {
        if (!req.email) return fail(res, 400, 'Your account needs an e-mail address to pay');
        const s = await myOrder(req);
        if (!s) return fail(res, 404, 'Order not found');
        const o = s.data();
        if (o.pay !== 'CREDIT' || o.creditState !== 'OWED') return fail(res, 400, 'There is nothing to pay on this order');
        const left = remainingOf(o);
        const amount = req.body.amountKobo === undefined || req.body.amountKobo === null || req.body.amountKobo === '' ? left : wholeKobo(req.body.amountKobo);
        if (!(amount > 0)) return fail(res, 400, 'Write how much you are paying');
        if (amount > left) return fail(res, 400, `Only ${naira(left)} is left to pay on this order`);
        const least = (await getStoreSettings()).credit.minPartKobo;
        if (amount < left && amount < least) return fail(res, 400, `Pay at least ${naira(least)} at a time, or all that is left`);
        if (amount < left && (Array.isArray(o.creditPayments) ? o.creditPayments.length : 0) >= MAX_PAYMENTS - 1) return fail(res, 400, `This order has been paid in many parts. Pay the ${naira(left)} that is left at once.`);
        const reference = `${s.id}-R${crypto.randomBytes(4).toString('hex')}`;
        const init = await paystack('POST', '/transaction/initialize', { email: req.email, amount, currency: 'NGN', reference, callback_url: backTo(req, res), metadata: { buyerId: req.uid, store: true, repay: s.id } });
        if (!init.ok) return fail(res, 502, 'Payment could not be started. Please try again.');
        res.json({ orderId: s.id, reference, authorizationUrl: init.json.data.authorization_url, accessCode: init.json.data.access_code || '', totalKobo: amount, remainingKobo: left });
      } catch (e) { oops(res, 'repay', e); }
    });

    // ---- the trader's own details, and credit
    app.get('/api/store/me', readLimit, auth, async (req, res) => {
      try {
        await accountHeal(req.uid);
        const snap = await buyerRef(req.uid).get();
        const v = buyerView(snap.exists ? snap.data() : {});
        // no number given to the shop yet: the one given when the account was made (users/{uid}/private/profile), so that
        // the app fills it in - it is the shop's only once the buyer saves it (PUT /api/store/me, at checkout or in the profile)
        let own = {};
        try { const p = await db.doc(`users/${req.uid}/private/profile`).get(); if (p.exists) own = p.data() || {}; } catch (e) { /* none to offer */ }
        if (!v.profile.phone) v.profile.phone = mobileOf(own.phone);
        // the country the person lives in (chosen at sign-up; for an account from before, its number's): the app starts
        // delivery there - abroad, when it is not Nigeria and the company delivers to it
        v.country = countryCode(own.country) || countryOfPhone(v.profile.phone) || countryOfPhone(mobileOf(own.phone)) || 'NG';
        // ...and the same for the person's name: the one on their Salog account, offered, theirs to keep or change
        if (!v.profile.name) { try { const u = await db.doc(`users/${req.uid}`).get(); if (u.exists) v.profile.name = clip(u.data().fullName || u.data().displayName || '', 80); } catch (e) { /* none to offer */ } }
        // admin / alerts: for the company's own people, whether this account is told about new orders (see tellCompany)
        const admin = req.isAdmin === true && (typeof deps.isStoreOwner === 'function' ? deps.isStoreOwner(req) : true);   // (one of the shop's owners: STORE_OWNER_EMAILS)
        // whether the shop has the trader's details itself (what is offered above is only offered): the app asks for them until it has
        const kept = snap.exists ? snap.data() : {};
        // (the account's email as it is now - changed in Salog since? - kept on the record the company searches; never on one being deleted)
        if (snap.exists && req.email && kept.email !== req.email && !deletingNow(kept) && !kept.offline) await buyerRef(req.uid).update({ email: req.email }).catch(() => {});
        v.detailsSaved = !!(kept.shopName && kept.phone && String(kept.name || '').trim());
        // ...and whether they are waiting for the shop to join their shop record to this account (the number they gave is on it)
        v.joinAsked = !!(kept.joinAsk && kept.joinAsk.shopUid && !kept.joinedTo);
        res.json(Object.assign(v, { creditOffered: (await getStoreSettings()).credit.enabled, overdue: v.credit.owedKobo > 0 ? (await overdueOrders(req.uid)).length : 0,
          admin, alerts: admin ? (await db.doc(`store_alerts/${req.uid}`).get()).exists : false }));
      } catch (e) { oops(res, 'me', e); }
    });
    // MAYBE THE SAME PERSON (a customer of the shop who opened the app under ANOTHER number - so nothing above stopped them):
    // the app account whose name and shop name share at least two words with a shop record's is put to the company,
    // under Traders > Ask to be joined, to join or put aside. Not told by a push (names alike are only a hint); a record
    // put aside once is not put again (notSameAs).
    async function maybeSameAs(uid) {
      try {
        const snap = await buyerRef(uid).get();
        if (!snap.exists) return;
        const B = snap.data(), W = wordsOf(B.name || '', B.shopName || '');
        if (B.joinedTo || B.offline || W.size < 2) return;
        const not = new Set(Array.isArray(B.notSameAs) ? B.notSameAs : []);
        const ids = (await everyCustomerName()).filter((r) => shopOnly(r.id) && !not.has(r.id) && [...W].filter((w) => r.words.includes(w)).length >= 2).map((r) => r.id).slice(0, 5);
        const had = (B.maybeSame && B.maybeSame.shopUids) || [];
        if (ids.join() === had.join()) return;
        await buyerRef(uid).update(ids.length ? { maybeSame: { shopUids: ids, at: nowMs() }, maybeSameAt: nowMs() } : { maybeSame: null, maybeSameAt: 0 });
      } catch (e) { log.error('store: maybe same', uid, e.message); }
    }
    // WHO BOUGHT, KEPT: the name and number written at checkout go onto the trader's record where it has none yet (the
    // first order of someone who never opened "Shop details"), so the company can find them and call them. Never over what
    // is there, never a number the company holds for another customer. Best-effort: the order does not wait on it.
    async function fillWho(uid, name, phone, email) {
      try {
        await db.runTransaction(async (tx) => {
          const me = await tx.get(buyerRef(uid));
          // (only onto a record that is there and staying: never one being deleted, set aside or joined into another)
          // (a first buyer with no record yet gets one; but none is made while the account's own is set aside for a deletion)
          if (!me.exists && (await tx.get(goneRef(uid))).exists) return;
          if (me.exists && (deletingNow(me.data()) || me.data().joinedTo || me.data().offline)) return;
          const B = me.exists ? me.data() : {};
          const fill = {};
          if (!String(B.name || '').trim() && isName(name)) fill.name = name;
          // (the email of the account, as it is now: how the company finds them by email - it may have changed in Salog)
          if (email && B.email !== email) fill.email = email;
          if (!B.phone && phone) {
            const held = await tx.get(db.doc(`store_shop_phones/${phone}`));
            const holder = held.exists && held.data().uid !== uid ? await tx.get(buyerRef(held.data().uid)) : null;
            if (!(holder && holder.exists)) fill.phone = phone;
          }
          if (Object.keys(fill).length) tx.set(buyerRef(uid), Object.assign(fill, { updatedAt: nowMs() }), { merge: true });
        });
        forgetNames();
      } catch (e) { log.error('store: keep who bought', uid, e.message); }
    }
    // { shopName, market, state, phone }: who the company is selling to. Nothing about credit can be set here.
    app.put('/api/store/me', payLimit, auth, async (req, res) => {
      try {
        // (the number is kept in ONE form - 0 and ten digits - however it was typed: so that it is found, and matched against
        // the shop's own customers, whichever way it was written)
        const shopName = textOf(req.body.shopName, 80), market = textOf(req.body.market, 80), state = textOf(req.body.state, 60), phone = mobileOf(clip(req.body.phone, 24));
        // THE PERSON'S OWN NAME (21 Dec 2026), beside the shop's: on their papers, at the counter, and how the company finds
        // them by name. (An app from before sends none: what is kept is left as it is.)
        const name = req.body.name === undefined ? undefined : textOf(req.body.name, 80);
        if (name !== undefined && !isName(name)) return fail(res, 400, 'Write your name');
        if (shopName.length < 2) return fail(res, 400, 'Write the name of your shop or business');
        if (!phone) return fail(res, 400, 'Write a phone number we can reach you on');
        // THE COUNTRY THEY LIVE IN (22 Dec 2026), changed here too: kept with the account's own details, where sign-up
        // keeps it (users/{uid}/private/profile) - one country for the person, in Salog and in the shop. An app from
        // before sends none: it is left as it is.
        const askedCountry = req.body.country != null && String(req.body.country).trim() !== '';
        const country = countryCode(req.body.country);
        if (askedCountry && !country) return fail(res, 400, 'Please choose your country.');
        // ...nor, by a trader who has credit, the number of another app account that has credit too: one person, two limits
        {
          const mine = await buyerRef(req.uid).get(), M = mine.exists ? mine.data() : {};
          if ((['APPROVED', 'SUSPENDED'].includes(creditStateOf(M)) || owedOf(M) > 0) && phone !== phoneOf(M.phone) && await sameNumberWithCredit(req.uid, [phone]))
            return fail(res, 409, 'This phone number cannot be used here. If it is yours, ask the shop to join your records.');
        }
        // ONE PERSON, ONE LIMIT (B2): a number the shop holds for another of its customers cannot be taken here - else a
        // trader given credit could move to that customer's number, and one person would have two limits
        const out = await db.runTransaction(async (tx) => {
          const held = await tx.get(db.doc(`store_shop_phones/${phone}`)), me = await tx.get(buyerRef(req.uid));
          // (not while the account is being deleted: a record made now would outlive the person, or stand in for the one set aside)
          if (me.exists ? deletingNow(me.data()) : (await tx.get(goneRef(req.uid))).exists) return LEAVING;
          const was = me.exists ? phoneOf(me.data().phone) : '';
          // (a number held for a record that is no longer there - an account deleted since - is free again)
          const holder = phone !== was && held.exists && held.data().uid !== req.uid ? await tx.get(buyerRef(held.data().uid)) : null;
          if (holder && holder.exists) {
            // THE SHOP KNOWS THIS NUMBER AS A CUSTOMER OF ITS OWN (they bought at the counter before opening the app): the
            // number is not given to this account - that is the shop's to do, by joining the two once it sees it is the same
            // person - but the rest of what they wrote is kept, and the shop is ASKED: the account shows under "Ask to be joined"
            const H = holder.data();
            const hid = held.data().uid;
            if (!(H.offline === true && shopOnly(hid) && !H.joinedTo)) return 'This phone number cannot be used here. If it is yours, ask the shop to join your records.';
            const B0 = me.exists ? me.data() : {}, at0 = nowMs();
            const ask = { shopUid: hid, phone, at: at0 };
            const again = B0.joinAsk && B0.joinAsk.shopUid === hid && at0 - (B0.joinAsk.at || 0) < 86400000;
            tx.set(buyerRef(req.uid), Object.assign({ shopName, market, state, updatedAt: at0, joinAsk: ask, joinAskAt: at0 }, req.email ? { email: req.email } : {}, name !== undefined ? { name } : {}), { merge: true });
            return { joinAsk: true, tell: again ? null : { who: clip((name !== undefined ? name : B0.name) || shopName, 80), phone, ref: req.uid } };
          }
          if (holder) tx.delete(db.doc(`store_shop_phones/${phone}`));
          const B = me.exists ? me.data() : {}, at = nowMs();
          // WHO OWES, CHANGED: a trader the company gives credit to (or who owes) who changes their number or name is
          // the company's business - what it was is kept on the record, and the company is told
          const watched = ['APPROVED', 'SUSPENDED'].includes(creditStateOf(B)) || owedOf(B) > 0;
          const changed = me.exists && (phone !== was || (name !== undefined && name !== (B.name || '')) || shopName !== (B.shopName || ''));
          // (what it was is always kept; the company is told at most once in six hours, however often it is changed)
          const tellNow = watched && changed && !(at - (B.profileToldAt || 0) < 6 * 3600000);
          const extra = watched && changed ? { ...(tellNow ? { profileToldAt: at } : {}), profileWas: (Array.isArray(B.profileWas) ? B.profileWas : []).concat([{ at, name: B.name || '', shopName: B.shopName || '', phone: B.phone || '' }]).slice(-10) } : {};
          tx.set(buyerRef(req.uid), Object.assign({ shopName, market, state, phone, updatedAt: at }, req.email ? { email: req.email } : {}, name !== undefined ? { name } : {}, extra), { merge: true });
          return tellNow ? { told: { who: clip(name !== undefined ? name || shopName : B.name || shopName, 80), was: B.phone !== phone ? `${B.phone || '-'} → ${phone}` : '', owed: naira(owedOf(B)), ref: req.uid } } : '';
        });
        if (typeof out === 'string' && out) return fail(res, 409, out);
        if (country) await db.doc(`users/${req.uid}/private/profile`).set({ country }, { merge: true });
        forgetNames();
        if (!(out && out.joinAsk)) await maybeSameAs(req.uid);
        if (out && out.joinAsk) {
          if (out.tell) await tellAdmins('JOIN_ASKED', out.tell);
          return fail(res, 409, 'This number is on a customer record at the shop. The shop has been told: once it sees it is you, it will join that record to this account. The rest of your details are saved.');
        }
        if (out && out.told) await tellAdmins('TRADER_DETAILS_CHANGED', out.told);
        res.json(buyerView((await buyerRef(req.uid).get()).data()));
      } catch (e) { oops(res, 'me save', e); }
    });
    // "Let me buy on credit": { message }. The company answers it on the admin page.
    app.post('/api/store/credit/request', payLimit, auth, async (req, res) => {
      try {
        const cs = await getStoreSettings();
        if (!cs.credit.enabled) return fail(res, 400, 'Buying on credit is not available right now');
        // THE CREDIT TERMS, ACCEPTED (21 Dec 2026): when the company has written terms, the request carries the version the
        // trader was shown and accepted; it is kept on their record, and the words of that version are kept once, apart
        const version = termsVersion(cs.credit.terms);
        if (version && String(req.body.termsVersion || '') !== version) return fail(res, 400, 'Read the credit terms and accept them first');
        if (version) await db.doc(`store_credit_terms/${version}`).set({ text: cs.credit.terms, firstAcceptedAt: nowMs() }, { merge: true });
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(buyerRef(req.uid));
          const b = snap.exists ? snap.data() : {};
          if (!b.shopName || !b.phone) return 'First tell us about your shop';
          const state = creditStateOf(b);
          if (state === 'REQUESTED') return 'Your request is already with us';
          if (state === 'APPROVED') return 'You can already buy on credit';
          if (state === 'SUSPENDED') return 'Your credit is on hold. Contact us for help.';
          // refused before: may ask again after a week, not at once
          if (state === 'REFUSED' && nowMs() - (b.creditDecidedAt || 0) < 7 * 86400000) return 'You can ask again a week after the last answer';
          tx.update(buyerRef(req.uid), Object.assign({ creditState: 'REQUESTED', creditMessage: clip(req.body.message, 500), creditRequestedAt: nowMs(), updatedAt: nowMs() },
            version ? { creditTermsVersion: version, creditTermsAt: nowMs() } : {}));
          return '';
        });
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'credit request', e); }
    });

    // A picture of goods being returned, sent by their buyer before the request itself (at most three
    // are kept with a request). Stored apart from the shop's own pictures; what the bytes are decides
    // what it is stored as, and its size is limited, exactly as for the shop's.
    app.post('/api/store/return-photo', payLimit, auth, rawImage, async (req, res) => {
      try {
        if (!(await getStoreSettings()).returns.enabled) return fail(res, 400, 'The shop is not taking returns in the app. Contact the shop.');
        const r = await uploadImage(req.body, 'returns', true);
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'return photo', e); }
    });
    // Asks to return goods of one's own delivered order: { items: [{ productId, qty }], reason, note, photos }.
    // Only while the company takes returns, within its number of days from delivery, once per order,
    // and never more of anything than was bought. What the goods are worth is worked out here from
    // the order - nothing the app says about money is used.
    app.post('/api/store/orders/:id/return', payLimit, auth, async (req, res) => {
      try {
        const mine = await myOrder(req);
        if (!mine) return fail(res, 404, 'Order not found');
        const settings = await getStoreSettings();
        if (!settings.returns.enabled) return fail(res, 400, 'The shop is not taking returns in the app. Contact the shop.');
        const reason = String(req.body.reason || '');
        if (!RETURN_REASONS.includes(reason)) return fail(res, 400, 'Choose why you are returning the goods');
        const note = clip(req.body.note, 500);
        if (note.length < 5) return fail(res, 400, 'Describe what is wrong with the goods');
        const photos = [...new Set((Array.isArray(req.body.photos) ? req.body.photos : []).map((u) => keepFile(u, 'returns')).filter(Boolean))].slice(0, 3);
        const videos = (Array.isArray(req.body.videos) ? req.body.videos : []).map((u) => keepFile(u, 'return-videos')).filter(Boolean).slice(0, 1);
        const asked = (Array.isArray(req.body.items) ? req.body.items : []).filter((x) => x && typeof x === 'object');
        const id = `RET-${nowMs().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const oRef = db.doc(`store_orders/${mine.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(oRef);
          if (!snap.exists) return 'Order not found';
          const o = snap.data();
          if (o.returnId && !RETURN_DONE.includes(o.returnStatus)) return 'A return has already been asked for on this order';
          // (requests that came to nothing are limited; so, far higher, are requests in all)
          const tries = o.returnTries || (o.returnId ? 1 : 0);
          if (tries - (o.returnsDone || 0) >= MAX_RETURN_TRIES || tries >= MAX_RETURNS) return 'This order has had too many return requests. Contact the shop.';
          const back = o.returnedQty || {};
          if (o.status !== 'DELIVERED') return 'Only an order that has been delivered can be returned';
          if (!returnableUntil(o, settings)) return 'The time for returning goods from this order has passed';
          const lines = linesBack(o, asked, back);
          if (typeof lines === 'string') return lines;
          tx.set(db.doc(`store_returns/${id}`), { orderId: mine.id, buyerId: req.uid, shopName: o.shopName || '', buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '',
            items: lines, reason, note, photos, videos, status: 'REQUESTED', createdAt: nowMs(), updatedAt: nowMs(),
            paidHow: o.pay === 'CREDIT' ? 'CREDIT' : (o.paidBy === 'HAND' ? 'HAND' : 'PAYSTACK'), deliveryKobo: o.deliveryKobo || 0 });
          tx.update(oRef, { returnId: id, returnStatus: 'REQUESTED', returnNote: '', returnSentAt: 0, returnTries: (o.returnTries || (o.returnId ? 1 : 0)) + 1, updatedAt: nowMs(), timeline: step(o, o.status, 'You asked to return goods from this order') });
          return '';
        });
        if (out === 'Order not found') return fail(res, 404, out);
        if (out) return fail(res, 400, out);
        await tell(req.uid, 'RETURN_REQUESTED', { ref: id }, mine.id, id);
        await tellAdmins('NEW_RETURN', { who: clip(mine.data().shopName || mine.data().buyerName || '', 60) });
        res.json({ order: orderView(mine.id, (await oRef.get()).data()) });
      } catch (e) { oops(res, 'return request', e); }
    });

    // A short video of the goods (one with a request), sent before the request itself, as a picture is.
    app.post('/api/store/return-video', payLimit, auth, rawVideo, async (req, res) => {
      try {
        if (!(await getStoreSettings()).returns.enabled) return fail(res, 400, 'The shop is not taking returns in the app. Contact the shop.');
        const r = await uploadVideo(req.body, 'return-videos');
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'return video', e); }
    });
    // Takes one's own request back, while the company has not yet answered it.
    app.post('/api/store/orders/:id/return/cancel', payLimit, auth, async (req, res) => {
      try {
        const mine = await myOrder(req);
        if (!mine) return fail(res, 404, 'Order not found');
        if (!retIdOk(mine.data().returnId)) return fail(res, 400, 'There is no return on this order');
        const oRef = db.doc(`store_orders/${mine.id}`), rRef = db.doc(`store_returns/${mine.data().returnId}`);
        const out = await db.runTransaction(async (tx) => {
          const os = await tx.get(oRef), rs = await tx.get(rRef);
          if (!rs.exists || os.data().returnId !== mine.data().returnId) return 'There is no return on this order';
          if (rs.data().status === 'CANCELLED') return '';   // said twice
          if (rs.data().status !== 'REQUESTED') return 'This return can no longer be cancelled here. Contact the shop.';
          tx.update(rRef, { status: 'CANCELLED', cancelledAt: nowMs(), updatedAt: nowMs() });
          tx.update(oRef, { returnStatus: 'CANCELLED', updatedAt: nowMs(), timeline: step(os.data(), os.data().status, 'You cancelled your request to return goods') });
          return '';
        });
        if (out) return fail(res, 400, out);
        res.json({ order: orderView(mine.id, (await oRef.get()).data()) });
      } catch (e) { oops(res, 'return cancel', e); }
    });
    // "I have sent the goods back": { carrier, tracking, note } - how, so that the shop knows what to look for.
    app.post('/api/store/orders/:id/return/sent', payLimit, auth, async (req, res) => {
      try {
        const mine = await myOrder(req);
        if (!mine) return fail(res, 404, 'Order not found');
        if (!retIdOk(mine.data().returnId)) return fail(res, 400, 'There is no return on this order');
        const carrier = clip(req.body.carrier, 60), tracking = clip(req.body.tracking, 120), note = clip(req.body.note, 300);
        if (!carrier && !tracking && note.length < 3) return fail(res, 400, 'Write how you sent the goods back');
        const oRef = db.doc(`store_orders/${mine.id}`), rRef = db.doc(`store_returns/${mine.data().returnId}`);
        const out = await db.runTransaction(async (tx) => {
          const os = await tx.get(oRef), rs = await tx.get(rRef);
          if (!rs.exists || rs.data().status !== 'APPROVED') return 'This return has not been approved';
          tx.update(rRef, { sentBack: { carrier, tracking, note, at: nowMs() }, updatedAt: nowMs() });
          tx.update(oRef, { returnSentAt: nowMs(), updatedAt: nowMs(), timeline: step(os.data(), os.data().status, 'You sent the goods back to the shop') });
          return '';
        });
        if (out) return fail(res, 400, out);
        res.json({ order: orderView(mine.id, (await oRef.get()).data()) });
      } catch (e) { oops(res, 'return sent', e); }
    });
    // MONEY GIVEN BACK to me, and money on its way back: for goods returned, and for orders cancelled
    // after they were paid for. What is shown is what the records say has HAPPENED - a return that was
    // only asked for, or approved, is not here. Nothing of how the company chose to send it, or to which account.
    //   status: PENDING (the shop is to hand it back), PROCESSING (on its way through Paystack), REFUNDED, FAILED
    app.get('/api/store/refunds', readLimit, auth, async (req, res) => {
      try {
        const rows = [];
        const failedNow = async (orderId, returnId) => { const p = idOk(orderId) ? await db.doc(`store_payments/${orderId}`).get() : null; return !!p && p.exists && p.data().open === true && p.data().returnId === returnId && p.data().state === 'failed'; };
        for (const d of await listInOrder('store_returns', 'buyerId', req.uid, 'createdAt', 'desc', 60, 200)) {
          const r = d.data();
          if (!['REFUNDING', 'REFUND_DUE', 'REFUNDED'].includes(r.status) || !((r.refundKobo || 0) > 0)) continue;
          rows.push({ reference: d.id, orderId: r.orderId || '', why: 'RETURN', amountKobo: r.refundKobo || 0, offDebtKobo: r.offDebtKobo || 0,
            status: r.status === 'REFUNDED' ? 'REFUNDED' : (r.status === 'REFUNDING' ? (await failedNow(r.orderId, d.id) ? 'FAILED' : 'PROCESSING') : 'PENDING'), at: r.refundedAt || r.receivedAt || r.updatedAt || 0, askedAt: r.createdAt || 0 });
        }
        for (const d of await listInOrder('store_orders', 'buyerId', req.uid, 'createdAt', 'desc', 100, 300)) {
          const o = d.data();
          if (o.status !== 'REFUND_PENDING' && o.status !== 'REFUNDED') continue;
          const state = String((o.refund && o.refund.state) || '').toLowerCase();
          rows.push({ reference: (o.refund && o.refund.reference) || d.id, orderId: d.id, why: 'CANCELLED', amountKobo: o.paidKobo || o.totalKobo || 0, offDebtKobo: 0,
            status: o.status === 'REFUNDED' ? 'REFUNDED' : (state === 'failed' ? 'FAILED' : 'PROCESSING'), at: o.updatedAt || 0, askedAt: o.updatedAt || 0 });
        }
        rows.sort((a, b) => b.at - a.at);
        res.json({ refunds: rows.slice(0, 100) });
      } catch (e) { oops(res, 'refunds', e); }
    });
    // WHAT I HAVE BEEN TOLD (see tell()): the newest sixty, in the app's language, and how many are unread.
    app.get('/api/store/notices', readLimit, auth, async (req, res) => {
      try {
        const lang = talk.langOf(req.get && req.get('x-lang'));
        const list = (await listInOrder('store_notices', 'uid', req.uid, 'at', 'desc', 60, 300)).map((d) => {
          const n = d.data(), w = n[lang] || n.en || {};   // (one kept before 22 Dec 2026 has only en and ha: English)
          return { id: d.id, kind: n.kind || '', title: w.title || '', body: w.body || '', orderId: n.orderId || '', ref: n.ref || '', at: n.at || 0, read: n.read === true };
        });
        res.json({ notices: list, unread: list.filter((n) => !n.read).length });
      } catch (e) { oops(res, 'notices', e); }
    });
    // "I have seen them": every one of mine that was unread is marked read.
    app.post('/api/store/notices/read', readLimit, auth, async (req, res) => {
      try {
        const docs = await listInOrder('store_notices', 'uid', req.uid, 'at', 'desc', 60, 300);
        for (const d of docs) if (d.data().read !== true) await db.doc(`store_notices/${d.id}`).update({ read: true, readAt: nowMs() });
        res.json({ ok: true });
      } catch (e) { oops(res, 'notices read', e); }
    });
    care.registerBuyers(app, { auth, readLimit, payLimit, rawImage, rawDoc: mw.rawDoc });

    // ---- for the company (the admin page)
    // GOODS BROUGHT BACK TO THE SHOP - by anyone who bought: a walk-in customer, a customer of the shop alone, or a trader
    // of the app who came in person. { items: [{ productId, qty }], reason, note }. The company itself takes the request
    // down, already APPROVED (the goods are on the counter): what follows is the return as any other - the goods looked
    // at and taken in (/received: stock, and what is given back, by the way the order was paid), the money handed back
    // (/refunded), the credit note. ONLY an order handed over (DELIVERED). Past the days the shop allows for returns, the
    // owner's alone. One return at a time on an order, as in the app.
    app.post('/api/admin/store/orders/:id/take-back', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const reason = String(req.body.reason || '');
        if (!RETURN_REASONS.includes(reason)) return fail(res, 400, 'Choose why the goods are coming back');
        const note = clip(req.body.note, 500);
        if (note.length < 3) return fail(res, 400, 'Say what is wrong with the goods');
        const asked = (Array.isArray(req.body.items) ? req.body.items : []).filter((x) => x && typeof x === 'object');
        const settings = await getStoreSettings();
        const key = /^[0-9a-f]{16,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        // (named as any return - RET-<letters>-<8 hex> - from the key, so that the same request sent twice is one return)
        const id = `RET-S${key.slice(0, 8).toUpperCase()}-${key.slice(8, 16).toUpperCase()}`, oRef = db.doc(`store_orders/${req.params.id}`), rRef = db.doc(`store_returns/${id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(oRef), had = await tx.get(rRef);
          if (!snap.exists) return 'Order not found';
          if (had.exists) return had.data().orderId === req.params.id ? '' : 'This was already recorded another way. Start again.';   // sent twice
          const o = snap.data();
          if (o.status !== 'DELIVERED') return 'Only goods that were handed over can be brought back';
          if (o.returnId && !RETURN_DONE.includes(o.returnStatus)) return 'A return is already open on this order. Finish it first.';
          // (past the days the shop allows - or with returns switched off in the app - the owner may still take goods back)
          if (!may(req, 'owner') && !returnableUntil(Object.assign({}, o, { returnId: '' }), Object.assign({}, settings, { returns: Object.assign({}, settings.returns, { enabled: true }) }))) return 'The days for returning goods from this order have passed. Only the owner can take them back now.';
          const lines = linesBack(o, asked, o.returnedQty || {});
          if (typeof lines === 'string') return lines === 'You cannot return more of something than you bought' ? 'That is more of something than was bought, or than is left to return' : 'Choose the goods that came back';
          const at = nowMs();
          tx.set(rRef, { orderId: req.params.id, buyerId: o.buyerId || '', shopName: o.shopName || '', buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '',
            items: lines, reason, note, photos: [], videos: [], status: 'APPROVED', atShop: true, takenBy: req.uid, decidedAt: at, decidedBy: req.uid, answer: 'Brought back to the shop', createdAt: at, updatedAt: at,
            paidHow: o.pay === 'CREDIT' ? 'CREDIT' : (o.paidBy === 'HAND' ? 'HAND' : 'PAYSTACK'), deliveryKobo: o.deliveryKobo || 0 });
          tx.update(oRef, { returnId: id, returnStatus: 'APPROVED', returnNote: 'Brought back to the shop', returnSentAt: at, returnTries: (o.returnTries || (o.returnId ? 1 : 0)) + 1, updatedAt: at,
            timeline: step(o, o.status, 'Goods brought back to the shop') });
          return '';
        });
        if (out === 'Order not found') return fail(res, 404, out);
        if (out) return fail(res, 400, out);
        res.json({ ret: returnView(id, (await rRef.get()).data()) });
      } catch (e) { oops(res, 'take back', e); }
    });
    // THE MONEY OF A CANCELLED ORDER, HANDED BACK. An order paid to the company by hand and then cancelled leaves money
    // the company must return itself (`returnByHandKobo`); nothing recorded that it had - so the books kept it owed for
    // ever, and its credit note could not say it was returned. { method, reference, receivedBy, note, confirmed }. Once.
    // A large sum is recorded by someone other than whoever cancelled the order (the two-people rule, as for returns).
    app.post('/api/admin/store/orders/:id/handed-back', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        if (req.body.confirmed !== true) return fail(res, 400, 'Confirm that the money has reached the customer');
        const how = handHow(req.body);
        if (typeof how === 'string') return fail(res, 400, how);
        const twoAbove = (await getStoreSettings()).security.twoPeopleAboveKobo, ref = db.doc(`store_orders/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'Order not found';
          const o = snap.data(), amount = wholeKobo(o.returnByHandKobo) || 0;
          if (o.handedBack && o.handedBack.at) return '';   // said twice
          if (o.status !== 'CANCELLED' || !(amount > 0)) return 'There is no money of this order for the company to hand back';
          if (twoAbove !== null && amount >= twoAbove && o.cancelledByUid === req.uid) return 'A hand-back of this size is recorded by someone other than the person who cancelled the order';
          const at = nowMs();
          tx.update(ref, { handedBackAt: at, handedBack: { at, byUid: req.uid, amountKobo: amount, method: how.method, reference: how.reference, receivedBy: clip(req.body.receivedBy, 80), note: clip(req.body.note, 300) }, updatedAt: at,
            timeline: step(o, o.status, `${naira(amount)} handed back to the customer`) });
          return '';
        });
        if (out === 'Order not found') return fail(res, 404, out);
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'handed back', e); }
    });
    // The same credit note, for the company: to print, save or send.
    app.get('/api/admin/store/goods-returns/:id/credit-note', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!retIdOk(req.params.id)) return fail(res, 404, 'Return not found');
        const r = await noteQuietly(req.params.id);
        if (!r) return fail(res, 404, 'Return not found');
        if (!r.noteNo) return fail(res, 400, 'There is no credit note for this return: its goods have not come back, or nothing was given back for them');
        const o = await db.doc(`store_orders/${r.orderId}`).get();
        if (!o.exists) return fail(res, 404, 'The order of this return is missing');
        const s = await getStoreSettings(), invoice = noteOf(req.params.id, r, o.data(), s);
        res.json(Object.assign({ invoice, rollMm: s.invoice.rollMm, printAs: s.invoice.printAs, mail: !!mail }, req.query.pictures === '1' ? { pictures: await paperPictures(s, [invoice.seller.logo, invoice.seller.seal]) } : {}));
      } catch (e) { oops(res, 'admin credit note', e); }
    });
    // The credit note that cancels a cancelled order's invoice, for the company.
    app.get('/api/admin/store/orders/:id/credit-note', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const o = await cancelNoteQuietly(req.params.id);
        if (!o) return fail(res, 404, 'Order not found');
        if (!o.cancelNote || !o.cancelNote.no) return fail(res, 400, 'There is no credit note for this order: it was not cancelled, or it never had an invoice');
        const s = await getStoreSettings(), invoice = cancelNoteOf(req.params.id, o, s);
        res.json(Object.assign({ invoice, rollMm: s.invoice.rollMm, printAs: s.invoice.printAs, mail: !!mail }, req.query.pictures === '1' ? { pictures: await paperPictures(s, [invoice.seller.logo, invoice.seller.seal]) } : {}));
      } catch (e) { oops(res, 'admin order credit note', e); }
    });
    // A PAPER SENT BY E-MAIL to an address the company types: { to } - the order's invoice (or sales receipt); with
    // { returnId }, that return's credit note; with { cancel: true }, the credit note that cancels the order's invoice. Works only when the server has an e-mail service set up (storeMail.js);
    // until then it says so and sends nothing. Who sent what, to where, is in the log of admin actions.
    app.post('/api/admin/store/orders/:id/email', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const to = clip(req.body.to, 120).toLowerCase();
        if (!MAIL_ADDRESS.test(to)) return fail(res, 400, 'Write the e-mail address to send it to (like name@company.com)');
        if (!mail) return fail(res, 400, 'E-mail is not set up on the server yet. Until it is, send the paper as a picture or a PDF.');
        const s = await getStoreSettings();
        let paper;
        if (req.body.returnId) {
          if (!retIdOk(req.body.returnId)) return fail(res, 404, 'Return not found');
          const r = await noteQuietly(req.body.returnId);
          if (!r || r.orderId !== req.params.id) return fail(res, 404, 'Return not found');
          if (!r.noteNo) return fail(res, 400, 'There is no credit note for this return yet');
          const o = await db.doc(`store_orders/${req.params.id}`).get();
          if (!o.exists) return fail(res, 404, 'Order not found');
          paper = noteOf(req.body.returnId, r, o.data(), s);
        } else if (req.body.cancel === true) {
          const o = await cancelNoteQuietly(req.params.id);
          if (!o) return fail(res, 404, 'Order not found');
          if (!o.cancelNote || !o.cancelNote.no) return fail(res, 400, 'There is no credit note for this order');
          paper = cancelNoteOf(req.params.id, o, s);
        } else {
          const o = await numberQuietly(req.params.id);
          if (!o) return fail(res, 404, 'Order not found');
          if (!o.invoiceNo) return fail(res, 400, 'There is no invoice for an order that has not been paid for');
          paper = invoiceOf(req.params.id, o, s);
        }
        const m = paperMail(paper, { naira, day: paperDay });
        const sent = await mail({ to, subject: m.subject, html: m.html, text: m.text, name: paper.seller.legalName || paper.seller.name });
        if (!sent.ok) return fail(res, 502, `The e-mail was not sent: ${sent.why}. Try again, or send the paper as a picture or a PDF.`);
        res.json({ ok: true, number: paper.number });
      } catch (e) { oops(res, 'admin paper e-mail', e); }
    });

    app.get('/api/admin/store/settings', adminLimit, adminAuth, async (req, res) => {
      // ?pictures=1: with the saved logo and seal as data (paperPictures), for a paper saved as a picture
      // (and every country of the world, by code and name: the ones delivered to are chosen from them)
      try { const settings = await getStoreSettings(true); res.json(req.query.pictures === '1' ? { settings, pictures: await paperPictures(settings) } : { settings, countries: COUNTRIES }); } catch (e) { oops(res, 'admin settings', e); }
    });
    app.put('/api/admin/store/settings', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const given = req.body && req.body.settings;
        if (!given || typeof given !== 'object' || Array.isArray(given)) return fail(res, 400, 'Send the settings to save');
        // What is wrong is SAID, not quietly cut short or dropped: a company's name that lost its
        // last word, or an e-mail address that was never one, would otherwise be printed on every invoice.
        const wrong = settingsProblem(given, r2Config());
        if (wrong) return fail(res, 400, wrong);
        // (turned on only by someone who has themselves just used a second step: nobody shuts everyone out, themselves included)
        if (given.security && given.security.require2fa === true && !(await getStoreSettings()).security.require2fa && !secondStep(req)) return fail(res, 400, 'Set up your own second step and sign in with it before requiring it of everyone');
        // ONLY WHAT WAS SENT CHANGES. A page that sends one section (the company's profile, say)
        // must not put delivery, pickup, credit and the rest back to what they were on the first
        // day - so what is sent is laid over what is saved, section by section, and the whole is
        // then cleaned as before.
        const s = cleanSettings(overSaved(await getStoreSettings(true), given));
        if (s.gigl.enabled && !s.gigl.sellerUid) return fail(res, 400, 'To use GIG Logistics, give the Salog account the parcels are sent from');
        if (s.pickup.enabled && !s.pickup.address) return fail(res, 400, 'To offer pickup, write the address to collect from');
        await db.doc('store_settings/main').set(Object.assign({}, s, { updatedAt: nowMs(), updatedBy: req.uid }));
        settingsCache = null;
        catalogueDue();   // the shop's public settings are part of what the phones read
        res.json({ settings: s });
      } catch (e) { oops(res, 'admin settings save', e); }
    });

    app.get('/api/admin/store/stock-waits', adminLimit, adminAuth, async (req, res) => {
      // how many buyers are waiting to be told each product is back ("tell me when it is back"), by product
      try {
        const counts = {};
        (await db.collection('store_stock_waits').limit(5000).get()).docs.forEach((d) => { const p = d.data().productId; counts[p] = (counts[p] || 0) + 1; });
        res.json({ counts });
      } catch (e) { oops(res, 'stock waits', e); }
    });
    app.get('/api/admin/store/products', adminLimit, adminAuth, async (req, res) => {
      try {
        forgetProducts();
        const list = (await allProducts()).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        // thumbs: the admin page sends them back with the product when it is saved again, or re-saving would lose them
        const costs = may(req, 'stock') || may(req, 'books.read');   // what the goods cost the company is not for every role
        res.json({ products: list.map((p) => Object.assign(productView(p), { active: p.active !== false, thumbs: Array.isArray(p.thumbs) ? p.thumbs : [], sku: p.sku || '' },
          costs ? { costKobo: Math.max(0, wholeKobo(p.costKobo) || 0), vatZero: p.vatZero === true } : {})) });
      } catch (e) { oops(res, 'admin products', e); }
    });
    app.post('/api/admin/store/products', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const c = cleanProduct(req.body, r2Config());
        if (c.error) return fail(res, 400, c.error);
        if (await skuTaken(c.product.sku, '')) return fail(res, 400, 'Another product already has that code (SKU)');
        const ref = db.collection('store_products').doc(`sp_${nowMs().toString(36)}${crypto.randomBytes(4).toString('hex')}`);
        await ref.set(Object.assign(c.product, { createdAt: nowMs(), updatedAt: nowMs(), createdBy: req.uid }));
        if (c.product.stock > 0) await db.doc(`store_stock_moves/${moveId()}`).set({ productId: ref.id, title: c.product.title, kind: 'OPENING', qty: c.product.stock, after: c.product.stock, unitCostKobo: 0, valueKobo: 0, ref: '', byUid: req.uid, note: '', at: nowMs() });
        forgetProducts();
        res.json({ id: ref.id });
      } catch (e) { oops(res, 'admin product add', e); }
    });
    app.put('/api/admin/store/products/:id', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Product not found');
        const c = cleanProduct(req.body, r2Config());
        if (c.error) return fail(res, 400, c.error);
        if (await skuTaken(c.product.sku, req.params.id)) return fail(res, 400, 'Another product already has that code (SKU)');
        const ref = db.doc(`store_products/${req.params.id}`);
        // in a transaction, and with the stock given as a CHANGE when the page says so: a sale that
        // lands while the form is open must not be undone by the number that was on the form
        const ok = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return false;
          const patch = Object.assign({}, c.product, { updatedAt: nowMs() });
          const delta = Number(req.body.stockDelta);
          if (req.body.stockDelta !== undefined) {
            if (!Number.isInteger(delta) || Math.abs(delta) > 1000000) throw new Error('bad stock change');
            patch.stock = Math.max(0, (Number(snap.data().stock) || 0) + delta);
            // (no more than a product may hold when it is saved whole - cleanProduct)
            if (patch.stock > 1000000) throw new Error('bad stock change');
          }
          const was = Math.max(0, Number(snap.data().stock) || 0);
          if (patch.stock !== was) logMoves(tx, [{ productId: req.params.id, title: patch.title, qty: Math.abs(patch.stock - was) }], [snap], 'ADJUSTED', patch.stock > was ? 1 : -1, '', req.uid, 'Changed on the product\'s form');
          tx.update(ref, patch);
          return true;
        });
        if (!ok) return fail(res, 404, 'Product not found');
        forgetProducts();
        res.json({ ok: true });
      } catch (e) { if (e.message === 'bad stock change') return fail(res, 400, 'The stock change must be a whole number, and the stock no more than 1,000,000'); oops(res, 'admin product save', e); }
    });
    // A product is never deleted outright: orders point at it. It is taken off sale.
    app.delete('/api/admin/store/products/:id', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Product not found');
        const ref = db.doc(`store_products/${req.params.id}`);
        if (!(await ref.get()).exists) return fail(res, 404, 'Product not found');
        await ref.update({ active: false, updatedAt: nowMs() });
        forgetProducts();
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin product remove', e); }
    });
    app.post('/api/admin/store/proof', adminLimit, adminAuth, adminAudit, rawImage, async (req, res) => {
      try {
        const r = await uploadImage(req.body, 'proofs', true);
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'admin proof', e); }
    });
    app.post('/api/admin/store/image', adminLimit, adminAuth, rawImage, async (req, res) => {
      try {
        const r = await uploadImage(req.body);
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'admin image', e); }
    });

    // ---- stock, suppliers, expenses and the accounts (storeBooks.js) - through the same gate as every admin route here
    books.register(app, { adminAuth, adminAudit, adminLimit, oops });
    books.registerPeriods(app, { adminAuth, adminAudit, adminLimit, oops });
    // ---- chargebacks (see "a chargeback", above): the newest 200, those still open first
    app.get('/api/admin/store/chargebacks', adminLimit, adminAuth, async (req, res) => {
      try {
        const list = (await db.collection('store_chargebacks').orderBy('at', 'desc').limit(200).get()).docs.map((d) => chargebackView(d.id, d.data()));
        res.json({ chargebacks: list.sort((a, b) => Number(b.state === 'OPEN') - Number(a.state === 'OPEN') || b.at - a.at) });
      } catch (e) { oops(res, 'admin chargebacks', e); }
    });
    // How one ended, as Paystack's dashboard shows it: { outcome: 'WON' | 'LOST', note }. LOST is posted to the accounts
    // (the bank took the money back out of what Paystack holds); WON posts nothing. Said once; changed only by saying it again with a note.
    app.post('/api/admin/store/chargebacks/:id/outcome', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const outcome = String(req.body.outcome || ''), note = clip(req.body.note, 300);
        if (!cbIdOk(req.params.id)) return fail(res, 404, 'Chargeback not found');
        if (outcome !== 'WON' && outcome !== 'LOST') return fail(res, 400, 'Choose how it ended: won or lost');
        if (note.length < 3) return fail(res, 400, 'Write what Paystack decided');
        const cRef = db.doc(`store_chargebacks/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const cs = await tx.get(cRef);
          if (!cs.exists) return 'missing';
          const c = cs.data(), oRefs = cbOrders(c).map((o) => db.doc(`store_orders/${o}`)), oss = await Promise.all(oRefs.map((r) => tx.get(r)));
          if (await books.locked(c.decidedAt || 0) && c.outcome) return 'The month this was recorded in is closed. Ask the owner to open it again.';
          tx.update(cRef, { outcome, outcomeNote: note, decidedAt: c.outcome ? (c.decidedAt || nowMs()) : nowMs(), decidedBy: req.uid, state: 'RESOLVED', resolvedAt: c.resolvedAt || nowMs(), updatedAt: nowMs(),
            log: (Array.isArray(c.log) ? c.log : []).concat([{ at: nowMs(), by: req.uid, from: c.outcome || '', to: outcome, why: note }]).slice(-20) });
          oss.forEach((os, i) => { if (os.exists) tx.update(oRefs[i], { chargebackOpen: false, chargebackOutcome: outcome, updatedAt: nowMs() }); });
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Chargeback not found');
        if (out) return fail(res, 400, out);
        res.json({ chargeback: chargebackView(req.params.id, (await cRef.get()).data()) });
      } catch (e) { oops(res, 'admin chargeback outcome', e); }
    });
    // ---- how the server itself is doing: when the ten-minute job last finished, and what went wrong lately
    app.get('/api/admin/store/ops', adminLimit, adminAuth, async (req, res) => {
      try {
        const snap = await db.doc('store_ops/state').get(), o = snap.exists ? snap.data() : {};
        res.json({ sweepAt: o.sweepAt || 0, late: !(o.sweepAt > nowMs() - 30 * 60000), now: nowMs(), problems: (Array.isArray(o.problems) ? o.problems : []).filter((x) => x.at > nowMs() - 7 * 86400000).reverse() });
      } catch (e) { oops(res, 'admin ops', e); }
    });
    // ---- evidence stored before the private bucket (see "evidence stored before", above). All three are placed
    // under no permission: the owner's alone. Looking changes nothing; moving copies and re-points, a few at a
    // time; purging removes public copies of what was moved at least a week ago - and has to be asked for in a word.
    app.get('/api/admin/store/evidence', adminLimit, adminAuth, async (req, res) => {
      try { res.json(Object.assign(await evidenceCount(), { privateBucket: !!privCfg() })); } catch (e) { oops(res, 'admin evidence', e); }
    });
    app.post('/api/admin/store/evidence/move', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const r = await evidenceMove(Math.max(1, Math.min(50, parseInt(req.body.limit, 10) || 10)), req.uid);
        if (r.error) return fail(res, 400, r.error);
        res.json(Object.assign(r, { left: (await evidenceCount()).toMove }));
      } catch (e) { oops(res, 'admin evidence move', e); }
    });
    app.post('/api/admin/store/evidence/purge', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (req.body.confirm !== 'DELETE') return fail(res, 400, 'To remove public copies, send confirm: DELETE');
        const r = await evidencePurge(Math.max(1, Math.min(50, parseInt(req.body.limit, 10) || 10)));
        if (r.error) return fail(res, 400, r.error);
        res.json(r);
      } catch (e) { oops(res, 'admin evidence purge', e); }
    });
    // Lets accounts of this project use an authenticator app as a second step (a setting of the project's
    // sign-in, changed once). The owner's alone, and only when the owner presses it.
    app.post('/api/admin/store/security/totp', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!deps.enableTotp) return fail(res, 503, 'This server cannot change the sign-in settings');
        try { await deps.enableTotp(); } catch (e) { return fail(res, 400, 'Firebase refused: ' + clip(e && e.message, 200)); }
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin totp', e); }
    });
    care.registerCompany(app, { adminAuth, adminAudit, adminLimit, rawImage });

    // ---- the company's staff (see "the company's staff", above)
    // Who the caller is on this page and what they may use: the page draws itself from this.
    app.get('/api/admin/store/who', adminLimit, adminAuth, async (req, res) => {
      try {
        const role = roleOf(req);
        // when a member of staff was last here - written at most once in ten minutes, and never for the owner
        if (role !== 'OWNER') {
          const ref = db.doc(`store_staff/${req.uid}`), snap = await ref.get();
          if (snap.exists && nowMs() - (snap.data().lastSeenAt || 0) > 600000) await ref.update({ lastSeenAt: nowMs() });
        }
        res.json({ uid: req.uid, role, can: role === 'OWNER' ? ['*'] : (PERMISSIONS[role] || []), roles: STAFF_ROLES, secondStep: secondStep(req), require2fa: (await getStoreSettings()).security.require2fa });
      } catch (e) { oops(res, 'admin who', e); }
    });
    app.get('/api/admin/store/staff', adminLimit, adminAuth, async (req, res) => {
      try {
        const snap = await db.collection('store_staff').limit(200).get();
        res.json({ staff: snap.docs.map((d) => staffView(d.id, d.data())).sort((a, b) => a.name.localeCompare(b.name)), roles: STAFF_ROLES });
      } catch (e) { oops(res, 'admin staff', e); }
    });
    // Adds a member of staff, or changes one's role: { email, role, name }. The person must already
    // have an account (they sign in to the Salog Store app or to Salog first) - nobody is created
    // here, and no password is ever set or seen by the owner.
    app.post('/api/admin/store/staff', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const email = clip(req.body.email, 120).toLowerCase(), role = String(req.body.role || ''), name = clip(req.body.name, 80);
        if (!EMAIL.test(email)) return fail(res, 400, 'Write the e-mail address the person signs in with');
        if (!STAFF_ROLES.includes(role)) return fail(res, 400, 'Choose a role');
        if (name.length < 2) return fail(res, 400, 'Write the person\'s name');
        if (!deps.findUser) return fail(res, 503, 'Staff cannot be added right now');
        const user = await deps.findUser(email);
        if (!user || !idOk(user.uid)) return fail(res, 404, 'No account uses that e-mail address. Ask the person to sign in to the Salog Store app first.');
        if (user.uid === req.uid) return fail(res, 400, 'You are the owner already');
        const ref = db.doc(`store_staff/${user.uid}`), had = await ref.get();
        await ref.set(Object.assign(had.exists ? had.data() : { addedAt: nowMs(), addedBy: req.uid, active: true }, { email, role, name, updatedAt: nowMs(), updatedBy: req.uid }));
        staffSeen.delete(user.uid);
        res.json({ staff: staffView(user.uid, (await ref.get()).data()) });
      } catch (e) { oops(res, 'admin staff save', e); }
    });
    // Suspends a member of staff, or lets them back in: { active }. A suspended member is refused at their next request.
    app.post('/api/admin/store/staff/:uid/active', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Staff member not found');
        const ref = db.doc(`store_staff/${req.params.uid}`);
        if (!(await ref.get()).exists) return fail(res, 404, 'Staff member not found');
        await ref.update({ active: req.body.active === true, updatedAt: nowMs(), updatedBy: req.uid });
        staffSeen.delete(req.params.uid);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin staff active', e); }
    });
    app.delete('/api/admin/store/staff/:uid', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Staff member not found');
        await db.doc(`store_staff/${req.params.uid}`).delete();
        staffSeen.delete(req.params.uid);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin staff remove', e); }
    });
    // What one account has changed on the shop's admin page, newest first (from the log every admin
    // change is written to): ?uid=. The last 100.
    app.get('/api/admin/store/activity', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(String(req.query.uid || ''))) return fail(res, 400, 'Say whose activity to show');
        // the NEWEST first, asked of Firestore so (index: admin_logs uid + at), and read deep enough that the shop's own lines
        // are found among the person's others. (Until 17 December 2026: any 300 of a person's lines, in no set order - once
        // there were more, the owner saw old ones and not the latest.) Until the index has been built, the old way.
        const uidQ = db.collection('admin_logs').where('uid', '==', String(req.query.uid));
        let snap;
        try { snap = await uidQ.orderBy('at', 'desc').limit(1500).get(); } catch (e) {
          log.error('store: activity index not ready', e.message);
          snap = await uidQ.limit(1500).get();
        }
        const rows = snap.docs.map((d) => d.data()).filter((l) => String(l.path || '').startsWith('/api/admin/store/'))
          .map((l) => ({ at: l.at || 0, method: l.method || '', path: l.path || '', note: l.note || '', target: l.target || '', sums: l.sums && typeof l.sums === 'object' ? l.sums : {}, status: Number.isInteger(l.status) ? l.status : 0 })).sort((a, b) => b.at - a.at).slice(0, 100);
        res.json({ activity: rows });
      } catch (e) { oops(res, 'admin activity', e); }
    });

    // ---- sold at the counter (the shop's own till)
    // SOMEONE WALKED IN, TOOK GOODS AND PAID. It is recorded as an order like any other - so that
    // the stock, the invoice and receipt, the reports and the books all know of it without a second
    // way of selling to keep in step - but one that is complete the moment it is made: paid to the
    // company by hand, and handed over. It has no buyer's account (buyerId ''), so no app shows it.
    //
    //   { items: [{ productId, qty }], method, reference, customerName, customerPhone, discountKobo, note, key }
    //
    // The server prices it exactly as it prices a basket in the app (the same prices and quantity
    // steps), checks and takes the stock in one transaction, and numbers its invoice and receipt.
    // How the money came is required, as for every payment received by hand. A DISCOUNT is the
    // manager's and the owner's to give, never more than the goods come to, and is written on the
    // sale with who gave it. `key` names this sale: sent twice, it is one sale.
    const counterBasket = async (body) => {
      const settings = await getStoreSettings();
      // (priced as a basket collected at the shop, whether or not the app offers collection)
      const q = await priceBasket(body.items, { method: 'PICKUP' }, Object.assign({}, settings, { pickup: Object.assign({}, settings.pickup, { enabled: true, address: settings.pickup.address || 'the shop' }) }));
      return { q, settings };
    };
    const counterDiscount = (req, q) => {
      const asked = req.body.discountKobo === undefined || req.body.discountKobo === null || req.body.discountKobo === '' ? 0 : wholeKobo(req.body.discountKobo);
      if (!(asked >= 0)) return 'The discount is not an amount';
      if (asked > 0 && !may(req, 'counter.discount')) return 'Only a manager or the owner can give a discount';
      if (asked > q.subtotalKobo) return 'The discount cannot be more than the goods come to';
      return asked;
    };
    // GOODS TAKEN AT THE COUNTER ON CREDIT - by a trader of the app, or by a customer of the shop alone. Every guard an
    // order on credit in the app has, it has here too, and the same words: the company's credit switched on, credit
    // allowed to this customer, nothing of theirs overdue, the total (less what is paid now) within what is left of
    // their limit, no account being deleted. And one more: a member of staff is giving the company's goods away on
    // the customer's word - so it is the manager's and the owner's to do ('counter.credit'), never the till's alone.
    // `paidNowKobo`: part of it paid there and then (how it came is asked, as for any payment by hand).
    async function creditAtCounter(req, uid, total, settings) {
      const paidNow = wholeKobo(req.body.paidNowKobo) || 0;
      if (!may(req, 'counter.credit')) return { problem: 'Only a manager or the owner can sell on credit at the counter' };
      if (!settings.credit.enabled) return { problem: 'Buying on credit is switched off in the settings' };
      const snap = await buyerRef(uid).get();
      if (!snap.exists) return { problem: 'Customer not found' };
      const b = snap.data(), limit = Math.max(0, wholeKobo(b.creditLimitKobo) || 0), owed = owedOf(b), state = creditStateOf(b);
      const view = { uid, offline: b.offline === true && shopOnly(uid), name: b.name || '', shopName: b.shopName || '', phone: b.phone || '', state, limitKobo: state === 'APPROVED' ? limit : 0, owedKobo: owed,
        availableKobo: state === 'APPROVED' ? Math.max(0, limit - owed) : 0, termDays: Math.min(90, Math.max(1, Math.floor(Number(b.creditTermDays)) || 7)) };
      if (b.joinedTo) return { view, problem: 'This shop record has been joined to an app account: find the customer again by their number' };
      if (state !== 'APPROVED') return { view, problem: 'This customer has not been allowed credit' };
      if (deletingNow(b)) return { view, problem: 'This account is being deleted, so it cannot buy on credit now' };
      if ((await overdueOrders(uid)).length) return { view, problem: 'This customer has an order whose payment is overdue. It must be paid before more is taken on credit.' };
      if (paidNow > 0 && paidNow >= total) return { view, problem: 'All of it is being paid now: sell it as a paid sale, not on credit' };
      if (owed + total - paidNow > limit) return { view, problem: `This is more than the credit this customer has left (${naira(Math.max(0, limit - owed))})` };
      return { view, problem: '' };
    }

    // What the goods on the counter come to - changes nothing. The page asks this as the basket is built.
    app.post('/api/admin/store/counter-quote', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const { q, settings } = await counterBasket(req.body);
        const discount = q.lines.length ? counterDiscount(req, q) : 0;
        const total = q.subtotalKobo - (typeof discount === 'number' ? discount : 0), problems = q.problems.concat(typeof discount === 'string' ? [discount] : []);
        // ON CREDIT: whether this customer may take it - said before the sale, in the words the sale itself would use
        let credit = null;
        if (req.body.pay === 'CREDIT' && idOk(String(req.body.buyerId || ''))) {
          const c = await creditAtCounter(req, String(req.body.buyerId), total, settings);
          credit = c.view;
          if (c.problem && q.lines.length) problems.push(c.problem);
        }
        res.json({ lines: q.lines, subtotalKobo: q.subtotalKobo, discountKobo: typeof discount === 'number' ? discount : 0, totalKobo: total, problems, credit });
      } catch (e) { oops(res, 'counter quote', e); }
    });
    app.post('/api/admin/store/counter-sale', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (req.body.pay === 'CREDIT') return await counterOnCredit(req, res);
        const how = handHow(req.body);
        if (typeof how === 'string') return fail(res, 400, how);
        const { q, settings } = await counterBasket(req.body);
        if (q.problems.length) return fail(res, 400, q.problems[0]);
        const discount = counterDiscount(req, q);
        if (typeof discount === 'string') return fail(res, 400, discount);
        const total = q.subtotalKobo - discount;
        if (!(total > 0)) return fail(res, 400, 'A sale cannot come to nothing');
        if (req.body.expectTotalKobo !== undefined && wholeKobo(req.body.expectTotalKobo) !== total) return fail(res, 409, 'The price has changed. Check the new total.');
        const key = /^[0-9a-f]{16,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const id = `STO-C${key.toUpperCase()}`, at = nowMs();
        const items = q.lines.map((l) => ({ productId: l.productId, title: l.title, image: l.image, unitPriceKobo: l.unitPriceKobo, qty: l.qty, lineKobo: l.lineKobo, unit: l.unit, unitSize: l.unitSize }));
        // A TRADER OF THE APP (or a shop customer) buying at the counter and paying there: { buyerId } puts the sale on
        // their account - in their orders in the app, with its receipt, in "buy again" and on their statement - as one
        // bought in the app would be. Without it, a sale is the shop's own as before (a name and a phone, if given).
        const buyerUid = req.body.buyerId ? String(req.body.buyerId) : '';
        if (buyerUid && !idOk(buyerUid)) return fail(res, 400, 'Customer not found');
        // A NUMBER THE SHOP ALREADY KNOWS, typed for a sale to nobody's account: it is asked, not guessed - put on that
        // customer's account (where they see it, with their other purchases), or sold as a walk-in sale knowingly
        // ({ walkIn: true }). Else the same person's purchases end up half on their account and half on nobody's.
        if (!buyerUid && req.body.walkIn !== true && mobileOf(req.body.customerPhone)) {
          const known = await phoneTaken([mobileOf(req.body.customerPhone)], '');
          if (known && !known.joinedTo) {
            const msg = `The number ${known.number} is ${known.profile.shopName || known.name || 'a customer'}'s. Put the sale on their account, or sell it as a walk-in sale.`;
            return res.status(409).json(answer(res, { error: msg, message: msg, customer: known }));
          }
        }
        // VAT, if the company charges it, is inside what was actually paid: it comes down with a discount
        const vat = q.subtotalKobo > 0 ? Math.round(vatIn(q, settings) * total / q.subtotalKobo) : 0;
        const ref = db.doc(`store_orders/${id}`);
        let made = false;
        const out = await db.runTransaction(async (tx) => {
          made = false;
          const had = await tx.get(ref);
          if (had.exists) return '';   // this very sale, sent again
          const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
          const snaps = [];
          for (const r of refs) snaps.push(await tx.get(r));
          const bSnap = buyerUid ? await tx.get(buyerRef(buyerUid)) : null;
          if (buyerUid && !bSnap.exists) return 'Customer not found';
          const b = bSnap ? bSnap.data() : null;
          // (a shop record joined to an app account is that account now; an account being deleted takes no new orders)
          if (b && b.joinedTo) return 'This shop record has been joined to an app account: find the customer again by their number';
          if (b && b.erased && b.offline) return 'This customer was forgotten at their asking: make a new record if they come back';
          if (b && deletingNow(b)) return 'This account is being deleted, so nothing more can be put on it';
          if (snaps.some((s, i) => !s.exists || s.data().active === false || Math.max(0, Number(s.data().stock) || 0) < items[i].qty)) return 'Some of these goods have just sold out. Check the basket.';
          snaps.forEach((s, i) => tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) - items[i].qty, updatedAt: at }));
          logMoves(tx, items, snaps, 'SOLD', -1, id, req.uid);
          tx.set(db.doc(`store_payments/HAND-${id}-${key}`), { orderId: id, buyerId: buyerUid, by: 'ADMIN', byUid: req.uid, note: 'Sold at the counter', method: how.method, reference: how.reference, amountKobo: total, appliedKobo: total, open: false, at });
          tx.set(ref, { channel: 'COUNTER', soldByUid: req.uid, buyerId: buyerUid, buyerEmail: b ? b.email || '' : '', buyerName: b ? clip(b.name, 80) || textOf(req.body.customerName, 80) : textOf(req.body.customerName, 80),
            buyerPhone: b ? b.phone || '' : mobileOf(req.body.customerPhone) || clip(req.body.customerPhone, 20).replace(/[^0-9+]/g, ''), shopName: b ? clip(b.shopName, 80) : '', market: b ? clip(b.market, 80) : '',
            items, subtotalKobo: q.subtotalKobo, discountKobo: discount, discountByUid: discount > 0 ? req.uid : '', deliveryKobo: 0, totalKobo: total, delivery: { method: 'PICKUP', address: '', note: '' },
            status: 'DELIVERED', createdAt: at, updatedAt: at, payBy: 0, paidAt: at, paidKobo: total, deliveredAt: at, stockTaken: true,
            paidBy: 'HAND', paidMethod: how.method, paidReference: how.reference, paidNote: clip(req.body.note, 300) || 'Sold at the counter', paidByUid: req.uid,
            vatKobo: vat, vatBp: settings.tax.vatEnabled ? settings.tax.vatBp : 0,
            timeline: [{ status: 'DELIVERED', text: 'Sold at the counter', at }] });
          made = true;
          return '';
        });
        if (out) return fail(res, 400, out);
        if (made) { forgetProducts(); await numberQuietly(id); }
        // the trader is told it is on their account, with its receipt (and so would know if someone used their name)
        if (made && buyerUid) await tell(buyerUid, 'COUNTER_SOLD', { amount: naira(total) }, id, id);
        res.json({ ok: true, orderId: id, totalKobo: total });
      } catch (e) { oops(res, 'counter sale', e); }
    });

    // The sale on credit (see creditAtCounter). The order is like any taken on credit in the app - pay: 'CREDIT', owed
    // until paid, a day to pay, its total added to what the customer owes, in ONE transaction with the stock - and like
    // any sale at the counter: handed over at once (DELIVERED), named STO-C<key>, sold by whoever is at the till. What
    // is paid now is the first payment on it, with a receipt of its own. A trader of the app is told at once, in the app:
    // goods put on their account that they did not take are seen the same day.
    async function counterOnCredit(req, res) {
      const uid = String(req.body.buyerId || '');
      if (!idOk(uid)) return fail(res, 400, 'Choose the customer who is taking it on credit');
      const paidNow = req.body.paidNowKobo === undefined || req.body.paidNowKobo === null || req.body.paidNowKobo === '' ? 0 : wholeKobo(req.body.paidNowKobo);
      if (!(paidNow >= 0)) return fail(res, 400, 'What is paid now is not an amount');
      const how = paidNow > 0 ? handHow(req.body) : null;
      if (typeof how === 'string') return fail(res, 400, how);
      const { q, settings } = await counterBasket(req.body);
      if (q.problems.length) return fail(res, 400, q.problems[0]);
      const discount = counterDiscount(req, q);
      if (typeof discount === 'string') return fail(res, 400, discount);
      const total = q.subtotalKobo - discount;
      if (!(total > 0)) return fail(res, 400, 'A sale cannot come to nothing');
      if (req.body.expectTotalKobo !== undefined && wholeKobo(req.body.expectTotalKobo) !== total) return fail(res, 409, 'The price has changed. Check the new total.');
      if (!shopOnly(uid)) await accountHeal(uid);
      const pre = await creditAtCounter(req, uid, total, settings);
      if (pre.problem) return fail(res, pre.problem === 'Customer not found' ? 404 : (pre.problem.startsWith('Only a manager') ? 403 : 400), pre.problem);
      const key = /^[0-9a-f]{16,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
      const id = `STO-C${key.toUpperCase()}`, at = nowMs();
      const items = q.lines.map((l) => ({ productId: l.productId, title: l.title, image: l.image, unitPriceKobo: l.unitPriceKobo, qty: l.qty, lineKobo: l.lineKobo, unit: l.unit, unitSize: l.unitSize }));
      const vat = q.subtotalKobo > 0 ? Math.round(vatIn(q, settings) * total / q.subtotalKobo) : 0;
      const ref = db.doc(`store_orders/${id}`), pRef = db.doc(`store_payments/HAND-${id}-${key}`);
      let made = false, days = 7;
      const out = await db.runTransaction(async (tx) => {
        made = false;
        const had = await tx.get(ref);
        if (had.exists) return had.data().buyerId === uid && had.data().pay === 'CREDIT' ? '' : 'This sale has already been made another way. Start a new sale.';   // this very sale, sent again
        const bSnap = await tx.get(buyerRef(uid));
        const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
        const snaps = [];
        for (const r of refs) snaps.push(await tx.get(r));
        // (checked again here, where it counts: what was looked at before may have changed since)
        if (!bSnap.exists) return 'Customer not found';
        const b = bSnap.data();
        if (deletingNow(b)) return 'This account is being deleted, so it cannot buy on credit now';
        if (creditStateOf(b) !== 'APPROVED') return 'This customer has not been allowed credit';
        const limit = Math.max(0, wholeKobo(b.creditLimitKobo) || 0), owed = owedOf(b);
        if (owed + total - paidNow > limit) return `This is more than the credit this customer has left (${naira(Math.max(0, limit - owed))})`;
        if (snaps.some((sn, i) => !sn.exists || sn.data().active === false || Math.max(0, Number(sn.data().stock) || 0) < items[i].qty)) return 'Some of these goods have just sold out. Check the basket.';
        days = Math.min(90, Math.max(1, Math.floor(Number(b.creditTermDays)) || 7));
        snaps.forEach((sn, i) => tx.update(refs[i], { stock: Math.max(0, Number(sn.data().stock) || 0) - items[i].qty, updatedAt: at }));
        logMoves(tx, items, snaps, 'SOLD', -1, id, req.uid);
        const order = { channel: 'COUNTER', soldByUid: req.uid, buyerId: uid, buyerEmail: b.email || '', buyerName: clip(b.name, 80) || textOf(req.body.customerName, 80), buyerPhone: b.phone || '', shopName: clip(b.shopName, 80), market: clip(b.market, 80),
          // who carried the goods away, if not the customer themselves (a son, a driver): written on the sale
          collectedBy: clip(req.body.collectedBy, 80),
          items, subtotalKobo: q.subtotalKobo, discountKobo: discount, discountByUid: discount > 0 ? req.uid : '', deliveryKobo: 0, totalKobo: total, delivery: { method: 'PICKUP', address: clip(b.address, 200), city: '', state: clip(b.state, 60), note: '' },
          status: 'DELIVERED', createdAt: at, updatedAt: at, payBy: 0, deliveredAt: at, stockTaken: true,
          pay: 'CREDIT', creditState: 'OWED', creditDueAt: at + days * 86400000, creditTermDays: days, creditPaidKobo: 0, creditPayments: [],
          vatKobo: vat, vatBp: settings.tax.vatEnabled ? settings.tax.vatBp : 0,
          timeline: [{ status: 'DELIVERED', text: `Taken at the shop on credit. To be paid within ${days} days.`, at }] };
        if (paidNow > 0) {
          Object.assign(order, afterPayment(order, paidNow, 'ADMIN', how));
          tx.set(pRef, { orderId: id, buyerId: uid, by: 'ADMIN', byUid: req.uid, note: 'Paid at the counter', method: how.method, reference: how.reference, amountKobo: paidNow, appliedKobo: paidNow, open: false, at });
        }
        tx.set(ref, order);
        tx.update(buyerRef(uid), Object.assign({ owedKobo: owed + total - paidNow, updatedAt: at }, b.deleting ? { deleting: null } : {}));
        made = true;
        return '';
      });
      if (out) return fail(res, out === 'Customer not found' ? 404 : 400, out);
      if (made) {
        forgetProducts();
        await numberQuietly(id);
        await tell(uid, 'COUNTER_CREDIT', { amount: naira(total - paidNow), days }, id, id);
      }
      res.json({ ok: true, orderId: id, totalKobo: total, onCredit: true });
    }

    // ---- THE TILL, CLOSED AT THE END OF THE DAY. What each member of staff took in by hand that day - and handed back -
    // by the way it came (cash, transfer, POS), against what they count. The surest way a shop finds money gone missing.
    // Worked out from what is already recorded: every payment taken by hand (store_payments, by: 'ADMIN', byUid), every
    // return's money handed back (store_returns.given) and every cancelled order's (store_orders.handedBack). A Lagos day.
    const TILL_WAYS = ['CASH', 'TRANSFER', 'POS'];
    const LAGOS_DAY = 3600000;   // Lagos is an hour ahead of UTC, all year
    const tillDayStart = (v) => (realDay(v) ? Date.parse(v + 'T00:00:00Z') - LAGOS_DAY : NaN);
    const tillDayOf = (at) => new Date(at + LAGOS_DAY).toISOString().slice(0, 10);
    // Everything of one day that moved money by hand, asked of Firestore BY ITS TIME - the day's payments, the returns
    // whose money was handed back that day, the cancelled orders whose money was handed back that day - however many
    // there have been before. (Until 17 December 2026 each kind was read up to 2,000 at a time in no set order, which
    // would have begun to leave out today's once there were more.)
    async function dayOfMoney(day) {
      const from = tillDayStart(day), to = from + 86400000, slack = 60000;   // (a refund's time and its record's are written a moment apart)
      const [pays, rets, cancelled] = await Promise.all([
        db.collection('store_payments').where('at', '>=', from).where('at', '<', to).limit(20000).get(),
        db.collection('store_returns').where('refundedAt', '>=', from - slack).where('refundedAt', '<', to + slack).limit(20000).get(),
        db.collection('store_orders').where('handedBackAt', '>=', from).where('handedBackAt', '<', to).limit(20000).get()]);
      const inDay = (at) => at >= from && at < to;
      return { day,
        pays: pays.docs.map((d) => d.data()).filter((p) => p.by === 'ADMIN' && inDay(p.at) && idOk(p.byUid)),
        given: rets.docs.map((d) => d.data().given).filter((g) => g && inDay(g.at) && idOk(g.byUid)),
        handed: cancelled.docs.map((d) => d.data().handedBack).filter((h) => h && inDay(h.at) && idOk(h.byUid)) };
    }
    function tillOf(uid, m) {
      const inn = { CASH: 0, TRANSFER: 0, POS: 0 }, out = { CASH: 0, TRANSFER: 0, POS: 0 };
      const way = (x) => (TILL_WAYS.includes(x) ? x : 'CASH');
      let sales = 0, payments = 0, handBacks = 0;
      m.pays.forEach((p) => { if (p.byUid !== uid) return; inn[way(p.method)] += wholeKobo(p.amountKobo) || 0; payments += 1; if (p.note === 'Sold at the counter') sales += 1; });
      m.given.concat(m.handed).forEach((g) => { if (g.byUid !== uid) return; out[way(g.method)] += wholeKobo(g.amountKobo) || 0; handBacks += 1; });
      const expected = {};
      TILL_WAYS.forEach((w) => { expected[w] = inn[w] - out[w]; });
      return { day: m.day, uid, in: inn, out, expected, payments, sales, handBacks };
    }
    // What a till shows. A CLOSED day says, beside its closing, what moved after it was closed (money taken or handed back
    // once the person had counted) - a closing at midday no longer reads as "matched" for the whole day. A day NOT yet
    // closed, shown to the person who is to count it, says how many payments there were but not the amounts: they count
    // first, and see what was expected only when they close (a "blind count").
    function tillShown(t, c, blind) {
      if (c) {
        const after = {};
        TILL_WAYS.forEach((w) => { after[w] = t.expected[w] - (c.expected ? c.expected[w] || 0 : 0); });
        return Object.assign(t, { closed: c, afterClose: after });
      }
      if (blind) return Object.assign(t, { in: null, out: null, expected: null, blind: true, closed: null });
      return Object.assign(t, { closed: null });
    }
    const tillRef = (day, uid) => db.doc(`store_tills/${day}_${uid}`);
    // One person's day: their own (counted blind until it is closed), or - for those who handle money - anyone's.
    app.get('/api/admin/store/till', adminLimit, adminAuth, async (req, res) => {
      try {
        const day = realDay(String(req.query.day || '')) ? String(req.query.day) : tillDayOf(nowMs()), uid = String(req.query.uid || req.uid);
        if (!idOk(uid)) return fail(res, 400, 'Choose whose till');
        if (uid !== req.uid && !may(req, 'payments')) return fail(res, 403, 'Only your own till');
        const [m, c] = await Promise.all([dayOfMoney(day), tillRef(day, uid).get()]);
        res.json({ till: tillShown(tillOf(uid, m), c.exists ? c.data() : null, uid === req.uid) });
      } catch (e) { oops(res, 'till', e); }
    });
    // CLOSING ONE'S OWN TILL: { day, counted: { CASH, TRANSFER, POS }, note }. What is expected is worked out here, at the
    // closing, and kept beside what was counted, with the difference. Once a day; it is not changed afterwards.
    app.post('/api/admin/store/till/close', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const day = String(req.body.day || '');
        if (!realDay(day) || tillDayStart(day) > nowMs()) return fail(res, 400, 'Choose the day to close');
        const counted = {}, given = req.body.counted && typeof req.body.counted === 'object' && !Array.isArray(req.body.counted) ? req.body.counted : {};
        for (const w of TILL_WAYS) {
          const v = wholeKobo(given[w] === undefined ? 0 : given[w]);
          if (!(v >= 0)) return fail(res, 400, 'Write what was counted for each way of paying (0 for none)');
          counted[w] = v;
        }
        const t = tillOf(req.uid, await dayOfMoney(day)), at = nowMs();
        const diff = {};
        TILL_WAYS.forEach((w) => { diff[w] = counted[w] - t.expected[w]; });
        const note = clip(req.body.note, 300), short = TILL_WAYS.some((w) => diff[w] !== 0);
        // (what was expected is not said before the closing, nor by how much it was missed: only that it was, so that the
        // count is made again, not fitted to a figure)
        if (short && note.length < 3) return fail(res, 400, 'What was counted does not match what was recorded. Count again, and if it still does not match, say why in the note');
        const out = await db.runTransaction(async (tx) => {
          const had = await tx.get(tillRef(day, req.uid));
          if (had.exists) return 'This day has already been closed';
          tx.set(tillRef(day, req.uid), { day, uid: req.uid, expected: t.expected, in: t.in, out: t.out, counted, difference: diff, note, closedAt: at, payments: t.payments, handBacks: t.handBacks });
          return '';
        });
        if (out) return fail(res, 409, out);
        if (short) await tellAdmins('TILL_SHORT', { who: req.uid, day });
        res.json({ ok: true, difference: diff, expected: t.expected });
      } catch (e) { oops(res, 'till close', e); }
    });
    // Every till of a day, for those who handle money: closed or not, and what each came to (one's own, before it is
    // closed, counted blind like anyone's).
    app.get('/api/admin/store/tills', adminLimit, adminAuth, async (req, res) => {
      try {
        const day = realDay(String(req.query.day || '')) ? String(req.query.day) : tillDayOf(nowMs());
        const [m, closed] = await Promise.all([dayOfMoney(day), db.collection('store_tills').where('day', '==', day).limit(500).get()]);
        const people = new Set();
        m.pays.concat(m.given, m.handed).forEach((x) => people.add(x.byUid));
        closed.docs.forEach((d) => people.add(d.data().uid));
        const list = [...people].sort(), staff = list.length ? await db.getAll(...list.map((uid) => db.doc(`store_staff/${uid}`))) : [];
        const tills = list.map((uid, i) => {   // (no staff record: the owner, who is no member of the staff)
          const c = closed.docs.find((d) => d.data().uid === uid);
          return Object.assign(tillShown(tillOf(uid, m), c ? c.data() : null, uid === req.uid), { name: staff[i] && staff[i].exists ? clip(staff[i].data().name, 80) : '' });
        });
        res.json({ day, tills });
      } catch (e) { oops(res, 'tills', e); }
    });

    // ---- DEBT BY AGE: what is owed on credit, by how long past its day to pay it is - not yet due, 1-30 days late,
    // 31-60, 61-90, more than 90 - customer by customer, the latest first. For following up, above all customers of the
    // shop alone, who have no app to be reminded in.
    const AGES = ['NOT_DUE', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS'];
    const ageOf = (due, now) => { const late = Math.floor((now - due) / 86400000); return late < 1 ? 'NOT_DUE' : late <= 30 ? 'D1_30' : late <= 60 ? 'D31_60' : late <= 90 ? 'D61_90' : 'D90_PLUS'; };
    app.get('/api/admin/store/credit-ageing', adminLimit, adminAuth, async (req, res) => {
      try {
        const now = nowMs(), owed = { docs: await owedOrders() };
        const by = new Map(), total = {};
        AGES.forEach((a) => { total[a] = 0; });
        owed.docs.forEach((d) => {
          const o = d.data(), left = remainingOf(o);
          if (o.pay !== 'CREDIT' || !(left > 0) || !idOk(o.buyerId)) return;
          const age = ageOf(o.creditDueAt || 0, now);
          if (!by.has(o.buyerId)) { const k = {}; AGES.forEach((a) => { k[a] = 0; }); by.set(o.buyerId, { uid: o.buyerId, ages: k, owedKobo: 0, oldestDueAt: 0, orders: 0, name: o.buyerName || '', shopName: o.shopName || '', phone: o.buyerPhone || '' }); }
          const c = by.get(o.buyerId);
          c.ages[age] += left; c.owedKobo += left; c.orders += 1; total[age] += left;
          if (age !== 'NOT_DUE' && (!c.oldestDueAt || o.creditDueAt < c.oldestDueAt)) c.oldestDueAt = o.creditDueAt;
        });
        // the customer's own record says who they are now (a name or number corrected since the order)
        const list = [...by.values()].sort((a, b) => (a.oldestDueAt || Infinity) - (b.oldestDueAt || Infinity) || b.owedKobo - a.owedKobo).slice(0, 500);
        // the customers' own records, all asked for at once (not one after another)
        const recs = list.length ? await db.getAll(...list.map((c) => buyerRef(c.uid))) : [];
        list.forEach((c, i) => { const b = recs[i]; if (b && b.exists) Object.assign(c, { name: b.data().name || c.name, shopName: b.data().shopName || c.shopName, phone: b.data().phone || c.phone, offline: b.data().offline === true && shopOnly(c.uid) }); });
        res.json({ at: now, total, customers: list });
      } catch (e) { oops(res, 'credit ageing', e); }
    });

    // ---- customers of the shop alone (see shopOnly)
    // Someone who buys at the shop and has no app: a record is made for them, with the credit the company gives them -
    // { name, shopName, phone, market, state, address, limitKobo, termDays, note, key }. ONE RECORD A PHONE NUMBER: a number
    // that is already a trader's in the app, or another shop customer's, is refused (a second record would be a second
    // limit for one person). The number is held by store_shop_phones/<number> in the same transaction, so two made at
    // once cannot both take it. `key`: sent twice, it is one customer.
    // A PERSON MAY HAVE MORE THAN ONE NUMBER: a shop customer's record holds up to three - `phone`, and `otherPhones`
    // (written one per line, or with commas). Every one of them is held, and every one is checked.
    const MAX_PHONES = 3;
    // whether giving a shop customer a limit of [kobo] is the owner's alone (the security rule above), for this caller
    const ownersCall = (req, s, kobo) => !may(req, 'owner') && s.security.ownerCreditAboveKobo !== null && kobo >= s.security.ownerCreditAboveKobo;
    const phonesOf = (b) => [...new Set([phoneOf(b && b.phone)].concat(Array.isArray(b && b.otherPhones) ? b.otherPhones.map(phoneOf) : []).filter(Boolean))];
    const shopCustomerOf = (body) => {
      const name = textOf(body.name, 80), phone = mobileOf(body.phone);
      if (!isName(name)) return 'Write the customer\'s name';
      if (!phone) return 'Write the customer\'s phone number (like 08031234567, or +44 7700 900123 outside Nigeria)';
      const raw = Array.isArray(body.otherPhones) ? body.otherPhones : String(body.otherPhones || '').split(/[\n,;]+/);
      const others = [];
      for (const r of raw.map((x) => String(x).trim()).filter(Boolean)) {
        const p = mobileOf(r);
        if (!p) return `"${clip(r, 20)}" is not a mobile number (outside Nigeria, write it with its country code, like +44 7700 900123)`;
        if (p !== phone && !others.includes(p)) others.push(p);
      }
      if (others.length > MAX_PHONES - 1) return `A customer can have at most ${MAX_PHONES} phone numbers`;
      return { name, phone, otherPhones: others, shopName: textOf(body.shopName, 80), market: textOf(body.market, 80), state: textOf(body.state, 60), address: textOf(body.address, 200) };
    };
    // the record that already has one of these numbers - an app trader's (as they wrote it), or a shop customer's (any
    // of its numbers: the number is held) - or null
    async function phoneTaken(phones, except) {
      for (const phone of phones) {
        const held = await db.doc(`store_shop_phones/${phone}`).get();
        if (held.exists && held.data().uid !== except) { const o = await buyerRef(held.data().uid).get(); if (o.exists) return Object.assign(adminBuyerView(o.id, o.data()), { number: phone }); }
        for (const form of formsOf(phone)) {
          const got = await db.collection('store_buyers').where('phone', '==', form).limit(5).get();
          const other = got.docs.find((d) => d.id !== except && !d.data().joinedTo);
          if (other) return Object.assign(adminBuyerView(other.id, other.data()), { number: phone });
        }
      }
      return null;
    }
    const takenWords = (b) => `The number ${b.number} is already ${b.offline ? 'a shop customer\'s' : 'a trader\'s in the app'}: ${b.profile.shopName || b.name || 'another customer'}. Use that record${b.offline ? '' : ', or join the two'}.`;
    // the numbers a record holds, moved in a transaction from what it held [was] to what it holds now [now]
    const moveLocks = async (tx, uid, was, now) => {
      const add = now.filter((p) => !was.includes(p)), drop = was.filter((p) => !now.includes(p));
      const held = [];
      for (const p of add) held.push(await tx.get(db.doc(`store_shop_phones/${p}`)));
      let taken = null;
      for (const h of held.filter((x) => x.exists && x.data().uid !== uid)) { if ((await tx.get(buyerRef(h.data().uid))).exists) { taken = h; break; } }   // (held for a record since deleted: free)
      if (taken) return `The number ${taken.id} has just been given to another customer. Find them by the number.`;
      return () => { const at = nowMs(); add.forEach((p) => tx.set(db.doc(`store_shop_phones/${p}`), { uid, at })); drop.forEach((p) => tx.delete(db.doc(`store_shop_phones/${p}`))); };
    };
    app.post('/api/admin/store/shop-customers', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const who = shopCustomerOf(req.body);
        if (typeof who === 'string') return fail(res, 400, who);
        const limitKobo = wholeKobo(req.body.limitKobo), termDays = Number(req.body.termDays);
        if (!(limitKobo > 0 && limitKobo <= MAX_ORDER_KOBO)) return fail(res, 400, 'Give the most this customer may owe at one time');
        if (!(Number.isInteger(termDays) && termDays >= 1 && termDays <= 90)) return fail(res, 400, 'Give the days allowed to pay (1 to 90)');
        const key = /^[0-9a-f]{16,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(10).toString('hex');
        const uid = 'SHOP-' + crypto.createHash('sha256').update('shop-customer|' + key).digest('hex').slice(0, 20).toUpperCase();
        const ref = buyerRef(uid), phones = phonesOf(who), waits = ownersCall(req, await getStoreSettings(), limitKobo);
        const first = await ref.get();
        if (first.exists) return res.json({ customer: adminBuyerView(uid, first.data()) });   // this very customer, sent again
        const taken = await phoneTaken(phones, uid);
        if (taken) return fail(res, 409, takenWords(taken));
        // SOMEONE BY THE SAME NAME ALREADY (an app trader, or a customer of the shop) - with another number: shown first, so
        // that a trader of the app who comes to the counter is found, not made again. Made anyway when the company says
        // it is someone else ({ confirmNew: true }).
        if (req.body.confirmNew !== true) {
          const W = wordsOf(who.name, who.shopName || '');
          const need = Math.min(2, W.size);
          const rows = need ? (await everyCustomerName()).filter((r) => r.id !== uid && [...W].filter((w) => r.words.includes(w)).length >= need) : [];
          const snaps = await Promise.all(rows.slice(0, 5).map((r) => buyerRef(r.id).get()));
          const alike = snaps.filter((d) => d.exists && !d.data().joinedTo).map((d) => adminBuyerView(d.id, d.data()));
          if (alike.length) {
            const msg = 'Someone by this name is already a customer. If it is them, use their record; if it is someone else, make the new one anyway.';
            return res.status(409).json(answer(res, { error: msg, message: msg, alike }));
          }
        }
        const at = nowMs();
        const out = await db.runTransaction(async (tx) => {
          const had = await tx.get(ref);
          if (had.exists) return '';
          const go = await moveLocks(tx, uid, [], phones);
          if (typeof go === 'string') return go;
          go();
          // (made by someone other than the owner, with a limit the rule gives the owner: it is a REQUEST, for the owner to
          // answer as any request for credit - it can buy nothing until then)
          tx.set(ref, Object.assign({}, who, { offline: true, email: '', createdAt: at, createdBy: req.uid, updatedAt: at, owedKobo: 0 },
            waits ? { creditState: 'REQUESTED', creditRequestedAt: at, creditLimitKobo: limitKobo, creditTermDays: termDays, creditMessage: `Made at the shop with a limit of ${naira(limitKobo)} and ${termDays} days to pay: waiting for the owner. ${clip(req.body.note, 200)}`.trim() }
              : { creditState: 'APPROVED', creditLimitKobo: limitKobo, creditTermDays: termDays, creditDecidedAt: at, creditDecidedBy: req.uid, creditNote: clip(req.body.note, 300) }));
          return '';
        });
        if (out) return fail(res, 409, out);
        forgetNames();
        res.json({ customer: adminBuyerView(uid, (await ref.get()).data()), waiting: waits });
      } catch (e) { oops(res, 'admin shop customer', e); }
    });
    // A shop customer's details, corrected: { name, shopName, phone, otherPhones, market, state, address }. Their credit is
    // changed where any trader's is (POST /buyers/:uid/credit). Only a record the shop made, and not one already joined
    // to an app account: an app trader writes their own details.
    app.post('/api/admin/store/shop-customers/:uid', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!shopOnly(req.params.uid)) return fail(res, 404, 'Customer not found');
        const who = shopCustomerOf(req.body);
        if (typeof who === 'string') return fail(res, 400, who);
        const ref = buyerRef(req.params.uid), snap = await ref.get();
        if (!snap.exists || snap.data().offline !== true) return fail(res, 404, 'Customer not found');
        if (snap.data().joinedTo) return fail(res, 400, 'This record has been joined to an app account: its details are the app account\'s now');
        if (snap.data().erased) return fail(res, 400, 'This customer was forgotten at their asking: make a new record if they come back');
        const phones = phonesOf(who), was = phonesOf(snap.data());
        const taken = await phoneTaken(phones.filter((p) => !was.includes(p)), req.params.uid);
        if (taken) return fail(res, 409, takenWords(taken));
        const out = await db.runTransaction(async (tx) => {
          const now = await tx.get(ref);
          if (!now.exists) return 'Customer not found';
          const go = await moveLocks(tx, req.params.uid, phonesOf(now.data()), phones);
          if (typeof go === 'string') return go;
          go();
          tx.update(ref, Object.assign({}, who, { updatedAt: nowMs(), updatedBy: req.uid }));
          return '';
        });
        if (out) return fail(res, out === 'Customer not found' ? 404 : 409, out);
        forgetNames();
        res.json({ customer: adminBuyerView(req.params.uid, (await ref.get()).data()) });
      } catch (e) { oops(res, 'admin shop customer edit', e); }
    });

    // FORGETTING A CUSTOMER OF THE SHOP ALONE, at their asking (the right to have one's data erased - an app user deletes
    // their own account; one who has no app can only ask the shop). The owner's to do ({ confirm: true }), and only when
    // they owe nothing. Who they were - name, shop, numbers, address - goes; the record stays, marked, for the books (its
    // sales and payments are the company's records and keep what their papers say); the numbers are let go.
    app.post('/api/admin/store/shop-customers/:uid/forget', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!shopOnly(req.params.uid)) return fail(res, 404, 'Customer not found');
        if (req.body.confirm !== true) return fail(res, 400, 'Confirm that the customer asked to be forgotten');
        const ref = buyerRef(req.params.uid);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists || snap.data().offline !== true) return 'Customer not found';
          const x = snap.data();
          if (x.joinedTo) return 'This record has been joined to an app account: the person deletes that account in the app';
          if (x.erased) return '';
          if (owedOf(x) > 0) return `This customer still owes ${naira(owedOf(x))}. They can be forgotten once it is paid.`;
          const locks = [];
          for (const p of phonesOf(x)) locks.push([p, await tx.get(db.doc(`store_shop_phones/${p}`))]);
          locks.forEach(([p, l]) => { if (l.exists && l.data().uid === req.params.uid) tx.delete(db.doc(`store_shop_phones/${p}`)); });
          tx.update(ref, { name: '', shopName: '', phone: '', otherPhones: [], address: '', market: '', state: '', creditState: 'NONE', creditMessage: '', creditNote: '',
            erased: true, erasedAt: nowMs(), erasedBy: req.uid, updatedAt: nowMs() });
          return '';
        });
        if (out) return fail(res, /not found/.test(out) ? 404 : 400, out);
        forgetNames();
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin shop customer forget', e); }
    });

    // ---- ONE PERSON, TWO RECORDS: a shop customer who later opens the app
    // A person who bought at the shop on credit, then opened the app, has two records: the shop's (their debts, their
    // limit) and their app account (empty). Left so, they could be given credit twice. Three things stop it:
    //  1. an app account whose number is held by a shop customer cannot be given credit of its own (POST /buyers/:uid/credit);
    //  2. before giving an app account credit, the company is shown the shop customers who may be the same person - by
    //     any number, or by a name or shop name alike (GET /buyers/:uid/alike) - for a person with another number;
    //  3. the two are JOINED (POST /buyers/:uid/join): everything of the shop record moves to the app account.
    // Joining is never done by itself: someone could write another's number in the app to take their record. The company
    // does it, by hand, having seen that it is the same person.
    const COMMON = new Set(['and', 'the', 'sons', 'son', 'store', 'stores', 'shop', 'enterprise', 'enterprises', 'ventures', 'venture', 'global', 'nigeria', 'nig', 'ltd', 'limited', 'company', 'co', 'int', 'international', 'trading', 'general', 'merchant', 'merchants', 'alhaji', 'alh', 'hajiya', 'malam', 'mallam', 'mr', 'mrs', 'dr', 'chief', 'mama', 'baba']);
    // A shop customer's ACCOUNT CODE, printed on their statement: the first eight of their record's hex, "ABCD-1234". A
    // customer who later opens the app says it (or shows the paper), and the company finds that very record by it. It
    // finds; it joins nothing - joining is still done by hand, as below.
    const codeOf = (uid) => (shopOnly(uid) ? uid.slice(5, 9).toUpperCase() + '-' + uid.slice(9, 13).toUpperCase() : '');
    const CODE = /^[0-9A-F]{4}-?[0-9A-F]{4}$/i;
    // (Hausa letters read as their plain ones, and an apostrophe joins - "Ɗanjuma" is "danjuma", "Sa'adu" is "saadu" - as when
    // finding a customer by name, below; before, they were cut out and "Ɗanjuma" became "anjuma")
    const wordsOf = (...xs) => new Set(xs.join(' ').toLowerCase().replace(/ɗ/g, 'd').replace(/ƙ/g, 'k').replace(/ɓ/g, 'b').replace(/ƴ/g, 'y').replace(/['’ʼ]/g, '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !COMMON.has(w)));
    // (for a customer who has no app - or one who asks the shop: the owner's to give)
    app.get('/api/admin/store/buyers/:uid/data', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        if (!(await buyerRef(req.params.uid).get()).exists) return fail(res, 404, 'Trader not found');
        res.json(await myData(req.params.uid));
      } catch (e) { oops(res, 'admin buyer data', e); }
    });
    app.get('/api/admin/store/buyers/:uid/alike', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.uid) || shopOnly(req.params.uid)) return fail(res, 404, 'Trader not found');
        const snap = await buyerRef(req.params.uid).get();
        if (!snap.exists) return fail(res, 404, 'Trader not found');
        const b = snap.data(), q = clip(req.query.q, 80);
        // asked by the company (a name or a number it types), or else: the trader's own numbers and names
        const code = q && CODE.test(q) ? (q.slice(0, 4) + '-' + q.slice(-4)).toUpperCase() : '';
        const phones = q ? [phoneOf(q)].filter(Boolean) : phonesOf(b), words = q ? (phoneOf(q) || code ? new Set() : wordsOf(q)) : wordsOf(b.name || '', b.shopName || '');
        // every shop record, however many (until 17 December 2026: the first 1,000)
        const all = await everyWhere('store_buyers', 'offline', true);
        const found = [];
        all.forEach((d) => {
          const x = d.data();
          if (x.joinedTo) return;
          const byCode = !!code && codeOf(d.id) === code, byNumber = phonesOf(x).some((p) => phones.includes(p)), mine = wordsOf(x.name || '', x.shopName || '');
          const same = [...words].filter((w) => mine.has(w));
          if (byCode || byNumber || same.length) found.push(Object.assign(adminBuyerView(d.id, x), { why: byCode ? 'CODE' : byNumber ? 'NUMBER' : 'NAME', alike: same, code: codeOf(d.id) }));
        });
        const rank = { CODE: 0, NUMBER: 1, NAME: 2 };
        found.sort((a, b2) => (a.why === b2.why ? b2.alike.length - a.alike.length : rank[a.why] - rank[b2.why]));
        res.json({ alike: found.slice(0, 20) });
      } catch (e) { oops(res, 'admin alike', e); }
    });
    // JOIN a shop record [shopUid] to the app account [:uid] - { shopUid, limitKobo, termDays, confirm: true }. In ONE
    // transaction: every order, payment and return of the shop record becomes the app account's; what it owes is added
    // to what the account owes; the account takes the credit given here (the company states it again: the two may have
    // had a limit each, and one person has one); all its numbers are held for the account; the shop record is closed
    // (`joinedTo`), kept so that what happened can be seen. Papers already given keep their numbers, dates and names.
    // WALK-IN SALES THAT WERE THEIRS: sales at the counter to nobody's account, with one of this customer's numbers written on
    // them (made before the till asked, or sold as walk-ins then) - listed, and put on the account by hand, one by one as the
    // company sees fit: then they are in the person's orders, "buy again" and papers like every other. Paid sales only (a
    // walk-in sale is always paid there): no debt moves. The paper keeps its number, date and the name written then.
    const walkInsOf = async (b) => {
      const out = new Map();
      for (const p of phonesOf(b)) {
        for (const form of formsOf(p)) {
          for (const d of (await db.collection('store_orders').where('buyerPhone', '==', form).limit(100).get()).docs) {
            const o = d.data();
            if (o.channel === 'COUNTER' && !o.buyerId) out.set(d.id, { id: d.id, createdAt: o.createdAt || 0, totalKobo: o.totalKobo || 0, buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '', invoiceNo: o.invoiceNo || '', status: o.status || '' });
          }
        }
      }
      return [...out.values()].sort((a, c) => c.createdAt - a.createdAt);
    };
    app.get('/api/admin/store/buyers/:uid/walk-ins', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        const snap = await buyerRef(req.params.uid).get();
        if (!snap.exists || snap.data().joinedTo) return fail(res, 404, 'Trader not found');
        res.json({ sales: await walkInsOf(snap.data()) });
      } catch (e) { oops(res, 'admin walk-ins', e); }
    });
    app.post('/api/admin/store/buyers/:uid/walk-ins', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const uid = String(req.params.uid || '');
        if (!idOk(uid)) return fail(res, 404, 'Trader not found');
        const ids = Array.isArray(req.body.orderIds) ? [...new Set(req.body.orderIds.map(String))].slice(0, 50) : [];
        if (!ids.length || !ids.every(idOk)) return fail(res, 400, 'Choose the sales to put on the account');
        const snap = await buyerRef(uid).get();
        if (!snap.exists || snap.data().joinedTo) return fail(res, 404, 'Trader not found');
        if (deletingNow(snap.data())) return fail(res, 409, 'This account is being deleted, so nothing more can be put on it');
        const B = snap.data(), mine = new Set(phonesOf(B)), at = nowMs();
        let moved = 0;
        for (const id of ids) {
          const pays = (await db.collection('store_payments').where('orderId', '==', id).limit(20).get()).docs.map((d) => db.doc(`store_payments/${d.id}`));
          const ok = await db.runTransaction(async (tx) => {
            const o = await tx.get(db.doc(`store_orders/${id}`));
            const ps = [];
            for (const r of pays) ps.push(await tx.get(r));
            // only a walk-in sale, still nobody's, with one of THIS customer's numbers on it
            if (!o.exists || o.data().channel !== 'COUNTER' || o.data().buyerId || !mine.has(phoneOf(o.data().buyerPhone))) return false;
            tx.update(db.doc(`store_orders/${id}`), { buyerId: uid, buyerEmail: B.email || '', shopName: o.data().shopName || B.shopName || '', attachedAt: at, attachedBy: req.uid, updatedAt: at });
            ps.forEach((p, i) => { if (p.exists && !p.data().buyerId) tx.update(pays[i], { buyerId: uid }); });
            return true;
          });
          if (ok) moved += 1;
        }
        if (!moved) return fail(res, 400, 'None of these is a walk-in sale with this customer\'s number');
        res.json({ ok: true, moved });
      } catch (e) { oops(res, 'admin walk-ins attach', e); }
    });
    // "Not the same person": an ask to be joined (above, PUT /api/store/me) put aside by the company. The number stays the shop customer's.
    app.post('/api/admin/store/buyers/:uid/join-ask', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const uid = String(req.params.uid || '');
        if (!idOk(uid) || shopOnly(uid)) return fail(res, 404, 'Trader not found');
        if (req.body.dismiss !== true) return fail(res, 400, 'Choose what to do');
        const ref = buyerRef(uid), snap = await ref.get();
        if (!snap.exists) return fail(res, 404, 'Trader not found');
        const B = snap.data(), put = [(B.joinAsk || {}).shopUid].concat((B.maybeSame || {}).shopUids || []).filter(Boolean);
        // (remembered: the same shop record is not put to the company again as maybe this person)
        await ref.update({ joinAsk: null, joinAskAt: 0, maybeSame: null, maybeSameAt: 0, notSameAs: [...new Set((Array.isArray(B.notSameAs) ? B.notSameAs : []).concat(put))].slice(-20),
          joinAskDismissed: { at: nowMs(), by: req.uid, shopUid: put[0] || '' }, updatedAt: nowMs() });
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin join ask', e); }
    });
    app.post('/api/admin/store/buyers/:uid/join', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const uid = String(req.params.uid || ''), shopUid = String(req.body.shopUid || '');
        if (!idOk(uid) || shopOnly(uid)) return fail(res, 404, 'Trader not found');
        if (!shopOnly(shopUid)) return fail(res, 404, 'Customer not found');
        if (req.body.confirm !== true) return fail(res, 400, 'Confirm that this is the same person');
        const limitKobo = wholeKobo(req.body.limitKobo), termDays = Number(req.body.termDays);
        if (!(limitKobo > 0 && limitKobo <= MAX_ORDER_KOBO)) return fail(res, 400, 'Give the most this trader may owe at one time');
        if (!(Number.isInteger(termDays) && termDays >= 1 && termDays <= 90)) return fail(res, 400, 'Give the days allowed to pay (1 to 90)');
        const sRef0 = buyerRef(shopUid);
        // ONE PERSON, ONE LIMIT, here too: joining gives the app account credit, so not while another app account with one
        // of the two records' numbers already has credit (or owes) - the same check as giving credit (POST /buyers/:uid/credit)
        {
          const [s0, a0] = await Promise.all([sRef0.get(), buyerRef(uid).get()]);
          const other = await sameNumberWithCredit(uid, [...new Set([].concat(s0.exists ? phonesOf(s0.data()) : [], a0.exists ? phonesOf(a0.data()) : []))]);
          if (other) return fail(res, 409, `The number ${other.number} is also given by another app account (${other.shopName || 'no shop name'}) that has credit or owes. One person has one limit: join the shop record to that account, or settle which account is theirs first.`);
        }
        // JOINING GIVES CREDIT too: whoever is not the owner may join the two only at no more than the larger limit either
        // already had from the company (a shop record still waiting for the owner has none) - else a made-up shop customer,
        // joined to any app account, would carry credit the owner never gave
        if (!may(req, 'owner')) {
          const [s0, a0] = await Promise.all([sRef0.get(), buyerRef(uid).get()]);
          const had = Math.max(...[s0, a0].map((x) => (x.exists && creditStateOf(x.data()) === 'APPROVED' ? wholeKobo(x.data().creditLimitKobo) || 0 : 0)));
          if (limitKobo > had) return fail(res, 403, `Only the owner can give more credit by joining than either record already had (${naira(had)})`);
        }
        // WHAT WAS GATHERED MUST STILL BE ALL THERE IS. Orders, payments and returns are gathered first, outside the
        // transaction; a sale or a payment on the shop record between the gathering and the join would be left behind on a
        // closed record (its debt moved, the order not). So the shop record is looked at first, and the join goes ahead only
        // if it has not changed since (what it owes, and when it last changed): else everything is gathered again.
        for (let round = 0; round < 3; round++) {
          const seen = await sRef0.get();
          if (!seen.exists) return fail(res, 404, 'Customer not found');
          const mark = `${owedOf(seen.data())}|${seen.data().updatedAt || 0}`;
          // (the receipts of payments towards the debt too: else the trader's receipts from their shop days stay on the closed
          // record, out of their sight in the app and off the list on their card)
          const [orders, pays, rets, rcpts] = await Promise.all([
            db.collection('store_orders').where('buyerId', '==', shopUid).get(),
            db.collection('store_payments').where('buyerId', '==', shopUid).get(),
            db.collection('store_returns').where('buyerId', '==', shopUid).get(),
            db.collection('store_debt_receipts').where('buyerId', '==', shopUid).get()]);
          const refs = [].concat(orders.docs.map((d) => db.doc(`store_orders/${d.id}`)), pays.docs.map((d) => db.doc(`store_payments/${d.id}`)), rets.docs.map((d) => db.doc(`store_returns/${d.id}`)),
            rcpts.docs.map((d) => db.doc(`store_debt_receipts/${d.id}`)));
          if (refs.length > 400) return fail(res, 400, 'This record has too much to join in one go. Ask for help.');
          const aRef = buyerRef(uid), sRef = buyerRef(shopUid);
          let told = null;
          const out = await db.runTransaction(async (tx) => {
            const a = await tx.get(aRef), sh = await tx.get(sRef);
            if (sh.exists && `${owedOf(sh.data())}|${sh.data().updatedAt || 0}` !== mark) return 'CHANGED';
            const docs = [];
            for (const r of refs) docs.push(await tx.get(r));
            if (!a.exists) return 'Trader not found';
            if (!sh.exists || sh.data().offline !== true) return 'Customer not found';
            if (sh.data().joinedTo) return 'This shop record has already been joined';
            if (deletingNow(a.data())) return 'This account is being deleted, so it cannot be joined now';
            const A = a.data(), S = sh.data(), phones = phonesOf(S), mine = phonesOf(A);
            // the shop record's numbers, held from now on for the app account (it may not take one held by someone else)
            const locks = [];
            for (const p of phones) locks.push(await tx.get(db.doc(`store_shop_phones/${p}`)));
            let other = null;
            for (const l of locks.filter((x) => x.exists && x.data().uid !== shopUid && x.data().uid !== uid)) { if ((await tx.get(buyerRef(l.data().uid))).exists) { other = l; break; } }
            if (other) return `The number ${other.id} is held by another customer`;
            const at = nowMs();
            docs.forEach((d, i) => { if (d.exists && d.data().buyerId === shopUid) tx.update(refs[i], { buyerId: uid, joinedFrom: shopUid }); });
            phones.forEach((p) => tx.set(db.doc(`store_shop_phones/${p}`), { uid, at }));
            const owed = owedOf(A) + owedOf(S);
            // what the app account has not written yet (the person's name, where they are) is taken from the shop's record
            const fill = {};
            ['name', 'shopName', 'market', 'state', 'address'].forEach((k) => { if (!String(A[k] || '').trim() && String(S[k] || '').trim()) fill[k] = S[k]; });
            tx.update(aRef, { ...fill, owedKobo: owed, otherPhones: phones.filter((p) => !mine.includes(p)).concat(Array.isArray(A.otherPhones) ? A.otherPhones : []).filter((p, i, xs) => xs.indexOf(p) === i).slice(0, MAX_PHONES),
              // (a hold on either record stays a hold on the one they become: joining is not a way round it - the hold is lifted where it is put, under Credit)
              creditState: [A, S].some((x) => creditStateOf(x) === 'SUSPENDED') ? 'SUSPENDED' : 'APPROVED', creditLimitKobo: limitKobo, creditTermDays: termDays, creditDecidedAt: at, creditDecidedBy: req.uid, creditNote: clip(req.body.note, 300) || `Joined with shop record ${shopUid}`,
              joined: (Array.isArray(A.joined) ? A.joined : []).concat([{ from: shopUid, at, by: req.uid }]).slice(-10), joinAsk: null, joinAskAt: 0, maybeSame: null, maybeSameAt: 0, updatedAt: at });
            tx.update(sRef, { joinedTo: uid, joinedAt: at, joinedBy: req.uid, owedKobo: 0, creditState: 'NONE', updatedAt: at });
            told = { amount: naira(owedOf(S)), moved: docs.slice(0, orders.docs.length).filter((d) => d.exists && d.data().buyerId === shopUid).length };
            return '';
          });
          if (out === 'CHANGED') continue;   // something was sold or paid meanwhile: gather it all again
          if (out) return fail(res, /not found/.test(out) ? 404 : 409, out);
          forgetNames();
          await tell(uid, 'ACCOUNT_JOINED', told);
          return res.json({ ok: true, orders: told.moved, onHold: creditStateOf((await buyerRef(uid).get()).data() || {}) === 'SUSPENDED' });
        }
        fail(res, 409, 'This customer\'s record kept changing while it was being joined. Try again in a moment.');
      } catch (e) { oops(res, 'admin join', e); }
    });

    // A customer's account with the shop, for the company - every order on credit, every payment, what is owed - to
    // print or send: a shop customer has no app to read it in.
    app.get('/api/admin/store/buyers/:uid/statement', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        const b = await buyerRef(req.params.uid).get();
        if (!b.exists) return fail(res, 404, 'Trader not found');
        const st = await statementOf(req.params.uid), s = await getStoreSettings(), x = b.data();
        const seller = sellerOf(s);
        res.json(Object.assign({ statement: Object.assign(st, { at: nowMs(), seller,
          buyer: { name: x.name || '', shopName: x.shopName || '', phone: x.phone || '', address: x.address || '' }, limitKobo: wholeKobo(x.creditLimitKobo) || 0, termDays: x.creditTermDays || 0, officer: s.profile.officer || '', accountCode: codeOf(req.params.uid) }) },
          req.query.pictures === '1' ? { pictures: await paperPictures(s, [seller.logo, seller.seal]) } : {}));
      } catch (e) { oops(res, 'admin statement', e); }
    });

    // ---- discount codes (see "discount codes", above)
    app.get('/api/admin/store/coupons', adminLimit, adminAuth, async (req, res) => {
      try { res.json({ coupons: (await db.collection('store_coupons').limit(300).get()).docs.map((d) => couponView(d.id, d.data())).sort((a, b) => a.code.localeCompare(b.code)) }); } catch (e) { oops(res, 'admin coupons', e); }
    });
    // Makes a code, or changes one: { code, kind: 'PERCENT' | 'AMOUNT', value, minSubtotalKobo, maxDiscountKobo, startsOn, endsOn, maxUses, active, note }.
    // value: for PERCENT, 1 to 90; for AMOUNT, kobo. How often it has been used is never set from here.
    app.post('/api/admin/store/coupons', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const code = clip(req.body.code, 20).toUpperCase().replace(/\s+/g, '');
        if (!couponCodeOk(code)) return fail(res, 400, 'A code is 3 to 20 letters and digits');
        const kind = req.body.kind === 'AMOUNT' ? 'AMOUNT' : (req.body.kind === 'PERCENT' ? 'PERCENT' : '');
        if (!kind) return fail(res, 400, 'Choose per cent or an amount');
        const value = wholeKobo(req.body.value);
        if (kind === 'PERCENT' ? !(value >= 1 && value <= 90) : !(value >= 100 && value <= MAX_ORDER_KOBO)) return fail(res, 400, kind === 'PERCENT' ? 'A discount is from 1 to 90 per cent' : 'Write the amount of the discount');
        const whole = (v) => (v === undefined || v === null || v === '' ? 0 : wholeKobo(v));
        const min = whole(req.body.minSubtotalKobo), most = whole(req.body.maxDiscountKobo), uses = whole(req.body.maxUses);
        if (!(min >= 0) || !(most >= 0) || !(uses >= 0)) return fail(res, 400, 'The limits are not amounts');
        // (the shop's day is Nigeria's: it begins at midnight in Lagos, an hour before midnight UTC)
        // (none given: no such limit; one given that is no day: said)
        const dayAt = (v, end) => (v === undefined || v === null || v === '' ? 0 : realDay(v) ? Date.parse(v + 'T00:00:00Z') - 3600000 + (end ? DAY_MS : 0) : NaN);
        const startsAt = dayAt(req.body.startsOn, false), endsAt = dayAt(req.body.endsOn, true);   // (the last day is included)
        // (a day that is no day - "2026-13-45" has the shape of one - is said, not kept as nothing at all)
        if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return fail(res, 400, 'Write the days as dates');
        if (startsAt && endsAt && !(startsAt < endsAt)) return fail(res, 400, 'The first day must be before the last');
        const ref = db.doc(`store_coupons/${code}`), had = await ref.get();
        await ref.set(Object.assign(had.exists ? had.data() : { uses: 0, createdAt: nowMs(), createdBy: req.uid },
          { kind, value, minSubtotalKobo: min, maxDiscountKobo: most, startsAt, endsAt, maxUses: uses, active: req.body.active !== false, note: clip(req.body.note, 200), updatedAt: nowMs(), updatedBy: req.uid }));
        res.json({ coupon: couponView(code, (await ref.get()).data()) });
      } catch (e) { oops(res, 'admin coupon save', e); }
    });

    // ---- goods returned (see "goods returned", above)
    // ?status=OPEN (the default: those still to be dealt with) or ALL: the newest 200, newest first
    app.get('/api/admin/store/goods-returns', adminLimit, adminAuth, async (req, res) => {
      try {
        const snap = await db.collection('store_returns').orderBy('createdAt', 'desc').limit(200).get();
        const all = snap.docs.map((d) => returnView(d.id, d.data()));
        res.json({ returns: req.query.status === 'ALL' ? all : all.filter((r) => RETURN_OPEN.includes(r.status)) });
      } catch (e) { oops(res, 'admin goods returns', e); }
    });
    // The company's answer to a request: { action: 'approve' | 'reject', note }. A refusal has to say
    // why - the buyer reads it. One that was approved can still be refused when the goods come back
    // and are not as was said.
    app.post('/api/admin/store/goods-returns/:id/decide', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!retIdOk(req.params.id)) return fail(res, 404, 'Return not found');
        const action = String(req.body.action || ''), note = clip(req.body.note, 300);
        if (action !== 'approve' && action !== 'reject') return fail(res, 400, 'Choose to approve or to refuse');
        if (action === 'reject' && note.length < 3) return fail(res, 400, 'Say why the return is refused: the buyer reads it');
        const rRef = db.doc(`store_returns/${req.params.id}`);
        const first = await rRef.get();
        if (!first.exists) return fail(res, 404, 'Return not found');
        const oRef = db.doc(`store_orders/${first.data().orderId}`);
        const to = action === 'approve' ? 'APPROVED' : 'REJECTED';
        const out = await db.runTransaction(async (tx) => {
          const rs = await tx.get(rRef), os = await tx.get(oRef);
          const r = rs.data();
          if (r.status === to) return '';   // said twice
          if (!(r.status === 'REQUESTED' || (r.status === 'APPROVED' && to === 'REJECTED'))) return 'This return has already been dealt with';
          tx.update(rRef, { status: to, answer: note, decidedAt: nowMs(), decidedBy: req.uid, updatedAt: nowMs(), log: did(r, req.uid, to, r.status, to, note) });
          if (os.exists) tx.update(oRef, { returnStatus: to, returnNote: note, updatedAt: nowMs(),
            timeline: step(os.data(), os.data().status, to === 'APPROVED' ? 'Return approved. Send or bring the goods back to the shop.' : 'Return refused: ' + note) });
          return 'done';
        });
        if (out && out !== 'done') return fail(res, 400, out);
        if (out === 'done') await tell(first.data().buyerId, to === 'APPROVED' ? 'RETURN_APPROVED' : 'RETURN_REJECTED', {}, first.data().orderId);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin return decide', e); }
    });
    // THE GOODS ARE BACK and have been looked at: { restock, refundKobo, note }.
    //   restock: true puts them back into stock (false: damaged, not for sale again).
    //   refundKobo: what is given back for them - if not sent, what they cost on the order. Never
    //     more than that plus the order's delivery fee (the company may choose to return that too).
    // The money goes back the way it came, decided here from the order and from nothing the page says:
    //   - paid through Paystack: a refund there of exactly this amount, followed up until it arrives;
    //   - paid to the company by hand: the company returns it, then records that (/refunded);
    //   - taken on credit: taken off what is still owed on the order; anything beyond that (the
    //     trader had already paid it) is returned by the company by hand.
    // Only a return that is APPROVED can be completed, and completing it moves it on - so a second
    // tap, or the same request sent again, gives back nothing more.
    app.post('/api/admin/store/goods-returns/:id/received', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!retIdOk(req.params.id)) return fail(res, 404, 'Return not found');
        const restock = req.body.restock === true, note = clip(req.body.note, 300);
        // refundBy: not sent - the way the money came. 'HAND' - the company chooses to return it itself
        // (by bank transfer or in cash, recorded with its evidence at /refunded) although it was paid
        // through Paystack. 'PAYSTACK' - said outright; refused if it was not paid there.
        const refundBy = String(req.body.refundBy || '').toUpperCase();
        if (!['', 'HAND', 'PAYSTACK'].includes(refundBy)) return fail(res, 400, 'Choose how the money goes back: through Paystack, or by the company itself');
        const given = !(req.body.refundKobo === undefined || req.body.refundKobo === null || req.body.refundKobo === '');
        const asked = given ? wholeKobo(req.body.refundKobo) : 0;
        if (given && !(asked >= 0)) return fail(res, 400, 'The refund is not an amount');
        const rRef = db.doc(`store_returns/${req.params.id}`);
        const first = await rRef.get();
        if (!first.exists) return fail(res, 404, 'Return not found');
        const orderId = first.data().orderId, oRef = db.doc(`store_orders/${orderId}`), pRef = db.doc(`store_payments/${orderId}`);
        let state = '', way = '', hand = 0, amount = 0;
        const out = await db.runTransaction(async (tx) => {
          state = ''; way = ''; hand = 0; amount = 0;
          const rs = await tx.get(rRef), os = await tx.get(oRef), ps = await tx.get(pRef);
          const r = rs.data();
          if (r.status !== 'APPROVED') return 'Only a return that was approved, and whose goods have come back, can be completed';
          if (!os.exists) return 'The order of this return is missing';
          if (os.data().chargebackOpen === true) return 'The buyer\'s bank is disputing this order\'s payment at Paystack. Answer the dispute there first: no money goes back here while it is open.';
          const o = os.data(), items = Array.isArray(r.items) ? r.items : [];
          // the delivery fee may be given back with the goods - once: what an earlier return of this order gave of it is not given again
          const value = items.reduce((sum, it) => sum + (it.lineKobo || 0), 0), most = value + Math.max(0, (o.deliveryKobo || 0) - (o.returnDeliveryKobo || 0));
          amount = given ? asked : value;
          if (amount > most) return `No more than ${naira(most)} can be given back for these goods`;
          // NEVER MORE, IN ALL, THAN THE ORDER CAME TO - whatever earlier returns of it have already given back
          const gone = Math.max(0, o.returnedKobo || 0);
          if (amount > Math.max(0, (o.totalKobo || 0) - gone)) return `Only ${naira(Math.max(0, (o.totalKobo || 0) - gone))} of this order has not already been given back`;
          // choosing another way than the money came by is said why (kept with the return)
          if (refundBy === 'HAND' && o.pay !== 'CREDIT' && o.paidBy !== 'HAND' && note.length < 5) return 'Write why the money is not going back through Paystack';
          const credit = o.pay === 'CREDIT';
          if (refundBy === 'PAYSTACK' && (credit || o.paidBy === 'HAND')) return 'This order was not paid through Paystack, so its money cannot go back that way';
          const bSnap = credit && idOk(o.buyerId) ? await tx.get(buyerRef(o.buyerId)) : null;
          const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
          const snaps = [];
          for (const ref of refs) snaps.push(await tx.get(ref));
          // (every read of a transaction comes before its first write)
          let offDebt = 0;
          const qtyBack = Object.assign({}, o.returnedQty || {});
          items.forEach((it) => { qtyBack[it.productId] = (qtyBack[it.productId] || 0) + (it.qty || 0); });
          const change = { returnRefundKobo: amount, returnedQty: qtyBack, returnsDone: (o.returnsDone || 0) + 1, returnDeliveryKobo: (o.returnDeliveryKobo || 0) + Math.max(0, amount - value), updatedAt: nowMs() };
          if (amount === 0) way = 'NONE';
          else if (credit) {
            offDebt = o.creditState === 'OWED' ? Math.min(amount, remainingOf(o)) : 0;
            hand = amount - offDebt;
            way = hand > 0 ? 'HAND' : 'CREDIT';
            if (offDebt > 0) {
              Object.assign(change, afterPayment(o, offDebt, 'RETURN'));
              if (bSnap && bSnap.exists) tx.update(buyerRef(o.buyerId), { owedKobo: Math.max(0, owedOf(bSnap.data()) - offDebt), updatedAt: nowMs() });
            }
          } else if (o.paidBy === 'HAND') { way = 'HAND'; hand = amount; change.returnedKobo = gone + amount; }
          else if (refundBy === 'HAND') {
            // paid through Paystack, returned by the company itself: still never more than was paid
            if (amount > (o.paidKobo || 0) - gone) return `Only ${naira(Math.max(0, (o.paidKobo || 0) - gone))} of what was paid for this order is left to give back`;
            way = 'HAND'; hand = amount; change.returnedKobo = gone + amount;
          } else {
            // through Paystack: not more than was paid there, and never while another refund of this payment is on its way
            if (amount > (o.paidKobo || 0) - gone) return `Only ${naira(Math.max(0, (o.paidKobo || 0) - gone))} of what was paid for this order is left to give back`;
            // the payment's own record of what is going back: made by the first return, used again by a later
            // one ONLY when the one before has wholly arrived - what was asked of Paystack before is kept (refs)
            const p = ps.exists ? ps.data() : null;
            if (p && (p.open === true || !p.returnId || p.by !== 'PAYSTACK')) return 'A refund of this order\'s payment is already on record. Ask a developer to look at it before giving back more.';
            way = 'PAYSTACK'; change.returnedKobo = gone + amount;
            if (p) tx.update(pRef, { returnId: req.params.id, appliedKobo: Math.max(0, (p.appliedKobo || 0) - amount), returnKobo: amount, laterKobo: 0, open: true, state: '', refundRef: '', attempts: 0, askedAt: 0, toldFailed: false, toldSlow: false,
              openedAt: nowMs(), refs: (Array.isArray(p.refs) ? p.refs : []).concat(p.refundRef ? [p.refundRef] : []).slice(-30) });
            else tx.set(pRef, { orderId, buyerId: o.buyerId || '', by: 'PAYSTACK', returnId: req.params.id, amountKobo: o.paidKobo || 0, appliedKobo: (o.paidKobo || 0) - amount, returnKobo: amount, laterKobo: 0, returnedKobo: 0,
              open: true, state: '', refundRef: '', attempts: 0, askedAt: 0, at: nowMs() });
          }
          state = way === 'PAYSTACK' ? 'REFUNDING' : (way === 'HAND' ? 'REFUND_DUE' : 'REFUNDED');
          // GOODS GO BACK INTO STOCK ONLY HERE - when they have come back and were found fit to sell.
          // Ones that were not are written down apart (RETURNED_UNSELLABLE): they change no stock and
          // no account - what they cost stays where the sale put it, in the cost of goods sold.
          if (restock) {
            snaps.forEach((p, i) => { if (p.exists) tx.update(refs[i], { stock: Math.max(0, Number(p.data().stock) || 0) + items[i].qty, updatedAt: nowMs() }); });
            logMoves(tx, items, snaps, 'RETURNED', 1, orderId, req.uid);
          } else {
            items.forEach((it, i) => { if (snaps[i].exists && it.qty > 0) tx.set(db.doc(`store_stock_moves/${moveId()}`), { productId: it.productId, title: clip(it.title || snaps[i].data().title, 140), kind: 'RETURNED_UNSELLABLE', qty: 0, count: it.qty,
              after: Math.max(0, Number(snaps[i].data().stock) || 0), unitCostKobo: Math.max(0, wholeKobo(snaps[i].data().costKobo) || 0), valueKobo: 0, ref: orderId, byUid: req.uid, note: clip(note, 200), at: nowMs() }); });
          }
          const words = way === 'PAYSTACK' ? `Your goods were received. ${naira(amount)} is being sent back to you.`
            : way === 'HAND' ? `Your goods were received. The shop will return ${naira(hand)} to you.${offDebt > 0 ? ` ${naira(offDebt)} was taken off what you owe.` : ''}`
              : way === 'CREDIT' ? `Your goods were received. ${naira(offDebt)} was taken off what you owe.` : 'Your goods were received.';
          tx.update(rRef, { log: did(r, req.uid, 'RECEIVED', 'APPROVED', state, note), status: state, way, refundBy, refundKobo: amount, offDebtKobo: offDebt, handKobo: hand, restocked: restock, inspectNote: note, receivedAt: nowMs(), receivedBy: req.uid, updatedAt: nowMs() });
          tx.update(oRef, Object.assign(change, { returnStatus: state, timeline: step(o, o.status, words) }));
          return '';
        });
        if (out) return fail(res, 400, out);
        if (restock) forgetProducts();
        if (way === 'CREDIT' || (way === 'HAND' && amount > hand)) await numberQuietly(orderId);
        // the goods are back and what is given for them is fixed: the credit note gets its number
        if (amount > 0) await noteQuietly(req.params.id);
        if (way === 'PAYSTACK') { await returnPayment(orderId).catch((e) => log.error('store: return refund', orderId, e.message)); await syncReturn(req.params.id).catch(() => {}); }
        else await tell(first.data().buyerId, 'RETURN_RECEIVED', { amount: naira(amount), hand: way === 'HAND' }, orderId);
        res.json({ ok: true, status: state, way, handKobo: hand, refundKobo: amount });
      } catch (e) { oops(res, 'admin return received', e); }
    });
    // "The company has given the money back" for a refund it had to return by hand: { method,
    // reference, note } - how, as for a payment received by hand. Who and when are kept.
    app.post('/api/admin/store/goods-returns/:id/refunded', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!retIdOk(req.params.id)) return fail(res, 404, 'Return not found');
        const how = handHow(req.body), note = clip(req.body.note, 300);
        if (typeof how === 'string') return fail(res, 400, how.replace('was received', 'was returned').replace('the payment', 'the money'));
        // EVIDENCE, and a person's word for it. Money the company hands back itself is real only when
        // it has left the company: whoever records it says so outright (confirmed), and says to whom.
        //   by transfer: the bank, the account's name, its number (ONLY ITS LAST FOUR DIGITS ARE KEPT), the transfer's reference;
        //   in cash: the name of the person it was handed to.
        // paidOn: the day it was done, if not today. proof: a picture (a transfer slip, a signed note), uploaded from the page.
        if (how.method === 'POS') return fail(res, 400, 'Money is handed back by bank transfer or in cash');
        if (req.body.confirmed !== true) return fail(res, 400, 'Confirm that the money has really reached the buyer before recording it');
        const ev = {};
        if (how.method === 'TRANSFER') {
          const bankName = clip(req.body.bankName, 60), accountName = clip(req.body.accountName, 80), number = String(req.body.accountNumber || '').replace(/\s/g, '');
          if (bankName.length < 2 || accountName.length < 2) return fail(res, 400, 'Write the bank and the name of the account the money was sent to');
          if (!/^\d{10}$/.test(number)) return fail(res, 400, 'The account number is ten digits');
          Object.assign(ev, { bankName, accountName, accountLast4: number.slice(-4) });
        } else {
          const receivedBy = clip(req.body.receivedBy, 80);
          if (receivedBy.length < 2) return fail(res, 400, 'Write the name of the person the cash was handed to');
          ev.receivedBy = receivedBy;
        }
        const today = new Date(nowMs() + 3600000).toISOString().slice(0, 10), paidOn = String(req.body.paidOn || today);
        if (!realDay(paidOn) || paidOn > today) return fail(res, 400, 'The day the money was returned is not a day up to today');
        const proof = keepFile(String(req.body.proof || ''), '');
        if (req.body.proof && !proof) return fail(res, 400, 'The proof must be a picture uploaded from this page');
        Object.assign(ev, { paidOn, proof });
        const twoAbove = (await getStoreSettings()).security.twoPeopleAboveKobo;
        const rRef = db.doc(`store_returns/${req.params.id}`);
        const first = await rRef.get();
        if (!first.exists) return fail(res, 404, 'Return not found');
        const oRef = db.doc(`store_orders/${first.data().orderId}`);
        const out = await db.runTransaction(async (tx) => {
          const rs = await tx.get(rRef), os = await tx.get(oRef);
          const r = rs.data();
          if (r.status === 'REFUNDED' && r.given) return '';   // said twice
          if (r.status !== 'REFUND_DUE') return 'There is no refund to hand back on this return';
          // TWO PEOPLE for a large one: whoever completed the return (and so decided the amount) does not also record that it was paid
          if (twoAbove !== null && (r.handKobo || 0) >= twoAbove && r.receivedBy === req.uid) return 'A hand-back of this size is recorded by someone other than the person who completed the return';
          tx.update(rRef, { log: did(r, req.uid, 'REFUND_RECORDED', 'REFUND_DUE', 'REFUNDED', `${how.method} ${naira(r.handKobo || 0)}${note ? ': ' + note : ''}`), status: 'REFUNDED', refundedAt: nowMs(), updatedAt: nowMs(), given: Object.assign({ method: how.method, reference: how.reference, note, byUid: req.uid, at: nowMs(), amountKobo: r.handKobo || 0 }, ev) });
          if (os.exists) tx.update(oRef, { returnStatus: 'REFUNDED', updatedAt: nowMs(), timeline: step(os.data(), os.data().status, 'The shop has returned your money for the goods you sent back') });
          return 'done';
        });
        if (out && out !== 'done') return fail(res, 400, out);
        if (out === 'done') await tell(first.data().buyerId, 'RETURN_REFUNDED', { amount: naira(first.data().handKobo || 0) }, first.data().orderId);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin return refunded', e); }
    });

    // What is waiting for the company right now, as numbers: the admin page opens on this, and shows
    // them beside each list's name. Counting only - nothing is read but what is counted or summed.
    app.get('/api/admin/store/summary', adminLimit, adminAuth, async (req, res) => {
      try {
        const orders = { where: (...a) => db.collection('store_orders').where(...a) };   // each question asked of the collection afresh
        const counted = ['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'REFUND_PENDING', 'AWAITING_PAYMENT'];
        const howMany = async (q) => (await q.count().get()).data().count;
        const [byState, owedDocs, asking, returning, goods, returnsAsked, returnsDue] = await Promise.all([
          Promise.all(counted.map((s) => howMany(orders.where('status', '==', s)))),
          owedOrders().then((docs) => ({ docs })),
          howMany(db.collection('store_buyers').where('creditState', '==', 'REQUESTED')),
          howMany(db.collection('store_payments').where('open', '==', true)),
          allProducts(),
          howMany(db.collection('store_returns').where('status', '==', 'REQUESTED')),
          howMany(db.collection('store_returns').where('status', '==', 'REFUND_DUE')),
        ]);
        const states = {};
        counted.forEach((s, i) => { states[s] = byState[i]; });
        let owedKobo = 0, overdue = 0;
        owedDocs.docs.forEach((d) => { const o = d.data(); owedKobo += remainingOf(o); if ((o.creditDueAt || 0) < nowMs()) overdue += 1; });
        const onSale = goods.filter((p) => p.active !== false);
        res.json({
          orders: states, owed: { count: owedDocs.docs.length, kobo: owedKobo, overdue }, creditRequests: asking, returns: returning,
          // goods being returned: how many requests wait for an answer, and how many refunds the company has still to hand back
          goodsReturns: { asked: returnsAsked, due: returnsDue },
          // "low": fewer left than three times the least that can be ordered - time to restock
          products: { onSale: onSale.length, soldOut: onSale.filter((p) => (Number(p.stock) || 0) < minQtyOf(p)).length,
            low: onSale.filter((p) => { const s = Number(p.stock) || 0; return s >= minQtyOf(p) && s < minQtyOf(p) * 3; }).length },
        });
      } catch (e) { oops(res, 'admin summary', e); }
    });

    // ?status=PAID (or ALL): the 100 newest
    app.get('/api/admin/store/orders', adminLimit, adminAuth, async (req, res) => {
      try {
        // ?q= : find an order whatever state it is in and however old - by its own name ("STO-..."),
        // or by the phone number the buyer gave (as they typed it, or in its other common spellings).
        // The lists below show the newest hundred of a state; this is how an older one is found.
        const q = clip(req.query.q, 40);
        if (q) {
          const found = new Map();
          const name = q.toUpperCase().replace(/\s+/g, '');
          if (idOk(name) && /^STO-/.test(name)) { const d = await db.doc(`store_orders/${name}`).get(); if (d.exists) found.set(d.id, d.data()); }
          const digits = q.replace(/[^\d]/g, '');
          if (digits.length >= 7 && digits.length <= 15) {
            const local = digits.startsWith('234') ? '0' + digits.slice(3) : digits;                 // 0803...
            const abroad = local.startsWith('0') ? '234' + local.slice(1) : digits;                   // 234803...
            for (const phone of new Set([q, digits, local, abroad, '+' + abroad])) {
              const hits = await db.collection('store_orders').where('buyerPhone', '==', phone).limit(50).get();
              hits.docs.forEach((d) => found.set(d.id, d.data()));
            }
          }
          const rows = [...found].map(([id, o]) => adminOrderView(id, o)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 100);
          return res.json({ orders: rows, search: q });
        }
        const want = String(req.query.status || 'PAID');
        // OWED is not a state an order is in but a debt on it: orders taken on credit and not yet paid for
        const docs = want === 'OWED' ? await listInOrder('store_orders', 'creditState', 'OWED', 'createdAt', 'desc', 100, 300)
          : STATUSES.includes(want) ? await listInOrder('store_orders', 'status', want, 'createdAt', 'desc', 100, 300)
          : (await db.collection('store_orders').orderBy('createdAt', 'desc').limit(100).get()).docs;
        res.json({ orders: docs.map((d) => adminOrderView(d.id, d.data())) });
      } catch (e) { oops(res, 'admin orders', e); }
    });
    // WHAT WAS SOLD between two days: ?from=&to= (times in milliseconds; `to` not included).
    // Totals for the company to read, and one row per order for a spreadsheet. An order counts in
    // the period it was MADE in. Money is in kobo, as everywhere. At most 5,000 orders are read: a
    // longer period says so (`more: true`) and gives no totals, since a total of part would mislead.
    app.get('/api/admin/store/report', adminLimit, adminAuth, async (req, res) => {
      try {
        const from = wholeKobo(req.query.from), to = wholeKobo(req.query.to);
        if (!(from > 0) || !(to > from) || to - from > 400 * 86400000) return fail(res, 400, 'Choose a first and a last day, at most a year apart');
        const LIMIT = 5000;
        const snap = await db.collection('store_orders').where('createdAt', '>=', from).where('createdAt', '<', to).orderBy('createdAt', 'asc').limit(LIMIT + 1).get();
        if (snap.docs.length > LIMIT) return res.json({ more: true, rows: [], totals: null });
        const SOLD = ['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED'];
        const totals = { orders: 0, soldKobo: 0, goodsKobo: 0, deliveryKobo: 0, paidNowKobo: 0, onCreditKobo: 0, creditPaidKobo: 0, creditOwedKobo: 0, cancelled: 0, refundedKobo: 0, unpaid: 0 };
        const rows = snap.docs.map((d) => {
          const o = d.data(), sold = SOLD.includes(o.status), credit = o.pay === 'CREDIT';
          if (sold) {
            totals.orders++; totals.soldKobo += o.totalKobo || 0; totals.goodsKobo += o.subtotalKobo || 0; totals.deliveryKobo += o.deliveryKobo || 0;
            if (credit) { totals.onCreditKobo += o.totalKobo || 0; totals.creditPaidKobo += paidOf(o); totals.creditOwedKobo += o.creditState === 'OWED' ? remainingOf(o) : 0; } else totals.paidNowKobo += o.totalKobo || 0;
          } else if (o.status === 'REFUNDED' || o.status === 'REFUND_PENDING') totals.refundedKobo += o.paidKobo || o.totalKobo || 0;
          else if (o.status === 'CANCELLED') totals.cancelled++;
          else totals.unpaid++;   // never paid: waiting, or run out of time
          return { id: d.id, createdAt: o.createdAt || 0, status: o.status || '', pay: credit ? 'CREDIT' : 'PAYSTACK', buyerName: o.buyerName || '', shopName: o.shopName || '', buyerPhone: o.buyerPhone || '',
            state: (o.delivery && o.delivery.state) || '', method: (o.delivery && o.delivery.method) || '', items: (Array.isArray(o.items) ? o.items : []).map((it) => `${it.qty} x ${it.title}`).join('; '),
            subtotalKobo: o.subtotalKobo || 0, deliveryKobo: o.deliveryKobo || 0, totalKobo: o.totalKobo || 0, creditPaidKobo: credit ? paidOf(o) : 0, creditOwedKobo: credit && o.creditState === 'OWED' ? remainingOf(o) : 0 };
        });
        res.json({ more: false, rows, totals });
      } catch (e) { oops(res, 'report', e); }
    });

    // Moves an order one step on: { status, tracking?, note? }
    app.post('/api/admin/store/orders/:id/status', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const to = String(req.body.status || ''), tracking = clip(req.body.tracking, 120), note = clip(req.body.note, 300), carrier = clip(req.body.carrier, 60);
        const ref = db.doc(`store_orders/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const o = snap.data();
          if (!(NEXT[o.status] || []).includes(to)) return 'not allowed';
          const method = o.delivery && o.delivery.method;
          if (to === 'READY_FOR_PICKUP' && method !== 'PICKUP') return 'This order is to be delivered, not collected';
          if (to === 'SHIPPED' && method === 'PICKUP') return 'This order is to be collected, not delivered';
          const words = { PROCESSING: 'We are preparing your order', SHIPPED: 'Your order is on its way' + (tracking ? ` (tracking: ${tracking})` : ''), READY_FOR_PICKUP: 'Your order is ready to collect', DELIVERED: method === 'PICKUP' ? 'Collected' : 'Delivered' };
          tx.update(ref, Object.assign({ status: to, updatedAt: nowMs(), timeline: step(o, to, words[to]) }, to === 'DELIVERED' ? { deliveredAt: nowMs() } : {}, tracking ? { tracking } : {}, note ? { note } : {},
            o.stage ? { stage: '' } : {}, carrier ? { track: Object.assign({}, o.track || {}, { carrier }) } : {}));
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out === 'not allowed') return fail(res, 400, 'This order cannot be moved to that state from where it is');
        if (out) return fail(res, 400, out);
        await tellOrder(req.params.id, to);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin order status', e); }
    });
    // WHERE AN ORDER IS, between its states, and what is known of its journey:
    //   { stage, carrier, tracking, etaAt, note, proof }
    //   stage: PACKED (only while it is being prepared) or OUT_FOR_DELIVERY (only once it has been sent);
    //   etaAt: when it is expected; proof: a picture taken when it was handed over (only once delivered).
    // The buyer is told of a stage once - marking it twice says nothing more.
    app.post('/api/admin/store/orders/:id/track', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const stage = String(req.body.stage || ''), carrier = clip(req.body.carrier, 60), tracking = clip(req.body.tracking, 120), note = clip(req.body.note, 300);
        if (stage && !STAGES.includes(stage)) return fail(res, 400, 'Choose packed or out for delivery');
        const eta = req.body.etaAt === undefined || req.body.etaAt === null || req.body.etaAt === '' ? null : Number(req.body.etaAt);
        if (eta !== null && !(Number.isFinite(eta) && eta > nowMs() - 86400000 && eta < nowMs() + 90 * 86400000)) return fail(res, 400, 'The day it is expected is not a day in the next three months');
        const proof = keepFile(String(req.body.proof || ''), '');
        if (req.body.proof && !proof) return fail(res, 400, 'The proof of delivery must be a picture uploaded from this page');
        if (!stage && !carrier && !tracking && eta === null && !note && !proof) return fail(res, 400, 'There is nothing to save');
        const ref = db.doc(`store_orders/${req.params.id}`);
        let told = '';
        const out = await db.runTransaction(async (tx) => {
          told = '';
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const o = snap.data();
          if (!['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED'].includes(o.status)) return 'This order is not on its way to anyone';
          if (stage === 'PACKED' && o.status !== 'PROCESSING') return 'Only an order that is being prepared can be marked packed';
          if (stage === 'OUT_FOR_DELIVERY' && o.status !== 'SHIPPED') return 'Only an order that has been sent can be marked out for delivery';
          if (proof && o.status !== 'DELIVERED') return 'Proof of delivery is for an order that has been delivered';
          const change = { updatedAt: nowMs(), track: Object.assign({}, o.track || {}, carrier ? { carrier } : {}, eta !== null ? { etaAt: eta } : {}, note ? { note } : {}, proof ? { proof, proofAt: nowMs(), proofBy: req.uid } : {}) };
          if (tracking) change.tracking = tracking;
          if (stage && o.stage !== stage) {
            const line = step(o, o.status, stage === 'PACKED' ? 'Your order is packed' : 'Your order is out for delivery');
            line[line.length - 1].stage = stage;
            Object.assign(change, { stage, timeline: line });
            told = stage;
          }
          tx.update(ref, change);
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out) return fail(res, 400, out);
        if (told) await tellOrder(req.params.id, told === 'PACKED' ? 'ORDER_PACKED' : 'ORDER_OUT', {}, `${req.params.id}|${told}`);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin order track', e); }
    });
    // The company cancels an order. One that was paid goes back into stock and its money is returned.
    app.post('/api/admin/store/orders/:id/cancel', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const reason = clip(req.body.note, 300);
        if (reason.length < 3) return fail(res, 400, 'Say why the order is being cancelled');
        const ref = db.doc(`store_orders/${req.params.id}`);
        // the payments made towards it, if it was taken on credit: each is given back in its own way
        let payIds = [], payRefs = [], byHandKobo = 0, returningKobo = 0;
        const attempt = () => db.runTransaction(async (tx) => {
          byHandKobo = 0; returningKobo = 0;
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const o = snap.data();
          const pSnaps = [];
          for (const r of payRefs) pSnaps.push(await tx.get(r));
          if (o.status === 'AWAITING_PAYMENT') { tx.update(ref, { status: 'CANCELLED', updatedAt: nowMs(), note: reason, timeline: step(o, 'CANCELLED', 'Cancelled by the shop: ' + reason) }); return 'cancelled'; }
          // (a sale at the counter is DELIVERED the moment it is made: undoing a mistake at the till is cancelling that)
          if (!(['PAID', 'PROCESSING', 'READY_FOR_PICKUP'].includes(o.status) || (o.channel === 'COUNTER' && o.status === 'DELIVERED'))) return 'not allowed';
          // (every read of a transaction comes before its first write)
          const owes = o.pay === 'CREDIT' && o.creditState === 'OWED';
          const bSnap = owes && idOk(o.buyerId) ? await tx.get(buyerRef(o.buyerId)) : null;
          if (o.stockTaken) {
            const items = Array.isArray(o.items) ? o.items : [];
            const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
            const snaps = [];
            for (const r of refs) snaps.push(await tx.get(r));
            snaps.forEach((s, i) => { if (s.exists) tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) + items[i].qty, updatedAt: nowMs() }); });
            logMoves(tx, items, snaps, 'CANCELLED', 1, req.params.id, req.uid);
          }
          // TAKEN ON CREDIT. What is still owed is simply taken off the trader's debt. What was paid is
          // given back payment by payment: one made through Paystack is refunded there (its own record
          // follows that up); one the company received itself, Paystack knows nothing of - the
          // company returns it the way it came, and this route tells the admin how much.
          if (o.pay === 'CREDIT') {
            const mine = pSnaps.map((p, i) => ({ at: payRefs[i], d: p.exists ? p.data() : null })).filter((p) => p.d && p.d.orderId === req.params.id && (p.d.appliedKobo || 0) > 0);
            // every payment counted on the order must be one of those in hand; if one arrived since
            // they were looked up, this is tried again with it
            if (mine.reduce((sum, p) => sum + p.d.appliedKobo, 0) !== paidOf(o)) return 'again';
            for (const { at, d } of mine) {
              const back = d.appliedKobo;
              if (d.by !== 'PAYSTACK') { byHandKobo += back; tx.update(at, { appliedKobo: 0, returnByHandKobo: back }); continue; }
              returningKobo += back;
              // (a refund of this payment's excess may be on its way already: then this waits its turn)
              tx.update(at, d.open === true ? { appliedKobo: 0, laterKobo: (d.laterKobo || 0) + back }
                : { appliedKobo: 0, returnKobo: back, open: true, state: '', refundRef: '', attempts: 0, askedAt: 0 });
            }
            if (owes && bSnap && bSnap.exists) tx.update(buyerRef(o.buyerId), { owedKobo: Math.max(0, owedOf(bSnap.data()) - remainingOf(o)), updatedAt: nowMs() });
            const words = paidOf(o) === 0 ? 'Nothing is owed for it.' : 'Nothing more is owed for it, and what you paid is being returned to you.';
            tx.update(ref, { status: 'CANCELLED', creditState: 'VOID', stockTaken: false, updatedAt: nowMs(), note: reason, creditReturnedKobo: paidOf(o), creditPaidKobo: 0,
              timeline: step(o, 'CANCELLED', 'Cancelled by the shop: ' + reason + '. ' + words) });
            return 'credit';
          }
          // PAID TO THE COMPANY BY HAND: Paystack holds nothing of it, so there is no refund to ask
          // for. The order is cancelled, what has to go back by hand is written on it, and the
          // admin is told how much - as for a payment by hand towards credit, above.
          if (o.paidBy === 'HAND') {
            byHandKobo = o.totalKobo || 0;
            tx.update(ref, { status: 'CANCELLED', stockTaken: false, updatedAt: nowMs(), note: reason, returnByHandKobo: byHandKobo, cancelledByUid: req.uid,
              timeline: step(o, 'CANCELLED', 'Cancelled by the shop: ' + reason + '. The shop will return what you paid.') });
            return 'hand';
          }
          tx.update(ref, { status: 'REFUND_PENDING', stockTaken: false, updatedAt: nowMs(), note: reason,
            refund: { reason: 'cancelled_by_shop', state: '', reference: '', attempts: 0, askedAt: 0 }, timeline: step(o, 'REFUND_PENDING', 'Cancelled by the shop: ' + reason + '. Your money is being returned.') });
          return 'refund';
        });
        let out = 'again';
        for (let i = 0; i < 3 && out === 'again'; i++) {
          payIds = (await db.collection('store_payments').where('orderId', '==', req.params.id).limit(200).get()).docs.map((d) => d.id);
          payRefs = payIds.map((id) => db.doc(`store_payments/${id}`));
          out = await attempt();
        }
        if (out === 'again') return fail(res, 409, 'A payment for this order is arriving. Try again in a moment.');
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out === 'not allowed') return fail(res, 400, 'An order that has been sent, delivered or already cancelled cannot be cancelled here');
        forgetProducts();
        const state = out === 'refund' ? await requestRefund(req.params.id).catch((e) => { log.error('store: cancel refund', e.message); return ''; }) : '';
        if (out === 'credit') for (const id of payIds) await returnPayment(id).catch((e) => log.error('store: cancel return', id, e.message));
        await cancelNoteQuietly(req.params.id);   // an invoice that was issued is answered by its credit note, there and then
        await tellOrder(req.params.id, 'CANCELLED');
        res.json({ ok: true, refundState: state, returnByHandKobo: out === 'credit' || out === 'hand' ? byHandKobo : 0, returningKobo: out === 'credit' ? returningKobo : 0 });
      } catch (e) { oops(res, 'admin order cancel', e); }
    });
    // "THE MONEY FOR THIS ORDER HAS COME" - for an order that is NOT on credit and is still waiting
    // to be paid, when the buyer paid the company itself (cash at the shop, a transfer into its bank
    // account, its POS machine) and not through the app: { amountKobo, method, reference, note, key }.
    //
    // It does exactly what a payment through Paystack does - the order becomes PAID and its goods
    // leave the stock, in one transaction, and it gets its invoice and its receipt - and it is the
    // only other way an order becomes PAID. So it is hedged about:
    //   - an administrator only, and written to the audit log like every admin change;
    //   - the amount received has to be typed, and has to be the order's total exactly: there is
    //     no part payment of an order that is not on credit, and a wrong order is not marked by a slip;
    //   - how it came (method) and a note are required; who recorded it and when are kept on the
    //     order and in a payment record of its own (store_payments/HAND-...);
    //   - if the goods are no longer all in stock it is refused, and nothing changes.
    // A buyer can never reach this: nothing an app sends marks an order paid.
    app.post('/api/admin/store/orders/:id/paid-by-hand', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const note = clip(req.body.note, 300);
        if (note.length < 3) return fail(res, 400, 'Say how the payment was received');
        const how = handHow(req.body);
        if (typeof how === 'string') return fail(res, 400, how);
        const amount = wholeKobo(req.body.amountKobo);
        if (!(amount > 0)) return fail(res, 400, 'Write how much was received');
        const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const ref = db.doc(`store_orders/${req.params.id}`), pRef = db.doc(`store_payments/HAND-${req.params.id}-${key}`);
        let nowPaid = false;
        const out = await db.runTransaction(async (tx) => {
          nowPaid = false;
          const snap = await tx.get(ref), had = await tx.get(pRef);
          if (!snap.exists) return 'missing';
          if (had.exists) return '';   // this very entry, sent again
          const o = snap.data();
          if (o.pay === 'CREDIT') return 'This order was taken on credit. Record what was paid on it with "Record payment".';
          if (o.status !== 'AWAITING_PAYMENT') return 'Only an order that is still waiting to be paid can be marked as paid';
          if (amount !== o.totalKobo) return `This order is for ${naira(o.totalKobo || 0)}. Record it only when exactly that has been received.`;
          const items = Array.isArray(o.items) ? o.items : [];
          const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
          const snaps = [];
          for (const r of refs) snaps.push(await tx.get(r));
          if (snaps.some((s, i) => !s.exists || Math.max(0, Number(s.data().stock) || 0) < items[i].qty)) return 'Some of these goods are no longer in stock. Add the stock first, or cancel the order and return the money.';
          const at = nowMs();
          snaps.forEach((s, i) => tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) - items[i].qty, updatedAt: at }));
          logMoves(tx, items, snaps, 'SOLD', -1, req.params.id, req.uid);
          tx.set(pRef, { orderId: req.params.id, buyerId: o.buyerId || '', by: 'ADMIN', byUid: req.uid, note, method: how.method, reference: how.reference, amountKobo: amount, appliedKobo: amount, open: false, at });
          tx.update(ref, { status: 'PAID', paidAt: at, paidKobo: amount, updatedAt: at, stockTaken: true, paidBy: 'HAND', paidMethod: how.method, paidReference: how.reference, paidNote: note, paidByUid: req.uid,
            timeline: step(o, 'PAID', 'Payment received by the shop') });
          nowPaid = true;
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out) return fail(res, 400, out);
        forgetProducts();
        if (nowPaid) { await numberQuietly(req.params.id); await tellOrder(req.params.id, 'PAID'); }
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin order paid by hand', e); }
    });
    // "This trader has paid" for an order taken on credit, when the money came outside the app (cash,
    // a bank transfer): { amountKobo, method, reference, note, key }. With no amount it is all that is left. `note` says how
    // it came. `key` is made once by the page for one entry: sent twice (a second tap, a retry after a
    // lost answer) it is still one payment. Logged like every admin change.
    app.post('/api/admin/store/orders/:id/settle', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const note = clip(req.body.note, 300);
        if (note.length < 3) return fail(res, 400, 'Say how the payment was received');
        const how = handHow(req.body);
        if (typeof how === 'string') return fail(res, 400, how);
        const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const whole = req.body.amountKobo === undefined || req.body.amountKobo === null || req.body.amountKobo === '';
        const asked = whole ? 0 : wholeKobo(req.body.amountKobo);
        if (!whole && !(asked > 0)) return fail(res, 400, 'Write how much was received');
        const ref = db.doc(`store_orders/${req.params.id}`), pRef = db.doc(`store_payments/HAND-${req.params.id}-${key}`);
        let counted = 0;
        const out = await db.runTransaction(async (tx) => {
          counted = 0;
          const snap = await tx.get(ref), had = await tx.get(pRef);
          if (!snap.exists) return 'missing';
          if (had.exists) return '';   // this entry is already counted
          const o = snap.data();
          if (o.pay !== 'CREDIT' || o.creditState !== 'OWED') return 'nothing';
          const left = remainingOf(o), amount = whole ? left : asked;
          if (amount > left) return `Only ${naira(left)} is left to pay on this order`;
          const bSnap = idOk(o.buyerId) ? await tx.get(buyerRef(o.buyerId)) : null;
          tx.set(pRef, { orderId: req.params.id, buyerId: o.buyerId || '', by: 'ADMIN', byUid: req.uid, note, method: how.method, reference: how.reference, amountKobo: amount, appliedKobo: amount, open: false, at: nowMs() });
          tx.update(ref, afterPayment(o, amount, 'ADMIN', how));
          if (bSnap && bSnap.exists) tx.update(buyerRef(o.buyerId), { owedKobo: Math.max(0, owedOf(bSnap.data()) - amount), updatedAt: nowMs() });
          counted = amount;
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out === 'nothing') return fail(res, 400, 'Nothing is owed on this order');
        if (out) return fail(res, 400, out);
        if (counted > 0) { await numberQuietly(req.params.id); await tellOrder(req.params.id, 'REPAID', { amount: naira(counted) }); }
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin order settle', e); }
    });
    // A PAYMENT BROUGHT TO THE SHOP towards everything a trader owes: { amountKobo, method, reference, note, key } - spread
    // over their orders as a payment in the app is (spread), each part recorded on its order as one taken by hand. With
    // { preview: true } nothing is written: the answer is how it WOULD be spread, for the person to see before saving.
    // One entry is counted once however often it is sent (key). Never more than is owed.
    // (seeing how it would be spread - ?amountKobo= - writes nothing; it is asked as the amount is typed, and so is a GET, which the admin log leaves out)
    app.get('/api/admin/store/buyers/:uid/receive-preview', adminLimit, adminAuth, async (req, res) => receiveDebt(Object.assign(req, { body: { amountKobo: Number(req.query.amountKobo) } }), res, true));
    app.post('/api/admin/store/buyers/:uid/receive', adminLimit, adminAuth, adminAudit, async (req, res) => receiveDebt(req, res, false));
    async function receiveDebt(req, res, preview) {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        const uid = req.params.uid, asked = wholeKobo(req.body.amountKobo);
        if (!(asked > 0)) return fail(res, 400, 'Write how much was received');
        const ids = await owedIdsOf(uid);
        if (preview) {
          const owed = (await Promise.all(ids.map((id) => db.doc(`store_orders/${id}`).get()))).filter((d) => d.exists && owesOn(d.data())).map((d) => ({ id: d.id, o: d.data() }));
          const total = owed.reduce((t, x) => t + remainingOf(x.o), 0);
          if (!(total > 0)) return fail(res, 400, 'Nothing is owed by this trader');
          if (asked > total) return fail(res, 400, `Only ${naira(total)} is owed`);
          const split = spread(owed, asked);
          return res.json({ owedKobo: total, leftKobo: split.left, parts: split.parts.map((p) => { const o = owed.find((x) => x.id === p.orderId).o;
            return { orderId: p.orderId, invoiceNo: o.invoiceNo || '', goods: goodsOf(o).map((g) => `${g.qty} ${g.title}`).join(', ').slice(0, 80), amountKobo: p.amountKobo, settles: p.settles, remainingKobo: remainingOf(o) - p.amountKobo }; }) });
        }
        const note = clip(req.body.note, 300);
        if (note.length < 3) return fail(res, 400, 'Say how the payment was received');
        const how = handHow(req.body);
        if (typeof how === 'string') return fail(res, 400, how);
        if (!/^[0-9a-f]{8,32}$/.test(String(req.body.key || ''))) return fail(res, 400, 'Open the form again and save once more');
        const key = String(req.body.key), mark = db.doc(`store_debt_entries/${uid}-${key}`);
        // who took it, as the receipt names them: a member of staff by the name the owner gave them (the owner: no name)
        const staff = req.isAdmin === true ? null : await db.doc(`store_staff/${req.uid}`).get();
        const receivedBy = staff && staff.exists ? clip(staff.data().name, 60) : '';
        let parts = [], receiptId = '';
        const fresh = `STO-DEBT-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
        const out = await db.runTransaction(async (tx) => {
          parts = []; receiptId = '';
          const had = await tx.get(mark);
          if (had.exists) { receiptId = had.data().receiptId || ''; return ''; }   // this entry is already counted
          const snaps = [];
          for (const id of ids) snaps.push(await tx.get(db.doc(`store_orders/${id}`)));
          const bSnap = await tx.get(buyerRef(uid));
          const owed = snaps.map((sn, i) => ({ id: ids[i], o: sn.exists ? sn.data() : null })).filter((x) => owesOn(x.o) && x.o.buyerId === uid);
          const total = owed.reduce((t, x) => t + remainingOf(x.o), 0);
          if (!(total > 0)) return 'Nothing is owed by this trader';
          if (asked > total) return `Only ${naira(total)} is owed`;
          const split = spread(owed, asked);
          if (split.left > 0) return 'Some of these orders have been paid in many parts. Record the payment on each order instead.';
          split.parts.forEach((p, i) => {
            const o = owed.find((x) => x.id === p.orderId).o;
            tx.set(db.doc(`store_payments/HAND-${p.orderId}-${key}`), { orderId: p.orderId, buyerId: uid, by: 'ADMIN', byUid: req.uid, note, method: how.method, reference: how.reference, amountKobo: p.amountKobo, appliedKobo: p.amountKobo, open: false, of: fresh, at: nowMs() + i });
            tx.update(db.doc(`store_orders/${p.orderId}`), afterPayment(o, p.amountKobo, 'ADMIN', how, fresh));
          });
          tx.set(db.doc(`store_debt_receipts/${fresh}`), Object.assign(receiptOf(owed, split, nowMs()), { buyerId: uid, by: 'HAND', method: how.method, reference: how.reference, byUid: req.uid, receivedBy, returnKobo: 0 }));
          if (bSnap.exists) tx.update(buyerRef(uid), { owedKobo: Math.max(0, owedOf(bSnap.data()) - asked), updatedAt: nowMs() });
          tx.set(mark, { buyerId: uid, byUid: req.uid, amountKobo: asked, method: how.method, receiptId: fresh, parts: split.parts.map((p) => ({ orderId: p.orderId, amountKobo: p.amountKobo })), at: nowMs() });
          parts = split.parts; receiptId = fresh;
          return '';
        });
        if (out) return fail(res, 400, out);
        for (const p of parts) await numberQuietly(p.orderId);
        if (parts.length) await numberDebtReceipt(receiptId).catch((e) => log.error('store: debt receipt', receiptId, e && e.message));
        if (parts.length) await tellOrder(parts[0].orderId, 'REPAID', { amount: naira(asked) });
        res.json({ ok: true, receiptId, parts: parts.map((p) => ({ orderId: p.orderId, amountKobo: p.amountKobo })) });
      } catch (e) { oops(res, 'admin buyer receive', e); }
    }
    // A trader's receipts of payments towards everything owed, and one of them as its paper (?pictures=1: with the logo and seal as data)
    app.get('/api/admin/store/buyers/:uid/debt-receipts', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        const snap = await db.collection('store_debt_receipts').where('buyerId', '==', req.params.uid).limit(300).get();
        res.json({ receipts: snap.docs.map((d) => ({ id: d.id, number: d.data().no || '', at: d.data().at || 0, amountKobo: d.data().amountKobo || 0, afterKobo: d.data().afterKobo || 0, by: d.data().by === 'HAND' ? 'HAND' : 'PAYSTACK' })).sort((a, b) => b.at - a.at) });
      } catch (e) { oops(res, 'admin debt receipts', e); }
    });
    app.get('/api/admin/store/debt-receipts/:id', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!DEBT.test(String(req.params.id))) return fail(res, 404, 'Receipt not found');
        const snap = await db.doc(`store_debt_receipts/${req.params.id}`).get();
        if (!snap.exists) return fail(res, 404, 'Receipt not found');
        const r = snap.data().no ? snap.data() : ((await numberDebtReceipt(req.params.id).catch(() => null)) || snap.data());
        const s = await getStoreSettings(), receipt = debtPaperOf(req.params.id, r, s);
        res.json(Object.assign({ receipt, rollMm: s.invoice.rollMm, printAs: s.invoice.printAs }, req.query.pictures === '1' ? { pictures: await paperPictures(s, [receipt.seller.logo, receipt.seller.seal]) } : {}));
      } catch (e) { oops(res, 'admin debt receipt', e); }
    });
    // Payments, or parts of them, that are being given back through Paystack and are not back yet.
    app.get('/api/admin/store/returns', adminLimit, adminAuth, async (req, res) => {
      try {
        const snap = await db.collection('store_payments').where('open', '==', true).limit(100).get();
        res.json({ returns: snap.docs.map((d) => ({ reference: d.id, orderId: d.data().orderId || '', returnKobo: (d.data().returnKobo || 0) + (d.data().laterKobo || 0), state: d.data().state || '', attempts: d.data().attempts || 0, askedAt: d.data().askedAt || 0 })) });
      } catch (e) { oops(res, 'admin returns', e); }
    });
    // "Ask Paystack again" about one of them
    app.post('/api/admin/store/returns/:ref/retry', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        // (a payment towards credit, or a second payment for an order paid by hand - named as the order is)
        if (!(String(req.params.ref).startsWith('STO-') && idOk(req.params.ref))) return fail(res, 404, 'Payment not found');
        const pRef = db.doc(`store_payments/${req.params.ref}`);
        const snap = await pRef.get();
        if (!snap.exists || snap.data().open !== true) return fail(res, 400, 'Nothing of this payment is waiting to be returned');
        if ((snap.data().attempts || 0) >= MAX_REFUND_ATTEMPTS) await pRef.update({ attempts: MAX_REFUND_ATTEMPTS - 1 });
        res.json({ ok: true, refundState: await returnPayment(req.params.ref) });
      } catch (e) { oops(res, 'admin order settle', e); }
    });

    // FINDING A CUSTOMER BY WHAT THE STAFF KNOW OF THEM (18 December 2026; until then a phone number alone): a phone
    // number (any of theirs), an email, or words of their name or their shop's name ("musa", "ɗan", "musa textiles").
    // A number and an email are asked of the database every time (someone who signed up a minute ago is found); words
    // are matched against a short list of every customer's names, read whole at most once a minute (Firestore has no
    // search of words) - so a name given a minute ago may take a minute to be found by its words, never by its number.
    const fold = (v) => String(v || '').toLowerCase().replace(/ɗ/g, 'd').replace(/ƙ/g, 'k').replace(/ɓ/g, 'b').replace(/ƴ/g, 'y').replace(/'/g, '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const termsOf = (v) => fold(v).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    let nameList = null;   // { at, rows: [{ id, words }] }
    // (read again at the next search when a name is written here - by the trader, at the counter, or when two records are joined)
    function forgetNames() { nameList = null; }
    async function everyCustomerName() {
      if (nameList && nowMs() - nameList.at < 60000) return nameList.rows;
      const rows = []; let last = null;
      for (let i = 0; i < 100; i++) {   // (a hundred thousand customers: far above any shop's size)
        let q = db.collection('store_buyers').orderBy('__name__').select('name', 'shopName', 'joinedTo').limit(1000);
        if (last) q = q.startAfter(last);
        const docs = (await q.get()).docs;
        for (const d of docs) { const x = d.data() || {}; if (!x.joinedTo) rows.push({ id: d.id, words: termsOf(`${x.name || ''} ${x.shopName || ''}`) }); }
        if (docs.length < 1000) break;
        last = docs[docs.length - 1];
      }
      nameList = { at: nowMs(), rows };
      return rows;
    }
    async function findCustomers(text) {
      const q = String(text || '').trim().slice(0, 80), ids = new Set();
      const digits = q.replace(/\D/g, '');
      if (/^[\d\s+()-]+$/.test(q)) {
        // a number: as the trader gave it in the app (0803..., 234803..., +234803...), or one of a shop customer's numbers
        const one = phoneOf(q);
        if (!one || digits.length < 8) return { error: 'Write the whole phone number' };
        for (const form of formsOf(one)) {
          const s = await db.collection('store_buyers').where('phone', '==', form).limit(5).get();
          s.docs.forEach((d) => ids.add(d.id));
        }
        const held = await db.doc(`store_shop_phones/${one}`).get();
        if (held.exists && held.data().uid) ids.add(held.data().uid);
      } else if (CODE.test(q)) {
        // the ACCOUNT CODE on a shop customer's statement ("ABCD-1234"): the record whose id begins so
        const code = (q.slice(0, 4) + '-' + q.slice(-4)).toUpperCase();
        (await everyWhere('store_buyers', 'offline', true)).filter((d) => codeOf(d.id) === code).slice(0, 5).forEach((d) => ids.add(d.id));
      } else if (q.includes('@')) {
        for (const form of [...new Set([q, q.toLowerCase()])]) {
          const s = await db.collection('store_buyers').where('email', '==', form).limit(5).get();
          s.docs.forEach((d) => ids.add(d.id));
        }
      } else {
        // every word typed begins a word of the name or the shop's name; "Mus Tex" finds "Musa Textiles"
        const want = termsOf(q);
        if (!want.length || want.join('').length < 2) return { error: 'Write a name, a shop name, a phone number or an email' };
        const hits = (await everyCustomerName()).filter((r) => want.every((w) => r.words.some((x) => x.startsWith(w))));
        hits.sort((a, b) => a.words.length - b.words.length).slice(0, 20).forEach((r) => ids.add(r.id));
      }
      // (a shop record joined to an app account is that account now: found by its old number or code, it leads there)
      const first = await Promise.all([...ids].slice(0, 20).map((id) => buyerRef(id).get()));
      const led = new Set(first.filter((d) => d.exists).map((d) => (d.data().joinedTo ? String(d.data().joinedTo) : d.id)));
      const snaps = await Promise.all([...led].map((id) => buyerRef(id).get()));
      return { buyers: snaps.filter((d) => d.exists && !d.data().joinedTo).map((d) => adminBuyerView(d.id, d.data())) };
    }

    // ?q=...: customers found by a number, an email or words of their names (above), at most 20
    // ?credit=REQUESTED (or APPROVED, SUSPENDED, REFUSED): the traders in that state, up to 200
    // ?phone=0803...: the trader(s) who gave that phone number with their shop's details, whatever their credit - how
    // the company finds a trader who has NOT asked, to give them credit of its own accord.
    app.get('/api/admin/store/buyers', adminLimit, adminAuth, async (req, res) => {
      try {
        if (req.query.q !== undefined) {
          const out = await findCustomers(req.query.q);
          return out.error ? fail(res, 400, out.error) : res.json({ buyers: out.buyers });
        }
        // ?joinAsk=1: app accounts whose owner gave a number the shop holds for a customer of its own - to be joined (or not)
        if (req.query.joinAsk !== undefined) {
          // (and those whose name is like a shop customer's, under another number: weaker - shown after)
          const [asked, maybe] = await Promise.all([db.collection('store_buyers').where('joinAskAt', '>', 0).limit(200).get(), db.collection('store_buyers').where('maybeSameAt', '>', 0).limit(200).get()]);
          const seen = new Set(), list = [];
          for (const d of asked.docs.concat(maybe.docs)) {
            if (seen.has(d.id) || d.data().joinedTo || !(d.data().joinAsk || d.data().maybeSame)) continue;
            seen.add(d.id);
            const v = adminBuyerView(d.id, d.data());
            // (an ask about a shop record joined to someone else since, or gone, has nothing left to join: not shown for it)
            if (v.joinAsk) { const sh = await buyerRef(v.joinAsk.shopUid).get(); if (!sh.exists || sh.data().joinedTo || sh.data().erased) v.joinAsk = null; }
            if (v.maybeSame) {
              const live = [];
              for (const id of v.maybeSame.shopUids) { const sh = await buyerRef(id).get(); if (sh.exists && !sh.data().joinedTo && !sh.data().erased) live.push(id); }
              v.maybeSame = live.length ? Object.assign({}, v.maybeSame, { shopUids: live }) : null;
            }
            if (v.joinAsk || v.maybeSame) list.push(v);
          }
          const at = (x) => (x.joinAsk ? 1e15 + (x.joinAsk.at || 0) : (x.maybeSame ? x.maybeSame.at || 0 : 0));
          return res.json({ buyers: list.sort((a, b) => at(b) - at(a)) });
        }
        if (req.query.phone !== undefined) {
          const one = phoneOf(String(req.query.phone).slice(0, 24));
          if (!one) return fail(res, 400, 'Write the whole phone number');
          // the number as it may have been written: 0803..., 234803..., +234803... (another country's: with or without its +)
          const found = new Map();
          for (const form of formsOf(one)) {
            const s = await db.collection('store_buyers').where('phone', '==', form).limit(5).get();
            for (const d of s.docs) found.set(d.id, adminBuyerView(d.id, d.data()));
          }
          return res.json({ buyers: [...found.values()] });
        }
        const want = CREDIT_STATES.includes(String(req.query.credit)) && req.query.credit !== 'NONE' ? String(req.query.credit) : 'REQUESTED';
        const snap = await db.collection('store_buyers').where('creditState', '==', want).limit(200).get();
        res.json({ buyers: snap.docs.map((d) => adminBuyerView(d.id, d.data())).sort((a, b) => b.creditRequestedAt - a.creditRequestedAt) });
      } catch (e) { oops(res, 'admin buyers', e); }
    });
    // The company's answer about a trader's credit: { action: 'approve' | 'refuse' | 'suspend', limitKobo, termDays, note }.
    // 'approve' is also how a limit or the days to pay are changed later. Suspending leaves what is owed owed.
    // another app account (not this one, not a shop record, not joined) giving one of these numbers, that has credit or owes
    async function sameNumberWithCredit(uid, phones) {
      for (const phone of phones) {
        for (const form of formsOf(phone)) {
          const got = await db.collection('store_buyers').where('phone', '==', form).limit(5).get();
          const d = got.docs.find((x) => x.id !== uid && !shopOnly(x.id) && !x.data().joinedTo && (['APPROVED', 'SUSPENDED'].includes(creditStateOf(x.data())) || owedOf(x.data()) > 0));
          if (d) return { uid: d.id, shopName: d.data().shopName || '', number: phone };
        }
      }
      return null;
    }
    app.post('/api/admin/store/buyers/:uid/credit', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.uid)) return fail(res, 404, 'Trader not found');
        const action = String(req.body.action || ''), note = clip(req.body.note, 300);
        const limitKobo = wholeKobo(req.body.limitKobo), termDays = Number(req.body.termDays);
        if (!['approve', 'refuse', 'suspend'].includes(action)) return fail(res, 400, 'Choose what to do');
        if (action === 'approve' && !(limitKobo > 0 && limitKobo <= MAX_ORDER_KOBO)) return fail(res, 400, 'Give the most this trader may owe at one time');
        if (action === 'approve' && !(Number.isInteger(termDays) && termDays >= 1 && termDays <= 90)) return fail(res, 400, 'Give the days allowed to pay (1 to 90)');
        // a customer of the shop alone given this much: the owner's call (the security rule ownerCreditAboveKobo)
        if (action === 'approve' && shopOnly(req.params.uid) && ownersCall(req, await getStoreSettings(), limitKobo)) return fail(res, 403, 'Only the owner can give a shop customer this much credit');
        // ONE PERSON, ONE LIMIT - two app accounts too: a second account giving the same number as one that already has
        // credit (or owes) is very likely the same person. It is not given a second limit; the company answers one of them.
        if (action === 'approve' && !shopOnly(req.params.uid)) {
          const me = await buyerRef(req.params.uid).get();
          const other = me.exists ? await sameNumberWithCredit(req.params.uid, phonesOf(me.data())) : null;
          if (other) return fail(res, 400, `The number ${other.number} is also given by another app account (${other.shopName || 'no shop name'}) that has credit or owes. One person has one limit: give it on one account only.`);
        }
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(buyerRef(req.params.uid));
          if (!snap.exists) return 'missing';
          if (snap.data().joinedTo) return 'This shop record has been joined to an app account: its credit is the app account\'s now';
          if (snap.data().erased && snap.data().offline) return 'This customer was forgotten at their asking: make a new record if they come back';
          const state = creditStateOf(snap.data());
          if (action === 'refuse' && state !== 'REQUESTED') return 'There is no request from this trader to refuse';
          if (action === 'suspend' && state !== 'APPROVED') return 'This trader has no credit to put on hold';
          // (a trader who has not asked may be GIVEN credit, when the company itself sees fit - but only one whose shop it knows)
          if (action === 'approve' && state === 'NONE' && !(snap.data().shopName && snap.data().phone)) return 'This trader has not given their shop details yet';
          // ONE PERSON, ONE LIMIT: an app account whose number is a shop customer's is that customer - join the two, do not give a second limit
          if (action === 'approve' && !shopOnly(req.params.uid)) {
            for (const p of phonesOf(snap.data())) {
              const held = await tx.get(db.doc(`store_shop_phones/${p}`));
              if (held.exists && held.data().uid !== req.params.uid && (await tx.get(buyerRef(held.data().uid))).exists) return `The number ${p} belongs to a shop customer. If this is the same person, join the two records instead of giving credit twice.`;
            }
          }
          const base = { creditDecidedAt: nowMs(), creditDecidedBy: req.uid, creditNote: note, updatedAt: nowMs() };
          tx.update(buyerRef(req.params.uid), Object.assign(base, action === 'approve' ? { creditState: 'APPROVED', creditLimitKobo: limitKobo, creditTermDays: termDays }
            : { creditState: action === 'refuse' ? 'REFUSED' : 'SUSPENDED' }));
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Trader not found');
        if (out) return fail(res, 400, out);
        await tell(req.params.uid, { approve: 'CREDIT_APPROVED', refuse: 'CREDIT_REFUSED', suspend: 'CREDIT_SUSPENDED' }[action], { amount: naira(limitKobo || 0), days: termDays });
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin buyer credit', e); }
    });
    // "Ask Paystack again" for a refund that has not gone through
    app.post('/api/admin/store/orders/:id/refund-retry', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const ref = db.doc(`store_orders/${req.params.id}`);
        const snap = await ref.get();
        if (!snap.exists || snap.data().status !== 'REFUND_PENDING') return fail(res, 400, 'This order has no refund waiting');
        // a person asking is a reason to try again past the automatic limit
        const r = snap.data().refund || {};
        if ((r.attempts || 0) >= MAX_REFUND_ATTEMPTS) await ref.update({ refund: Object.assign({}, r, { attempts: MAX_REFUND_ATTEMPTS - 1 }) });
        res.json({ ok: true, refundState: await requestRefund(req.params.id) });
      } catch (e) { oops(res, 'admin refund retry', e); }
    });
  }

  // a dispute that came through the marketplace's notices (one Paystack account for both): true when it was the shop's
  const onDisputeEvent = async (eventName, data) => {
    const m = /^charge\.dispute\.(create|remind|resolve)$/.exec(String(eventName || ''));
    return m ? (await onDispute(m[1], data || {})) !== false : false;
  };
  return { register, shopPaths, staffRole, onPaid, onRefundEvent, onDisputeEvent, webhook, sweep, accountBlock: accountBlockIn, accountErase, accountKeep, accountGone, accountHeal, knowsPayment, moneyOnItsWayBack, _: { books, publishCatalogue, paidPage, cleanSettings, publicSettings, cleanProduct, priceBasket, requestRefund, settleRefund, imageKind, uploadImage, getStoreSettings, forgetProducts, unitPriceFor, returnPayment, buyerView, tell, trouble, permOf, SECOND_STEP, debtOf } };
}

module.exports = { createStore, STATUSES, NEXT, DEFAULT_SETTINGS, UNITS, CREDIT_STATES, REPAY, DEBT };
