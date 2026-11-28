'use strict';
// The Firestore indexes of the project, 28-29 November 2026: firestore.indexes.json and the REAL
// tools/deploy-firestore-indexes.js that asks Firestore for them on every push to main.
// MOCKED: Firestore's own API is a stand-in (a fake fetch); nothing here reaches the network.
//   INDEX-1  the file in the repo is sound
//   INDEX-2  only what is missing is asked for; what the project already has is left as it is,
//            and nothing is ever deleted - an index made by hand included
//   INDEX-3  a refusal (no permission) is reported as a failure, not passed over; a list that cannot
//            be read stops everything before anything is asked for
//   INDEX-4  a faulty file is refused before any call is made
//   INDEX-5  the index of ONE field (for a query across every collection of one name): what the field
//            lacks is added to what it has - nothing it has is taken away; one that lacks nothing is
//            not touched; a refusal is a failure
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tool = require('../../../tools/deploy-firestore-indexes');

const ROOT = path.join(__dirname, '..', '..', '..');
const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8'));
const two = (group, a, b, dirB = 'DESCENDING') => ({ collectionGroup: group, queryScope: 'COLLECTION', fields: [{ fieldPath: a, order: 'ASCENDING' }, { fieldPath: b, order: dirB }] });
// a file of the tests' own, so that they do not depend on what the repo's file lists, or in what order
const file = { indexes: [two('posts', 'mediaType', 'timestamp'), two('posts', 'authorId', 'timestamp'), two('orders', 'buyerId', 'createdAt'), two('orders', 'sellerId', 'createdAt')] };
const NAME = (group, id) => `projects/p/databases/(default)/collectionGroups/${group}/indexes/${id}`;
// as Firestore reports an index: with its name, its state, and __name__ as a last field
const reported = (ix, id, state = 'READY') => ({ name: NAME(ix.collectionGroup, id), queryScope: ix.queryScope, state,
  fields: ix.fields.concat([{ fieldPath: '__name__', order: ix.fields[ix.fields.length - 1].order }]) });
// as Firestore reports one field's indexes
const fieldIx = (fieldPath, queryScope, how) => ({ queryScope, state: 'READY', fields: [Object.assign({ fieldPath }, how === 'CONTAINS' ? { arrayConfig: how } : { order: how })] });
const DEFAULTS = (f) => [fieldIx(f, 'COLLECTION', 'ASCENDING'), fieldIx(f, 'COLLECTION', 'DESCENDING'), fieldIx(f, 'COLLECTION', 'CONTAINS')];

