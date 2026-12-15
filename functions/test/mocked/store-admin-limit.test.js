'use strict';
// The shop's admin page must not run out of requests by being LOOKED at. (It shared Salog's admin budget of
// 20 a minute for everything, and a few tabs of the page are more than that.)
// The wiring is read out of index.js and run with a counting stand-in for express-rate-limit.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
function wiring() {
  const m = src.match(/adminLimit: \/\*shop-admin-limit\*\/([\s\S]*?)\/\*end\*\//);
  assert.ok(m, 'the shop is given its own admin limit');
  const made = [];
  const rateLimit = (o) => {
    const seen = new Map(); made.push(o);
    return (req, res, next) => { const k = o.keyGenerator(req), n = (seen.get(k) || 0) + 1; seen.set(k, n); if (n > o.limit) return res.status(429).json(o.message); next(); };
  };
  const MSG = { error: 'Too many admin actions at once - please wait a moment and try again.' };
  const limit = new Function('rateLimit', 'userKey', 'ADMIN_RATE_MSG', 'return ' + m[1])(rateLimit, (req) => 'uid:' + req.uid, MSG);
  const ask = (method, uid) => { let out = 200; limit({ method, uid }, { status: (c) => ({ json: (b) => { out = [c, b.error]; } }) }, () => {}); return out; };
  return { made, ask, MSG };
}

describe('the shop\'s admin page and the rate limit', () => {
  it('SAL-1: walking through every tab of the page many times is not "too many actions" - reading has its own, larger budget', () => {
    const w = wiring();
    for (let i = 0; i < 300; i++) assert.strictEqual(w.ask('GET', 'amina'), 200, 'read ' + (i + 1));
    assert.deepStrictEqual(w.ask('GET', 'amina'), [429, w.MSG.error], 'and there IS an end to it, said in a sentence');
    // reading to the end has used none of what there is for changing things
    assert.strictEqual(w.ask('POST', 'amina'), 200);
  });
  it('SAL-2: changing things is still held tighter than reading, per person, and does not use up the reading', () => {
    const w = wiring();
    for (const [i, m] of Array.from({ length: 120 }, (_, k) => [k, ['POST', 'PUT', 'DELETE'][k % 3]])) assert.strictEqual(w.ask(m, 'amina'), 200, 'change ' + (i + 1));
    assert.deepStrictEqual([w.ask('POST', 'amina'), w.ask('DELETE', 'amina'), w.ask('GET', 'amina'), w.ask('POST', 'bala')], [[429, w.MSG.error], [429, w.MSG.error], 200, 200]);
    assert.deepStrictEqual(w.made.map((o) => [o.limit, o.windowMs]), [[300, 60000], [120, 60000]]);
  });
  it('SAL-3: Salog\'s own admin routes keep the budget they had; the shop no longer draws on it', () => {
    assert.ok(/const adminActLimit = rateLimit\(\{ windowMs: 60_000, limit: 20,/.test(src), 'acting: 20 a minute, as it was');
    // ...and looking is not counted with acting there either
    const m = src.match(/const adminLimit = (\(req, res, next\) => [^\n]+);/);
    const route = new Function('adminReadLimit', 'adminActLimit', 'return ' + m[1])(() => 'read', () => 'act');
    assert.deepStrictEqual(['GET', 'POST', 'PUT', 'DELETE'].map((method) => route({ method })), ['read', 'act', 'act', 'act']);
    assert.ok(/const adminReadLimit = rateLimit\(\{ windowMs: 60_000, limit: 180,/.test(src));
    const reg = src.slice(src.indexOf('store.register(app, {'));
    assert.ok(!/adminAudit, adminLimit,/.test(reg.slice(0, 1500)), 'not the shared one');
  });
  // BOTH ADMIN PAGES: told 429, the page waits and asks again by itself. The function is read out of each page and run.
  for (const page of ['store-admin.html', 'admin.html']) {
    it('SAL-4 ' + page + ': "asked too often" is not an error on the screen - the page waits as long as the server says and asks again', async () => {
      const html = fs.readFileSync(path.join(__dirname, '..', '..', page), 'utf8');
      const m = html.match(/\/\*patient\*\/([\s\S]*?)\/\*end\*\//);
      assert.ok(m);
      const make = () => { const waits = [], said = [];
        const patient = new Function('setTimeout', 'toast', 't', m[1] + '; return patient;')((fn, ms) => { waits.push(ms); fn(); }, (w) => said.push(w), (en) => en);
        return { patient, waits, said }; };
      const answer = (status, headers) => ({ status, headers: { get: (k) => (headers || {})[k] || null } });
      // refused twice (the server says: 12 seconds, then 5), then served: one answer, no error, and it waited what it was told (and a second more)
      const a = make(), replies = [answer(429, { 'RateLimit-Reset': '12' }), answer(429, { 'Retry-After': '5' }), answer(200)];
      let asked = 0;
      const r = await a.patient(async () => replies[asked++]);
      assert.deepStrictEqual([r.status, asked, a.waits, a.said.length], [200, 3, [13000, 7000], 1], 'said once, not at every wait');
      // the server says nothing about how long: it still waits, longer each time - never a tight loop, never more than about a minute
      const b = make(); let n = 0;
      const last = await b.patient(async () => { n++; return answer(429, n === 2 ? { 'RateLimit-Reset': '999' } : null); });
      assert.deepStrictEqual([last.status, n, b.waits], [429, 5, [3000, 62000, 11000, 15000]], 'four more tries, then it is said as it is');
      // anything else is not waited for: a refusal, a failure, a success come back at once
      for (const status of [200, 400, 401, 403, 500]) { const c = make(); assert.deepStrictEqual([(await c.patient(async () => answer(status))).status, c.waits], [status, []]); }
      // and every request of the page goes through it
      assert.ok(!/const r=await fetch\(/.test(html), 'no request is sent without it');
    });
  }
});
