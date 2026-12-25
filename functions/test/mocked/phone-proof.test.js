// A NUMBER PROVEN ONE'S OWN THROUGH WHATSAPP, WITH NO SMS (25 December 2026): functions/phoneCheck.js, and
// onPhoneProofMessage() taken out of the real functions/index.js and run against the in-memory Firestore.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const phoneCheck = require('../../phoneCheck');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
const { makeMockFirestore } = require('../support/mockFirestore');

const NUMBER = '08031234567', E164 = '+2348031234567', WA = '2348031234567';
function build(seed, users) {
  const src = readIndexSource();
  const mobileSrc = extractBetween(src, 'function mobileNumber(v) {', '\nconst signupLimit', INDEX_JS_PATH);
  const proofSrc = extractBetween(src, 'async function onPhoneProofMessage(code, from) {', "\n// THE SHOP'S OWN PAYSTACK ACCOUNT'S NOTICES", INDEX_JS_PATH);
  const db = makeMockFirestore(seed);
  const notes = [];
  const getAuth = () => ({ getUser: async (uid) => { if (!(uid in (users || {}))) throw new Error('no user'); return users[uid]; } });
  const run = new Function('db', 'phoneCheck', 'getAuth', 'notifySocial', 'nowMs', 'PHONE_LOGIN_FRESH_MS',
    `${mobileSrc}\n${proofSrc}\nreturn onPhoneProofMessage;`)(db, phoneCheck, getAuth, (uid, title) => notes.push([uid, title]), () => Date.now(), 180 * 24 * 3600 * 1000);
  const peek = (p) => db._store.get(p);
  return { db, run, peek, notes };
}
const waiting = (o) => Object.assign({ state: 'waiting', at: Date.now(), exp: Date.now() + 600000 }, o);

