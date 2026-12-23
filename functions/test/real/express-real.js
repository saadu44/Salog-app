'use strict';
// The REAL Express, installed with `npm ci`, and the server's own code for "a route that fails still
// answers" (answersWhenItFails and routeErrorHandler, lifted from functions/index.js as it is now).
// Every other test of this server stands in for Express with a few lines of its own, so none of them
// can show how the real one behaves. This one runs in CI in its own job (backend-tests.yml, "real
// packages"), which is the only place the server's packages are installed; it is not part of `npm test`.
//
//   REAL-1  without the wrapper, a real Express app does NOT answer when an async route throws
//           (the fault that was found on 3 December 2026 - if this stops being true, the wrapper is
//           no longer needed)
//   REAL-2  with it: thrown after an await, thrown at once - both are answered 500, in JSON, at once
//   REAL-3  a route that works is untouched; a middleware before it still runs; a 404 is still a 404
//   REAL-4  app.get('trust proxy') still reads the setting (Express and its rate limiter both ask)
//   REAL-5  what arrives is read safely, with the server's own lines (23 December 2026): the address read the plain
//           way (?q[toString]=x is no object); the JSON body made safe (functions/safeInput.js); a name in the
//           address that is not one (a%2Fb, which Express turns into "a/b") refused before the route
//   REAL-6  ...and why the plain reader is set before the first app.use: set after it, Express does not use it
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
const safeInput = require('../../safeInput');

const s = readIndexSource();
const WRAP = extractBetween(s, 'function answersWhenItFails(handler) {', "\napp.set('trust proxy', 1);", INDEX_JS_PATH);
const HANDLER = extractBetween(s, 'function routeErrorHandler(err, req, res, next) {', '\napp.use(routeErrorHandler);', INDEX_JS_PATH);

const QUERY_PLAIN = extractLine(s, "app.set('query parser', 'simple');", INDEX_JS_PATH);
const NAME_CHECKS = extractBetween(s, "for (const name of ['id', 'uid',", '\n}\n', INDEX_JS_PATH) + '\n}\n';
const OK_ID = extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH);
const FAIL = extractLine(s, 'const fail = (res, code, msg) =>', INDEX_JS_PATH);

// REAL-5/6: the server's own lines, in the server's own order (or, plainFirst false, the reader set too late)
function buildInput(plainFirst) {
  const app = express();
  const setup = new Function('app', 'express', 'safeInput', 'plainFirst', `${OK_ID}\n${FAIL}
    if (plainFirst) { ${QUERY_PLAIN} }
    app.use(express.json({ limit: '50kb' }));
    app.use(safeInput.safeBody);
    if (!plainFirst) { ${QUERY_PLAIN} }
    ${NAME_CHECKS}`);
  setup(app, express, safeInput, plainFirst);
  app.get('/api/q', (req, res) => res.json({ q: req.query.q === undefined ? null : req.query.q, keys: Object.keys(req.query), said: String(req.query.q) }));
  app.post('/api/b', (req, res) => res.json({ body: req.body, plain: Object.getPrototypeOf(req.body) === Object.prototype, said: String(req.body.a) }));
  app.get('/api/orders/:id', (req, res) => res.json({ id: req.params.id }));
  app.get('/p/:id', (req, res) => res.type('text/plain').send('page ' + req.params.id));
  return app;
}
// one request with a body; answers { status, type, body }
function send(server, method, path, body) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : Buffer.from(body);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
      let out = ''; res.on('data', (d) => { out += d; }); res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: out }));
    });
    req.setTimeout(4000, () => { req.destroy(); resolve({ timedOut: true }); });
    req.on('error', () => resolve({ timedOut: true }));
    if (data) req.write(data);
    req.end();
  });
}

function build(withWrapper) {
  const app = express();
  const quiet = { error: () => {} };
  // the two pieces run exactly as they stand in index.js, with `app` being this real application
  const make = new Function('app', 'console', `${withWrapper ? WRAP : ''}\n${HANDLER}\nreturn routeErrorHandler;`);
  const routeErrorHandler = make(app, quiet);
  app.set('trust proxy', 1);
  const seen = [];
  const before = (req, res, next) => { seen.push(req.path); next(); };
  app.get('/late', before, async (req, res) => { await new Promise((r) => setTimeout(r, 5)); throw new Error('UNAVAILABLE: the database did not answer'); });
  app.get('/early', before, () => { throw new Error('Cannot read properties of undefined'); });
  app.post('/works', before, async (req, res) => { await null; res.json({ ok: true }); });
  app.use(routeErrorHandler);
  return { app, seen };
}

// one request; answers { status, body } or { timedOut: true } after `waitMs`
function ask(server, method, path, waitMs) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path }, (res) => {
      let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body }));
    });
    req.setTimeout(waitMs, () => { req.destroy(); resolve({ timedOut: true }); });
    req.on('error', () => resolve({ timedOut: true }));
    req.end();
  });
}
const listen = (app) => new Promise((r) => { const srv = app.listen(0, '127.0.0.1', () => r(srv)); });

