'use strict';
// THE WHOLE SERVER, IN THIS PROCESS, WITH A DATABASE THAT WORKS: functions/index.js loaded as `node index.js` loads it
// (every top-level statement, every route), with Express, Firebase and the rate limiters stood in for - Firestore by
// the in-memory one every suite here uses (mockFirestore.js), sign-in by a few known people. Each route can then be
// called as Express would call it: the app's own middleware registered before it (those that change what a route
// reads - see WANTED_USES), the checks of the names in its address (app.param), then its handlers; the address's
// query read the way the app's own setting says (the plain reader gives words only).
// (loadWholeServer.js, beside this, loads the server in a process of its own with stand-ins that do nothing, to see
// that it starts at all; this one is for asking its routes things.)
//
//   const w = load(seed)                       seed: { 'path/to/doc': { ...fields } }
//   await call(w, 'POST /api/comments', { uid: 'amina', body: {...}, params: {...}, query: {...} })
//     -> { status, body, sent }
// People: amina, bello (signed in), boss (an administrator), boss2fa (an administrator signed in with a second step).
// Nothing reaches the network (fetch answers 503).
const Module = require('node:module');
const path = require('node:path');
const querystring = require('node:querystring');
const { makeMockFirestore } = require('./mockFirestore');

const DIR = path.join(__dirname, '..', '..');
// the app's own middleware that changes what a route reads; the others (compression, headers, limits) are left out
const WANTED_USES = new Set(['safeBody']);