describe('a number proven through WhatsApp', () => {
  it('PP-1: the forms of a number, and the code in a message', () => {
    assert.deepStrictEqual([phoneCheck.e164Of(NUMBER), phoneCheck.e164Of('+447700900123'), phoneCheck.e164Of('12345'), phoneCheck.e164Of('')], [E164, '+447700900123', '', '']);
    assert.strictEqual(phoneCheck.waIdOf(E164), WA);
    for (const [text, code] of [['Salog: 042917 - ina tabbatar da lambata', '042917'], ['code 123456.', '123456'], ['1234567', ''], ['12345', ''], ['', ''], ['a 123456 b 654321', '123456']]) assert.strictEqual(phoneCheck.codeIn(text), code, text);
    assert.match(phoneCheck.newCode(), /^\d{6}$/);
  });
  it('PP-2: only a notice signed with the app secret is believed - never with none', () => {
    const raw = Buffer.from('{"object":"whatsapp_business_account"}');
    const sig = 'sha256=' + crypto.createHmac('sha256', 'the-secret').update(raw).digest('hex');
    assert.strictEqual(phoneCheck.signedByMeta(raw, sig, 'the-secret'), true);
    assert.strictEqual(phoneCheck.signedByMeta(raw, sig, 'another'), false);
    assert.strictEqual(phoneCheck.signedByMeta(raw, sig, ''), false);
    assert.strictEqual(phoneCheck.signedByMeta(raw, '', 'the-secret'), false);
    assert.strictEqual(phoneCheck.signedByMeta(Buffer.from('{"object":"x"}'), sig, 'the-secret'), false);
  });
  it('PP-3: the text messages in a notice, with who sent them', () => {
    const got = phoneCheck.textsIn({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '111' }, messages: [
      { from: WA, id: 'wamid.1', type: 'text', text: { body: 'Salog: 042917' } }, { from: WA, type: 'image', image: {} }] } }] }] });
    assert.deepStrictEqual(got, [{ from: WA, text: 'Salog: 042917', id: 'wamid.1', to: '111' }]);
    assert.deepStrictEqual(phoneCheck.textsIn(null), []);
  });
  it('PP-4: a code sent from its own number proves the number, and it is now this account\'s', async () => {
    const t = build({ 'users/amina/private/profile': { phone: NUMBER }, 'phone_checks/123456': waiting({ kind: 'verify', uid: 'amina', wa: WA }) });
    await t.run('123456', WA);
    assert.strictEqual(t.peek('users/amina/private/profile').phoneVerified, true);
    assert.strictEqual(t.peek(`phone_owners/${E164}`).uid, 'amina');
    assert.strictEqual(t.peek('phone_checks/123456').state, 'done');
  });
  it('PP-5: the same code sent from another number proves nothing, and the app is told', async () => {
    const t = build({ 'users/amina/private/profile': { phone: NUMBER }, 'phone_checks/123456': waiting({ kind: 'verify', uid: 'amina', wa: WA }) });
    await t.run('123456', '2348099999999');
    assert.notStrictEqual(t.peek('users/amina/private/profile').phoneVerified, true);
    assert.strictEqual(t.peek(`phone_owners/${E164}`), undefined);
    assert.strictEqual(t.peek('phone_checks/123456').state, 'other_number');
  });
  it('PP-6: one number, one account: proven here, it is no longer proven on the account that had it, which is told', async () => {
    const t = build({ 'users/amina/private/profile': { phone: NUMBER }, 'phone_checks/123456': waiting({ kind: 'verify', uid: 'amina', wa: WA }),
      'users/bello/private/profile': { phone: NUMBER, phoneVerified: true }, [`phone_owners/${E164}`]: { uid: 'bello', provenAt: Date.now() - 1000 } });
    await t.run('123456', WA);
    assert.strictEqual(t.peek(`phone_owners/${E164}`).uid, 'amina');
    assert.strictEqual(t.peek('users/bello/private/profile').phoneVerified, false);
    assert.deepStrictEqual(t.notes.map((n) => n[0]), ['bello']);
  });
  it('PP-7: a code for a number the account no longer has, an old code, or one already used proves nothing', async () => {
    const t = build({ 'users/amina/private/profile': { phone: '08035555555' }, 'phone_checks/123456': waiting({ kind: 'verify', uid: 'amina', wa: WA }),
      'phone_checks/222222': waiting({ kind: 'verify', uid: 'amina', wa: WA, exp: Date.now() - 1 }), 'phone_checks/333333': waiting({ kind: 'verify', uid: 'amina', wa: WA, state: 'done' }) });
    await t.run('123456', WA); await t.run('222222', WA); await t.run('333333', WA); await t.run('999999', WA);
    assert.strictEqual(t.peek('phone_checks/123456').state, 'changed');
    assert.strictEqual(t.peek('phone_checks/222222').state, 'waiting');
    assert.strictEqual(t.peek(`phone_owners/${E164}`), undefined);
    assert.notStrictEqual(t.peek('users/amina/private/profile').phoneVerified, true);
  });
  it('PP-8: signing in: only a number proven on an account within 180 days, of an account that is open and verified', async () => {
    const check = () => waiting({ kind: 'login', wa: WA, ticket: phoneCheck.hashOf('t'.repeat(30)) });
    const cases = [
      [{ [`phone_owners/${E164}`]: { uid: 'amina', provenAt: Date.now() - 1000 } }, { amina: { emailVerified: true, disabled: false } }, 'approved'],
      [{}, {}, 'no_account'],
      [{ [`phone_owners/${E164}`]: { uid: 'amina', provenAt: Date.now() - 200 * 24 * 3600 * 1000 } }, { amina: { emailVerified: true } }, 'stale'],
      [{ [`phone_owners/${E164}`]: { uid: 'amina', provenAt: Date.now() } }, { amina: { emailVerified: true, disabled: true } }, 'blocked'],
      [{ [`phone_owners/${E164}`]: { uid: 'amina', provenAt: Date.now() } }, { amina: { emailVerified: false } }, 'email_unverified'],
    ];
    for (const [seed, users, state] of cases) {
      const t = build(Object.assign({ 'phone_checks/123456': check() }, seed), users);
      await t.run('123456', WA);
      assert.strictEqual(t.peek('phone_checks/123456').state, state, state);
      assert.strictEqual(t.peek('phone_checks/123456').uid, state === 'approved' ? 'amina' : undefined, state);
    }
    const t = build({ 'phone_checks/123456': check(), [`phone_owners/${E164}`]: { uid: 'amina', provenAt: Date.now() } }, { amina: { emailVerified: true } });
    await t.run('123456', '2348099999999');
    assert.strictEqual(t.peek('phone_checks/123456').state, 'other_number');
  });
  it('PP-9: the notices are taken as bytes, before express.json, and believed only once their signature is checked', () => {
    const src = readIndexSource();
    const hook = src.indexOf("app.post('/api/whatsapp/webhook', express.raw(");
    assert.ok(hook > 0 && hook < src.indexOf('app.use(express.json('), 'the WhatsApp webhook must come before express.json');
    const body = src.slice(hook, src.indexOf('\n});', hook));
    assert.ok(body.indexOf('signedByMeta(req.body') > 0 && body.indexOf('signedByMeta(req.body') < body.indexOf('JSON.parse('), 'signature first');
  });
});
