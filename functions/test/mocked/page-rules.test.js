'use strict';
// WHAT THE BROWSER MAY RUN ON THIS SERVER'S OWN WEB PAGES (23 December 2026). The admin pages and the public pages
// (a shared product, post, video or page; the list of listings; the legal pages) live under one address - so a script
// that got into a public page could read the sign-in the admin pages keep in that browser. Each page now names what
// may run there (Content-Security-Policy):
//   RULES-1  a shared product, post, video and page: only its own script, stamped with a nonce made for that one answer;
//            what a seller wrote stays words; the next load has another nonce
//   RULES-2  the list of listings and the legal pages run no script at all
//   RULES-3  the two admin pages: their own scripts carry the nonce, the rule no longer lets any script written into
//            the page run ('unsafe-inline'), and nothing else of the page changes
// The real server, loaded whole (test/support/wholeServer.js).
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, call, reset } = require('../support/wholeServer');

const now = Date.now();
const PIC = 'https://pub-0123456789abcdef.r2.dev/images/bello/a.jpg';
const SEED = {
  'users/bello': { username: 'bello', displayName: 'Bello Musa', createdAt: now },
  'products/p1': { sellerId: 'bello', title: 'Phone <script>alert(1)</script> "x" onerror=alert(2)', priceNgn: 50000, stock: 2, status: 'ACTIVE', category: 'Phones',
    imageUrlsJson: JSON.stringify([PIC, PIC.replace('a.jpg', 'b.jpg')]), createdAt: now, reviewState: 'approved' },
  'posts/post1': { authorId: 'bello', authorName: 'Bello Musa', content: 'New stock </script><script>alert(3)</script>', createdAt: now, timestamp: now },
  'pages/pg1': { ownerId: 'bello', name: 'Bello <b>Phones</b>', handle: 'bellophones', category: 'Shop', bio: 'We sell phones', createdAt: now },
};

let w;
before(() => { w = load(SEED); });
const get = async (key, id) => { reset(w, SEED); return call(w, key, { params: id ? { id } : {}, headers: { host: 'api.salogapp.com' } }); };
const rule = (r) => String(r.headers['content-security-policy'] || '');
const nonceOf = (csp) => { const m = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp); return m ? m[1] : ''; };
// every <script ...> tag in the page, and whether it is one the browser would run (not a JSON-LD data block)
const scripts = (html) => [...String(html).matchAll(/<script\b([^>]*)>/gi)].map((m) => ({ attrs: m[1], runs: !/type="application\/ld\+json"/.test(m[1]) }));

describe('the public pages', () => {
  it('RULES-1: a shared product, post, video and page run only their own script, stamped with this answer\'s nonce', async () => {
    for (const [key, id] of [['GET /p/:id', 'p1'], ['GET /post/:id', 'post1'], ['GET /v/:id', 'post1'], ['GET /pg/:id', 'pg1'], ['GET /p/:id', 'nosuchthing']]) {
      const r = await get(key, id);
      const csp = rule(r), nonce = nonceOf(csp);
      assert.match(csp, /^default-src 'none';/, key);
      assert.ok(nonce.length >= 22, `${key}: a nonce of 16 random bytes - ${csp}`);
      for (const part of ["img-src https: data:", "media-src https:", "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`, "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), `${key}: ${part}`);
      assert.ok(!csp.split('script-src')[1].split(';')[0].includes('unsafe-inline'), `${key}: no 'unsafe-inline' for scripts`);
      const html = String(r.body);
      for (const s of scripts(html).filter((x) => x.runs)) assert.ok(s.attrs.includes(`nonce="${nonce}"`), `${key} ${id}: a script without the nonce: <script${s.attrs}>`);
      if (r.status === 200) assert.ok(scripts(html).some((x) => x.runs), `${key}: the page's own script is there`);
      const again = await get(key, id);
      assert.notStrictEqual(nonceOf(rule(again)), nonce, 'every answer its own nonce');
    }
    // what a seller or writer wrote stays words
    const product = String((await get('GET /p/:id', 'p1')).body);
    assert.ok(!product.includes('<script>alert(1)'), 'the title is not a script');
    assert.ok(!/"x" onerror=/.test(product), 'nor does it close an attribute');
    assert.ok(product.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    const post = String((await get('GET /post/:id', 'post1')).body);
    assert.ok(!post.includes('<script>alert(3)'), 'nor is a post\'s text');
    const page = String((await get('GET /pg/:id', 'pg1')).body);
    assert.ok(!page.includes('<b>Phones</b>') && page.includes('&lt;b&gt;Phones&lt;/b&gt;'));
  });

  it('RULES-2: the list of listings and the legal pages run no script at all', async () => {
    for (const key of ['GET /browse', 'GET /privacy', 'GET /delete-account']) {
      const r = await get(key);
      const csp = rule(r);
      assert.match(csp, /^default-src 'none';/, key);
      assert.ok(csp.includes("script-src 'none'"), `${key}: ${csp}`);
      assert.ok(!scripts(r.body).some((x) => x.runs), `${key}: no script of its own to run`);
    }
  });
});

describe('the admin pages', () => {
  it('RULES-3: their own scripts carry the nonce; no script written into the page any other way would run; the page is otherwise unchanged', async () => {
    for (const [key, file] of [['GET /admin', 'admin.html'], ['GET /admin/store', 'store-admin.html']]) {
      const r = await get(key);
      const csp = rule(r), nonce = nonceOf(csp);
      assert.ok(nonce.length >= 22, `${key}: ${csp}`);
      const scriptSrc = csp.split('script-src')[1].split(';')[0];
      assert.ok(!scriptSrc.includes('unsafe-inline'), `${key}: no 'unsafe-inline' for scripts - ${scriptSrc}`);
      assert.ok(scriptSrc.includes(`'nonce-${nonce}'`) && scriptSrc.includes('https://www.gstatic.com'), scriptSrc);
      for (const part of ["object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), `${key}: ${part}`);
      const html = String(r.body);
      const tags = scripts(html);
      assert.ok(tags.length >= 3, `${key}: Firebase's two and the page's own`);
      for (const s of tags) assert.ok(s.attrs.includes(`nonce="${nonce}"`), `<script${s.attrs}>`);
      const file0 = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
      assert.strictEqual(html.split(` nonce="${nonce}"`).join(''), file0, `${key}: the file itself, with only the nonce added`);
      assert.notStrictEqual(nonceOf(rule(await get(key))), nonce);
      assert.strictEqual(r.headers['cache-control'], 'no-store');
    }
  });
});
