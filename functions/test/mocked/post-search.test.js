'use strict';
// GET /api/posts/search - the search box above Home. The REAL route of functions/index.js and the REAL
// letter-folding of functions/catalog.js; the list of recent posts and who blocked whom are stand-ins.
//   PSEARCH-1  every word typed is found, in any order, anywhere in the post (28 November 2026: until
//              then the whole line had to appear as one unbroken piece)
//   PSEARCH-2  letters are compared as the marketplace compares them: hooked letters, accents, case
//   PSEARCH-3  a hashtag or an @name is found with or without its sign; nothing typed finds nothing
//   PSEARCH-4  a blocked author's posts are left out, newest first, never more than 30
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
const { fold } = require('../../catalog');

const s = readIndexSource();
const post = (id, over) => Object.assign({ id, authorId: 'ada', ts: 1, likes: 0, comments: 0, cat: 'fashion', tags: [], penalty: 0, hashtags: [], isPage: false, pageId: '', content: '', authorName: 'Ada Obi', authorUsername: 'ada', authorAvatar: '' }, over);
function build(cands, blocked = []) {
  const pass = (req, res, next) => next();
  const mod = loadFreshModule([
    extractBetween(s, "app.get('/api/posts/search', postSearchLimit, auth, async (req, res) => {", '\n// Suggested people:', INDEX_JS_PATH),
  ], {
    postSearchLimit: pass, auth: pass, searchFold: fold, feedCandidates: async () => cands,
    isBlockedPair: async (me, other) => blocked.includes(other),
    fail: (res, code, msg) => res.status(code).json({ error: msg }),
  });
  return async (q) => { const res = makeRes(); await mod.routeFor('/api/posts/search')(makeReq('me', {}, { query: { q } }), res); return (res._body.posts || []).map((p) => p.id); };
}

describe('GET /api/posts/search', () => {
  it('PSEARCH-1: every word typed is found, in any order, anywhere in the post', async () => {
    const find = build([
      post('a', { content: 'Red shoes for sale in Kano' }),
      post('b', { content: 'Blue shoes' }),
      post('c', { content: 'A red dress', authorName: 'Shoes Palace' }),
      post('d', { content: 'nothing here', tags: ['shoes'], cat: 'red' }),
    ]);
    assert.deepStrictEqual((await find('shoes red')).sort(), ['a', 'c', 'd'], 'order of the words does not matter; text, author, tags and category all count');
    assert.deepStrictEqual(await find('red shoes kano'), ['a']);
    assert.deepStrictEqual(await find('shoes green'), [], 'a word found nowhere finds nothing');
    assert.deepStrictEqual(await find('red   red'), await find('red'), 'a word typed twice is one word');
  });

  it('PSEARCH-2: hooked letters, accents and letter case do not matter - either way round', async () => {
    const find = build([post('h', { content: 'Sabon ɗan kunne da ƙwai' }), post('p', { content: 'Dan kunne mai kyau' }), post('e', { content: 'CAFÉ Lagos' })]);
    assert.deepStrictEqual((await find('dan kunne')).sort(), ['h', 'p']);
    assert.deepStrictEqual((await find('ɗan KUNNE')).sort(), ['h', 'p']);
    assert.deepStrictEqual(await find('kwai'), ['h']);
    assert.deepStrictEqual(await find('cafe'), ['e']);
  });

  it('PSEARCH-3: a hashtag or an @name with or without its sign; nothing typed finds nothing', async () => {
    const find = build([post('t', { content: 'New stock #ankara', hashtags: ['ankara'] }), post('u', { content: 'hello', authorUsername: 'bola_k' })]);
    assert.deepStrictEqual(await find('#ankara'), ['t']);
    assert.deepStrictEqual(await find('ankara'), ['t']);
    assert.deepStrictEqual(await find('@bola_k'), ['u']);
    for (const empty of ['', '   ', '#', '@ #']) assert.deepStrictEqual(await find(empty), [], JSON.stringify(empty));
  });

  it('PSEARCH-4: a blocked author is left out; newest first; never more than 30', async () => {
    const many = Array.from({ length: 40 }, (_, i) => post('n' + i, { content: 'ankara', ts: i, authorId: i === 39 ? 'bad' : 'ada' }));
    const got = await build(many, ['bad'])('ankara');
    assert.strictEqual(got.length, 30);
    assert.strictEqual(got[0], 'n38', 'the newest of those not blocked');
    assert.ok(!got.includes('n39'));
  });
});