function load(seed) {
  const db = makeMockFirestore(seed || {});
  const routes = {}, order = {}, uses = [], settings = {}, params = {};
  let seq = 0;
  const capture = (m) => (p, ...hs) => {
    if (typeof p !== 'string') return app;
    if (m === 'get' && hs.length === 0) return settings[p];   // app.get('trust proxy') reads a setting
    const key = m.toUpperCase() + ' ' + p;
    routes[key] = hs.flat(); order[key] = seq++;
    return app;
  };
  const app = { get: capture('get'), post: capture('post'), put: capture('put'), delete: capture('delete'), patch: capture('patch'),
    use: (...a) => { uses.push({ args: a, seq: seq++ }); return app; },
    set: (k, v) => { settings[k] = v; return app; },
    param: (name, fn) => { (params[name] = params[name] || []).push(fn); return app; },
    listen: () => ({ on() {}, close() {} }), disable: () => app, enable: () => app, locals: {} };
  const pass = () => (req, res, next) => next();
  const express = Object.assign(() => app, { json: pass, raw: pass, urlencoded: pass, static: pass, text: pass, Router: () => app });
  const at = Math.floor(Date.now() / 1000);
  const people = {
    // (as Firebase's own tokens are: firebase.sign_in_provider is always there)
    amina: { uid: 'amina', email: 'amina@example.com', email_verified: true, auth_time: at, firebase: { sign_in_provider: 'password' } },
    bello: { uid: 'bello', email: 'bello@example.com', email_verified: true, auth_time: at, firebase: { sign_in_provider: 'password' } },
    boss: { uid: 'boss', email: 'boss@example.com', email_verified: true, admin: true, auth_time: at, firebase: { sign_in_provider: 'password' } },
    // an administrator whose sign-in passed a second step (Firebase puts this in the token)
    boss2fa: { uid: 'boss2fa', email: 'boss2fa@example.com', email_verified: true, admin: true, auth_time: at, firebase: { sign_in_provider: 'password', sign_in_second_factor: 'totp' } },
  };
  let made = 0;
  const authStub = {
    verifyIdToken: async (t) => { if (people[t]) return people[t]; const e = new Error('bad token'); e.code = 'auth/argument-error'; throw e; },
    getUser: async (uid) => ({ uid, email: (people[uid] || {}).email || uid + '@example.com', emailVerified: true, providerData: [{ providerId: 'password' }],
      metadata: { creationTime: new Date().toUTCString(), lastSignInTime: new Date().toUTCString() }, customClaims: people[uid] && people[uid].admin ? { admin: true } : {} }),
    getUserByEmail: async (email) => { const u = Object.values(people).find((x) => x.email === email); if (u) return { uid: u.uid, email, emailVerified: true }; const e = new Error('no user'); e.code = 'auth/user-not-found'; throw e; },
    createUser: async (o) => ({ uid: 'new' + (++made), email: o && o.email }),
    updateUser: async (uid) => ({ uid }), deleteUser: async () => {}, revokeRefreshTokens: async () => {}, setCustomUserClaims: async () => {},
    generateEmailVerificationLink: async () => 'https://example.invalid/verify', generatePasswordResetLink: async () => 'https://example.invalid/reset',
    listUsers: async () => ({ users: [], pageToken: undefined }), getUsers: async () => ({ users: [], notFound: [] }),
  };
  const fv = { increment: (n) => ({ __increment: n }), arrayUnion: (...a) => ({ __arrayUnion: a }), arrayRemove: (...a) => ({ __arrayRemove: a }), delete: () => ({ __delete: true }), serverTimestamp: () => Date.now() };
  const stubs = {
    'express': express,
    'express-rate-limit': Object.assign(() => (req, res, next) => next(), { rateLimit: () => (req, res, next) => next() }),
    'firebase-admin/app': { initializeApp: () => ({}), cert: () => ({}), getApps: () => [], applicationDefault: () => ({}) },
    'firebase-admin/auth': { getAuth: () => authStub },
    'firebase-admin/firestore': { getFirestore: () => db, FieldValue: fv, FieldPath: { documentId: () => '__name__' }, Timestamp: { now: () => ({ toMillis: () => Date.now() }), fromMillis: (m) => ({ toMillis: () => m }) } },
    'firebase-admin/messaging': { getMessaging: () => ({ send: async () => 'm1', sendEach: async () => ({ responses: [], successCount: 0, failureCount: 0 }), sendEachForMulticast: async () => ({ responses: [], successCount: 0, failureCount: 0 }) }) },
    'firebase-admin/app-check': { getAppCheck: () => ({ verifyToken: async () => ({ appId: 'x' }) }) },
    'firebase-admin': {},
  };
  const realLoad = Module._load;
  Module._load = function (request) { return stubs[request] || realLoad.apply(this, arguments); };
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ status: false, message: 'no network in tests' }), text: async () => 'no network', headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });
  process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || 'sk_test_wholeserver';
  const quiet = [console.log, console.error, console.warn, console.info];
  console.log = console.error = console.warn = console.info = () => {};
  const file = path.join(DIR, 'index.js');
  for (const k of Object.keys(require.cache)) if (k.startsWith(DIR) && !k.includes(path.sep + 'test' + path.sep) && !k.includes('node_modules')) delete require.cache[k];
  try { require(file); } finally { Module._load = realLoad; [console.log, console.error, console.warn, console.info] = quiet; }
  const errorHandlers = uses.map((u) => u.args[u.args.length - 1]).filter((f) => typeof f === 'function' && f.length === 4);
  return { db, routes, order, uses, settings, params, errorHandlers };
}

// what a real address arrives as: the object written out as a client (qs) would write it, then read by the server's reader
function asAddress(query) {
  const parts = [];
  const put = (k, v) => {
    if (v === undefined) return;
    if (v === null || typeof v !== 'object') { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v === null ? '' : String(v))); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => put(x !== null && typeof x === 'object' ? `${k}[${i}]` : k, x)); return; }
    for (const kk of Object.keys(v)) put(`${k}[${kk}]`, v[kk]);
  };
  for (const k of Object.keys(query || {})) put(k, query[k]);
  return parts.join('&');
}

