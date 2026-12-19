'use strict';
// REAL executed regression tests for one finding of the 2026-11-25 security audit: details that are
// only for admins were being written onto documents other people can read.
//
//   - users/{uid} (readable by anyone, signed in or not) carried bannedReason / sellingDisabledReason
//     - an admin's private note about that person - and bannedBy / sellingDisabledBy, the uid of the
//     admin who did it. Anyone could read the note, and could collect the uid of every account that
//     holds admin power.
//   - app_settings/* (readable by anyone) carried updatedBy, an admin's uid again, and
//     app_settings/home_config carried blocked_ips_text: the whole IP block list, published.
//   - disputes/{id} (readable by that order's buyer and seller) carried resolvedBy, and every admin
//     message in its chat carried the admin's uid as senderId.
//
// The switches themselves (banned, sellingDisabled, the app controls) stay exactly where the app and
// firestore.rules read them. Only the private parts move: to user_moderation/{uid} and
// admin_private/*, which no client has any access to. Code under test is extracted from the CURRENT
// functions/index.js - see ../support/adminPrivateModule.js.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAdminPrivateModule, buildAppControls, makeMockFirestore, makeReq, makeRes } = require('../support/adminPrivateModule');

const ADMIN = 'admin_uid_1';
const authUsers = { bello: { uid: 'bello', customClaims: {}, metadata: {} }, boss: { uid: 'boss', customClaims: { admin: true }, metadata: {} } };
const withUid = (uid) => ({ params: { uid } });
const PRIVATE_KEYS = ['bannedReason', 'bannedBy', 'sellingDisabledReason', 'sellingDisabledBy'];
const assertNoPrivate = (doc, label) => { for (const k of PRIVATE_KEYS) assert.ok(!(k in doc), `${label}: ${k} must not be on the public profile`); };

describe('banning - the reason and the admin\'s id stay out of the public profile', () => {
  it('AP-1 (THE BUG this closes): a ban writes only the switch to users/{uid}; the reason and who did it go to user_moderation/{uid}', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { displayName: 'Bello Musa' } }, { authUsers });
    const res = makeRes();
    await m.ban(makeReq(ADMIN, { note: 'Selling fake phones - 4 reports' }, withUid('bello')), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const pub = m.db._store.get('users/bello');
    assert.strictEqual(pub.banned, true);
    assert.ok(pub.bannedAt > 0);
    assertNoPrivate(pub, 'after ban');
    assert.ok(!JSON.stringify(pub).includes(ADMIN), 'the admin\'s uid appears nowhere on the public profile');
    assert.ok(!JSON.stringify(pub).includes('fake phones'));
    const priv = m.db._store.get('user_moderation/bello');
    assert.strictEqual(priv.bannedReason, 'Selling fake phones - 4 reports');
    assert.strictEqual(priv.bannedBy, ADMIN);
    assert.deepStrictEqual(m.authCalls, [['updateUser', 'bello', { disabled: true }], ['revokeRefreshTokens', 'bello']], 'sign-in is still switched off, as before');
  });

  it('AP-2: banning someone whose profile still carries the OLD public reason/admin id takes those off in the same write', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { displayName: 'Bello', banned: false, bannedReason: 'old note', bannedBy: 'old_admin' } }, { authUsers });
    await m.ban(makeReq(ADMIN, { note: 'New reason here' }, withUid('bello')), makeRes());
    assertNoPrivate(m.db._store.get('users/bello'), 'after re-ban');
  });

  it('AP-3: unbanning flips the switch back and leaves nothing private behind either', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { displayName: 'Bello', banned: true, bannedReason: 'old note', bannedBy: 'old_admin' } }, { authUsers });
    const res = makeRes();
    await m.unban(makeReq(ADMIN, {}, withUid('bello')), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const pub = m.db._store.get('users/bello');
    assert.strictEqual(pub.banned, false);
    assertNoPrivate(pub, 'after unban');
    assert.strictEqual(m.db._store.get('user_moderation/bello').unbannedBy, ADMIN);
    assert.strictEqual(m.db._store.get('user_moderation/bello').bannedReason, '');
  });

  it('AP-4: the existing safeguards are untouched - a reason is required, nobody bans themselves, an admin cannot be banned', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': {}, 'users/boss': {} }, { authUsers });
    const short = makeRes();
    await m.ban(makeReq(ADMIN, { note: 'no' }, withUid('bello')), short);
    assert.strictEqual(short._status, 400);
    const self = makeRes();
    await m.ban(makeReq('bello', { note: 'banning myself' }, withUid('bello')), self);
    assert.strictEqual(self._status, 400);
    const admin = makeRes();
    await m.ban(makeReq(ADMIN, { note: 'trying to ban an admin' }, withUid('boss')), admin);
    assert.strictEqual(admin._status, 400);
    assert.ok(!m.db._store.get('users/bello').banned && !m.db._store.get('users/boss').banned);
    assert.strictEqual(m.db._store.has('user_moderation/bello'), false);
  });
});

