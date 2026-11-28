'use strict';
// POST /api/video/delete - removing a file I uploaded (a post deleted, a chat message taken back, an
// upload that was never sent). The REAL route of functions/index.js; storage is a stand-in that records
// what it was asked to remove.
//   MDEL-1  my own video, photo and voice message are removed - a voice message by its public address
//           (older ones) or by its key in the private bucket (28 November 2026: a voice message could
//           not be removed at all, so one taken back stayed in storage for good)
//   MDEL-2  nobody else's file, and nothing that is not a file of ours, is ever asked of storage
//   MDEL-3  a file already gone is a success; storage refusing is reported, not hidden
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
const PUB = 'https://pub-x.r2.dev';
const HEX = '0123456789abcdef0123456789abcdef';
function build({ status = 200, privateBucket = true } = {}) {
  const asked = [];
  const pass = (req, res, next) => next();
  const mod = loadFreshModule([
    extractBetween(s, "app.post('/api/video/delete', videoLimit, auth, async (req, res) => {", '\n// CONFIRM UPLOAD:', INDEX_JS_PATH),
  ], {
    videoLimit: pass, auth: pass,
    r2Config: () => ({ publicUrl: PUB, bucket: 'public' }),
    r2PrivateConfig: () => (privateBucket ? { publicUrl: PUB, bucket: 'private' } : null),
    presign: (cfg, o) => `https://signed.example/${cfg.bucket}/${o.method}/${o.key}`,
    fetch: async (u, o) => { asked.push(`${o.method} ${u.replace('https://signed.example/', '')}`); return { ok: status < 300, status }; },
    fail: (res, code, msg) => res.status(code).json({ error: msg }),
    console: { error() {}, warn() {} },
  });
  const del = async (uid, url) => { const res = makeRes(); await mod.routeFor('/api/video/delete')(makeReq(uid, { url }), res); return res._status; };
  return { del, asked };
}

describe('POST /api/video/delete', () => {
  it('MDEL-1: my own video, photo and voice message are removed - from the bucket each lives in', async () => {
    const m = build();
    assert.strictEqual(await m.del('ada', `${PUB}/videos/ada/202611/${HEX}.mp4?r=0.56`), 200);
    assert.strictEqual(await m.del('ada', `${PUB}/images/ada/202611/${HEX}.jpg`), 200);
    assert.strictEqual(await m.del('ada', `${PUB}/audio/ada/202611/${HEX}.m4a`), 200);
    assert.strictEqual(await m.del('ada', `r2key:audio/ada/202611/${HEX}.m4a`), 200);
    assert.deepStrictEqual(m.asked, [
      `DELETE public/DELETE/videos/ada/202611/${HEX}.mp4`, `DELETE public/DELETE/images/ada/202611/${HEX}.jpg`,
      `DELETE public/DELETE/audio/ada/202611/${HEX}.m4a`, `DELETE private/DELETE/audio/ada/202611/${HEX}.m4a`,
    ]);
  });

  it('MDEL-2: nobody else\'s file, and nothing that is not a file of ours, is ever asked of storage', async () => {
    const m = build();
    assert.strictEqual(await m.del('ada', `r2key:audio/bola/202611/${HEX}.m4a`), 403);
    assert.strictEqual(await m.del('ada', `${PUB}/audio/bola/202611/${HEX}.m4a`), 403);
    assert.strictEqual(await m.del('ada', `${PUB}/videos/bola/202611/${HEX}.mp4`), 403);
    for (const bad of [`r2key:audio/ada/202611/${HEX}.m4a/../../x`, `r2key:audio/ada/../bola/202611/${HEX}.m4a`, 'r2key:', `r2key:videos/ada/202611/${HEX}.mp4`,
      `${PUB}/audio/ada/202611/short.m4a`, `${PUB}/audio/ada/202611/${HEX}.exe`, `https://evil.example/audio/ada/202611/${HEX}.m4a`, '']) {
      const st = await m.del('ada', bad);
      assert.ok(st === 400 || st === 403, `${bad} -> ${st}`);
    }
    assert.deepStrictEqual(m.asked, []);
    // with no private bucket set up, a key names nothing that can be removed
    const none = build({ privateBucket: false });
    assert.strictEqual(await none.del('ada', `r2key:audio/ada/202611/${HEX}.m4a`), 503);
    assert.deepStrictEqual(none.asked, []);
  });

  it('MDEL-3: a file already gone is a success; storage refusing is reported', async () => {
    assert.strictEqual(await build({ status: 404 }).del('ada', `r2key:audio/ada/202611/${HEX}.m4a`), 200);
    assert.strictEqual(await build({ status: 404 }).del('ada', `${PUB}/audio/ada/202611/${HEX}.m4a`), 200);
    assert.strictEqual(await build({ status: 500 }).del('ada', `r2key:audio/ada/202611/${HEX}.m4a`), 502);
    assert.strictEqual(await build({ status: 500 }).del('ada', `${PUB}/images/ada/202611/${HEX}.jpg`), 502);
  });
});
