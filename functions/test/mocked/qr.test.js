'use strict';
// The QR code the shop's papers carry is made by our own code (functions/qr.js). These patterns were read back
// with a QR reader (OpenCV's) when the maker was written - all of 21, of every size it makes - and are pinned here
// by their fingerprint, so that a change to the maker that alters a pattern has to be read back again.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { qrRows } = require('../../qr');

const print = (rows) => crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
const URL_OF_A_PAPER = 'https://api.salogapp.com/store/check/STO-MJ2K9X1-0A1B2C3D4E';

describe('the QR code on a paper', () => {
  it('QR-1: the pattern of a paper\'s address, and of one letter, are the ones a reader read back', () => {
    const paper = qrRows(URL_OF_A_PAPER), one = qrRows('A');
    assert.deepStrictEqual([paper.length, print(paper)], [33, 'd3468ad983998f495391313a16f569125a022a3c39db66fcf69ea59cd64ec4c6']);
    assert.deepStrictEqual([one.length, print(one)], [21, 'bc9009ae87ca68f1d256b69eb26362086d73d9f0b95f1e9f3dccae752626c3b6']);
  });
  it('QR-2: a pattern is a square of 0 and 1, as large as the text needs, with the three corners a reader finds it by', () => {
    const corner = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
    for (const [bytes, side] of [[1, 21], [14, 21], [15, 25], [26, 25], [27, 29], [42, 29], [43, 33], [62, 33], [63, 37], [84, 37], [85, 41], [106, 41]]) {
      const rows = qrRows('x'.repeat(bytes));
      assert.strictEqual(rows.length, side, bytes + ' bytes');
      assert.ok(rows.every((r) => r.length === side && /^[01]+$/.test(r)));
      const at = (r0, c0) => corner.every((line, i) => rows[r0 + i].slice(c0, c0 + 7) === line);
      assert.ok(at(0, 0) && at(0, side - 7) && at(side - 7, 0), 'three corners');
      // the white line round each corner, the timing lines between them, and the square that is always dark
      assert.ok(rows[7].slice(0, 8) === '00000000' && rows[7].slice(side - 8) === '00000000' && rows[side - 8].slice(0, 8) === '00000000');
      for (let i = 8; i < side - 8; i++) { assert.strictEqual(rows[6][i], i % 2 === 0 ? '1' : '0'); assert.strictEqual(rows[i][6], i % 2 === 0 ? '1' : '0'); }
      assert.strictEqual(rows[side - 8][8], '1');
    }
  });
  it('QR-3: nothing is made of nothing, nor of more than fits - and letters outside English are counted in bytes', () => {
    assert.deepStrictEqual([qrRows(''), qrRows(null), qrRows(undefined), qrRows('x'.repeat(107))], [null, null, null, null]);
    assert.strictEqual(qrRows('ƙ'.repeat(53)).length, 41);   // 106 bytes
    assert.strictEqual(qrRows('ƙ'.repeat(54)), null);        // 108
    assert.notDeepStrictEqual(qrRows(URL_OF_A_PAPER), qrRows(URL_OF_A_PAPER.replace('4E', '4F')), 'another paper, another pattern');
  });
});
