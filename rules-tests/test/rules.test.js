'use strict';
// firestore.rules, run for real against the Firestore emulator (see helpers.js and ../README.md).
//
// Two kinds of test, for every rule the 2026-11-25 security audit changed:
//   - "still works": the exact writes the Android app makes (same documents, same fields, same batch
//     or transaction - copied from GroupService.kt, BlockList.kt, SalogRepository.kt). These are what
//     protect the people already using the app: a rules change that breaks one of them breaks the app
//     on every phone the moment it is deployed, with no app update to fix it.
//   - "is refused": the write an attacker would make instead.
const { describe, it, before, after, beforeEach } = require('node:test');
const { assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, arrayUnion, arrayRemove, deleteField,
  getDocs, query, collection, collectionGroup, where, orderBy, limit,
} = require('firebase/firestore');
const assert = require('node:assert/strict');
const h = require('./helpers');

let env;
before(async () => { env = await h.makeEnv('demo-salog-rules', h.CURRENT_RULES_PATH); });
after(async () => { if (env) await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

const profile = (uid, extra) => Object.assign({ userId: uid, fullName: 'Amina Yusuf', displayName: 'Amina Yusuf', createdAt: Date.now() }, extra || {});

describe('users/{uid} - a reserved name cannot be put in ANY of the three name fields', () => {
  it('U-1 still works: a new profile with an ordinary name (exactly what the app writes on first login)', async () => {
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina'), { merge: true }));
  });

  for (const name of ['Modupe Adeyemi', 'Helpful Hands', 'Teamwork Stores', 'Rooted Farms', "Sa'adu Abubakar", 'Isa Musa']) {
    it(`U-2 still works: the ordinary name ${JSON.stringify(name)} is accepted in fullName and displayName`, async () => {
      await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { fullName: name, displayName: name })));
    });
  }

  for (const bad of ['Salog Support', 'Admin', 'the real ADMIN', 'Customer Support', 'help', 'Official', 'Billing Dept']) {
    it(`U-3 is refused: creating a profile with fullName ${JSON.stringify(bad)} (fullName was never checked before)`, async () => {
      await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { fullName: bad })));
    });
    it(`U-4 is refused: creating a profile with displayName ${JSON.stringify(bad)}`, async () => {
      await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { displayName: bad })));
    });
  }

  for (const bad of ['Salog\nSupport', 'Admin\n', '\nAdmin', 'help\n', ' help ', 'Salog\tSupport', 'Salog\r\nSupport', 'Good name\nSalog Support']) {
    it(`U-5 is refused: a line break or other white space no longer hides the word - ${JSON.stringify(bad)}`, async () => {
      await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { displayName: bad })));
      await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { fullName: bad })));
    });
  }

  it('U-6 still works: a name that is on two lines but holds no reserved word is not refused for that', async () => {
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina', { displayName: 'Amina\nYusuf', fullName: 'Amina\nYusuf' })));
  });

  it('U-7 is refused: changing fullName to a reserved name on an existing profile', async () => {
    await h.seed(env, { 'users/amina': profile('amina') });
    await assertFails(updateDoc(doc(h.stale(env, 'amina'), 'users/amina'), { fullName: 'Salog Support' }));
    await assertFails(updateDoc(doc(h.stale(env, 'amina'), 'users/amina'), { fullName: 'Salog\nSupport' }));
  });

  // 28 November 2026: nothing held a profile's name or bio to any size, in a document everybody reads.
  it('U-9: a name or a bio that is changed is held to a size - and an older, longer one does not stop other edits', async () => {
    await h.seed(env, { 'users/amina': profile('amina'), 'users/bello': profile('bello', { fullName: 'B'.repeat(300), displayName: 'B'.repeat(300), bio: 'x'.repeat(5000) }) });
    const db = h.stale(env, 'amina');
    await assertSucceeds(updateDoc(doc(db, 'users/amina'), { bio: 'x'.repeat(1000) }));
    await assertFails(updateDoc(doc(db, 'users/amina'), { bio: 'x'.repeat(1001) }));
    await assertFails(updateDoc(doc(db, 'users/amina'), { bio: ['not', 'words'] }));
    await assertSucceeds(updateDoc(doc(db, 'users/amina'), { displayName: 'A'.repeat(100), fullName: 'A'.repeat(100) }));
    await assertFails(updateDoc(doc(db, 'users/amina'), { displayName: 'A'.repeat(101) }));
    await assertFails(updateDoc(doc(db, 'users/amina'), { fullName: 'A'.repeat(101) }));
    // an account from before: its long name and bio stay, and it can still change its picture, or shorten its bio
    const old = h.stale(env, 'bello');
    await assertSucceeds(updateDoc(doc(old, 'users/bello'), { avatarUrl: 'https://pub-81475201ec2d4af0a23ab93e7baa6dd4.r2.dev/images/bello/202611/0123456789abcdef0123456789abcdef.jpg' }));
    await assertSucceeds(updateDoc(doc(old, 'users/bello'), { bio: 'Trader' }));
    // and a new profile cannot be created with more
    await assertFails(setDoc(doc(h.stale(env, 'chidi'), 'users/chidi'), profile('chidi', { fullName: 'Chidi Okeke', displayName: 'Chidi Okeke', bio: 'x'.repeat(1001) })));
    await assertSucceeds(setDoc(doc(h.stale(env, 'chidi'), 'users/chidi'), profile('chidi', { fullName: 'Chidi Okeke', displayName: 'Chidi Okeke', bio: 'Tailor in Aba' })));
  });

  it('U-8 still works: Edit Profile - the app saves fullName and displayName as the same new, ordinary value, with bio', async () => {
    await h.seed(env, { 'users/amina': profile('amina') });
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina'), { fullName: 'Amina Y. Bello', displayName: 'Amina Y. Bello', bio: 'Trader' }, { merge: true }));
  });

  it('U-9 still works: an account whose displayName was accepted BEFORE these checks existed can still save its profile', async () => {
    // Edit Profile always writes fullName = displayName. With the old name kept, fullName changes
    // to a reserved value here - allowed only because it equals the displayName already on file.
    await h.seed(env, { 'users/old': { userId: 'old', displayName: 'Kano Security Services', fullName: 'Musa Ibrahim', bio: '' } });
    await assertSucceeds(setDoc(doc(h.stale(env, 'old'), 'users/old'), { fullName: 'Kano Security Services', displayName: 'Kano Security Services', bio: 'Guards for hire' }, { merge: true }));
  });

  it('U-10 is refused: that allowance is only for the name ALREADY shown - any other reserved fullName is still refused for the same account', async () => {
    await h.seed(env, { 'users/old': { userId: 'old', displayName: 'Kano Security Services', fullName: 'Musa Ibrahim' } });
    await assertFails(updateDoc(doc(h.stale(env, 'old'), 'users/old'), { fullName: 'Salog Support' }));
  });

  it('U-11 still works: a profile holding a reserved fullName from before can still change its bio and photo (the name is simply left alone)', async () => {
    await h.seed(env, { 'users/old': { userId: 'old', displayName: 'Musa', fullName: 'Salog Support' } });
    await assertSucceeds(updateDoc(doc(h.stale(env, 'old'), 'users/old'), { bio: 'hello', avatarUrl: 'https://example.com/a.jpg' }));
  });

  it('U-12 is refused: nobody writes another person\'s profile, and nobody gives themselves the blue tick', async () => {
    await h.seed(env, { 'users/amina': profile('amina') });
    await assertFails(updateDoc(doc(h.stale(env, 'mallory'), 'users/amina'), { bio: 'hacked' }));
    await assertFails(updateDoc(doc(h.stale(env, 'amina'), 'users/amina'), { isVerified: true }));
  });

  it('U-13 still works: anyone, signed in or not, can read a public profile', async () => {
    await h.seed(env, { 'users/amina': profile('amina') });
    await assertSucceeds(getDoc(doc(h.anonymous(env), 'users/amina')));
  });
});

