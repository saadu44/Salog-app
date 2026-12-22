// PHONE NUMBERS OF EVERY COUNTRY (22 December 2026): functions/phones.js, and index.js's copy held equal to it.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mobileOf, phoneOf, formsOf, isForeign } = require('../../phones');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

describe('phone numbers of every country', () => {
  it('PH-1: a Nigerian number in one form however typed; another country\'s as +code, only with its code', () => {
    for (const [typed, kept] of [['0803 123 4567', '08031234567'], ['+234 803 123 4567', '08031234567'], ['2348031234567', '08031234567'], ['+234 0803 123 4567', '08031234567'],
      ['8031234567', '08031234567'], ['0901-234-5678', '09012345678'], ['+44 7700 900123', '+447700900123'], ['0044 7700 900123', '+447700900123'], ['+227 90 12 34 56', '+22790123456'],
      ['+1 (555) 123-4567', '+15551234567'], ['+966 50 123 4567', '+966501234567']]) assert.strictEqual(mobileOf(typed), kept, typed);
    for (const bad of ['', '12345', '0803123456', '01234567890', '0603 123 4567', '447700900123', '+0 123 456 789', '+44 12', '+1234567890123456', '+234 603 123 4567', 'abc']) assert.strictEqual(mobileOf(bad), '', bad);
  });
  it('PH-2: what was kept before is read as before; another country\'s by its +', () => {
    for (const [kept, read] of [['08031234567', '08031234567'], ['2348031234567', '08031234567'], ['+2348031234567', '08031234567'], ['8031234567', '08031234567'], ['+447700900123', '+447700900123']]) assert.strictEqual(phoneOf(kept), read, kept);
    assert.strictEqual(phoneOf(''), '');
  });
  it('PH-3: the forms a number is found by', () => {
    assert.deepStrictEqual(formsOf('08031234567'), ['08031234567', '2348031234567', '+2348031234567', '8031234567']);
    assert.deepStrictEqual(formsOf('+447700900123'), ['+447700900123', '447700900123']);
    assert.deepStrictEqual(formsOf('junk'), []);
    assert.deepStrictEqual([isForeign('+447700900123'), isForeign('08031234567')], [true, false]);
  });
  it('PH-4: the sign-up (index.js) takes numbers in by the very same rule', () => {
    const src = extractBetween(readIndexSource(), 'function mobileNumber(v) {', '\nconst signupLimit', INDEX_JS_PATH);
    const theirs = new Function(`${src}; return mobileNumber;`)();
    for (const v of ['0803 123 4567', '+234 0803 123 4567', '+44 7700 900123', '0044 7700 900123', '447700900123', '+44 12', '', '01234567890', '+1 555 123 4567', '2349061234567']) assert.strictEqual(theirs(v), mobileOf(v), v);
  });
});
