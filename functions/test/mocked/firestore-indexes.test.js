'use strict';
// The Firestore indexes of the project, 28 November 2026: firestore.indexes.json and the REAL
// tools/deploy-firestore-indexes.js that asks Firestore for them on every push to main.
// MOCKED: Firestore's own API is a stand-in (a fake fetch); nothing here reaches the network.
//   INDEX-1  the file in the repo is sound
//   INDEX-2  only what is missing is asked for; what the project already has is left as it is,
//            and nothing is ever deleted - an index made by hand included
//   INDEX-3  a refusal (no permission) is reported as a failure, not passed over; a list that cannot
//            be read stops everything before anything is asked for
//   INDEX-4  a faulty file is refused before any call is made
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tool = require('../../../tools/deploy-firestore-indexes');

const ROOT = path.join(__dirname, '..', '..', '..');
const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8'));
const NAME = (group, id) => `projects/p/databases/(default)/collectionGroups/${group}/indexes/${id}`;
// as Firestore reports an index: with its name, its state, and __name__ as a last field
const reported = (ix, id, state = 'READY') => ({ name: NAME(ix.collectionGroup, id), queryScope: ix.queryScope, state,
  fields: ix.fields.concat([{ fieldPath: '__name__', order: ix.fields[ix.fields.length - 1].order }]) });

function fakeFirestore({ existing = [], listStatus = 200, createStatus = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
    // as the real API answered on main: any page size is refused when all collections are asked for at once
    if (method === 'GET' && /pageSize=/.test(url)) return { status: 400, json: async () => ({ error: { message: 'Invalid page size. Only 0 is supported.' } }) };
    if (method === 'GET') return { status: listStatus, json: async () => (listStatus === 200 ? { indexes: existing } : { error: { message: 'Permission denied on resource project p' } }) };
    return { status: createStatus, json: async () => (createStatus === 200 ? { name: 'operations/x' } : { error: { message: 'The caller does not have permission' } }) };
  };
  return { fetch, calls };
}
const runWith = async (fake, f = file) => { const lines = []; const done = await tool.run({ projectId: 'p', token: 't0k', file: f, fetch: fake.fetch, log: (m) => lines.push(m) }); return { done, lines }; };

describe('Firestore indexes', () => {
  it('INDEX-1: firestore.indexes.json is sound, and firebase.json points at it', () => {
    assert.deepStrictEqual(tool.problemsOf(file), []);
    assert.ok(file.indexes.length >= 4);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8')).firestore.indexes, 'firestore.indexes.json');
    assert.ok(file.indexes.some((ix) => tool.keyOf(ix) === 'posts|COLLECTION|mediaType:ASCENDING,timestamp:DESCENDING'));
  });

  it('INDEX-2: only the missing ones are asked for; nothing is deleted or changed', async () => {
    const byHand = { name: NAME('products', 'h1'), queryScope: 'COLLECTION', state: 'READY', fields: [{ fieldPath: 'sellerId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }, { fieldPath: '__name__', order: 'DESCENDING' }] };
    const fake = fakeFirestore({ existing: [reported(file.indexes[0], 'a1'), reported(file.indexes[1], 'a2', 'CREATING'), byHand] });
    const { done, lines } = await runWith(fake);
    assert.deepStrictEqual(done, { created: file.indexes.length - 2, present: 2, notInFile: 1, failed: 0 });
    const posts = fake.calls.filter((c) => c.method === 'POST');
    assert.deepStrictEqual(fake.calls.map((c) => c.method).filter((m) => m !== 'GET' && m !== 'POST'), [], 'no DELETE, no PATCH');
    assert.deepStrictEqual(posts.map((c) => c.body), file.indexes.slice(2).map((ix) => ({ queryScope: ix.queryScope, fields: ix.fields })));
    assert.ok(posts.every((c) => c.url.endsWith('/projects/p/databases/(default)/collectionGroups/orders/indexes') && c.auth === 'Bearer t0k'));
    assert.ok(lines.some((l) => l === 'there already (CREATING): ' + tool.keyOf(file.indexes[1])), 'one still being built is not asked for again');
    assert.ok(lines.some((l) => l.startsWith('in the project but not in the file - left alone: products|')));
    // everything there: no call but the list
    const all = fakeFirestore({ existing: file.indexes.map((ix, i) => reported(ix, 'x' + i)) });
    assert.deepStrictEqual((await runWith(all)).done, { created: 0, present: file.indexes.length, notInFile: 0, failed: 0 });
    assert.strictEqual(all.calls.length, 1);
    // "already exists" in answer to a request (two runs at once) is not a failure
    assert.strictEqual((await runWith(fakeFirestore({ createStatus: 409 }))).done.failed, 0);
  });

  it('INDEX-3: a refusal is a failure with its reason; an unreadable list stops before anything is asked for', async () => {
    const refused = await runWith(fakeFirestore({ createStatus: 403 }));
    assert.strictEqual(refused.done.failed, file.indexes.length);
    assert.strictEqual(refused.done.created, 0);
    assert.ok(refused.lines.every((l) => /^FAILED \(403\) .*: The caller does not have permission$/.test(l)));
    const blind = fakeFirestore({ listStatus: 403 });
    await assert.rejects(runWith(blind), /^Error: the project's indexes could not be listed \(403\): Permission denied on resource project p$/);
    assert.strictEqual(blind.calls.length, 1);
  });

  it('INDEX-4: a faulty file is refused before any call', async () => {
    const bad = (ix) => tool.problemsOf({ indexes: [ix] });
    assert.strictEqual(bad({ collectionGroup: 'a/b', queryScope: 'COLLECTION', fields: [] }).length, 1);
    assert.strictEqual(bad({ collectionGroup: 'orders', queryScope: 'COLLECTION', fields: [{ fieldPath: 'buyerId', order: 'ASCENDING' }] }).length, 1);
    assert.strictEqual(bad({ collectionGroup: 'orders', queryScope: 'EVERYWHERE', fields: [{ fieldPath: 'a', order: 'ASCENDING' }, { fieldPath: 'b', order: 'DOWN' }] }).length, 2);
    assert.deepStrictEqual(tool.problemsOf({ indexes: [file.indexes[0], file.indexes[0]] }), ['index 2: listed twice']);
    assert.deepStrictEqual(tool.problemsOf({}), ['"indexes" must be a list']);
    const fake = fakeFirestore();
    await assert.rejects(runWith(fake, { indexes: [file.indexes[0], file.indexes[0]] }), /firestore\.indexes\.json: index 2: listed twice/);
    assert.strictEqual(fake.calls.length, 0);
  });
});