describe('users/{uid}/private/{doc} - blocking, addresses and the private profile work without a fresh sign-in', () => {
  it('P-1 still works: blocking someone for the FIRST time, an hour after signing in (BlockList.block - set + merge + arrayUnion)', async () => {
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/blocks'), { ids: arrayUnion('mallory') }, { merge: true }));
    assert.deepStrictEqual((await h.peek(env, 'users/amina/private/blocks')).ids, ['mallory']);
  });

  it('P-2 still works: blocking a second person, and unblocking', async () => {
    await h.seed(env, { 'users/amina/private/blocks': { ids: ['mallory'] } });
    const ref = doc(h.stale(env, 'amina'), 'users/amina/private/blocks');
    await assertSucceeds(setDoc(ref, { ids: arrayUnion('trudy') }, { merge: true }));
    await assertSucceeds(setDoc(ref, { ids: arrayRemove('mallory') }, { merge: true }));
    assert.deepStrictEqual((await h.peek(env, 'users/amina/private/blocks')).ids, ['trudy']);
  });

  const address = { id: 'a1', recipientName: 'Amina', phone: '0800', street: '1 Zoo Rd', city: 'Kano', state: 'Kano', postalCode: '', country: 'Nigeria', isDefault: true };

  it('P-3 still works: saving a delivery address for the first time, changing it, and deleting it - all with an hour-old sign-in', async () => {
    const ref = doc(h.stale(env, 'amina'), 'users/amina/private/address_a1');
    await assertSucceeds(setDoc(ref, address));
    await assertSucceeds(setDoc(ref, Object.assign({}, address, { street: '2 Zoo Rd' })));
    await assertSucceeds(deleteDoc(ref));
    assert.strictEqual(await h.peek(env, 'users/amina/private/address_a1'), undefined);
  });

  it('P-4 still works: deleting an address that was never backed up at all is not an error', async () => {
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'amina'), 'users/amina/private/address_never')));
  });

  it('P-5 still works: the private profile is saved for the first time WITHOUT bank details, an hour after signing in', async () => {
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/profile'), { email: 'a@example.com', giglStationId: 's1', giglStateName: 'Kano' }, { merge: true }));
  });

  const bank = { bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Amina Yusuf' };

  it('P-6 is refused: a private profile CREATED with bank details by a sign-in that is not recent (a stolen, unlocked phone)', async () => {
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/profile'), Object.assign({ email: 'a@example.com' }, bank), { merge: true }));
  });

  it('P-7 still works: the same write right after re-entering the password', async () => {
    await assertSucceeds(setDoc(doc(h.fresh(env, 'amina'), 'users/amina/private/profile'), Object.assign({ email: 'a@example.com' }, bank), { merge: true }));
  });

  it('P-8 is refused: CHANGING the bank details without a recent sign-in - one field, all of them, or removing them', async () => {
    await h.seed(env, { 'users/amina/private/profile': Object.assign({ email: 'a@example.com' }, bank) });
    const ref = doc(h.stale(env, 'amina'), 'users/amina/private/profile');
    await assertFails(setDoc(ref, { accountNumber: '9999999999' }, { merge: true }));
    await assertFails(setDoc(ref, { bankName: 'X', accountNumber: '9', accountName: 'Thief' }, { merge: true }));
    await assertFails(updateDoc(ref, { accountNumber: deleteField() }));
  });

  it('P-9 still works: every other save of the private profile - other fields, or the SAME bank details sent again - needs no fresh sign-in', async () => {
    await h.seed(env, { 'users/amina/private/profile': Object.assign({ email: 'a@example.com' }, bank) });
    const ref = doc(h.stale(env, 'amina'), 'users/amina/private/profile');
    await assertSucceeds(setDoc(ref, { giglStationId: 's2' }, { merge: true }));
    await assertSucceeds(setDoc(ref, Object.assign({ email: 'new@example.com' }, bank), { merge: true }));
  });

  it('P-10 still works: changing the bank details right after re-entering the password', async () => {
    await h.seed(env, { 'users/amina/private/profile': bank });
    await assertSucceeds(setDoc(doc(h.fresh(env, 'amina'), 'users/amina/private/profile'), { accountNumber: '1111111111' }, { merge: true }));
  });

  it('P-11 is refused: DELETING the document that holds the bank details without a recent sign-in (then writing a new one would otherwise be a "first save")', async () => {
    await h.seed(env, { 'users/amina/private/profile': bank });
    await assertFails(deleteDoc(doc(h.stale(env, 'amina'), 'users/amina/private/profile')));
    await assertSucceeds(deleteDoc(doc(h.fresh(env, 'amina'), 'users/amina/private/profile')));
  });

  it('P-12 is refused: anybody else - reading or writing - and an unverified account', async () => {
    await h.seed(env, { 'users/amina/private/blocks': { ids: ['x'] } });
    await assertFails(getDoc(doc(h.fresh(env, 'mallory'), 'users/amina/private/blocks')));
    await assertFails(setDoc(doc(h.fresh(env, 'mallory'), 'users/amina/private/blocks'), { ids: [] }));
    await assertFails(deleteDoc(doc(h.fresh(env, 'mallory'), 'users/amina/private/blocks')));
    await assertFails(setDoc(doc(h.unverified(env, 'amina'), 'users/amina/private/blocks'), { ids: ['y'] }, { merge: true }));
    await assertFails(getDoc(doc(h.anonymous(env), 'users/amina/private/blocks')));
  });

  it('P-13 still works: the owner reads their own private documents', async () => {
    await h.seed(env, { 'users/amina/private/blocks': { ids: ['x'] } });
    await assertSucceeds(getDoc(doc(h.stale(env, 'amina'), 'users/amina/private/blocks')));
  });

  it('P-14 is refused: a sign-in with WhatsApp, however recent, does not change bank details - the password is asked first', async () => {
    await h.seed(env, { 'users/amina/private/profile': Object.assign({ email: 'a@example.com' }, bank) });
    const ref = doc(h.byWhatsApp(env, 'amina'), 'users/amina/private/profile');
    await assertFails(setDoc(ref, { accountNumber: '9999999999' }, { merge: true }));
    await assertFails(deleteDoc(ref));
    await assertSucceeds(setDoc(ref, { giglStationId: 's3' }, { merge: true }));   // the rest as for any sign-in
  });

  it('P-15 is refused: no phone writes its own number or marks it proven - not at the first save, not later, not by removing the document that holds it', async () => {
    await assertFails(setDoc(doc(h.fresh(env, 'amina'), 'users/amina/private/profile'), { email: 'a@example.com', phone: '08031234567' }, { merge: true }));
    await h.seed(env, { 'users/amina/private/profile': { email: 'a@example.com', phone: '08031234567' } });
    const ref = doc(h.fresh(env, 'amina'), 'users/amina/private/profile');
    await assertFails(setDoc(ref, { phoneVerified: true }, { merge: true }));
    await assertFails(setDoc(ref, { phone: '08099999999' }, { merge: true }));
    await assertFails(updateDoc(ref, { phone: deleteField() }));
    await assertFails(deleteDoc(ref));
    await assertSucceeds(setDoc(ref, { email: 'a@example.com', phone: '08031234567', giglStationId: 's1' }, { merge: true }));   // the same number sent again changes nothing
  });

  it('P-17 still works: a delivery address, with its own phone, is saved and removed as before', async () => {
    const ref = doc(h.stale(env, 'amina'), 'users/amina/private/address_a9');
    await assertSucceeds(setDoc(ref, { contactName: 'Amina', phone: '08031234567', street: '1 Zoo Road', city: 'Kano', state: 'Kano' }));
    await assertSucceeds(setDoc(ref, { phone: '08099999999' }, { merge: true }));
    await assertSucceeds(deleteDoc(ref));
  });

  it('P-16 is refused: the proven numbers and the codes waiting for them are the server\'s alone', async () => {
    await h.seed(env, { 'phone_owners/+2348031234567': { uid: 'amina' }, 'phone_checks/123456': { uid: 'amina', kind: 'verify' } });
    for (const p of ['phone_owners/+2348031234567', 'phone_checks/123456']) {
      await assertFails(getDoc(doc(h.fresh(env, 'amina'), p)));
      await assertFails(setDoc(doc(h.fresh(env, 'amina'), p), { uid: 'amina' }));
    }
  });
});

describe('users/{uid}/followers - not across a block', () => {
  it('F-1 still works: following someone who has not blocked you, and unfollowing', async () => {
    const ref = doc(h.stale(env, 'amina'), 'users/owner/followers/amina');
    await assertSucceeds(setDoc(ref, { at: Date.now() }));
    await assertSucceeds(deleteDoc(ref));
  });

  it('F-2 still works: the owner has a block list, but you are not on it', async () => {
    await h.seed(env, { 'users/owner/private/blocks': { ids: ['someone_else'] } });
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'users/owner/followers/amina'), { at: Date.now() }));
  });

  it('F-3 is refused: putting yourself into the followers of someone who blocked you', async () => {
    await h.seed(env, { 'users/owner/private/blocks': { ids: ['amina'] } });
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/owner/followers/amina'), { at: Date.now() }));
  });

  it('F-4 still works: UNfollowing is always allowed, block or no block', async () => {
    await h.seed(env, { 'users/owner/private/blocks': { ids: ['amina'] }, 'users/owner/followers/amina': { at: 1 } });
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'amina'), 'users/owner/followers/amina')));
  });

  it('F-5 is refused: adding somebody ELSE as a follower, or following yourself', async () => {
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'users/owner/followers/amina'), { at: 1 }));
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina/followers/amina'), { at: 1 }));
  });
});

describe('products - the count of orders in progress belongs to the server', () => {
  const listing = (extra) => Object.assign({ sellerId: 'seller', title: 'Phone', priceNgn: 50000, stock: 3 }, extra || {});

  // Since 26 November 2026 listings are written by the server only (POST /api/products/save, which
  // checks every field - functions/test/mocked/listing-writes.test.js). A phone can no longer create
  // or change one directly - not even its own, not even as the app used to save it.
  it('PR-1 is refused now: a phone listing a product directly, or editing its own listing directly', async () => {
    const ref = doc(h.stale(env, 'seller'), 'products/prod_1');
    await assertFails(setDoc(ref, listing(), { merge: true }));
    await h.seed(env, { 'products/prod_2': listing() });
    await assertFails(setDoc(doc(h.stale(env, 'seller'), 'products/prod_2'), listing({ priceNgn: 45000, title: 'Phone (clean)' }), { merge: true }));
    await assertFails(updateDoc(doc(h.stale(env, 'seller'), 'products/prod_2'), { createdAt: 9999999999999 }));
  });

  it('PR-2 still works: the server\'s count of orders in progress is left exactly as it was (nobody but the server writes a listing)', async () => {
    await h.seed(env, { 'products/prod_1': listing({ activeOrderCount: 2, soldCount: 5 }) });
    await assertFails(setDoc(doc(h.stale(env, 'seller'), 'products/prod_1'), { sellerId: 'seller', title: 'Phone', priceNgn: 40000, stock: 1 }, { merge: true }));
    assert.strictEqual((await h.peek(env, 'products/prod_1')).activeOrderCount, 2);
  });

  it('PR-3 is refused: the seller setting activeOrderCount to 0 themselves', async () => {
    await h.seed(env, { 'products/prod_1': listing({ activeOrderCount: 2 }) });
    await assertFails(updateDoc(doc(h.stale(env, 'seller'), 'products/prod_1'), { activeOrderCount: 0 }));
  });

  it('PR-4 is refused: ...or dropping the field by rewriting the whole document without it', async () => {
    await h.seed(env, { 'products/prod_1': listing({ activeOrderCount: 2 }) });
    await assertFails(setDoc(doc(h.stale(env, 'seller'), 'products/prod_1'), listing()));
    await assertFails(updateDoc(doc(h.stale(env, 'seller'), 'products/prod_1'), { activeOrderCount: deleteField() }));
  });

  it('PR-5 is refused: deleting a listing that buyers have paid for and not yet received', async () => {
    await h.seed(env, { 'products/prod_1': listing({ activeOrderCount: 2 }) });
    await assertFails(deleteDoc(doc(h.stale(env, 'seller'), 'products/prod_1')));
  });

  // Deleting goes through the server too since 26 November 2026 (POST /api/products/:id/delete - it
  // also removes the reviews, wish-lists and stored photos a phone's delete left behind).
  it('PR-6 is refused now: a phone deleting its own listing directly, even with nothing in progress', async () => {
    await h.seed(env, { 'products/prod_1': listing({ activeOrderCount: 0 }), 'products/prod_2': listing() });
    await assertFails(deleteDoc(doc(h.stale(env, 'seller'), 'products/prod_1')));
    await assertFails(deleteDoc(doc(h.stale(env, 'seller'), 'products/prod_2')));
  });

  it('PR-7 is refused: creating a listing that already claims a count', async () => {
    await assertFails(setDoc(doc(h.stale(env, 'seller'), 'products/prod_9'), listing({ activeOrderCount: -5 })));
    await assertFails(setDoc(doc(h.stale(env, 'seller'), 'products/prod_9'), listing({ activeOrderCount: 3 })));
  });
});

