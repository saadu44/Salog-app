'use strict';
// How the server as a whole answers, 28 November 2026. The REAL error handler of functions/index.js,
// and two facts about the order of the file that decide whether it is ever reached.
//   SHAPE-1  an error no route caught is answered in JSON, never with Express's own web page: a broken
//            or oversized request as the sender's mistake (400 / 413), anything else as 500 - and
//            nothing of the error itself is sent
//   SHAPE-2  the handler is registered AFTER every route (Express gives an error to the next handler
//            after the route it came from: five routes stood after it, and had none)
//   SHAPE-3  the general limit on /api counts each person, with a wider one for each network address
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();

describe('the server as a whole', () => {
  it('SHAPE-1: an uncaught error is answered in JSON - 400, 413 or 500 - and says nothing of what went wrong inside', () => {
    const logged = [];
    const mod = loadFreshModule([extractBetween(s, 'function routeErrorHandler(err, req, res, next) {', '\napp.use(routeErrorHandler);', INDEX_JS_PATH)],
      { console: { error: (...a) => logged.push(a.join(' ')) } }, ['routeErrorHandler']);
    const answer = (err, sent = false) => {
      const res = makeRes(); res.headersSent = sent; let passedOn = null;
      mod.routeErrorHandler(err, Object.assign(makeReq('', {}), { method: 'POST', path: '/api/reviews' }), res, (e) => { passedOn = e; });
      return { status: res._status, body: res._body, passedOn };
    };
    const boom = new Error('ECONNRESET at /srv/functions/index.js:4242 secret=abc');
    const r = answer(boom);
    assert.deepStrictEqual([r.status, r.body], [500, { error: 'server error', message: 'server error' }]);
    assert.ok(!JSON.stringify(r.body).includes('4242'));
    assert.strictEqual(logged.length, 1, 'a fault of the server is written to its log');
    assert.strictEqual(answer(Object.assign(new Error('Unexpected token'), { type: 'entity.parse.failed' })).status, 400);
    assert.strictEqual(answer(Object.assign(new Error('too large'), { type: 'entity.too.large' })).status, 413);
    assert.strictEqual(logged.length, 1, 'a sender\'s mistake is not logged as a fault of the server');
    // a reply already begun cannot be replaced: the error is passed on
    const late = answer(boom, true);
    assert.strictEqual(late.passedOn, boom);
    assert.strictEqual(late.body, null);
  });

  it('SHAPE-2: the handler is registered after every route, and before the server starts', () => {
    const handlerAt = s.indexOf('\napp.use(routeErrorHandler);');
    assert.ok(handlerAt > 0, 'registered');
    assert.strictEqual(s.indexOf('\napp.use(routeErrorHandler);', handlerAt + 1), -1, 'once');
    const routes = [...s.matchAll(/^app\.(get|post|put|delete|patch)\(/gm)].map((m) => m.index);
    assert.ok(routes.length > 150, `${routes.length} routes found`);
    const after = routes.filter((i) => i > handlerAt);
    assert.deepStrictEqual(after.map((i) => s.slice(i, i + 60).split('\n')[0]), [], 'no route is registered after it');
    assert.ok(s.indexOf('app.listen(') > handlerAt, 'and it is in place before the server listens');
    assert.ok(!/^app\.use\(\(err, req, res, next\)/m.test(s), 'no second, earlier error handler');
  });

  // 3 December 2026. Express 4 does not wait for an async handler: one that throws outside a try block
  // sends nothing, and the phone waits for its own timeout. 45 routes had awaited calls outside any try.
  it('SHAPE-4: a handler that throws - at once, or later from an await - hands the error on, so the request is answered', async () => {
    const registered = [];
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete', 'patch']) fakeApp[m] = function (path, ...handlers) { if (!handlers.length) return 'the setting ' + path; registered.push({ m, path, handlers }); return this; };
    const src = extractBetween(s, 'function answersWhenItFails(handler) {', "\napp.set('trust proxy', 1);", INDEX_JS_PATH);
    const mod = loadFreshModule([src], { app: fakeApp }, ['answersWhenItFails']);
    const run = async (handler) => {
      let passed = 'nothing'; let answered = false;
      mod.answersWhenItFails(handler)({}, { json: () => { answered = true; } }, (e) => { passed = e === undefined ? 'next()' : e; });
      await new Promise((r) => setImmediate(r));
      return { passed, answered };
    };
    const late = new Error('UNAVAILABLE: the database did not answer');
    assert.strictEqual((await run(async () => { await null; throw late; })).passed, late, 'thrown after an await');
    const early = new Error('Cannot read properties of undefined');
    assert.strictEqual((await run(() => { throw early; })).passed, early, 'thrown at once');
    // a handler that works is not disturbed: it answers, and nothing is passed on
    assert.deepStrictEqual(await run(async (req, res) => { await null; res.json({ ok: true }); }), { passed: 'nothing', answered: true });
    // a middleware that calls next() still does, once
    assert.strictEqual((await run((req, res, next) => next())).passed, 'next()');
    // an error handler (four arguments) and anything that is not a function are registered as they are
    const errorHandler = (err, req, res, next) => {};
    assert.strictEqual(mod.answersWhenItFails(errorHandler), errorHandler);
    assert.strictEqual(mod.answersWhenItFails('not a function'), 'not a function');

    // every handler given to app.get / post / put / delete / patch goes through it - and reading a setting still works
    const calls = [];
    fakeApp.post('/api/x', (req, res, next) => { calls.push('limit'); next(); }, async () => { calls.push('route'); throw late; });
    assert.strictEqual(registered.length, 1);
    let got = null;
    registered[0].handlers[0]({}, {}, () => {});
    registered[0].handlers[1]({}, {}, (e) => { got = e; });
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls, ['limit', 'route']);
    assert.strictEqual(got, late);
    assert.strictEqual(fakeApp.get('trust proxy'), 'the setting trust proxy');
    // ...and it is in place before the first route is registered
    assert.ok(s.indexOf('function answersWhenItFails(handler) {') < s.search(/^app\.(get|post|put|delete|patch)\(/m));
  });

  it('SHAPE-3: /api is limited for each person, and more widely for each network address', () => {
    const lines = s.split('\n').filter((l) => l.startsWith("app.use('/api', rateLimit("));
    assert.strictEqual(lines.length, 2);
    assert.ok(/limit: dynLimit\(300\)/.test(lines[0]) && /keyGenerator: userKey/.test(lines[0]), 'by person');
    assert.ok(/limit: dynLimit\(3000\)/.test(lines[1]) && !/keyGenerator/.test(lines[1]), 'by address, ten times wider');
  });
});
