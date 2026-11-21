'use strict';
// REAL executed regression test for migratePageTeamsOnce() in functions/index.js - the one-time,
// automatic startup migration behind task #164's page-team-privacy fix (see the big comment right
// above that function in index.js, and ../support/pageTeamMigrationModule.js). Like the group-roster
// and voice migrations, this has no other safety net - no Firestore emulator, and it is never called
// from a client request - these are the only real, executed checks it gets before it runs against
// the live database on every deploy.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildPageTeamMigrationModule, fakePageDoc, DELETE_SENTINEL } = require('../support/pageTeamMigrationModule');

describe('migratePageTeamsOnce', () => {
  it('PAGEMIG-1: a never-migrated page gets a team/roster document holding exactly its old adminIds/editorIds', async () => {
    const p = fakePageDoc('p1', { name: 'Tomato Farm Shop', adminIds: ['alice'], editorIds: ['bob', 'carol'] });
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    const rosterWrite = db._writes.find((w) => w.kind === 'set' && w.path === 'pages/p1/team/roster');
    assert.ok(rosterWrite, 'expected a set on pages/p1/team/roster');
    assert.deepEqual(rosterWrite.data, { adminIds: ['alice'], editorIds: ['bob', 'carol'] });
  });

  it('PAGEMIG-2: the same migration deletes adminIds/editorIds off the public page document (the actual fix, not just a copy)', async () => {
    const p = fakePageDoc('p1', { name: 'Tomato Farm Shop', adminIds: ['alice'], editorIds: ['bob'] });
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    const publicUpdate = db._writes.find((w) => w.kind === 'update' && w.path === 'pages/p1');
    assert.ok(publicUpdate, 'expected an update on pages/p1 itself');
    assert.deepEqual(publicUpdate.data, { adminIds: DELETE_SENTINEL, editorIds: DELETE_SENTINEL });
  });

  it('PAGEMIG-3: the roster is created in its own commit, strictly before the public-doc field-delete commit', async () => {
    const p = fakePageDoc('p1', { adminIds: ['alice'], editorIds: [] });
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    const rosterIdx = db._commits.findIndex((writes) => writes.some((w) => w.path === 'pages/p1/team/roster'));
    const deleteIdx = db._commits.findIndex((writes) => writes.some((w) => w.kind === 'update' && w.path === 'pages/p1'));
    assert.notStrictEqual(rosterIdx, -1);
    assert.notStrictEqual(deleteIdx, -1);
    assert.ok(rosterIdx < deleteIdx, 'the roster must exist before the public doc loses its old fields');
  });

  it('PAGEMIG-4: a page with only adminIds (no editorIds field at all) still migrates, with editorIds defaulting to an empty list', async () => {
    const p = fakePageDoc('p1', { adminIds: ['alice'] });   // no editorIds key at all
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    const roster = db._writes.find((w) => w.path === 'pages/p1/team/roster');
    assert.deepEqual(roster.data, { adminIds: ['alice'], editorIds: [] });
  });

  it('PAGEMIG-5: a page with neither field at all (already migrated, or created after this fix, or never had a team) is fully skipped - no writes, no commits', async () => {
    const already = fakePageDoc('p2', { name: 'Already done' });   // no adminIds, no editorIds
    const { migrate, db } = buildPageTeamMigrationModule([already]);
    await migrate();
    assert.deepEqual(db._writes, []);
    assert.deepEqual(db._commits, []);
  });

  it('PAGEMIG-6: a page whose adminIds/editorIds are BOTH present but empty gets its old fields deleted, with no pointless empty roster document created', async () => {
    const p = fakePageDoc('p3', { adminIds: [], editorIds: [] });
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    assert.ok(!db._writes.some((w) => w.path === 'pages/p3/team/roster'), 'an empty team needs no roster document - absence already means "nobody but the owner"');
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'pages/p3'), 'the (empty) fields must still be cleaned up off the public document');
    assert.strictEqual(db._commits.length, 1, 'only the delete commit - no roster commit at all');
  });

  it('PAGEMIG-7: a non-string entry anywhere in adminIds/editorIds (corrupt data) is dropped rather than copied onto the new roster or crashing the scan', async () => {
    const p = fakePageDoc('p1', { adminIds: ['alice', 42, null], editorIds: [undefined, 'bob', {}] });
    const { migrate, db } = buildPageTeamMigrationModule([p]);
    await migrate();
    const roster = db._writes.find((w) => w.path === 'pages/p1/team/roster');
    assert.deepEqual(roster.data, { adminIds: ['alice'], editorIds: ['bob'] });
  });

  it('PAGEMIG-8: one page whose roster-create commit fails does not stop another page from migrating, and the function itself does not throw', async () => {
    const bad = fakePageDoc('bad1', { adminIds: ['eve'], editorIds: [] });
    const good = fakePageDoc('good1', { adminIds: ['frank'], editorIds: [] });
    const { migrate, db } = buildPageTeamMigrationModule([bad, good], { bad1: 1 });
    await assert.doesNotReject(() => migrate());
    assert.ok(db._writes.some((w) => w.path === 'pages/good1/team/roster'));
    assert.ok(!db._writes.some((w) => w.path === 'pages/bad1/team/roster'));
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'pages/bad1'), 'bad1 must not be marked done either');
  });

  it('PAGEMIG-9: if the roster-create commit fails, the old adminIds/editorIds are NOT deleted - the exposure stays fixable, retried on the next restart', async () => {
    const p = fakePageDoc('p1', { adminIds: ['alice'], editorIds: ['bob'] });
    const { migrate, db } = buildPageTeamMigrationModule([p], { p1: 1 });
    await assert.doesNotReject(() => migrate());
    assert.ok(!db._writes.some((w) => w.path === 'pages/p1/team/roster'));
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'pages/p1'), 'a half-finished migration must never delete the only existing copy of the team');
  });

  it('PAGEMIG-10: several never-migrated pages all migrate independently in one call, a mix of admin-only, editor-only and full teams', async () => {
    const docs = [
      fakePageDoc('a', { adminIds: ['u1'] }),
      fakePageDoc('b', { editorIds: ['u2', 'u3'] }),
      fakePageDoc('c', { name: 'already migrated' }),
    ];
    const { migrate, db } = buildPageTeamMigrationModule(docs);
    await migrate();
    assert.deepEqual(db._writes.find((w) => w.path === 'pages/a/team/roster').data, { adminIds: ['u1'], editorIds: [] });
    assert.deepEqual(db._writes.find((w) => w.path === 'pages/b/team/roster').data, { adminIds: [], editorIds: ['u2', 'u3'] });
    assert.ok(!db._writes.some((w) => w.path === 'pages/c/team/roster'));
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'pages/c'), 'c was already migrated and must be left alone entirely');
  });

  it('PAGEMIG-11: a failure listing pages at all is swallowed, not thrown - a startup migration must never crash the server', async () => {
    const { migrate, db } = buildPageTeamMigrationModule([]);
    db.collection = () => ({ get: async () => { throw new Error('simulated Firestore outage'); } });
    await assert.doesNotReject(() => migrate());
  });
});
