'use strict';
// A COMMENT UNDER A POST, REPORTED (24 December 2026). Until then a comment on Home, a profile or Videos could be
// neither reported to Salog nor its writer blocked from it - only a group's comments could - and Google Play asks
// that everything people write can be reported. Now the app writes a POST_COMMENT report (firestore.rules checks
// the comment is there, rules-tests R-7) and the admin can delete the comment from the Reports screen. Held here:
// the admin's delete route as index.js has it (extracted byte-for-byte), and that the app, the rules and the admin
// page name a comment report the same way.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule, makeReq, makeRes } = require('../support/httpHarness');
const { makeMockFirestore } = require('../support/mockFirestore');

const FieldValue = { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) };
const pass = (req, res, next) => next();
const ROOT = path.join(__dirname, '..', '..', '..');

function build(seed) {
  const s = readIndexSource();
  const db = makeMockFirestore(seed);
  const m = loadFreshModule(
    [extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
      extractBetween(s, "app.post('/api/admin/comments/delete'", '\n// Best effort: remove the video AND photo files of a deleted post', INDEX_JS_PATH)],
    { db, FieldValue, adminLimit: pass, adminAuth: pass, adminAudit: pass, fail: (res, code, msg) => res.status(code).json({ error: msg }) });
  return { db, del: m.routeFor('/api/admin/comments/delete') };
}
const seed = () => ({
  'posts/p1': { authorId: 'owner', content: 'hello', commentsCount: 4 },
  'posts/p1/comments/c1': { postId: 'p1', authorId: 'troll', content: 'a hurtful comment', parentId: '', repliesCount: 2 },
  'posts/p1/comments/c2': { postId: 'p1', authorId: 'amina', content: 'please stop', parentId: 'c1' },
  'posts/p1/comments/c3': { postId: 'p1', authorId: 'troll', content: 'more of it', parentId: 'c1' },
  'posts/p1/comments/c4': { postId: 'p1', authorId: 'bello', content: 'nice post', parentId: '' },
  'reports/cmt_p1_c1_amina': { postId: 'cmt_p1_c1', kind: 'POST_COMMENT', parentId: 'p1', targetId: 'c1', reporterId: 'amina' },
  'reports/cmt_p1_c1_bello': { postId: 'cmt_p1_c1', kind: 'POST_COMMENT', parentId: 'p1', targetId: 'c1', reporterId: 'bello' },
  'reports/cmt_p1_c4_amina': { postId: 'cmt_p1_c4', kind: 'POST_COMMENT', parentId: 'p1', targetId: 'c4', reporterId: 'amina' },
  'reports/p1_amina': { postId: 'p1', reporterId: 'amina' },
});
const call = async (del, body) => { const res = makeRes(); await del(makeReq('admin', body), res); return res; };
const here = (db, p) => db._store.has(p) && db._store.get(p) != null;