function makeRes() {
  const res = {
    _status: 200, _body: undefined, _sent: false, headersSent: false, _headers: {},
    status(c) { this._status = c; return this; },
    json(b) { this._body = b; this._sent = true; this.headersSent = true; return this; },
    send(b) { this._body = b === undefined ? '' : b; this._sent = true; this.headersSent = true; return this; },
    end(b) { this._sent = true; this.headersSent = true; if (b !== undefined) this._body = b; return this; },
    sendStatus(c) { this._status = c; this._sent = true; this.headersSent = true; return this; },
    sendFile() { this._body = '(file)'; this._sent = true; this.headersSent = true; return this; },
    set(k, v) { if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) this._headers[a.toLowerCase()] = b; } else this._headers[String(k).toLowerCase()] = v; return this; },
    setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; return this; }, header(k, v) { return this.set(k, v); }, getHeader(k) { return this._headers[String(k).toLowerCase()]; },
    type() { return this; }, vary() { return this; }, append() { return this; }, attachment() { return this; }, cookie() { return this; }, clearCookie() { return this; },
    redirect(a, b) { this._status = typeof a === 'number' ? a : 302; this._sent = true; this.headersSent = true; this._body = '(redirect ' + (b || a) + ')'; return this; },
    write() { return true; }, on() { return this; }, once() { return this; }, removeHeader() { return this; }, location() { return this; }, format() { return this; },
    locals: {},
  };
  return res;
}

async function call(w, key, { uid, body, params, query, headers } = {}) {
  if (!w.routes[key]) throw new Error('no route ' + key);
  const [method, p] = key.split(' ');
  const h = Object.assign({ 'user-agent': 'SalogApp/1.0 (Android)', 'content-type': 'application/json' }, headers || {});
  if (uid) h.authorization = 'Bearer ' + uid;
  const q = w.settings['query parser'] === 'simple' ? querystring.parse(asAddress(query || {})) : (query || {});
  const req = { method, path: p, url: p, originalUrl: p, baseUrl: '', route: { path: p }, params: Object.assign({}, params), query: q, body: body === undefined ? {} : body,
    headers: h, get(x) { return this.headers[String(x).toLowerCase()]; }, header(x) { return this.get(x); }, ip: '102.89.1.2', ips: [], protocol: 'https', secure: true, hostname: 'api.salogapp.com',
    socket: { remoteAddress: '102.89.1.2' }, connection: { remoteAddress: '102.89.1.2' }, on() {}, once() {}, accepts: () => 'json', is: () => false };
  const res = makeRes();
  let markSent; const sent = new Promise((r) => { markSent = r; });
  for (const m of ['json', 'send', 'end', 'sendStatus', 'redirect', 'sendFile']) { const orig = res[m]; res[m] = function (...a) { const out = orig.apply(this, a); markSent(); return out; }; }
  const mine = w.order[key];
  const before = w.uses.filter((u) => u.seq < mine)
    .map((u) => (typeof u.args[0] === 'string' ? (p.startsWith(u.args[0]) ? u.args[u.args.length - 1] : null) : u.args[u.args.length - 1]))
    .filter((f) => typeof f === 'function' && f.length < 4 && WANTED_USES.has(f.name));
  const paramChecks = [];
  for (const m of p.matchAll(/:(\w+)/g)) for (const fn of (w.params[m[1]] || [])) paramChecks.push((rq, rs, nx) => fn(rq, rs, nx, rq.params[m[1]]));
  const chain = [...before, ...paramChecks, ...w.routes[key]];
  let i = 0, failed = null;
  const next = async (err) => {
    if (err) { failed = err; return; }
    const fn = chain[i++];
    if (fn) await fn(req, res, next);
  };
  await next();
  if (!res._sent && !failed) await Promise.race([sent, new Promise((r) => setTimeout(r, 2000))]);
  if (failed && !res._sent) for (const eh of w.errorHandlers) { await eh(failed, req, res, () => {}); if (res._sent) break; }
  return { status: res._status, body: res._body, sent: res._sent, headers: res._headers };
}

// a fresh copy of the seed in the same loaded server (loading it takes a second; this, nothing)
function reset(w, seed) {
  w.db._store.clear();
  for (const [k, v] of Object.entries(seed || {})) w.db._store.set(k, JSON.parse(JSON.stringify(v)));
}

module.exports = { load, call, reset, asAddress };
