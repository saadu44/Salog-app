'use strict';
// Lists that mean "the newest N" or "the N waiting longest", 29 November 2026. The REAL listInOrder()
// and newestPostIds() of functions/index.js. They ask Firestore for the documents in order (which
// needs the indexes of firestore.indexes.json); before, they took any N and put only those in order.
// MOCKED: Firestore is the stand-in, answering in order and leaving out a document that has no value
// to order by, as Firestore does (db.realOrder).
//   ORDER-1  the newest are the newest of ALL of them, not of the first N by id; oldest-first the same
//   ORDER-2  if the ordered query is refused (no index), the old way answers - nothing fails
//   ORDER-3  a document with nothing to order by is in no ordered answer: when Firestore counts more
//            than came back, the old way answers, and that document is on the list
//   ORDER-4  one of several values (the two "resolved" states of a dispute)
//   ORDER-5  a person's posts: the newest 60 and the true count past 1000; the same two fallbacks
//   ORDER-6  every index these lists need is in firestore.indexes.json
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeMockFirestore } = require('../support/mockFirestore');
const { loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
const SRC = extractBetween(s, 'async function newestPostIds(field, id) {', '\n// The same for a Page: its newest posts', INDEX_JS_PATH);
function build(docs) {
  const db = makeMockFirestore(docs); db.realOrder = true;
  const logged = [];
  const mod = loadFreshModule([SRC], { db, console: { error: (...a) => logged.push(a.join(' ')) } }, ['newestPostIds', 'listInOrder']);
  return { db, mod, logged };
}
// refuses any query on `col` that both filters and orders, as Firestore does when the index is not there
function withoutIndex(db, col) {
  const real = db.collection; let refused = 0;
  db.collection = (name) => {
    const c = real(name); if (name !== col) return c;
    const realWhere = c.where;
    c.where = (...a) => {
      const q = realWhere(...a), realOrderBy = q.orderBy;
      q.orderBy = (field, dir) => {
        if (field === '__name__') return realOrderBy(field, dir);
        const failing = { select: () => failing, limit: () => failing, get: async () => { refused++; throw new Error('9 FAILED_PRECONDITION: The query requires an index.'); } };
        return failing;
      };
      return q;
    };
    return c;
  };
  return () => refused;
}
// 150 tickets of one person; ids in the opposite order to their times, so "the first by id" are the oldest
const tickets = () => {
  const docs = {};
  for (let i = 0; i < 150; i++) docs[`support_tickets/t${String(i).padStart(3, '0')}`] = { userId: 'ada', status: i % 2 ? 'OPEN' : 'CLOSED', lastMessageAt: 1000 + i };
  docs['support_tickets/zz'] = { userId: 'bola', status: 'OPEN', lastMessageAt: 99999 };
  return docs;
};
const ids = (docs) => docs.map((d) => d.id);

describe('Lists in order', () => {
  it('ORDER-1: the newest 50 of all 150 (the old way gave the 50 oldest here); the 3 waiting longest', async () => {
    const { mod, logged } = build(tickets());
    const newest = await mod.listInOrder('support_tickets', 'userId', 'ada', 'lastMessageAt', 'desc', 50);
    assert.deepStrictEqual(ids(newest).slice(0, 3), ['t149', 't148', 't147']);
    assert.strictEqual(newest.length, 50);
    assert.strictEqual(ids(newest)[49], 't100');
    assert.deepStrictEqual(ids(await mod.listInOrder('support_tickets', 'status', 'OPEN', 'lastMessageAt', 'asc', 3)), ['t001', 't003', 't005']);
    assert.deepStrictEqual(ids(await mod.listInOrder('support_tickets', 'userId', 'nobody', 'lastMessageAt', 'desc', 50)), []);
    assert.deepStrictEqual(logged, []);
  });

  it('ORDER-2: the ordered query refused -> the old way: any `unordered` of them, put in order; nothing thrown', async () => {
    const { db, mod, logged } = build(tickets());
    const refused = withoutIndex(db, 'support_tickets');
    const got = await mod.listInOrder('support_tickets', 'userId', 'ada', 'lastMessageAt', 'desc', 30, 100);
    assert.strictEqual(refused(), 1);
    assert.deepStrictEqual(ids(got).slice(0, 2), ['t099', 't098'], 'the newest among the first 100 by id - as it was before');
    assert.strictEqual(got.length, 30);
    assert.match(logged[0], /^support_tickets by userId: the ordered query failed, reading without order - 9 FAILED_PRECONDITION/);
  });

  it('ORDER-3: a document with nothing to order by is not lost - the count shows it missing, and the old way answers', async () => {
    const docs = { 'disputes/d1': { status: 'OPEN', createdAt: 30 }, 'disputes/d2': { status: 'OPEN', createdAt: 10 }, 'disputes/old': { status: 'OPEN' }, 'disputes/done': { status: 'RESOLVED_RELEASED', createdAt: 1 } };
    const { mod, logged } = build(docs);
    assert.deepStrictEqual(ids(await mod.listInOrder('disputes', 'status', 'OPEN', 'createdAt', 'asc', 100)), ['old', 'd2', 'd1']);
    assert.match(logged[0], /^disputes by status: 3 counted but 2 came back in order of createdAt/);
    // all of them have it: the count agrees, nothing is logged, nothing is read twice
    const sound = build({ 'disputes/d1': { status: 'OPEN', createdAt: 30 }, 'disputes/d2': { status: 'OPEN', createdAt: 10 } });
    assert.deepStrictEqual(ids(await sound.mod.listInOrder('disputes', 'status', 'OPEN', 'createdAt', 'asc', 100)), ['d2', 'd1']);
    assert.deepStrictEqual(sound.logged, []);
  });

  it('ORDER-4: one of several values - the disputes resolved either way, the most recently resolved first', async () => {
    const { mod } = build({
      'disputes/a': { status: 'RESOLVED_RELEASED', resolvedAt: 5 }, 'disputes/b': { status: 'RESOLVED_REFUNDED', resolvedAt: 9 },
      'disputes/c': { status: 'OPEN', resolvedAt: 99 }, 'disputes/d': { status: 'RESOLVED_RELEASED', resolvedAt: 7 },
    });
    assert.deepStrictEqual(ids(await mod.listInOrder('disputes', 'status', ['RESOLVED_RELEASED', 'RESOLVED_REFUNDED'], 'resolvedAt', 'desc', 2)), ['b', 'd']);
  });

  it('ORDER-5: a person\'s posts - the newest 60 and the true count of 1200; the old way if refused, or if a post has no time', async () => {
    const posts = (n) => { const docs = {}; for (let i = 0; i < n; i++) docs[`posts/p${String(i).padStart(4, '0')}`] = { authorId: 'ada', timestamp: 5000 + i }; return docs; };
    const big = build(posts(1200));
    const r = await big.mod.newestPostIds('authorId', 'ada');
    assert.strictEqual(r.total, 1200, 'the old way stopped counting at 1000');
    assert.deepStrictEqual(r.items.slice(0, 2), [{ id: 'p1199', score: 6199 }, { id: 'p1198', score: 6198 }], 'and did not reach the newest: it read the first 1000 by id');
    assert.strictEqual(r.items.length, 60);
    assert.deepStrictEqual(await build(posts(3)).mod.newestPostIds('authorId', 'nobody'), { items: [], total: 0 });

    const noIndex = build(posts(70)); withoutIndex(noIndex.db, 'posts');
    const r2 = await noIndex.mod.newestPostIds('authorId', 'ada');
    assert.deepStrictEqual([r2.total, r2.items.length, r2.items[0].id], [70, 60, 'p0069']);

    const odd = build(Object.assign(posts(5), { 'posts/notime': { authorId: 'ada' } }));
    const r3 = await odd.mod.newestPostIds('authorId', 'ada');
    assert.strictEqual(r3.total, 6);
    assert.ok(r3.items.some((x) => x.id === 'notime'), 'the post with no time is still listed');
    assert.match(odd.logged[0], /^posts by authorId: 6 counted but 5 came back in order/);
  });

  it('ORDER-6: firestore.indexes.json has the index of every list asked for in order in index.js', () => {
    const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'firestore.indexes.json'), 'utf8'));
    const have = new Set(file.indexes.map((ix) => `${ix.collectionGroup}|${ix.fields.map((f) => `${f.fieldPath}:${f.order}`).join(',')}`));
    const calls = [...s.matchAll(/listInOrder\('([a-z_]+)', '([A-Za-z]+)', [^,]+(?:, '[A-Z_]+'\])?, '([A-Za-z]+)', '(asc|desc)'/g)];
    assert.ok(calls.length >= 9, `${calls.length} lists found`);
    for (const [, col, field, by, dir] of calls) {
      const key = `${col}|${field}:ASCENDING,${by}:${dir === 'desc' ? 'DESCENDING' : 'ASCENDING'}`;
      assert.ok(have.has(key), `missing index: ${key}`);
    }
    for (const key of ['posts|authorId:ASCENDING,timestamp:DESCENDING', 'posts|pageId:ASCENDING,timestamp:DESCENDING']) assert.ok(have.has(key), `missing index: ${key}`);
  });
});
