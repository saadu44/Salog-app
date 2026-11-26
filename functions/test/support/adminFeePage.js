'use strict';
// Extracts the plain functions behind the admin page's "Fees and limits" screen from the CURRENT
// admin.html - never a hand-copied reimplementation: settingSmallPrint() (the small print under a
// box), feesNotSetText() (what is stopped while a fee is not set), PAYSTACK_PRICES and profitCheck()
// (what one order earns after Paystack's own charges). They take no DOM and close over nothing else,
// so they can be pulled out and run on their own, the same way reconciliationReportMessage.js does.
// Used by test/mocked/admin-fee-page.test.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readAdminHtmlSource, extractBetween, ADMIN_HTML_PATH } = require('./extractSource');

function loadAdminFeePage() {
  const source = readAdminHtmlSource();
  const src = extractBetween(source, 'function settingSmallPrint(k,limits,defaults,adminOnly){', '\nconst GROUPS=[', ADMIN_HTML_PATH);
  const tmpFile = path.join(os.tmpdir(), `salog-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  // retryRefundsMessage(), moneyOwedReport(), attentionMoreText(), refundCheckReport() and
  // escrowCheckReport() (the Home page's refund button and the "Money check" page) sit in the same
  // stretch of the file and are just as plain.
  fs.writeFileSync(tmpFile, src + '\nmodule.exports = { settingSmallPrint, feesNotSetText, PAYSTACK_PRICES, profitCheck, retryRefundsMessage, moneyOwedReport, attentionMoreText, MONEY_NOT_SEEN, refundCheckReport, escrowCheckReport, CHECK_SHOWN, productLine, productsListNote };\n');
  return require(tmpFile);
}

module.exports = { loadAdminFeePage };
