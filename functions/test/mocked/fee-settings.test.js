'use strict';
// What Salog earns - the Buyer Protection fee, the fee kept from a withdrawal, the price of the blue
// tick - is set in the admin panel and nowhere else. These tests run the REAL settings code and the
// REAL routes that price things (see ../support/checkoutModule.js, payoutModule.js,
// verificationModule.js) and check three things:
//   1. what is charged is exactly what is saved in app_settings/fees - whatever that is;
//   2. when a fee is not saved, nothing is charged by some number of the server's own: the checkout,
//      the withdrawal or the blue-tick payment does not go ahead at all (and nothing is given away
//      free by mistake either);
//   3. the one-time carry-over keeps an existing installation charging what it was charging on the
//      day this change arrives - once - and never fills anything in again after that.
//
// MOCKED: Firestore, Paystack and GIG Logistics are stand-ins, not live services - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildCheckoutModule } = require('../support/checkoutModule');
const { buildPayoutModule } = require('../support/payoutModule');
const { buildVerificationModule } = require('../support/verificationModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

const FEES = 'app_settings/fees';
const SEVEN = ['escrowPercent', 'escrowFlatNgn', 'payoutFeeSmallNgn', 'payoutFeeMediumNgn', 'payoutFeeLargeNgn', 'verifyPriceUserNgn', 'verifyPricePageNgn'];
// A settings document as it is once the admin has saved every fee and the carry-over has run.
const savedFees = (over) => Object.assign({ escrowPercent: 2.5, escrowFlatNgn: 50, payoutFeeSmallNgn: 10, payoutFeeMediumNgn: 25, payoutFeeLargeNgn: 50,
  verifyPriceUserNgn: 2000, verifyPricePageNgn: 5000, feesCarriedOverAt: 1, updatedAt: 1 }, over || {});
const product = (over) => Object.assign({ title: 'Blue kettle', sellerId: 'seller1', sellerName: 'Seller One', priceNgn: 10000, stock: 5, isActive: true, deliveryFeeNgn: 1000 }, over || {});
const world = (fees, extra) => Object.assign({ 'products/p1': product(), 'users/buyer1': { displayName: 'Buyer One' }, 'users/seller1': { displayName: 'Seller One' } },
  fees === undefined ? {} : { [FEES]: fees }, extra || {});
const buyReq = (body) => makeReq('buyer1', Object.assign({ productId: 'p1', quantity: 1, deliveryAddress: '12 Zoo Road, Kano, Nigeria', deliveryState: 'Kano', buyerPhone: '0800' }, body || {}), { email: 'buyer@example.com' });
const checkoutsIn = (db) => [...db._store.entries()].filter(([k]) => k.startsWith('pending_checkouts/')).map(([, v]) => v);
const initCalls = (mod) => mod.paystackCalls.filter((c) => c.urlPath === '/transaction/initialize');

describe('What Salog earns comes from the admin panel and nowhere else', () => {
  // ------------------------------------------------------------------ the settings themselves
  describe('FEE-1: the server has no number of its own for any of the seven', () => {
    const mod = buildCheckoutModule(makeMockFirestore({}));
    it('FEE-1: none of them is in DEFAULT_SETTINGS', () => {
      for (const k of SEVEN) assert.strictEqual(k in mod.DEFAULT_SETTINGS, false, k);
      assert.deepStrictEqual([...mod.ADMIN_ONLY_SETTINGS].sort(), [...SEVEN].sort());
    });
    it('FEE-1b: with nothing stored at all, every one of them is "not set" (null) - not 0, not anything', () => {
      const s = mod.cleanSettings(null);
      for (const k of SEVEN) assert.strictEqual(s[k], null, k);
      assert.deepStrictEqual(mod.settingsNotSet(s).sort(), [...SEVEN].sort());
    });
    it('FEE-1c: a stored value that is not a usable number is "not set" too - never read as 0 or 1', () => {
      for (const bad of [null, '', '   ', true, false, 'abc', NaN, {}, [], -1, 10.01, 9999]) {
        assert.strictEqual(mod.cleanSettings({ escrowPercent: bad }).escrowPercent, null, JSON.stringify(bad));
      }
    });
    it('FEE-1d: a saved number is used exactly as saved - including 0, which is a choice like any other', () => {
      assert.strictEqual(mod.cleanSettings({ escrowPercent: 0 }).escrowPercent, 0);
      assert.strictEqual(mod.cleanSettings({ escrowPercent: 3.75 }).escrowPercent, 3.75);
      assert.strictEqual(mod.cleanSettings({ escrowPercent: '2.5' }).escrowPercent, 2.5);
      assert.strictEqual(mod.cleanSettings({ escrowPercent: 10 }).escrowPercent, 10);
      assert.strictEqual(mod.cleanSettings({ verifyPriceUserNgn: 0 }).verifyPriceUserNgn, 0);
    });
    it('FEE-1e: the other settings (limits, deadlines) keep their defaults exactly as before', () => {
      const s = mod.cleanSettings(null);
      assert.strictEqual(s.acceptWindowHours, 48);
      assert.strictEqual(s.minPayoutNgn, 100);
      assert.strictEqual(s.checkoutHoldHours, 6);
    });
  });

  // ------------------------------------------------------------------ the one-time carry-over
  describe('FEE-2: an installation where the admin never saved the fees keeps charging what it was charging - once', () => {
    let db, mod, first;
    before(async () => {
      db = makeMockFirestore({});                        // no app_settings/fees document at all
      mod = buildCheckoutModule(db);
      first = await mod.getSettings(true);
    });
    it('FEE-2: the fees that were in force are now SAVED values in app_settings/fees', () => {
      const d = db._store.get(FEES);
      assert.strictEqual(d.escrowPercent, 1.5);
      assert.strictEqual(d.escrowFlatNgn, 0);
      assert.strictEqual(d.payoutFeeSmallNgn, 0);
      assert.strictEqual(d.payoutFeeMediumNgn, 0);
      assert.strictEqual(d.payoutFeeLargeNgn, 0);
      assert.strictEqual(d.verifyPriceUserNgn, 1500);
      assert.strictEqual(d.verifyPricePageNgn, 3000);
    });
    it('FEE-2b: the document is stamped, with the list of what was carried over', () => {
      const d = db._store.get(FEES);
      assert.ok(d.feesCarriedOverAt > 0);
      assert.deepStrictEqual([...d.feesCarriedOver].sort(), [...SEVEN].sort());
    });
    it('FEE-2c: and those saved values are what the settings now say', () => {
      assert.strictEqual(first.escrowPercent, 1.5);
      assert.strictEqual(first.verifyPricePageNgn, 3000);
      assert.deepStrictEqual(mod.settingsNotSet(first), []);
    });
    it('FEE-2d: a server restart does not carry anything over a second time', async () => {
      const before2 = JSON.stringify(db._store.get(FEES));
      await buildCheckoutModule(db).getSettings(true);
      assert.strictEqual(JSON.stringify(db._store.get(FEES)), before2);
    });
  });

  describe('FEE-3: what the admin already saved is never touched by the carry-over', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ [FEES]: { escrowPercent: 3, escrowFlatNgn: 100, minOrderNgn: 500, updatedAt: 123 } });
      await buildCheckoutModule(db).getSettings(true);
    });
    it('FEE-3: the two saved fees are exactly as the admin left them', () => {
      const d = db._store.get(FEES);
      assert.strictEqual(d.escrowPercent, 3);
      assert.strictEqual(d.escrowFlatNgn, 100);
      assert.strictEqual(d.minOrderNgn, 500);
      assert.strictEqual(d.updatedAt, 123);
    });
    it('FEE-3b: only the five that were missing were filled in, and the stamp says which', () => {
      const d = db._store.get(FEES);
      assert.deepStrictEqual([...d.feesCarriedOver].sort(), ['payoutFeeLargeNgn', 'payoutFeeMediumNgn', 'payoutFeeSmallNgn', 'verifyPricePageNgn', 'verifyPriceUserNgn']);
      assert.strictEqual(d.verifyPriceUserNgn, 1500);
    });
  });

  describe('FEE-4: after the carry-over has run once, nothing is ever filled in again', () => {
    let db, s;
    before(async () => {
      // Stamped long ago; the Buyer Protection fee has since gone missing from the document.
      const d = savedFees(); delete d.escrowPercent;
      db = makeMockFirestore({ [FEES]: d });
      s = await buildCheckoutModule(db).getSettings(true);
    });
    it('FEE-4: the missing fee is "not set" - it does not come back as 1.5 or as anything else', () => {
      assert.strictEqual(s.escrowPercent, null);
      assert.strictEqual('escrowPercent' in db._store.get(FEES), false);
    });
    it('FEE-4b: the fees that are saved are still read normally', () => {
      assert.strictEqual(s.escrowFlatNgn, 50);
      assert.strictEqual(s.verifyPriceUserNgn, 2000);
    });
  });

  describe('FEE-5: two servers starting at the same moment carry over once between them', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({});
      await Promise.all([buildCheckoutModule(db).getSettings(true), buildCheckoutModule(db).getSettings(true)]);
    });
    it('FEE-5: one consistent document, stamped once', () => {
      const d = db._store.get(FEES);
      assert.strictEqual(d.escrowPercent, 1.5);
      assert.deepStrictEqual([...d.feesCarriedOver].sort(), [...SEVEN].sort());
    });
  });

  // ------------------------------------------------------------------ what a buyer is charged
  describe('FEE-6: a checkout is charged exactly the fee the admin saved', () => {
    const run = async (fees, body) => {
      const db = makeMockFirestore(world(fees));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.initialize(buyReq(body), res);
      return { db, mod, res };
    };
    it('FEE-6: saved 2.5% + 50 naira; item 10,000, delivery 1,000 -> fee 300, buyer pays 11,300', async () => {
      const { db, mod, res } = await run(savedFees());
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      assert.strictEqual(res._body.totalKobo, 1130000);
      const c = checkoutsIn(db)[0];
      assert.strictEqual(c.escrowKobo, 30000);
      assert.strictEqual(c.subtotalKobo, 1000000);
      assert.strictEqual(c.deliveryKobo, 100000);
      assert.strictEqual(initCalls(mod)[0].body.amount, 1130000, 'and that is the amount Paystack is told to collect');
    });
    it('FEE-6b: saved 4% and no fixed part; two items -> fee 800', async () => {
      const { db } = await run(savedFees({ escrowPercent: 4, escrowFlatNgn: 0 }), { quantity: 2 });
      assert.strictEqual(checkoutsIn(db)[0].escrowKobo, 80000);
      assert.strictEqual(checkoutsIn(db)[0].totalKobo, 2000000 + 100000 + 80000);
    });
    it('FEE-6c: saved 0% and 0 naira -> no fee at all, and the checkout goes ahead (0 is the admin\'s choice)', async () => {
      const { db, res } = await run(savedFees({ escrowPercent: 0, escrowFlatNgn: 0 }));
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      assert.strictEqual(checkoutsIn(db)[0].escrowKobo, 0);
      assert.strictEqual(res._body.totalKobo, 1100000);
    });
    it('FEE-6d: the same, for a cart of two different items', async () => {
      const db = makeMockFirestore(world(savedFees(), { 'products/p2': product({ title: 'Red cup', priceNgn: 2000, deliveryFeeNgn: 500 }) }));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 3 }] }), res);
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      const c = checkoutsIn(db)[0];
      // subtotal 10,000 + 6,000 = 16,000; 2.5% = 400; + 50 = 450
      assert.strictEqual(c.subtotalKobo, 1600000);
      assert.strictEqual(c.escrowKobo, 45000);
      assert.strictEqual(c.items.reduce((sum, l) => sum + l.escrowKobo, 0), 45000, 'the lines share the one fee exactly');
      assert.strictEqual(c.totalKobo, 1600000 + 150000 + 45000);
    });
  });

  describe('FEE-7: with the Buyer Protection fee not set, no payment is opened', () => {
    for (const [label, strip] of [['the percentage is missing', ['escrowPercent']], ['the fixed part is missing', ['escrowFlatNgn']], ['both are missing', ['escrowPercent', 'escrowFlatNgn']]]) {
      it(`FEE-7 single item, ${label}: 503, Paystack never called, no checkout stored`, async () => {
        const fees = savedFees(); for (const k of strip) delete fees[k];
        const db = makeMockFirestore(world(fees));
        const mod = buildCheckoutModule(db);
        const res = makeRes();
        await mod.initialize(buyReq(), res);
        assert.strictEqual(res._status, 503, JSON.stringify(res._body));
        assert.strictEqual(res._body.code, 'fees_not_set');
        assert.strictEqual(typeof res._body.error, 'string');
        assert.strictEqual(mod.paystackCalls.length, 0);
        assert.strictEqual(checkoutsIn(db).length, 0);
      });
    }
    it('FEE-7b cart: 503, Paystack never called, no checkout stored', async () => {
      const fees = savedFees(); delete fees.escrowPercent;
      const db = makeMockFirestore(world(fees));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 1 }] }), res);
      assert.strictEqual(res._status, 503, JSON.stringify(res._body));
      assert.strictEqual(mod.paystackCalls.length, 0);
      assert.strictEqual(checkoutsIn(db).length, 0);
    });
    it('FEE-7c: the message the buyer sees says nothing about fees or settings', async () => {
      const fees = savedFees(); delete fees.escrowPercent;
      const mod = buildCheckoutModule(makeMockFirestore(world(fees)));
      const res = makeRes();
      await mod.initialize(buyReq(), res);
      assert.doesNotMatch(res._body.error, /fee|setting|admin/i);
    });
  });

  // ------------------------------------------------------------------ the admin's own routes
  describe('FEE-8: the admin changes the fee in the panel and the next checkout is charged the new one', () => {
    let db, mod, saved, checkoutRes;
    before(async () => {
      db = makeMockFirestore(world(savedFees()));
      mod = buildCheckoutModule(db);
      await mod.getSettings(true);
      saved = makeRes();
      await mod.adminSaveSettings(makeReq('admin1', { escrowPercent: '5', escrowFlatNgn: '200' }), saved);
      checkoutRes = makeRes();
      await mod.initialize(buyReq(), checkoutRes);
    });
    it('FEE-8: the save is accepted and stored as numbers', () => {
      assert.strictEqual(saved._body.ok, true, JSON.stringify(saved._body));
      assert.strictEqual(db._store.get(FEES).escrowPercent, 5);
      assert.strictEqual(db._store.get(FEES).escrowFlatNgn, 200);
    });
    it('FEE-8b: the very next checkout is charged 5% + 200 = 700 on a 10,000 item', () => {
      assert.strictEqual(checkoutRes._status, 200, JSON.stringify(checkoutRes._body));
      assert.strictEqual(checkoutsIn(db)[0].escrowKobo, 70000);
    });
    it('FEE-8c: a fee outside the allowed range is refused and nothing is changed', async () => {
      const res = makeRes();
      await mod.adminSaveSettings(makeReq('admin1', { escrowPercent: '25' }), res);
      assert.strictEqual(res._status, 400);
      assert.strictEqual(db._store.get(FEES).escrowPercent, 5);
    });
  });

  describe('FEE-9: what the admin page is told', () => {
    it('FEE-9: which settings have no server default, that none is missing, and no "default" for any of them', async () => {
      const mod = buildCheckoutModule(makeMockFirestore(world(savedFees())));
      const res = makeRes();
      await mod.adminGetSettings(makeReq('admin1', {}), res);
      assert.deepStrictEqual([...res._body.adminOnly].sort(), [...SEVEN].sort());
      assert.deepStrictEqual(res._body.notSet, []);
      for (const k of SEVEN) assert.strictEqual(k in res._body.defaults, false, k);
      assert.strictEqual(res._body.settings.escrowPercent, 2.5);
      assert.deepStrictEqual(res._body.limits.escrowPercent, [0, 10]);
    });
    it('FEE-9b: when one is not set, it is named - so the page can say what is stopped', async () => {
      const fees = savedFees(); delete fees.verifyPricePageNgn;
      const mod = buildCheckoutModule(makeMockFirestore(world(fees)));
      const res = makeRes();
      await mod.adminGetSettings(makeReq('admin1', {}), res);
      assert.deepStrictEqual(res._body.notSet, ['verifyPricePageNgn']);
      assert.strictEqual(res._body.settings.verifyPricePageNgn, null);
    });
    it('FEE-9c: saving the page with the box of a never-set fee left empty saves the other boxes and leaves that fee not set (never 0)', async () => {
      const fees = savedFees(); delete fees.verifyPricePageNgn;
      const db = makeMockFirestore(world(fees));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.adminSaveSettings(makeReq('admin1', { escrowPercent: '3', verifyPricePageNgn: '' }), res);
      assert.strictEqual(res._body.ok, true, JSON.stringify(res._body));
      assert.strictEqual(db._store.get(FEES).escrowPercent, 3);
      assert.strictEqual('verifyPricePageNgn' in db._store.get(FEES), false);
      assert.strictEqual(res._body.settings.verifyPricePageNgn, null);
    });
    it('FEE-9d: typing a value into that box sets it', async () => {
      const fees = savedFees(); delete fees.verifyPricePageNgn;
      const db = makeMockFirestore(world(fees));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.adminSaveSettings(makeReq('admin1', { verifyPricePageNgn: '4500' }), res);
      assert.strictEqual(res._body.settings.verifyPricePageNgn, 4500);
    });
    it('FEE-9e: emptying the box of a fee that IS set is still refused (a set fee cannot be blanked by accident)', async () => {
      const db = makeMockFirestore(world(savedFees()));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.adminSaveSettings(makeReq('admin1', { escrowPercent: '' }), res);
      assert.strictEqual(res._status, 400);
      assert.strictEqual(db._store.get(FEES).escrowPercent, 2.5);
    });
  });

  describe('FEE-10: what the app is told (GET /api/config)', () => {
    it('FEE-10: all set -> feesSet true and the saved numbers', async () => {
      const mod = buildCheckoutModule(makeMockFirestore(world(savedFees())));
      const res = makeRes();
      await mod.config(makeReq(null, {}), res);
      assert.strictEqual(res._body.feesSet, true);
      assert.strictEqual(res._body.escrowPercent, 2.5);
      assert.strictEqual(res._body.escrowFlatNgn, 50);
      assert.strictEqual(res._body.payoutFeeLargeNgn, 50);
    });
    it('FEE-10b: one not set -> feesSet false and that fee is null, not a number', async () => {
      const fees = savedFees(); delete fees.escrowPercent;
      const mod = buildCheckoutModule(makeMockFirestore(world(fees)));
      const res = makeRes();
      await mod.config(makeReq(null, {}), res);
      assert.strictEqual(res._body.feesSet, false);
      assert.strictEqual(res._body.escrowPercent, null);
    });
  });

  // ------------------------------------------------------------------ withdrawals
  describe('FEE-11: a withdrawal is not sent while the fee kept from withdrawals is not set', () => {
    const wallet = () => ({ 'vendor_wallets/seller1': { sellerId: 'seller1', availableBalance: 20000 }, 'users/seller1': { displayName: 'Seller One' } });
    const withdraw = async (cfgOverrides) => {
      const log = [];
      const db = makeMockFirestore(wallet());
      const mod = buildPayoutModule(db, makeMockPaystack(log, { transferOutcome: 'success' }), cfgOverrides);
      const res = makeRes();
      await mod.handler(makeReq('seller1', { amountNgn: 4000, accountNumber: '0123456789', bankCode: '058', bankName: 'Test Bank' }), res);
      return { db, log, res };
    };
    it('FEE-11: the fee for this size is not set -> 503, wallet untouched, Paystack never called', async () => {
      const { db, log, res } = await withdraw({ payoutFeeSmallNgn: null });
      assert.strictEqual(res._status, 503, JSON.stringify(res._body));
      assert.strictEqual(res._body.code, 'fees_not_set');
      assert.strictEqual(db._store.get('vendor_wallets/seller1').availableBalance, 20000);
      assert.strictEqual(log.length, 0, JSON.stringify(log));
    });
    it('FEE-11b: a fee for ANOTHER size not set stops it too (the admin has not finished setting withdrawals up)', async () => {
      const { res } = await withdraw({ payoutFeeLargeNgn: null });
      assert.strictEqual(res._status, 503);
    });
    it('FEE-11c: it used to be worked out as "no fee": an unset fee must never be read as 0', async () => {
      const { db } = await withdraw({ payoutFeeSmallNgn: undefined });
      assert.strictEqual(db._store.get('vendor_wallets/seller1').availableBalance, 20000);
      assert.strictEqual([...db._store.keys()].filter((k) => k.startsWith('payout_requests/')).length, 0);
    });
    it('FEE-11d (must not change): with the fee saved - here 0 - the withdrawal goes out and the bank receives the full amount', async () => {
      const { db, res } = await withdraw({ payoutFeeSmallNgn: 0 });
      assert.strictEqual(res._body.ok, true, JSON.stringify(res._body));
      assert.strictEqual(res._body.feeNgn, 0);
      assert.strictEqual(res._body.netNgn, 4000);
      assert.strictEqual(db._store.get('vendor_wallets/seller1').availableBalance, 16000);
    });
    it('FEE-11e (must not change): with a fee of 50 saved, 50 is kept and the bank receives 3,950', async () => {
      const { res } = await withdraw({ payoutFeeSmallNgn: 50 });
      assert.strictEqual(res._body.feeNgn, 50);
      assert.strictEqual(res._body.netNgn, 3950);
    });
  });

  // ------------------------------------------------------------------ the blue tick
  describe('FEE-12: a blue tick is not given away free because its price was never set', () => {
    const approved = () => ({ 'users/u1': { displayName: 'Person One' }, 'verifications/u_u1': { kind: 'USER', subjectId: 'u1', ownerId: 'u1', status: 'APPROVED' } });
    const pay = async (settings) => {
      const mod = buildVerificationModule(approved(), { getSettings: async () => Object.assign({ verifyDays: 30, verifyPricePageNgn: 2000 }, settings) });
      const res = makeRes();
      await mod.pay(makeReq('u1', { kind: 'USER' }, { email: 'u1@example.com' }), res);
      return { mod, res };
    };
    it('FEE-12: price not set -> 503, and the tick is NOT activated', async () => {
      const { mod, res } = await pay({ verifyPriceUserNgn: null });
      assert.strictEqual(res._status, 503, JSON.stringify(res._body));
      assert.strictEqual(mod.db._store.get('verifications/u_u1').status, 'APPROVED');
      assert.notStrictEqual(mod.db._store.get('users/u1').isVerified, true);
    });
    it('FEE-12b (must not change): price saved as 0 -> free, activated at once', async () => {
      const { mod, res } = await pay({ verifyPriceUserNgn: 0 });
      assert.strictEqual(res._body.activated, true, JSON.stringify(res._body));
      assert.strictEqual(mod.db._store.get('verifications/u_u1').status, 'ACTIVE');
    });
    it('FEE-12c (must not change): price saved as 2,500 -> a payment of exactly that is opened', async () => {
      const { mod, res } = await pay({ verifyPriceUserNgn: 2500 });
      assert.strictEqual(res._body.priceNgn, 2500, JSON.stringify(res._body));
      const payment = [...mod.db._store.entries()].find(([k]) => k.startsWith('verification_payments/'));
      assert.strictEqual(payment[1].amountKobo, 250000);
    });
    it('FEE-12d: a PAGE is priced by the page price only - the person price being unset does not stop it', async () => {
      const mod = buildVerificationModule({ 'pages/pg1': { ownerId: 'u1', name: 'Shop' }, 'verifications/p_pg1': { kind: 'PAGE', subjectId: 'pg1', ownerId: 'u1', status: 'APPROVED' } },
        { getSettings: async () => ({ verifyDays: 30, verifyPriceUserNgn: null, verifyPricePageNgn: 2000 }) });
      const res = makeRes();
      await mod.pay(makeReq('u1', { kind: 'PAGE', id: 'pg1' }, { email: 'u1@example.com' }), res);
      assert.strictEqual(res._body.priceNgn, 2000, JSON.stringify(res._body));
    });
  });
});

