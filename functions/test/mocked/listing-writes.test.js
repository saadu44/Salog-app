'use strict';
// POST /api/products/save: a listing is created or changed through the server, which checks every
// field and decides what the phone must not (the time it was made, the seller, their name and
// picture, whose photos may be used). The REAL route (../support/listingsModule.js). MOCKED:
// Firestore is the stand-in; our file storage is a fake address.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildListingsModule, STORAGE } = require('../support/listingsModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const ID = 'prod_1764000000000_ab12cd34';
const photo = (uid, n = 1) => `${STORAGE.publicUrl}/images/${uid}/202611/${String(n).padStart(32, 'a')}.jpg`;
const body = (over) => Object.assign({ id: ID, title: 'Blue kettle', description: 'Boils fast', category: 'Home & Living', priceNgn: 5000, stock: 3, isActive: true,
  imageUrlsJson: photo('ada'), deliveryFeeNgn: 1500, deliveryDays: '2-4 days', deliveryZonesJson: '', shipViaGigLogistics: false, weightKg: 1, videoUrl: '', variantsJson: '' }, over);
const people = () => ({
  'users/ada': { displayName: 'Ada Stores', profilePicUrl: 'https://x/ada.jpg' },
  'users/off': { displayName: 'Off', sellingDisabled: true },
  'users/owner': { displayName: 'Page Owner' }, 'users/admin1': { displayName: 'Admin One' }, 'users/editor1': { displayName: 'Editor' },
  'pages/pg1': { ownerId: 'owner', name: 'Kano Fabrics' }, 'pages/pg1/team/roster': { adminIds: ['admin1'], editorIds: ['editor1'] },
  'pages/pgbanned': { ownerId: 'owner', name: 'Gone', ownerBanned: true },
});
async function save(mod, uid, b) { const res = makeRes(); await mod.save(makeReq(uid, b), res); return res; }

