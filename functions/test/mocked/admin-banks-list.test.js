'use strict';
// REAL executed test for GET /api/admin/banks (functions/index.js), which feeds the admin panel's
// searchable bank-name dropdown (replacing the old free-text "bank code" input). Extracted byte-for-byte
// from the CURRENT functions/index.js (see ../support/banksModule.js) and run against a fake Paystack
// that mimics the real GET /bank?country=nigeria&use_cursor=true&perPage=100 contract (confirmed
// against Paystack's own docs when this suite was first written), including pagination, a duplicate
// entry, an inactive entry and a malformed entry - exactly the kind of real-world mess a third-party
// API can hand back.
//
// MOCKED: Paystack's bank list is a locally-defined fake. No live Paystack call is made - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildBanksModule } = require('../support/banksModule');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

// A fake Paystack /bank that actually honours use_cursor pagination the way the real one does: the
// first call (no &next=) returns page1 plus a cursor, the next call (with that exact &next=) returns
// page2 with no further cursor.
function pagedBankList({ page1 = [], page2 = null, failAlways = false } = {}) {
  return (urlPath) => {
    if (failAlways) return { ok: false, httpStatus: 500, json: {} };
    if (!/next=/.test(urlPath)) return { ok: true, json: { data: page1, meta: page2 ? { next: 'CURSOR_ABC' } : {} } };
    if (!/next=CURSOR_ABC/.test(urlPath)) return { ok: true, json: { data: [], meta: {} } };   // wrong cursor - would be a real bug
    return { ok: true, json: { data: page2 || [], meta: {} } };
  };
}

describe('GET /api/admin/banks', () => {
  describe('BANKS-1/2: a realistic two-page response, then a cached re-request', () => {
    let callLog, res1, res2;
    before(async () => {
      callLog = [];
      const bankListImpl = pagedBankList({
        page1: [
          { code: '058', name: 'GTBank', active: true, id: 1, slug: 'gtbank', createdAt: 'x' },
          { code: '044', name: 'Access Bank', active: true, id: 2 },
          { code: '999', name: 'Dead Bank', active: false, id: 3 },   // must be filtered out
        ],
        page2: [
          { code: '058', name: 'GTBank', active: true, id: 1 },        // duplicate of page1 - must be deduped
          { code: '011', name: 'First Bank', active: true, id: 4 },
        ],
      });
      const { handler } = buildBanksModule(makeMockPaystack(callLog, { bankListImpl }));
      res1 = makeRes();
      await handler(makeReq(null, {}), res1);
      // BANKS-2 (same module instance, same in-memory cache): calling the route again immediately must
      // be served from cache - Paystack must NOT be hit again.
      res2 = makeRes();
      await handler(makeReq(null, {}), res2);
    });

    it('BANKS-1: both pages were actually fetched (cursor followed)', () => {
      assert.strictEqual(callLog.length, 2, JSON.stringify(callLog));
    });
    it('BANKS-1b: response shape is {ok:true, banks:[...]}', () => {
      assert.ok(res1._body && res1._body.ok === true && Array.isArray(res1._body.banks), JSON.stringify(res1._body));
    });
    it('BANKS-1c: inactive bank excluded, duplicate code collapsed to one, 3 banks remain', () => {
      const names = res1._body.banks.map((b) => b.name);
      assert.strictEqual(names.length, 3, JSON.stringify(names));
    });
    it('BANKS-1d: sorted by name (Access Bank, First Bank, GTBank)', () => {
      const names = res1._body.banks.map((b) => b.name);
      assert.deepStrictEqual(names, ['Access Bank', 'First Bank', 'GTBank']);
    });
    it('BANKS-1e: each entry is ONLY {name,code} - no Paystack internals leaked', () => {
      assert.ok(res1._body.banks.every((b) => Object.keys(b).sort().join(',') === 'code,name'), JSON.stringify(res1._body.banks));
    });
    it('BANKS-1f: GTBank kept its real code 058 despite appearing twice', () => {
      assert.strictEqual(res1._body.banks.find((b) => b.name === 'GTBank').code, '058');
    });
    it('BANKS-2: a second call within the cache window does not re-fetch Paystack', () => {
      assert.strictEqual(callLog.length, 2, JSON.stringify(callLog));
    });
    it('BANKS-2b: the cached response is the same list', () => {
      assert.deepStrictEqual(res2._body.banks, res1._body.banks);
    });
  });

  describe('BANKS-3: Paystack unreachable on a cold cache', () => {
    let res, threw;
    before(async () => {
      const { handler } = buildBanksModule(makeMockPaystack([], { bankListImpl: pagedBankList({ failAlways: true }) }));
      res = makeRes();
      threw = false;
      try { await handler(makeReq(null, {}), res); } catch (e) { threw = true; }
    });
    it('BANKS-3: a cold-cache Paystack failure never throws', () => {
      assert.strictEqual(threw, false);
    });
    it('BANKS-3b: the route still answers 200 with an empty list, not an error', () => {
      assert.ok(res._body && res._body.ok === true && Array.isArray(res._body.banks) && res._body.banks.length === 0, JSON.stringify(res._body));
    });
  });

  describe('BANKS-4: malformed entries from Paystack', () => {
    it('BANKS-4: malformed entries are skipped, only the 2 real banks remain', async () => {
      const bankListImpl = pagedBankList({
        page1: [
          { code: '058', name: 'GTBank', active: true },
          { code: '', name: 'No Code Bank', active: true },     // missing code
          { code: '070', name: '', active: true },               // missing name
          null,                                                   // not even an object
          { code: '033', name: 'United Bank for Africa', active: true },
        ],
      });
      const { handler } = buildBanksModule(makeMockPaystack([], { bankListImpl }));
      const res = makeRes();
      await handler(makeReq(null, {}), res);
      const names = res._body.banks.map((b) => b.name);
      assert.ok(names.length === 2 && names.indexOf('No Code Bank') === -1 && names.indexOf('') === -1, JSON.stringify(names));
    });
  });
});
