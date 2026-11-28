'use strict';
// A review of Pages, 28 November 2026. The REAL routes and helpers of functions/index.js; Firestore
// and storage are stand-ins.
//   PGA-1  editing a page keeps the photo and cover it already has, whoever edits it (an admin, or a new
//          owner after the page changed hands: both were wiped by their first edit of anything)
//   PGA-2  a NEW picture must still be a file the person changing it put up themselves
//   PGA-3  GET /api/pages/:id/posts: the page's newest posts and how many it has; nothing of a paused
//          page, of one whose owner is banned, or across a block with its owner - except to its team
//   PGA-4  the files of a Page's post are removed with it: they sit in the folder of whoever on the team
//          posted (the Page's id was looked for as a folder, so none ever was) - and a video's poster too
//   PGA-5  deleting a page takes ALL its posts, threads and listings (each read stopped at 400), and the
//          unanswered request to give it away
//   PGA-6  a request to give a page away is honoured only while the one who asked still owns it
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
const PUB = 'https://pub-x.r2.dev';
const HEX = '0123456789abcdef0123456789abcdef';
const pass = (req, res, next) => next();
const okId = (x) => typeof x === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(x);
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const FieldValue = { arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), delete: () => ({ __delete: true }) };
const HELPERS = extractBetween(s, 'const pageRole = (pg, team, uid) =>', '\n// Your role on this page, and (for the owner and admins) the team.', INDEX_JS_PATH);
const BLOCKS = extractBetween(s, 'async function isBlockedPair(uidA, uidB) {', '\n// Batch version of isBlockedPair', INDEX_JS_PATH);
const CLEANUP = extractBetween(s, 'async function deleteVideoOfPost(post) {', "\n\napp.post('/api/admin/posts/:id/delete'", INDEX_JS_PATH);
function base(db, extra) {
  const removed = [];
  return Object.assign({
    db, okId, clip, fail, FieldValue, pageLimit: pass, strictLimit: pass, auth: pass, nowMs: () => 1000, verKey: (k, id) => `${k}_${id}`,
    r2Config: () => ({ publicUrl: PUB }), presign: (cfg, o) => `signed:${o.key}`,
    fetch: async (u) => { removed.push(String(u).replace('signed:', '')); return { ok: true, status: 200 }; },
    notifySocial: () => {}, shownName: (names) => (names || []).find(Boolean) || '',
    rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k',
    console: { error() {}, warn() {} }, _removed: removed,
  }, extra || {});
}
const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };

describe('editing a page', () => {
  const MINE = `${PUB}/images/owner/202611/${HEX}.jpg`, COVER = `${PUB}/images/owner/202611/${HEX.replace('0123', 'cccc')}.jpg`;
  const seed = () => ({ 'pages/pg1': { ownerId: 'owner', name: 'Kano Fabrics', handle: 'kanofabrics', bio: 'Old', avatarUrl: MINE, coverUrl: COVER }, 'pages/pg1/team/roster': { adminIds: ['adm'], editorIds: [] } });
  const route = (db) => loadFreshModule([HELPERS, extractBetween(s, "// A Page's new name, onto every listing of it.", '\n\n// Owner: delete the page for good.', INDEX_JS_PATH)], base(db)).routeFor('/api/pages/:id/update');
  const sent = (extra) => Object.assign({ name: 'Kano Fabrics', category: 'Fashion', bio: 'New words', avatarUrl: MINE, coverUrl: COVER, whatsapp: '', city: '', hours: '' }, extra);

  it('PGA-1: an admin - and a new owner - saving any change keeps the photo and the cover the page already has', async () => {
    for (const who of ['adm', 'newowner']) {
      const docs = seed(); if (who === 'newowner') docs['pages/pg1'].ownerId = 'newowner';
      const db = makeMockFirestore(docs);
      const r = await call(route(db), makeReq(who, sent(), { params: { id: 'pg1' } }));
      assert.strictEqual(r._status, 200, JSON.stringify(r._body));
      const pg = (await db.doc('pages/pg1').get()).data();
      assert.deepStrictEqual([pg.bio, pg.avatarUrl, pg.coverUrl], ['New words', MINE, COVER], who);
    }
  });

  it('PGA-2: a new picture must be the editor\'s own upload; taking a picture off still works', async () => {
    const db = makeMockFirestore(seed());
    const admPic = `${PUB}/images/adm/202611/${HEX}.jpg`;
    await call(route(db), makeReq('adm', sent({ avatarUrl: admPic }), { params: { id: 'pg1' } }));
    assert.strictEqual((await db.doc('pages/pg1').get()).data().avatarUrl, admPic, 'the admin\'s own upload is taken');
    await call(route(db), makeReq('adm', sent({ avatarUrl: 'https://evil.example/x.jpg' }), { params: { id: 'pg1' } }));
    assert.strictEqual((await db.doc('pages/pg1').get()).data().avatarUrl, '', 'somebody else\'s address is not');
    const db2 = makeMockFirestore(seed());
    await call(route(db2), makeReq('adm', sent({ avatarUrl: `${PUB}/images/stranger/202611/${HEX}.jpg` }), { params: { id: 'pg1' } }));
    assert.strictEqual((await db2.doc('pages/pg1').get()).data().avatarUrl, '', 'nor a file from another person\'s folder');
    await call(route(db2), makeReq('owner', sent({ coverUrl: '' }), { params: { id: 'pg1' } }));
    assert.strictEqual((await db2.doc('pages/pg1').get()).data().coverUrl, '');
  });
});

