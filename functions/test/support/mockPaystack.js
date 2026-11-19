'use strict';
// A fake `paystack(method, path, body)` call whose /transfer, /transfer/verify and /bank outcomes are
// controlled per test, and which logs every call so a test can assert exactly how many real transfer
// attempts were ever made. This never talks to the real Paystack API -- see test/integration/README.md.
function makeMockPaystack(callLog, { transferOutcome = 'success', verifyImpl = null, bankListImpl = null } = {}) {
  return async (method, urlPath) => {
    callLog.push(urlPath);
    if (urlPath.indexOf('/bank/resolve') === 0) return { ok: true, json: { data: { account_name: 'Real Account Owner' } } };
    if (urlPath.indexOf('/bank?') === 0) { if (bankListImpl) return bankListImpl(urlPath); return { ok: true, json: { data: [], meta: {} } }; }
    if (urlPath === '/transferrecipient') return { ok: true, json: { data: { recipient_code: 'RCP_test' } } };
    if (urlPath === '/transfer') {
      if (transferOutcome === 'success') return { ok: true, json: { data: { status: 'success' } } };
      if (transferOutcome === 'rejected') return { ok: false, httpStatus: 400, json: { message: 'bad recipient' } };
      if (transferOutcome === 'hang') return { ok: false, httpStatus: 0, json: {}, networkError: true };   // we never learn what really happened
    }
    if (/^\/transfer\/verify\//.test(urlPath)) {
      if (verifyImpl) return verifyImpl(urlPath);
      return { ok: false, httpStatus: 0, json: {}, networkError: true };   // "uncertain" by default
    }
    return { ok: true, json: { data: {} } };
  };
}

module.exports = { makeMockPaystack };