describe('A listing with no variants is one item, whatever "variant" text is sent with it', () => {
  it('VARIANT-1: the same plain product twice in a cart under two made-up variant names is refused (it used to be paid for: 4 of an item with 3 in stock)', async () => {
    const db = makeMockFirestore(world(savedFees(), { 'products/p1': product({ stock: 3 }) }));
    const mod = buildCheckoutModule(db);
    const res = makeRes();
    await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 2, variant: 'a' }, { productId: 'p1', quantity: 2, variant: 'b' }] }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.match(res._body.error, /twice/);
    assert.strictEqual(mod.paystackCalls.length, 0);
    assert.strictEqual(checkoutsIn(db).length, 0);
  });
  it('VARIANT-2: for a plain product the text is not copied onto the checkout (cart)', async () => {
    const db = makeMockFirestore(world(savedFees()));
    const mod = buildCheckoutModule(db);
    const res = makeRes();
    await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 1, variant: 'FREE GIFT - seller must add 5 more' }] }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(checkoutsIn(db)[0].items[0].variant, '');
  });
  it('VARIANT-3: nor for a single item', async () => {
    const db = makeMockFirestore(world(savedFees()));
    const mod = buildCheckoutModule(db);
    const res = makeRes();
    await mod.initialize(buyReq({ variant: 'FREE GIFT - seller must add 5 more' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(checkoutsIn(db)[0].variant, '');
  });
  describe('must not change: a product that HAS variants', () => {
    const withVariants = () => product({ stock: 5, variantsJson: JSON.stringify({ attrs: [{ name: 'Size', values: ['S', 'M'] }], stock: { 'Size: S': 2, 'Size: M': 3 } }) });
    it('VARIANT-4: two different sizes of it are two legitimate lines of one cart', async () => {
      const db = makeMockFirestore(world(savedFees(), { 'products/p1': withVariants() }));
      const mod = buildCheckoutModule(db);
      const res = makeRes();
      await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 2, variant: 'Size: S' }, { productId: 'p1', quantity: 1, variant: 'Size: M' }] }), res);
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      assert.deepStrictEqual(checkoutsIn(db)[0].items.map((l) => l.variant), ['Size: S', 'Size: M']);
    });
    it('VARIANT-5: the same size twice is still a duplicate', async () => {
      const mod = buildCheckoutModule(makeMockFirestore(world(savedFees(), { 'products/p1': withVariants() })));
      const res = makeRes();
      await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 1, variant: 'Size: S' }, { productId: 'p1', quantity: 1, variant: 'Size: S' }] }), res);
      assert.strictEqual(res._status, 400);
      assert.match(res._body.error, /twice/);
    });
    it('VARIANT-6: more of one size than that size has in stock is refused', async () => {
      const mod = buildCheckoutModule(makeMockFirestore(world(savedFees(), { 'products/p1': withVariants() })));
      const res = makeRes();
      await mod.cartInitialize(buyReq({ items: [{ productId: 'p1', quantity: 3, variant: 'Size: S' }] }), res);
      assert.strictEqual(res._status, 400);
      assert.match(res._body.error, /in stock/);
    });
    it('VARIANT-7: no size chosen is refused, and a single-item checkout keeps the chosen size', async () => {
      const db = makeMockFirestore(world(savedFees(), { 'products/p1': withVariants() }));
      const mod = buildCheckoutModule(db);
      const none = makeRes();
      await mod.initialize(buyReq({}), none);
      assert.strictEqual(none._status, 400);
      const ok = makeRes();
      await mod.initialize(buyReq({ variant: 'Size: M' }), ok);
      assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
      assert.strictEqual(checkoutsIn(db)[0].variant, 'Size: M');
    });
  });
});
