'use strict';
// An amount in words, as it stands on a paper beside its figures (functions/words.js).
//   WORDS-1  whole naira, in every size, with "and" where an English paper puts it
//   WORDS-2  kobo are said; what is not an amount has no words
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { nairaWords } = require('../../words');

describe('an amount in words', () => {
  it('WORDS-1: whole naira, in every size', () => {
    const say = (naira) => nairaWords(naira * 100);
    assert.strictEqual(say(0), 'Zero naira only');
    assert.strictEqual(say(1), 'One naira only');
    assert.strictEqual(say(13), 'Thirteen naira only');
    assert.strictEqual(say(20), 'Twenty naira only');
    assert.strictEqual(say(99), 'Ninety-nine naira only');
    assert.strictEqual(say(100), 'One hundred naira only');
    assert.strictEqual(say(105), 'One hundred and five naira only');
    assert.strictEqual(say(1000), 'One thousand naira only');
    assert.strictEqual(say(1005), 'One thousand and five naira only');
    assert.strictEqual(say(1500), 'One thousand, five hundred naira only');
    assert.strictEqual(say(130100), 'One hundred and thirty thousand, one hundred naira only');
    assert.strictEqual(say(376000), 'Three hundred and seventy-six thousand naira only');
    assert.strictEqual(say(1000000), 'One million naira only');
    assert.strictEqual(say(1000001), 'One million and one naira only');
    assert.strictEqual(say(2450319), 'Two million, four hundred and fifty thousand, three hundred and nineteen naira only');
    assert.strictEqual(say(5000000012), 'Five billion and twelve naira only');
    assert.strictEqual(say(999999999999), 'Nine hundred and ninety-nine billion, nine hundred and ninety-nine million, nine hundred and ninety-nine thousand, nine hundred and ninety-nine naira only');
  });
  it('WORDS-2: kobo are said; what is not an amount has no words', () => {
    assert.strictEqual(nairaWords(150), 'One naira, fifty kobo only');
    assert.strictEqual(nairaWords(5), 'Zero naira, five kobo only');
    assert.strictEqual(nairaWords(1000099), 'Ten thousand naira, ninety-nine kobo only');
    for (const bad of [-1, 1.5, NaN, Infinity, '100', null, undefined, 100000000000000]) assert.strictEqual(nairaWords(bad), '', String(bad));
  });
});