function fakeFirestore({ existing = [], listStatus = 200, createStatus = 200, fields = {}, fieldStatus = 200, patchStatus = 200 } = {}) {
  const calls = [];
  const answer = (status, body) => ({ status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
    const field = /\/collectionGroups\/([A-Za-z0-9_]+)\/fields\/([A-Za-z0-9_]+)/.exec(url);
    if (field && method === 'GET') return fieldStatus === 200 ? answer(200, { name: url, indexConfig: { indexes: fields[`${field[1]}.${field[2]}`] || DEFAULTS(field[2]), usesAncestorConfig: !fields[`${field[1]}.${field[2]}`] } }) : answer(fieldStatus, { error: { message: 'Permission denied' } });
    if (field && method === 'PATCH') return patchStatus === 200 ? answer(200, { name: 'operations/f' }) : answer(patchStatus, { error: { message: 'The caller does not have permission' } });
    // as the real API answered on main: any page size is refused when all collections are asked for at once
    if (method === 'GET' && /pageSize=/.test(url)) return answer(400, { error: { message: 'Invalid page size. Only 0 is supported.' } });
    if (method === 'GET') return listStatus === 200 ? answer(200, { indexes: existing }) : answer(listStatus, { error: { message: 'Permission denied on resource project p' } });
    return createStatus === 200 ? answer(200, { name: 'operations/x' }) : answer(createStatus, { error: { message: 'The caller does not have permission' } });
  };
  return { fetch, calls };
}
const runWith = async (fake, f = file) => { const lines = []; const done = await tool.run({ projectId: 'p', token: 't0k', file: f, fetch: fake.fetch, log: (m) => lines.push(m) }); return { done, lines }; };
const NONE = { fieldsAsked: 0, fieldsPresent: 0 };

describe('Firestore indexes', () => {
  it('INDEX-1: firestore.indexes.json is sound, and firebase.json points at it', () => {
    assert.deepStrictEqual(tool.problemsOf(real), []);
    assert.ok(real.indexes.length >= 16);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8')).firestore.indexes, 'firestore.indexes.json');
    assert.ok(real.indexes.some((ix) => tool.keyOf(ix) === 'posts|COLLECTION|mediaType:ASCENDING,timestamp:DESCENDING'));
    // the three single fields that queries across collections need
    assert.deepStrictEqual(real.fieldOverrides.map((o) => `${o.collectionGroup}.${o.fieldPath}`).sort(), ['messages.messageType', 'team.adminIds', 'team.editorIds']);
    for (const o of real.fieldOverrides) {
      assert.ok(o.indexes.some((x) => x.queryScope === 'COLLECTION_GROUP'), `${o.fieldPath}: the one it is listed for`);
      // ...and what Firestore gives every field by itself is listed too, so that nothing is taken away
      for (const how of ['ASCENDING', 'DESCENDING', 'CONTAINS']) assert.ok(o.indexes.some((x) => x.queryScope === 'COLLECTION' && (x.order || x.arrayConfig) === how), `${o.fieldPath}: ${how}`);
    }
  });

  it('INDEX-2: only the missing ones are asked for; nothing is deleted or changed', async () => {
    const byHand = { name: NAME('products', 'h1'), queryScope: 'COLLECTION', state: 'READY', fields: [{ fieldPath: 'sellerId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }, { fieldPath: '__name__', order: 'DESCENDING' }] };
    const fake = fakeFirestore({ existing: [reported(file.indexes[0], 'a1'), reported(file.indexes[1], 'a2', 'CREATING'), byHand] });
    const { done, lines } = await runWith(fake);
    assert.deepStrictEqual(done, Object.assign({ created: 2, present: 2, notInFile: 1 }, NONE, { failed: 0 }));
    const posts = fake.calls.filter((c) => c.method === 'POST');
    assert.deepStrictEqual(fake.calls.map((c) => c.method).filter((m) => m !== 'GET' && m !== 'POST'), [], 'no DELETE, no PATCH');
    assert.deepStrictEqual(posts.map((c) => c.body), file.indexes.slice(2).map((ix) => ({ queryScope: ix.queryScope, fields: ix.fields })));
    assert.ok(posts.every((c) => c.url.endsWith('/projects/p/databases/(default)/collectionGroups/orders/indexes') && c.auth === 'Bearer t0k'));
    assert.ok(lines.some((l) => l === 'there already (CREATING): ' + tool.keyOf(file.indexes[1])), 'one still being built is not asked for again');
    assert.ok(lines.some((l) => l.startsWith('in the project but not in the file - left alone: products|')));
    // everything there: no call but the list
    const all = fakeFirestore({ existing: file.indexes.map((ix, i) => reported(ix, 'x' + i)) });
    assert.deepStrictEqual((await runWith(all)).done, Object.assign({ created: 0, present: 4, notInFile: 0 }, NONE, { failed: 0 }));
    assert.strictEqual(all.calls.length, 1);
    // "already exists" in answer to a request (two runs at once) is not a failure
    assert.strictEqual((await runWith(fakeFirestore({ createStatus: 409 }))).done.failed, 0);
  });

  it('INDEX-3: a refusal is a failure with its reason; an unreadable list stops before anything is asked for', async () => {
    const refused = await runWith(fakeFirestore({ createStatus: 403 }));
    assert.strictEqual(refused.done.failed, 4);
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
    const badField = (o) => tool.problemsOf({ indexes: [], fieldOverrides: [o] });
    assert.strictEqual(badField({ collectionGroup: 'team', fieldPath: 'a/b', indexes: [{ queryScope: 'COLLECTION', order: 'ASCENDING' }] }).length, 1);
    assert.strictEqual(badField({ collectionGroup: 'team', fieldPath: 'adminIds', indexes: [] }).length, 1);
    assert.strictEqual(badField({ collectionGroup: 'team', fieldPath: 'adminIds', indexes: [{ queryScope: 'COLLECTION_GROUP' }] }).length, 1);
    const fake = fakeFirestore();
    await assert.rejects(runWith(fake, { indexes: [file.indexes[0], file.indexes[0]] }), /firestore\.indexes\.json: index 2: listed twice/);
    assert.strictEqual(fake.calls.length, 0);
  });

  it('INDEX-5: one field - what it lacks is added to what it has; one that lacks nothing is not touched; a refusal is a failure', async () => {
    const wanted = { collectionGroup: 'team', fieldPath: 'adminIds', indexes: [
      { queryScope: 'COLLECTION', order: 'ASCENDING' }, { queryScope: 'COLLECTION', order: 'DESCENDING' }, { queryScope: 'COLLECTION', arrayConfig: 'CONTAINS' }, { queryScope: 'COLLECTION_GROUP', arrayConfig: 'CONTAINS' }] };
    const f = { indexes: [], fieldOverrides: [wanted] };
    // as Firestore has every field to begin with: the three of its own
    const fresh = fakeFirestore();
    const first = await runWith(fresh, f);
    assert.deepStrictEqual(first.done, { created: 0, present: 0, notInFile: 0, fieldsAsked: 1, fieldsPresent: 0, failed: 0 });
    const patch = fresh.calls.find((c) => c.method === 'PATCH');
    assert.ok(patch.url.endsWith('/projects/p/databases/(default)/collectionGroups/team/fields/adminIds?updateMask=indexConfig'));
    assert.deepStrictEqual(patch.body, { indexConfig: { indexes: [
      { queryScope: 'COLLECTION', fields: [{ fieldPath: 'adminIds', order: 'ASCENDING' }] },
      { queryScope: 'COLLECTION', fields: [{ fieldPath: 'adminIds', order: 'DESCENDING' }] },
      { queryScope: 'COLLECTION', fields: [{ fieldPath: 'adminIds', arrayConfig: 'CONTAINS' }] },
      { queryScope: 'COLLECTION_GROUP', fields: [{ fieldPath: 'adminIds', arrayConfig: 'CONTAINS' }] },
    ] } });
    assert.deepStrictEqual(first.lines, ['asked for (Firestore is building it): field team.adminIds + COLLECTION_GROUP:CONTAINS']);

    // the field already has it, and one more made by hand: nothing is sent
    const byHand = fieldIx('adminIds', 'COLLECTION_GROUP', 'ASCENDING');
    const has = fakeFirestore({ fields: { 'team.adminIds': DEFAULTS('adminIds').concat([fieldIx('adminIds', 'COLLECTION_GROUP', 'CONTAINS'), byHand]) } });
    assert.deepStrictEqual((await runWith(has, f)).done, { created: 0, present: 0, notInFile: 0, fieldsAsked: 0, fieldsPresent: 1, failed: 0 });
    assert.deepStrictEqual(has.calls.map((c) => c.method), ['GET', 'GET']);

    // it has one made by hand and lacks ours: ours is added, the one made by hand is sent back with it
    const mixed = fakeFirestore({ fields: { 'team.adminIds': DEFAULTS('adminIds').concat([byHand]) } });
    await runWith(mixed, f);
    const sent = mixed.calls.find((c) => c.method === 'PATCH').body.indexConfig.indexes.map((x) => `${x.queryScope}:${x.fields[0].order || x.fields[0].arrayConfig}`);
    assert.deepStrictEqual(sent, ['COLLECTION:ASCENDING', 'COLLECTION:DESCENDING', 'COLLECTION:CONTAINS', 'COLLECTION_GROUP:ASCENDING', 'COLLECTION_GROUP:CONTAINS']);

    // refused, or unreadable: a failure with its reason
    const refused = await runWith(fakeFirestore({ patchStatus: 403 }), f);
    assert.strictEqual(refused.done.failed, 1);
    assert.deepStrictEqual(refused.lines, ['FAILED (403) field team.adminIds: The caller does not have permission']);
    const unread = fakeFirestore({ fieldStatus: 403 });
    assert.strictEqual((await runWith(unread, f)).done.failed, 1);
    assert.ok(!unread.calls.some((c) => c.method === 'PATCH'), 'a field that could not be read is not written');
  });
});
