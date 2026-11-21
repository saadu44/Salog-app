'use strict';
// REAL executed regression test for migrateLegacyVoiceMessagesOnce() in functions/index.js - the
// one-time, automatic startup migration behind task #163 (closing the gap left open by #153's
// playback-url fix: see the big comment right above that function in index.js, and
// ../support/voiceMigrationModule.js). Like the group-roster migration, this has no OTHER safety
// net - no Firestore emulator, no real R2 to test against, and it is never called from a client
// request - these are the only real, executed checks it gets before it runs against the live
// database and real R2 buckets on every deploy.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildVoiceMigrationModule } = require('../support/voiceMigrationModule');

const LEGACY_KEY = 'audio/alice/202601/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.m4a';
const legacyUrl = (key) => `https://pub.example.com/${key}`;

describe('migrateLegacyVoiceMessagesOnce', () => {
  it('VOICEMIG-1 (the fix): a legacy voice message\'s bytes move to the private bucket, its mediaUrl is repointed to r2key:, and the old public copy is removed', async () => {
    const bytes = Buffer.from('fake m4a bytes');
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: bytes } });
    await migrate();
    assert.strictEqual(docs[0].data.mediaUrl, `r2key:${LEGACY_KEY}`, 'the message must now point at the private-bucket key form');
    assert.deepEqual(r2.buckets['salog-private'].get(LEGACY_KEY), bytes, 'the exact same bytes must exist on the private bucket');
    assert.ok(!r2.buckets['salog-public'].has(LEGACY_KEY), 'the old public copy must actually be deleted, not just orphaned');
  });

  it('VOICEMIG-2: an already-migrated message (mediaUrl already r2key:) is left completely untouched', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: 'r2key:audio/alice/202611/already.m4a' } }];
    const { migrate, db } = buildVoiceMigrationModule(docs);
    await migrate();
    assert.deepEqual(db._updates, [], 'nothing should be written for a message that is already migrated');
  });

  it('VOICEMIG-3: a retracted/deleted voice message is skipped even though it still has a legacy mediaUrl', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', deleted: true, mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: Buffer.from('x') } });
    await migrate();
    assert.deepEqual(db._updates, []);
  });

  it('VOICEMIG-4: a mediaUrl that is not actually one of our public-bucket addresses is left alone, not guessed at', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: 'https://some-other-host.example.com/whatever.m4a' } }];
    const { migrate, db } = buildVoiceMigrationModule(docs);
    await migrate();
    assert.deepEqual(db._updates, []);
  });

  it('VOICEMIG-5 (code review fix, task #164 follow-up): a key that does not match the voice-upload shape, but IS still sitting on our own public host, is left alone AND must never let the completion marker be set - it is still genuinely exposed, not "done"', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl('something/weird/not-a-real-key.txt') } }];
    const { migrate, db } = buildVoiceMigrationModule(docs);
    await assert.doesNotReject(() => migrate());
    assert.deepEqual(db._updates, [], 'not crashed on, and never guessed at');
    assert.notStrictEqual(db._marker()?.legacyCleared, true, 'a still-public URL this scan could not recognise must block legacyCleared, exactly like a real failure does - otherwise nothing would ever look at it again');
  });

  it('VOICEMIG-6: several legacy messages, across different conversations AND page-conversations, all migrate independently in one call', async () => {
    const keyA = 'audio/alice/202601/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.m4a';
    const keyB = 'audio/carol/202602/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.m4a';
    const docs = [
      { path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(keyA) } },
      { path: 'pageConversations/pg1/messages/p1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(keyB) } },
      { path: 'conversations/c1/messages/m2', data: { messageType: 'TEXT', messageText: 'hi' } },
    ];
    const { migrate, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [keyA]: Buffer.from('A'), [keyB]: Buffer.from('B') } });
    await migrate();
    assert.strictEqual(docs[0].data.mediaUrl, `r2key:${keyA}`);
    assert.strictEqual(docs[1].data.mediaUrl, `r2key:${keyB}`);
    assert.strictEqual(docs[2].data.mediaUrl, undefined, 'the TEXT message must never be touched');
    assert.ok(!r2.buckets['salog-public'].has(keyA) && !r2.buckets['salog-public'].has(keyB));
  });

  it('VOICEMIG-7: with no private bucket configured yet, this is a pure no-op - no Firestore scan, no R2 calls at all', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db } = buildVoiceMigrationModule(docs, { privateConfigured: false, seedPublicBucket: { [LEGACY_KEY]: Buffer.from('x') } });
    await migrate();
    assert.strictEqual(db._collectionGroupCalls(), 0, 'must not even scan for voice messages until there is somewhere to migrate them to');
    assert.deepEqual(db._updates, []);
  });

  it('VOICEMIG-8: once a scan fully succeeds with zero failures, the completion marker is recorded', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: Buffer.from('x') } });
    await migrate();
    assert.strictEqual(db._marker().legacyCleared, true);
  });

  it('VOICEMIG-9: once the marker says legacyCleared, a later restart skips the scan entirely (cheap one-document check, never re-reads the whole message history)', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db } = buildVoiceMigrationModule(docs, { markerData: { legacyCleared: true }, seedPublicBucket: { [LEGACY_KEY]: Buffer.from('x') } });
    await migrate();
    assert.strictEqual(db._collectionGroupCalls(), 0);
    assert.strictEqual(docs[0].data.mediaUrl, legacyUrl(LEGACY_KEY), 'left completely alone once the marker says there is nothing left to do');
  });

  it('VOICEMIG-10: if the GET from the public bucket fails, the message is left exactly as it was - not partially migrated, marker not set', async () => {
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: Buffer.from('x') }, r2Overrides: { getStatus: 500 } });
    await assert.doesNotReject(() => migrate());
    assert.strictEqual(docs[0].data.mediaUrl, legacyUrl(LEGACY_KEY), 'must still point at the original address - never a half-written r2key:');
    assert.ok(!r2.buckets['salog-private'].has(LEGACY_KEY));
    assert.notStrictEqual(db._marker()?.legacyCleared, true, 'a failed migration must never claim everything is cleared');
  });

  it('VOICEMIG-11: if the PUT to the private bucket fails, the public copy is untouched and the message is not repointed', async () => {
    const bytes = Buffer.from('fake bytes');
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: bytes }, r2Overrides: { putStatus: 500 } });
    await assert.doesNotReject(() => migrate());
    assert.strictEqual(docs[0].data.mediaUrl, legacyUrl(LEGACY_KEY));
    assert.deepEqual(r2.buckets['salog-public'].get(LEGACY_KEY), bytes, 'the only copy must still be there since nothing else succeeded');
    assert.notStrictEqual(db._marker()?.legacyCleared, true);
  });

  it('VOICEMIG-12 (the ordering guarantee): if deleting the old public copy fails, the message is STILL counted migrated - Firestore already points at the safe private copy, which is what actually matters', async () => {
    const bytes = Buffer.from('fake bytes');
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: bytes }, r2Overrides: { deleteStatus: 500 } });
    await assert.doesNotReject(() => migrate());
    assert.strictEqual(docs[0].data.mediaUrl, `r2key:${LEGACY_KEY}`, 'the repoint to the private copy must still have happened');
    assert.deepEqual(r2.buckets['salog-private'].get(LEGACY_KEY), bytes);
    assert.ok(r2.buckets['salog-public'].has(LEGACY_KEY), 'the old copy is left behind (logged, not fatal) when only its own cleanup delete fails');
    assert.strictEqual(db._marker().legacyCleared, true, 'a delete-only failure does not block the completion marker - the exposure for this file is already fixed');
  });

  it('VOICEMIG-13: the exact bytes retrieved are the exact bytes written to the private bucket - no truncation or corruption', async () => {
    const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256));
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } }];
    const { migrate, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [LEGACY_KEY]: bytes } });
    await migrate();
    assert.ok(Buffer.compare(r2.buckets['salog-private'].get(LEGACY_KEY), bytes) === 0);
  });

  it('VOICEMIG-14: one message failing does not stop a different message in a different chat from migrating, and the function itself never throws', async () => {
    const goodKey = 'audio/frank/202603/cccccccccccccccccccccccccccccccc.m4a';
    const docs = [
      { path: 'conversations/bad/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(LEGACY_KEY) } },   // no bytes seeded -> GET 404 -> fails
      { path: 'conversations/good/messages/m2', data: { messageType: 'VOICE', mediaUrl: legacyUrl(goodKey) } },
    ];
    const { migrate, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [goodKey]: Buffer.from('ok') } });
    await assert.doesNotReject(() => migrate());
    assert.strictEqual(docs[0].data.mediaUrl, legacyUrl(LEGACY_KEY), 'the group with no seeded bytes must fail without crashing the run');
    assert.strictEqual(docs[1].data.mediaUrl, `r2key:${goodKey}`, 'the other message must still have migrated successfully');
    assert.ok(r2.buckets['salog-private'].has(goodKey));
  });

  it('VOICEMIG-15 (code review fix, task #164 follow-up): ANY one unresolved still-public URL blocks the completion marker, even when every other message in the same scan migrated cleanly', async () => {
    const goodKey = 'audio/grace/202604/dddddddddddddddddddddddddddddddd.m4a';
    const weirdUrl = legacyUrl('something/weird/not-a-real-key.txt');
    const docs = [
      { path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(goodKey) } },
      { path: 'conversations/c2/messages/m2', data: { messageType: 'VOICE', mediaUrl: weirdUrl } },
    ];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [goodKey]: Buffer.from('ok') } });
    await assert.doesNotReject(() => migrate());
    assert.strictEqual(docs[0].data.mediaUrl, `r2key:${goodKey}`, 'the recognisable message must still migrate - one bad record must not block the rest');
    assert.ok(r2.buckets['salog-private'].has(goodKey));
    assert.strictEqual(docs[1].data.mediaUrl, weirdUrl, 'the unrecognisable one is left exactly as it was');
    assert.notStrictEqual(db._marker()?.legacyCleared, true, 'the one message this scan could not resolve must keep the marker unset so a future restart looks at it again');
  });

  it('VOICEMIG-16 (code review fix, task #164 follow-up): a real voice-upload key whose uid segment uses an underscore/hyphen/dot (allowed by this file\'s own okId() convention, not just plain alphanumerics) is still recognised and migrated, not wrongly treated as foreign data', async () => {
    const key = 'audio/user_name-99.x/202605/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.m4a';
    const docs = [{ path: 'conversations/c1/messages/m1', data: { messageType: 'VOICE', mediaUrl: legacyUrl(key) } }];
    const { migrate, db, r2 } = buildVoiceMigrationModule(docs, { seedPublicBucket: { [key]: Buffer.from('ok') } });
    await migrate();
    assert.strictEqual(docs[0].data.mediaUrl, `r2key:${key}`, 'a uid containing _ - or . must not make a real voice upload look unrecognisable');
    assert.ok(r2.buckets['salog-private'].has(key));
    assert.strictEqual(db._marker().legacyCleared, true, 'nothing left unresolved, so the marker is set as usual');
  });
});
