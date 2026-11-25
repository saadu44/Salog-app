# firestore.rules, tested for real

These tests run `../firestore.rules` against the **Firestore emulator** - Firestore's own rules
engine, running locally. They are not a model of the rules and they never touch the live Salog
project: every project id they use starts with `demo-`, which the emulator treats as local-only.

They run automatically:

- in **Backend tests** (`.github/workflows/backend-tests.yml`, the `rules` job) on every pull request
  that changes `firestore.rules`, `rules-tests/` or `functions/`;
- in **Deploy Firestore rules** (`.github/workflows/deploy-firestore-rules.yml`) before the rules are
  published. If a test fails, nothing is published and the rules already live stay live.

## What is in here

- `test/rules.test.js` - for every rule, the exact writes the Android app makes ("still works"), and
  the write an attacker would make instead ("is refused"). The "still works" tests matter most: a
  rules change that breaks one of them breaks the app on every phone the moment it is deployed.
- `test/before-after.test.js` - the same cases run twice: against the rules as they were before the
  2026-11-25 security audit fixes, and against the rules as they are now.
- `test/helpers.js` - set-up, and the app's group writes copied from `GroupService.kt`.

## Running them on your own computer

You need Node.js 20 or newer and Java 21 or newer.

```
cd rules-tests
npm install
cd ..
git show 8c96db3d3c782976bab93804371264e707484455:firestore.rules > /tmp/firestore.rules.before
OLD_RULES_FILE=/tmp/firestore.rules.before ./rules-tests/node_modules/.bin/firebase emulators:exec --only firestore --project demo-salog "npm --prefix rules-tests test"
```

Leave `OLD_RULES_FILE` out to skip the "before" half.

## When you change firestore.rules

Add a test here for what the change is meant to allow and for what it is meant to refuse, and - if
the change touches anything the app already writes - a "still works" test with the app's exact
write. Older versions of the app stay installed on people's phones for a long time; the rules must
keep accepting what those versions send.
