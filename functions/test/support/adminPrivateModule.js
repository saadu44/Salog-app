'use strict';
// Builds real instances of the admin routes and the startup clean-up that keep admin-only details
// out of documents other people can read (2026-11-25 security audit): banning / "stop selling",
// the admin's user lookup, the app-controls screen with its IP block list, the request-time IP
// block itself, dispute messages, and migratePrivateAdminDataOnce(). Everything is extracted
// byte-for-byte from the CURRENT functions/index.js; Firestore is the shared in-memory mock.
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore, collectionEntries } = require('./mockFirestore');

function sources() {
  const s = readIndexSource();
  const line = (marker) => extractLine(s, marker, INDEX_JS_PATH);
  const between = (a, b) => extractBetween(s, a, b, INDEX_JS_PATH);
  return {
    clip: line("const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);"),
    okId: line("const okId = (s) => typeof s === 'string' &&"),
    moderationRef: line('const moderationRef = (uid) =>'),
    linksDocPath: line("const linksDocPath = 'app_settings/links';"),
    // privateControlsRef + blockedIpsTextOf (the block just above GET /api/admin/app-controls)
    privateControls: between('const privateControlsRef = () =>', "\napp.get('/api/admin/app-controls'"),
    selling: between("app.post('/api/admin/users/:uid/selling'", '\n// WHY an account was banned'),
    ban: between('async function setBan(req, res, ban) {', '\n// Admin: send one harmless test push'),
    userSearch: between("app.get('/api/admin/users/search'", '\n// Give a tick free'),
    // CONTROL_* tables, readControls, privateControlsRef/blockedIpsTextOf and both app-controls routes
    appControls: between('const CONTROL_BOOLS = [', '\n// maintenance_mode used to only show a banner'),
    ipBlock: between('let blockedIpsCache = { at: 0, v: new Set() };', '\n// Admin: one click proves R2 works'),
    // DISPUTE_ADMIN_SENDER + addDisputeMessage()
    dispute: between("const DISPUTE_ADMIN_SENDER = 'salog_support';", '\n// ---------------------------------------------------------------\n// INTEREST PROFILE'),
    migration: between('async function migratePrivateAdminDataOnce() {', '\n\n// Host is explicit'),
  };
}

const FieldValue = { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) };
const pass = (req, res, next) => next();

function buildAdminPrivateModule(seedOrDb, overrides) {
  const db = seedOrDb && typeof seedOrDb.runTransaction === 'function' ? seedOrDb : makeMockFirestore(seedOrDb || {});
  const src = sources();
  const authUsers = (overrides && overrides.authUsers) || {};
  const authCalls = [];
  const shared = Object.assign({
    db, FieldValue,
    nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    adminLimit: pass, adminReadLimit: pass, adminAuth: pass, adminAudit: pass,
    notifyUser: async () => {},
    syncPageOwnerBan: async () => {},
    marketStandingChanged: async () => {},   // the marketplace index: tested in market-routes.test.js
    getAuth: () => ({
      getUser: async (uid) => { if (!authUsers[uid]) throw new Error('no such user'); return authUsers[uid]; },
      updateUser: async (uid, change) => { authCalls.push(['updateUser', uid, change]); },
      revokeRefreshTokens: async (uid) => { authCalls.push(['revokeRefreshTokens', uid]); },
    }),
    findAuthUser: async (q) => authUsers[q] || null,
    countOf: async () => 0,
  }, (overrides && overrides.globals) || {});

  // Users: ban / unban / stop selling / the admin's lookup.
  const users = loadFreshModule([src.clip, src.okId, src.moderationRef, src.selling, src.ban, src.userSearch], shared, []);
  // The request-time IP block: declares blockedIpsCache itself, so it gets privateControls separately.
  const ip = loadFreshModule([src.privateControls, src.ipBlock], shared, ['blockBlockedIps', 'refreshBlockedIps']);
  // Dispute messages and the startup clean-up.
  const rest = loadFreshModule([src.clip, src.moderationRef, src.linksDocPath, src.privateControls, src.dispute, src.migration], shared, ['addDisputeMessage', 'migratePrivateAdminDataOnce']);

  return {
    db, authCalls,
    selling: users.routeFor('/api/admin/users/:uid/selling'),
    ban: users.routeFor('/api/admin/users/:uid/ban'),
    unban: users.routeFor('/api/admin/users/:uid/unban'),
    userSearch: users.routeFor('/api/admin/users/search'),
    blockBlockedIps: ip.blockBlockedIps,
    addDisputeMessage: rest.addDisputeMessage,
    migrate: rest.migratePrivateAdminDataOnce,
  };
}

/** GET and POST /api/admin/app-controls share one path, and httpHarness's fake app keeps only the
 *  last handler registered for a path - so this loads the same block twice, each time letting only
 *  one of the two verbs register. */
function buildAppControls(db, overrides) {
  const src = sources();
  const caches = { maintCache: { at: 1 }, uploadsCache: { at: 1 }, pagesCreationCache: { at: 1 }, pushPausedCache: { at: 1 }, newSignupsPausedCache: { at: 1 }, strictLimitsCache: { at: 1 }, blockedIpsCache: { at: 1 } };
  const globals = Object.assign({
    db, FieldValue, nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    adminLimit: pass, adminReadLimit: pass, adminAuth: pass, adminAudit: pass,
  }, caches, overrides || {});
  const load = (keep) => {
    const routes = {};
    const app = { get: (p, ...r) => { if (keep === 'get') routes[p] = r[r.length - 1]; }, post: (p, ...r) => { if (keep === 'post') routes[p] = r[r.length - 1]; } };
    const m = loadFreshModule([src.clip, src.appControls], Object.assign({}, globals, { app }), ['isAppClosed', 'appClosedMessage', 'blockDuringCommentsPaused', 'OPEN_WHILE_CLOSED']);
    return keep ? routes['/api/admin/app-controls'] : m;
  };
  const m = load(null);
  return { get: load('get'), post: load('post'), caches, isAppClosed: m.isAppClosed, appClosedMessage: m.appClosedMessage, blockDuringCommentsPaused: m.blockDuringCommentsPaused, OPEN_WHILE_CLOSED: m.OPEN_WHILE_CLOSED };
}

module.exports = { buildAdminPrivateModule, buildAppControls, makeMockFirestore, collectionEntries, makeReq, makeRes };
