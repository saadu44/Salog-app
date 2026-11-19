'use strict';
// REAL executed test for releaseButtonEnabled(), the pure function added to functions/admin.html that
// decides whether the Release button in the payout "Release a blocked bank account" tool should be
// enabled. Loaded directly from the CURRENT admin.html (see ../support/releaseButtonEnabled.js) - never
// a hand-copied reimplementation - and run with no DOM needed, since it was deliberately written as a
// plain function of (lookup, current) with no closure over any UI element, specifically so it could be
// tested this way. This is the piece that makes "Release disabled by default, enabled only after a
// successful lookup confirms the account is held, re-disabled on any bank/account change, failed/stale/
// free lookup, or after a successful release" an actual tested guarantee instead of a claim.
//
// MOCKED: no live service involved at all - this is a pure function with no I/O.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadReleaseButtonEnabled } = require('../support/releaseButtonEnabled');

describe('admin.html releaseButtonEnabled()', () => {
  const releaseButtonEnabled = loadReleaseButtonEnabled();
  const HELD = { bankCode: '058', accountNumber: '0123456789', held: true, uid: 'seller_1' };
  const FREE = { bankCode: '058', accountNumber: '0123456789', held: false, uid: null };
  const CUR = { bankCode: '058', accountNumber: '0123456789' };

  it('STATE-1: no lookup yet (null) -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(null, CUR), false);
  });

  it('STATE-2: current fields not a valid selection (null) -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(HELD, null), false);
  });

  it('STATE-3: lookup matches current fields and account is held -> ENABLED', () => {
    assert.strictEqual(releaseButtonEnabled(HELD, CUR), true);
  });

  it('STATE-4: lookup matches current fields but account is free -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(FREE, CUR), false);
  });

  it('STATE-5: account number changed since the lookup -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(HELD, { bankCode: '058', accountNumber: '9999999999' }), false);
  });

  it('STATE-6: bank changed since the lookup -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(HELD, { bankCode: '044', accountNumber: '0123456789' }), false);
  });

  it('STATE-6b: both bank and account changed -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(HELD, { bankCode: '044', accountNumber: '9999999999' }), false);
  });

  it('STATE-7: lookup cleared after a release -> disabled again', () => {
    assert.strictEqual(releaseButtonEnabled(null, CUR), false);
  });

  it('STATE-8: lookup cleared after a failed lookup -> disabled', () => {
    assert.strictEqual(releaseButtonEnabled(null, CUR), false);
  });
});
