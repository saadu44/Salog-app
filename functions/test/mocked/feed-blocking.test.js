'use strict';
// REAL executed regression test for the Feed-blocking gap a security audit found: /api/posts/search
// filtered out a blocked author's posts, but /api/feed/for-you, /api/feed/tab and /api/feed/videos never
// did - so blocking someone did not actually stop their posts/videos from showing up in any of the
// three main Feed surfaces, only from search results. Extracted byte-for-byte from the CURRENT
// functions/index.js (see ../support/feedModule.js, including the real blockedAuthorsAgainst/
// pickDiverse functions the fix uses) and run against real requests.
//
// MOCKED: the Firestore mock in ../support/mockFirestore.js (real behaviour for users/*/private/blocks
// reads, which is what this fix depends on) and small fakes for the pre-existing, unrelated ranking
// machinery (feedCandidates, loadProfile, etc. - see feedModule.js's own comment) - not live services,
// see test/integration/README.md.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildFeedModule } = require('../support/feedModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const post = (id, authorId, overrides) => Object.assign({
  id, authorId, ts: Date.now(), likes: 0, comments: 0, cat: 'general', tags: [], penalty: 0, pageId: '', hashtags: [], isPage: false,
}, overrides);

// 'me' blocks 'iBlocked' one way, and 'blockedMe' blocks 'me' the other way - covers both directions
// blockedAuthorsAgainst is supposed to catch.
function dbWithBlocks() {
  return makeMockFirestore({
    'users/me/private/blocks': { ids: ['iBlocked'] },
    'users/blockedMe/private/blocks': { ids: ['me'] },
  });
}

describe('/api/feed/for-you - blocking', () => {
  it('FEED-1: a post from someone the viewer blocked is excluded', async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'iBlocked'), post('p2', 'friend')];
    const { forYou } = buildFeedModule(db, { feedCandidates: async () => posts });
    const res = makeRes();
    await forYou(makeReq('me', {}, { query: {} }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('p2') && !ids.includes('p1'), JSON.stringify(res._body));
  });
  it('FEED-2: a post from someone who blocked the viewer (the OTHER direction) is also excluded', async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'blockedMe'), post('p2', 'friend')];
    const { forYou } = buildFeedModule(db, { feedCandidates: async () => posts });
    const res = makeRes();
    await forYou(makeReq('me', {}, { query: {} }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('p2') && !ids.includes('p1'), JSON.stringify(res._body));
  });
  it('FEED-3: an ordinary unrelated author is not affected', async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'friend')];
    const { forYou } = buildFeedModule(db, { feedCandidates: async () => posts });
    const res = makeRes();
    await forYou(makeReq('me', {}, { query: {} }), res);
    assert.deepStrictEqual(res._body.items.map((i) => i.id), ['p1']);
  });
});

describe('/api/feed/tab - blocking', () => {
  it("FEED-4: tab=following excludes a blocked author even though explicitly in ?authors=", async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'iBlocked'), post('p2', 'friend')];
    const { tab } = buildFeedModule(db, { recentPosts: async () => posts });
    const res = makeRes();
    await tab(makeReq('me', {}, { query: { tab: 'following', authors: 'iBlocked,friend' } }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('p2') && !ids.includes('p1'), JSON.stringify(res._body));
  });
  it('FEED-5: tab=popular excludes a blocked author', async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'iBlocked', { likes: 10 }), post('p2', 'friend', { likes: 5 })];
    const { tab } = buildFeedModule(db, { recentPosts: async () => posts });
    const res = makeRes();
    await tab(makeReq('me', {}, { query: { tab: 'popular' } }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('p2') && !ids.includes('p1'), JSON.stringify(res._body));
  });
  it('FEED-6: tab=topic excludes a blocked author', async () => {
    const db = dbWithBlocks();
    const posts = [post('p1', 'iBlocked', { cat: 'sports' }), post('p2', 'friend', { cat: 'sports' })];
    const { tab } = buildFeedModule(db, { recentPosts: async () => posts });
    const res = makeRes();
    await tab(makeReq('me', {}, { query: { tab: 'topic', t: 'sports', kind: 'topic' } }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('p2') && !ids.includes('p1'), JSON.stringify(res._body));
  });
});

describe('/api/feed/videos - blocking', () => {
  it('FEED-7: a video from a blocked author is excluded', async () => {
    const db = dbWithBlocks();
    const videos = [post('v1', 'iBlocked'), post('v2', 'friend')];
    const { videos: videosRoute } = buildFeedModule(db, { feedCandidates: async () => videos });
    const res = makeRes();
    await videosRoute(makeReq('me', {}, { query: {} }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('v2') && !ids.includes('v1'), JSON.stringify(res._body));
  });
  it('FEED-8: the Following videos tab excludes a blocked author even if explicitly listed in ?authors=', async () => {
    const db = dbWithBlocks();
    const videos = [post('v1', 'iBlocked'), post('v2', 'friend')];
    const { videos: videosRoute } = buildFeedModule(db, { feedCandidates: async () => videos });
    const res = makeRes();
    await videosRoute(makeReq('me', {}, { query: { authors: 'iBlocked,friend' } }), res);
    const ids = res._body.items.map((i) => i.id);
    assert.ok(ids.includes('v2') && !ids.includes('v1'), JSON.stringify(res._body));
  });
});

describe('blockedAuthorsAgainst - the shared batch helper itself', () => {
  it('FEED-9: an empty candidate list needs no Firestore read and returns an empty set', async () => {
    const db = dbWithBlocks();
    let reads = 0;
    const realDoc = db.doc.bind(db);
    db.doc = (p) => { reads++; return realDoc(p); };
    const { forYou } = buildFeedModule(db, { feedCandidates: async () => [] });
    const res = makeRes();
    await forYou(makeReq('me', {}, { query: {} }), res);
    assert.strictEqual(res._body.items.length, 0);
    assert.strictEqual(reads, 0, 'no candidates means blockedAuthorsAgainst should short-circuit before touching Firestore at all');
  });
  it("FEED-10: the viewer's own block-list doc is read only ONCE no matter how many distinct authors are checked", async () => {
    const db = dbWithBlocks();
    const pathCounts = {};
    const realDoc = db.doc.bind(db);
    db.doc = (p) => { pathCounts[p] = (pathCounts[p] || 0) + 1; return realDoc(p); };
    const posts = [post('p1', 'a'), post('p2', 'b'), post('p3', 'c'), post('p4', 'a')];   // 'a' repeated - still one read
    const { forYou } = buildFeedModule(db, { feedCandidates: async () => posts });
    const res = makeRes();
    await forYou(makeReq('me', {}, { query: {} }), res);
    assert.strictEqual(pathCounts['users/me/private/blocks'], 1, JSON.stringify(pathCounts));
    assert.strictEqual(pathCounts['users/a/private/blocks'], 1, JSON.stringify(pathCounts));
  });
});
