# Integration tests (real Firestore / real Paystack)

**There are no tests in this folder yet.** Everything currently testing the payout and admin-release
logic lives in `../mocked/` and runs against the in-memory mocks in `../support/mockFirestore.js` and
`../support/mockPaystack.js` - never against a live Firestore project or the real Paystack API.

That distinction matters, so it is made structural (a separate folder), not just a comment: a test in
`../mocked/` must never be described as "verified against production" or "live-service verification,"
and nothing in this repository currently makes that claim. If you add a real-service test, put it here,
not in `../mocked/`, so the separation stays visible in the file tree itself.

One kind of real-emulator test does exist now, in its own folder at the top of the repository:
`rules-tests/` runs `firestore.rules` against the real Firestore emulator (in CI - see its README). That
covers the security rules only. The server code in `functions/index.js` is still tested with the mocks
described above.

## Why none exist yet

When this suite was made permanent, the sandbox this was built in had no outbound access to the hosts a
real integration test would need (`registry.npmjs.org` and `storage.googleapis.com`/`dl.google.com` for
the Firestore Emulator tooling, and Paystack's own API for a real test-mode transfer) - confirmed by
three independent, direct attempts (`npm`, `pip`, and `gcloud components install`), each refused by the
environment's own network policy rather than failing transiently. That is an environment limitation, not
a decision that real-service tests are unnecessary.

## How to add one later

- **Firestore**: run the real [Firestore Emulator](https://firebase.google.com/docs/emulator-suite) (via
  `firebase-tools` or `@firebase/firestore` with `FIRESTORE_EMULATOR_HOST` set) and point a real
  `@google-cloud/firestore` client at it instead of `../support/mockFirestore.js`. This exercises
  Firestore's actual transaction/contention behaviour directly, rather than the hand-written model in
  `mockFirestore.js` (which is deliberately built to match Firestore's own documented semantics - see the
  comment at the top of that file for the source - but is still a model, not the real service).
- **Paystack**: Paystack provides test-mode API keys and a sandboxed `/transfer` flow that never moves
  real money. A test here would need `PAYSTACK_TEST_SECRET_KEY` supplied as a CI secret, never committed.
- Either kind of test will need real network access from CI (GitHub Actions runners have this even where
  this sandbox did not), so there is no reason to expect the same block once it is attempted there.
- Keep using `../support/extractSource.js` to pull the real route/function text out of
  `functions/index.js` rather than hand-copying it, for the same staleness reasons described in that
  file's own comments.
