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
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
const WRAP = extractBetween(s, 'function answersWhenItFails(handler) {', "\napp.set('trust proxy', 1);", INDEX_JS_PATH);
const HANDLER = extractBetween(s, 'function routeErrorHandler(err, req, res, next) {', '\napp.use(routeErrorHandler);', INDEX_JS_PATH);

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
  console.log('REAL: 4 passed');
})().catch((e) => { console.error('REAL: FAILED -', e && e.stack || e); process.exit(1); });
