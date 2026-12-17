'use strict';
// Who is the shop's owner (index.js: STORE_OWNER_EMAILS, isStoreOwner, storeStaffAuth). Every admin of Salog is, unless
// the list names the shop's owners: then an admin of Salog who is not on it is, in the shop, only what its staff list says.
// The lines are read out of index.js and run against stand-ins for auth() and the shop.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
function gate(env, roles = {}) {
  const from = src.indexOf('const STORE_OWNER_EMAILS'), fnAt = src.indexOf('async function storeStaffAuth', from);
  const end = src.indexOf('\n}\n', fnAt) + 2;
  assert.ok(from > 0 && fnAt > from && end > fnAt, 'the lines are in index.js');
  const code = src.slice(from, end);
  const fn = new Function('process', 'console', 'auth', 'store', 'fail', code + '; return { isStoreOwner, storeStaffAuth };');
  const who = { current: null };
  const auth = async (req, res, next) => { Object.assign(req, who.current); await next(); };
  const store = { staffRole: async (uid) => roles[uid] || '' };
  const fail = (res, code) => { res.code = code; };
  const g = fn({ env }, { log: () => {} }, auth, store, fail);
  const ask = async (person) => { who.current = person; const req = {}, res = {}; let went = false; await g.storeStaffAuth(req, res, () => { went = true; }); return { went, role: req.storeRole || '', isAdmin: req.isAdmin, code: res.code }; };
  return Object.assign(g, { ask });
}
const admin = (email, verified = true) => ({ uid: 'u_' + email.split('@')[0], isAdmin: true, claims: { email, email_verified: verified } });

describe('the shop\'s owners', () => {
  it('OWN-1: with no list, every admin of Salog is the shop\'s owner, as before', async () => {
    const g = gate({});
    assert.deepStrictEqual(await g.ask(admin('mod@salog.ng')), { went: true, role: 'OWNER', isAdmin: true, code: undefined });
  });
  it('OWN-2: with a list, only those named (verified) are owners; another admin of Salog is only what the staff list says', async () => {
    const g = gate({ STORE_OWNER_EMAILS: ' Boss@Salog.ng , other@salog.ng' }, { u_manager: 'MANAGER' });
    assert.strictEqual((await g.ask(admin('boss@salog.ng'))).role, 'OWNER');
    assert.deepStrictEqual(await g.ask(admin('mod@salog.ng')), { went: false, role: '', isAdmin: false, code: 403 }, 'not staff: kept out');
    assert.deepStrictEqual(await g.ask(admin('manager@salog.ng')), { went: true, role: 'MANAGER', isAdmin: false, code: undefined }, 'staff: their role, not the owner\'s');
    assert.strictEqual((await g.ask(admin('boss@salog.ng', false))).role, '', 'an address not verified is not an owner');
    assert.strictEqual(g.isStoreOwner({ isAdmin: false, claims: { email: 'boss@salog.ng', email_verified: true } }), false, 'and never someone who is no admin');
  });
});
