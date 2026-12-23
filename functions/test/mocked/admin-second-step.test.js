'use strict';
// SIGNING IN TO THE ADMIN PAGE WITH A SECOND STEP (functions/admin.html). An account with an authenticator (set up from
// the shop's admin page, which offers it) is not let in by its password alone: Firebase answers "a second factor is
// required". Until 23 December 2026 admin.html told such an account its password was wrong - the owner could not open
// the marketplace's admin page at all once the shop's second step was on. The page's own sign-in code, run here with
// stand-ins for the page and for Firebase:
//   STEP-1  the code is asked for, and the sign-in is completed with it (Firebase checks it)
//   STEP-2  a code that is not six digits is not sent; going back sends nothing; a code Firebase refuses is said so
//   STEP-3  an account without a second step, and a wrong password, are as before
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readAdminHtmlSource, extractBetween, ADMIN_HTML_PATH } = require('../support/extractSource');

const CODE = extractBetween(readAdminHtmlSource(), 'function askCode(){', "\n$('pw').onkeydown", ADMIN_HTML_PATH);

// a page small enough to hold the sign-in: elements are plain objects, as el() makes them
function page({ signIn }) {
  const ids = { em: { value: ' boss@example.com ' }, pw: { value: 'secret' }, go: { disabled: false }, lmsg: {} };
  const said = [], opened = [];
  const el = (tag, props, ...kids) => {
    const e = { tag, kids: kids.flat().filter((k) => k != null && k !== false), value: '', removed: false, remove() { this.removed = true; }, focus() {} };
    Object.assign(e, props || {});
    return e;
  };
  const find = (n, pred) => { if (!n || typeof n !== 'object') return null; if (pred(n)) return n; for (const k of n.kids || []) { const f = find(k, pred); if (f) return f; } return null; };
  const sheet = () => opened.filter((s) => !s.removed)[0];
  const button = (label) => find(sheet(), (n) => n.tag === 'button' && n.kids.includes(label));
  const input = () => find(sheet(), (n) => n.tag === 'input');
  const resolved = [];
  const firebase = { auth: { TotpMultiFactorGenerator: { assertionForSignIn: (uid, code) => ({ uid, code }) } } };
  const auth = { signInWithEmailAndPassword: (em, pw) => signIn(em, pw, resolved) };
  const run = new Function('$', 'el', 'say', 'auth', 'firebase', 'document', CODE);
  run((id) => ids[id], el, (id, text, cls) => said.push([text, cls || '']), auth, firebase, { body: { append: (s) => opened.push(s) } });
  return { ids, said, sheet, button, input, resolved };
}
const mfaError = (resolved, refuse) => {
  const e = new Error('second factor required');
  e.code = 'auth/multi-factor-auth-required';
  e.resolver = { hints: [{ factorId: 'phone', uid: 'phone1' }, { factorId: 'totp', uid: 'totp1' }],
    resolveSignIn: async (assertion) => { if (refuse) { const x = new Error('bad code'); x.code = 'auth/invalid-verification-code'; throw x; } resolved.push(assertion); } };
  return e;
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('admin.html: signing in with a second step', () => {
  it('STEP-1: the code is asked for, and the sign-in is completed with it', async () => {
    const p = page({ signIn: async (em, pw, resolved) => { assert.deepStrictEqual([em, pw], ['boss@example.com', 'secret']); throw mfaError(resolved); } });
    const done = p.ids.go.onclick();
    await tick();
    assert.ok(p.sheet(), 'the code is asked for');
    assert.strictEqual(p.ids.go.disabled, true, 'sign in waits meanwhile');
    p.input().value = '123 456';
    p.button('Continue').onclick();
    await done;
    assert.deepStrictEqual(p.resolved, [{ uid: 'totp1', code: '123456' }], 'completed with the authenticator\'s code (spaces dropped)');
    assert.strictEqual(p.ids.pw.value, '', 'the password does not stay in the field');
    assert.strictEqual(p.ids.go.disabled, false);
    assert.deepStrictEqual(p.said.at(-1), ['', '']);
    assert.ok(!p.sheet(), 'the question is closed');
  });

  it('STEP-2: not six digits is not sent; going back sends nothing; a refused code is said so', async () => {
    let p = page({ signIn: async (em, pw, resolved) => { throw mfaError(resolved); } });
    let done = p.ids.go.onclick();
    await tick();
    p.input().value = '12345';
    p.button('Continue').onclick();
    assert.ok(p.sheet(), 'still asked');
    assert.ok(JSON.stringify(p.sheet()).includes('Write the six digits.'));
    p.button('Cancel').onclick();
    await done;
    assert.deepStrictEqual(p.resolved, []);
    assert.deepStrictEqual(p.said.at(-1), ['', ''], 'going back is no error');
    p = page({ signIn: async (em, pw, resolved) => { throw mfaError(resolved, true); } });
    done = p.ids.go.onclick();
    await tick();
    p.input().value = '000000';
    p.button('Continue').onclick();
    await done;
    assert.deepStrictEqual(p.said.at(-1), ['That code did not work. Try again with a new one.', 'err']);
    assert.strictEqual(p.ids.go.disabled, false);
  });

  it('STEP-3: no second step, and a wrong password, as before', async () => {
    let p = page({ signIn: async () => ({ user: {} }) });
    await p.ids.go.onclick();
    assert.ok(!p.sheet(), 'nothing asked');
    assert.strictEqual(p.ids.pw.value, '');
    p = page({ signIn: async () => { const e = new Error('wrong'); e.code = 'auth/invalid-credential'; throw e; } });
    await p.ids.go.onclick();
    assert.ok(!p.sheet());
    assert.deepStrictEqual(p.said.at(-1), ['Sign-in failed. Check your email and password.', 'err']);
  });
});