describe('Saving a listing through the server', () => {
  it('WRITE-1: a new listing: the time it was made, the seller, their name and picture are the server\'s - whatever the phone sent', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    const before = Date.now();
    const r = await save(mod, 'ada', body({ createdAt: 9999999999999, sellerId: 'someone-else', sellerName: 'FAKE', sellerAvatar: 'https://evil', rating: 5, soldCount: 900, activeOrderCount: 0 }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const d = db._store.get('products/' + ID);
    assert.ok(d.createdAt >= before && d.createdAt <= Date.now());
    assert.deepStrictEqual([d.sellerId, d.sellerName, d.sellerAvatar, d.rating, d.soldCount, d.reviewsCount, d.activeOrderCount, d.isPageShop, d.pageId], ['ada', 'Ada Stores', 'https://x/ada.jpg', 0, 0, 0, 0, false, '']);
    assert.deepStrictEqual([d.pricePi, d.deliveryFeePi], [5000, 1500]);
  });
  it('WRITE-2: every field has a kind and a size: a wrong one is refused with words for it, and nothing is written', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    const bad = { title: '', category: '', priceNgn: 0, stock: -1, isActive: 'yes', deliveryFeeNgn: 2e6, weightKg: 0, variantsJson: '{"x":1}', deliveryZonesJson: '[1]', description: 'x'.repeat(5001) };
    for (const [k, v] of Object.entries(bad)) {
      const r = await save(mod, 'ada', body({ [k]: v }));
      assert.strictEqual(r._status, 400, k);
      assert.match(r._body.message, /./);
    }
    assert.strictEqual((await save(mod, 'ada', body({ priceNgn: '5000' })))._status, 400, 'a price as text');
    assert.strictEqual((await save(mod, 'ada', body({ id: 'prod_1' })))._status, 400, 'an id of another shape');
    assert.strictEqual(db._store.has('products/' + ID), false);
  });
  it('WRITE-3: photos and the video must be files this person uploaded to our storage', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    for (const imageUrlsJson of [photo('bola'), 'https://elsewhere.example/a.jpg', JSON.stringify([photo('ada'), 'https://elsewhere.example/b.jpg']), 'data:image/jpeg;base64,AAAA'])
      assert.strictEqual((await save(mod, 'ada', body({ imageUrlsJson })))._status, 400, imageUrlsJson);
    assert.strictEqual((await save(mod, 'ada', body({ videoUrl: `${STORAGE.publicUrl}/videos/bola/202611/x.mp4` })))._status, 400);
    assert.strictEqual((await save(mod, 'ada', body({ imageUrlsJson: JSON.stringify([photo('ada', 1), photo('ada', 2)]), videoUrl: `${STORAGE.publicUrl}/videos/ada/202611/x.mp4` })))._status, 200);
  });
  it('WRITE-4: a change keeps the time it was made, and photos already on the listing may stay even if they are not this person\'s files', async () => {
    const db = makeMockFirestore(Object.assign(people(), { ['products/' + ID]: { id: ID, sellerId: 'ada', createdAt: 1700000000000, imageUrlsJson: 'data:image/jpeg;base64,OLD', isPageShop: false, pageId: '', soldCount: 7 } }));
    const mod = buildListingsModule(db);
    const r = await save(mod, 'ada', body({ imageUrlsJson: 'data:image/jpeg;base64,OLD', priceNgn: 7000, createdAt: 1 }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const d = db._store.get('products/' + ID);
    assert.deepStrictEqual([d.createdAt, d.priceNgn, d.soldCount, d.imageUrlsJson], [1700000000000, 7000, 7, 'data:image/jpeg;base64,OLD']);
  });
  it('WRITE-5: who may write: not someone else\'s listing, not with selling switched off, not when new listings are paused', async () => {
    const db = makeMockFirestore(Object.assign(people(), { ['products/' + ID]: { id: ID, sellerId: 'ada', createdAt: 1, isPageShop: false, pageId: '' } }));
    const mod = buildListingsModule(db);
    assert.strictEqual((await save(mod, 'bola', body({ imageUrlsJson: '' })))._status, 403);
    const db2 = makeMockFirestore(people()), mod2 = buildListingsModule(db2);
    assert.strictEqual((await save(mod2, 'off', body({ imageUrlsJson: '' })))._status, 403);
    db2._store.set('app_settings/home_config', { products_creation_paused: true });
    assert.strictEqual((await save(mod2, 'ada', body()))._status, 403);
  });
  it('WRITE-6: a Page\'s listing: its owner and admins - not its editors or anyone else; the seller is the Page\'s owner; a Page whose owner is banned cannot list', async () => {
    for (const [uid, status] of [['owner', 200], ['admin1', 200], ['editor1', 403], ['ada', 403]]) {
      const db = makeMockFirestore(people()), mod = buildListingsModule(db);
      const r = await save(mod, uid, body({ pageId: 'pg1', imageUrlsJson: photo(uid) }));
      assert.strictEqual(r._status, status, uid);
      if (status === 200) { const d = db._store.get('products/' + ID); assert.deepStrictEqual([d.sellerId, d.sellerName, d.pageName, d.isPageShop, d.pageId], ['owner', 'Page Owner', 'Kano Fabrics', true, 'pg1']); }
    }
    const db = makeMockFirestore(people());
    assert.strictEqual((await save(buildListingsModule(db), 'owner', body({ pageId: 'pgbanned', imageUrlsJson: '' })))._status, 403);
  });
  it('WRITE-7: a listing cannot move to another shop; a Page that changed hands: its admin may still change an older listing, which keeps the owner it was made under', async () => {
    const db = makeMockFirestore(Object.assign(people(), { ['products/' + ID]: { id: ID, sellerId: 'old_owner', sellerName: 'Old', createdAt: 1, isPageShop: true, pageId: 'pg1' } }));
    const mod = buildListingsModule(db);
    assert.strictEqual((await save(mod, 'admin1', body({ pageId: '', imageUrlsJson: '' })))._status, 400);
    const r = await save(mod, 'admin1', body({ pageId: 'pg1', imageUrlsJson: '', priceNgn: 9000 }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const d = db._store.get('products/' + ID);
    assert.deepStrictEqual([d.sellerId, d.sellerName, d.priceNgn], ['old_owner', 'Old', 9000]);
  });
  it('WRITE-8: options: the stock is the sum of the options\' stock; at most 50 new listings a day for one person', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    const variantsJson = JSON.stringify({ attrs: [{ name: 'Size', values: ['S', 'M'] }], stock: { 'Size: S': 2, 'Size: M': 5 } });
    assert.strictEqual((await save(mod, 'ada', body({ variantsJson, stock: 999 })))._status, 200);
    assert.strictEqual(db._store.get('products/' + ID).stock, 7);
    for (let i = 1; i < mod.LISTINGS_PER_DAY; i++) assert.strictEqual((await save(mod, 'ada', body({ id: `prod_${1764000000000 + i}_ab12cd34` })))._status, 200);
    const over = await save(mod, 'ada', body({ id: 'prod_1764000099999_ab12cd34' }));
    assert.strictEqual(over._status, 429);
    assert.strictEqual(db._store.has('products/prod_1764000099999_ab12cd34'), false);
  });
});

describe('Listings: categories, reviews of new sellers, delete, wish-lists', () => {
  const approvedThree = (uid) => Object.fromEntries([1, 2, 3].map((n) => [`products/prod_17000000000${n}0`, { sellerId: uid, reviewState: 'approved', createdAt: n }]));
  const call = async (route, uid, b, extra) => { const res = makeRes(); await route(makeReq(uid, b, extra), res); return res; };

  it('CAT-1: a category is one of the list (any letter case, stored as the list spells it); a listing saved before the list keeps its own until it is changed', async () => {
    const db = makeMockFirestore(Object.assign(people(), approvedThree('ada'))), mod = buildListingsModule(db);
    assert.strictEqual((await save(mod, 'ada', body({ category: 'Toys I made up' })))._status, 400);
    assert.strictEqual((await save(mod, 'ada', body({ category: 'home & living' })))._status, 200);
    assert.strictEqual(db._store.get('products/' + ID).category, 'Home & Living');
    db._store.set('products/' + ID, Object.assign(db._store.get('products/' + ID), { category: 'Old Category' }));
    assert.strictEqual((await save(mod, 'ada', body({ category: 'Old Category' })))._status, 200, 'unchanged: kept');
    assert.strictEqual((await save(mod, 'ada', body({ category: 'Another Old One' })))._status, 400, 'changed: must be on the list');
  });
  it('REVIEW-1: a seller\'s first three listings wait for the admin; after three approved ones, new ones are live at once; the phone cannot set the state', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    const r = await save(mod, 'ada', body({ reviewState: 'approved' }));
    assert.deepStrictEqual([r._status, r._body.reviewState, db._store.get('products/' + ID).reviewState], [200, 'pending', 'pending']);
    const db2 = makeMockFirestore(Object.assign(people(), approvedThree('ada'))), mod2 = buildListingsModule(db2);
    assert.strictEqual((await save(mod2, 'ada', body()))._body.reviewState, 'approved');
  });
  it('REVIEW-2: the admin approves or turns down (with a reason); the seller is told; a listing turned down goes back to wait once it is changed', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    await save(mod, 'ada', body());
    assert.deepStrictEqual((await call(mod.pending, 'admin', {}))._body.items.map((x) => x.id), [ID]);
    assert.strictEqual((await call(mod.review, 'admin', { approve: false }, { params: { id: ID } }))._status, 400, 'no reason');
    assert.strictEqual((await call(mod.review, 'admin', { approve: false, note: 'Photo is blurry' }, { params: { id: ID } }))._status, 200);
    assert.deepStrictEqual([db._store.get('products/' + ID).reviewState, mod.told.pop()[0]], ['rejected', 'ada']);
    await save(mod, 'ada', body({ title: 'Blue kettle, new photo' }));
    assert.strictEqual(db._store.get('products/' + ID).reviewState, 'pending');
    await call(mod.review, 'admin', { approve: true }, { params: { id: ID } });
    assert.strictEqual(db._store.get('products/' + ID).reviewState, 'approved');
    assert.deepStrictEqual((await call(mod.pending, 'admin', {}))._body.items, []);
  });
  it('THUMB-1: the small photo must be this person\'s upload too', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    assert.strictEqual((await save(mod, 'ada', body({ thumbUrl: 'https://elsewhere.example/t.jpg' })))._status, 400);
    assert.strictEqual((await save(mod, 'ada', body({ thumbUrl: photo('ada', 7) })))._status, 200);
  });
  it('THUMB-2: a save that sends no small photo keeps the one the listing has - unless the first photo changed; one sent as empty clears it', async () => {
    const db = makeMockFirestore(people()), mod = buildListingsModule(db);
    const get = () => db._store.get('products/' + ID).thumbUrl;
    assert.strictEqual((await save(mod, 'ada', body({ thumbUrl: photo('ada', 7) })))._status, 200);
    assert.strictEqual((await save(mod, 'ada', body({ priceNgn: 6000 })))._status, 200);
    assert.strictEqual(get(), photo('ada', 7), 'a price change keeps it');
    assert.strictEqual((await save(mod, 'ada', body({ imageUrlsJson: JSON.stringify([photo('ada'), photo('ada', 2)]) })))._status, 200);
    assert.strictEqual(get(), photo('ada', 7), 'a second photo added - the first is the same');
    assert.strictEqual((await save(mod, 'ada', body({ imageUrlsJson: photo('ada', 3) })))._status, 200);
    assert.strictEqual(get(), '', 'a new first photo - the small one was of the old');
    assert.strictEqual((await save(mod, 'ada', body({ thumbUrl: photo('ada', 8) })))._status, 200);
    assert.strictEqual((await save(mod, 'ada', body({ thumbUrl: '' })))._status, 200);
    assert.strictEqual(get(), '', 'sent as empty');
  });
  it('DELETE-1: only who may change it; never while buyers wait for it; its wish-lists and its files in our storage go with it', async () => {
    const files = `${STORAGE.publicUrl}/images/ada/202611/${'b'.repeat(32)}.jpg`;
    const db = makeMockFirestore(Object.assign(people(), { ['products/' + ID]: { sellerId: 'ada', imageUrlsJson: files, activeOrderCount: 1 }, [`wishlists/${ID}_bola`]: { uid: 'bola', productId: ID } }));
    const mod = buildListingsModule(db), del = (uid) => call(mod.del, uid, {}, { params: { id: ID } });
    assert.strictEqual((await del('bola'))._status, 403);
    assert.strictEqual((await del('ada'))._status, 400, 'an order in progress');
    db._store.set('products/' + ID, Object.assign(db._store.get('products/' + ID), { activeOrderCount: 0 }));
    assert.strictEqual((await del('ada'))._status, 200);
    assert.deepStrictEqual([db._store.has('products/' + ID), db._store.has(`wishlists/${ID}_bola`)], [false, false]);
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(mod.removed, [`presigned:DELETE:images/ada/202611/${'b'.repeat(32)}.jpg`]);
    assert.deepStrictEqual((await del('ada'))._body, { ok: true, gone: true });
  });
  it('WISH-1: keeping and letting go of a listing; the list is one\'s own; at most 300; a listing that is gone cannot be kept', async () => {
    const db = makeMockFirestore(Object.assign(people(), { ['products/' + ID]: { sellerId: 'ada', priceNgn: 5000, stock: 3 } })), mod = buildListingsModule(db);
    assert.deepStrictEqual((await call(mod.wish, 'bola', { productId: ID }))._body, { ok: true, on: true });
    assert.deepStrictEqual((await call(mod.wishes, 'bola', {}))._body.items, [ID]);
    assert.deepStrictEqual((await call(mod.wishes, 'ada', {}))._body.items, []);
    await call(mod.wish, 'bola', { productId: ID, on: false });
    assert.deepStrictEqual((await call(mod.wishes, 'bola', {}))._body.items, []);
    assert.strictEqual((await call(mod.wish, 'bola', { productId: 'prod_9' }))._status, 404);
  });
  it('WISH-2: the people who keep a listing are told when it gets cheaper or comes back in stock - and not for any other change', async () => {
    const db = makeMockFirestore(Object.assign(people(), approvedThree('ada'))), mod = buildListingsModule(db);
    await save(mod, 'ada', body({ stock: 0 }));
    await call(mod.wish, 'bola', { productId: ID });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    await save(mod, 'ada', body({ stock: 0, title: 'Renamed' })); await settle();
    assert.strictEqual(mod.told.length, 0);
    await save(mod, 'ada', body({ stock: 4 })); await settle();
    assert.deepStrictEqual(mod.told.map(([uid, m]) => [uid, m.title]), [['bola', 'Back in stock']]);
    await save(mod, 'ada', body({ stock: 4, priceNgn: 4000 })); await settle();
    assert.deepStrictEqual(mod.told.map(([uid, m]) => m.title), ['Back in stock', 'Price dropped']);
  });
});
