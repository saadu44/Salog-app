'use strict';
// Builds a real instance of migrateGroupRostersOnce() (functions/index.js - the one-time, automatic
// startup migration for task #154's private-group-roster fix, batch-limit-hardened per task #162:
// see the big comment right above that function in index.js for the full why) against a FAKE
// Firestore that records every write it makes instead of a real database, so these tests can check
// exactly what gets written/deleted, in what order and in how many separate batches, for a batch of
// groups in different starting states - already migrated, never migrated, huge (spanning several
// reverse-index chunks), mid-migration-retry, one bad group among good ones - without ever touching
// Firestore. Extracted byte-for-byte from the CURRENT functions/index.js, never a hand-copied
// reimplementation.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractMigrationSource() {
  const source = readIndexSource();
  return [extractBetween(source, 'async function migrateGroupRostersOnce', '\n\n// Host is explicit', INDEX_JS_PATH)];
}

// FieldValue.delete()'s real return value is an opaque SDK sentinel; a distinct, recognisable object
// stands in for it here so a test can assert "this field was told to be deleted" precisely.
const DELETE_SENTINEL = { __delete: true };
const FieldValue = { delete: () => DELETE_SENTINEL };

/** A fake groups/{id} document snapshot, same shape db.collection('groups').get() really returns:
 *  .id, .data(), and a .ref whose .collection('private').doc('roster') gives the roster document's
 *  fake ref - everything the code under test actually calls. Every write goes through
 *  batch.set(ref, data)/batch.update(ref, data), never a direct ref.set() call; the roster ref also
 *  answers .get(), since the migration now reads the roster first and never overwrites one that is
 *  already there (security audit 2026-11-25). [existingRoster], when given, is a roster document
 *  that already exists before the migration runs - a group the old admin "remove member" left with
 *  stale lists on its public document, or one whose roster was already emptied. Without it the
 *  roster does not exist until the migration itself commits one.
 *  [createdMs] stands in for the snapshot's real createTime - when Firestore itself first saw the
 *  document, which nobody writing the document can choose. The migration only believes the lists on
 *  a public document for a group older than the roster split; the default here (2026-11-10) is such a
 *  group, which is what every test of the original migration is about. Pass AFTER_SPLIT_MS for a
 *  group made since, or null for a snapshot with no createTime at all. */
const BEFORE_SPLIT_MS = Date.UTC(2026, 10, 10);
const AFTER_SPLIT_MS = Date.UTC(2026, 10, 24);
function fakeGroupDoc(id, data, existingRoster, createdMs) {
  const rosterPath = `groups/${id}/private/roster`;
  const ref = {
    path: `groups/${id}`,
    _rosterGet: null,   // wired up by makeDb() below, so a read sees what that db has committed so far
    collection(name) {
      if (name !== 'private') throw new Error(`fakeGroupDoc: unexpected subcollection ${name}`);
      return { doc(docId) {
        if (docId !== 'roster') throw new Error(`fakeGroupDoc: unexpected doc ${docId}`);
        return { path: rosterPath, get: async () => (ref._rosterGet ? ref._rosterGet(rosterPath) : { exists: false, data: () => undefined }) };
      } };
    },
  };
  const ms = createdMs === undefined ? BEFORE_SPLIT_MS : createdMs;
  const snap = { id, data: () => data, ref, _seedRoster: existingRoster || null };
  if (ms !== null) snap.createTime = { toMillis: () => ms };
  return snap;
}

// Which group (if any) a batch's writes belong to - every write the migration ever makes has a path
// that is either groups/{gid}, groups/{gid}/private/roster, or users/{uid}/groupMemberships/{gid}.
// The current migration never mixes two different groups' writes in one batch, so the first match is
// always the whole answer.
function groupIdOfWrites(writes) {
  for (const w of writes) {
    let m = /^groups\/([^/]+)(?:\/private\/roster)?$/.exec(w.path);
    if (m) return m[1];
    m = /^users\/[^/]+\/groupMemberships\/([^/]+)$/.exec(w.path);
    if (m) return m[1];
  }
  return null;
}

/** [groupDocs] is the array db.collection('groups').get() hands back. [failSpecs] is an optional
 *  { [groupId]: commitNumber } map: for that group, its Nth commit() call (1-indexed, counting only
 *  commits that touch that group's own writes - so 1 = the roster-create step, the following ones =
 *  each reverse-index chunk in order, and the last one = the public-doc field delete) throws instead
 *  of succeeding. Lets a test aim a simulated failure at a specific step of a specific group's
 *  migration, to check that steps before it are kept and steps at/after it never land. */
function makeDb(groupDocs, failSpecs) {
  const writes = [];           // every write from every batch that actually committed, in commit order
  const commits = [];          // one entry per attempted batch.commit() (successful or not), that batch's own writes
  const commitCounts = {};     // groupId -> how many of ITS commits have been attempted so far
  const rosters = new Map();   // roster path -> its current data: seeded ones, then whatever a commit set
  const reads = [];            // every roster path the code under test read, in order
  for (const g of groupDocs) {
    if (g._seedRoster) rosters.set(`groups/${g.id}/private/roster`, g._seedRoster);
    g.ref._rosterGet = (p) => { reads.push(p); return { exists: rosters.has(p), data: () => rosters.get(p) }; };
  }
  function makeBatch() {
    const batchWrites = [];
    return {
      set(ref, data) { batchWrites.push({ kind: 'set', path: ref.path, data }); return this; },
      update(ref, data) { batchWrites.push({ kind: 'update', path: ref.path, data }); return this; },
      async commit() {
        commits.push(batchWrites.slice());
        const gid = groupIdOfWrites(batchWrites);
        if (gid) {
          commitCounts[gid] = (commitCounts[gid] || 0) + 1;
          const failAt = failSpecs && failSpecs[gid];
          if (failAt && commitCounts[gid] === failAt) {
            throw new Error(`simulated commit failure for group ${gid} (its commit #${failAt})`);
          }
        }
        writes.push(...batchWrites);
        for (const w of batchWrites) if (w.kind === 'set' && w.path.endsWith('/private/roster')) rosters.set(w.path, w.data);
      },
    };
  }
  return {
    collection(name) {
      if (name === 'groups') return { get: async () => ({ size: groupDocs.length, docs: groupDocs }) };
      if (name === 'users') {
        return { doc(uid) { return { collection(sub) {
          if (sub !== 'groupMemberships') throw new Error(`makeDb: unexpected users/{uid} subcollection ${sub}`);
          return { doc(gid) { return { path: `users/${uid}/groupMemberships/${gid}` }; } };
        } }; } };
      }
      throw new Error(`makeDb: unexpected top-level collection ${name}`);
    },
    batch: makeBatch,
    _writes: writes,
    _commits: commits,
    _rosterReads: reads,
    _rosters: rosters,
    _commitCountFor(gid) { return commitCounts[gid] || 0; },
  };
}

function buildMigrationModule(groupDocs, failSpecs) {
  const db = makeDb(groupDocs, failSpecs);
  const mod = loadFreshModule(extractMigrationSource(), { db, FieldValue }, ['migrateGroupRostersOnce']);
  return { migrate: mod.migrateGroupRostersOnce, db };
}

module.exports = { buildMigrationModule, fakeGroupDoc, DELETE_SENTINEL, BEFORE_SPLIT_MS, AFTER_SPLIT_MS };
