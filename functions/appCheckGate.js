'use strict';
// APP CHECK for the shop's buyers' routes: is the caller the real Salog Store app - or Salog, with the
// shop opened inside it - on a real phone, and not a script holding someone's sign-in? Both apps send
// Firebase's App Check token with every request to the shop (X-Firebase-AppCheck). What a request
// without a good one meets is the owner's to say (STORE_APP_CHECK, a Render setting):
//   not set  - nothing is checked (as before);
//   report   - it is let through, and written in the log, so that the owner can see whether real phones pass;
//   enforce  - it is refused (401), before the sign-in is even looked at.
// Turn to "enforce" only after "report" has shown BOTH released apps passing: a build without the
// token would otherwise be shut out of the shop.
//
// makeGate({ mode, verify, auth, fail, log }) -> (req, res, next)
//   verify(token): resolves if Firebase says the token is good, rejects if not.
function makeGate({ mode, verify, auth, fail, log }) {
  const m = String(mode || '').trim().toLowerCase();
  if (m !== 'enforce' && m !== 'report') return (req, res, next) => auth(req, res, next);
  return async (req, res, next) => {
    let good = false;
    try { const token = String(req.get('X-Firebase-AppCheck') || ''); if (token) { await verify(token); good = true; } } catch (e) { good = false; }
    if (!good && m === 'enforce') return fail(res, 401, 'Update the app to continue');
    if (!good) log(`store app check (report only): a request without a good App Check token - ${req.method} ${req.path}`);
    return auth(req, res, next);
  };
}
module.exports = { makeGate };
