'use strict';
// REAL executed regression test for r2PrivateConfig() in functions/r2.js - the second, never-public
// R2 bucket that voice-message playback (see ../mocked/audio-playback.test.js) signs its URLs
// against. Requires functions/r2.js directly - it is a small, standalone, dependency-free module, so
// none of the extractSource/httpHarness machinery the other tests need (to pull code out of the much
// larger functions/index.js) applies here.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { r2Config, r2PrivateConfig, presign } = require('../../r2');

const fullEnv = {
  R2_ACCOUNT_ID: 'acct123',
  R2_ACCESS_KEY_ID: 'ak123',
  R2_SECRET_ACCESS_KEY: 'sk123',
  R2_BUCKET: 'salog-public',
  R2_PUBLIC_URL: 'https://pub.example.com',
};

describe('r2PrivateConfig', () => {
  it('RPC-1 (THE FIX is OFF by default): with the base R2 config fully set but no R2_PRIVATE_BUCKET, returns null - so every caller falls back to today\'s public-bucket behaviour unchanged', () => {
    assert.strictEqual(r2PrivateConfig({ ...fullEnv }), null);
  });

  it('RPC-2 (THE FIX, once configured): with R2_PRIVATE_BUCKET set, returns a config for a DIFFERENT bucket, reusing the SAME account/access key/secret, with no public URL at all', () => {
    const cfg = r2PrivateConfig({ ...fullEnv, R2_PRIVATE_BUCKET: 'salog-private' });
    assert.ok(cfg);
    assert.strictEqual(cfg.bucket, 'salog-private');
    assert.strictEqual(cfg.accountId, 'acct123');
    assert.strictEqual(cfg.accessKeyId, 'ak123');
    assert.strictEqual(cfg.secretAccessKey, 'sk123');
    assert.strictEqual(cfg.publicUrl, null);
    // And it really is a different bucket from the public one, not an alias for it.
    const pub = r2Config({ ...fullEnv });
    assert.notStrictEqual(cfg.bucket, pub.bucket);
  });

  it('RPC-3: if the BASE account/key/secret is not configured at all, a private bucket name alone is not enough - still null', () => {
    const cfg = r2PrivateConfig({ R2_PRIVATE_BUCKET: 'salog-private' });
    assert.strictEqual(cfg, null);
  });

  it('RPC-4: blank/whitespace-only R2_PRIVATE_BUCKET counts as not configured', () => {
    assert.strictEqual(r2PrivateConfig({ ...fullEnv, R2_PRIVATE_BUCKET: '   ' }), null);
  });

  it('RPC-5: presign() works against the private config exactly like it does against the public one (same generic signer, just a different bucket in the signed path)', () => {
    const cfg = r2PrivateConfig({ ...fullEnv, R2_PRIVATE_BUCKET: 'salog-private' });
    const url = presign(cfg, { method: 'GET', key: 'audio/u1/202611/x.m4a', expires: 300 });
    assert.ok(url.startsWith(`https://${cfg.accountId}.r2.cloudflarestorage.com/salog-private/audio/u1/202611/x.m4a?`), url);
    assert.ok(url.includes('X-Amz-Expires=300'));
  });
});