(async () => {
  // an async route that throws is, to Node, a promise nobody handled: logged by index.js, and here too
  process.on('unhandledRejection', () => {});
  console.log('express', require('express/package.json').version);

  const bare = build(false);
  const bareServer = await listen(bare.app);
  const hung = await ask(bareServer, 'GET', '/late', 1500);
  assert.deepStrictEqual(hung, { timedOut: true }, 'REAL-1: the real Express, by itself, sends nothing when an async route throws');
  console.log('ok REAL-1 without the wrapper an async route that throws is never answered (waited 1.5s)');
  bareServer.closeAllConnections(); bareServer.close();

  const { app, seen } = build(true);
  const server = await listen(app);
  const started = Date.now();
  const late = await ask(server, 'GET', '/late', 4000);
  assert.strictEqual(late.status, 500, 'REAL-2 late: ' + JSON.stringify(late));
  assert.match(late.type, /application\/json/);
  assert.deepStrictEqual(JSON.parse(late.body), { error: 'server error', message: 'server error' });
  assert.ok(Date.now() - started < 1000, 'answered at once, not at a timeout');
  const early = await ask(server, 'GET', '/early', 4000);
  assert.strictEqual(early.status, 500);
  assert.deepStrictEqual(JSON.parse(early.body), { error: 'server error', message: 'server error' });
  assert.ok(!/Cannot read|UNAVAILABLE|index\.js/.test(late.body + early.body), 'nothing of the error itself is sent');
  console.log('ok REAL-2 with the wrapper both are answered 500 in JSON, at once');

  const works = await ask(server, 'POST', '/works', 4000);
  assert.deepStrictEqual([works.status, JSON.parse(works.body)], [200, { ok: true }]);
  assert.deepStrictEqual(seen, ['/late', '/early', '/works'], 'the middleware before each route ran, once');
  assert.strictEqual((await ask(server, 'GET', '/nothing-here', 4000)).status, 404);
  console.log('ok REAL-3 a working route, the middleware before it, and a 404 are as they were');

  assert.strictEqual(app.get('trust proxy'), 1);
  assert.strictEqual(typeof app.get('trust proxy fn'), 'function');
  console.log('ok REAL-4 app.get(name) still reads a setting');

  server.closeAllConnections(); server.close();

  const input = await listen(buildInput(true));
  let r = await send(input, 'GET', '/api/q?q[toString]=x');
  assert.deepStrictEqual([r.status, JSON.parse(r.body)], [200, { q: null, keys: ['q[toString]'], said: 'undefined' }], 'REAL-5 query: ' + r.body);
  r = await send(input, 'GET', '/api/q?q=a&q=b');
  assert.deepStrictEqual(JSON.parse(r.body).q, ['a', 'b'], 'a name given twice is a list of words');
  r = await send(input, 'GET', '/api/q?q=%C9%97an%20kasuwa');
  assert.strictEqual(JSON.parse(r.body).q, 'ɗan kasuwa', 'words are read as they were sent');
  r = await send(input, 'POST', '/api/b', '{"a":{"toString":"x","k":1},"__proto__":{"polluted":1},"list":[{"valueOf":1,"v":2}]}');
  assert.deepStrictEqual([r.status, JSON.parse(r.body)], [200, { body: { a: { k: 1 }, list: [{ v: 2 }] }, plain: true, said: '[object Object]' }], 'REAL-5 body: ' + r.body);
  assert.strictEqual(({}).polluted, undefined);
  r = await send(input, 'GET', '/api/orders/a%2Fb');
  assert.deepStrictEqual([r.status, JSON.parse(r.body)], [400, { error: 'bad id', message: 'bad id' }], 'REAL-5 name: ' + r.body);
  r = await send(input, 'GET', '/api/orders/%2E%2E');
  assert.strictEqual(r.status, 400, 'a name Firestore refuses');
  r = await send(input, 'GET', '/api/orders/STO-MJ2K9X1-0A1B2C3D4E');
  assert.deepStrictEqual([r.status, JSON.parse(r.body)], [200, { id: 'STO-MJ2K9X1-0A1B2C3D4E' }]);
  r = await send(input, 'GET', '/p/a%2Fb');
  assert.deepStrictEqual([r.status, r.body], [404, 'Not found'], 'a web page is answered as one');
  console.log('ok REAL-5 the address read plainly, the body made safe, a name that is no name refused');
  input.closeAllConnections(); input.close();

  const late2 = await listen(buildInput(false));
  r = await send(late2, 'GET', '/api/q?q[toString]=x');
  assert.strictEqual(r.status, 500, 'set after the first app.use, the plain reader is not used: q is an object again - ' + r.body);
  console.log('ok REAL-6 set after the first app.use, Express does not use the plain reader (so index.js sets it before)');
  late2.closeAllConnections(); late2.close();
  console.log('REAL: 6 passed');
})().catch((e) => { console.error('REAL: FAILED -', e && e.stack || e); process.exit(1); });
