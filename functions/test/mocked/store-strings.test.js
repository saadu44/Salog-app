// THE SHOP'S OTHER LANGUAGES (22 Dec 2026): every sentence the Salog Store app says through T.t(english, hausa) has its
// French, Arabic, Yoruba and Igbo in storecore/src/main/resources/i18n/store-strings.json, with the same things in it.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..', 'storecore', 'src', 'main');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.kt') ? [path.join(dir, e.name)] : []));

// a Kotlin string literal from s[i] (the opening quote): its text as written, and where it ends
function literal(s, i) {
  let out = ''; i += 1;
  for (;;) {
    const c = s[i];
    if (c === '\\') { out += s.slice(i, i + 2); i += 2; continue; }
    if (c === '$' && s[i + 1] === '{') {
      let depth = 0, j = i + 1;
      for (;;) { if (s[j] === '{') depth += 1; else if (s[j] === '}') { depth -= 1; if (!depth) break; } else if (s[j] === '"') j = literal(s, j).end - 1; j += 1; }
      out += s.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '"') return { text: out, end: i + 1 };
    out += c; i += 1;
  }
}
// "Only ${p.stock} left" as the table holds it: "Only {1} left"
const keyOf = (src) => {
  let n = 0;
  return src.split(/(\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)/).map((p, i) => (i % 2 ? `{${(n += 1)}}` : p.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\$/g, '$').replace(/\\'/g, "'").replace(/\\\\/g, '\\'))).join('');
};

describe('the shop in its other languages', () => {
  const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources', 'i18n', 'store-strings.json'), 'utf8'));
  const known = new Map(Object.entries(table.exact).concat(table.patterns.map((p) => [p.en, p.tr])));

  it('I18N-1: every sentence of the app has its four translations', () => {
    const said = new Set();
    for (const f of files(path.join(ROOT, 'java'))) {
      const s = fs.readFileSync(f, 'utf8');
      for (const m of s.matchAll(/T\.t\(\s*"/g)) said.add(keyOf(literal(s, m.index + m[0].length - 1).text));
    }
    assert.ok(said.size > 400, `${said.size}`);
    const missing = [...said].filter((k) => !known.has(k));
    assert.deepStrictEqual(missing, [], 'sentences the app says with no French, Arabic, Yoruba or Igbo');
  });

  it('I18N-2: each translation keeps what is in the sentence, and its spaces at either end', () => {
    assert.deepStrictEqual(table.langs, ['fr', 'ar', 'yo', 'ig']);
    for (const [en, tr] of known) {
      assert.strictEqual(tr.length, 4, en);
      const want = (en.match(/\{\d\}/g) || []).sort().join();
      tr.forEach((t, i) => {
        assert.ok(t && t.trim(), `${en} (${table.langs[i]}) is empty`);
        assert.strictEqual((t.match(/\{\d\}/g) || []).sort().join(), want, `${en} -> ${t}`);
        if (table.langs[i] !== 'ar') assert.deepStrictEqual([t.startsWith(' '), t.endsWith(' ')], [en.startsWith(' '), en.endsWith(' ')], `${en} -> ${t}`);
      });
    }
  });
});
