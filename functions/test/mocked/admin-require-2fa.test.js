'use strict';
// THE SECOND STEP FOR THE ADMIN PAGE, required by the server (Render environment: ADMIN_REQUIRE_2FA=1; index.js,
// adminAuth). The real server, loaded whole (test/support/wholeServer.js):
//   2FA-1  not set: every administrator is let in as before
//   2FA-2  set: no admin route - looking or changing - answers an administrator whose sign-in did not pass a second
//          step; one whose sign-in did is let in; someone who is no administrator is refused as before
//   2FA-3  the shop's admin routes keep their own owner's switch (require2fa) and are not touched by this one
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { load, call } = require('../support/wholeServer');

const SEED = { 'users/amina': { username: 'amina' } };
const SHOP = /\/api\/admin\/store\//;
const quietly = async (fn) => {
  const q = [console.log, console.error, console.warn, console.info];
  console.log = console.error = console.warn = console.info = () => {};
  try { return await fn(); } finally { [console.log, console.error, console.warn, console.info] = q; }
};
const loadWith = (value) => {
  if (value === undefined) delete process.env.ADMIN_REQUIRE_2FA; else process.env.ADMIN_REQUIRE_2FA = value;
  try { return load(SEED); } finally { delete process.env.ADMIN_REQUIRE_2FA; }
};
const SAID = 'This needs your second step: sign out, then sign in again with the code from your authenticator app.';

describe('ADMIN_REQUIRE_2FA', () => {
  it('2FA-1: not set - every administrator is let in as before', async () => {
    const w = loadWith(undefined);
    await quietly(async () => {
      assert.strictEqual((await call(w, 'GET /api/admin/overview', { uid: 'boss' })).status, 200);
      assert.strictEqual((await call(w, 'GET /api/admin/logs', { uid: 'boss' })).status, 200);
      assert.strictEqual((await call(w, 'GET /api/admin/overview', { uid: 'amina' })).status, 403);
    });
  });

  it('2FA-2: set - no admin route answers a sign-in without the second step; one with it is let in', async () => {
    for (const on of ['1', 'true', 'on']) {
      const w = loadWith(on);
      const keys = Object.keys(w.routes).filter((k) => k.split(' ')[1].startsWith('/api/admin/') && !SHOP.test(k));
      assert.ok(keys.length >= 60, `only ${keys.length} admin routes`);
      const leaks = [];
      await quietly(async () => {
        for (const key of keys) {
          const params = Object.fromEntries([...key.matchAll(/:(\w+)/g)].map((m) => [m[1], 'x1']));
          const r = await call(w, key, { uid: 'boss', params, body: {} });
          if (!(r.status === 403 && r.body && r.body.error === SAID)) leaks.push(`${key} -> ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
          const n = await call(w, key, { uid: 'amina', params, body: {} });
          if (!(n.status === 403 && n.body.error === 'forbidden')) leaks.push(`${key} (not an admin) -> ${n.status}`);
        }
        const ok = await call(w, 'GET /api/admin/overview', { uid: 'boss2fa' });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        assert.strictEqual((await call(w, 'GET /api/admin/logs', { uid: 'boss2fa' })).status, 200);
      });
      assert.deepStrictEqual(leaks, [], `ADMIN_REQUIRE_2FA=${on}`);
    }
    // a value that is no "yes" leaves it off
    const off = loadWith('no');
    await quietly(async () => assert.strictEqual((await call(off, 'GET /api/admin/overview', { uid: 'boss' })).status, 200));
  });

  it('2FA-3: the shop\'s admin routes keep their own switch', async () => {
    const w = loadWith('1');
    await quietly(async () => {
      const r = await call(w, 'GET /api/admin/store/who', { uid: 'boss' });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    });
  });
});
