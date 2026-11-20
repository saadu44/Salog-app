'use strict';
// Builds a real instance of migrateGroupRostersOnce() (functions/index.js - the one-time, automatic
// startup migration for task #154's private-group-roster fix: see the big comment right above that
// function in index.js for the full why) against a FAKE Firestore that records every write it makes
// instead of a real database, so these tests can check exactly what gets written/deleted for a batch
// of groups in different starting states - already migrated, never migrated, mid-migration-retry,
// one bad group among good ones - without ever touching Firestore. Extracted byte-for-byte from the
// CURRENT functions/index.js, never a hand-copied reimplementation.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractMigrationSource() {
  const source = readIndexSource();
  return [extractBetween(source, 'async function migrateGroupRostersOnce', '\n\n// Host is explicit', INDEX_JS_PATH)];
}

// FieldValue.delete()'s real return value is an opaque SDK sentinel; a distinct, recognisable
// object stands in for it here so a test can assert "this field was told to be deleted" precisely.
const DELETE_SENTINEL = { __delete: true };
const FieldValue = { delete: () => DELETE_SENTINEL };

/** A fake groups/{id} document snapshot, same shape db.collection('groups').get() really returns:
 *  .id, .data(), and a .ref whose .collection('private').doc('roster') gives the roster document's
 *  fake ref - everything the code under test actually calls. */
function fakeGroupDoc(id, data) {
  const ref = {
    path: `groups/${id}`,
    collection(name) {
      if (name !== 'private') throw new Error(`fakeGroupDoc: unexpected subcollection ${name}`);
      return { doc(docId) { if (docId !== 'roster') throw new Error(`fakeGroupDoc: unexpected doc ${docId}`); return { path: `groups/${id}/private/roster` }; } };
    },
  };
  return { id, data: () => data, ref };
}

// A write recorded by the fake batch below: { kind: 'set' | 'update', path, data }.
function groupIdOfBatch(writes) {
  const upd = writes.find((w) => w.kind === 'update' && /^groups\/[^/]+$/.test(w.path));
  return upd ? upd.path.slice('groups/'.length) : null;
}

/** [groupDocs] is the array db.collection('groups').get() hands back. [failGroupIds] makes THAT one
 *  group's batch.commit() throw (MIGRATE-5), to check one bad group never aborts the whole scan nor
 *  loses the writes any OTHER group's own, separate batch already made. */
function makeDb(groupDocs, failGroupIds) {
  const writes = [];     // every write from every batch that actually committed, in commit order
  const commits = [];    // one entry per batch.commit() call (successful or not), each that batch's own writes
  function makeBatch() {
    const batchWrites = [];
    return {
      set(ref, data) { batchWrites.push({ kind: 'set', path: ref.path, data }); return this; },
      update(ref, data) { batchWrites.push({ kind: 'update', path: ref.path, data }); return this; },
      async commit() {
        commits.push(batchWrites.slice());
        const gid = groupIdOfBatch(batchWrites);
        if (failGroupIds && gid && failGroupIds.includes(gid)) throw new Error(`simulated commit failure for group ${gid}`);
        writes.push(...batchWrites);
      },
    };
  }
  return {
    collection(name) {
      if (name === 'groups') return { get: async () => ({ size: groupDocs.length, docs: groupDocs }) };
      if (name === 'users') {
        return {
          doc(uid) {
            return { collection(sub) {
              if (sub !== 'groupMemberships') throw new Error(`makeDb: unexpected users/{uid} subcollection ${sub}`);
              return { doc(gid) { return { path: `users/${uid}/groupMemberships/${gid}` }; } };
            } };
          },
        };
      }
      throw new Error(`makeDb: unexpected top-level collection ${name}`);
    },
    batch: makeBatch,
    _writes: writes,
    _commits: commits,
  };
}

function buildMigrationModule(groupDocs, failGroupIds) {
  const db = makeDb(groupDocs, failGroupIds);
  const mod = loadFreshModule(extractMigrationSource(), { db, FieldValue }, ['migrateGroupRostersOnce']);
  return { migrate: mod.migrateGroupRostersOnce, db };
}

module.exports = { buildMigrationModule, fakeGroupDoc, DELETE_SENTINEL };
