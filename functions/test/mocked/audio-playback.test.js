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

// The exact key shape /api/audio/upload-url hands out: audio/{uploader's uid}/{yyyymm}/{32 hex}.m4a
// (crypto.randomBytes(16).toString('hex')). The endpoint now signs ONLY that shape, and only when
// the uid in it is the message's own sender - see the KEY-* tests at the bottom of this file.
const ALICE_KEY = 'audio/alice/202611/0123456789abcdef0123456789abcdef.m4a';
const CAROL_KEY = 'audio/carol/202611/fedcba9876543210fedcba9876543210.m4a';
const BOB_KEY = 'audio/bob/202611/00112233445566778899aabbccddeeff.m4a';

const baseDocs = () => ({
  'conversations/conv_alice_bob': { participantIds: ['alice', 'bob'] },
  'conversations/conv_alice_bob/messages/m1': { messageType: 'VOICE', senderId: 'alice', mediaUrl: `r2key:${ALICE_KEY}` },
  'conversations/conv_alice_bob/messages/m2': { messageType: 'VOICE', senderId: 'bob', mediaUrl: 'https://old-public.example.com/audio/bob/202601/legacy.m4a' },
  'conversations/conv_alice_bob/messages/m3': { messageType: 'TEXT', senderId: 'alice', messageText: 'hello' },
  'conversations/conv_alice_bob/messages/m4': { messageType: 'VOICE', senderId: 'alice', deleted: true, mediaUrl: '' },
  'pageConversations/pgconv_page1_carol': { pageId: 'page1', visitorId: 'carol' },
  'pageConversations/pgconv_page1_carol/messages/p1': { messageType: 'VOICE', senderId: 'carol', mediaUrl: `r2key:${CAROL_KEY}` },
  'pages/page1': { ownerId: 'dave' },
  'pages/page1/team/roster': { editorIds: ['erin'], adminIds: [] },
});

