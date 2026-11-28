'use strict';
// GET /api/users/:id/posts - the posts a profile shows (28 November 2026: a profile showed only the
// posts the phone happened to hold, which is the newest 60 of everybody together). The REAL route and
// the REAL block check of functions/index.js; Firestore is the stand-in.
//   UPOSTS-1  one person's posts, newest first, at most 60, with how many there are in all - and not
//             anybody else's, nor a Page's (a Page's post carries the Page's id as its author)
//   UPOSTS-2  nothing for a banned account, nor across a block in either direction; my own, always
//   UPOSTS-3  an id that is not an id is refused before anything is read
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
function build(docs) {
  const db = makeMockFirestore(docs); db.realOrder = true;   // the posts are asked for in order: answer in order, as Firestore does
  const pass = (req, res, next) => next();
  const mod = loadFreshModule([
    extractBetween(s, 'async function isBlockedPair(uidA, uidB) {', '\n// Batch version of isBlockedPair', INDEX_JS_PATH),
    extractBetween(s, "const userPostsLimit = rateLimit(", '\n// Searches posts by their text', INDEX_JS_PATH),
  ], {
    db, auth: pass, rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k',
    okId: (x) => typeof x === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(x),
    fail: (res, code, msg) => res.status(code).json({ error: msg }),
    console: { error() {}, warn() {} },
  });
  return async (me, id) => { const res = makeRes(); await mod.routeFor('/api/users/:id/posts')(makeReq(me, {}, { params: { id } }), res); return { status: res._status, body: res._body }; };
}
const post = (authorId, timestamp, extra) => Object.assign({ authorId, timestamp, content: 'x' }, extra || {});

describe('GET /api/users/:id/posts', () => {
  it('UPOSTS-1: one person\'s posts, newest first, at most 60, with the count of all of them', async () => {
    const docs = { 'users/ada': { displayName: 'Ada' }, 'posts/other': post('bola', 999), 'posts/pagepost': post('page_1', 998, { isPagePost: true, pageId: 'page_1', ownerId: 'ada' }) };
    for (let i = 1; i <= 75; i++) docs[`posts/a${i}`] = post('ada', i);
    const r = await build(docs)('me', 'ada');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.total, 75);
    assert.strictEqual(r.body.items.length, 60);
    assert.deepStrictEqual(r.body.items.slice(0, 3).map((x) => x.id), ['a75', 'a74', 'a73']);
    assert.ok(r.body.items.every((x) => /^a\d+$/.test(x.id)), 'nobody else\'s post, and no Page\'s');
    assert.deepStrictEqual((await build(docs)('me', 'nobody')).body, { items: [], total: 0 });
  });

  it('UPOSTS-2: nothing for a banned account, nor across a block either way - my own posts always', async () => {
    const docs = {
      'users/ban': { banned: true }, 'posts/b1': post('ban', 5),
      'users/iblocked': {}, 'posts/i1': post('iblocked', 5),
      'users/blockedme': {}, 'posts/m1': post('blockedme', 5),
      'users/me/private/blocks': { ids: ['iblocked'] },
      'users/blockedme/private/blocks': { ids: ['me'] },
      'users/me': { banned: true }, 'posts/mine': post('me', 7),
      'users/odd': { banned: 'true' }, 'posts/o1': post('odd', 5),
    };
    const get = build(docs);
    for (const id of ['ban', 'iblocked', 'blockedme']) assert.deepStrictEqual((await get('me', id)).body, { items: [], total: 0 }, id);
    assert.deepStrictEqual((await get('me', 'me')).body.items.map((x) => x.id), ['mine']);
    assert.deepStrictEqual((await get('me', 'odd')).body.items.map((x) => x.id), ['o1'], 'a look-alike of the mark hides nobody');
  });

  it('UPOSTS-3: an id that is not an id is refused', async () => {
    const get = build({});
    for (const bad of ['', 'a/b', 'x y', '../users']) assert.strictEqual((await get('me', bad)).status, 400, bad);
  });
});
