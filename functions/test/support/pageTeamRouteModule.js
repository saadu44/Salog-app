'use strict';
// Builds real instances of loadPage() + GET/POST /api/pages/:id/team (functions/index.js) - the core
// of task #164's page-team-privacy fix: role gating (OWNER/ADMIN/EDITOR), add/remove/setrole, the
// 3-admin/5-editor caps enforced inside a transaction, and the anti-escalation rule that an ADMIN
// (unlike the OWNER) may only touch EDITORS, never another ADMIN. Extracted byte-for-byte from the
// CURRENT functions/index.js, never a hand-copied reimplementation.
//
// GET and POST share the exact same path ('/api/pages/:id/team'), and loadFreshModule's fake `app`
// keys routes by path alone (one handler per path, whichever of app.get/app.post registered it last -
// see httpHarness.js) - no existing suite ever needed both verbs on one path at once, so rather than
// change that shared, widely-reused harness, the shared pageRole/pageTeamRef/loadPage/pageAudit block
// is extracted TWICE, once alongside each route, as two separate sandboxed modules. Both are handed
// the SAME `db` (and the same `notifications` sink), so a POST's write through one module is visible
// to a later GET through the other - exactly like two requests hitting the same real server.
//
// Reuses the shared, generic Firestore mock (mockFirestore.js) for its REAL transaction/concurrency
// semantics (the add/setrole paths both re-check their cap inside db.runTransaction()) and its
// arrayUnion/arrayRemove-aware applyPatch - both needed here for real, not just structurally parsed.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore, collectionEntries } = require('./mockFirestore');

function extractHelpersSource() {
  const source = readIndexSource();
  return extractBetween(source, 'const pageRole = (pg, team, uid) =>', '\n// Your role on this page, and (for the owner and admins) the team.', INDEX_JS_PATH);
}
function extractGetRouteSource() {
  const source = readIndexSource();
  return extractBetween(source, "app.get('/api/pages/:id/team'", '\n// Owner: add / remove / change role of anyone.', INDEX_JS_PATH);
}
function extractPostRouteSource() {
  const source = readIndexSource();
  return extractBetween(source, "app.post('/api/pages/:id/team'", '\n// Owner or admin: change the page.', INDEX_JS_PATH);
}

const FieldValue = { arrayUnion: (...vals) => ({ __arrayUnion: vals }), arrayRemove: (...vals) => ({ __arrayRemove: vals }) };
const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(s);
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const nowMs = () => Date.now();
const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });

/** [seed] is the same flat path -> data shape makeMockFirestore takes, e.g.:
 *  { 'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: [], editorIds: ['erin'] } }
 */
function buildPageTeamRouteModule(seed, overrides) {
  const db = makeMockFirestore(seed);
  const notifications = [];
  const defaults = {
    db, FieldValue, okId, clip, nowMs, fail,
    // Real middleware arguments to app.get/app.post - never actually invoked by loadFreshModule's
    // fake app (it just keeps the last argument, the handler), but still referenced by name in the
    // extracted route-registration line, so they must exist as resolvable identifiers.
    pageLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
    notifySocial: (uid, title, body) => { notifications.push({ uid, title, body }); },
  };
  const globals = Object.assign({}, defaults, overrides || {});
  const getMod = loadFreshModule([extractHelpersSource(), extractGetRouteSource()], globals, []);
  // (the real block check too: since 28 November 2026 nobody is added to a team across a block)
  const blockSrc = extractBetween(readIndexSource(), 'async function isBlockedPair(uidA, uidB) {', '\n// Batch version of isBlockedPair', INDEX_JS_PATH);
  const postMod = loadFreshModule([extractHelpersSource(), blockSrc, extractPostRouteSource()], globals, []);
  return {
    get: getMod.routeFor('/api/pages/:id/team'),
    post: postMod.routeFor('/api/pages/:id/team'),
    db,
    notifications,
    audits: () => collectionEntries(db, 'page_audit'),
  };
}

const teamReq = (uid, pageId, body) => makeReq(uid, body || {}, { params: { id: pageId } });

module.exports = { buildPageTeamRouteModule, teamReq, makeRes };
