'use strict';
// Extracts releaseButtonEnabled(), the pure function in admin.html that decides whether the "Release"
// button in the payout account-release tool should be enabled, directly from the CURRENT admin.html --
// never a hand-copied reimplementation. It takes no DOM and closes over nothing, specifically so it can
// be pulled out and run standalone like this. Used by test/mocked/admin-release-button-state.test.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readAdminHtmlSource, extractBetween, ADMIN_HTML_PATH } = require('./extractSource');

function loadReleaseButtonEnabled() {
  const source = readAdminHtmlSource();
  const fnSrc = extractBetween(source, 'function releaseButtonEnabled(lookup,current){', '\n\n// ---------- Payouts (withdrawal requests) ----------', ADMIN_HTML_PATH);
  const tmpFile = path.join(os.tmpdir(), `salog-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(tmpFile, fnSrc + '\nmodule.exports = releaseButtonEnabled;\n');
  return require(tmpFile);
}

module.exports = { loadReleaseButtonEnabled };
