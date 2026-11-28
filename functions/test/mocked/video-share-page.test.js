'use strict';
// GET /v/:id - the page a shared video opens in a browser (the Share button on a video; 28 November
// 2026: until then Share copied the caption and there was nothing to open). The REAL route and the
// REAL page builder of functions/index.js; Firestore is the stand-in.
//   VSHARE-1  a video of the public feed: the video itself, its caption, and the way into the app
//   VSHARE-2  not shown: no such post, a post with no video, a banned author, a Page whose owner is
//             banned, a post the feed drops (3 reports, or 3 links in its text)
//   VSHARE-3  what the author wrote cannot become HTML of the page
//   VSHARE-4  who is banned could not be read: the page is not shown
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const s = readIndexSource();
const VIDEO = 'https://pub-x.r2.dev/videos/ada/202611/0123456789abcdef0123456789abcdef.mp4';
function build(docs, { banned = [], pagesOff = [], banFails = false } = {}) {
  const db = makeMockFirestore(docs);
  const pass = (req, res, next) => next();
  const mod = loadFreshModule([
    extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
    extractBetween(s, 'function feedQuality(p, reports) {', '\nconst feedMeta', INDEX_JS_PATH),
    extractBetween(s, 'const escHtml =', '\n\n// A page shared outside the app', INDEX_JS_PATH),
  ], {
    db, okId: (x) => typeof x === 'string' && /^[A-Za-z0-9_\-:.]{1,128}$/.test(x), APP_PACKAGE: 'com.salog.app',
    rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k', listingOffSale: () => true,
    getLinks: async () => ({ playStoreUrl: 'https://play.google.com/store/apps/details?id=com.salog.app' }),
    authorsBanned: async (ids) => { if (banFails) throw new Error('unavailable'); return new Set(ids.filter((i) => banned.includes(i))); },
    pagesNotSelling: async (ids) => new Set(ids.filter((i) => pagesOff.includes(i))),
  });
  return mod.routeFor('/v/:id', 'GET');
}
async function open(route, id) {
  const res = makeRes(); let html = '';
  res.send = (b) => { html = String(b); return res; };
  res.set = () => res;
  const req = makeReq('', {}, { params: { id } }); req.protocol = 'https'; req.get = () => 'api.salogapp.com';
  await route(req, res);
  return { status: res._status || 200, html };
}
const post = (over) => Object.assign({ authorId: 'ada', authorName: 'Ada Obi', authorUsername: 'ada', content: 'New ankara in the shop', mediaType: 'VIDEO', mediaUrlsJson: VIDEO + '?r=0.56', timestamp: 1 }, over);