describe('users/{uid}/interest_profile - read by its owner, written by the server only', () => {
  const ip = { productCats: { phones: 12 }, bought: ['prod_1'], hidden: [], state: 'Kano' };
  it('IP-1 still works: the owner reads their profile (SalogRepository reads it for the feed)', async () => {
    await h.seed(env, { 'users/amina/interest_profile/profile': ip });
    await assertSucceeds(getDoc(doc(h.stale(env, 'amina'), 'users/amina/interest_profile/profile')));
  });
  it('IP-2 is refused: the owner writing it - "bought" listings feed the "bought together" counts every buyer sees', async () => {
    await h.seed(env, { 'users/amina/interest_profile/profile': ip });
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina/interest_profile/profile'), Object.assign({}, ip, { bought: ['prod_rival_1', 'prod_rival_2'] })));
    await assertFails(updateDoc(doc(h.stale(env, 'amina'), 'users/amina/interest_profile/profile'), { hidden: [] }));
    await assertFails(setDoc(doc(h.stale(env, 'bola'), 'users/bola/interest_profile/profile'), ip));
    await assertFails(deleteDoc(doc(h.stale(env, 'amina'), 'users/amina/interest_profile/profile')));
  });
  it('IP-3 is refused: anyone else reading it', async () => {
    await h.seed(env, { 'users/amina/interest_profile/profile': ip });
    await assertFails(getDoc(doc(h.stale(env, 'bola'), 'users/amina/interest_profile/profile')));
  });
});

describe('the app closed, and chat paused (app controls: app_closed, chat_paused)', () => {
  const seedChats = (controls) => h.seed(env, {
    'conversations/conv_amina_bello': { participantIds: ['amina', 'bello'] },
    'pages/page_1': { ownerId: 'owner', name: 'Shop' },
    'pageConversations/pgconv_page_1_amina': { pageId: 'page_1', visitorId: 'amina' },
    ...(controls ? { 'app_settings/home_config': controls } : {}),
  });
  const msg = (id) => ({ id, senderId: 'amina', messageText: 'Sannu', messageType: 'TEXT', timestamp: Date.now(), isRead: false, mediaUrl: '' });
  const dm = (db, id) => setDoc(doc(db, `conversations/conv_amina_bello/messages/${id}`), msg(id));
  const pg = (db, id) => setDoc(doc(db, `pageConversations/pgconv_page_1_amina/messages/${id}`), msg(id));
  const post = (db, id) => setDoc(doc(db, 'posts', id), { authorId: 'amina', authorName: 'Amina', content: 'Sannu', mediaType: 'TEXT', likesCount: 0, commentsCount: 0, viewsCount: 0, timestamp: Date.now() }, { merge: true });

  it('AC-1 still works: with no controls at all, and with every one of them off', async () => {
    for (const controls of [null, { app_closed: false, chat_paused: false }]) {
      await env.clearFirestore(); await seedChats(controls);
      const db = h.stale(env, 'amina');
      await assertSucceeds(dm(db, 'm1')); await assertSucceeds(pg(db, 'p1')); await assertSucceeds(post(db, 'post_1'));
    }
  });
  it('AC-2 is refused: a chat message while chat is paused - a post still works', async () => {
    await seedChats({ chat_paused: true });
    const db = h.stale(env, 'amina');
    await assertFails(dm(db, 'm1')); await assertFails(pg(db, 'p1'));
    await assertSucceeds(post(db, 'post_1'));
  });
  it('AC-3 is refused: a chat message and a post while the app is closed', async () => {
    await seedChats({ app_closed: true });
    const db = h.stale(env, 'amina');
    await assertFails(dm(db, 'm1')); await assertFails(pg(db, 'p1')); await assertFails(post(db, 'post_1'));
  });
});

describe('posts - a VIDEO post points at its poster\'s own video, and may name that video\'s poster', () => {
  const V = 'https://pub-81475201ec2d4af0a23ab93e7baa6dd4.r2.dev/videos/amina/202611/0123456789abcdef0123456789abcdef.mp4';
  const PIC = 'fedcba9876543210fedcba9876543210';
  const video = (url, extra) => Object.assign({ authorId: 'amina', authorName: 'Amina', content: 'My video', mediaType: 'VIDEO', mediaUrlsJson: url, likesCount: 0, commentsCount: 0, viewsCount: 0, timestamp: Date.now() }, extra || {});
  const post = (db, id, data) => setDoc(doc(db, 'posts', id), data, { merge: true });

  it('VP-1 still works: a video post as the app has always written it - with its shape, and with none', async () => {
    const db = h.stale(env, 'amina');
    await assertSucceeds(post(db, 'post_1', video(V + '?r=0.5625')));
    await assertSucceeds(post(db, 'post_2', video(V)));
    await assertSucceeds(post(db, 'post_3', video(V + '?r=1.7778')));
  });

  it('VP-2 works now: the same post naming its poster (a month and a file name, after the shape)', async () => {
    await assertSucceeds(post(h.stale(env, 'amina'), 'post_1', video(`${V}?r=0.5625&p=202611-${PIC}`)));
  });

  it('VP-3 is refused: a poster tag that is anything but a month and a name - an address, a path, another folder, no shape before it, more after it', async () => {
    const db = h.stale(env, 'amina');
    for (const tail of ['?r=0.5625&p=https://evil.example/x.jpg', `?r=0.5625&p=202611-${PIC}/../../bola/x`, `?r=0.5625&p=bola/202611-${PIC}`, `?p=202611-${PIC}`,
      `?r=0.5625&p=202611-${PIC}&next=1`, '?r=0.5625&p=202611-SHORT', `?r=0.5625&p=202611-${PIC.toUpperCase()}`, `?r=0.5625&q=202611-${PIC}`])
      await assertFails(post(db, 'post_1', video(V + tail)));
  });

  it('VP-4 is refused, as before: somebody else\'s video, a file on the phone, another site', async () => {
    const db = h.stale(env, 'amina');
    await assertFails(post(db, 'post_1', video(V.replace('/videos/amina/', '/videos/bola/') + '?r=0.5625')));
    await assertFails(post(db, 'post_1', video('content://media/external/video/1')));
    await assertFails(post(db, 'post_1', video('https://evil.example/videos/amina/202611/0123456789abcdef0123456789abcdef.mp4')));
  });

  it('VP-5 still works: editing the text of a video post leaves its address alone - with a poster or without', async () => {
    await h.seed(env, { 'posts/post_1': video(`${V}?r=0.5625&p=202611-${PIC}`), 'posts/post_2': video(V + '?r=0.5625') });
    const db = h.stale(env, 'amina');
    await assertSucceeds(updateDoc(doc(db, 'posts/post_1'), { content: 'Better words' }));
    await assertSucceeds(updateDoc(doc(db, 'posts/post_2'), { content: 'Better words' }));
    await assertFails(updateDoc(doc(db, 'posts/post_2'), { mediaUrlsJson: V + '?r=0.5625&p=https://evil.example/x.jpg' }));
  });

  // 28 November 2026: the newest post stands first, and the time a post carries is written by the phone.
  it('PT-1: a post cannot be dated in the future (an hour\'s grace) - when it is made, or by changing its time later', async () => {
    const db = h.stale(env, 'amina');
    const text = (extra) => Object.assign({ authorId: 'amina', authorName: 'Amina', content: 'Sannu', mediaType: 'TEXT', mediaUrlsJson: '', likesCount: 0, commentsCount: 0, viewsCount: 0, timestamp: Date.now() }, extra || {});
    await assertSucceeds(post(db, 'pt_now', text()));
    await assertSucceeds(post(db, 'pt_fast', text({ timestamp: Date.now() + 30 * 60 * 1000 })));
    await assertFails(post(db, 'pt_2h', text({ timestamp: Date.now() + 2 * 3600 * 1000 })));
    await assertFails(post(db, 'pt_year', text({ timestamp: Date.now() + 365 * 86400 * 1000 })));
    await assertFails(post(db, 'pt_words', text({ timestamp: 'tomorrow' })));
    await assertFails(setDoc(doc(db, 'posts', 'pt_none'), { authorId: 'amina', content: 'no time at all', mediaType: 'TEXT', likesCount: 0, commentsCount: 0, viewsCount: 0 }));
    // an edit that leaves the time alone works, also on a post that was dated ahead before this rule
    await h.seed(env, { 'posts/pt_old': text({ timestamp: Date.now() + 365 * 86400 * 1000 }) });
    await assertSucceeds(updateDoc(doc(db, 'posts/pt_old'), { content: 'Better words' }));
    await assertSucceeds(updateDoc(doc(db, 'posts/pt_now'), { content: 'Better words' }));
    // the time itself: not to the future
    await assertFails(updateDoc(doc(db, 'posts/pt_now'), { timestamp: Date.now() + 365 * 86400 * 1000 }));
    await assertSucceeds(updateDoc(doc(db, 'posts/pt_old'), { timestamp: Date.now() }));
  });

  it('VP-6: an edit is held to the size a new post is - 10,000 letters still works, one more is refused, and so is text that is not text', async () => {
    await h.seed(env, { 'posts/post_1': { authorId: 'amina', content: 'Short', mediaType: 'TEXT', likesCount: 2, commentsCount: 1, viewsCount: 9, timestamp: Date.now() } });
    const db = h.stale(env, 'amina');
    await assertSucceeds(updateDoc(doc(db, 'posts/post_1'), { content: 'x'.repeat(10000) }));
    await assertFails(updateDoc(doc(db, 'posts/post_1'), { content: 'x'.repeat(10001) }));
    await assertFails(updateDoc(doc(db, 'posts/post_1'), { content: 12345 }));
  });
});

