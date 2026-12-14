'use strict';
// REAL executed regression tests for what POST /api/account/delete used to leave behind (2026-11-25
// security audit): any extra @username reservation naming the account, the name/@username held
// since sign-up (pending_profiles/{uid}), and the person's uid in the member list, admin list and
// member count of every group they had joined. The route is extracted byte-for-byte from the CURRENT
// functions/index.js (../support/accountDeleteModule.js); unlike account-delete-pagination.test.js,
// these run it against the shared in-memory Firestore mock, because they need real transactions and
// real collection queries. R2, Firebase Auth and the rate limiter are stand-ins.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAccountDeleteModule } = require('../support/accountDeleteModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');

// The real okId / groupRosterRef / groupLists, from the current index.js (the route calls them).
function realHelpers(db) {
  const s = readIndexSource();
  const src = [
    extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
    extractBetween(s, 'function groupRosterRef(groupId) {', '\n// [g] is the public group document', INDEX_JS_PATH),
    'return { okId, groupRosterRef, groupLists };',
  ].join('\n');
  return new Function('db', src)(db);
}

function build(seed) {
  const db = makeMockFirestore(seed);
  const deletedAuth = [];
  const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), {
    usernameOk: (u) => /^[a-z0-9_.]{3,20}$/.test(u),
    getAuth: () => ({ deleteUser: async (uid) => { deletedAuth.push(uid); } }),
  }));
  return { db, handler, deletedAuth };
}

const base = (extra) => Object.assign({
  'users/amina': { displayName: 'Amina Yusuf', username: 'amina_y' },
  'users/amina/private/profile': { email: 'a@example.com' },
  'usernames/amina_y': { uid: 'amina' },
}, extra || {});

