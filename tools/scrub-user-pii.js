// One-time cleanup: moves email / bank details / interests OUT of the world-readable users/{uid}
// document into the owner-only subcollections, then deletes the public copies.
// Run only through the "Scrub public user data" GitHub workflow. DRY_RUN=true (default) changes nothing.
const admin = require('firebase-admin');
const DRY = (process.env.DRY_RUN || 'true') !== 'false';
let sa;
try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT secret missing or not valid JSON'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();
const FV = admin.firestore.FieldValue;
const PRIVATE = ['email', 'bankName', 'accountNumber', 'accountName'];
(async () => {
  const snap = await db.collection('users').get();
  let total = 0, dirty = 0, moved = 0;
  for (const doc of snap.docs) {
    total++;
    const d = doc.data();
    const leaked = PRIVATE.filter(k => d[k] !== undefined && d[k] !== '');
    const hasInterest = d.interest_profile !== undefined;
    const legacyKeys = PRIVATE.filter(k => d[k] !== undefined);
    if (!leaked.length && !hasInterest && !legacyKeys.length) continue;
    dirty++;
    console.log((DRY ? '[dry-run] ' : '') + 'users/' + doc.id + ' public fields found: ' + [...legacyKeys, ...(hasInterest ? ['interest_profile'] : [])].join(', '));
    if (DRY) continue;
    const privRef = doc.ref.collection('private').doc('profile');
    const priv = (await privRef.get()).data() || {};
    const toMove = {};
    for (const k of leaked) if (!priv[k]) toMove[k] = d[k];   // never overwrite what the owner already saved
    if (Object.keys(toMove).length) { await privRef.set(toMove, { merge: true }); moved++; }
    if (hasInterest && d.interest_profile && typeof d.interest_profile === 'object') {
      const ipRef = doc.ref.collection('interest_profile').doc('profile');
      if (!(await ipRef.get()).exists) await ipRef.set({ scores: d.interest_profile, lastUpdated: FV.serverTimestamp() });
    }
    const del = {};
    for (const k of legacyKeys) del[k] = FV.delete();
    if (hasInterest) del.interest_profile = FV.delete();
    await doc.ref.update(del);
  }
  console.log('Users checked: ' + total + ' | with public private-data: ' + dirty + ' | moved to private: ' + moved + (DRY ? ' | DRY RUN - nothing changed' : ' | DONE'));
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
