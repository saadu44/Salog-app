'use strict';
// The gate in front of the shop's buyers' routes (appCheckGate.js). The standalone Salog Store app and
// the shop opened inside Salog reach the server the same way - the same requests, the same header - so
// one gate serves both; what differs between them is on the phone (which app's token it is), and
// Firebase's verify() is what tells a real one from none.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { makeGate } = require('../../appCheckGate');

function run(mode, header) {
  const seen = { auth: 0, log: [], verified: [], status: 0, message: '' };
  // (Firebase's part: tokens minted for either registered app are good; anything else is not)
  const verify = async (token) => { seen.verified.push(token); if (token !== 'token-of-salog-store' && token !== 'token-of-salog') throw new Error('bad token'); };
  const gate = makeGate({ mode, verify, auth: (req, res, next) => { seen.auth++; next(); }, fail: (res, code, message) => { seen.status = code; seen.message = message; }, log: (line) => seen.log.push(line) });
  const req = { method: 'GET', path: '/api/store/orders', get: (name) => (name === 'X-Firebase-AppCheck' ? header : undefined) };
  let passed = false;
  return Promise.resolve(gate(req, {}, () => { passed = true; })).then(() => Object.assign(seen, { passed }));
}

describe('App Check in front of the shop', () => {
  it('APPCHECK-1: not set - nothing is checked, with or without a token', async () => {
    for (const header of [undefined, 'token-of-salog-store', 'rubbish']) {
      const r = await run('', header);
      assert.deepStrictEqual([r.passed, r.auth, r.verified, r.status], [true, 1, [], 0]);
    }
  });
  it('APPCHECK-2: report - everyone is let through; a request without a good token is written down', async () => {
    const good = await run('report', 'token-of-salog-store'), none = await run('REPORT', undefined), bad = await run('report', 'rubbish');
    assert.deepStrictEqual([good.passed, good.log.length, none.passed, none.log.length, bad.passed, bad.log.length, bad.status], [true, 0, true, 1, true, 1, 0]);
    assert.match(none.log[0], /without a good App Check token - GET \/api\/store\/orders/);
  });
  it('APPCHECK-3: enforce - the standalone app and the shop inside Salog both pass; no token, or a made-up one, is refused before the sign-in is looked at', async () => {
    const own = await run('enforce', 'token-of-salog-store'), inside = await run('enforce', 'token-of-salog');
    assert.deepStrictEqual([own.passed, own.auth, inside.passed, inside.auth], [true, 1, true, 1]);
    for (const header of [undefined, '', 'rubbish']) {
      const r = await run('enforce', header);
      assert.deepStrictEqual([r.passed, r.auth, r.status, r.message], [false, 0, 401, 'Update the app to continue'], String(header));
    }
  });
  it('APPCHECK-4: both apps put the token on every request to the shop (read from the app\'s own code)', () => {
    const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..', '..', '..');
    const api = fs.readFileSync(path.join(root, 'storecore/src/main/java/com/salog/store/Api.kt'), 'utf8');
    // every request the shop's module builds carries the header: as many headers as requests built
    // every signed-in request the shop's module builds carries the token: as many tokens as sign-ins sent
    // (the one request without either is a wake-up call to a public page, which nothing guards)
    const signed = (api.match(/\.header\("Authorization", "Bearer \$t"\)/g) || []).length, sent = (api.match(/\.header\("Authorization", "Bearer \$t"\)\.header\("X-Firebase-AppCheck", check\)/g) || []).length;
    assert.deepStrictEqual([signed >= 3, sent], [true, signed]);
    // Salog's own request to the shop (the row of the shop's goods on its front page) carries it as well - and is the only such request
    const app = path.join(root, 'app/src/main/java'), files = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.kt') && files.push(path.join(dir, e.name))));
    walk(app);
    const callers = files.filter((f) => /BASE_URL \+ "\/api\/store\//.test(fs.readFileSync(f, 'utf8')));
    assert.deepStrictEqual(callers.map((f) => path.basename(f)), ['SalogStoreShelf.kt']);
    assert.match(fs.readFileSync(callers[0], 'utf8'), /"\/api\/store\/shelf"\)\.header\("Authorization", "Bearer \$token"\)\.header\("X-Firebase-AppCheck", check\)/);
    // the shop's own activity sets App Check up (for the standalone app, and for Salog started straight into the shop);
    // Salog's first screen sets it up too - the shop inside Salog uses the same Firebase app, so the same tokens
    const activity = fs.readFileSync(path.join(root, 'storecore/src/main/java/com/salog/store/StoreActivity.kt'), 'utf8');
    const main = fs.readFileSync(path.join(root, 'app/src/main/java/com/example/MainActivity.kt'), 'utf8');
    assert.match(activity, /installAppCheckProviderFactory\(com\.google\.firebase\.appcheck\.playintegrity\.PlayIntegrityAppCheckProviderFactory\.getInstance\(\)\)/);
    assert.match(main, /PlayIntegrityAppCheckProviderFactory\.getInstance\(\)/);
  });
});
