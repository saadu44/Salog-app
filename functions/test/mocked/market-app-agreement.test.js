'use strict';
// The app offers a listing's categories and the marketplace's orders as chips and menus; the server
// accepts only its own lists. Two programs, one list each - this test reads both from the CURRENT
// sources and fails the moment they come apart (a category the app offers that the server refuses,
// or one the server has that no seller can pick; an order the app asks for that the server ignores).
//   server: MARKET_CATEGORIES in functions/index.js, SORTS in functions/catalog.js
//   app:    MarketCategories.ALL and MarketQuery.SORTS in app/src/main/java/com/example/util/MarketQuery.kt
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readIndexSource } = require('../support/extractSource');

const APP_PATH = path.join(__dirname, '..', '..', '..', 'app', 'src', 'main', 'java', 'com', 'example', 'util', 'MarketQuery.kt');
const CATALOG_PATH = path.join(__dirname, '..', '..', 'catalog.js');

// the strings of the first `listOf(` ... `)` after `marker` in `src`
function listAfter(src, marker, what) {
  const at = src.indexOf(marker);
  assert.ok(at >= 0, `${what}: "${marker}" is no longer there - update this test`);
  const open = src.indexOf('(', src.indexOf('listOf', at)), close = src.indexOf('\n    )', open);
  return [...src.slice(open, close < 0 ? undefined : close).matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}
function jsArray(src, marker, what) {
  const at = src.indexOf(marker);
  assert.ok(at >= 0, `${what}: "${marker}" is no longer there - update this test`);
  return [...src.slice(at, src.indexOf('];', at)).matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

describe('The app and the server offer the same lists', () => {
  const app = fs.readFileSync(APP_PATH, 'utf8');
  it('AGREE-1: the categories a seller can pick are exactly the ones the server accepts, in the same order', () => {
    const server = jsArray(readIndexSource(), 'const MARKET_CATEGORIES = [', 'index.js');
    const mine = listAfter(app, 'object MarketCategories', 'MarketQuery.kt');
    assert.ok(server.length >= 10, 'the server\'s list was read');
    assert.deepStrictEqual(mine, server);
  });
  it('AGREE-2: the orders the app offers are the ones the server knows', () => {
    const server = jsArray(fs.readFileSync(CATALOG_PATH, 'utf8'), 'const SORTS = [', 'catalog.js');
    const at = app.indexOf('val SORTS = listOf(');
    assert.ok(at >= 0, 'MarketQuery.SORTS is no longer there - update this test');
    const mine = [...app.slice(at, app.indexOf('\n', at)).matchAll(/"([^"]*)" to /g)].map((m) => m[1]);
    assert.deepStrictEqual(mine, server);
  });
});
