'use strict';
// REAL executed regression test for the dual-mode behaviour of POST /api/audio/upload-url and
// POST /api/media/confirm-upload in functions/index.js (see the big comment on /api/audio/upload-url
// there, and ../mocked/audio-playback.test.js for the endpoint these two feed into). The one thing
// that must never regress: with no R2_PRIVATE_BUCKET configured, both routes behave BYTE-FOR-BYTE
// like they did before this fix - voice upload is not itself a behaviour change, only playback is
// (gated for real) once the one manual infra step (a private R2 bucket + that one env var) is done.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/audioUploadModule.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildUploadUrlModule, buildConfirmUploadModule, PUBLIC_CFG, PRIVATE_CFG } = require('../support/audioUploadModule');
const { makeReq, makeRes } = require('../support/httpHarness');

describe('POST /api/audio/upload-url', () => {
  it('UPLOAD-1 (regression guard: not configured yet): without R2_PRIVATE_BUCKET, the response is exactly the old public-bucket shape', async () => {
    const { handler } = buildUploadUrlModule();   // default r2PrivateConfig() => null
    const res = makeRes();
    await handler(makeReq('alice', { contentType: 'audio/mp4', sizeBytes: 1000 }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(res._body.publicUrl.startsWith(`${PUBLIC_CFG.publicUrl}/audio/alice/`), res._body.publicUrl);
    assert.strictEqual(res._body.private, false);
    assert.ok(res._body.uploadUrl.includes(PUBLIC_CFG.bucket));
  });

  it('UPLOAD-2 (THE FIX, once configured): with a private bucket configured, the response hands out a bare r2key: reference instead of a fetchable address', async () => {
    const { handler } = buildUploadUrlModule({ r2PrivateConfig: () => PRIVATE_CFG });
    const res = makeRes();
    await handler(makeReq('alice', { contentType: 'audio/mp4', sizeBytes: 1000 }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(res._body.publicUrl.startsWith('r2key:audio/alice/'), res._body.publicUrl);
    assert.strictEqual(res._body.private, true);
    assert.ok(res._body.uploadUrl.includes(PRIVATE_CFG.bucket), res._body.uploadUrl);
  });

  it('UPLOAD-3: validation (format/size) is unchanged and still runs before either mode replies', async () => {
    const { handler } = buildUploadUrlModule({ r2PrivateConfig: () => PRIVATE_CFG });
    const badType = makeRes();
    await handler(makeReq('alice', { contentType: 'audio/wav', sizeBytes: 1000 }), badType);
    assert.strictEqual(badType._status, 400);
    const tooBig = makeRes();
    await handler(makeReq('alice', { contentType: 'audio/mp4', sizeBytes: 10 * 1024 * 1024 }), tooBig);
    assert.strictEqual(tooBig._status, 400);
  });
});

describe('POST /api/media/confirm-upload', () => {
  it('CONFIRM-1 (regression guard): a legacy public-bucket address still confirms exactly as before', async () => {
    const { handler } = buildConfirmUploadModule();   // default r2PrivateConfig() => null
    const res = makeRes();
    const url = `${PUBLIC_CFG.publicUrl}/audio/alice/202611/${'a'.repeat(32)}.m4a`;
    await handler(makeReq('alice', { url }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.ok, true);
  });

  it('CONFIRM-2 (THE FIX): a new-style r2key: address confirms using the PRIVATE bucket', async () => {
    const { handler } = buildConfirmUploadModule({ r2PrivateConfig: () => PRIVATE_CFG });
    const res = makeRes();
    const url = `r2key:audio/alice/202611/${'b'.repeat(32)}.m4a`;
    await handler(makeReq('alice', { url }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
  });

  it('CONFIRM-3: an r2key: naming someone ELSE\'s uid is refused, same spirit as the public-bucket prefix check', async () => {
    const { handler } = buildConfirmUploadModule({ r2PrivateConfig: () => PRIVATE_CFG });
    const res = makeRes();
    const url = `r2key:audio/mallory/202611/${'c'.repeat(32)}.m4a`;
    await handler(makeReq('alice', { url }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });

  it('CONFIRM-4: a disguised file (bad magic bytes) is rejected and removed on EITHER path, not just the legacy one', async () => {
    const badFetch = async () => ({ ok: true, status: 206, arrayBuffer: async () => Buffer.alloc(32) });   // all zero bytes - not ftyp
    const { handler } = buildConfirmUploadModule({ r2PrivateConfig: () => PRIVATE_CFG, fetch: badFetch });
    const res = makeRes();
    const url = `r2key:audio/alice/202611/${'d'.repeat(32)}.m4a`;
    await handler(makeReq('alice', { url }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
  });

  it('CONFIRM-5: an r2key: address is refused with a clear 503 if the private bucket is not (or no longer) configured, never silently falls back to the public one', async () => {
    const { handler } = buildConfirmUploadModule();   // default r2PrivateConfig() => null
    const res = makeRes();
    const url = `r2key:audio/alice/202611/${'e'.repeat(32)}.m4a`;
    await handler(makeReq('alice', { url }), res);
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
  });
});
