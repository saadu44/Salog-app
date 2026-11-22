'use strict';
// REAL executed test for the wallet ledger entries a full financial-ledger audit added to the payout
// path: the instant-transfer debit (PAYOUT_DEBIT) and onTransferDone's two balance-restoring branches
// (PAYOUT_RESTORE, for a failed transfer and for one the bank later reverses). Before this audit, these
// three of the five real wallet-balance-changing operations in functions/index.js wrote NO ledger
// record at all (confirmed by the audit's own exhaustive FieldValue.increment grep) - only escrow/
// dispute release did. payout-idempotency.test.js and payout-otp-and-terminal-failures.test.js already
// prove the WALLET BALANCE itself is correct under retry/race/restart; this file is specifically about
// the new LEDGER rows those same operations now also write - their shape, their kobo math, and that
// they stay exactly as duplicate-safe as the balance changes they record.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

const reqBody = (overrides) => Object.assign({ amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }, overrides);

describe('Wallet ledger entries for the payout debit and restore paths', () => {
  describe('PAYLEDGER-1: a normal withdrawal writes a PAYOUT_DEBIT ledger entry with the right kobo math', () => {
    let db, res;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerL1': { availableBalance: 20000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      res = makeRes();
      await handler(makeReq('sellerL1', reqBody({ amountNgn: 5000 })), res);
    });
    it('PAYLEDGER-1a: exactly one ledger entry exists, keyed "{payoutId}_debit"', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerL1/ledger/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
      assert.strictEqual(entries[0][0], `vendor_wallets/sellerL1/ledger/${res._body.payoutId}_debit`);
    });
    it('PAYLEDGER-1b: DEBIT, 5000 Naira = 500000 kobo, previous balance 20000 = 2000000 kobo, resulting 1500000', () => {
      const entry = db._store.get(`vendor_wallets/sellerL1/ledger/${res._body.payoutId}_debit`);
      assert.strictEqual(entry.type, 'PAYOUT_DEBIT');
      assert.strictEqual(entry.direction, 'DEBIT');
      assert.strictEqual(entry.amountKobo, 500000);
      assert.strictEqual(entry.previousBalanceKobo, 2000000);
      assert.strictEqual(entry.resultingBalanceKobo, 1500000);
      assert.strictEqual(entry.payoutId, res._body.payoutId);
      assert.strictEqual(entry.providerReference, res._body.payoutId);
    });
  });

  describe('PAYLEDGER-2: a transfer that fails restores the balance and writes a PAYOUT_RESTORE entry keyed "{payoutId}_restore_failed"', () => {
    let db, payoutId, onTransferDone;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerL2': { availableBalance: 20000 } });
      const mod = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      onTransferDone = mod.onTransferDone;
      const res = makeRes();
      await mod.handler(makeReq('sellerL2', reqBody({ amountNgn: 5000 })), res);
      payoutId = res._body.payoutId;   // now PROCESSING, wallet already debited to 15000, one PAYOUT_DEBIT entry logged
      await onTransferDone({ reference: payoutId }, false, 'transfer.failed');
    });
    it('PAYLEDGER-2a: the wallet is back to 20000 (the debit was restored exactly once)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerL2').availableBalance, 20000);
    });
    it('PAYLEDGER-2b: a PAYOUT_RESTORE credit entry exists alongside the original debit entry (two entries total, not a rewrite of the first)', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerL2/ledger/'));
      assert.strictEqual(entries.length, 2, JSON.stringify(entries));
      const restore = db._store.get(`vendor_wallets/sellerL2/ledger/${payoutId}_restore_failed`);
      assert.ok(restore, 'expected a restore entry');
      assert.strictEqual(restore.type, 'PAYOUT_RESTORE');
      assert.strictEqual(restore.direction, 'CREDIT');
      assert.strictEqual(restore.amountKobo, 500000);
      assert.strictEqual(restore.previousBalanceKobo, 1500000);   // the balance right before THIS entry, not the original pre-debit balance
      assert.strictEqual(restore.resultingBalanceKobo, 2000000);
    });
    it('PAYLEDGER-2c: the original PAYOUT_DEBIT entry is untouched - an immutable ledger corrects itself with a new row, never an edit to an old one', () => {
      const debit = db._store.get(`vendor_wallets/sellerL2/ledger/${payoutId}_debit`);
      assert.strictEqual(debit.type, 'PAYOUT_DEBIT');
      assert.strictEqual(debit.amountKobo, 500000);
    });
  });

  describe('PAYLEDGER-3: a transfer the bank reverses AFTER it was already PAID writes a PAYOUT_RESTORE entry keyed "{payoutId}_restore_reversed"', () => {
    let db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerL3': { availableBalance: 20000 } });
      const mod = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      const res = makeRes();
      await mod.handler(makeReq('sellerL3', reqBody({ amountNgn: 5000 })), res);
      payoutId = res._body.payoutId;
      await mod.onTransferDone({ reference: payoutId }, true);                       // settles PAID first
      await mod.onTransferDone({ reference: payoutId }, false, 'transfer.reversed');  // the bank sends it back later
    });
    it('PAYLEDGER-3a: the wallet is restored back to 20000', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerL3').availableBalance, 20000);
    });
    it('PAYLEDGER-3b: the restore entry is keyed distinctly from a failed-transfer restore, same kobo shape', () => {
      const restore = db._store.get(`vendor_wallets/sellerL3/ledger/${payoutId}_restore_reversed`);
      assert.ok(restore, 'expected a restore entry');
      assert.strictEqual(restore.type, 'PAYOUT_RESTORE');
      assert.strictEqual(restore.direction, 'CREDIT');
      assert.strictEqual(restore.amountKobo, 500000);
      assert.strictEqual(restore.previousBalanceKobo, 1500000);
      assert.strictEqual(restore.resultingBalanceKobo, 2000000);
      assert.strictEqual(db._store.has(`vendor_wallets/sellerL3/ledger/${payoutId}_restore_failed`), false);
    });
  });

  describe('PAYLEDGER-4: a duplicate "failed" webhook delivery for the same payout restores the balance only once', () => {
    let db, payoutId, onTransferDone;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerL4': { availableBalance: 20000 } });
      const mod = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      onTransferDone = mod.onTransferDone;
      const res = makeRes();
      await mod.handler(makeReq('sellerL4', reqBody({ amountNgn: 5000 })), res);
      payoutId = res._body.payoutId;
      await onTransferDone({ reference: payoutId }, false, 'transfer.failed');   // settles FAILED, restores once
      await onTransferDone({ reference: payoutId }, false, 'transfer.failed');   // a duplicate delivery of the SAME event
    });
    it('PAYLEDGER-4a: the wallet is restored exactly once (20000), never twice (25000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerL4').availableBalance, 20000);
    });
    it('PAYLEDGER-4b: exactly one PAYOUT_RESTORE entry exists - the status guard (`if (p.status !== \'PROCESSING\') return;`) makes the second delivery a clean no-op before it ever reaches the ledger write', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerL4/ledger/') && k.includes('_restore_'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
    });
  });

  describe('PAYLEDGER-5: a GENUINE concurrent double-failure (forced interleaving via db.onRead) still restores only once', () => {
    let db, payoutId, loserError;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerL5': { availableBalance: 20000 } });
      const setupMod = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      const res = makeRes();
      await setupMod.handler(makeReq('sellerL5', reqBody({ amountNgn: 5000 })), res);
      payoutId = res._body.payoutId;

      // Two independent module instances (same mock db) settling the exact same payout "at once" -
      // same technique as release-order.test.js's RELEASE-4 and webhook-refund.test.js's RACE-REFUND.
      const modA = buildPayoutModule(db, makeMockPaystack([], {}));
      const modB = buildPayoutModule(db, makeMockPaystack([], {}));
      let armed = true;
      db.onRead = async (path) => {
        if (armed && path === `payout_requests/${payoutId}`) {
          armed = false;
          await modB.onTransferDone({ reference: payoutId }, false, 'transfer.failed');   // B commits fully first
        }
      };
      loserError = null;
      try { await modA.onTransferDone({ reference: payoutId }, false, 'transfer.failed'); }
      catch (e) { loserError = e; }   // A retries against B's already-settled FAILED status and no-ops cleanly (no throw expected - see below)
    });
    it('PAYLEDGER-5a: neither call throws - the loser retries and finds p.status !== \'PROCESSING\', a clean no-op, not an error', () => {
      assert.strictEqual(loserError, null);
    });
    it('PAYLEDGER-5b: the wallet was restored exactly once (20000), not twice (25000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerL5').availableBalance, 20000);
    });
    it('PAYLEDGER-5c: exactly one PAYOUT_RESTORE entry exists', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerL5/ledger/') && k.includes('_restore_'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
    });
  });
});
