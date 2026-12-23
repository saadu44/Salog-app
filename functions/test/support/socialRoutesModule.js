'use strict';
// Builds real instances of the "one person does something other people then see" routes in
// functions/index.js - group comments/likes, the group push, the admin's group moderation, feed
// comments, the like push, and follows - for the regression tests written with the 2026-11-25
// security audit fixes. Every route and every helper it calls (who is in a group, whether two
// people have blocked each other, which name is shown for someone) is extracted byte-for-byte from
// the CURRENT functions/index.js at test-run time, never re-typed here, so a later change to any of
// them is what these tests actually run against. Only the things a unit test must not really do are
// stand-ins: Firestore (the shared in-memory mock, with its real transaction semantics), sending a
// push (recorded in `pushes` instead), the rate limiters and the sign-in check.
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore } = require('./mockFirestore');

function sources() {
  const s = readIndexSource();
  const line = (marker) => extractLine(s, marker, INDEX_JS_PATH);
  const between = (a, b) => extractBetween(s, a, b, INDEX_JS_PATH);
  return {
    // one-line helpers, exactly as written in index.js
    clip: line("const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);"),
    okId: line("const okId = (s) => typeof s === 'string' &&"),
    pageRole: line('const pageRole = (pg, team, uid) =>'),
    pageTeamRef: line('const pageTeamRef = (pageId) =>'),
    // RESERVED_WORDS, hasReservedWord, cleanUsername, usernameOk and shownName
    names: between("const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit('),
    isBlockedPair: between('async function isBlockedPair(uidA, uidB) {', '\n// Batch version of isBlockedPair'),
    // groupRosterRef, groupLists, groupMemberRole and the three group-comment routes
    groups: between('function groupRosterRef(groupId) {', '\n// ---------------------------------------------------------------\n// FOLLOWS:'),
    groupNotify: between("app.post('/api/group/notify'", "\n// ---- Push for a Page's own DM thread"),
    // (with chatMediaWord, which the group route above uses too)
    chatNotify: between('const chatMediaWord = (type, url) =>', '\n// ---- Push for GROUP chat'),
    adminGroupDelete: between("app.post('/api/admin/group-content/delete'", "\napp.get('/api/admin/groups'"),
    // postOwnerUid, the two comment rate limiters and POST /api/comments
    comments: between('async function postOwnerUid(post) {', '\n// Delete one of my own comments, or (if I own the post)'),
    likeNotify: between("app.post('/api/posts/like-notify'", '\n// ---------------------------------------------------------------\n// GROUP POST COMMENTS:'),
    follow: between('async function applyFollow(uid, target, follow) {', '\n// Body: { add: [ids], remove: [ids] }'),
  };
}

// FieldValue's real return values are opaque SDK sentinels; the shared mock understands these.
const FieldValue = { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) };
const pass = (req, res, next) => next();

/** [seed] is the flat path -> data shape makeMockFirestore takes. Returns the mock db, every push
 *  the routes tried to send (in order: { uid, title, body, extra }), and one handler per route. */
function buildSocialModule(seed, overrides) {
  const db = makeMockFirestore(seed);
  const pushes = [];
  const src = sources();
  const shared = Object.assign({
    db, FieldValue,
    nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    notifyUser: async (uid, payload) => { pushes.push(Object.assign({ uid }, payload)); },
    countMetric: () => {},
    naira0: (n) => '₦' + Number(n || 0),
    deleteVideoOfPost: async () => {},
    auth: pass, adminAuth: pass, adminAudit: pass, adminLimit: pass,
    groupPushLimit: pass, chatPushLimit: pass, postLikeNotifyLimit: pass,
    blockDuringCommentsPaused: pass,   // (app controls: comments_paused - tested in admin-private-data.test.js)
  }, overrides || {});
  const helpers = [src.clip, src.okId, src.pageRole, src.pageTeamRef, src.names, src.isBlockedPair];

  // Group routes: the two comment limiters are defined further up index.js than the block extracted
  // here, so they are passed in as plain pass-through middleware.
  const g = loadFreshModule(
    [...helpers, src.groups, src.groupNotify, src.chatNotify, src.adminGroupDelete],
    Object.assign({ commentLimit: pass, commentLikeLimit: pass }, shared), ['groupLists', 'groupMemberRole', 'shownName', 'messageToAnnounce']);

  // Feed comments: this block declares commentLimit/commentLikeLimit itself, with the real
  // rateLimit(...) call - so rateLimit (and what it is configured with) is what gets faked instead.
  const c = loadFreshModule(
    [...helpers, src.comments, src.likeNotify, src.follow],
    Object.assign({ rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k' }, shared), ['applyFollow', 'postOwnerUid', 'shownName', 'hasReservedWord']);

  return {
    db, pushes,
    groupComment: g.routeFor('/api/groups/:groupId/posts/:postId/comments'),
    groupCommentDelete: g.routeFor('/api/groups/:groupId/posts/:postId/comments/:commentId/delete'),
    groupCommentLike: g.routeFor('/api/groups/:groupId/posts/:postId/comments/:commentId/like'),
    groupNotify: g.routeFor('/api/group/notify'),
    chatNotify: g.routeFor('/api/chat/notify'),
    adminGroupDelete: g.routeFor('/api/admin/group-content/delete'),
    groupLists: g.groupLists, groupMemberRole: g.groupMemberRole, messageToAnnounce: g.messageToAnnounce,
    comment: c.routeFor('/api/comments'),
    likeNotify: c.routeFor('/api/posts/like-notify'),
    applyFollow: c.applyFollow, postOwnerUid: c.postOwnerUid,
    shownName: c.shownName, hasReservedWord: c.hasReservedWord,
  };
}

/** Lets fire-and-forget work (a push sent without being awaited) finish before a test looks at it. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = { buildSocialModule, makeReq, makeRes, settle };