describe('GET /api/pages/:id/posts', () => {
  const route = (db) => loadFreshModule([HELPERS, BLOCKS, extractBetween(s, 'const userPostsLimit = rateLimit(', '\n// Searches posts by their text', INDEX_JS_PATH)], base(db)).routeFor('/api/pages/:id/posts');
  // the posts are asked for in order: the stand-in answers in order, as Firestore does
  const get = async (db, me, id) => { db.realOrder = true; return (await call(route(db), makeReq(me, {}, { params: { id } })))._body; };

  it('PGA-3: the newest posts and the count; nothing of a paused page, a banned owner\'s, or across a block - except to the team', async () => {
    const docs = { 'pages/pg1': { ownerId: 'owner', name: 'Shop' }, 'pages/pg1/team/roster': { adminIds: [], editorIds: ['ed'] }, 'posts/other': { pageId: 'pg2', authorId: 'pg2', timestamp: 999 } };
    for (let i = 1; i <= 70; i++) docs[`posts/p${i}`] = { pageId: 'pg1', authorId: 'pg1', isPagePost: true, timestamp: i };
    const open = await get(makeMockFirestore(docs), 'visitor', 'pg1');
    assert.deepStrictEqual([open.total, open.items.length, open.items[0].id, open.items[59].id], [70, 60, 'p70', 'p11']);
    assert.deepStrictEqual(await get(makeMockFirestore(docs), 'visitor', 'nopage'), { items: [], total: 0 });
    for (const [mark, extra] of [['paused', { isHidden: true }], ['banned owner', { ownerBanned: true }]]) {
      const d = Object.assign({}, docs, { 'pages/pg1': Object.assign({}, docs['pages/pg1'], extra) });
      assert.deepStrictEqual(await get(makeMockFirestore(d), 'visitor', 'pg1'), { items: [], total: 0 }, mark);
      assert.strictEqual((await get(makeMockFirestore(d), 'ed', 'pg1')).total, 70, mark + ': its own team still sees them');
      assert.strictEqual((await get(makeMockFirestore(d), 'owner', 'pg1')).total, 70);
    }
    for (const blocks of [{ 'users/visitor/private/blocks': { ids: ['owner'] } }, { 'users/owner/private/blocks': { ids: ['visitor'] } }]) {
      assert.deepStrictEqual(await get(makeMockFirestore(Object.assign({}, docs, blocks)), 'visitor', 'pg1'), { items: [], total: 0 });
    }
  });
});

