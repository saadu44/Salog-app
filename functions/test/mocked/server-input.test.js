'use strict';
// WHAT ARRIVES IS READ SAFELY, ON EVERY SALOG ROUTE. Found by running each of them with the wrong kind of value in
// every field it reads (23 December 2026): 70 answered 500 for an object carrying its own toString or valueOf, sent in
// the JSON body or in the address (?q[toString]=x); a page's name, a note to a seller, a support message were kept as
// the words "true" or "[object Object]"; twenty routes used a name from the address (:id) without looking at it, so
// %2F in it named a document inside another one; an empty request to the Paystack address and a report asked for
// the year 275,760 answered 500. These run the REAL server (index.js loaded whole, test/support/wholeServer.js).
//
//   SAFE-1..3  safeInput.js itself: the odd keys taken out at every depth, text is text, bytes are left alone
//   INPUT-1    no Salog route answers 500 (or not at all) for such values - in the body, in the address, one at a time
//   INPUT-2    nothing is kept as "true", "false" or "[object Object]" when one of those is sent in place of text
//   INPUT-3    no route is reached with a name in its address that is not one; every name any route uses is checked
//   INPUT-4    "__proto__" sent anywhere changes nothing of the server's own objects
//   INPUT-5    how it is set up: the plain address reader before the first middleware; the body made safe right
//              after it is read; /api addresses that are no route answered in JSON, after every route
//   INPUT-6    ordinary requests still do what they did
//   INPUT-7    the two Paystack addresses answer 400 to a request with no bytes (the shop's did already); the money
//              report wants real times
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const safeInput = require('../../safeInput');
const { readIndexSource } = require('../support/extractSource');

process.env.STORE_PAYSTACK_SECRET_KEY = 'sk_test_shopownkey0000';   // the shop's own Paystack address exists (INPUT-7)
const { load, call, reset } = require('../support/wholeServer');

const SRC = readIndexSource();
const DIR = path.join(__dirname, '..', '..');

// the fields each route reads, from its own source (up to the next route)
function fieldsByRoute() {
  const out = {};
  const re = /^app\.(get|post|put|delete|patch)\('([^']+)'/gm;
  const marks = [];
  let m;
  while ((m = re.exec(SRC))) marks.push({ key: m[1].toUpperCase() + ' ' + m[2], at: m.index });
  marks.forEach((mk, i) => {
    const text = SRC.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : mk.at + 20000);
    const body = new Set(), query = new Set();
    for (const x of text.matchAll(/req\.body\??\.(\w+)/g)) body.add(x[1]);
    for (const x of text.matchAll(/\{([^{}]{1,400})\}\s*=\s*(?:req\.body|\(req\.body)/g)) for (const part of x[1].split(',')) { const n = part.trim().split(/[:=\s]/)[0]; if (/^\w+$/.test(n)) body.add(n); }
    for (const x of text.matchAll(/const (\w+) = (?:req\.body|\(req\.body \|\| \{\}\)|req\.body \|\| \{\})/g)) for (const y of text.matchAll(new RegExp('\\b' + x[1] + '\\.(\\w+)', 'g'))) body.add(y[1]);
    for (const x of text.matchAll(/req\.query\??\.(\w+)/g)) query.add(x[1]);
    out[mk.key] = { body: [...body], query: [...query] };
  });
  return out;
}
const plausible = (k) => {
  const l = k.toLowerCase();
  if (/email/.test(l)) return 'amina@example.com';
  if (/phone/.test(l)) return '08031234567';
  if (/(kobo|amount|price|ngn|naira|fee|total|cost|budget)/.test(l)) return 100000;
  if (/(qty|quantity|count|limit|page|days|hours|n$)/.test(l)) return 1;
  if (/(items|lines|ids|tags|images|photos|media|list)$/.test(l)) return [{ productId: 'p1', quantity: 1, id: 'p1' }];
  if (/^(is|has|agree|accept|confirm|enabled|on$|open|active)/.test(l)) return true;
  if (/(id|uid|ref|reference|code|token)$/.test(l)) return 'p1';
  return 'hello there';
};