// 28 November 2026. The app shows what a conversation document holds in "messages" / "messagesList"
// as messages of the chat (old chats keep theirs there), and nothing checks who sent what in that list.
// Changing it has long been refused; a NEW conversation could be created already holding one.
describe('conversations - a chat cannot be created with messages already inside it', () => {
  const conv = (other, extra) => Object.assign({
    id: `conv_amina_${other}`, participantIds: ['amina', other], participants: ['amina', other], participantIdsJson: `amina,${other}`,
    participantDetails: { amina: { displayName: 'Amina Yusuf', avatarUrl: '', username: 'amina_y' } },
    lastMessage: 'Sannu', lastMessageTimestamp: Date.now(), lastSenderId: 'amina', isGroup: false, isSellerInquiry: false,
  }, extra || {});

  it('CV-1 still works: a chat as the app creates it, and its first message', async () => {
    const db = h.stale(env, 'amina');
    await assertSucceeds(setDoc(doc(db, 'conversations/conv_amina_bello'), conv('bello')));
    await assertSucceeds(setDoc(doc(db, 'conversations/conv_amina_bello/messages/m1'),
      { id: 'm1', conversationId: 'conv_amina_bello', senderId: 'amina', messageText: 'Sannu', messageType: 'TEXT', timestamp: Date.now(), isRead: false }));
  });

  it('CV-2 is refused: a new chat that already holds messages - words put in the other person\'s mouth', async () => {
    const db = h.stale(env, 'amina');
    const forged = [{ id: 'f1', senderId: 'chidi', messageText: 'I agree to sell it for 100', messageType: 'TEXT', timestamp: Date.now() }];
    await assertFails(setDoc(doc(db, 'conversations/conv_amina_chidi'), conv('chidi', { messages: forged })));
    await assertFails(setDoc(doc(db, 'conversations/conv_amina_chidi'), conv('chidi', { messagesList: forged })));
    await assertFails(setDoc(doc(db, 'conversations/conv_amina_chidi'), conv('chidi', { messages: [] })));
    // and, as before, such a list cannot be added afterwards either
    await assertSucceeds(setDoc(doc(db, 'conversations/conv_amina_chidi'), conv('chidi')));
    await assertFails(updateDoc(doc(db, 'conversations/conv_amina_chidi'), { messages: forged }));
  });
});

// 28 November 2026. A message of a personal chat or a Page chat could carry ANY address as its photo,
// video or voice message; the app loads a message's picture as soon as the chat is opened.
describe('chat messages - a photo, video or voice message is the sender\'s own file in our storage, or nothing', () => {
  const R2 = 'https://pub-81475201ec2d4af0a23ab93e7baa6dd4.r2.dev';
  const HEX = '0123456789abcdef0123456789abcdef';
  const seedChats = () => h.seed(env, {
    'conversations/conv_amina_bello': { participantIds: ['amina', 'bello'] },
    'pages/page_1': { ownerId: 'owner', name: 'Shop' },
    'pageConversations/pgconv_page_1_amina': { pageId: 'page_1', visitorId: 'amina' },
  });
  const msg = (id, extra) => Object.assign({ id, senderId: 'amina', messageText: '', messageType: 'TEXT', timestamp: Date.now(), isRead: false }, extra || {});
  const dm = (db, id, extra) => setDoc(doc(db, `conversations/conv_amina_bello/messages/${id}`), msg(id, extra));
  const pg = (db, id, extra) => setDoc(doc(db, `pageConversations/pgconv_page_1_amina/messages/${id}`), msg(id, extra));

  it('CM-1 still works: every kind of message the app sends, with the addresses its uploads return', async () => {
    await seedChats();
    const db = h.stale(env, 'amina');
    await assertSucceeds(dm(db, 'm1', { messageText: 'Sannu', mediaUrl: '' }));
    await assertSucceeds(setDoc(doc(db, 'conversations/conv_amina_bello/messages/m2'), { id: 'm2', senderId: 'amina', messageText: 'no media field at all', timestamp: Date.now(), isRead: false }));
    await assertSucceeds(dm(db, 'm3', { messageType: 'IMAGE', mediaUrl: `${R2}/images/amina/202611/${HEX}.jpg?r=0.7500` }));
    await assertSucceeds(dm(db, 'm4', { messageType: 'VIDEO', mediaUrl: `${R2}/videos/amina/202611/${HEX}.mp4?r=0.5625` }));
    await assertSucceeds(dm(db, 'm5', { messageType: 'VIDEO', mediaUrl: `${R2}/videos/amina/202611/${HEX}.mp4` }));
    await assertSucceeds(dm(db, 'm6', { messageType: 'VOICE', mediaUrl: `r2key:audio/amina/202611/${HEX}.m4a`, voiceDurationSec: 7 }));
    await assertSucceeds(dm(db, 'm7', { messageType: 'VOICE', mediaUrl: `${R2}/audio/amina/202611/${HEX}.m4a`, voiceDurationSec: 7 }));
    await assertSucceeds(dm(db, 'm8', { messageType: 'PRICE_OFFER', messageText: 'Offered 100', offerPricePi: 100, originalPricePi: 150, offerStatus: 'PENDING', mediaUrl: '' }));
    // a Page chat (the app sends words only there)
    await assertSucceeds(pg(db, 'p1', { messageText: 'Do you have size 42?', mediaUrl: '' }));
    await assertSucceeds(pg(db, 'p2', { messageType: 'IMAGE', mediaUrl: `${R2}/images/amina/202611/${HEX}.jpg?r=1.3333` }));
    // and a message is still taken back the same way
    await assertSucceeds(updateDoc(doc(db, 'conversations/conv_amina_bello/messages/m3'), { deleted: true, messageText: '', mediaUrl: '' }));
  });

  it('CM-2 is refused: an address on another server, somebody else\'s file, a picture inside the message', async () => {
    await seedChats();
    const db = h.stale(env, 'amina');
    const bad = [
      'https://evil.example/track.png', 'http://evil.example/a.jpg',
      `${R2}/images/bello/202611/${HEX}.jpg`, `${R2}/videos/bello/202611/${HEX}.mp4`,
      `r2key:audio/bello/202611/${HEX}.m4a`, `${R2}/audio/bello/202611/${HEX}.m4a`,
      `${R2}/images/amina/202611/${HEX}.jpg?r=0.75&x=https://evil.example`, `r2key:audio/amina/202611/${HEX}.m4a/../../x`,
      `https://evil.example/${R2}/images/amina/202611/${HEX}.jpg`, 'data:image/png;base64,AAAA', `r2key:videos/amina/202611/${HEX}.mp4`,
    ];
    for (let i = 0; i < bad.length; i++) {
      await assertFails(dm(db, `x${i}`, { messageType: 'IMAGE', mediaUrl: bad[i] }));
      await assertFails(pg(db, `y${i}`, { messageType: 'IMAGE', mediaUrl: bad[i] }));
    }
    await assertFails(dm(db, 'x_num', { mediaUrl: 12345 }));
  });
});

