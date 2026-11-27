'use strict';
// functions/index.js loaded WHOLE, top to bottom, as `node index.js` loads it (with every package
// stood in for, and no network - see ../support/loadWholeServer.js). It shows nothing of what a route
// does; it shows that the file can be loaded at all: no name used before the line that makes it, nothing
// thrown while the server is being put together. Every other test lifts pieces out of the file and
// hands them what they need, so none of them can see that kind of mistake. On 27 November 2026 one
// was caught only by doing this by hand: two new admin routes had been registered above the line
// that makes the admin's request limit, and the server would not have started at all.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LOADER = path.join(__dirname, '..', 'support', 'loadWholeServer.js');
// (a made-up key: index.js stops at once without one, and nothing here reaches Paystack - or anything)
const ENV = { PATH: process.env.PATH, PAYSTACK_SECRET_KEY: 'sk_test_only_to_load_the_file' };
function loadWhole(dir) {
  const r = spawnSync(process.execPath, [LOADER, dir], { env: ENV, encoding: 'utf8', timeout: 60000 });
  const last = String(r.stdout || '').trim().split('\n').pop();
  try { return JSON.parse(last); } catch (_) { assert.fail(`the loader printed no result (exit ${r.status}): ${String(r.stderr || '').slice(0, 500)}`); }
}

describe('The server file loads whole', () => {
  it('SERVERLOAD-1: index.js loads top to bottom - nothing thrown, every route registered, the server started', () => {
    const r = loadWhole(path.join(__dirname, '..', '..'));
    assert.strictEqual(r.threw, null, 'index.js threw while loading:\n' + r.threw);
    assert.deepStrictEqual(r.problems, []);
    assert.strictEqual(r.listen, true, 'it never got as far as starting the server');
    assert.ok(r.routes.length >= 150, `${r.routes.length} routes`);
    for (const k of ['POST /api/market/search', 'GET /api/admin/search-words', 'POST /api/admin/search-words', 'POST /api/products/restamp-seller', 'POST /api/pages/:id/update', 'POST /api/orders/initialize'])
      assert.ok(r.routes.includes(k), k + ' is registered');
  });

  it('SERVERLOAD-2: the check itself notices a route registered above what it uses (if this fails, the test above checks nothing)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'salog-load-'));
    try {
      fs.writeFileSync(path.join(dir, 'index.js'), "const app = require('express')();\napp.get('/x', laterLimit, () => {});\nconst laterLimit = (q, s, n) => n();\napp.listen(8080);\n");
      const r = loadWhole(dir);
      assert.match(String(r.threw), /before initialization/);
      fs.writeFileSync(path.join(dir, 'index.js'), "const app = require('express')();\nconst limit = (q, s, n) => n();\napp.get('/x', limit, () => {});\napp.listen(8080);\n");
      assert.deepStrictEqual(loadWhole(dir), { routes: ['GET /x'], listen: true, threw: null, problems: [] });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