describe('GET /v/:id - a shared video', () => {
  it('VSHARE-1: the video itself, its caption, who posted it, and the way into the app at that video', async () => {
    const r = await open(build({ 'posts/v1': post() }), 'v1');
    assert.strictEqual(r.status, 200);
    assert.ok(r.html.includes(`<video class="vid" src="${VIDEO}?r=0.56" controls playsinline`), 'the video plays on the page');
    assert.ok(r.html.includes(`<meta property="og:video" content="${VIDEO}?r=0.56">`));
    assert.ok(r.html.includes('<h1>Ada Obi on Salog</h1>') && r.html.includes('New ankara in the shop'));
    assert.ok(r.html.includes('intent://video/v1#Intent;scheme=salog;package=com.salog.app;'), 'opens the app on this video');
    assert.ok(r.html.includes('<link rel="canonical" href="https://api.salogapp.com/v/v1">'));
    // a post of photos with a video after them: the video is found among them
    const mixed = await open(build({ 'posts/v2': post({ mediaUrlsJson: JSON.stringify(['https://pub-x.r2.dev/images/ada/202611/aa.jpg', VIDEO]) }) }), 'v2');
    assert.ok(mixed.html.includes(`<video class="vid" src="${VIDEO}"`));
  });

  it('VSHARE-5: a video that names its poster: the picture a chat app shows for the link, and what the page shows until the video plays - only ever the uploader\'s own picture', async () => {
    const pic = 'fedcba9876543210fedcba9876543210', poster = `https://pub-x.r2.dev/images/ada/202612/${pic}.jpg`;
    const r = await open(build({ 'posts/v1': post({ mediaUrlsJson: `${VIDEO}?r=0.5625&p=202612-${pic}` }) }), 'v1');
    assert.ok(r.html.includes(`<meta property="og:image" content="${poster}">`));
    assert.ok(r.html.includes(` poster="${poster}" controls`));
    // no poster named: no picture, and no empty poster either
    const none = await open(build({ 'posts/v1': post() }), 'v1');
    assert.ok(!none.html.includes('og:image') && !none.html.includes(' poster='));
    // a tag that is not a month and a name of ours names nothing
    for (const tag of ['p=https://evil.example/x.jpg', `p=202612-${pic}/../../../videos/bola/x`, 'p=202612-SHORT']) {
      const odd = await open(build({ 'posts/v1': post({ mediaUrlsJson: `${VIDEO}?r=0.5625&${tag}` }) }), 'v1');
      assert.ok(!odd.html.includes('og:image') && !odd.html.includes(' poster='), tag);
    }
  });

  it('VSHARE-2: not shown - no such post, no video in it, a banned author, a Page whose owner is banned, a post the feed drops', async () => {
    const gone = async (docs, opts, id = 'v1') => {
      const r = await open(build(docs, opts), id);
      assert.strictEqual(r.status, 404, JSON.stringify(opts || docs).slice(0, 80));
      assert.ok(!r.html.includes('<video') && !r.html.includes(VIDEO), 'nothing of the video is given away');
    };
    await gone({});
    await gone({ 'posts/v1': post({ mediaType: 'TEXT', mediaUrlsJson: '', content: '   ' }) });
    await gone({ 'posts/v1': post() }, { banned: ['ada'] });
    await gone({ 'posts/v1': post({ authorId: 'pg1', pageId: 'pg1', isPagePost: true }) }, { pagesOff: ['pg1'] });
    await gone({ 'posts/v1': post(), 'reports/r1': { postId: 'v1' }, 'reports/r2': { postId: 'v1' }, 'reports/r3': { postId: 'v1' } });
    await gone({ 'posts/v1': post({ content: 'http://a.x http://b.x http://c.x' }) });
    await gone({ 'posts/v1': post({ authorId: '' }) });
    assert.strictEqual((await open(build({ 'posts/v1': post() }), 'bad id!')).status, 404);
    // two reports, and a report of another post, do not hide it; nor does a Page in good standing
    assert.strictEqual((await open(build({ 'posts/v1': post(), 'reports/r1': { postId: 'v1' }, 'reports/r2': { postId: 'v1' }, 'reports/r3': { postId: 'other' } }), 'v1')).status, 200);
    assert.strictEqual((await open(build({ 'posts/v1': post({ authorId: 'pg1', pageId: 'pg1', isPagePost: true }) }, { banned: ['pg1'] }), 'v1')).status, 200, 'a Page is not looked up as a person');
  });

  it('VSHARE-6: a post of words or photos is shown as a post - its words, its photos, and the way into the app at that post - by either address', async () => {
    const PHOTO = 'https://pub-x.r2.dev/images/ada/202611/0123456789abcdef0123456789abcdef.jpg';
    const docs = { 'posts/p1': post({ mediaType: 'COLLAGE', mediaUrlsJson: JSON.stringify([PHOTO + '?r=1.3', PHOTO.replace('0123', '9999')]) }), 'posts/p2': post({ mediaType: 'TEXT', mediaUrlsJson: '', content: 'Good morning Kano' }) };
    for (const kind of ['post', 'v']) {
      const mod = build(docs);
      const r = await open(mod, 'p1');
      assert.strictEqual(r.status, 200);
      assert.ok(r.html.includes(`<meta property="og:image" content="${PHOTO}?r=1.3">`) && r.html.includes('9999456789abcdef'), 'both photos');
      assert.ok(r.html.includes('intent://post/p1#Intent;scheme=salog;') && !r.html.includes('<video'));
      assert.ok(r.html.includes('<link rel="canonical" href="https://api.salogapp.com/post/p1">'), kind);
    }
    const words = await open(build(docs), 'p2');
    assert.ok(words.status === 200 && words.html.includes('Good morning Kano') && words.html.includes('intent://post/p2#'));
  });

  it('VSHARE-3: what the author wrote cannot become HTML of the page', async () => {
    const r = await open(build({ 'posts/v1': post({ authorName: '<script>alert(1)</script>', content: '"><img src=x onerror=alert(2)>' }) }), 'v1');
    assert.strictEqual(r.status, 200);
    assert.ok(!r.html.includes('<script>alert(1)') && !r.html.includes('<img src=x'));
    assert.ok(r.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; on Salog'));
    // nor can the address of the video itself
    const odd = await open(build({ 'posts/v1': post({ mediaUrlsJson: VIDEO + "?x='><b>" }) }), 'v1');
    assert.ok(odd.html.includes(`src="${VIDEO}?x=&#39;&gt;&lt;b&gt;"`) && !odd.html.includes("?x='><b>"));
  });

  it('VSHARE-4: who is banned could not be read - the page is not shown', async () => {
    const r = await open(build({ 'posts/v1': post() }, { banFails: true }), 'v1');
    assert.strictEqual(r.status, 500);
    assert.ok(!r.html.includes('<video'));
  });
});
