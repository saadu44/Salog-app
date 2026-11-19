'use strict';
// REAL executed regression test for the transactional admin release fix (functions/index.js,
// /api/admin/payout-destination-owners/{lookup,release}), written after a second AI's review pointed
// out the first version of /release used a plain get() then delete() - racing two admins releasing the
// same account could delete a brand-new, legitimate claim instead of the stale one either admin
// actually looked at. Extracted byte-for-byte from the CURRENT functions/index.js (see
// ../support/adminPayoutRoutesModule.js) and run against the exact race + the exact compare-and-delete
// guard.
//
// MOCKED: the Firestore mock in ../support/mockFirestore.js, not a live Firestore connection - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildAdminPayoutRoutesModule } = require('../support/adminPayoutRoutesModule');
const { makeMockFirestore, collectionEntries } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

describe('/api/admin/payout-destination-owners/{lookup,release}', () => {
  describe('RELEASE-1: the ordinary happy path - lookup, then release with the exact uid seen', () => {
    let lres, rres, after, logEntry;
    before(async () => {
      const db = makeMockFirestore({ 'payout_destination_owners/058_1111111111': { uid: 'seller_old', bankCode: '058', accountNumber: '1111111111', firstSeenAt: Date.now() } });
      const { lookupHandler, releaseHandler } = buildAdminPayoutRoutesModule(db);
      lres = makeRes();
      await lookupHandler(makeReq('admin1', {}, { query: { bankCode: '058', accountNumber: '1111111111' } }), lres);
      rres = makeRes();
      await releaseHandler(makeReq('admin1', { bankCode: '058', accountNumber: '1111111111', expectedUid: lres._body.uid, note: 'ticket #42' }), rres);
      after = await db.doc('payout_destination_owners/058_1111111111').get();
      logEntry = collectionEntries(db, 'admin_logs').pop();
    });

    it('RELEASE-1: lookup reports the real current holder', () => {
      assert.ok(lres._body.held === true && lres._body.uid === 'seller_old', JSON.stringify(lres._body));
    });
    it('RELEASE-1b: release with the correct expectedUid succeeds', () => {
      assert.ok(rres._body && rres._body.ok === true && rres._body.released === true, JSON.stringify(rres._body));
    });
    it('RELEASE-1c: the claim is actually gone afterward', () => {
      assert.strictEqual(after.exists, false);
    });
    it('RELEASE-1d: the audit log never stores the full account number', () => {
      assert.ok(logEntry && logEntry.note.indexOf('1111111111') === -1 && logEntry.note.indexOf('••••1111') !== -1, JSON.stringify(logEntry));
    });
    it('RELEASE-1e: the audit log still keeps the bank code, reason and previous owner', () => {
      assert.ok(logEntry && logEntry.note.indexOf('058') !== -1 && logEntry.note.indexOf('ticket #42') !== -1 && logEntry.target === 'seller_old', JSON.stringify(logEntry));
    });
  });

  describe('RELEASE-2 (THE FIX): a stale expectedUid - someone new already re-claimed the account', () => {
    let rres, after;
    before(async () => {
      const db = makeMockFirestore({ 'payout_destination_owners/044_2222222222': { uid: 'seller_new', bankCode: '044', accountNumber: '2222222222', firstSeenAt: Date.now() } });
      const { releaseHandler } = buildAdminPayoutRoutesModule(db);
      rres = makeRes();
      await releaseHandler(makeReq('admin2', { bankCode: '044', accountNumber: '2222222222', expectedUid: 'seller_old', note: 'stale request' }), rres);
      after = await db.doc('payout_destination_owners/044_2222222222').get();
    });
    it('RELEASE-2: a stale expectedUid is rejected (409), not silently honoured', () => {
      assert.strictEqual(rres._status, 409, JSON.stringify(rres._body));
    });
    it('RELEASE-2b: the real, newer claim (seller_new) survives untouched', () => {
      assert.ok(after.exists === true && after.data().uid === 'seller_new');
    });
  });

  it('RELEASE-3: releasing a destination nobody holds is a clean no-op', async () => {
    const db = makeMockFirestore({});
    const { releaseHandler } = buildAdminPayoutRoutesModule(db);
    const rres = makeRes();
    await releaseHandler(makeReq('admin1', { bankCode: '058', accountNumber: '3333333333', expectedUid: 'whatever', note: 'ticket #99' }), rres);
    assert.ok(rres._body && rres._body.ok === true && rres._body.released === false, JSON.stringify(rres._body));
  });

  describe('RELEASE-4: a raw API call with no expectedUid at all', () => {
    let rres, after;
    before(async () => {
      const db = makeMockFirestore({ 'payout_destination_owners/058_4444444444': { uid: 'seller_x', bankCode: '058', accountNumber: '4444444444', firstSeenAt: Date.now() } });
      const { releaseHandler } = buildAdminPayoutRoutesModule(db);
      rres = makeRes();
      await releaseHandler(makeReq('admin1', { bankCode: '058', accountNumber: '4444444444' }), rres);   // no expectedUid at all
      after = await db.doc('payout_destination_owners/058_4444444444').get();
    });
    it('RELEASE-4: a release call with no expectedUid is refused (400)', () => {
      assert.strictEqual(rres._status, 400, JSON.stringify(rres._body));
    });
    it('RELEASE-4b: the untouched claim is still exactly as it was', () => {
      assert.ok(after.exists === true && after.data().uid === 'seller_x');
    });
  });

  describe('RELEASE-5 (THE FIX): a direct API call with no reason field at all', () => {
    let rres, after;
    before(async () => {
      const db = makeMockFirestore({ 'payout_destination_owners/058_5555555555': { uid: 'seller_y', bankCode: '058', accountNumber: '5555555555', firstSeenAt: Date.now() } });
      const { releaseHandler } = buildAdminPayoutRoutesModule(db);
      rres = makeRes();
      await releaseHandler(makeReq('admin1', { bankCode: '058', accountNumber: '5555555555', expectedUid: 'seller_y' }), rres);   // no note at all
      after = await db.doc('payout_destination_owners/058_5555555555').get();
    });
    it('RELEASE-5: a direct API call with no reason at all is refused (400)', () => {
      assert.strictEqual(rres._status, 400, JSON.stringify(rres._body));
    });
    it('RELEASE-5b: the claim is untouched', () => {
      assert.ok(after.exists === true && after.data().uid === 'seller_y');
    });
  });

  describe('RELEASE-6: a reason under the 4-character floor', () => {
    let rres, after;
    before(async () => {
      const db = makeMockFirestore({ 'payout_destination_owners/058_6666666666': { uid: 'seller_z', bankCode: '058', accountNumber: '6666666666', firstSeenAt: Date.now() } });
      const { releaseHandler } = buildAdminPayoutRoutesModule(db);
      rres = makeRes();
      await releaseHandler(makeReq('admin1', { bankCode: '058', accountNumber: '6666666666', expectedUid: 'seller_z', note: 'hi' }), rres);   // 2 chars
      after = await db.doc('payout_destination_owners/058_6666666666').get();
    });
    it('RELEASE-6: a too-short reason is also refused server-side (400)', () => {
      assert.strictEqual(rres._status, 400, JSON.stringify(rres._body));
    });
    it('RELEASE-6b: the claim is untouched', () => {
      assert.ok(after.exists === true && after.data().uid === 'seller_z');
    });
  });
});
