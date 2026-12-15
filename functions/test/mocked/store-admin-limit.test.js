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
    for (let i = 0; i < 180; i++) assert.strictEqual(w.ask('GET', 'amina'), 200, 'read ' + (i + 1));
    assert.deepStrictEqual(w.ask('GET', 'amina'), [429, w.MSG.error], 'and there IS an end to it, said in a sentence');
    // reading to the end has used none of what there is for changing things
    assert.strictEqual(w.ask('POST', 'amina'), 200);
  });
  it('SAL-2: changing things is still held tighter than reading, per person, and does not use up the reading', () => {
    const w = wiring();
    for (const [i, m] of Array.from({ length: 60 }, (_, k) => [k, ['POST', 'PUT', 'DELETE'][k % 3]])) assert.strictEqual(w.ask(m, 'amina'), 200, 'change ' + (i + 1));
    assert.deepStrictEqual([w.ask('POST', 'amina'), w.ask('DELETE', 'amina'), w.ask('GET', 'amina'), w.ask('POST', 'bala')], [[429, w.MSG.error], [429, w.MSG.error], 200, 200]);
    assert.deepStrictEqual(w.made.map((o) => [o.limit, o.windowMs]), [[180, 60000], [60, 60000]]);
  });
  it('SAL-3: Salog\'s own admin routes keep the budget they had; the shop no longer draws on it', () => {
    assert.ok(/const adminLimit = rateLimit\(\{ windowMs: 60_000, limit: 20,/.test(src));
    const reg = src.slice(src.indexOf('store.register(app, {'));
    assert.ok(!/adminAudit, adminLimit,/.test(reg.slice(0, 1500)), 'not the shared one');
  });
});
