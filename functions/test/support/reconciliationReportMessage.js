'use strict';
// Extracts reconciliationReportMessage(), the pure function in admin.html that turns a reconciliation
// report's own summary/coverage/errors into the toast text and kind the admin sees, directly from the
// CURRENT admin.html -- never a hand-copied reimplementation. It takes no DOM and closes over nothing,
// specifically so it can be pulled out and run standalone like this, the same way releaseButtonEnabled.js
// does for the payout-release button. Used by test/mocked/admin-reconciliation-report-display.test.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readAdminHtmlSource, extractBetween, ADMIN_HTML_PATH } = require('./extractSource');

function loadReconciliationReportMessage() {
  const source = readAdminHtmlSource();
  const fnSrc = extractBetween(source, 'function reconciliationReportMessage(report){', '\nasync function viewHome(){', ADMIN_HTML_PATH);
  const tmpFile = path.join(os.tmpdir(), `salog-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(tmpFile, fnSrc + '\nmodule.exports = reconciliationReportMessage;\n');
  return require(tmpFile);
}

module.exports = { loadReconciliationReportMessage };
