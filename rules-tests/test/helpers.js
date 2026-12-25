'use strict';
// Shared set-up for the firestore.rules tests. These run the REAL rules file against the REAL
// Firestore emulator (started by `firebase emulators:exec`, see ../README.md) - not a model of the
// rules, not a mock. The project ids all start with "demo-": the emulator treats those as local-only
// and never connects them to anything, so nothing here can reach the live Salog project.
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, writeBatch, runTransaction, setLogLevel } = require('firebase/firestore');

setLogLevel('error');   // a refused write is the point of half these tests - keep the log readable

const CURRENT_RULES_PATH = path.join(__dirname, '..', '..', 'firestore.rules');
// The rules exactly as they were before the 2026-11-25 audit fixes (the same file that was live),
// written out of git history by the CI job. Only before-after.test.js uses it; when it is not there
// those tests say so and skip.
const OLD_RULES_PATH = process.env.OLD_RULES_FILE || '';

const [EMU_HOST, EMU_PORT] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');

async function makeEnv(projectId, rulesPath) {
  return initializeTestEnvironment({
    projectId,
    firestore: { rules: fs.readFileSync(rulesPath, 'utf8'), host: EMU_HOST, port: Number(EMU_PORT) },
  });
}

const nowSec = () => Math.floor(Date.now() / 1000);

// (a sign-in with the password: the emulator's own tokens otherwise say "custom", which is what a sign-in with
// WhatsApp is - functions/index.js /api/auth/whatsapp/finish, 25 December 2026)
const PASSWORD = { firebase: { sign_in_provider: 'password', identities: {} } };
/** A signed-in, e-mail-verified person who entered their password a moment ago. */
const fresh = (env, uid, extra) => env.authenticatedContext(uid, Object.assign({ email_verified: true, auth_time: nowSec() }, PASSWORD, extra || {})).firestore();
/** The same person an hour after signing in - by far the usual state of a phone app. */
const stale = (env, uid, extra) => env.authenticatedContext(uid, Object.assign({ email_verified: true, auth_time: nowSec() - 3600 }, PASSWORD, extra || {})).firestore();
/** Signed in with WhatsApp a moment ago (a custom token from the server): recent, but not the password. */
const byWhatsApp = (env, uid) => env.authenticatedContext(uid, { email_verified: true, auth_time: nowSec(), wa: true, firebase: { sign_in_provider: 'custom', identities: {} } }).firestore();
/** Signed in but the e-mail address has not been verified yet. */
const unverified = (env, uid) => env.authenticatedContext(uid, { email_verified: false, auth_time: nowSec() }).firestore();
const anonymous = (env) => env.unauthenticatedContext().firestore();

/** Writes documents straight in, past the rules - the state the database is in before a test. */
async function seed(env, docs) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [p, data] of Object.entries(docs)) await setDoc(doc(db, p), data);
  });
}

/** Reads one document past the rules, to check what a write really left behind. */
async function peek(env, p) {
  let out;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snap = await getDoc(doc(ctx.firestore(), p));
    out = snap.exists() ? snap.data() : undefined;
  });
  return out;
}

// ---- the app's own writes, shaped exactly as GroupService.kt makes them ----

const groupData = (creator, extra) => Object.assign({
  name: 'Kano Traders', description: 'Buy and sell', category: 'General', avatarUrl: '', coverUrl: '',
  isPrivate: false, creatorId: creator, membersCount: 1, createdAt: Date.now(),
}, extra || {});

/** GroupService.create: the group, its roster and the creator's own index entry, in ONE batch. */
function appCreateGroup(db, uid, gid, extra) {
  const b = writeBatch(db);
  b.set(doc(db, 'groups', gid), groupData(uid, extra));
  b.set(doc(db, 'groups', gid, 'private', 'roster'), { memberIds: [uid], adminIds: [uid], bannedIds: [] });
  b.set(doc(db, 'users', uid, 'groupMemberships', gid), { joinedAt: Date.now() });
  return b.commit();
}

/** GroupService.changeMembers (join / leave / approve): ONE transaction that reads the roster, then
 *  writes the new member list, the new count, and the changed person's own index entry. */
function appChangeMembers(db, gid, changeUid, change) {
  const rosterRef = doc(db, 'groups', gid, 'private', 'roster');
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(rosterRef);
    const ids = (snap.get('memberIds') || []).filter((x) => typeof x === 'string');
    const next = [...new Set(change(ids))];
    tx.update(rosterRef, { memberIds: next });
    tx.update(doc(db, 'groups', gid), { membersCount: next.length });
    const idx = doc(db, 'users', changeUid, 'groupMemberships', gid);
    if (next.includes(changeUid) && !ids.includes(changeUid)) tx.set(idx, { joinedAt: Date.now() });
    else if (!next.includes(changeUid) && ids.includes(changeUid)) tx.delete(idx);
  }, { maxAttempts: 1 });
}
const appJoin = (db, gid, uid) => appChangeMembers(db, gid, uid, (ids) => (ids.includes(uid) ? ids : [...ids, uid]));
const appLeave = (db, gid, uid) => appChangeMembers(db, gid, uid, (ids) => ids.filter((x) => x !== uid));
const appApprove = appJoin;   // an admin's db, somebody else's uid - the very same write

/** GroupService.removeMember(ban): ONE transaction - roster, count, the removed person's index entry. */
function appRemoveMember(db, gid, uid, ban) {
  const rosterRef = doc(db, 'groups', gid, 'private', 'roster');
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(rosterRef);
    const ids = (snap.get('memberIds') || []).filter((x) => x !== uid);
    const update = { memberIds: ids };
    if (ban) update.bannedIds = [...new Set([...(snap.get('bannedIds') || []), uid])];
    tx.update(rosterRef, update);
    tx.update(doc(db, 'groups', gid), { membersCount: ids.length });
    tx.delete(doc(db, 'users', uid, 'groupMemberships', gid));
  }, { maxAttempts: 1 });
}

/** A group that already exists, exactly as the app would have left it. */
function seededGroup(gid, creator, members, extra) {
  const all = [creator, ...members];
  const out = {
    [`groups/${gid}`]: groupData(creator, Object.assign({ membersCount: all.length }, (extra && extra.group) || {})),
    [`groups/${gid}/private/roster`]: Object.assign({ memberIds: all, adminIds: [creator], bannedIds: [] }, (extra && extra.roster) || {}),
  };
  for (const uid of all) out[`users/${uid}/groupMemberships/${gid}`] = { joinedAt: 1 };
  return out;
}

module.exports = {
  CURRENT_RULES_PATH, OLD_RULES_PATH, makeEnv, fresh, stale, byWhatsApp, unverified, anonymous, seed, peek, nowSec,
  groupData, appCreateGroup, appChangeMembers, appJoin, appLeave, appApprove, appRemoveMember, seededGroup,
};