const now = Date.now();
const SEED = {
  'users/amina': { name: 'Amina Bello', username: 'amina', email: 'amina@example.com', sellerApproved: true, createdAt: now },
  'users/bello': { name: 'Bello Musa', username: 'bello', email: 'bello@example.com', createdAt: now },
  'usernames/amina': { uid: 'amina' }, 'usernames/bello': { uid: 'bello' },
  'products/p1': { sellerId: 'bello', title: 'Phone', priceNgn: 50000, stock: 5, status: 'ACTIVE', category: 'phones', createdAt: now },
  'posts/p1': { authorId: 'bello', content: 'Hello', createdAt: now, timestamp: now, likesCount: 0, commentsCount: 0 },
  'orders/p1': { buyerId: 'amina', sellerId: 'bello', status: 'PAID', escrowStatus: 'LOCKED', amountNgn: 50000, productId: 'p1', quantity: 1, createdAt: now },
};
const ODD = [{ toString: 'x' }, { valueOf: 'x', toString: 'y' }];
const NOT_TEXT = [true, false, {}, { a: 1 }, [1, 2]];
const SHOP = /\/api\/(admin\/)?store\b|^(GET|POST) \/(shop|store)\b|paystack\/store-webhook/;

let w, fields, keys;
before(() => {
  w = load(SEED);
  fields = fieldsByRoute();
  keys = Object.keys(w.routes).filter((k) => !SHOP.test(k));
});
const asWho = (key) => (/\/api\/admin\//.test(key) ? 'boss' : 'amina');
const namesOf = (key) => [...key.matchAll(/:(\w+)/g)].map((m) => m[1]);

// one call on a fresh copy of the seed: what it answered, and what it kept that is not text
async function ask(key, req) {
  reset(w, SEED);
  const was = new Map([...w.db._store.entries()].map(([k, d]) => [k, JSON.stringify(d)]));
  const r = await call(w, key, Object.assign({ uid: asWho(key) }, req));
  const kept = [];
  for (const [k, d] of w.db._store.entries()) {
    const s = JSON.stringify(d);
    if (was.get(k) === s) continue;
    const walk = (v, p) => {
      if (typeof v === 'string') { if (/\[object Object\]/.test(v) || v === 'true' || v === 'false') kept.push(`${k} ${p}=${JSON.stringify(v)}`); }
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (v && typeof v === 'object') for (const kk of Object.keys(v)) walk(v[kk], p ? `${p}.${kk}` : kk);
    };
    walk(d, '');
  }
  return { r, kept };
}
const quietly = async (fn) => {
  const q = [console.log, console.error, console.warn, console.info];
  console.log = console.error = console.warn = console.info = () => {};
  try { return await fn(); } finally { [console.log, console.error, console.warn, console.info] = q; }
};
const failed = (r) => !r.sent || (r.status >= 500 && r.status !== 502 && r.status !== 503);   // 502/503: an outside service (none in tests)

describe('safeInput.js', () => {
  it('SAFE-1: the odd keys are taken out at every depth; everything else is kept as it was; too deep is cut', () => {
    for (const k of safeInput.ODD_KEYS) {
      const sent = JSON.parse(`{"a":1,${JSON.stringify(k)}:"x","b":{"c":[{"d":2,${JSON.stringify(k)}:{"e":3}}],${JSON.stringify(k)}:[1]}}`);
      assert.deepStrictEqual(safeInput.defused(sent), { a: 1, b: { c: [{ d: 2 }] } }, k);
    }
    assert.ok(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'toJSON'].every((k) => safeInput.ODD_KEYS.has(k)));
    const ok = { text: 'hi', n: 5, f: 1.5, t: true, nothing: null, list: ['a', 1, { x: 'y' }], deep: { a: { b: { c: 'd' } } } };
    assert.deepStrictEqual(safeInput.defused(JSON.parse(JSON.stringify(ok))), ok);
    let deep = 'end'; for (let i = 0; i < 30; i++) deep = { in: deep };
    let cut = safeInput.defused(deep), depth = 0;
    while (cut && typeof cut === 'object') { cut = cut.in; depth++; }
    assert.strictEqual(cut, null, 'what is deeper than the limit is cut');
    assert.strictEqual(depth, safeInput.MAX_DEPTH + 1);
    const bytes = Buffer.from('abc');
    assert.strictEqual(safeInput.defused(bytes), bytes);
    const o = safeInput.defused(JSON.parse('{"__proto__":{"polluted":1},"a":{"__proto__":{"polluted":1}}}'));
    assert.strictEqual(Object.getPrototypeOf(o), Object.prototype);
    assert.strictEqual(o.polluted, undefined);
    assert.strictEqual(o.a.polluted, undefined);
  });

  it('SAFE-2: text is text - a number is its digits; true, false, objects, lists, NaN are no text', () => {
    assert.strictEqual(safeInput.asText('hi'), 'hi');
    assert.strictEqual(safeInput.asText(12), '12');
    assert.strictEqual(safeInput.asText(1.5), '1.5');
    [true, false, null, undefined, {}, [], ['a'], { toString: 'x' }, NaN, Infinity, () => 1].forEach((v, i) => assert.strictEqual(safeInput.asText(v), '', 'value ' + i));
  });

  it('SAFE-3: the middleware replaces a read body with its safe copy and leaves bytes alone', () => {
    const req = { body: JSON.parse('{"a":{"toString":"x","b":1}}') };
    let went = 0;
    safeInput.safeBody(req, {}, () => { went++; });
    assert.deepStrictEqual(req.body, { a: { b: 1 } });
    const raw = { body: Buffer.from('{"toString":1}') };
    safeInput.safeBody(raw, {}, () => { went++; });
    assert.ok(Buffer.isBuffer(raw.body));
    assert.strictEqual(went, 2);
  });
});

