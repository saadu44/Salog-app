'use strict';
// A fake `paystack(method, path, body)` call whose /transfer, /transfer/verify, /bank and /refund
// outcomes are controlled per test, and which logs every call so a test can assert exactly how many
// real transfer/refund attempts were ever made. This never talks to the real Paystack API -- see
// test/integration/README.md.
//
// /refund behaviour models the real, documented Paystack contract (see
// https://paystack.com/docs/payments/refunds/, re-fetched while writing the status-awareness fix this
// mock now supports): POST /refund takes an optional caller-supplied `reference`; reusing a reference
// Paystack has already seen returns 409 and creates NO new refund, which is the one real guarantee
// claimItemRefundAttempt()/claimCheckoutRefundAttempt() (functions/index.js) lean on to make a
// crash-then-retry safe. `seenReferences` (a Set, shared across every call this mock makes) is what
// actually enforces that here: the FIRST POST /refund for a given reference gets [refundOutcome]'s
// outcome; every later POST /refund for that SAME reference gets 409, regardless of outcome,
// exactly like the real API - a test never has to orchestrate the 409 itself. GET
// /refund?reference=... is answered by [refundVerifyImpl], defaulting to "uncertain" (a network
// error) as every other not-yet-known outcome in this mock already does.
//
// `refundOutcome` is now the REAL refund `status` Paystack's own docs give for a 200 OK response -
// "pending" (the documented default: a successful call is still only "queued for processing"),
// "processing" (the processor has received it), "needs-attention" (a bank account is needed to
// complete it), "failed" (could not be processed; the amount is credited back - the 200 OK itself
// still carries this as a TERMINAL status, distinct from a flat HTTP rejection), and "processed" (the
// processor completed it - the ONLY status any real call site ever treats as a finished refund).
// "success" is kept as a plain synonym for "processed", since every test written before this mock knew
// about Paystack's own status field already meant "the refund genuinely completes" by that name.
// "rejected" (HTTP 400 - Paystack refuses to even create a refund object, e.g. amount exceeds the
// refundable balance) and "hang" (a network error - we never learn what Paystack actually did) are a
// different axis entirely (the REQUEST itself, not the refund object's status) and are unchanged.
function makeMockPaystack(callLog, {
  transferOutcome = 'success', verifyImpl = null, bankListImpl = null,
  refundOutcome = 'pending', refundVerifyImpl = null, seenReferences = new Set(),
  finalizeImpl = null,
} = {}) {
  return async (method, urlPath, body) => {
    callLog.push(urlPath);
    if (urlPath.indexOf('/bank/resolve') === 0) return { ok: true, json: { data: { account_name: 'Real Account Owner' } } };
    if (urlPath.indexOf('/bank?') === 0) { if (bankListImpl) return bankListImpl(urlPath); return { ok: true, json: { data: [], meta: {} } }; }
    if (urlPath === '/transferrecipient') return { ok: true, json: { data: { recipient_code: 'RCP_test' } } };
    if (urlPath === '/transfer') {
      if (transferOutcome === 'success') return { ok: true, json: { data: { status: 'success' } } };
      // Real Paystack, per its own docs (https://paystack.com/docs/transfers/how-transfers-work/): when
      // the account has "Confirm transfers before sending" on, the initiate call itself comes back 200 OK
      // with status:'otp' rather than 'success' -- a transfer_code is part of Paystack's general
      // transfer-response schema (no dedicated otp-status example is shown on that page, so this is the
      // same schema the 'success' case already uses, not a documented otp-specific sample).
      if (transferOutcome === 'otp') return { ok: true, json: { data: { status: 'otp', transfer_code: 'TRF_test_otp_code' } } };
      if (transferOutcome === 'rejected') return { ok: false, httpStatus: 400, json: { message: 'bad recipient' } };
      if (transferOutcome === 'hang') return { ok: false, httpStatus: 0, json: {}, networkError: true };   // we never learn what really happened
    }
    if (/^\/transfer\/verify\//.test(urlPath)) {
      if (verifyImpl) return verifyImpl(urlPath);
      return { ok: false, httpStatus: 0, json: {}, networkError: true };   // "uncertain" by default
    }
    // POST /transfer/finalize_transfer {transfer_code, otp} -- confirmed via Paystack's own docs
    // (https://paystack.com/docs/api/transfer/): success is HTTP 200 with data.status:'success'. The
    // failure shape for a wrong/expired OTP is NOT documented on that page, so this mock makes no
    // assumption about it beyond what a test's own finalizeImpl explicitly says.
    if (urlPath === '/transfer/finalize_transfer') {
      if (finalizeImpl) return finalizeImpl(body);
      return { ok: true, json: { status: true, message: 'Transfer has been queued', data: { status: 'success' } } };   // default: finalizing just works
    }
    if (method === 'POST' && urlPath === '/refund') {
      // Every real call site (functions/index.js) sends `reference` in the POST body, never in the
      // URL - unlike GET /refund?reference=... below, which is a query string on the path. Reading
      // body.reference here (not urlPath) is what actually lets this mock enforce the dedup real
      // Paystack documents.
      const reference = body && body.reference || null;
      // Real Paystack's own dedup: a reference it has already created a refund record for is
      // refused with 409 and no new refund is created - this is checked BEFORE [refundOutcome], so
      // it applies no matter what the first call's own outcome was (success, rejected, or hang: even
      // a "hang" may really have reached Paystack and created the refund server-side, which is
      // exactly the case this models).
      if (reference && seenReferences.has(reference)) return { ok: false, httpStatus: 409, json: { message: 'Duplicate Refund' } };
      if (reference) seenReferences.add(reference);
      if (refundOutcome === 'rejected') return { ok: false, httpStatus: 400, json: { message: 'amount exceeds refundable balance' } };
      if (refundOutcome === 'hang') return { ok: false, httpStatus: 0, json: {}, networkError: true };   // we never learn what really happened
      const status = refundOutcome === 'success' ? 'processed' : refundOutcome;
      if (['pending', 'processing', 'needs-attention', 'failed', 'processed'].includes(status)) {
        return { ok: true, json: { data: { id: 1, reference, status } } };   // Paystack: 200 OK even for a terminal "failed" refund object
      }
    }
    if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
      if (refundVerifyImpl) return refundVerifyImpl(urlPath);
      return { ok: false, httpStatus: 0, json: {}, networkError: true };   // "uncertain" by default
    }
    return { ok: true, json: { data: {} } };
  };
}

module.exports = { makeMockPaystack };