describe('what a deleted Page post, and a deleted page, leave behind', () => {
  it('PGA-4: the files of a Page\'s post are removed from the folder of whoever on the team posted it - never anyone else\'s', async () => {
    const db = makeMockFirestore({ 'pages/pg1': { ownerId: 'owner' }, 'pages/pg1/team/roster': { adminIds: ['adm'], editorIds: ['ed'] } });
    const g = base(db);
    const mod = loadFreshModule([HELPERS, CLEANUP], g, ['deleteVideoOfPost']);
    const pic = (who) => `${PUB}/images/${who}/202611/${HEX}.jpg`;
    await mod.deleteVideoOfPost({ authorId: 'pg1', pageId: 'pg1', isPagePost: true, mediaUrlsJson: JSON.stringify([pic('ed'), pic('owner'), pic('stranger'), 'https://evil.example/a.jpg']) });
    assert.deepStrictEqual(g._removed, [`images/ed/202611/${HEX}.jpg`, `images/owner/202611/${HEX}.jpg`]);
    // a video with its poster
    g._removed.length = 0;
    const pHex = HEX.replace('0123', 'bbbb');
    await mod.deleteVideoOfPost({ authorId: 'pg1', pageId: 'pg1', isPagePost: true, mediaUrlsJson: `${PUB}/videos/adm/202611/${HEX}.mp4?r=0.5625&p=202612-${pHex}` });
    assert.deepStrictEqual(g._removed, [`videos/adm/202611/${HEX}.mp4`, `images/adm/202612/${pHex}.jpg`]);
    // a person's own post: their folder only, as before
    g._removed.length = 0;
    await mod.deleteVideoOfPost({ authorId: 'ada', mediaUrlsJson: JSON.stringify([pic('ada'), pic('owner')]) });
    assert.deepStrictEqual(g._removed, [`images/ada/202611/${HEX}.jpg`]);
    // a post that only CLAIMS a page it is not of (no such page): nothing
    g._removed.length = 0;
    await mod.deleteVideoOfPost({ authorId: 'ghost', pageId: 'ghost', isPagePost: true, mediaUrlsJson: pic('owner') });
    assert.deepStrictEqual(g._removed, []);
  });

  it('PGA-5: deleting a page takes all of it - more than one read of each kind - and the unanswered request to give it away', async () => {
    const docs = { 'pages/pg1': { ownerId: 'owner', name: 'Shop', handle: 'shop1' }, 'page_handles/shop1': { pageId: 'pg1' }, 'page_transfers/pg1': { pageId: 'pg1', fromUid: 'owner', toUid: 'bola' },
      'posts/keep': { pageId: 'pg2', authorId: 'pg2' }, 'products/keep': { pageId: 'pg2', isPageShop: true }, 'pageConversations/keep': { pageId: 'pg2' } };
    for (let i = 0; i < 450; i++) {
      docs[`posts/x${i}`] = { pageId: 'pg1', authorId: 'pg1', isPagePost: true, mediaUrlsJson: '' };
      docs[`products/y${i}`] = { pageId: 'pg1', isPageShop: true, pageName: 'Shop', sellerId: 'owner' };
      docs[`pageConversations/z${i}`] = { pageId: 'pg1', visitorId: 'v' + i };
    }
    const db = makeMockFirestore(docs);
    const route = loadFreshModule([HELPERS, CLEANUP, extractBetween(s, "app.post('/api/pages/:id/delete'", '\n// Owner: ASK another person (by @username)', INDEX_JS_PATH)], base(db)).routeFor('/api/pages/:id/delete');
    const r = await call(route, makeReq('owner', { confirmHandle: 'shop1' }, { params: { id: 'pg1' } }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const keys = [...db._store.keys()];
    assert.deepStrictEqual(keys.filter((k) => /^(posts\/x|pageConversations\/z)/.test(k)), [], 'every post and thread of it, all 450 of each');
    const listings = [...db._store.entries()].filter(([k]) => k.startsWith('products/y'));
    assert.strictEqual(listings.length, 450);
    assert.ok(listings.every(([, v]) => v.isPageShop === false && v.pageId === null), 'every listing goes back to being its seller\'s own');
    for (const gone of ['pages/pg1', 'page_handles/shop1', 'page_transfers/pg1']) assert.ok(!db._store.has(gone), gone);
    for (const kept of ['posts/keep', 'products/keep', 'pageConversations/keep']) assert.ok(db._store.has(kept), kept);
    assert.strictEqual(db._store.get('products/keep').isPageShop, true);
  });
});

describe('GET /pg/:id - a page\'s public web page', () => {
  it('PGA-7: shown for a page in good standing; not for a paused one, nor for one whose owner Salog banned', async () => {
    const open = async (pg) => {
      const db = makeMockFirestore(pg ? { 'pages/pg1': pg } : {});
      const mod = loadFreshModule([extractBetween(s, "app.get('/pg/:id', shareLimit, async (req, res) => {", '\n});', INDEX_JS_PATH) + '\n});'], base(db, {
        shareLimit: pass, getLinks: async () => ({ playStoreUrl: 'https://play.example' }), firstMediaUrl: (u) => u || '', firstStoredDataPhoto: () => '',
        shareMissingPage: (m) => `MISSING:${m}`, shareLandingPage: (o) => `PAGE:${o.title}`,
      }));
      const res = makeRes(); let sent = '';
      res.send = (b) => { sent = String(b); return res; };
      const req = makeReq('', {}, { params: { id: 'pg1' } }); req.protocol = 'https'; req.get = () => 'api.salogapp.com';
      await mod.routeFor('/pg/:id')(req, res);
      return [res._status, sent.split(':')[0]];
    };
    assert.deepStrictEqual(await open({ name: 'Kano Fabrics', ownerId: 'owner' }), [200, 'PAGE']);
    assert.deepStrictEqual(await open({ name: 'Kano Fabrics', ownerId: 'owner', isHidden: true }), [404, 'MISSING']);
    assert.deepStrictEqual(await open({ name: 'Kano Fabrics', ownerId: 'owner', ownerBanned: true }), [404, 'MISSING']);
    assert.deepStrictEqual(await open({ name: 'Kano Fabrics', ownerId: 'owner', ownerBanned: 'true' }), [200, 'PAGE'], 'a look-alike of the mark hides nothing');
    assert.deepStrictEqual(await open(null), [404, 'MISSING']);
  });
});

describe('POST /api/page-transfers/:pageId/accept', () => {
  const route = (db) => loadFreshModule([HELPERS, extractBetween(s, "app.post('/api/page-transfers/:pageId/accept'", '\n// Recipient declines', INDEX_JS_PATH)], base(db)).routeFor('/api/page-transfers/:pageId/accept');

  it('PGA-6: honoured while the one who asked still owns the page - not once it belongs to someone else', async () => {
    const seed = (ownerId) => ({ 'pages/pg1': { ownerId, name: 'Shop', handle: 'shop1' }, 'page_transfers/pg1': { pageId: 'pg1', fromUid: 'owner', fromName: 'Owner', toUid: 'bola' }, 'users/bola': { displayName: 'Bola' } });
    const ok = makeMockFirestore(seed('owner'));
    const r = await call(route(ok), makeReq('bola', {}, { params: { pageId: 'pg1' } }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    assert.strictEqual((await ok.doc('pages/pg1').get()).data().ownerId, 'bola');
    const stale = makeMockFirestore(seed('someoneelse'));
    const r2 = await call(route(stale), makeReq('bola', {}, { params: { pageId: 'pg1' } }));
    assert.strictEqual(r2._status, 404, JSON.stringify(r2._body));
    assert.strictEqual((await stale.doc('pages/pg1').get()).data().ownerId, 'someoneelse', 'the page stays with its owner');
    assert.ok(!stale._store.has('page_transfers/pg1'), 'and the dead request is cleared');
    // not addressed to the caller: refused, as before
    const r3 = await call(route(makeMockFirestore(seed('owner'))), makeReq('mallory', {}, { params: { pageId: 'pg1' } }));
    assert.strictEqual(r3._status, 403);
  });
});
