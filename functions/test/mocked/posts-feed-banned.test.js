'use strict';
// The posts feeds (For You, the tabs, Videos) leave out the posts of banned people. They used to
// read "the banned people" as one list of at most 300, and took a list they could not read to be
// empty - the same two faults found in the marketplace's seller filter on 26 November 2026. Now
// every author is looked up by their own record, and a failed look-up fails the request.
//
// These run the REAL feedCandidates('recent') and videoPool() (../support/catalogModule.js).
// MOCKED: Firestore is the stand-in (realOrder on); the feed's own scoring is a fake that drops nothing.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildCatalogModule } = require('../support/catalogModule');
const { makeMockFirestore } = require('../support/mockFirestore');

const T0 = 1764000000000;
const uid = (i) => 'u' + String(i).padStart(4, '0');
// one post by each of `banned` banned people, then one by each of `fine` others (theirs are the newest)
function world(banned, fine, extra = {}) {
  const docs = {};
  for (let i = 0; i < banned + fine; i++) {
    docs[`posts/post${String(i).padStart(4, '0')}`] = { content: 'Post number ' + i, authorId: uid(i), timestamp: T0 + i * 1000, mediaType: i % 3 === 0 ? 'VIDEO' : 'TEXT' };
    docs[`users/${uid(i)}`] = i < banned ? { banned: true } : { fullName: 'Person ' + i };
  }
  const db = makeMockFirestore(Object.assign(docs, extra)); db.realOrder = true;
  return db;
}
const quiet = async (body) => { const e = console.error; console.error = () => {}; try { return await body(); } finally { console.error = e; } };