describe('reports - only what the app sends, and not any size', () => {
  const targets = {
    'posts/post_1': { authorId: 'owner', content: 'x' },
    'posts/post_1/comments/c1': { postId: 'post_1', authorId: 'owner', content: 'a hurtful comment', parentId: '' },
    'posts/post_1/comments/c2': { postId: 'post_1', authorId: 'owner', content: 'another', parentId: 'c1' },
    'products/prod_1': { sellerId: 'owner', title: 'Phone' },
    'pages/page_1': { ownerId: 'owner', name: 'Shop' },
    'conversations/conv_a_b': { participantIds: ['amina', 'owner'] },
    'pageConversations/pgconv_page_1_amina': { pageId: 'page_1', visitorId: 'amina' },
    'groups/g1': h.groupData('owner'),
  };
  const base = (key, extra) => Object.assign({ postId: key, postAuthorId: 'owner', reporterId: 'amina', reason: 'Spam', contentPreview: 'buy now', createdAt: Date.now() }, extra || {});
  const send = (db, key, data) => setDoc(doc(db, 'reports', `${key}_amina`), data);

  it('R-1 still works: all five reports the app can send, exactly as it sends them', async () => {
    await h.seed(env, targets);
    const db = h.stale(env, 'amina');
    await assertSucceeds(send(db, 'post_1', base('post_1', { reason: 'inappropriate' })));                                                             // reportPost
    await assertSucceeds(send(db, 'product_prod_1', base('product_prod_1', { productId: 'prod_1', reason: 'inappropriate' })));                         // reportProduct
    await assertSucceeds(send(db, 'page_page_1', base('page_page_1', { pageId: 'page_1', reason: 'Pretending to be someone else', contentPreview: 'Shop (@shop)' })));   // reportPage
    await assertSucceeds(send(db, 'dm_conv_a_b_m1', base('dm_conv_a_b_m1', { kind: 'DM_MESSAGE', chatId: 'conv_a_b', targetId: 'm1', reason: 'Harassment or hate' })));   // reportChatMessage
    await assertSucceeds(send(db, 'pgchat_pgconv_page_1_amina_m2', base('pgchat_pgconv_page_1_amina_m2', { kind: 'PAGE_CHAT_MESSAGE', chatId: 'pgconv_page_1_amina', targetId: 'm2' })));
    for (const kind of ['GROUP_POST', 'GROUP_MESSAGE', 'GROUP_COMMENT', 'GROUP_MEMBER', 'GROUP']) {                                                     // GroupService.report
      const key = `grp_g1_${kind}_t1`;
      await assertSucceeds(send(db, key, base(key, { groupId: 'g1', kind, targetId: 't1', parentId: kind === 'GROUP_COMMENT' ? 'p1' : '' })));
    }
  });

  it('R-2 still works: the longest text the app ever sends (it cuts the preview at 200 characters and the reason at 60)', async () => {
    await h.seed(env, targets);
    await assertSucceeds(send(h.stale(env, 'amina'), 'post_1', base('post_1', { contentPreview: '\u{1F600}'.repeat(100), reason: 'R'.repeat(60) })));
  });

  it('R-3 is refused: a report carrying a field the app never sends', async () => {
    await h.seed(env, targets);
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { payload: 'x' })));
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { isResolved: true })));
  });

  it('R-4 is refused: a huge report (it used to be accepted up to Firestore\'s own 1 MB limit, and the admin\'s Reports screen loaded it)', async () => {
    await h.seed(env, targets);
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { contentPreview: 'x'.repeat(200000) })));
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { reason: 'x'.repeat(5000) })));
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { postAuthorId: 'x'.repeat(5000) })));
  });

  it('R-5 is refused: fields of the wrong kind (a list or a map where text belongs)', async () => {
    await h.seed(env, targets);
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { reason: ['a', 'b'] })));
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { contentPreview: { big: 'x' } })));
    await assertFails(send(h.stale(env, 'amina'), 'post_1', base('post_1', { createdAt: 'yesterday' })));
  });

  it('R-7 works: a comment under a post, reported (SalogRepository.reportComment, exactly as it sends it) - and only a comment that is there, named right', async () => {
    await h.seed(env, targets);
    const db = h.stale(env, 'amina');
    const comment = (key, extra) => base(key, Object.assign({ kind: 'POST_COMMENT', parentId: 'post_1', targetId: 'c1', reason: 'Harassment or hate', contentPreview: 'a hurtful comment' }, extra || {}));
    await assertSucceeds(send(db, 'cmt_post_1_c1', comment('cmt_post_1_c1')));
    await assertFails(send(db, 'cmt_post_1_c_gone', comment('cmt_post_1_c_gone', { targetId: 'c_gone' })));            // no such comment
    await assertFails(send(db, 'cmt_post_2_c1', comment('cmt_post_2_c1', { parentId: 'post_2' })));                   // no such post
    await assertFails(send(db, 'cmt_post_1_cX', comment('cmt_post_1_cX')));                                           // key not the post and the comment
    await assertFails(send(db, 'cmt_post_1_', comment('cmt_post_1_', { targetId: '' })));                             // no comment named
    await assertFails(send(db, 'post_1', comment('post_1')));                                                         // a post's key, a comment's kind
    await assertFails(send(db, 'cmt_post_1_c2', comment('cmt_post_1_c2', { targetId: 'c2', extra: 1 })));             // a field the app never sends
    await assertSucceeds(send(db, 'cmt_post_1_c2', comment('cmt_post_1_c2', { targetId: 'c2' })));                    // (a reply is a comment too)
    await assertFails(send(db, 'cmt_post_1_c2', comment('cmt_post_1_c2', { targetId: 'c2' })));                       // and twice is once
  });

  it('R-6 is refused (as before): a report in somebody else\'s name, about something that does not exist, or read back by anyone', async () => {
    await h.seed(env, targets);
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'reports/post_1_amina'), base('post_1')));
    await assertFails(send(h.stale(env, 'amina'), 'post_gone', base('post_gone')));
    await h.seed(env, { 'reports/post_1_amina': base('post_1') });
    await assertFails(getDoc(doc(h.stale(env, 'amina'), 'reports/post_1_amina')));
  });
});

describe('groups - everything the app does still works', () => {
  it('G-1 still works: creating a group (group + roster + the creator\'s own list entry, one batch)', async () => {
    await assertSucceeds(h.appCreateGroup(h.stale(env, 'creator'), 'creator', 'g_new'));
    assert.deepStrictEqual((await h.peek(env, 'groups/g_new/private/roster')).memberIds, ['creator']);
  });

  it('G-2 still works: creating a PRIVATE group with a photo from the creator\'s own upload folder', async () => {
    const avatarUrl = 'https://pub-81475201ec2d4af0a23ab93e7baa6dd4.r2.dev/images/creator/202611/0123456789abcdef0123456789abcdef.jpg';
    await assertSucceeds(h.appCreateGroup(h.stale(env, 'creator'), 'creator', 'g_new', { isPrivate: true, avatarUrl }));
  });

  it('G-3 still works: joining a public group, then leaving it (roster + count + own list entry, one transaction each)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    const db = h.stale(env, 'amina');
    await assertSucceeds(h.appJoin(db, 'g1', 'amina'));
    assert.deepStrictEqual((await h.peek(env, 'groups/g1/private/roster')).memberIds, ['creator', 'bello', 'amina']);
    assert.strictEqual((await h.peek(env, 'groups/g1')).membersCount, 3);
    assert.ok(await h.peek(env, 'users/amina/groupMemberships/g1'));
    await assertSucceeds(h.appLeave(db, 'g1', 'amina'));
    assert.deepStrictEqual((await h.peek(env, 'groups/g1/private/roster')).memberIds, ['creator', 'bello']);
    assert.strictEqual((await h.peek(env, 'groups/g1')).membersCount, 2);
    assert.strictEqual(await h.peek(env, 'users/amina/groupMemberships/g1'), undefined);
  });

  it('G-4 still works: joining a group whose stored count had drifted - the join puts it right', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { group: { membersCount: 40 } }));
    await assertSucceeds(h.appJoin(h.stale(env, 'amina'), 'g1', 'amina'));
    assert.strictEqual((await h.peek(env, 'groups/g1')).membersCount, 3);
  });

  it('G-5 still works: asking to join a private group, and the creator approving (roster + count + the NEW member\'s list entry)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { group: { isPrivate: true } }));
    await assertSucceeds(setDoc(doc(h.stale(env, 'amina'), 'groups/g1/requests/amina'), { userId: 'amina', name: 'Amina Yusuf', avatarUrl: '', createdAt: Date.now() }));
    const creatorDb = h.stale(env, 'creator');
    await assertSucceeds(h.appApprove(creatorDb, 'g1', 'amina'));
    await assertSucceeds(deleteDoc(doc(creatorDb, 'groups/g1/requests/amina')));
    assert.deepStrictEqual((await h.peek(env, 'groups/g1/private/roster')).memberIds, ['creator', 'bello', 'amina']);
    assert.strictEqual((await h.peek(env, 'groups/g1')).membersCount, 3);
    assert.ok(await h.peek(env, 'users/amina/groupMemberships/g1'));
  });

  it('G-6 still works: an ADMIN (not the creator) approving a request', async () => {
    await h.seed(env, Object.assign(h.seededGroup('g1', 'creator', ['bello'], { group: { isPrivate: true }, roster: { adminIds: ['creator', 'bello'] } }),
      { 'groups/g1/requests/amina': { userId: 'amina', name: 'Amina', avatarUrl: '', createdAt: 1 } }));
    await assertSucceeds(h.appApprove(h.stale(env, 'bello'), 'g1', 'amina'));
    assert.deepStrictEqual((await h.peek(env, 'groups/g1/private/roster')).memberIds, ['creator', 'bello', 'amina']);
  });

  it('G-7 still works: the creator removing a member, and removing-and-banning another (roster + count + THEIR list entry)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello', 'amina']));
    const db = h.stale(env, 'creator');
    await assertSucceeds(h.appRemoveMember(db, 'g1', 'bello', false));
    await assertSucceeds(h.appRemoveMember(db, 'g1', 'amina', true));
    const roster = await h.peek(env, 'groups/g1/private/roster');
    assert.deepStrictEqual([roster.memberIds, roster.bannedIds], [['creator'], ['amina']]);
    assert.strictEqual((await h.peek(env, 'groups/g1')).membersCount, 1);
    assert.strictEqual(await h.peek(env, 'users/bello/groupMemberships/g1'), undefined);
    assert.strictEqual(await h.peek(env, 'users/amina/groupMemberships/g1'), undefined);
  });

  it('G-8 still works: an admin removing an ordinary member', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello', 'amina'], { roster: { adminIds: ['creator', 'bello'] } }));
    await assertSucceeds(h.appRemoveMember(h.stale(env, 'bello'), 'g1', 'amina', true));
    assert.deepStrictEqual((await h.peek(env, 'groups/g1/private/roster')).memberIds, ['creator', 'bello']);
  });

  it('G-9 still works: naming and un-naming an admin, and unbanning (creator)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { roster: { bannedIds: ['trudy'] } }));
    const roster = doc(h.stale(env, 'creator'), 'groups/g1/private/roster');
    await assertSucceeds(updateDoc(roster, { adminIds: ['creator', 'bello'] }));
    await assertSucceeds(updateDoc(roster, { adminIds: ['creator'] }));
    await assertSucceeds(updateDoc(roster, { bannedIds: [] }));
  });

  it('G-10 still works: the creator editing the group\'s name, description, category and privacy (GroupService.updateInfo)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertSucceeds(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { name: 'Kano Traders Union', description: 'New', category: 'Business', isPrivate: true }));
  });

  it('G-11 still works: a group whose stored count is wrong can still have its details edited (the count is only checked when it is the thing being changed)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { group: { membersCount: 0 } }));
    await assertSucceeds(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { description: 'Still editable' }));
  });

  it('G-12 still works: deleting your own group; and a member posting in the group chat', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertSucceeds(setDoc(doc(h.stale(env, 'bello'), 'groups/g1/messages/m1'), {
      senderId: 'bello', senderName: 'Bello', senderAvatar: '', text: 'Sannu', mediaUrl: '', createdAt: Date.now(), senderPageId: '', senderPageName: '', senderPageAvatar: '',
    }));
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'creator'), 'groups/g1')));
  });

  it('G-13 still works: a member of a private group reads its roster; in a public group anyone can', async () => {
    await h.seed(env, Object.assign(h.seededGroup('g1', 'creator', ['bello'], { group: { isPrivate: true } }), h.seededGroup('g2', 'creator', [])));
    await assertSucceeds(getDoc(doc(h.stale(env, 'bello'), 'groups/g1/private/roster')));
    await assertSucceeds(getDoc(doc(h.stale(env, 'amina'), 'groups/g2/private/roster')));
    await assertSucceeds(getDoc(doc(h.stale(env, 'bello'), 'users/bello/groupMemberships/g1')));
  });
});