describe('every Salog route, run whole', () => {
  it('INPUT-1: no route answers 500 - or not at all - for an object that carries its own toString or valueOf', async () => {
    const bad = [];
    await quietly(async () => {
      for (const key of keys) {
        const f = fields[key] || { body: [], query: [] };
        const params = Object.fromEntries(namesOf(key).map((n) => [n, 'p1']));
        const base = Object.fromEntries(f.body.map((b) => [b, plausible(b)]));
        const baseQ = Object.fromEntries(f.query.map((b) => [b, String(plausible(b))]));
        for (const v of ODD) {
          // every field at once, in the body and in the address
          let { r } = await ask(key, { params, body: Object.fromEntries(f.body.map((b) => [b, v])), query: Object.fromEntries(f.query.map((b) => [b, v])) });
          if (failed(r)) bad.push(`${key} all fields: ${r.status} ${JSON.stringify(r.body)}`);
          // one at a time, the rest as a person would send them
          for (const b of f.body) { ({ r } = await ask(key, { params, body: Object.assign({}, base, { [b]: v }), query: baseQ })); if (failed(r)) bad.push(`${key} body.${b}: ${r.status}`); }
          for (const q of f.query) { ({ r } = await ask(key, { params, body: base, query: Object.assign({}, baseQ, { [q]: v }) })); if (failed(r)) bad.push(`${key} query.${q}: ${r.status}`); }
        }
      }
    });
    assert.ok(keys.length >= 150, `only ${keys.length} routes were found`);
    assert.deepStrictEqual(bad, []);
  });

  it('INPUT-2: true, false, an object or a list sent in place of text is never kept as words', async () => {
    const bad = [];
    await quietly(async () => {
      for (const key of keys) {
        const f = fields[key] || { body: [], query: [] };
        const params = Object.fromEntries(namesOf(key).map((n) => [n, 'p1']));
        const base = Object.fromEntries(f.body.map((b) => [b, plausible(b)]));
        for (const b of f.body) for (const v of NOT_TEXT) {
          const { r, kept } = await ask(key, { params, body: Object.assign({}, base, { [b]: v }) });
          if (r.status < 300 && kept.length) bad.push(`${key} body.${b}=${JSON.stringify(v)}: ${kept.slice(0, 2).join('; ')}`);
        }
      }
    });
    assert.deepStrictEqual(bad, []);
  });

  it('INPUT-3: no route is reached with a name in its address that is not one; every name in any address is checked', async () => {
    const used = new Set();
    for (const f of ['index.js', 'store.js', 'storeCare.js', 'storeBooks.js']) {
      const s = fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8') : '';
      for (const m of s.matchAll(/\.(?:get|post|put|delete|patch)\(\s*'([^']*)'/g)) for (const n of m[1].matchAll(/:(\w+)/g)) used.add(n[1]);
    }
    assert.ok(used.size >= 5);
    for (const n of used) assert.ok((w.params[n] || []).length >= 1, `the name :${n} is used in an address but never checked`);
    const bad = [];
    await quietly(async () => {
      for (const key of keys) {
        const names = namesOf(key);
        if (!names.length) continue;
        for (const wrong of ['a/b', 'o1/x/y', '..', '.', '__x__', 'a b', '', 'x'.repeat(201)]) for (const n of names) {
          const params = Object.fromEntries(names.map((x) => [x, x === n ? wrong : 'p1']));
          const { r } = await ask(key, { params, body: {} });
          const api = key.split(' ')[1].startsWith('/api/');
          const refused = api ? (r.status === 400 && r.body && r.body.error === 'bad id') : r.status === 404;
          if (!refused) bad.push(`${key} :${n}=${JSON.stringify(wrong).slice(0, 20)} -> ${r.status} ${JSON.stringify(r.body).slice(0, 60)}`);
        }
      }
    });
    assert.deepStrictEqual(bad, []);
    // a real name goes on to the route: every check lets it through (an id, a uid, a page's id with - _ : .)
    for (const n of used) for (const fn of w.params[n]) for (const v of ['p1', 'Abc_12-x', 'u_bello', 'STO-MJ2K9X1-0A1B2C3D4E', 'a.b:c', 'x'.repeat(200)]) {
      let went = false;
      fn({ path: '/api/x' }, { status() { return this; }, json() { return this; }, type() { return this; }, send() { return this; } }, () => { went = true; }, v);
      assert.ok(went, `:${n}=${v} was refused`);
    }
  });

  it('INPUT-4: "__proto__" sent anywhere changes nothing of the server\'s own objects', async () => {
    const body = JSON.parse('{"__proto__":{"polluted":"yes"},"text":"hello there","a":{"__proto__":{"polluted":"yes"}},"items":[{"__proto__":{"polluted":"yes"}}]}');
    await quietly(async () => {
      for (const key of keys) await ask(key, { params: Object.fromEntries(namesOf(key).map((n) => [n, 'p1'])), body: JSON.parse(JSON.stringify(body)) });
    });
    assert.strictEqual(({}).polluted, undefined);
    assert.strictEqual(Object.prototype.polluted, undefined);
  });

  it('INPUT-5: set up in the right order - the plain address reader first, the body made safe as it is read, JSON for no such /api route', async () => {
    assert.strictEqual(w.settings['query parser'], 'simple');
    const setAt = SRC.indexOf("app.set('query parser', 'simple');");
    assert.ok(setAt > 0 && setAt < SRC.indexOf('app.use('), 'Express fixes how it reads addresses at its first app.use');
    const jsonAt = SRC.indexOf("app.use(express.json({ limit: '50kb' }));");
    const safeAt = SRC.indexOf('app.use(safeInput.safeBody);');
    assert.ok(jsonAt > 0 && safeAt > jsonAt, 'made safe after it is read');
    assert.ok(!/app\.(use|get|post|put|delete|patch)\(/.test(SRC.slice(jsonAt + 10, safeAt)), 'nothing in between');
    // the shop's routes too: none of them is registered before the body is made safe
    const safe = w.uses.find((u) => typeof u.args[0] === 'function' && u.args[0].name === 'safeBody');
    assert.ok(safe, 'safeBody is used');
    const early = Object.keys(w.routes).filter((k) => w.order[k] < safe.seq);
    assert.deepStrictEqual(early.sort(), ['GET /health', 'POST /api/paystack/store-webhook', 'POST /api/paystack/webhook', 'POST /api/whatsapp/webhook'], 'only these come before (they read bytes)');
    // an /api address that is no route: JSON, after every route
    const last = w.uses.find((u) => typeof u.args[0] === 'function' && u.args[0].name === 'noSuchRoute');
    assert.ok(last, 'noSuchRoute is used');
    assert.ok(Object.keys(w.routes).every((k) => w.order[k] < last.seq), 'after every route, the shop\'s included');
    let status = 0, body = null, went = false;
    const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
    last.args[0]({ path: '/api/nothing/here' }, res, () => { went = true; });
    assert.deepStrictEqual([status, body, went], [404, { error: 'not found', message: 'not found' }, false]);
    last.args[0]({ path: '/browse/nothing' }, res, () => { went = true; });
    assert.ok(went, 'other addresses are left to what comes after');
  });

  it('INPUT-6: ordinary requests still do what they did', async () => {
    await quietly(async () => {
      let { r } = await ask('POST /api/comments', { body: { postId: 'p1', text: 'Nice phone, is it new?' } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      const c = [...w.db._store.entries()].find(([k]) => k.startsWith('posts/p1/comments/'));
      assert.ok(c && c[1].content === 'Nice phone, is it new?', 'the comment is kept as written');
      assert.strictEqual(r.body.comment.content, 'Nice phone, is it new?');
      ({ r } = await ask('POST /api/support/tickets', { body: { subject: 'Payment', text: 'I paid twice for one order', category: 'PAYMENT' } }));
      assert.ok(r.status < 300, JSON.stringify(r.body));
      const t = [...w.db._store.entries()].find(([k]) => k.startsWith('support_tickets/'));
      assert.ok(t && JSON.stringify(t[1]).includes('I paid twice for one order'));
      ({ r } = await ask('GET /api/users/search', { query: { q: 'bel' } }));
      assert.strictEqual(r.status, 200);
      ({ r } = await ask('GET /api/username/available', { query: { u: 'newname' } }));
      assert.deepStrictEqual(r.body, { valid: true, available: true });
      ({ r } = await ask('GET /api/username/available', { query: { u: 'amina' } }));
      assert.deepStrictEqual(r.body, { valid: true, available: false });
      ({ r } = await ask('GET /api/support/tickets/:id', { params: { id: 'nosuchticket' } }));
      assert.strictEqual(r.status, 404);
    });
  });

  it('INPUT-7: the two Paystack addresses answer 400 to a request with no bytes; the money report wants real times', async () => {
    await quietly(async () => {
      for (const key of ['POST /api/paystack/webhook', 'POST /api/paystack/store-webhook']) {
        const { r } = await ask(key, { body: {}, headers: { 'x-paystack-signature': 'abc' } });
        assert.strictEqual(r.status, 400, key);
      }
      // a body of bytes still goes on to the signature check (and a wrong signature is refused there)
      const { r } = await ask('POST /api/paystack/webhook', { body: Buffer.from('{"event":"charge.success"}'), headers: { 'x-paystack-signature': 'wrong' } });
      assert.strictEqual(r.status, 401);
      for (const body of [{ toMs: 1e21 }, { fromMs: 1, toMs: 1000 }, { fromMs: Date.UTC(2019, 0, 1), toMs: Date.UTC(2019, 0, 5) }, { toMs: Date.now() + 40 * 86400e3 }]) {
        const x = await ask('POST /api/admin/jobs/reconciliation-report', { body });
        assert.strictEqual(x.r.status, 400, JSON.stringify(body));
      }
      const fine = await ask('POST /api/admin/jobs/reconciliation-report', { body: {} });
      assert.strictEqual(fine.r.status, 200, JSON.stringify(fine.r.body));
    });
  });
});