describe('"stop selling" - same split', () => {
  it('AP-5 (THE BUG this closes): the switch goes to users/{uid}, the reason and the admin\'s id to user_moderation/{uid}', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { displayName: 'Bello' } }, { authUsers });
    const res = makeRes();
    await m.selling(makeReq(ADMIN, { disabled: true, note: 'Three unshipped orders' }, withUid('bello')), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const pub = m.db._store.get('users/bello');
    assert.strictEqual(pub.sellingDisabled, true);
    assertNoPrivate(pub, 'after stop-selling');
    assert.ok(!JSON.stringify(pub).includes(ADMIN));
    assert.deepStrictEqual([m.db._store.get('user_moderation/bello').sellingDisabledReason, m.db._store.get('user_moderation/bello').sellingDisabledBy], ['Three unshipped orders', ADMIN]);
  });

  it('AP-6: switching selling back on clears the old public copies too', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { sellingDisabled: true, sellingDisabledReason: 'old', sellingDisabledBy: 'old_admin' } }, { authUsers });
    await m.selling(makeReq(ADMIN, { disabled: false }, withUid('bello')), makeRes());
    const pub = m.db._store.get('users/bello');
    assert.strictEqual(pub.sellingDisabled, false);
    assertNoPrivate(pub, 'after re-enable');
  });

  it('AP-7: a missing account is still a 404 and nothing is written anywhere', async () => {
    const m = buildAdminPrivateModule({}, { authUsers });
    const res = makeRes();
    await m.selling(makeReq(ADMIN, { disabled: true, note: 'a real reason' }, withUid('ghost')), res);
    assert.strictEqual(res._status, 404);
    assert.strictEqual(m.db._store.size, 0);
  });
});

describe('GET /api/admin/users/search - the admin still sees the reasons', () => {
  it('AP-8: reasons are read from user_moderation/{uid}', async () => {
    const m = buildAdminPrivateModule({
      'users/bello': { displayName: 'Bello', banned: true, sellingDisabled: true },
      'user_moderation/bello': { bannedReason: 'private ban note', sellingDisabledReason: 'private selling note' },
    }, { authUsers });
    const res = makeRes();
    await m.userSearch(makeReq(ADMIN, {}, { query: { q: 'bello' } }), res);
    assert.strictEqual(res._body.user.bannedReason, 'private ban note');
    assert.strictEqual(res._body.user.sellingDisabledReason, 'private selling note');
    assert.strictEqual(res._body.user.banned, true);
  });

  it('AP-9: an account the startup clean-up has not reached yet still shows its old public reason to the admin', async () => {
    const m = buildAdminPrivateModule({ 'users/bello': { banned: true, bannedReason: 'legacy public note' } }, { authUsers });
    const res = makeRes();
    await m.userSearch(makeReq(ADMIN, {}, { query: { q: 'bello' } }), res);
    assert.strictEqual(res._body.user.bannedReason, 'legacy public note');
  });
});