describe('groups - what is now refused', () => {
  it('GX-1 is refused: a group made WITHOUT its roster (the state the server\'s old fallback, and the migration, could be fed through)', async () => {
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'groups/g_bare'), h.groupData('mallory')));
  });

  it('GX-2 is refused: making a group again under the id of a deleted one (its roster is still there - a phone cannot delete a roster)', async () => {
    await h.seed(env, h.seededGroup('g_old', 'creator', ['bello', 'amina']));
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'creator'), 'groups/g_old')));          // the app's own "delete group"
    await assertFails(deleteDoc(doc(h.stale(env, 'creator'), 'groups/g_old/private/roster')));   // ...which cannot take the roster with it
    await assertFails(h.appCreateGroup(h.stale(env, 'mallory'), 'mallory', 'g_old'));
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'groups/g_old'), h.groupData('mallory')));
    // not even by its original creator
    await assertFails(h.appCreateGroup(h.stale(env, 'creator'), 'creator', 'g_old'));
  });

  it('GX-3 is refused: ...and likewise after an ADMIN deleted the group (the server leaves an empty roster behind as the marker)', async () => {
    await h.seed(env, { 'groups/g_admin_deleted/private/roster': { memberIds: [], adminIds: [], bannedIds: [] } });
    await assertFails(h.appCreateGroup(h.stale(env, 'mallory'), 'mallory', 'g_admin_deleted'));
  });

  it('GX-4 is refused: nobody can read a roster left behind by a deleted group', async () => {
    await h.seed(env, { 'groups/g_gone/private/roster': { memberIds: ['amina', 'bello'], adminIds: ['amina'], bannedIds: [] } });
    await assertFails(getDoc(doc(h.stale(env, 'amina'), 'groups/g_gone/private/roster')));
    await assertFails(getDoc(doc(h.stale(env, 'mallory'), 'groups/g_gone/private/roster')));
  });

  it('GX-5 is refused: the creator putting member lists on the PUBLIC group document', async () => {
    await h.seed(env, h.seededGroup('g1', 'mallory', []));
    const ref = doc(h.stale(env, 'mallory'), 'groups/g1');
    await assertFails(updateDoc(ref, { memberIds: ['mallory', 'victim1', 'victim2'] }));
    await assertFails(updateDoc(ref, { adminIds: ['victim1'] }));
    await assertFails(updateDoc(ref, { bannedIds: ['victim1'] }));
  });

  it('GX-6 is refused: an old-layout group still carrying those lists cannot have them changed or removed from a phone either', async () => {
    await h.seed(env, Object.assign(h.seededGroup('g1', 'creator', []), { 'groups/g1': h.groupData('creator', { memberIds: ['creator', 'x'] }) }));
    await assertFails(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { memberIds: ['creator', 'x', 'victim'] }));
    await assertFails(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { memberIds: deleteField() }));
    await assertSucceeds(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { description: 'everything else still editable' }));
  });

  it('GX-7 is refused: setting membersCount to anything but the real number of members - by a stranger, a member, or the creator', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertFails(updateDoc(doc(h.stale(env, 'mallory'), 'groups/g1'), { membersCount: 999999 }));
    await assertFails(updateDoc(doc(h.stale(env, 'mallory'), 'groups/g1'), { membersCount: 0 }));
    await assertFails(updateDoc(doc(h.stale(env, 'bello'), 'groups/g1'), { membersCount: 500 }));
    await assertFails(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { membersCount: 1000000 }));
    await assertFails(updateDoc(doc(h.stale(env, 'creator'), 'groups/g1'), { membersCount: 'many' }));
  });

  it('GX-8 is refused: a join that reports the wrong count', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    const db = h.stale(env, 'amina');
    const b = writeBatch(db);
    b.update(doc(db, 'groups/g1/private/roster'), { memberIds: ['creator', 'bello', 'amina'] });
    b.update(doc(db, 'groups/g1'), { membersCount: 5000 });
    b.set(doc(db, 'users/amina/groupMemberships/g1'), { joinedAt: Date.now() });
    await assertFails(b.commit());
  });

  it('GX-9 is refused: the creator adding people who never asked to join - one, or several at once', async () => {
    await h.seed(env, h.seededGroup('g1', 'mallory', []));
    const db = h.stale(env, 'mallory');
    await assertFails(h.appApprove(db, 'g1', 'victim1'));
    const b = writeBatch(db);
    b.update(doc(db, 'groups/g1/private/roster'), { memberIds: ['mallory', 'victim1', 'victim2', 'victim3'] });
    b.update(doc(db, 'groups/g1'), { membersCount: 4 });
    await assertFails(b.commit());
    await assertFails(updateDoc(doc(db, 'groups/g1/private/roster'), { memberIds: ['mallory', 'victim1'] }));
  });

  it('GX-10 is refused: an admin doing the same', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { roster: { adminIds: ['creator', 'bello'] } }));
    await assertFails(h.appApprove(h.stale(env, 'bello'), 'g1', 'victim1'));
  });

  it('GX-11 is refused: slipping an extra person in alongside one who DID ask', async () => {
    await h.seed(env, Object.assign(h.seededGroup('g1', 'mallory', [], { group: { isPrivate: true } }),
      { 'groups/g1/requests/amina': { userId: 'amina', name: 'Amina', avatarUrl: '', createdAt: 1 } }));
    const db = h.stale(env, 'mallory');
    const b = writeBatch(db);
    b.update(doc(db, 'groups/g1/private/roster'), { memberIds: ['mallory', 'victim1', 'amina'] });
    b.update(doc(db, 'groups/g1'), { membersCount: 3 });
    await assertFails(b.commit());
  });

  it('GX-12 is refused: a banned person cannot be put back by re-adding them (a ban is lifted by unbanning)', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { group: { isPrivate: true }, roster: { bannedIds: ['trudy'] } }));
    await assertFails(setDoc(doc(h.stale(env, 'trudy'), 'groups/g1/requests/trudy'), { userId: 'trudy', name: 'T', avatarUrl: '', createdAt: Date.now() }));
    await assertFails(h.appApprove(h.stale(env, 'creator'), 'g1', 'trudy'));
  });

  it('GX-13 is refused: creating the roster of somebody else\'s group that has none (and naming yourself its only member and admin)', async () => {
    await h.seed(env, { 'groups/g_bare': h.groupData('creator') });
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'groups/g_bare/private/roster'), { memberIds: ['mallory'], adminIds: ['mallory'], bannedIds: [] }));
  });

  it('GX-14 is refused: ...or a roster for a group that does not exist', async () => {
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'groups/g_nowhere/private/roster'), { memberIds: ['mallory'], adminIds: ['mallory'], bannedIds: [] }));
  });

  it('GX-15 still works: the creator of a roster-less group can give it one - holding themselves only', async () => {
    await h.seed(env, { 'groups/g_bare': h.groupData('creator') });
    await assertFails(setDoc(doc(h.stale(env, 'creator'), 'groups/g_bare/private/roster'), { memberIds: ['creator', 'victim'], adminIds: ['creator'], bannedIds: [] }));
    await assertSucceeds(setDoc(doc(h.stale(env, 'creator'), 'groups/g_bare/private/roster'), { memberIds: ['creator'], adminIds: ['creator'], bannedIds: [] }));
  });

  it('GX-16 is refused: a group with a cover image from anywhere but the creator\'s own upload folder, at creation or later', async () => {
    await assertFails(h.appCreateGroup(h.stale(env, 'mallory'), 'mallory', 'g_new', { coverUrl: 'https://evil.example/track.png' }));
    await assertFails(h.appCreateGroup(h.stale(env, 'mallory'), 'mallory', 'g_new2', { coverUrl: 'x'.repeat(100000) }));
    await h.seed(env, h.seededGroup('g1', 'mallory', []));
    await assertFails(updateDoc(doc(h.stale(env, 'mallory'), 'groups/g1'), { coverUrl: 'https://evil.example/track.png' }));
  });

  it('GX-17 is refused (as before): joining a private group without being let in, and a stranger editing a group', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello'], { group: { isPrivate: true } }));
    await assertFails(h.appJoin(h.stale(env, 'mallory'), 'g1', 'mallory'));
    await assertFails(updateDoc(doc(h.stale(env, 'mallory'), 'groups/g1'), { name: 'Hacked group' }));
    await assertFails(getDoc(doc(h.stale(env, 'mallory'), 'groups/g1/private/roster')));
  });
});

