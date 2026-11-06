// Deploys firestore.rules to the live Firebase project. Runs automatically on every push to main
// (see .github/workflows/deploy-firestore-rules.yml). Before this script existed, editing this
// file only ever changed what sits in the repo - Firestore itself kept enforcing whatever rules
// were last deployed by hand, so a rules fix here silently never took effect until someone ran
// `firebase deploy` themselves on their own machine.
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

let sa;
try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT secret missing or not valid JSON'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });

const source = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');

admin.securityRules().releaseFirestoreRulesetFromSource(source)
  .then(() => { console.log('OK: firestore.rules deployed'); })
  .catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
