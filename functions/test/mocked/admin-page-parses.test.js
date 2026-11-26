'use strict';
// The admin page is one HTML file with its script inside it. The other tests pull single functions
// out of that script and run them - so a slip anywhere else in it (a bracket left open, say) passes
// every one of them while the page itself does nothing at all when it is opened: a script that does
// not parse does not run, not even its first line.
//
// That happened on 26 November 2026, and was caught only because the page was opened in a browser
// before the change was pushed. This test makes the check permanent: every script in admin.html must
// parse. It is parsed only - nothing in it is run.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAdminHtmlSource } = require('../support/extractSource');

describe('The admin page\'s own script', () => {
  const html = readAdminHtmlSource();
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

  it('ADMINPARSE-1: the page has its script inside it (if this fails the test below is checking nothing)', () => {
    assert.ok(inline.length >= 1);
    assert.ok(inline.some((code) => code.includes('function viewHome') || code.includes('viewHome')), 'the script with the page\'s views was found');
  });

  it('ADMINPARSE-2: every script in the page parses', () => {
    inline.forEach((code, i) => {
      try { new vm.Script(code, { filename: `admin.html <script> #${i + 1}` }); }
      catch (e) { assert.fail(`script #${i + 1} in admin.html does not parse - the page would not work at all: ${e.message}\n${String(e.stack).split('\n').slice(0, 4).join('\n')}`); }
    });
  });

  it('ADMINPARSE-3: the check itself notices a bracket left open', () => {
    const broken = inline[inline.length - 1].replace(/\)\);/, ');');   // take one ")" out of the first "));"
    assert.throws(() => new vm.Script(broken), SyntaxError);
  });
});