describe('users/{uid}/groupMemberships - "the groups I am in" can only say what the roster says', () => {
  it('GM-1 is refused: the admin of ANY group writing their group into somebody else\'s list', async () => {
    await h.seed(env, h.seededGroup('g_evil', 'mallory', []));
    await assertFails(setDoc(doc(h.stale(env, 'mallory'), 'users/victim/groupMemberships/g_evil'), { joinedAt: Date.now() }));
  });

  it('GM-2 is refused: ...including in the same batch as a roster change that is itself refused', async () => {
    await h.seed(env, h.seededGroup('g_evil', 'mallory', []));
    const db = h.stale(env, 'mallory');
    const b = writeBatch(db);
    b.update(doc(db, 'groups/g_evil/private/roster'), { memberIds: ['mallory', 'victim'] });
    b.update(doc(db, 'groups/g_evil'), { membersCount: 2 });
    b.set(doc(db, 'users/victim/groupMemberships/g_evil'), { joinedAt: Date.now() });
    await assertFails(b.commit());
    assert.strictEqual(await h.peek(env, 'users/victim/groupMemberships/g_evil'), undefined);
  });

  it('GM-3 is refused: an entry for a group you are not in, or with anything in it but joinedAt', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'users/amina/groupMemberships/g1'), { joinedAt: Date.now() }));
    await assertFails(setDoc(doc(h.stale(env, 'bello'), 'users/bello/groupMemberships/g1'), { joinedAt: Date.now(), note: 'x'.repeat(50000) }));
    await assertFails(setDoc(doc(h.stale(env, 'bello'), 'users/bello/groupMemberships/g1'), { joinedAt: 'now' }));
  });

  it('GM-4 still works: a real member re-writing their own entry, and removing it', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertSucceeds(setDoc(doc(h.stale(env, 'bello'), 'users/bello/groupMemberships/g1'), { joinedAt: Date.now() }));
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'bello'), 'users/bello/groupMemberships/g1')));
  });

  it('GM-5 is refused: an admin removing the entry of someone who is still a member; and anyone reading another person\'s list', async () => {
    await h.seed(env, h.seededGroup('g1', 'creator', ['bello']));
    await assertFails(deleteDoc(doc(h.stale(env, 'creator'), 'users/bello/groupMemberships/g1')));
    await assertFails(getDoc(doc(h.stale(env, 'creator'), 'users/bello/groupMemberships/g1')));
  });

  it('GM-6 still works: an admin clearing the leftover entry of someone who is no longer in the roster', async () => {
    await h.seed(env, Object.assign(h.seededGroup('g1', 'creator', ['bello']), { 'users/gone/groupMemberships/g1': { joinedAt: 1 } }));
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'creator'), 'users/gone/groupMemberships/g1')));
  });
});

describe('pending_profiles - written by the server; the account only reads and clears its own', () => {
  it('PP-1 is refused: a brand-new account whose e-mail is not verified yet cannot write it (this is why the server now does)', async () => {
    await assertFails(setDoc(doc(h.unverified(env, 'newbie'), 'pending_profiles/newbie'), { fullName: 'New Person', username: 'newbie', createdAt: Date.now() }));
  });

  it('PP-2 still works: once verified, the account reads the document the server saved, and deletes it', async () => {
    await h.seed(env, { 'pending_profiles/newbie': { fullName: 'New Person', username: 'newbie', createdAt: 1 } });
    await assertSucceeds(getDoc(doc(h.stale(env, 'newbie'), 'pending_profiles/newbie')));
    await assertSucceeds(deleteDoc(doc(h.stale(env, 'newbie'), 'pending_profiles/newbie')));
  });

  it('PP-3 is refused: anyone else reading or deleting it', async () => {
    await h.seed(env, { 'pending_profiles/newbie': { fullName: 'New Person', username: 'newbie', createdAt: 1 } });
    await assertFails(getDoc(doc(h.stale(env, 'mallory'), 'pending_profiles/newbie')));
    await assertFails(deleteDoc(doc(h.stale(env, 'mallory'), 'pending_profiles/newbie')));
    await assertFails(getDoc(doc(h.anonymous(env), 'pending_profiles/newbie')));
  });
});

// 29 November 2026. The queries are PageService.teamPageIds / adminPageIds, as the app makes them.
describe('pages/{id}/team/roster - "which pages am I on the team of?" (a query across every page)', () => {
  const rosters = {
    'pages/pg1': { ownerId: 'owner', name: 'Shop' }, 'pages/pg1/team/roster': { adminIds: ['amina'], editorIds: ['bello'] },
    'pages/pg2': { ownerId: 'owner2', name: 'Cafe' }, 'pages/pg2/team/roster': { adminIds: ['chidi'], editorIds: ['amina'] },
    'pages/pg3': { ownerId: 'owner3', name: 'Farm' }, 'pages/pg3/team/roster': { adminIds: ['chidi'], editorIds: [] },
  };
  const ask = (db, field, uid) => getDocs(query(collectionGroup(db, 'team'), where(field, 'array-contains', uid), limit(200)));
  const pagesOf = (snap) => snap.docs.map((d) => d.ref.parent.parent.id).sort();

  it('TQ-1 still works: an admin and an editor each find the pages they are on - and only those', async () => {
    await h.seed(env, rosters);
    const amina = h.stale(env, 'amina');
    assert.deepStrictEqual(pagesOf(await assertSucceeds(ask(amina, 'adminIds', 'amina'))), ['pg1']);
    assert.deepStrictEqual(pagesOf(await assertSucceeds(ask(amina, 'editorIds', 'amina'))), ['pg2']);
    assert.deepStrictEqual(pagesOf(await assertSucceeds(ask(h.stale(env, 'bello'), 'editorIds', 'bello'))), ['pg1']);
    // someone on no team: allowed to ask, and told none
    assert.deepStrictEqual(pagesOf(await assertSucceeds(ask(h.stale(env, 'dayo'), 'adminIds', 'dayo'))), []);
    // one roster by its path, as before
    await assertSucceeds(getDoc(doc(amina, 'pages/pg1/team/roster')));
  });

  it('TQ-2 is refused: asking about someone else, asking for every roster, not signed in, an unverified e-mail', async () => {
    await h.seed(env, rosters);
    const mallory = h.stale(env, 'mallory');
    await assertFails(ask(mallory, 'adminIds', 'amina'));
    await assertFails(ask(mallory, 'editorIds', 'bello'));
    await assertFails(getDocs(query(collectionGroup(mallory, 'team'), limit(200))));
    await assertFails(getDocs(query(collectionGroup(h.stale(env, 'amina'), 'team'), limit(200))), 'not even someone on a team may list them all');
    await assertFails(ask(h.anonymous(env), 'adminIds', 'amina'));
    await assertFails(ask(h.unverified(env, 'amina'), 'adminIds', 'amina'));
    await assertFails(getDoc(doc(mallory, 'pages/pg1/team/roster')));
    // and nothing may be written there through it
    await assertFails(setDoc(doc(h.stale(env, 'amina'), 'pages/pg1/team/roster'), { adminIds: ['amina', 'mallory'], editorIds: [] }));
    await assertFails(setDoc(doc(mallory, 'pages/pg9/team/roster'), { adminIds: ['mallory'], editorIds: [] }));
  });
});

// 29 November 2026. The app's live lists ask for the most recently active chats, not all of them
// (FirestoreChatManager.startListeningToConversations, SalogRepository.listenToPageThreads). The
// queries are copied from there; the rules were not changed for them - this is that they still pass.
describe('the chat lists - the most recently active ones', () => {
  const chats = {
    'conversations/c1': { participantIds: ['amina', 'bello'], lastMessageTimestamp: 100 },
    'conversations/c2': { participantIds: ['amina', 'chidi'], lastMessageTimestamp: 300 },
    'conversations/c3': { participantIds: ['bello', 'chidi'], lastMessageTimestamp: 200 },
    'pages/page_1': { ownerId: 'owner', name: 'Shop' },
    'pageConversations/pgconv_page_1_amina': { pageId: 'page_1', visitorId: 'amina', lastMessageTimestamp: 50 },
    'pageConversations/pgconv_page_1_bello': { pageId: 'page_1', visitorId: 'bello', lastMessageTimestamp: 70 },
  };
  const newest = (db, col, field, op, value) => getDocs(query(collection(db, col), where(field, op, value), orderBy('lastMessageTimestamp', 'desc'), limit(300)));
  const idsOf = (snap) => snap.docs.map((d) => d.id);

  it('CL-1 still works: my chats, newest first; a Page\'s inbox for its owner; my own threads with Pages', async () => {
    await h.seed(env, chats);
    const amina = h.stale(env, 'amina');
    assert.deepStrictEqual(idsOf(await assertSucceeds(newest(amina, 'conversations', 'participantIds', 'array-contains', 'amina'))), ['c2', 'c1']);
    assert.deepStrictEqual(idsOf(await assertSucceeds(newest(h.stale(env, 'owner'), 'pageConversations', 'pageId', '==', 'page_1'))), ['pgconv_page_1_bello', 'pgconv_page_1_amina']);
    assert.deepStrictEqual(idsOf(await assertSucceeds(newest(amina, 'pageConversations', 'visitorId', '==', 'amina'))), ['pgconv_page_1_amina']);
  });

  it('CL-2 is refused: someone else\'s chats, a Page\'s inbox for a stranger, someone else\'s threads with Pages', async () => {
    await h.seed(env, chats);
    const mallory = h.stale(env, 'mallory');
    await assertFails(newest(mallory, 'conversations', 'participantIds', 'array-contains', 'amina'));
    await assertFails(newest(mallory, 'pageConversations', 'pageId', '==', 'page_1'));
    await assertFails(newest(mallory, 'pageConversations', 'visitorId', '==', 'amina'));
    await assertFails(newest(h.anonymous(env), 'conversations', 'participantIds', 'array-contains', 'amina'));
  });
});

