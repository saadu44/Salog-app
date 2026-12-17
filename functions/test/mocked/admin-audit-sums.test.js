'use strict';
// Every change an admin makes is a line in admin_logs (adminAudit, index.js). The owner reads a member of staff's
// lines on the shop's admin page: the line has to say how much money a request carried, and whether it was done.
// adminAudit is read out of index.js and run against a stand-in for Firestore and for the response.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
function audit() {
  const m = src.match(/async function adminAudit\(req, res, next\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'adminAudit is in index.js');
  const lines = [];
  const db = { collection: (name) => ({ add: async (data) => { const line = { name, data }; lines.push(line); return { update: async (more) => { Object.assign(line.data, more); } }; } }) };
  const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const fn = new Function('db', 'clip', 'nowMs', m[0] + '; return adminAudit;')(db, clip, () => 1765000000000);
  return { fn, lines };
}
const res = () => Object.assign(new EventEmitter(), { statusCode: 200 });

describe('the admin log', () => {
  it('AUD-1: a line keeps the sums of money the request carried - whole kobo only, at most six - and not other numbers', async () => {
    const a = audit(), r = res();
    let went = false;
    await a.fn({ uid: 'u_m', method: 'POST', originalUrl: '/api/admin/store/orders/STO-1/paid-by-hand?x=1', params: { id: 'STO-1' }, ip: '1.2.3.4',
      body: { amountKobo: 5000000, limitKobo: 20000000, discountKobo: 1.5, priceKobo: '900', qty: 3, note: 'Cash at the shop', aKobo: 1, bKobo: 2, cKobo: 3, dKobo: 4, eKobo: 5 } }, r, () => { went = true; });
    const l = a.lines[0];
    assert.deepStrictEqual([went, l.name, l.data.path, l.data.note, l.data.sums], [true, 'admin_logs', '/api/admin/store/orders/STO-1/paid-by-hand', 'Cash at the shop', { amountKobo: 5000000, limitKobo: 20000000, aKobo: 1, bKobo: 2, cKobo: 3, dKobo: 4 }]);
    assert.strictEqual(l.data.status, undefined, 'no answer yet');
    r.statusCode = 403; r.emit('finish'); await new Promise((d) => setImmediate(d));
    assert.strictEqual(l.data.status, 403, 'refused, and the line says so');
  });
  it('AUD-2: a request with no money in it has no sums; a body that is no object is no trouble', async () => {
    const a = audit();
    await a.fn({ uid: 'u_m', method: 'DELETE', originalUrl: '/api/admin/store/products/p1', params: { id: 'p1' }, body: undefined }, res(), () => {});
    await a.fn({ uid: 'u_m', method: 'POST', originalUrl: '/api/admin/store/coupons', params: {}, body: [1, 2] }, res(), () => {});
    assert.deepStrictEqual(a.lines.map((l) => 'sums' in l.data), [false, false]);
  });
});
