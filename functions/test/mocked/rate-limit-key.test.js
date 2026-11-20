'use strict';
// REAL executed regression test for the rate-limit key fix in functions/index.js: a security audit
// found userKey() hashed the WHOLE raw Authorization header, so a genuinely signed-in person's own
// named-limiter bucket (strictLimit, commentLimit, audioLimit, ...) reset itself on every token refresh
// (hourly, or on demand) instead of staying tied to who they actually are. Extracted byte-for-byte from
// the CURRENT functions/index.js (see ../support/rateLimitKeyModule.js) and run against real,
// unverified-but-realistically-shaped tokens - see that module's own comment on why no signature is
// needed to test this (uidFromToken deliberately never checks one; the real check is still auth()'s
// own verifyIdToken(), untouched by this fix and not exercised here).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildRateLimitKeyModule, fakeReq, fakeIdToken } = require('../support/rateLimitKeyModule');

describe('userKey / uidFromToken', () => {
  it('RATE-1: pulls the UID straight out of a realistically-shaped token', () => {
    const { uidFromToken } = buildRateLimitKeyModule();
    assert.strictEqual(uidFromToken(fakeIdToken('seller_abc', { iat: 1000, exp: 4600 })), 'seller_abc');
  });

  it('RATE-2 (THE FIX): two refreshed tokens for the SAME person - different iat/exp/signature, same UID - key to the SAME bucket', () => {
    const { userKey } = buildRateLimitKeyModule();
    const before = fakeIdToken('seller_abc', { iat: 1000, exp: 4600, auth_time: 1000 });
    const afterRefresh = fakeIdToken('seller_abc', { iat: 9999, exp: 13599, auth_time: 1000 });   // same auth_time (same real sign-in), new iat/exp (a token refresh)
    assert.notStrictEqual(before, afterRefresh, 'the two fake tokens must actually differ, or this test proves nothing');
    const k1 = userKey(fakeReq(`Bearer ${before}`));
    const k2 = userKey(fakeReq(`Bearer ${afterRefresh}`));
    assert.strictEqual(k1, k2, `expected the same rate-limit bucket across a token refresh, got ${k1} vs ${k2}`);
  });

  it('RATE-3: two different people never collide into the same bucket', () => {
    const { userKey } = buildRateLimitKeyModule();
    const k1 = userKey(fakeReq(`Bearer ${fakeIdToken('seller_abc')}`));
    const k2 = userKey(fakeReq(`Bearer ${fakeIdToken('seller_xyz')}`));
    assert.notStrictEqual(k1, k2);
  });

  it('RATE-4: a garbage Authorization value (not JWT-shaped) never throws - it just falls back to keying on the raw string, same as before this fix', () => {
    const { userKey } = buildRateLimitKeyModule();
    assert.doesNotThrow(() => userKey(fakeReq('Bearer not-a-real-token-at-all')));
    const k = userKey(fakeReq('Bearer not-a-real-token-at-all'));
    assert.ok(k.startsWith('u:'), k);
  });

  it('RATE-5: no Authorization header at all falls back to the per-address key, unchanged from before this fix', () => {
    const { userKey } = buildRateLimitKeyModule();
    const k = userKey(fakeReq(undefined, '203.0.113.9'));
    assert.strictEqual(k, 'ip:203.0.113.9');
  });

  it('RATE-6 (illustrates the bug this fixes): hashing the raw header the OLD way would have put those same two refreshed tokens in different buckets', () => {
    const crypto = require('crypto');
    const oldStyleKey = (authHeader) => 'u:' + crypto.createHash('sha1').update(authHeader).digest('hex').slice(0, 24);
    const before = `Bearer ${fakeIdToken('seller_abc', { iat: 1000, exp: 4600 })}`;
    const afterRefresh = `Bearer ${fakeIdToken('seller_abc', { iat: 9999, exp: 13599 })}`;
    assert.notStrictEqual(oldStyleKey(before), oldStyleKey(afterRefresh), 'confirms the pre-fix scheme really did reset the bucket on every refresh');
  });
});