describe('GET /api/audio/playback-url', () => {
  it('DM-1 (THE FIX, happy path): a real participant gets a signed URL for their own new-style voice message', async () => {
    const { handler } = buildAudioPlaybackModule(baseDocs());
    const res = makeRes();
    await handler(dmReq('alice', 'conv_alice_bob', 'm1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(res._body.playbackUrl.includes(ALICE_KEY), res._body.playbackUrl);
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
    assert.ok(res._body.playbackUrl.includes(CAROL_KEY));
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

// Security audit 2026-11-25. A message's mediaUrl is written by the sender's own phone, and
// firestore.rules does not look at what is in it. Before this fix the endpoint signed WHATEVER key a
// VOICE message carried, as long as the caller was in that chat - so two accounts of the same person
// (or one person and a chat they opened with anyone) were enough to be handed a working download
// link for any object in the private bucket: somebody else's voice note from a chat they were never
// in, or anything else that is, or is ever later, kept in that bucket. The endpoint now signs only
// a key of the exact shape /api/audio/upload-url gives out, and only when the uid inside the key is
// the message's own sender - the one account that could have uploaded it.
describe('GET /api/audio/playback-url - only the sender\'s own uploaded voice key is ever signed', () => {
  // A chat mallory is genuinely in (so the membership check passes), with a VOICE message of her own
  // that points wherever the test says.
  const docsWith = (mediaUrl) => Object.assign(baseDocs(), {
    'conversations/conv_mallory_mallory2': { participantIds: ['mallory', 'mallory2'] },
    'conversations/conv_mallory_mallory2/messages/x1': { messageType: 'VOICE', senderId: 'mallory', mediaUrl },
  });
  // presign is what actually mints a working link - a refused key must never even reach it.
  const build = (mediaUrl) => {
    const signed = [];
    const { handler } = buildAudioPlaybackModule(docsWith(mediaUrl), {
      presign: (cfg, o) => { signed.push(o.key); return `https://signed.example/${o.key}`; },
    });
    return { handler, signed };
  };

  it('KEY-1 (THE BUG this closes): a message pointing at ANOTHER person\'s voice note is refused and nothing is signed', async () => {
    const { handler, signed } = build(`r2key:${ALICE_KEY}`);   // alice's private voice note, from a chat mallory is not in
    const res = makeRes();
    await handler(dmReq('mallory', 'conv_mallory_mallory2', 'x1'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    assert.ok(!res._body.playbackUrl, JSON.stringify(res._body));
    assert.deepStrictEqual(signed, [], 'presign must never be called for a key the sender did not upload');
  });

  it('KEY-1b: the other member of that chat is refused the same way - who asks makes no difference', async () => {
    const { handler, signed } = build(`r2key:${ALICE_KEY}`);
    const res = makeRes();
    await handler(dmReq('mallory2', 'conv_mallory_mallory2', 'x1'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    assert.deepStrictEqual(signed, []);
  });

  for (const [label, key] of [
    ['a key outside audio/ altogether', 'backups/firestore-export-2026-11-01.json'],
    ['another kind of file under some other prefix', 'verification/alice/passport.jpg'],
    ['a path-traversal-shaped key', 'audio/mallory/../alice/202611/0123456789abcdef0123456789abcdef.m4a'],
    ['her own folder, but not the file-name shape the upload endpoint gives out', 'audio/mallory/202611/notes.m4a'],
    ['her own folder, but another file type', 'audio/mallory/202611/0123456789abcdef0123456789abcdef.json'],
    ['her own real key with something appended', 'audio/mallory/202611/0123456789abcdef0123456789abcdef.m4a/../../../x'],
    ['her own real key with a query string appended', 'audio/mallory/202611/0123456789abcdef0123456789abcdef.m4a?x=1'],
    ['a second line smuggled after a real key', 'audio/mallory/202611/0123456789abcdef0123456789abcdef.m4a\naudio/alice/202611/0123456789abcdef0123456789abcdef.m4a'],
    ['her own real key followed by a line break', 'audio/mallory/202611/0123456789abcdef0123456789abcdef.m4a\n'],
    ['an empty key', ''],
  ]) {
    it(`KEY-2: ${label} is refused and nothing is signed`, async () => {
      const { handler, signed } = build(`r2key:${key}`);
      const res = makeRes();
      await handler(dmReq('mallory', 'conv_mallory_mallory2', 'x1'), res);
      assert.strictEqual(res._status, 404, JSON.stringify(res._body));
      assert.ok(!res._body.playbackUrl, JSON.stringify(res._body));
      assert.deepStrictEqual(signed, []);
    });
  }

  it('KEY-3: her OWN real uploaded key still plays, for both people in the chat (the fix breaks nothing genuine)', async () => {
    const own = 'audio/mallory/202611/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.m4a';
    for (const uid of ['mallory', 'mallory2']) {
      const { handler, signed } = build(`r2key:${own}`);
      const res = makeRes();
      await handler(dmReq(uid, 'conv_mallory_mallory2', 'x1'), res);
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      assert.deepStrictEqual(signed, [own]);
    }
  });

  it('KEY-4: a message with no senderId at all never matches any key (missing is not a wildcard)', async () => {
    const docs = Object.assign(baseDocs(), {
      'conversations/conv_mallory_mallory2': { participantIds: ['mallory', 'mallory2'] },
      'conversations/conv_mallory_mallory2/messages/x1': { messageType: 'VOICE', mediaUrl: `r2key:${BOB_KEY}` },
    });
    const signed = [];
    const { handler } = buildAudioPlaybackModule(docs, { presign: (cfg, o) => { signed.push(o.key); return 'https://signed.example/x'; } });
    const res = makeRes();
    await handler(dmReq('mallory', 'conv_mallory_mallory2', 'x1'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    assert.deepStrictEqual(signed, []);
  });

  it('KEY-5: the same rule holds in a Page chat - a team member replying as the Page still sends under their own uid, so their own key plays and anyone else\'s does not', async () => {
    const erinKey = 'audio/erin/202611/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.m4a';
    const docs = Object.assign(baseDocs(), {
      'pageConversations/pgconv_page1_carol/messages/p2': { messageType: 'VOICE', senderId: 'erin', senderIsPage: true, mediaUrl: `r2key:${erinKey}` },
      'pageConversations/pgconv_page1_carol/messages/p3': { messageType: 'VOICE', senderId: 'erin', senderIsPage: true, mediaUrl: `r2key:${ALICE_KEY}` },
    });
    const signed = [];
    const { handler } = buildAudioPlaybackModule(docs, { presign: (cfg, o) => { signed.push(o.key); return `https://signed.example/${o.key}`; } });
    const ok = makeRes();
    await handler(pgReq('carol', 'pgconv_page1_carol', 'p2'), ok);
    assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
    const bad = makeRes();
    await handler(pgReq('carol', 'pgconv_page1_carol', 'p3'), bad);
    assert.strictEqual(bad._status, 404, JSON.stringify(bad._body));
    assert.deepStrictEqual(signed, [erinKey]);
  });
});
