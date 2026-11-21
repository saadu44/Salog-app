'use strict';
// REAL executed regression test for GET /api/audio/playback-url in functions/index.js: a security
// audit found voice messages handed back a bare PUBLIC R2 address with no check that the listener
// was ever part of the conversation it came from - once sent, that address stayed fetchable by
// anyone who ever saw it, forever (see the comment on /api/audio/upload-url in index.js for why a
// public bucket cannot be fixed by signing the address we hand out). This endpoint is the real fix:
// it re-derives which chat a voice message belongs to from Firestore itself (never trusting the
// phone's own say-so), checks the CALLER is genuinely in that chat, and only then hands out a
// short-lived signed URL - or, for a message sent before this fix (still a legacy public address),
// passes that straight through unchanged, since nothing here can retroactively un-expose it.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/audioPlaybackModule.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAudioPlaybackModule } = require('../support/audioPlaybackModule');
const { makeReq, makeRes } = require('../support/httpHarness');

const dmReq = (uid, chatId, messageId) => makeReq(uid, {}, { query: { chatId, messageId, kind: 'dm' } });
const pgReq = (uid, chatId, messageId) => makeReq(uid, {}, { query: { chatId, messageId, kind: 'pgchat' } });

const baseDocs = () => ({
  'conversations/conv_alice_bob': { participantIds: ['alice', 'bob'] },
  'conversations/conv_alice_bob/messages/m1': { messageType: 'VOICE', senderId: 'alice', mediaUrl: 'r2key:audio/alice/202611/abc123.m4a' },
  'conversations/conv_alice_bob/messages/m2': { messageType: 'VOICE', senderId: 'bob', mediaUrl: 'https://old-public.example.com/audio/bob/202601/legacy.m4a' },
  'conversations/conv_alice_bob/messages/m3': { messageType: 'TEXT', senderId: 'alice', messageText: 'hello' },
  'conversations/conv_alice_bob/messages/m4': { messageType: 'VOICE', senderId: 'alice', deleted: true, mediaUrl: '' },
  'pageConversations/pgconv_page1_carol': { pageId: 'page1', visitorId: 'carol' },
  'pageConversations/pgconv_page1_carol/messages/p1': { messageType: 'VOICE', senderId: 'carol', mediaUrl: 'r2key:audio/carol/202611/def456.m4a' },
  'pages/page1': { ownerId: 'dave' },
  'pages/page1/team/roster': { editorIds: ['erin'], adminIds: [] },
});

describe('GET /api/audio/playback-url', () => {
  it('DM-1 (THE FIX, happy path): a real participant gets a signed URL for their own new-style voice message', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(res._body.playbackUrl.includes('audio/alice/202611/abc123.m4a'), res._body.playbackUrl);
    assert.ok(res._body.playbackUrl.includes('X-Amz-Method=GET'), res._body.playbackUrl);
    assert.strictEqual(res._body.expiresInSec, 300);
  });

  it('DM-1b: the OTHER real participant (not the sender) can play it too', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('bob', 'conv_alice_bob', 'm1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
  });

  it('DM-2 (THE BUG this closes): an outsider who knows the chat and message ids is refused, even though the OLD public address would have let them straight in', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('mallory', 'conv_alice_bob', 'm1'), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.ok(!res._body.playbackUrl);
  });

  it('DM-3: a chat id that does not exist at all is refused the same way as a real chat the caller is not in (no leak either way)', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_does_not_exist', 'm1'), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });

  it('DM-4: a real message that is not actually a voice message (TEXT) is never handed out here', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm3'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('DM-5: a retracted ("taken back") voice message is never handed out, even to its own sender', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm4'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('DM-6: a LEGACY voice message (sent before this fix, still a real public URL) is passed through unchanged, not signed', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('bob', 'conv_alice_bob', 'm2'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.playbackUrl, 'https://old-public.example.com/audio/bob/202601/legacy.m4a');
  });

  it('DM-7: a message id that does not exist inside a real, joined chat is a plain 404', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm999'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('DM-8: malformed ids (path-traversal-shaped, empty) are rejected before any Firestore lookup', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res1 = makeRes();
    await handler(dmReq('alice', '../../etc/passwd', 'm1'), res1);
    assert.strictEqual(res1._status, 400, JSON.stringify(res1._body));
    const res2 = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', ''), res2);
    assert.strictEqual(res2._status, 400, JSON.stringify(res2._body));
  });

  it('DM-9: an unrecognised "kind" is rejected rather than silently treated as dm or pgchat', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(makeReq('alice', {}, { query: { chatId: 'conv_alice_bob', messageId: 'm1', kind: 'group' } }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
  });

  it('DM-10: if the private bucket is ever unconfigured (e.g. the env var is removed later), a new-style message fails closed with a clear 503 - never falls back to exposing anything', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs(), { r2PrivateConfig: () => null });
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm1'), res);
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
  });

  it('PG-1: the Page-chat VISITOR can get a signed URL for their own voice message', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(pgReq('carol', 'pgconv_page1_carol', 'p1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(res._body.playbackUrl.includes('audio/carol/202611/def456.m4a'));
  });

  it('PG-2: a real team member of the Page (owner or editor) can also get it', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const resOwner = makeRes();
    await handler(pgReq('dave', 'pgconv_page1_carol', 'p1'), resOwner);
    assert.strictEqual(resOwner._status, 200, JSON.stringify(resOwner._body));
    const resEditor = makeRes();
    await handler(pgReq('erin', 'pgconv_page1_carol', 'p1'), resEditor);
    assert.strictEqual(resEditor._status, 200, JSON.stringify(resEditor._body));
  });

  it('PG-3: someone who is neither the visitor nor on the Page team is refused', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(pgReq('mallory', 'pgconv_page1_carol', 'p1'), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });
});
