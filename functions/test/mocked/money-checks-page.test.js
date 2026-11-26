'use strict';
// What the admin READS after pressing "Check refunds against Paystack" or "Check held money against
// sellers' ledgers" on the Money check page: refundCheckReport() and escrowCheckReport() in admin.html,
// which turn the server's report into words. The rule these tests hold them to: the green "no
// difference" sentence appears only when the report's state is CLEAN; anything less says what was not
// checked. (The first version of this page's "money owed" list said Paystack was "holding enough to
// cover everything that is owed" from a partial comparison - an independent review caught it.)
//
// The reports fed in are REAL ones: built by the server's own buildRefundCheck()/buildEscrowCheck()
// (../support/moneyChecksModule.js) over a stand-in database, so the page is tested against what the
// server actually sends, not a hand-written copy of it. MOCKED: Firestore and Paystack are stand-ins.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadAdminFeePage } = require('../support/adminFeePage');
const { buildMoneyChecksModule, paystackWithRefunds, extractMoneyChecksSource } = require('../support/moneyChecksModule');
const { makeMockFirestore } = require('../support/mockFirestore');

const page = loadAdminFeePage();
const DAYS = { fromMs: Date.UTC(2026, 10, 1), toMs: Date.UTC(2026, 10, 25) }, inDays = Date.UTC(2026, 10, 20);
const run = async (docs, paystackTables, which) => {
  const realError = console.error; console.error = () => {};
  try { return await buildMoneyChecksModule(makeMockFirestore(docs), paystackWithRefunds(paystackTables || {}).impl)[which](DAYS); } finally { console.error = realError; }
};
const refundedOrder = (id, extra) => ({ [`orders/${id}`]: Object.assign({ sellerId: 's', paystackReference: id, totalNgn: 5000, escrowFeeNgn: 100, subtotalNgn: 4900, status: 'CANCELLED', escrowStatus: 'REFUNDED', cancelledAt: inDays, refundReference: `refund_${id}_00000000000000aa` }, extra) });
const A = 'ORD-1764000000001-AB12CD34', B = 'ORD-1764000000002-AB12CD34';
const REF_A = `refund_${A}_00000000000000aa`;