describe('POST/GET /api/admin/app-controls - the IP block list is not published', () => {
  it('AP-10 (THE BUG this closes): a saved block list goes to admin_private/app_controls, never to the public app_settings/home_config', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': { maintenance_mode: false } });
    const c = buildAppControls(db);
    const res = makeRes();
    await c.post(makeReq(ADMIN, { blocked_ips_text: '203.0.113.9\n198.51.100.7' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const pub = db._store.get('app_settings/home_config');
    assert.ok(!('blocked_ips_text' in pub), 'the list must not be on the public document');
    assert.ok(!JSON.stringify(pub).includes('203.0.113.9'));
    assert.strictEqual(db._store.get('admin_private/app_controls').blocked_ips_text, '203.0.113.9\n198.51.100.7');
    assert.strictEqual(res._body.controls.blocked_ips_text, '203.0.113.9\n198.51.100.7', 'the admin still gets it back');
    assert.strictEqual(c.caches.blockedIpsCache.at, 0, 'and the running block is told to re-read at once');
  });

  it('AP-11: nothing an admin saves here puts their own uid on the public document any more (it used to, as updatedBy)', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': { maintenance_mode: false, updatedBy: 'some_old_admin' } });
    const c = buildAppControls(db);
    await c.post(makeReq(ADMIN, { maintenance_mode: true, banner_text: 'Back at 9' }), makeRes());
    const pub = db._store.get('app_settings/home_config');
    assert.strictEqual(pub.maintenance_mode, true, 'ordinary controls still land on the public document the phones follow');
    assert.strictEqual(pub.banner_text, 'Back at 9');
    assert.ok(!('updatedBy' in pub));
    assert.ok(!JSON.stringify(pub).includes(ADMIN));
  });

  it('AP-12: a list still sitting on the public document (not cleaned up yet) is what the admin sees until then; saving moves it', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': { blocked_ips_text: '192.0.2.1' } });
    const c = buildAppControls(db);
    const before = makeRes();
    await c.get(makeReq(ADMIN, {}), before);
    assert.strictEqual(before._body.controls.blocked_ips_text, '192.0.2.1');
    await c.post(makeReq(ADMIN, { blocked_ips_text: '192.0.2.1,192.0.2.2' }), makeRes());
    assert.ok(!('blocked_ips_text' in db._store.get('app_settings/home_config')));
    const after = makeRes();
    await c.get(makeReq(ADMIN, {}), after);
    assert.strictEqual(after._body.controls.blocked_ips_text, '192.0.2.1,192.0.2.2');
  });

  it('AP-13: clearing the list really clears it - an old public copy does not come back', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': { blocked_ips_text: '192.0.2.1' } });
    const c = buildAppControls(db);
    const res = makeRes();
    await c.post(makeReq(ADMIN, { blocked_ips_text: '' }), res);
    assert.strictEqual(res._body.controls.blocked_ips_text, '');
    assert.strictEqual(db._store.get('admin_private/app_controls').blocked_ips_text, '');
    assert.ok(!('blocked_ips_text' in db._store.get('app_settings/home_config')));
  });

  it('AP-14: the change is still written to the admin-only log, with who made it', async () => {
    const db = makeMockFirestore({});
    const c = buildAppControls(db);
    await c.post(makeReq(ADMIN, { maintenance_mode: true }), makeRes());
    const logs = [...db._store.entries()].filter(([k]) => k.startsWith('admin_logs/')).map(([, v]) => v);
    assert.strictEqual(logs.length, 1);
    assert.strictEqual(logs[0].uid, ADMIN);
  });
});

describe('the IP block itself keeps working from wherever the list is', () => {
  const run = async (m, ip) => {
    const res = makeRes(); let passed = false;
    await m.blockBlockedIps(makeReq('x', {}, { ip }), res, () => { passed = true; });
    return { passed, status: res._status };
  };

  it('AP-15: an address in the private list is refused; any other address goes through', async () => {
    const m = buildAdminPrivateModule({ 'admin_private/app_controls': { blocked_ips_text: '203.0.113.9\n198.51.100.7' } });
    assert.deepStrictEqual(await run(m, '203.0.113.9'), { passed: false, status: 403 });
    assert.deepStrictEqual(await run(m, '198.51.100.7'), { passed: false, status: 403 });
    assert.deepStrictEqual(await run(m, '192.0.2.50'), { passed: true, status: 200 });
  });

  it('AP-16: a list not yet moved off the public document is still enforced - the block never lapses during the change-over', async () => {
    const m = buildAdminPrivateModule({ 'app_settings/home_config': { blocked_ips_text: '203.0.113.9' } });
    assert.deepStrictEqual(await run(m, '203.0.113.9'), { passed: false, status: 403 });
  });

  it('AP-17: once a private list exists it is the only one - an address only on the stale public copy is no longer blocked', async () => {
    const m = buildAdminPrivateModule({
      'admin_private/app_controls': { blocked_ips_text: '' },
      'app_settings/home_config': { blocked_ips_text: '203.0.113.9' },
    });
    assert.deepStrictEqual(await run(m, '203.0.113.9'), { passed: true, status: 200 });
  });

  it('AP-18: with no list anywhere nobody is blocked', async () => {
    const m = buildAdminPrivateModule({});
    assert.deepStrictEqual(await run(m, '203.0.113.9'), { passed: true, status: 200 });
  });
});