describe('the server-only places stay closed to every client', () => {
  it('SO-1 is refused: user_moderation and admin_private (where the admin-only details now live) - read or write, by anyone, an admin\'s own phone included', async () => {
    await h.seed(env, { 'user_moderation/bello': { bannedReason: 'private', bannedBy: 'admin1' }, 'admin_private/app_controls': { blocked_ips_text: '203.0.113.9' } });
    for (const db of [h.anonymous(env), h.stale(env, 'bello'), h.fresh(env, 'boss', { admin: true })]) {
      await assertFails(getDoc(doc(db, 'user_moderation/bello')));
      await assertFails(getDoc(doc(db, 'admin_private/app_controls')));
      await assertFails(setDoc(doc(db, 'user_moderation/bello'), { bannedReason: '' }));
      await assertFails(setDoc(doc(db, 'admin_private/app_controls'), { blocked_ips_text: '' }));
    }
  });

  it('SO-2 is refused (as before): usernames, verifications, payout secrets and support tickets', async () => {
    const db = h.fresh(env, 'mallory');
    await assertFails(setDoc(doc(db, 'usernames/salog'), { uid: 'mallory' }));
    await assertFails(getDoc(doc(db, 'verifications/u_mallory')));
    await assertFails(getDoc(doc(db, 'payout_secrets/x')));
    await assertFails(getDoc(doc(db, 'support_tickets/x')));
  });

  // 10 December 2026. The company's own shop (functions/store.js) is read and written through the
  // server alone: no rule names its three collections, so the rule that refuses everything else applies.
  it('SO-3b: the shop\'s catalogue for the phones is read by an account with a verified e-mail, and by nobody else', async () => {
    await h.seed(env, { 'store_public/goods': { parts: 1, count: 1, at: 1 }, 'store_public/goods_0': { json: '[]', at: 1 }, 'store_public/config': { json: '{}', at: 1 } });
    await assertSucceeds(getDoc(doc(h.fresh(env, 'amina'), 'store_public/goods')));
    await assertSucceeds(getDocs(collection(h.fresh(env, 'amina'), 'store_public')));
    await assertFails(getDoc(doc(h.anonymous(env), 'store_public/goods')));
    await assertFails(getDocs(collection(h.anonymous(env), 'store_public')));
    // (signed in an hour ago is still signed in: reading the goods asks for no fresh sign-in)
    await assertSucceeds(getDoc(doc(h.stale(env, 'amina'), 'store_public/config')));
    // an account whose e-mail address is not verified yet reads nothing - as with everything else it could not use
    await assertFails(getDoc(doc(h.unverified(env, 'amina'), 'store_public/config')));
    await assertFails(getDocs(collection(h.unverified(env, 'amina'), 'store_public')));
  });

  it('SO-3 is refused: the company shop\'s goods, orders and settings - read or write, by anyone, the buyer of the order and an admin\'s phone included', async () => {
    await h.seed(env, {
      'store_products/p1': { title: 'Phone', priceKobo: 5000000, stock: 5, active: true },
      'store_orders/STO-1': { buyerId: 'amina', status: 'AWAITING_PAYMENT', totalKobo: 5000000 },
      'store_settings/main': { open: true, gigl: { enabled: true, sellerUid: 'company' } },
      'store_buyers/amina': { shopName: 'Bello Stores', creditState: 'REQUESTED', creditLimitKobo: 0, owedKobo: 5000000 },
      'store_payments/STO-1-Rabcdef12': { orderId: 'STO-1', buyerId: 'amina', amountKobo: 100, appliedKobo: 100, open: false },
      // where a buyer's phone is reached with notices: nobody's to read (it is how a stranger's phone would be written to)
      'store_device_tokens/abc123': { uid: 'amina', token: 'a-phone-token', lang: 'ha' },
      // who at the company is told of new orders: only the server writes it, and only for an admin
      'store_alerts/boss': { at: 1 },
    });
    for (const db of [h.anonymous(env), h.stale(env, 'amina'), h.fresh(env, 'amina'), h.fresh(env, 'boss', { admin: true })]) {
      for (const path of ['store_products/p1', 'store_orders/STO-1', 'store_settings/main', 'store_buyers/amina', 'store_payments/STO-1-Rabcdef12', 'store_device_tokens/abc123']) await assertFails(getDoc(doc(db, path)));
      await assertFails(setDoc(doc(db, 'store_device_tokens/mine'), { uid: 'amina', token: 'another-phone', lang: 'en' }));
      await assertFails(getDoc(doc(db, 'store_alerts/boss')));
      // the run of invoice and receipt numbers: a client that could write it could make two invoices share a number
      await assertFails(getDoc(doc(db, 'store_counters/documents')));
      await assertFails(setDoc(doc(db, 'store_counters/documents'), { invoice: 1, receipt: 1 }));
      // a customer of the shop alone, and the phone number that holds their record: the server's alone - nobody writes themselves credit or takes a number
      await assertFails(getDoc(doc(db, 'store_buyers/SHOP-0123456789ABCDEF0123')));
      await assertFails(setDoc(doc(db, 'store_buyers/SHOP-0123456789ABCDEF0123'), { offline: true, creditState: 'APPROVED', creditLimitKobo: 100000000 }));
      await assertFails(getDoc(doc(db, 'store_shop_phones/08031234567')));
      await assertFails(setDoc(doc(db, 'store_shop_phones/08031234567'), { uid: 'amina' }));
      // a closed till: what a member of staff counted at the end of the day - the server's alone
      await assertFails(getDoc(doc(db, 'store_tills/2026-12-16_amina')));
      await assertFails(setDoc(doc(db, 'store_tills/2026-12-16_amina'), { counted: {} }));
      // the keys of checkouts already pressed - the server's alone
      await assertFails(getDoc(doc(db, 'store_checkout_keys/abc')));
      await assertFails(setDoc(doc(db, 'store_checkout_keys/abc'), { orderId: 'STO-X' }));
      // a request to return goods is made, answered and paid back by the server alone - a buyer cannot write themselves a refund
      await assertFails(getDoc(doc(db, 'store_returns/RET-ABC123-0A1B2C3D')));
      await assertFails(setDoc(doc(db, 'store_returns/RET-ABC123-0A1B2C3D'), { status: 'REFUNDED', refundKobo: 5000000 }));
      // who is on the company's staff, and as what, is the owner's to say through the server - nobody makes themselves a manager
      await assertFails(getDoc(doc(db, 'store_staff/amina')));
      await assertFails(setDoc(doc(db, 'store_staff/amina'), { role: 'MANAGER', active: true }));
      // THE CATALOGUE THE PHONES READ (store_public): nobody writes it - not its reader, not an admin's phone
      await assertFails(setDoc(doc(db, 'store_public/goods_0'), { json: '[{"id":"p1","priceKobo":1}]' }));
      await assertFails(setDoc(doc(db, 'store_public/config'), { json: '{}' }));
      await assertFails(deleteDoc(doc(db, 'store_public/goods')));
      // the company's books - what its goods cost, who it buys from, what it spends and is lent - are no client's to read or write
      for (const path of ['store_stock_moves/m1', 'store_suppliers/SUP-A', 'store_purchases/PUR-A', 'store_expenses/EXP-A', 'store_funds/FND-A', 'store_purchase_orders/POR-A', 'store_coupons/JAN10', 'store_coupon_uses/STO-A', 'store_bank_seen/k1', 'store_tickets/TKT-000001', 'store_ticket_messages/TKT-000001-0', 'store_notices/N1', 'store_chargebacks/624', 'store_periods/2026-11', 'store_ops/state', 'store_buyers_gone/amina', 'store_evidence_moves/m1']) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { amountKobo: 1 }));
      }
      await assertFails(setDoc(doc(db, 'store_alerts/amina'), { at: 1 }));   // a buyer cannot sign themselves up to hear of everyone's orders
      // nor a payment written by the one who would like to have made it
      await assertFails(setDoc(doc(db, 'store_payments/STO-1-R00000001'), { orderId: 'STO-1', buyerId: 'amina', by: 'ADMIN', amountKobo: 5000000, appliedKobo: 5000000, open: false }));
      await assertFails(updateDoc(doc(db, 'store_orders/STO-1'), { creditPaidKobo: 5000000 }));
      // a trader's own record included: giving oneself credit, a bigger limit, or a debt of nothing
      await assertFails(updateDoc(doc(db, 'store_buyers/amina'), { creditState: 'APPROVED' }));
      await assertFails(updateDoc(doc(db, 'store_buyers/amina'), { creditLimitKobo: 999999999 }));
      await assertFails(updateDoc(doc(db, 'store_buyers/amina'), { owedKobo: 0 }));
      await assertFails(setDoc(doc(db, 'store_buyers/musa'), { creditState: 'APPROVED', creditLimitKobo: 999999999, creditTermDays: 90, owedKobo: 0 }));
      await assertFails(updateDoc(doc(db, 'store_orders/STO-1'), { creditState: 'SETTLED' }));
      await assertFails(getDocs(query(collection(db, 'store_orders'), where('buyerId', '==', 'amina'), limit(10))));
      await assertFails(getDocs(query(collection(db, 'store_products'), limit(10))));
      // the things someone would try: a cheaper price, more stock, a paid order
      await assertFails(updateDoc(doc(db, 'store_products/p1'), { priceKobo: 1 }));
      await assertFails(updateDoc(doc(db, 'store_products/p1'), { stock: 999 }));
      await assertFails(updateDoc(doc(db, 'store_orders/STO-1'), { status: 'PAID' }));
      await assertFails(setDoc(doc(db, 'store_orders/STO-2'), { buyerId: 'amina', status: 'PAID', totalKobo: 1 }));
      await assertFails(setDoc(doc(db, 'store_settings/main'), { open: false }));
      await assertFails(deleteDoc(doc(db, 'store_products/p1')));
    }
  });
});