describe('POST /api/account/delete - nothing naming the account is left behind', () => {
  it('AD-1: the account is deleted as before - profile, private data, the @name on it, and the sign-in itself', async () => {
    const { db, handler, deletedAuth } = build(base());
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.strictEqual(db._store.has('users/amina'), false);
    assert.strictEqual(db._store.has('users/amina/private/profile'), false);
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
    assert.deepStrictEqual(deletedAuth, ['amina']);
  });

  it('AD-2 (THE BUG this closes): a second @name still reserved for the account is freed too - not only the one on the profile', async () => {
    const { db, handler } = build(base({
      'usernames/amina_old': { uid: 'amina' },          // e.g. left by an interrupted rename
      'usernames/someone_else': { uid: 'bello' },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('usernames/amina_old'), false);
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
    assert.strictEqual(db._store.has('usernames/someone_else'), true, "another person's name is never touched");
  });

  it('AD-3: a reservation is freed even when the profile carries no username at all', async () => {
    const { db, handler } = build({ 'users/amina': { displayName: 'Amina' }, 'usernames/amina_y': { uid: 'amina' } });
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
  });

  it('AD-4 (THE BUG this closes): the name/@username held since sign-up is deleted', async () => {
    const { db, handler } = build(base({
      'pending_profiles/amina': { fullName: 'Amina Yusuf', username: 'amina_y', createdAt: 1 },
      'pending_profiles/bello': { fullName: 'Bello', username: 'bello_m', createdAt: 1 },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('pending_profiles/amina'), false);
    assert.strictEqual(db._store.has('pending_profiles/bello'), true);
  });

  it('AD-5 (THE BUG this closes): the person is taken out of every group they had joined - member list, admin list and count', async () => {
    const { db, handler } = build(base({
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'users/amina/groupMemberships/g2': { joinedAt: 2 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 3 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator', 'amina'], bannedIds: ['x'] },
      'groups/g2': { name: 'Two', creatorId: 'bello', membersCount: 2 },
      'groups/g2/private/roster': { memberIds: ['bello', 'amina'], adminIds: ['bello'], bannedIds: [] },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.deepStrictEqual(db._store.get('groups/g1/private/roster'), { memberIds: ['creator', 'bello'], adminIds: ['creator'], bannedIds: ['x'] });
    assert.strictEqual(db._store.get('groups/g1').membersCount, 2);
    assert.deepStrictEqual(db._store.get('groups/g2/private/roster').memberIds, ['bello']);
    assert.strictEqual(db._store.get('groups/g2').membersCount, 1);
    assert.strictEqual(db._store.has('users/amina/groupMemberships/g1'), false, 'their own list goes with the rest of users/{uid}');
  });

  it('AD-6: a group they CREATED is left exactly as it is (its creator cannot be taken out of it)', async () => {
    const roster = { memberIds: ['amina', 'bello'], adminIds: ['amina'], bannedIds: [] };
    const { db, handler } = build(base({
      'users/amina/groupMemberships/mine': { joinedAt: 1 },
      'groups/mine': { name: 'Mine', creatorId: 'amina', membersCount: 2 },
      'groups/mine/private/roster': roster,
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.deepStrictEqual(db._store.get('groups/mine/private/roster'), roster);
    assert.strictEqual(db._store.get('groups/mine').membersCount, 2);
  });

  it('AD-7: the "groups I am in" list is the person\'s own to write - an entry for a group they are NOT really in changes nothing there', async () => {
    const roster = { memberIds: ['creator', 'bello'], adminIds: ['creator'], bannedIds: [] };
    const { db, handler } = build(base({
      'users/amina/groupMemberships/notmine': { joinedAt: 1 },
      'users/amina/groupMemberships/gone': { joinedAt: 1 },       // a group that no longer exists
      'groups/notmine': { name: 'Not mine', creatorId: 'creator', membersCount: 2 },
      'groups/notmine/private/roster': roster,
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.deepStrictEqual(db._store.get('groups/notmine/private/roster'), roster);
    assert.strictEqual(db._store.get('groups/notmine').membersCount, 2);
    assert.strictEqual(db._store.has('groups/gone'), false, 'nothing is created for a group that is gone');
  });

  it('AD-8: a problem with one group never stops the account itself from being deleted', async () => {
    const { db, handler, deletedAuth } = build(base({
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 2 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: [] },
    }));
    const realTx = db.runTransaction;
    db.runTransaction = async () => { throw new Error('simulated contention'); };
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    db.runTransaction = realTx;
    assert.deepStrictEqual(res._body, { ok: true });
    assert.strictEqual(db._store.has('users/amina'), false);
    assert.deepStrictEqual(deletedAuth, ['amina']);
  });

  it('AD-9: the money-safety stops are untouched - an open order still refuses the deletion, and then nothing at all is removed', async () => {
    const { db, handler, deletedAuth } = build(base({
      'orders/o1': { buyerId: 'amina', sellerId: 'bello', status: 'SHIPPED' },
      'pending_profiles/amina': { fullName: 'Amina', username: 'amina_y', createdAt: 1 },
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 2 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: [] },
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(db._store.has('users/amina'), true);
    assert.strictEqual(db._store.has('usernames/amina_y'), true);
    assert.strictEqual(db._store.has('pending_profiles/amina'), true);
    assert.deepStrictEqual(db._store.get('groups/g1/private/roster').memberIds, ['creator', 'amina']);
    assert.deepStrictEqual(deletedAuth, []);
  });

  it('AD-10: a sign-in that is not recent is still refused before anything is looked at', async () => {
    const { db, handler } = build(base());
    const res = makeRes();
    await handler(makeReq('amina', {}, { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } }), res);
    assert.strictEqual(res._status, 401, JSON.stringify(res._body));
    assert.strictEqual(db._store.has('users/amina'), true);
  });
});

// 10 December 2026. The company's own shop (Salog Store) is on the same account. The route knew
// nothing of it: an account that owed the shop money could be deleted, and the trader's record at
// the shop (shop name, market, phone) was left behind. The shop here is the REAL functions/store.js,
// asked through the same two hooks index.js gives the route.
describe('POST /api/account/delete - and the company\'s shop', () => {
  const { createStore } = require('../../store');
  function withShop(seed) {
    const db = makeMockFirestore(base(seed)); db.realOrder = true;
    const shop = createStore({ db, crypto: require('crypto'), nowMs: () => Date.now(), clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n), fail: () => {}, log: { error: () => {} },
      listInOrder: async (col, field, value, by, dir, limit) => (await db.collection(col).where(field, '==', value).orderBy(by, dir).limit(limit).get()).docs });
    const deletedAuth = [];
    const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), {
      usernameOk: (u) => /^[a-z0-9_.]{3,20}$/.test(u), getAuth: () => ({ deleteUser: async (uid) => { deletedAuth.push(uid); } }),
      storeHooks: { accountBlock: shop.accountBlock, accountErase: shop.accountErase },
    }));
    const run = async () => { const res = makeRes(); await handler(makeReq('amina', {}), res); return res; };
    return { db, run, deletedAuth };
  }
  const order = (status, more) => Object.assign({ buyerId: 'amina', status, totalKobo: 1000000, createdAt: 1 }, more);

  it('AD-11: what must be finished first - a debt to the shop, an order on its way, money coming back - each refuses, and nothing is deleted', async () => {
    const cases = [
      // (the route itself, called directly: a debt refuses with the figure still owed - here all of the order, then what is left after a part payment)
      [{ 'store_orders/STO-1': order('DELIVERED', { pay: 'CREDIT', creditState: 'OWED' }) }, /^You still owe ₦10,000 on Salog Store\. Pay it in full first, then delete your account\.$/],
      [{ 'store_orders/STO-1': order('DELIVERED', { pay: 'CREDIT', creditState: 'OWED', creditPaidKobo: 400000 }) }, /^You still owe ₦6,000 on Salog Store\./],
      [{ 'store_orders/STO-1': order('PAID') }, /order on its way/],
      [{ 'store_orders/STO-1': order('SHIPPED') }, /order on its way/],
      [{ 'store_orders/STO-1': order('REFUND_PENDING') }, /refund is still on its way/],
      [{ 'store_payments/STO-1-Rabcdef12': { buyerId: 'amina', orderId: 'STO-1', by: 'PAYSTACK', open: true, returnKobo: 500 } }, /payment is still being returned/],
    ];
    for (const [seed, words] of cases) {
      const s = withShop(Object.assign({ 'store_buyers/amina': { shopName: 'Bello Stores', phone: '08031234567' } }, seed));
      const res = await s.run();
      assert.strictEqual(res._status, 409, JSON.stringify(seed));
      assert.match(res._body.message, words);
      assert.deepStrictEqual([s.db._store.has('users/amina'), s.db._store.has('store_buyers/amina'), s.deletedAuth], [true, true, []], 'nothing was deleted');
    }
  });

  it('AD-12: with nothing outstanding the account goes - the record at the shop with it, unpaid shop orders closed, finished ones kept; someone else\'s are not touched', async () => {
    const s = withShop({
      'store_buyers/amina': { shopName: 'Bello Stores', market: 'Kantin Kwari', phone: '08031234567', creditState: 'APPROVED', owedKobo: 0 },
      'store_buyers/musa': { shopName: 'Musa & Sons' },
      'store_orders/STO-1': order('DELIVERED'), 'store_orders/STO-2': order('AWAITING_PAYMENT', { timeline: [] }), 'store_orders/STO-3': order('CANCELLED'),
      'store_orders/STO-4': order('DELIVERED', { pay: 'CREDIT', creditState: 'SETTLED' }),
      'store_orders/STO-9': { buyerId: 'musa', status: 'AWAITING_PAYMENT', totalKobo: 5, createdAt: 1 },
      'store_payments/STO-4-Rabcdef12': { buyerId: 'amina', orderId: 'STO-4', by: 'PAYSTACK', open: false },
    });
    const res = await s.run();
    assert.deepStrictEqual(res._body, { ok: true });
    assert.deepStrictEqual([s.db._store.has('users/amina'), s.db._store.has('store_buyers/amina'), s.deletedAuth], [false, false, ['amina']]);
    assert.deepStrictEqual(['STO-1', 'STO-2', 'STO-3', 'STO-4'].map((id) => s.db._store.get('store_orders/' + id).status), ['DELIVERED', 'CANCELLED', 'CANCELLED', 'DELIVERED'], 'an unpaid order is closed so that nothing can be paid into it');
    assert.deepStrictEqual([s.db._store.has('store_buyers/musa'), s.db._store.get('store_orders/STO-9').status], [true, 'AWAITING_PAYMENT']);
  });

  it('AD-14: if the shop finds a debt at the last moment the deletion stops - the sign-in stays; and a deletion that fails puts the account back as an ordinary one at the shop', async () => {
    const make = (hooks) => { const db = makeMockFirestore(base()); const deletedAuth = [], kept = [];
      const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), { usernameOk: () => true, getAuth: () => ({ deleteUser: async (uid) => { if (hooks.authFails) throw new Error('auth is down'); deletedAuth.push(uid); } }),
        storeHooks: Object.assign({ accountBlock: async () => '', accountErase: async () => undefined, accountKeep: async (uid) => { kept.push(uid); return true; } }, hooks.shop) }));
      return { db, deletedAuth, kept, run: async () => { const res = makeRes(); await handler(makeReq('amina', {}), res); return res; } }; };
    const debt = make({ shop: { accountErase: async () => 'DEBT' } }), a = await debt.run();
    assert.deepStrictEqual([a._status, /^You still owe money on Salog Store\./.test(a._body.message), debt.deletedAuth], [409, true, []], 'the account is not deleted');
    const fault = make({ authFails: true }), f = await fault.run();
    assert.deepStrictEqual([f._status, fault.deletedAuth, fault.kept], [500, [], ['amina']], 'it failed: the shop is told the account stays');
    const fine = make({}), ok = await fine.run();
    assert.deepStrictEqual([ok._body, fine.deletedAuth, fine.kept], [{ ok: true }, ['amina'], []]);
  });
  // EVERY WAY OUT of the route after the shop has marked the account as being deleted, with the real shop and a
  // fault put in at each step. `breakAt`: which step throws. The trader had credit of 75,000 allowed.
  function faulty(breakAt, more) {
    const seed = Object.assign({ 'store_buyers/amina': { shopName: 'Bello Stores', phone: '08031234567', creditState: 'APPROVED', creditLimitKobo: 7500000, owedKobo: 0 },
      'payout_destinations/pd1': { uid: 'amina' }, 'posts/p1': { authorId: 'amina' } }, more);
    const db = makeMockFirestore(base(seed)); db.realOrder = true;
    const shop = createStore({ db, crypto: require('crypto'), nowMs: () => Date.now(), clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n), fail: () => {}, log: { error: () => {} },
      listInOrder: async (col, field, value, by, dir, limit) => (await db.collection(col).where(field, '==', value).orderBy(by, dir).limit(limit).get()).docs });
    const collection = db.collection.bind(db), recursiveDelete = db.recursiveDelete.bind(db);
    db.collection = (name) => { if (breakAt === name) throw new Error(name + ' is unwell'); return collection(name); };
    db.recursiveDelete = async (ref) => { if (breakAt === 'profile' && ref.__path === 'users/amina') throw new Error('the profile is unwell'); return recursiveDelete(ref); };
    const deletedAuth = [], calls = [];
    const hooks = { accountBlock: shop.accountBlock,
      accountErase: async (uid) => { if (breakAt === 'debt at the last moment') db._store.set('store_orders/STO-LATE', { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 900000, creditPaidKobo: 0, createdAt: 9 }); return shop.accountErase(uid); },
      accountKeep: async (uid) => { calls.push('keep'); if (breakAt === 'keep' || (more && more.keepFails)) throw new Error('keep is unwell'); return shop.accountKeep(uid); },
      accountGone: async (uid) => { calls.push('gone'); return shop.accountGone(uid); } };
    const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), { usernameOk: (u) => /^[a-z0-9_.]{3,20}$/.test(u),
      getAuth: () => ({ deleteUser: async (uid) => { if (breakAt === 'auth') throw new Error('auth is down'); deletedAuth.push(uid); } }), storeHooks: hooks }));
    const run = async () => { const res = makeRes(); await handler(makeReq('amina', {}), res); return res; };
    const trader = () => db._store.get('store_buyers/amina');
    return { db, shop, run, deletedAuth, calls, trader, aside: () => db._store.get('store_buyers_gone/amina'), heal: () => { breakAt = ''; } };
  }
  const ordinary = (t) => [t.creditState, t.creditLimitKobo, t.shopName, t.deleting || null];
  it('AD-15: every way out of a deletion after the shop marked the account - whichever step fails, the account is not deleted and is an ordinary account at the shop again, its credit as it was', async () => {
    // before the shop has done its part (the account's posts; its goods on the marketplace), and after it (payout destinations; the profile; the sign-in itself)
    for (const step of ['posts', 'products', 'payout_destinations', 'profile', 'auth']) {
      const f = faulty(step), res = await f.run();
      assert.deepStrictEqual([res._status, f.deletedAuth, f.calls, ordinary(f.trader()), f.aside()], [500, [], ['keep'], ['APPROVED', 7500000, 'Bello Stores', null], undefined], step + ': failed, said so, and put back');
      // ...and asked again once the fault is gone, the deletion goes through to the end
      f.heal();
      const again = await f.run();
      assert.deepStrictEqual([again._body, f.deletedAuth, f.trader(), f.aside(), f.calls.slice(-1)], [{ ok: true }, ['amina'], undefined, undefined, ['gone']], step + ': retried, and complete');
    }
    // the shop finds a debt at the last moment: the deletion stops, the debt and its account stay, and the account is ordinary again
    const late = faulty('debt at the last moment'), a = await late.run();
    assert.deepStrictEqual([a._status, /^You still owe money on Salog Store\./.test(a._body.message), late.deletedAuth, ordinary(late.trader()), late.db._store.get('store_orders/STO-LATE').creditState, late.aside(), late.calls], [409, true, [], ['APPROVED', 7500000, 'Bello Stores', null], 'OWED', undefined, ['keep']]);
    // nothing went wrong: the account is gone, and so is everything of the trader
    const fine = faulty(''), ok = await fine.run();
    assert.deepStrictEqual([ok._body, fine.deletedAuth, fine.trader(), fine.aside(), fine.calls], [{ ok: true }, ['amina'], undefined, undefined, ['gone']]);
  });
  it('AD-16: when putting the account back fails as well - it is still not lost: the mark runs out, or the account\'s next visit to the shop finds what was set aside', async () => {
    // a fault BEFORE the shop's part, and "keep" fails too: the record is there, marked - a state with a defined end (a day; STORE-55)
    const early = faulty('posts', { keepFails: true }), r1 = await early.run();
    assert.deepStrictEqual([r1._status, early.deletedAuth, early.calls, early.trader().creditState, early.trader().deleting.at > 0, early.aside()], [500, [], ['keep'], 'APPROVED', true, undefined]);
    // a fault AFTER the shop's part, and "keep" fails too: the record is set aside, whole - what the account's next visit puts back (STORE-56)
    const after = faulty('auth', { keepFails: true }), r2 = await after.run();
    assert.deepStrictEqual([r2._status, after.deletedAuth, after.trader(), after.aside().creditState, after.aside().creditLimitKobo], [500, [], undefined, 'APPROVED', 7500000]);
    assert.strictEqual(await after.shop.accountKeep('amina'), true, 'and it can be put back');
    assert.deepStrictEqual([ordinary(after.trader()), after.aside()], [['APPROVED', 7500000, 'Bello Stores', null], undefined]);
  });
  it('AD-13: a problem at the shop while erasing never stops the account itself from being deleted', async () => {
    const db = makeMockFirestore(base());
    const deletedAuth = [];
    const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), { usernameOk: () => true, getAuth: () => ({ deleteUser: async (uid) => { deletedAuth.push(uid); } }),
      storeHooks: { accountBlock: async () => '', accountErase: async () => { throw new Error('the shop is unwell'); } } }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual([res._body, deletedAuth], [{ ok: true }, ['amina']]);
  });
});