describe('app controls - the whole app closed, chat and comments paused (19 Dec 2026)', () => {
  it('AC-1: a control never set reads as nothing closed or paused', async () => {
    const c = buildAppControls(makeMockFirestore({ 'app_settings/home_config': { maintenance_mode: false } }));
    const res = makeRes();
    await c.get(makeReq(ADMIN, {}), res);
    const k = res._body.controls;
    assert.deepStrictEqual([k.app_closed, k.chat_paused, k.comments_paused, k.closed_message], [false, false, false, '']);
    assert.strictEqual(await c.isAppClosed(), false);
  });
  it('AC-2: closing the app with a message is saved where every phone reads it, logged, and the server knows at once', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': {} });
    const c = buildAppControls(db);
    const res = makeRes();
    await c.post(makeReq(ADMIN, { app_closed: true, closed_message: 'Muna gyara. Za mu dawo da ƙarfe 4.', chat_paused: true, comments_paused: true }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const pub = db._store.get('app_settings/home_config');
    assert.deepStrictEqual([pub.app_closed, pub.closed_message, pub.chat_paused, pub.comments_paused], [true, 'Muna gyara. Za mu dawo da ƙarfe 4.', true, true]);
    assert.strictEqual(await c.isAppClosed(), true);
    assert.strictEqual(await c.appClosedMessage(), 'Muna gyara. Za mu dawo da ƙarfe 4.');
    const log = [...db._store.entries()].filter(([key]) => key.startsWith('admin_logs/')).map(([, v]) => v);
    assert.ok(log.some((l) => l.method === 'APP_CONTROLS' && l.note.includes('app_closed')), 'written to the admin log');
  });
  it('AC-3: the closing message is kept short; a switch must be on or off', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': {} });
    const c = buildAppControls(db);
    await c.post(makeReq(ADMIN, { closed_message: 'x'.repeat(900) }), makeRes());
    assert.strictEqual(db._store.get('app_settings/home_config').closed_message.length, 300);
    const bad = makeRes();
    await c.post(makeReq(ADMIN, { app_closed: 'yes' }), bad);
    assert.strictEqual(bad._status, 400);
  });
  it('AC-4: new comments are refused while comments are paused, and go through otherwise', async () => {
    const db = makeMockFirestore({ 'app_settings/home_config': { comments_paused: true } });
    const c = buildAppControls(db);
    const res = makeRes(); let passed = false;
    await c.blockDuringCommentsPaused(makeReq('bello', {}), res, () => { passed = true; });
    assert.deepStrictEqual([passed, res._status], [false, 503]);
    const open = buildAppControls(makeMockFirestore({ 'app_settings/home_config': {} }));
    let went = false;
    await open.blockDuringCommentsPaused(makeReq('bello', {}), makeRes(), () => { went = true; });
    assert.strictEqual(went, true);
  });
  it('AC-5: while the app is closed a person can still delete their account and settle a payment already under way - nothing else', async () => {
    assert.deepStrictEqual([...buildAppControls(makeMockFirestore({})).OPEN_WHILE_CLOSED].sort(), ['/api/account/delete', '/api/orders/checkout-status', '/api/push/unregister']);
  });
});

describe('dispute messages - an admin\'s reply does not carry the admin\'s uid', () => {
  const seed = () => ({ 'disputes/o1': { status: 'OPEN', buyerId: 'buyer', sellerId: 'seller', productTitle: 'Phone' } });
  const messagesOf = (db) => [...db._store.entries()].filter(([k]) => k.startsWith('disputes/o1/messages/')).map(([, v]) => v);

  it('AP-19 (THE BUG this closes): the stored senderId is a fixed label, and the uid appears nowhere in what the two parties can read', async () => {
    const m = buildAdminPrivateModule(seed());
    await m.addDisputeMessage('o1', { uid: ADMIN, role: 'ADMIN', name: 'Salog Support', text: 'We are looking into it', urls: [] });
    const [msg] = messagesOf(m.db);
    assert.strictEqual(msg.senderId, 'salog_support');
    assert.strictEqual(msg.senderRole, 'ADMIN');
    assert.strictEqual(msg.senderName, 'Salog Support');
    assert.ok(!JSON.stringify([msg, m.db._store.get('disputes/o1')]).includes(ADMIN));
  });

  it('AP-20: the buyer\'s and the seller\'s own messages are stored under their own uid, exactly as before', async () => {
    const m = buildAdminPrivateModule(seed());
    await m.addDisputeMessage('o1', { uid: 'buyer', role: 'BUYER', name: 'B', text: 'Item never came', urls: [] });
    await m.addDisputeMessage('o1', { uid: 'seller', role: 'SELLER', name: 'S', text: 'It was shipped', urls: [] });
    assert.deepStrictEqual(messagesOf(m.db).map((x) => x.senderId).sort(), ['buyer', 'seller']);
  });

  it('AP-21: someone who is not that order\'s buyer still cannot post as the buyer', async () => {
    const m = buildAdminPrivateModule(seed());
    await assert.rejects(() => m.addDisputeMessage('o1', { uid: 'mallory', role: 'BUYER', name: 'M', text: 'x', urls: [] }), /forbidden/);
    assert.strictEqual(messagesOf(m.db).length, 0);
  });
});

