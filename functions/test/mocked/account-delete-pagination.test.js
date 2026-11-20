'use strict';
// REAL executed regression test for the account-deletion post-cleanup fix in functions/index.js: a
// security audit found POST /api/account/delete used a single `.limit(2000)` when deleting a person's
// own posts, so anyone with more than 2000 posts kept their excess posts publicly visible - still
// naming them as the author - even after the rest of their account (profile, wallet, username, the
// Firebase Auth sign-in itself) was genuinely, fully erased. Extracted byte-for-byte from the CURRENT
// functions/index.js (see ../support/accountDeleteModule.js) and run against a real request.
//
// MOCKED: a small purpose-built Firestore-like fake in ../support/accountDeleteModule.js (not the
// shared mockFirestore, which does not model collection queries) and fakes for R2 video deletion,
// Firebase Auth user deletion and the real rate limiter - not live services, see
// test/integration/README.md.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAccountDeleteModule, makeAccountDeleteDb } = require('../support/accountDeleteModule');
const { makeReq, makeRes } = require('../support/httpHarness');

const manyPosts = (authorId, n, prefix = 'p') =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, authorId }));

describe('POST /api/account/delete - post cleanup pagination', () => {
  it('ACCTDEL-1 (THE FIX): a person with 450 posts (more than one 400-sized page) has ALL of them deleted, not just the first page', async () => {
    const db = makeAccountDeleteDb(manyPosts('prolific', 450));
    const { handler } = buildAccountDeleteModule(db);
    const res = makeRes();
    await handler(makeReq('prolific', {}), res);
    assert.strictEqual(res._body && res._body.ok, true, JSON.stringify(res._body));
    assert.strictEqual(db._posts.size, 0, `expected every post to be gone, ${db._posts.size} left behind`);
  });

  it('ACCTDEL-2 (the exact gap reported): with 2,050 posts - past the OLD single .limit(2000) - every post is still gone', async () => {
    const db = makeAccountDeleteDb(manyPosts('veryProlific', 2050));
    const { handler } = buildAccountDeleteModule(db);
    const res = makeRes();
    await handler(makeReq('veryProlific', {}), res);
    assert.strictEqual(res._body && res._body.ok, true, JSON.stringify(res._body));
    assert.strictEqual(db._posts.size, 0, `expected every post to be gone, ${db._posts.size} left behind - this is exactly the old 2000-cap bug if it regresses`);
  });

  it("ACCTDEL-3: another person's posts are never touched by someone else's account deletion", async () => {
    const seed = [...manyPosts('me', 450), ...manyPosts('bystander', 30, 'b')];
    const db = makeAccountDeleteDb(seed);
    const { handler } = buildAccountDeleteModule(db);
    const res = makeRes();
    await handler(makeReq('me', {}), res);
    assert.strictEqual(res._body && res._body.ok, true, JSON.stringify(res._body));
    const remaining = [...db._posts.values()];
    assert.strictEqual(remaining.length, 30, JSON.stringify(remaining));
    assert.ok(remaining.every((p) => p.authorId === 'bystander'), JSON.stringify(remaining));
  });

  it('ACCTDEL-4: a person with very few posts (well under one page) still gets them all deleted, same as before', async () => {
    const db = makeAccountDeleteDb(manyPosts('casual', 3));
    const { handler } = buildAccountDeleteModule(db);
    const res = makeRes();
    await handler(makeReq('casual', {}), res);
    assert.strictEqual(res._body && res._body.ok, true, JSON.stringify(res._body));
    assert.strictEqual(db._posts.size, 0);
  });
});
