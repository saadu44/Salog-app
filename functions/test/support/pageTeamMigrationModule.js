'use strict';
// Builds a real instance of migratePageTeamsOnce() (functions/index.js - the one-time, automatic
// startup migration behind task #164's page-team-privacy fix: see the big comment right above that
// function in index.js, and ../../firestore.rules' own comment on pages/{pageId}/team/roster) against
// a FAKE Firestore that records every write it makes instead of a real database. Extracted
// byte-for-byte from the CURRENT functions/index.js, never a hand-copied reimplementation.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractMigrationSource() {
  const source = readIndexSource();
  return [extractBetween(source, 'async function migratePageTeamsOnce', '\n\n// Host is explicit', INDEX_JS_PATH)];
}

const DELETE_SENTINEL = { __delete: true };
const FieldValue = { delete: () => DELETE_SENTINEL };

/** A fake pages/{id} document snapshot, same shape db.collection('pages').get() really returns. */
function fakePageDoc(id, data) {
  const ref = {
    path: `pages/${id}`,
    collection(name) {
      if (name !== 'team') throw new Error(`fakePageDoc: unexpected subcollection ${name}`);
      return { doc(docId) { if (docId !== 'roster') throw new Error(`fakePageDoc: unexpected doc ${docId}`); return { path: `pages/${id}/team/roster` }; } };
    },
  };
  return { id, data: () => data, ref };
}

function pageIdOfWrites(writes) {
  for (const w of writes) {
    const m = /^pages\/([^/]+)(?:\/team\/roster)?$/.exec(w.path);
    if (m) return m[1];
  }
  return null;
}

/** [failSpecs] is an optional { [pageId]: commitNumber } map: for that page, its Nth commit()
 *  (1-indexed, counting only commits touching that page's own writes - 1 = the roster create [only
 *  present if there was anything to migrate], the next/only one = the public-doc field delete)
 *  throws instead of succeeding. */
function makeDb(pageDocs, failSpecs) {
  const writes = [];
  const commits = [];
  const commitCounts = {};
  function makeBatch() {
    const batchWrites = [];
    return {
      set(ref, data) { batchWrites.push({ kind: 'set', path: ref.path, data }); return this; },
      update(ref, data) { batchWrites.push({ kind: 'update', path: ref.path, data }); return this; },
      async commit() {
        commits.push(batchWrites.slice());
        const pid = pageIdOfWrites(batchWrites);
        if (pid) {
          commitCounts[pid] = (commitCounts[pid] || 0) + 1;
          const failAt = failSpecs && failSpecs[pid];
          if (failAt && commitCounts[pid] === failAt) throw new Error(`simulated commit failure for page ${pid} (its commit #${failAt})`);
        }
        writes.push(...batchWrites);
      },
    };
  }
  return {
    collection(name) {
      if (name !== 'pages') throw new Error(`makeDb: unexpected top-level collection ${name}`);
      return { get: async () => ({ size: pageDocs.length, docs: pageDocs }) };
    },
    batch: makeBatch,
    _writes: writes,
    _commits: commits,
  };
}

function buildPageTeamMigrationModule(pageDocs, failSpecs) {
  const db = makeDb(pageDocs, failSpecs);
  const mod = loadFreshModule(extractMigrationSource(), { db, FieldValue }, ['migratePageTeamsOnce']);
  return { migrate: mod.migratePageTeamsOnce, db };
}

module.exports = { buildPageTeamMigrationModule, fakePageDoc, DELETE_SENTINEL };