describe('migratePrivateAdminDataOnce - what was already written is taken out of reach', () => {
  const dirty = () => ({
    'users/bello': { displayName: 'Bello', banned: true, bannedAt: 5, bannedReason: 'Fraud - reported by amina', bannedBy: 'admin_a' },
    'users/chidi': { displayName: 'Chidi', sellingDisabled: true, sellingDisabledReason: 'Unshipped orders', sellingDisabledBy: 'admin_b' },
    'users/dupe': { displayName: 'Dupe', banned: false, bannedReason: '', bannedBy: 'admin_a', unbannedAt: 9 },   // unbanned long ago - the old code never cleared bannedBy
    'users/clean': { displayName: 'Clean', banned: false },
    'app_settings/fees': { feePercent: 5, updatedAt: 1, updatedBy: 'admin_a' },
    'app_settings/paystack': { publicKey: 'pk_test_abcdefghij', updatedBy: 'admin_b' },
    'app_settings/links': { playStoreUrl: 'https://play.google.com/store/apps/details?id=x', updatedBy: 'admin_a' },
    'app_settings/home_config': { maintenance_mode: false, blocked_ips_text: '203.0.113.9', updatedBy: 'admin_a' },
    'disputes/o1': { status: 'RESOLVED_REFUNDED', buyerId: 'buyer', sellerId: 'seller', resolutionNote: 'Refunded', resolvedBy: 'admin_a' },
    'disputes/o1/messages/m1': { id: 'm1', senderId: 'admin_a', senderRole: 'ADMIN', text: 'Decided' },
    'disputes/o1/messages/m2': { id: 'm2', senderId: 'buyer', senderRole: 'BUYER', text: 'Thanks' },
    'disputes/o2': { status: 'OPEN', buyerId: 'b2', sellerId: 's2' },
    'disputes/o2/messages/m3': { id: 'm3', senderId: 'admin_b', senderRole: 'ADMIN', text: 'Looking' },
  });
  const publicPaths = ['users/bello', 'users/chidi', 'users/dupe', 'app_settings/fees', 'app_settings/paystack', 'app_settings/links', 'app_settings/home_config',
    'disputes/o1', 'disputes/o1/messages/m1', 'disputes/o1/messages/m2', 'disputes/o2', 'disputes/o2/messages/m3'];

  it('AP-22 (THE BUG this closes): afterwards no admin uid, no private note and no blocked address is left on anything other people can read', async () => {
    const m = buildAdminPrivateModule(dirty());
    await m.migrate();
    const readable = JSON.stringify(publicPaths.map((p) => m.db._store.get(p)));
    for (const secret of ['admin_a', 'admin_b', 'Fraud - reported by amina', 'Unshipped orders', '203.0.113.9']) {
      assert.ok(!readable.includes(secret), `${secret} is still readable`);
    }
  });

  it('AP-23: nothing is lost - every note, and who wrote it, is now in user_moderation, and the block list in admin_private', async () => {
    const m = buildAdminPrivateModule(dirty());
    await m.migrate();
    assert.deepStrictEqual(m.db._store.get('user_moderation/bello'), { bannedReason: 'Fraud - reported by amina', bannedBy: 'admin_a' });
    assert.deepStrictEqual(m.db._store.get('user_moderation/chidi'), { sellingDisabledReason: 'Unshipped orders', sellingDisabledBy: 'admin_b' });
    assert.deepStrictEqual(m.db._store.get('user_moderation/dupe'), { bannedBy: 'admin_a' });
    assert.strictEqual(m.db._store.get('admin_private/app_controls').blocked_ips_text, '203.0.113.9');
  });

  it('AP-24: the switches and everything else on those documents are exactly as they were', async () => {
    const m = buildAdminPrivateModule(dirty());
    await m.migrate();
    assert.deepStrictEqual(m.db._store.get('users/bello'), { displayName: 'Bello', banned: true, bannedAt: 5 });
    assert.deepStrictEqual(m.db._store.get('users/chidi'), { displayName: 'Chidi', sellingDisabled: true });
    assert.deepStrictEqual(m.db._store.get('users/clean'), { displayName: 'Clean', banned: false });
    assert.deepStrictEqual(m.db._store.get('app_settings/fees'), { feePercent: 5, updatedAt: 1 });
    assert.deepStrictEqual(m.db._store.get('app_settings/home_config'), { maintenance_mode: false });
    assert.deepStrictEqual(m.db._store.get('disputes/o1'), { status: 'RESOLVED_REFUNDED', buyerId: 'buyer', sellerId: 'seller', resolutionNote: 'Refunded' });
    assert.strictEqual(m.db._store.get('disputes/o1/messages/m1').senderId, 'salog_support');
    assert.strictEqual(m.db._store.get('disputes/o1/messages/m2').senderId, 'buyer', "a party's own message is not touched");
    assert.strictEqual(m.db._store.get('disputes/o2/messages/m3').senderId, 'salog_support');
  });

  it('AP-25: a newer note already kept privately is never overwritten by an old public one', async () => {
    const seed = dirty();
    seed['user_moderation/bello'] = { bannedReason: 'NEWER private note', bannedBy: 'admin_new' };
    const m = buildAdminPrivateModule(seed);
    await m.migrate();
    assert.deepStrictEqual(m.db._store.get('user_moderation/bello'), { bannedReason: 'NEWER private note', bannedBy: 'admin_new' });
    assert.ok(!('bannedReason' in m.db._store.get('users/bello')), 'the public copy is still removed');
  });

  it('AP-26: a block list the admin has already saved privately is not replaced by the stale public one', async () => {
    const seed = dirty();
    seed['admin_private/app_controls'] = { blocked_ips_text: '198.51.100.7' };
    const m = buildAdminPrivateModule(seed);
    await m.migrate();
    assert.strictEqual(m.db._store.get('admin_private/app_controls').blocked_ips_text, '198.51.100.7');
    assert.ok(!('blocked_ips_text' in m.db._store.get('app_settings/home_config')));
  });

  it('AP-27: running it again changes nothing at all, and the dispute pass is marked done', async () => {
    const m = buildAdminPrivateModule(dirty());
    await m.migrate();
    assert.strictEqual(m.db._store.get('admin_private/migrations').disputeAdminIdsCleared, true);
    const snapshot = JSON.stringify([...m.db._store.entries()]);
    await m.migrate();
    assert.strictEqual(JSON.stringify([...m.db._store.entries()]), snapshot);
  });

  it('AP-28: on a database with nothing to clean it writes nothing but its own "done" marker, and does not throw', async () => {
    const m = buildAdminPrivateModule({ 'users/clean': { displayName: 'Clean' }, 'app_settings/fees': { feePercent: 5 } });
    await m.migrate();
    assert.deepStrictEqual([...m.db._store.keys()].sort(), ['admin_private/migrations', 'app_settings/fees', 'users/clean']);
  });

  it('AP-29: if one dispute\'s messages cannot be cleaned, the others still are, and the pass is NOT marked done (so it is retried)', async () => {
    const db = makeMockFirestore(dirty());
    // every write to o2's admin message fails; nothing else is affected
    db.onWrite = async (path) => { if (path === 'disputes/o2/messages/m3') throw new Error('simulated write failure'); };
    const m = buildAdminPrivateModule(db);
    await m.migrate();
    db.onWrite = null;
    assert.strictEqual(db._store.get('disputes/o1/messages/m1').senderId, 'salog_support');
    assert.strictEqual(db._store.get('disputes/o2/messages/m3').senderId, 'admin_b');
    assert.strictEqual(db._store.has('admin_private/migrations'), false);
  });

  it('AP-30: Firestore being unreachable is survived - a startup clean-up must never crash the server', async () => {
    const db = makeMockFirestore({});
    db.collection = () => { throw new Error('unavailable'); };
    db.doc = () => { throw new Error('unavailable'); };
    const m = buildAdminPrivateModule(db);
    await m.migrate();   // must simply return
  });
});