describe('Money check page: the two checks, in the words the admin reads', () => {
  describe('CHECKPAGE-1: the refund check', () => {
    it('CHECKPAGE-1: CLEAN -> green, says how much was compared, and what it cannot see', async () => {
      const r = await run(refundedOrder(A), { byReference: { [REF_A]: { status: 'processed', amount: 500000 } }, listed: [{ id: 1, transaction_reference: A, amount: 500000, status: 'processed' }] }, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.strictEqual(w.kind, 'ok');
      assert.strictEqual(w.verdict, 'No difference: every refund on Salog\'s records (1) is at Paystack with the same status and amount, and every refund Paystack lists for these days (1) is one Salog asked for.');
      assert.deepStrictEqual(w.findings, []);
      assert.deepStrictEqual(w.notes, []);
      assert.strictEqual(w.notSeen, 'This puts Salog\'s records beside Paystack\'s, for 2026-11-01 to 2026-11-25. It cannot see whether the money has reached the buyer\'s bank. Nothing was changed: every difference is for you to look at.');
      assert.deepStrictEqual(w.lines.map((l) => l[1]), [1, 1, 1, 0, '1 (of 1 payment)']);
    });
    it('CHECKPAGE-1b: a refund Salog shows finished that Paystack says failed -> red, and the sentence says the buyer has not been paid back', async () => {
      const r = await run(refundedOrder(A), { byReference: { [REF_A]: { status: 'failed', amount: 500000 } } }, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.strictEqual(w.kind, 'bad');
      assert.strictEqual(w.verdict, '1 difference found: 1 that needs you now.');
      assert.deepStrictEqual(w.findings, [{ level: 'bad', text: `The refund for order ${A}: Salog shows it as finished; Paystack says it failed. The buyer has not been paid back.` }]);
    });
    it('CHECKPAGE-1c: only "Salog has not caught up yet" -> amber, not red, and it says what to press', async () => {
      const r = await run(refundedOrder(A, { escrowStatus: 'REFUND_PENDING', refundInFlight: true }), { byReference: { [REF_A]: { status: 'processed', amount: 500000 } } }, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.strictEqual(w.kind, 'warn');
      assert.strictEqual(w.verdict, '1 difference found: all of them are Salog not having caught up yet.');
      assert.deepStrictEqual(w.findings, [{ level: 'plain', text: `The refund for order ${A}: Paystack has finished it; Salog still shows it as not finished. Press "Retry pending refunds" on the Home page - it asks Paystack again and records the answer.` }]);
    });
    it('CHECKPAGE-1d: nothing differs but something could not be checked -> amber, says so, and is NOT the clean sentence', async () => {
      const r = await run(refundedOrder(A, { refundReference: '' }), {}, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.strictEqual(r.summary.state, 'INCOMPLETE');
      assert.strictEqual(w.kind, 'warn');
      assert.strictEqual(w.verdict, 'No difference was found in what was checked - but not everything could be checked (see below). This is not a clean result.');
      assert.deepStrictEqual(w.notes, ['1 refund has no reference on record, so Paystack could not be asked about it (it was made before Salog gave every refund a reference). Look for it in your Paystack dashboard (Refunds).']);
    });
    it('CHECKPAGE-1e: Paystack could not be asked -> red, "did not finish", naming what got no answer', async () => {
      const r = await run(Object.assign(refundedOrder(A), refundedOrder(B, { refundReference: 'refund_b_00000000000000bb' })), { byReference: { [REF_A]: 'unreachable', refund_b_00000000000000bb: { status: 'failed', amount: 500000 } } }, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.strictEqual(w.kind, 'bad');
      assert.strictEqual(w.verdict, 'This check did not finish: 1 question got no answer (ask Paystack about a refund). What is below is only what could be checked - run it again. So far: 1 difference.');
      assert.strictEqual(w.findings.length, 1);
    });
    it('CHECKPAGE-1f: money Paystack gave back that Salog never asked for, on an order still held -> red, and says not to release it yet', async () => {
      const r = await run({ [`orders/${A}`]: { sellerId: 's', paystackReference: A, totalNgn: 5000, escrowFeeNgn: 100, escrowStatus: 'LOCKED' } }, { listed: [{ id: 1, transaction_reference: A, amount: 500000, status: 'processed' }] }, 'buildRefundCheck');
      const w = page.refundCheckReport(r);
      assert.deepStrictEqual(w.findings, [{ level: 'bad', text: `Paystack lists 1 refund (₦5,000) of payment ${A} that Salog did not ask for. In Salog this order is still held for the seller. Do not let it be released to the seller before you have looked at it.` }]);
    });
    it('CHECKPAGE-1g: a list that was not read to its end is named', async () => {
      const docs = {};
      for (let i = 0; i < 201; i++) Object.assign(docs, refundedOrder(`ORD-${1764000001000 + i}-AB12CD34`));
      const byReference = {}; Object.keys(docs).forEach((p) => { byReference[docs[p].refundReference] = { status: 'processed', amount: 500000 }; });
      const w = page.refundCheckReport(await run(docs, { byReference }, 'buildRefundCheck'));
      assert.strictEqual(w.kind, 'warn');
      assert.deepStrictEqual(w.notes, ['Not read to the end (there is more than one run reads): refunds asked about at Paystack (200 of 201).']);
    });
    it('CHECKPAGE-1h: more differences than are written out -> the first 50, and the number of the rest', async () => {
      const docs = {};
      for (let i = 0; i < 60; i++) Object.assign(docs, refundedOrder(`ORD-${1764000002000 + i}-AB12CD34`));
      const r = await run(docs, {}, 'buildRefundCheck');   // Paystack has none of them
      const w = page.refundCheckReport(r);
      assert.strictEqual(r.findings.length, 60);
      assert.strictEqual(w.findings.length, page.CHECK_SHOWN);
      assert.strictEqual(w.notes[0], 'Only the first 50 differences are written out; there are 10 more.');
      assert.strictEqual(w.verdict, '60 differences found: 60 that need you now.');
    });
  });

  describe('CHECKPAGE-2: the escrow check', () => {
    const order = (id, es, extra) => ({ [`orders/${id}`]: Object.assign({ sellerId: 's1', subtotalNgn: 4900, deliveryFeeNgn: 0, escrowFeeNgn: 100, totalNgn: 5000, escrowStatus: es }, es === 'RELEASED' ? { releasedAt: inDays } : {}, extra) });
    const entry = (id, ngn) => ({ [`vendor_wallets/s1/ledger/${id}`]: { sellerId: 's1', type: 'ESCROW_RELEASE', direction: 'CREDIT', amountKobo: ngn * 100, orderId: id } });
    it('CHECKPAGE-2: CLEAN -> green; the held money is shown by class; and it says it is not a check of whether Salog has enough money', async () => {
      const r = await run(Object.assign(order(A, 'LOCKED'), order(B, 'RELEASED'), entry(B, 4900)), null, 'buildEscrowCheck');
      const w = page.escrowCheckReport(r);
      assert.strictEqual(w.kind, 'ok');
      assert.strictEqual(w.verdict, 'No difference: of the 2 orders looked at, none that is held or refunded has been paid to its seller, and every one released in these days was paid exactly what the order gives the seller.');
      assert.deepStrictEqual(w.lines.map((l) => l[1]), [1, '₦4,900', '₦0', '₦100', 0, 0, 1, 2]);
      assert.match(w.notSeen, /is not a check of whether Salog has enough money/);
      assert.match(w.notSeen, /Nothing was changed\.$/);
    });
    it('CHECKPAGE-2b: a held order already paid to its seller -> red, with the amount and what would happen', async () => {
      const w = page.escrowCheckReport(await run(Object.assign(order(A, 'LOCKED'), entry(A, 4900)), null, 'buildEscrowCheck'));
      assert.strictEqual(w.kind, 'bad');
      assert.strictEqual(w.verdict, '1 difference found: 1 that needs you now.');
      assert.deepStrictEqual(w.findings, [{ level: 'bad', text: `Order ${A} is still held, but the seller's ledger already shows ₦4,900 paid for it. If it is released, the seller would be paid again.` }]);
    });
    it('CHECKPAGE-2c: numbers that do not add up -> amber finding, red verdict line says "to look at"', async () => {
      const w = page.escrowCheckReport(await run(order(A, 'LOCKED', { subtotalNgn: 4000 }), null, 'buildEscrowCheck'));
      assert.strictEqual(w.verdict, '1 difference found: 1 to look at.');
      assert.deepStrictEqual(w.findings, [{ level: 'warn', text: `Order ${A}: its goods, delivery and fee do not add up to its total (₦5,000).` }]);
    });
    it('CHECKPAGE-2d: an order that could not be checked -> amber, never the clean sentence', async () => {
      const w = page.escrowCheckReport(await run(order(A, 'LOCKED', { sellerId: '' }), null, 'buildEscrowCheck'));
      assert.strictEqual(w.kind, 'warn');
      assert.match(w.verdict, /^No difference was found in what was checked - but not everything could be checked/);
      assert.deepStrictEqual(w.notes, ['1 order has no seller on record, so there is no ledger to look in.']);
    });
    it('CHECKPAGE-2e: GIG orders paid under the rule before 13 November 2026 are mentioned, and are not differences', async () => {
      const gig = Object.assign(order(A, 'RELEASED', { shipViaGigLogistics: true, subtotalNgn: 4000, deliveryFeeNgn: 1500, totalNgn: 5600, releasedAt: Date.UTC(2026, 10, 10) }), entry(A, 5500));
      const w = page.escrowCheckReport(await run(gig, null, 'buildEscrowCheck'));
      assert.strictEqual(w.kind, 'ok');
      assert.deepStrictEqual(w.notes, ['1 GIG Logistics order released before 13 November 2026 was paid with the delivery fee included - the rule of that day. Not counted as a difference.']);
    });
  });

  describe('CHECKPAGE-3: the page and the server use the same words for the same things', () => {
    // Every kind of difference, and every reason something could not be checked, that the server's two
    // checks can send - read out of the server's own source - must have its own sentence on the page.
    const serverSource = extractMoneyChecksSource().slice(-1)[0];
    const kinds = (pattern) => [...new Set([...serverSource.matchAll(pattern)].flatMap((m) => m[0].match(/'[A-Z][A-Z_]{5,}'/g) || []).map((q) => q.slice(1, -1)))];
    const findingKinds = kinds(/(?:find|differs)\([^;]*;/g).filter((k) => k.includes('_'));   // not HIGH / MEDIUM / an order's status
    const whyKinds = kinds(/cannot\([^;]*;/g);
    it('CHECKPAGE-3: the server sends 16 kinds of difference and 8 reasons for "not checked" (if this number changes, the page needs a sentence for the new one)', () => {
      assert.strictEqual(findingKinds.length, 16, findingKinds.join(', '));
      assert.strictEqual(whyKinds.length, 8, whyKinds.join(', '));
    });
    it('CHECKPAGE-3b: every kind of difference has a sentence of its own on the page (none falls through to the bare code)', () => {
      for (const what of findingKinds) {
        const f = { severity: 'HIGH', what, kind: 'order', id: 'ORD-1', orderId: 'ORD-1', payment: 'ORD-1', reference: 'refund_ORD-1_x', record: 'order', salogStatus: 'LOCKED', escrowStatus: 'LOCKED', paystackStatus: 'failed', expectedKobo: 100, paystackKobo: 200, paidKobo: 100, sellerKobo: 100, totalKobo: 100, paystackRefunds: 1 };
        const r = { summary: { state: 'MISMATCH', findingCount: 1, high: 1 }, coverage: {}, findings: [f], unverifiable: [], fromMs: DAYS.fromMs, toMs: DAYS.toMs };
        const texts = [page.refundCheckReport(r).findings[0].text, page.escrowCheckReport(r).findings[0].text];
        assert.ok(texts.some((t) => !t.includes(what) && t.length > 40), what + ' has no sentence: ' + texts.join(' | '));
      }
    });
    it('CHECKPAGE-3c: every reason for "not checked" has a sentence of its own', () => {
      for (const why of whyKinds) {
        const r = { summary: { state: 'INCOMPLETE', unverifiableCount: 2 }, coverage: {}, findings: [], unverifiable: [{ kind: 'order', id: 'a', why }, { kind: 'order', id: 'b', why }], fromMs: DAYS.fromMs, toMs: DAYS.toMs };
        const notes = [page.refundCheckReport(r).notes[0], page.escrowCheckReport(r).notes[0]];
        assert.ok(notes.some((t) => !t.includes(why)), why + ' has no sentence: ' + notes.join(' | '));
      }
    });
    it('CHECKPAGE-3d: whatever the report holds, only the state CLEAN is ever shown green', () => {
      for (const state of ['INCOMPLETE', 'MISMATCH', 'ERROR', 'SOMETHING_NEW', undefined]) {
        for (const report of [page.refundCheckReport, page.escrowCheckReport]) {
          const w = report({ summary: { state, findingCount: 0, errorCount: 0 }, coverage: {}, findings: [], unverifiable: [], errors: [], fromMs: DAYS.fromMs, toMs: DAYS.toMs });
          assert.notStrictEqual(w.kind, 'ok', String(state));
          assert.doesNotMatch(w.verdict, /^No difference:/, String(state));
        }
      }
    });
  });
});
