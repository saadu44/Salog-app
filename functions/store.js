'use strict';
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

const STATUSES = ['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED', 'CANCELLED', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED'];
// what the company may move an order to, from where it stands
const NEXT = {
  PAID: ['PROCESSING'],
  PROCESSING: ['SHIPPED', 'READY_FOR_PICKUP'],
  SHIPPED: ['DELIVERED'],
  READY_FOR_PICKUP: ['DELIVERED'],
};
const METHODS = ['GIGL', 'COMPANY', 'PICKUP'];
const MAX_LINES = 30, MAX_QTY = 99, MAX_PRICE_KOBO = 100000000000;   // a thousand million naira
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const REFUND_IN_FLIGHT = ['pending', 'processing', 'needs-attention'];
const MAX_REFUND_ATTEMPTS = 12;

const DEFAULT_SETTINGS = {
  storeName: 'Salog Store',
  open: true,                    // false: the shop shows its goods but takes no orders
  closedNote: '',
  categories: [],
  payWindowHours: 24,            // an order not paid within this long is EXPIRED
  pickup: { enabled: false, address: '', note: '' },
  company: { enabled: false, fees: [], otherStatesKobo: null, note: '' },   // fees: [{ state, feeKobo }]
  gigl: { enabled: false, sellerUid: '' },   // sellerUid: the Salog account whose GIGL pickup details the parcels leave from
};

function createStore(deps) {
  const { db, paystack, askForRefund, verifyRefundByReference, refundRowState, quoteGiglDelivery, listInOrder, r2Config, presign, crypto, nowMs, clip, fail } = deps;
  const log = deps.log || console;
  const fetchFn = deps.fetch || fetch;

  const wholeKobo = (v) => { const n = Number(v); return Number.isFinite(n) && Number.isInteger(n) ? n : NaN; };
  const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const idOk = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);

  // ---------------------------------------------------------------- settings
  let settingsCache = null, settingsAt = 0;
  function cleanSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const pickup = obj(r.pickup), company = obj(r.company), gigl = obj(r.gigl);
    const seen = new Set();
    const fees = (Array.isArray(company.fees) ? company.fees : []).map((f) => ({ state: clip(f && f.state, 60), feeKobo: wholeKobo(f && f.feeKobo) }))
      .filter((f) => f.state && f.feeKobo >= 0 && f.feeKobo <= MAX_PRICE_KOBO && !seen.has(fold(f.state)) && seen.add(fold(f.state))).slice(0, 60);
    const other = company.otherStatesKobo === null || company.otherStatesKobo === undefined || company.otherStatesKobo === '' ? null : wholeKobo(company.otherStatesKobo);
    const cats = new Set();
    const hours = Math.floor(Number(r.payWindowHours));
    return {
      storeName: clip(r.storeName, 60) || DEFAULT_SETTINGS.storeName,
      open: r.open !== false,
      closedNote: clip(r.closedNote, 300),
      categories: (Array.isArray(r.categories) ? r.categories : []).map((c) => clip(c, 40)).filter((c) => c && !cats.has(fold(c)) && cats.add(fold(c))).slice(0, 40),
      payWindowHours: hours >= 1 && hours <= 168 ? hours : DEFAULT_SETTINGS.payWindowHours,
      pickup: { enabled: pickup.enabled === true, address: clip(pickup.address, 300), note: clip(pickup.note, 300) },
      company: { enabled: company.enabled === true, fees, otherStatesKobo: other !== null && other >= 0 && other <= MAX_PRICE_KOBO ? other : null, note: clip(company.note, 300) },
      gigl: { enabled: gigl.enabled === true, sellerUid: idOk(gigl.sellerUid) ? gigl.sellerUid : '' },
    };
  }
  async function getStoreSettings(force) {
    if (!force && settingsCache && nowMs() - settingsAt < 30000) return settingsCache;
    const snap = await db.doc('store_settings/main').get();
    settingsCache = cleanSettings(snap.exists ? snap.data() : {});
    settingsAt = nowMs();
    return settingsCache;
  }
  // what the app is told: everything a buyer needs to choose a delivery, and nothing else
  function publicSettings(s) {
    const methods = [];
    if (s.gigl.enabled && s.gigl.sellerUid) methods.push('GIGL');
    if (s.company.enabled && (s.company.fees.length || s.company.otherStatesKobo !== null)) methods.push('COMPANY');
    if (s.pickup.enabled && s.pickup.address) methods.push('PICKUP');
    return {
      storeName: s.storeName, open: s.open, closedNote: s.closedNote, categories: s.categories, methods,
      pickup: methods.includes('PICKUP') ? { address: s.pickup.address, note: s.pickup.note } : null,
      company: methods.includes('COMPANY') ? { fees: s.company.fees, otherStatesKobo: s.company.otherStatesKobo, note: s.company.note } : null,
    };
  }

  // ---------------------------------------------------------------- the goods
  // The shop's goods are the company's own and few (hundreds, not millions): the whole list is kept
  // in memory for half a minute and every listing, search and category is answered from it.
  let productsCache = null, productsAt = 0;
  const forgetProducts = () => { productsCache = null; };
  async function allProducts() {
    if (productsCache && nowMs() - productsAt < 30000) return productsCache;
    const snap = await db.collection('store_products').limit(3000).get();
    productsCache = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    productsAt = nowMs();
    return productsCache;
  }
  const productView = (p) => ({
    id: p.id, title: p.title || '', description: p.description || '', category: p.category || '',
    priceKobo: p.priceKobo || 0, compareAtKobo: p.compareAtKobo > p.priceKobo ? p.compareAtKobo : 0,
    images: Array.isArray(p.images) ? p.images : [], stock: Math.max(0, Number(p.stock) || 0),
    weightKg: Number(p.weightKg) || 0, createdAt: p.createdAt || 0,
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
    return { product: {
      title, description: clip(body.description, 4000), category: clip(body.category, 40),
      priceKobo, compareAtKobo, stock, weightKg, images: [...new Set(images)],
      active: body.active !== false, searchFold: fold(title + ' ' + clip(body.category, 40)),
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
      const stock = Math.max(0, Number(p.stock) || 0), price = wholeKobo(p.priceKobo);
      if (!(price > 0)) { problems.push(`"${clip(p.title, 60)}" cannot be bought right now.`); return; }
      if (stock < qty) problems.push(stock === 0 ? `"${clip(p.title, 60)}" is sold out.` : `Only ${stock} of "${clip(p.title, 60)}" left.`);
      lines.push({ productId: ids[i], title: clip(p.title, 140), image: (Array.isArray(p.images) && p.images[0]) || '', unitPriceKobo: price, qty, lineKobo: price * qty, stock });
      subtotalKobo += price * qty;
      weightKg += (Number(p.weightKg) > 0 ? Number(p.weightKg) : 0.5) * qty;
    });

    const d = deliveryIn && typeof deliveryIn === 'object' ? deliveryIn : {};
    const method = METHODS.includes(d.method) ? d.method : '';
    const offered = publicSettings(settings).methods;
    let deliveryKobo = 0, delivery = null;
    if (!method) problems.push('Choose how you want to receive your order');
    else if (!offered.includes(method)) problems.push('That way of receiving an order is not available right now');
    else if (method === 'PICKUP') {
      delivery = { method, address: settings.pickup.address, note: settings.pickup.note };
    } else if (method === 'COMPANY') {
      const state = clip(d.state, 60), city = clip(d.city, 80), address = clip(d.address, 300);
      if (!state) problems.push('Choose your state');
      if (address.length < 5) problems.push('Write the address to deliver to');
      const fee = settings.company.fees.find((f) => fold(f.state) === fold(state));
      if (state && !fee && settings.company.otherStatesKobo === null) problems.push(`We do not deliver to ${state} ourselves yet. Choose another way to receive your order.`);
      deliveryKobo = fee ? fee.feeKobo : (settings.company.otherStatesKobo || 0);
      delivery = { method, state, city, address };
    } else {   // GIGL
      const home = d.giglPickupMode === 'HOME';
      const input = {
        sellerId: settings.gigl.sellerUid,
        buyerGiglStationId: home ? '' : clip(d.giglStationId, 40), buyerGiglStationName: home ? '' : clip(d.giglStationName, 100),
        buyerGiglStateName: clip(d.giglStateName || d.state, 60), buyerGiglPickupMode: home ? 'HOME' : 'BRANCH',
        buyerHomeAddress: home ? clip(d.address, 300) : '',
        totalWeightKg: Math.max(0.1, Math.round(weightKg * 100) / 100), totalValueNgn: Math.ceil(subtotalKobo / 100),
        itemName: lines.filter((l) => !l.gone).map((l) => l.title).join(', ').slice(0, 120) || 'Order',
      };
      delivery = { method, state: input.buyerGiglStateName, address: input.buyerHomeAddress, giglPickupMode: input.buyerGiglPickupMode,
        giglStationId: input.buyerGiglStationId, giglStationName: input.buyerGiglStationName };
      // a price is only asked for when there is a basket worth pricing: it is a call to another company
      if (!problems.length && subtotalKobo > 0) {
        let q;
        try { q = await quoteGiglDelivery(input); } catch (e) { log.error('store: gigl quote', e.message); q = { ok: false, message: 'Could not get a delivery price right now. Please try again shortly.' }; }
        if (!q.ok) problems.push(clip(q.message, 300) || 'Could not get a delivery price right now.');
        else {
          const fee = Math.round(Number(q.deliveryFeeNgn) * 100);
          if (!(fee >= 0 && fee <= MAX_PRICE_KOBO)) problems.push('Could not get a delivery price right now.');
          else { deliveryKobo = fee; delivery.quote = { vehicleType: q.giglVehicleType || '', pickUpOptions: q.giglPickUpOptions || '', weightKg: input.totalWeightKg, sellerPickupMode: q.sellerGiglPickupMode || '' }; }
        }
      }
    }
    return { lines, subtotalKobo, deliveryKobo, totalKobo: subtotalKobo + deliveryKobo, delivery, problems: [...new Set(problems)] };
  }

  // ---------------------------------------------------------------- orders
  const newOrderId = () => `STO-${nowMs().toString(36).toUpperCase()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const orderView = (id, o) => ({
    id, status: o.status, createdAt: o.createdAt || 0, updatedAt: o.updatedAt || 0, paidAt: o.paidAt || 0,
    items: Array.isArray(o.items) ? o.items : [], subtotalKobo: o.subtotalKobo || 0, deliveryKobo: o.deliveryKobo || 0, totalKobo: o.totalKobo || 0,
    delivery: o.delivery || null, tracking: o.tracking || '', buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '',
    timeline: Array.isArray(o.timeline) ? o.timeline : [], refundState: (o.refund && o.refund.state) || '',
    payBy: o.status === 'AWAITING_PAYMENT' ? (o.payBy || 0) : 0,
  });
  const adminOrderView = (id, o) => Object.assign(orderView(id, o), { buyerId: o.buyerId || '', buyerEmail: o.buyerEmail || '', refund: o.refund || null, note: o.note || '', paidKobo: o.paidKobo || 0 });
  const step = (o, status, text) => (Array.isArray(o.timeline) ? o.timeline : []).concat([{ status, text: clip(text, 200), at: nowMs() }]).slice(-40);

  // A payment has arrived for `data.reference`. Makes the order PAID and takes its goods out of
  // stock, in one transaction - or, if the payment cannot become an order, marks it to be given back.
  // Safe to call any number of times for the same payment (the webhook, and the app asking after it).
  async function onPaid(data) {
    const id = String((data && data.reference) || '');
    if (!id.startsWith('STO-') || !idOk(id)) return false;
    const oRef = db.doc(`store_orders/${id}`);
    let refund = false;
    await db.runTransaction(async (tx) => {
      refund = false;   // a transaction may run more than once: nothing of an abandoned try may be kept
      const snap = await tx.get(oRef);
      if (!snap.exists) return;
      const o = snap.data();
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
      tx.update(oRef, { status: 'PAID', paidAt: nowMs(), paidKobo: Number(data.amount) || 0, updatedAt: nowMs(), stockTaken: true, timeline: step(o, 'PAID', 'Payment received') });
    });
    forgetProducts();
    if (refund) await requestRefund(id).catch((e) => log.error('store: refund after payment', id, e.message));
    return true;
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
      const reference = `storerefund_${id}_${crypto.randomBytes(6).toString('hex')}`;
      tx.update(oRef, { refund: Object.assign({}, r, { reference, state: '', attempts: (r.attempts || 0) + 1, askedAt: nowMs() }), updatedAt: nowMs() });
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
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(oRef);
      if (!snap.exists) return;
      const o = snap.data(), r = o.refund || {};
      if (o.status !== 'REFUND_PENDING' || r.reference !== reference) return;
      if (state === 'processed') tx.update(oRef, { status: 'REFUNDED', updatedAt: nowMs(), refund: Object.assign({}, r, { state, doneAt: nowMs() }), timeline: step(o, 'REFUNDED', 'Your money has been returned') });
      else if (state === 'failed' || REFUND_IN_FLIGHT.includes(state)) tx.update(oRef, { refund: Object.assign({}, r, { state }), updatedAt: nowMs() });
      // '' : no answer about this refund - nothing is known, so nothing is written; it is asked about again
    });
    return state;
  }
  // Paystack says something happened to a refund of `data`'s payment. Answers whether it was one of ours.
  async function onRefundEvent(data) {
    const id = String((data && (data.transaction_reference || (data.transaction && data.transaction.reference))) || '');
    if (!id.startsWith('STO-') || !idOk(id)) return false;
    const snap = await db.doc(`store_orders/${id}`).get();
    const r = snap.exists ? snap.data().refund : null;
    // the event is only the cue to ask about the refund this order is tracking; what Paystack says about THAT is written
    if (r && r.reference && snap.data().status === 'REFUND_PENDING') await settleRefund(id, r.reference, refundRowState(await verifyRefundByReference(r.reference)));
    return true;
  }

  // Every ten minutes (index.js): orders nobody paid for are closed, and refunds still open are followed up.
  async function sweep() {
    const settings = await getStoreSettings();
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
  async function uploadImage(buf) {
    const cfg = r2Config();
    if (!cfg) return { status: 503, error: 'Photo upload is not available right now' };
    // what the bytes ARE decides what it is stored as - not what the request said it was
    const type = imageKind(buf);
    if (!type) return { status: 400, error: 'Send a JPEG, PNG or WebP picture' };
    if (buf.length > 6 * 1024 * 1024) return { status: 400, error: 'The picture is too big (maximum 6 MB)' };
    const key = `store/${new Date(nowMs()).toISOString().slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.${IMAGE_TYPES[type]}`;
    const headers = { 'content-type': type, 'content-length': String(buf.length) };
    const put = await fetchFn(presign(cfg, { method: 'PUT', key, expires: 120, headers }), { method: 'PUT', headers, body: buf });
    if (!put.ok) { log.error('store: image upload', put.status); return { status: 502, error: 'The picture could not be stored. Try again.' }; }
    return { url: `${cfg.publicUrl}/${key}` };
  }

  // ---------------------------------------------------------------- routes
  // mw: { auth, adminAuth, adminAudit, adminLimit, readLimit, payLimit, rawImage }
  function register(app, mw) {
    const { auth, adminAuth, adminAudit, adminLimit, readLimit, payLimit, rawImage } = mw;
    const oops = (res, where, e) => { log.error('store:', where, e && e.message); fail(res, 500, 'Something went wrong. Please try again.'); };

    // ---- for buyers
    app.get('/api/store/config', readLimit, auth, async (req, res) => {
      try { res.json(publicSettings(await getStoreSettings())); } catch (e) { oops(res, 'config', e); }
    });

    // ?category=&q=&sort=new|price_asc|price_desc&page=0 - 24 to a page
    app.get('/api/store/products', readLimit, auth, async (req, res) => {
      try {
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
        res.json({ product: productView(Object.assign({ id: snap.id }, snap.data())) });
      } catch (e) { oops(res, 'product', e); }
    });

    // What this basket costs, delivered that way. Changes nothing.
    app.post('/api/store/quote', readLimit, auth, async (req, res) => {
      try {
        const settings = await getStoreSettings();
        const q = await priceBasket(req.body.items, req.body.delivery, settings);
        if (!settings.open) q.problems.unshift(settings.closedNote || 'The shop is not taking orders right now.');
        res.json(q);
      } catch (e) { oops(res, 'quote', e); }
    });

    // Makes the order (AWAITING_PAYMENT) and starts its payment. `expectTotalKobo` is what the buyer was
    // last shown: if it is no longer the price, nothing is made and the new price is sent back instead.
    app.post('/api/store/checkout', payLimit, auth, async (req, res) => {
      try {
        if (!req.email) return fail(res, 400, 'Your account needs an e-mail address to pay');
        const settings = await getStoreSettings(true);
        if (!settings.open) return fail(res, 400, settings.closedNote || 'The shop is not taking orders right now.');
        const buyerName = clip(req.body.name, 80), buyerPhone = clip(req.body.phone, 20).replace(/[^0-9+]/g, '');
        if (buyerName.length < 2) return fail(res, 400, 'Write your name');
        if (buyerPhone.replace(/\D/g, '').length < 10) return fail(res, 400, 'Write a phone number we can reach you on');
        const q = await priceBasket(req.body.items, req.body.delivery, settings);
        if (q.problems.length) return res.status(400).json({ error: q.problems[0], message: q.problems[0], quote: q });
        if (req.body.expectTotalKobo !== undefined && wholeKobo(req.body.expectTotalKobo) !== q.totalKobo) {
          return res.status(409).json({ error: 'The price has changed. Check the new total.', message: 'The price has changed. Check the new total.', quote: q });
        }
        const id = newOrderId(), at = nowMs();
        const order = {
          buyerId: req.uid, buyerEmail: req.email, buyerName, buyerPhone,
          items: q.lines.map((l) => ({ productId: l.productId, title: l.title, image: l.image, unitPriceKobo: l.unitPriceKobo, qty: l.qty, lineKobo: l.lineKobo })),
          subtotalKobo: q.subtotalKobo, deliveryKobo: q.deliveryKobo, totalKobo: q.totalKobo, delivery: q.delivery,
          status: 'AWAITING_PAYMENT', createdAt: at, updatedAt: at, payBy: at + settings.payWindowHours * 3600000,
          timeline: [{ status: 'AWAITING_PAYMENT', text: 'Order made', at }],
        };
        // the order is written BEFORE Paystack is asked: a payment must never arrive for something not on record
        await db.doc(`store_orders/${id}`).set(order);
        const init = await paystack('POST', '/transaction/initialize', { email: req.email, amount: q.totalKobo, currency: 'NGN', reference: id, metadata: { buyerId: req.uid, store: true, items: order.items.length } });
        if (!init.ok) {
          await db.doc(`store_orders/${id}`).update({ status: 'CANCELLED', updatedAt: nowMs(), timeline: step(order, 'CANCELLED', 'Payment could not be started') }).catch(() => {});
          return fail(res, 502, 'Payment could not be started. Please try again.');
        }
        res.json({ orderId: id, reference: id, authorizationUrl: init.json.data.authorization_url, accessCode: init.json.data.access_code || '', totalKobo: q.totalKobo });
      } catch (e) { oops(res, 'checkout', e); }
    });

    // my orders, the newest first
    app.get('/api/store/orders', readLimit, auth, async (req, res) => {
      try { res.json({ orders: (await listInOrder('store_orders', 'buyerId', req.uid, 'createdAt', 'desc', 50, 200)).map((d) => orderView(d.id, d.data())) }); } catch (e) { oops(res, 'orders', e); }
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
        if (s.data().status === 'AWAITING_PAYMENT') {
          const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(s.id)}`);
          if (v.ok && v.json.data && v.json.data.status === 'success') { await onPaid(v.json.data); s = await myOrder(req); }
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
          if (!snap.exists || snap.data().status !== 'AWAITING_PAYMENT') return false;
          tx.update(db.doc(`store_orders/${s.id}`), { status: 'CANCELLED', updatedAt: nowMs(), timeline: step(snap.data(), 'CANCELLED', 'Cancelled by you') });
          return true;
        });
        if (!done) return fail(res, 400, 'This order can no longer be cancelled here. Contact us for help.');
        res.json({ ok: true });
      } catch (e) { oops(res, 'cancel', e); }
    });

    // ---- for the company (the admin page)
    app.get('/api/admin/store/settings', adminLimit, adminAuth, async (req, res) => {
      try { res.json({ settings: await getStoreSettings(true) }); } catch (e) { oops(res, 'admin settings', e); }
    });
    app.put('/api/admin/store/settings', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const s = cleanSettings(req.body && req.body.settings);
        if (s.gigl.enabled && !s.gigl.sellerUid) return fail(res, 400, 'To use GIG Logistics, give the Salog account the parcels are sent from');
        if (s.pickup.enabled && !s.pickup.address) return fail(res, 400, 'To offer pickup, write the address to collect from');
        await db.doc('store_settings/main').set(Object.assign({}, s, { updatedAt: nowMs(), updatedBy: req.uid }));
        settingsCache = null;
        res.json({ settings: s });
      } catch (e) { oops(res, 'admin settings save', e); }
    });

    app.get('/api/admin/store/products', adminLimit, adminAuth, async (req, res) => {
      try {
        forgetProducts();
        const list = (await allProducts()).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        res.json({ products: list.map((p) => Object.assign(productView(p), { active: p.active !== false })) });
      } catch (e) { oops(res, 'admin products', e); }
    });
    app.post('/api/admin/store/products', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const c = cleanProduct(req.body, r2Config());
        if (c.error) return fail(res, 400, c.error);
        const ref = db.collection('store_products').doc(`sp_${nowMs().toString(36)}${crypto.randomBytes(4).toString('hex')}`);
        await ref.set(Object.assign(c.product, { createdAt: nowMs(), updatedAt: nowMs(), createdBy: req.uid }));
        forgetProducts();
        res.json({ id: ref.id });
      } catch (e) { oops(res, 'admin product add', e); }
    });
    app.put('/api/admin/store/products/:id', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Product not found');
        const c = cleanProduct(req.body, r2Config());
        if (c.error) return fail(res, 400, c.error);
        const ref = db.doc(`store_products/${req.params.id}`);
        // in a transaction, and with the stock given as a CHANGE when the page says so: a sale that
        // lands while the form is open must not be undone by the number that was on the form
        const ok = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return false;
          const patch = Object.assign({}, c.product, { updatedAt: nowMs() });
          const delta = Number(req.body.stockDelta);
          if (req.body.stockDelta !== undefined) {
            if (!Number.isInteger(delta)) throw new Error('bad stock change');
            patch.stock = Math.max(0, (Number(snap.data().stock) || 0) + delta);
          }
          tx.update(ref, patch);
          return true;
        });
        if (!ok) return fail(res, 404, 'Product not found');
        forgetProducts();
        res.json({ ok: true });
      } catch (e) { if (e.message === 'bad stock change') return fail(res, 400, 'The stock change is not a whole number'); oops(res, 'admin product save', e); }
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
    app.post('/api/admin/store/image', adminLimit, adminAuth, rawImage, async (req, res) => {
      try {
        const r = await uploadImage(req.body);
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'admin image', e); }
    });

    // ?status=PAID (or ALL): the 100 newest
    app.get('/api/admin/store/orders', adminLimit, adminAuth, async (req, res) => {
      try {
        const want = String(req.query.status || 'PAID');
        const docs = STATUSES.includes(want) ? await listInOrder('store_orders', 'status', want, 'createdAt', 'desc', 100, 300)
          : (await db.collection('store_orders').orderBy('createdAt', 'desc').limit(100).get()).docs;
        res.json({ orders: docs.map((d) => adminOrderView(d.id, d.data())) });
      } catch (e) { oops(res, 'admin orders', e); }
    });
    // Moves an order one step on: { status, tracking?, note? }
    app.post('/api/admin/store/orders/:id/status', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const to = String(req.body.status || ''), tracking = clip(req.body.tracking, 120), note = clip(req.body.note, 300);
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
          tx.update(ref, Object.assign({ status: to, updatedAt: nowMs(), timeline: step(o, to, words[to]) }, tracking ? { tracking } : {}, note ? { note } : {}));
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out === 'not allowed') return fail(res, 400, 'This order cannot be moved to that state from where it is');
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin order status', e); }
    });
    // The company cancels an order. One that was paid goes back into stock and its money is returned.
    app.post('/api/admin/store/orders/:id/cancel', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Order not found');
        const reason = clip(req.body.note, 300);
        if (reason.length < 3) return fail(res, 400, 'Say why the order is being cancelled');
        const ref = db.doc(`store_orders/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const o = snap.data();
          if (o.status === 'AWAITING_PAYMENT') { tx.update(ref, { status: 'CANCELLED', updatedAt: nowMs(), note: reason, timeline: step(o, 'CANCELLED', 'Cancelled by the shop: ' + reason) }); return 'cancelled'; }
          if (!['PAID', 'PROCESSING', 'READY_FOR_PICKUP'].includes(o.status)) return 'not allowed';
          if (o.stockTaken) {
            const items = Array.isArray(o.items) ? o.items : [];
            const refs = items.map((it) => db.doc(`store_products/${it.productId}`));
            const snaps = [];
            for (const r of refs) snaps.push(await tx.get(r));
            snaps.forEach((s, i) => { if (s.exists) tx.update(refs[i], { stock: Math.max(0, Number(s.data().stock) || 0) + items[i].qty, updatedAt: nowMs() }); });
          }
          tx.update(ref, { status: 'REFUND_PENDING', stockTaken: false, updatedAt: nowMs(), note: reason,
            refund: { reason: 'cancelled_by_shop', state: '', reference: '', attempts: 0, askedAt: 0 }, timeline: step(o, 'REFUND_PENDING', 'Cancelled by the shop: ' + reason + '. Your money is being returned.') });
          return 'refund';
        });
        if (out === 'missing') return fail(res, 404, 'Order not found');
        if (out === 'not allowed') return fail(res, 400, 'An order that has been sent, delivered or already cancelled cannot be cancelled here');
        forgetProducts();
        const state = out === 'refund' ? await requestRefund(req.params.id).catch((e) => { log.error('store: cancel refund', e.message); return ''; }) : '';
        res.json({ ok: true, refundState: state });
      } catch (e) { oops(res, 'admin order cancel', e); }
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

  return { register, onPaid, onRefundEvent, sweep, _: { cleanSettings, publicSettings, cleanProduct, priceBasket, requestRefund, settleRefund, imageKind, uploadImage, getStoreSettings, forgetProducts } };
}

module.exports = { createStore, STATUSES, NEXT, DEFAULT_SETTINGS };