describe('a comment under a post, reported, and deleted by an admin', () => {
  it('ADMIN-COMMENT-1: a top comment goes with its replies, the post\'s count follows, its reports are cleared - and nothing else', async () => {
    const { db, del } = build(seed());
    const res = await call(del, { postId: 'p1', commentId: 'c1', note: 'report Harassment or hate' });
    assert.strictEqual(res._status, 200);
    assert.deepStrictEqual(res._body, { ok: true, removed: 3 });
    for (const c of ['c1', 'c2', 'c3']) assert.ok(!here(db, `posts/p1/comments/${c}`), c + ' removed');
    assert.ok(here(db, 'posts/p1/comments/c4') && here(db, 'posts/p1'), 'the other comment and the post stay');
    assert.strictEqual(db._store.get('posts/p1').commentsCount, 1);
    assert.ok(!here(db, 'reports/cmt_p1_c1_amina') && !here(db, 'reports/cmt_p1_c1_bello'), 'both reports of it cleared');
    assert.ok(here(db, 'reports/cmt_p1_c4_amina') && here(db, 'reports/p1_amina'), 'other reports stay');
  });

  it('ADMIN-COMMENT-2: a reply goes alone, and its thread\'s count follows', async () => {
    const { db, del } = build(seed());
    const res = await call(del, { postId: 'p1', commentId: 'c3' });
    assert.deepStrictEqual(res._body, { ok: true, removed: 1 });
    assert.ok(!here(db, 'posts/p1/comments/c3') && here(db, 'posts/p1/comments/c1') && here(db, 'posts/p1/comments/c2'));
    assert.strictEqual(db._store.get('posts/p1/comments/c1').repliesCount, 1);
    assert.strictEqual(db._store.get('posts/p1').commentsCount, 3);
  });

  it('ADMIN-COMMENT-3: a comment its writer already deleted only clears its reports; a wrong name is refused', async () => {
    const { db, del } = build(Object.assign(seed(), { 'posts/p1/comments/c1': null }));
    db._store.delete('posts/p1/comments/c1');
    const res = await call(del, { postId: 'p1', commentId: 'c1' });
    assert.deepStrictEqual(res._body, { ok: true, removed: 0 });
    assert.strictEqual(db._store.get('posts/p1').commentsCount, 4, 'nothing counted twice');
    assert.ok(!here(db, 'reports/cmt_p1_c1_amina') && !here(db, 'reports/cmt_p1_c1_bello'));
    for (const body of [{ postId: 'p1' }, { postId: 'p1/comments', commentId: 'c1' }, { postId: '', commentId: 'c1' }, { postId: 'p1', commentId: 'a b' }]) {
      const r = await call(del, body);
      assert.strictEqual(r._status, 400, JSON.stringify(body));
    }
  });

  it('ADMIN-COMMENT-4: only an admin, written in the admin log; the app, the rules and the admin page name the report alike', () => {
    const s = readIndexSource();
    assert.ok(s.includes("app.post('/api/admin/comments/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {"));
    const app = fs.readFileSync(path.join(ROOT, 'app/src/main/java/com/example/data/repository/SalogRepository.kt'), 'utf8');
    for (const w of ['val key = "cmt_${comment.postId}_${comment.id}"', '"kind" to "POST_COMMENT"', '"parentId" to comment.postId', '"targetId" to comment.id', 'document("${key}_$reporterId")'])
      assert.ok(app.includes(w), 'app: ' + w);
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    assert.ok(rules.includes("(kind == 'POST_COMMENT' && d.get('parentId', '') != '' && d.get('targetId', '') != ''"));
    assert.ok(rules.includes("&& d.postId == 'cmt_' + d.parentId + '_' + d.targetId"));
    assert.ok(rules.includes('exists(/databases/$(database)/documents/posts/$(d.parentId)/comments/$(d.targetId))'));
    const admin = fs.readFileSync(path.join(ROOT, 'functions/admin.html'), 'utf8');
    const card = admin.slice(admin.indexOf("if(r.kind==='POST_COMMENT'){"), admin.indexOf("el('b',null,'Post')"));
    assert.ok(card.includes("call('/api/admin/comments/delete',{postId:r.parentId,commentId:r.targetId,"), 'the comment is deleted, by its post and its own id');
    assert.ok(!card.includes('/api/admin/posts/'), 'never the post');
    assert.ok(admin.indexOf("if(r.kind==='POST_COMMENT'){") < admin.indexOf("el('b',null,'Post')"), 'read before it could be taken for a post');
    for (const w of ['"Comment": "Sharhi"', '"Delete this comment?": "A goge wannan sharhi?"', '"View writer": "Duba marubucin"']) assert.ok(admin.includes(w), 'Hausa: ' + w);
  });
});

// The app's side, read from its source (the app's screens are not drawn in these tests): the comments sheet offers
// the report and the block, the sign-up names both papers, and the six libraries nothing used are gone.
describe('the Salog app: reporting a comment, the papers at sign-up, the libraries', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  it('ADMIN-COMMENT-5: a long press on a comment opens Report / Block / Delete; whoever is blocked is not shown', () => {
    const ui = read('app/src/main/java/com/example/ui/home/CommentsUi.kt');
    const sheet = ui.slice(ui.indexOf('fun CommentsSheet('));
    for (const w of ['onLongPress = { c -> actionFor = c }', 'com.example.ui.groupspages.ContentActionsDialog(', 'repository.reportComment(c, reason)',
      'canReport = !mine && myId.isNotBlank(), canBlock = !mine && myId.isNotBlank()', 'com.example.data.groups.BlockList.block(myId, c.authorId)',
      'comments.filter { it.authorId !in blockedPeople }', 'buildCommentThreads(shown)']) assert.ok(sheet.includes(w), w);
    assert.ok(read('app/src/main/java/com/example/ui/groupspages/GroupDetailScreen.kt').includes('internal fun ContentActionsDialog('));
  });
  it('ADMIN-COMMENT-6: signing up names the Terms of Service and the Privacy Policy, each a link', () => {
    const su = read('app/src/main/java/com/example/ui/auth/SignUpScreen.kt');
    assert.ok(su.includes('const val SALOG_TERMS_URL = "https://salogapp.com/terms.html"'));
    // (the words in the app's language since 25 December 2026: tr(...) around each)
    assert.ok(su.includes('withLink(LinkAnnotation.Clickable("terms", linkLook) { openPage(SALOG_TERMS_URL) }) { append(tr("Terms of Service")) }'));
    assert.ok(su.includes('withLink(LinkAnnotation.Clickable("privacy", linkLook) { openPage(com.example.data.network.BackendConfig.BASE_URL + "/privacy") }) { append(tr("Privacy Policy")) }'));
    assert.ok(!su.includes('By signing up you agree to the Salog Privacy Policy. Tap here to read it.'));
    assert.ok(read('docs/terms.html').includes('Acceptable use'), 'the page it opens says what may not be posted');
  });
  it('ADMIN-COMMENT-7: the six libraries no code used are not built in', () => {
    const g = read('app/build.gradle.kts'), cat = read('gradle/libs.versions.toml');
    for (const w of ['libs.firebase.ai', 'kotlin-reflect', 'libs.androidx.navigation.compose', 'libs.androidx.credentials', 'libs.googleid']) assert.ok(!g.includes(w), w);
    for (const w of ['firebase-ai =', 'navigation-compose', 'credentials-play-services-auth', 'identity.googleid']) assert.ok(!cat.includes(w), w);
  });
});
