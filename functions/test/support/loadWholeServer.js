'use strict';
// Run as its own process (by test/mocked/server-loads.test.js): loads <dir>/index.js WHOLE - every
// top-level statement runs, every route is registered - as `node index.js` does, with every package
// it needs (express, firebase-admin, ...) replaced by a stand-in that accepts any call, and no network
// (fetch refuses). Prints one line of JSON: { routes, listen, threw, problems }.
//   node loadWholeServer.js <dir that holds index.js>
const Module = require('node:module');
const path = require('node:path');

const dir = path.resolve(process.argv[2]);
// A stand-in for anything: every property is the stand-in again, calling or constructing it too.
const standIn = (name) => {
  const stub = new Proxy(function () {}, {
    get(t, prop) {
      if (prop === 'then') return undefined;                          // never mistaken for a promise
      if (prop === Symbol.iterator) return function* () {};           // iterating it gives nothing
      if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'toJSON') return () => `[stand-in for ${name}]`;
      return stub;
    },
    apply() { return stub; },
    construct() { return stub; },
  });
  return stub;
};
const routes = [];
let listen = false;
const app = new Proxy(function () {}, {
  get(t, prop) {
    if (['get', 'post', 'put', 'delete', 'patch'].includes(prop)) return (p) => { if (typeof p === 'string') routes.push(`${prop.toUpperCase()} ${p}`); return app; };
    if (prop === 'listen') return () => { listen = true; return standIn('server'); };   // its callback (start-up work on the database) is not run
    if (prop === 'then') return undefined;
    return standIn(`app.${String(prop)}`);
  },
  apply() { return standIn('app()'); },
});
const express = new Proxy(function () { return app; }, {
  get(t, prop) { return prop === 'then' ? undefined : standIn(`express.${String(prop)}`); },
  apply() { return app; },
});
const load = Module._load;
Module._load = function (request) {
  if (request === 'express') return express;
  if (Module.builtinModules.includes(request) || request.startsWith('node:') || request.startsWith('.') || path.isAbsolute(request)) return load.apply(this, arguments);
  return standIn(request);   // every other package, installed or not
};
globalThis.fetch = async (url) => { throw new Error(`no network while loading (${String(url).slice(0, 80)})`); };
const problems = [];
process.on('unhandledRejection', (e) => problems.push('unhandled rejection: ' + String((e && e.message) || e)));
process.on('uncaughtException', (e) => problems.push('uncaught exception: ' + String((e && e.stack) || e)));
const quiet = console.log;
console.log = console.error = console.warn = console.info = () => {};
let threw = null;
try { require(path.join(dir, 'index.js')); } catch (e) { threw = String((e && e.stack) || e).split('\n').slice(0, 3).join('\n'); }
setTimeout(() => {
  quiet(JSON.stringify({ routes, listen, threw, problems }));
  process.exit(0);
}, 300);
