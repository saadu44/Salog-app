'use strict';
// The words under the admin's list of listings (productLine() and productsListNote() in admin.html).
// The rule held here: a search that stopped before the oldest listing must say so - "nothing found"
// may never be read as "there is none" when not everything was looked at.
// The answers fed in are the REAL route's (../support/catalogModule.js) over a stand-in database.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadAdminFeePage } = require('../support/adminFeePage');
const { buildCatalogModule } = require('../support/catalogModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const page = loadAdminFeePage();
const T0 = 1764000000000, pid = (n) => `prod_${T0 + n * 1000}`;
const answer = async (n, query, title0) => {
  const docs = {};
  for (let i = 0; i < n; i++) docs[`products/${pid(i)}`] = { title: i === 0 && title0 ? title0 : `Item ${i}`, priceNgn: 1000, stock: 5, sellerId: 's1', sellerName: 'Shop', createdAt: T0 + i * 1000, isActive: true };
  const db = makeMockFirestore(docs); db.realOrder = true;
  const res = makeRes(); await buildCatalogModule(db).adminProducts(makeReq('admin1', {}, { query }), res);
  return res._body;
};

describe('Admin page: the list of listings, in words', () => {
  it('PRODPAGE-1: one listing\'s small print: stock, seller, when, its id - and "paused" when its seller paused it', () => {
    assert.strictEqual(page.productLine({ id: 'prod_1', stock: 4, sellerName: 'Kano Fabrics', sellerId: 'u1', isActive: true }, '3 d ago'), 'Stock 4 · Kano Fabrics · listed 3 d ago · prod_1');
    assert.strictEqual(page.productLine({ id: 'prod_2', stock: 0, sellerName: '', sellerId: 'u1', isActive: false }, ''), 'Paused by its seller · Stock 0 · u1 · prod_2');
    assert.strictEqual(page.productLine({ id: 'prod_3' }, ''), 'Stock — · (no seller) · prod_3');
  });
  it('PRODPAGE-2: browsing - nothing is said while there are older listings to show; at the end it says that is all', async () => {
    const more = await answer(120, {});
    assert.strictEqual(page.productsListNote(more, '', 50), '');
    const all = await answer(20, {});
    assert.strictEqual(page.productsListNote(all, '', 20), 'That is every listing.');
    assert.strictEqual(page.productsListNote(await answer(0, {}), '', 0), '');
  });
  it('PRODPAGE-3: a search that read every listing says so, found or not', async () => {
    assert.strictEqual(page.productsListNote(await answer(30, { q: 'item 7' }), 'item 7', 1), 'That is every listing that matches.');
    assert.strictEqual(page.productsListNote(await answer(30, { q: 'walrus' }), 'walrus', 0), 'Every listing was looked at.');
  });
  it('PRODPAGE-4: a search that stopped early says it has not looked at everything, and how to go on', async () => {
    const j = await answer(2100, { q: 'walrus' }, 'A walrus');
    assert.deepStrictEqual([j.products.length, j.searchedAll], [0, false]);
    assert.strictEqual(page.productsListNote(j, 'walrus', 0), 'Not every listing has been looked at yet: this search read 2000 and stopped. "Search older listings" carries on from there.');
  });
});
