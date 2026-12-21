// ANDROID APP LINKS (index.js: assetLinks, GET /.well-known/assetlinks.json): the file that lets the Salog Store app
// open a product's web page itself. Read straight out of index.js, as the server runs it.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
const start = src.indexOf('function assetLinks(env) {');
const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
// eslint-disable-next-line no-new-func
const assetLinks = new Function(`${body}; return assetLinks;`)();

const PRINT = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';

describe('Android App Links - the Salog Store app named as the opener of its product pages', () => {
  it('AL-1: no fingerprint set (or none that is one) = no file, and the links open in the browser as before', () => {
    assert.strictEqual(assetLinks({}), null);
    assert.strictEqual(assetLinks({ STORE_ANDROID_CERT_SHA256: 'not-a-print, 12:34' }), null);
  });
  it('AL-2: the fingerprints Play shows (any case, comma-separated) name the Salog Store app', () => {
    const out = assetLinks({ STORE_ANDROID_CERT_SHA256: ` ${PRINT.toLowerCase()} , junk, ${PRINT.replace(/^AB/, '00')}` });
    assert.deepStrictEqual(out, [{ relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: 'com.salog.store', sha256_cert_fingerprints: [PRINT, PRINT.replace(/^AB/, '00')] } }]);
  });
  it('AL-3: the route is served before anything that could swallow it, and limited like the share pages', () => {
    assert.ok(/app\.get\('\/\.well-known\/assetlinks\.json', shareLimit,/.test(src));
  });
});
