// Gives ONE existing Firebase user the admin claim. Run only through the "Set admin claim" GitHub workflow.
const admin = require('firebase-admin');
const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
if (!email) { console.error('ADMIN_EMAIL missing'); process.exit(1); }
let sa;
try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT secret missing or not valid JSON'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
(async () => {
  const user = await admin.auth().getUserByEmail(email);
  await admin.auth().setCustomUserClaims(user.uid, { admin: true });
  if (!user.emailVerified) { await admin.auth().updateUser(user.uid, { emailVerified: true }); console.log('Email marked as verified'); }
  console.log('OK: admin claim set for uid', user.uid, '(sign out and in again to receive it)');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