describe('Posts of banned people are left out completely, and never by guessing', () => {
  it('POSTBAN-1: 350 banned people (more than the 300 the old list stopped at): not one of their posts is in the feed\'s pool', async () => {
    const mod = buildCatalogModule(world(350, 40), { settings: { feedWindowPosts: 1000 } });
    const pool = await mod.feedCandidates('recent');
    assert.strictEqual(pool.length, 40);
    assert.ok(pool.every((p) => Number(p.authorId.slice(1)) >= 350));
  });
  it('POSTBAN-2: who is banned cannot be read -> the request fails, no unchecked post is offered; nothing is asked again for 15 seconds', async () => {
    const db = world(2, 5); let tries = 0;
    db.getAll = async () => { tries++; throw new Error('UNAVAILABLE'); };
    const mod = buildCatalogModule(db);
    await assert.rejects(mod.feedCandidates('recent'), /^Error: who is banned could not be checked - UNAVAILABLE$/);
    await assert.rejects(mod.feedCandidates('recent'), /could not be checked a moment ago/);
    await assert.rejects(mod.feedCandidates('posts'), /could not be checked a moment ago/);
    assert.strictEqual(tries, 1);
  });
  it('POSTBAN-3: someone banned after the last look is out as soon as the pool is next built; a post with no usable author is offered to nobody', async () => {
    const db = world(0, 3, { 'posts/noauthor': { content: 'x', authorId: '', timestamp: T0 + 9e6 }, 'posts/oddauthor': { content: 'y', authorId: 'a/b', timestamp: T0 + 9e6 + 1 } });
    const mod = buildCatalogModule(db);
    assert.deepStrictEqual((await mod.feedCandidates('recent')).map((p) => p.authorId).sort(), [uid(0), uid(1), uid(2)]);
    db._store.set('users/' + uid(1), { banned: true });
    assert.deepStrictEqual((await mod.feedCandidates('recent')).map((p) => p.authorId).sort(), [uid(0), uid(2)]);
  });
  // 28 November 2026. A post carries the time its phone's clock had, and a phone's clock can be set wrong.
  it('POSTTIME-1: a post dated in the future does not rank as the newest of all - it counts from when it arrived; an honest time is left as it is', async () => {
    const now = Date.now();
    const db = world(0, 3, {
      'posts/nextyear': { content: 'Written on a phone set a year ahead', authorId: uid(0), timestamp: now + 365 * 86400000 },
      'posts/nextyearvideo': { content: 'A video from the same phone', authorId: uid(0), timestamp: now + 365 * 86400000, mediaType: 'VIDEO', mediaUrlsJson: 'https://pub-x.r2.dev/videos/u0000/202611/0123456789abcdef0123456789abcdef.mp4' },
      'posts/minuteahead': { content: 'A clock one minute fast', authorId: uid(1), timestamp: now + 60000 },
      'posts/justnow': { content: 'Written just now', authorId: uid(2), timestamp: now - 1000 },
    });
    const mod = buildCatalogModule(db);
    const byId = Object.fromEntries((await mod.feedCandidates('recent')).map((p) => [p.id, p.ts]));
    assert.ok(byId.nextyear <= now + 5000, `ranked at ${new Date(byId.nextyear).toISOString()}`);
    assert.strictEqual(byId.minuteahead, now + 60000);
    assert.strictEqual(byId.justnow, now - 1000);
    assert.strictEqual(byId.post0002, T0 + 2000);
    const video = (await mod.videoPool()).find((p) => p.id === 'nextyearvideo');
    assert.ok(video && video.ts <= now + 5000, 'the Videos pool the same');
  });

  it('POSTBAN-4: the Videos pool - older videos than the recent posts are looked up by their authors too; if that fails no older video is offered', async () => {
    // 30 recent posts in the shared list, 90 more posts older than them; every third is a video
    const db = world(0, 120), mod = buildCatalogModule(db, { settings: { feedWindowPosts: 30 } });
    db._store.set('users/' + uid(3), { banned: true });   // an older video's author: not among the recent posts' authors
    const pool = await mod.videoPool();
    assert.ok(pool.some((p) => p.authorId === uid(6)), 'older videos are in it');
    assert.ok(!pool.some((p) => p.authorId === uid(3)), 'but not the banned author\'s');
    // the look-up of the older videos' authors fails: only the recent (checked) videos are offered
    const db2 = world(0, 120), mod2 = buildCatalogModule(db2, { settings: { feedWindowPosts: 30 } }), real = db2.getAll;
    let calls = 0; db2.getAll = async (...a) => { calls++; if (calls > 1) throw new Error('UNAVAILABLE'); return real(...a); };
    const pool2 = await quiet(() => mod2.videoPool());
    assert.ok(pool2.length > 0 && pool2.every((p) => Number(p.authorId.slice(1)) >= 90), 'only videos from the 30 recent posts');
    // ...and an older list that WAS checked is not brought back once its time is up
    const db3 = world(0, 120), mod3 = buildCatalogModule(db3, { settings: { feedWindowPosts: 30 } }), real3 = db3.getAll;
    assert.ok((await mod3.videoPool()).some((p) => Number(p.authorId.slice(1)) < 90));
    // "its time is up" means the clock has moved on since the list was built (the list is kept for 0
    // seconds here). On a fast machine both calls can fall in the same millisecond, and then the list is
    // rightly still in use - which failed this test once on main, 28 November 2026. So: wait for the clock.
    const builtAt = Date.now(); while (Date.now() === builtAt) await new Promise((r) => setTimeout(r, 1));
    db3.getAll = async (...a) => { if (a.some((r) => r && /^users\/u00[0-8]/.test(r.__path || ''))) throw new Error('UNAVAILABLE'); return real3(...a); };
    const pool3 = await quiet(() => mod3.videoPool());
    assert.ok(pool3.length > 0 && pool3.every((p) => Number(p.authorId.slice(1)) >= 90), 'the earlier older videos are dropped too');
  });

  // 28 November 2026: the Videos pool asks for the videos alone (index posts: mediaType, timestamp).
  it('VPOOL-1: a video older than the newest 1500 posts is found; if the videos-only query fails, the newest posts are read instead as before', async () => {
    // 5 old videos, then 1600 newer posts that are not videos
    const many = () => {
      const docs = {};
      for (let i = 0; i < 1605; i++) {
        docs[`posts/p${String(i).padStart(5, '0')}`] = { content: 'Post ' + i, authorId: uid(i % 50), timestamp: T0 + i * 1000, mediaType: i < 5 ? 'VIDEO' : 'TEXT' };
      }
      for (let i = 0; i < 50; i++) docs[`users/${uid(i)}`] = { fullName: 'Person ' + i };
      const db = makeMockFirestore(docs); db.realOrder = true; return db;
    };
    const db = many(), mod = buildCatalogModule(db, { settings: { feedWindowPosts: 30 } });
    assert.deepStrictEqual((await mod.videoPool()).map((p) => p.id), ['p00004', 'p00003', 'p00002', 'p00001', 'p00000'], 'all five, newest first');

    // the same world, but the videos-only query is refused as Firestore refuses a query whose index is missing
    const db2 = many(), mod2 = buildCatalogModule(db2, { settings: { feedWindowPosts: 30 } }), realCollection = db2.collection;
    let refused = 0;
    db2.collection = (name) => {
      const c = realCollection(name), realWhere = c.where;
      c.where = (field, ...rest) => {
        if (name !== 'posts' || field !== 'mediaType') return realWhere(field, ...rest);
        const failing = { orderBy: () => failing, select: () => failing, limit: () => failing, get: async () => { refused++; throw new Error('9 FAILED_PRECONDITION: The query requires an index.'); } };
        return failing;
      };
      return c;
    };
    const pool2 = await quiet(() => mod2.videoPool());
    assert.strictEqual(refused, 1);
    assert.deepStrictEqual(pool2, [], 'the old way reaches only the newest 1500 posts: none of the five - and nothing fails');
    // ...and with videos inside the newest 1500, the old way still finds them
    db2._store.set('posts/p01000', Object.assign({}, db2._store.get('posts/p01000'), { mediaType: 'VIDEO' }));
    const mod2b = buildCatalogModule(db2, { settings: { feedWindowPosts: 30 } });
    assert.deepStrictEqual((await quiet(() => mod2b.videoPool())).map((p) => p.id), ['p01000']);
  });
});
