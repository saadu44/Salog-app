'use strict';
// The countries of the world and their calling codes (countries.js): what a person chooses at sign-up, and which
// country a number is from.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { COUNTRIES, DIAL, countryCode, countryOfPhone } = require('../../countries');

const FIXTURE = path.join(__dirname, '../../../storecore/src/test/resources/contract/dial-codes.json');

describe('Countries and their calling codes', () => {
  it('CO-1: a country one may choose, and the country of a number', () => {
    assert.deepStrictEqual(['NG', 'gb', ' us ', 'AQ', 'XX', 'NGA', '', null, undefined, {}].map(countryCode), ['NG', 'GB', 'US', '', '', '', '', '', '', '']);
    const of = { '08031234567': 'NG', '+447700900123': 'GB', '+12025550123': 'US', '+2250701020304': 'CI', '+971501234567': 'AE', '+33612345678': 'FR', '+966501234567': 'SA', '+79161234567': 'RU', '+22790123456': 'NE', '+233241234567': 'GH', '+8613812345678': 'CN', '+35312345678': 'IE', '+390612345678': 'IT', '': '', '0803': '', '+999123456789': '' };
    for (const [phone, want] of Object.entries(of)) assert.strictEqual(countryOfPhone(phone), want, phone);
  });

  it('CO-2: every country with a code is one of the world\'s; the Android apps\' copy is this list (checked there against libphonenumber)', () => {
    for (const [cc, code] of Object.entries(DIAL)) {
      assert.ok(COUNTRIES[cc], cc);
      assert.match(code, /^[1-9]\d{0,2}$/, cc);
    }
    for (const cc of Object.keys(COUNTRIES)) if (!DIAL[cc]) assert.ok(['AQ', 'BV', 'HM', 'TF', 'GS', 'UM', 'PN'].includes(cc), `${cc} has no code`);
    const want = { dial: DIAL, countries: Object.keys(COUNTRIES) };
    if (process.env.WRITE_CONTRACT === '1') fs.writeFileSync(FIXTURE, JSON.stringify(want, null, 1) + '\n');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), want, 'run with WRITE_CONTRACT=1 to write the copy again');
    // calling codes are prefix-free: no code is the start of another's (so the first that fits a number is its own)
    const codes = [...new Set(Object.values(DIAL))];
    for (const a of codes) for (const b of codes) if (a !== b) assert.ok(!b.startsWith(a), `${a} / ${b}`);
  });
});
