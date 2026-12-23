'use strict';
// REAL executed regression tests for two findings of the 2026-11-25 security audit, both about what
// one person can make the SERVER say or send to somebody else:
//
//   1. Impersonation through fullName. firestore.rules checked displayName and username against the
//      reserved words (salog, support, admin, official, ...) whenever a profile is saved, but never
//      fullName - and the server preferred fullName when it stamped a name on a comment, a like, a
//      push title, a search result or a review. So fullName: "Salog Support", written straight to
//      Firestore, came back out as the author of a server-written comment and as the title of the
//      push sent to the post's owner. Every such place now goes through shownName().
//
//   2. A block that only worked in chat. Someone a person had blocked could still comment on their
//      posts (the words were pushed to their phone), like their posts (another push) and follow them
//      (another push, and back into their followers list). A block now counts for all three, in
//      either direction, the same way it already did for chat and for buying.
//
// Routes and helpers are extracted from the CURRENT functions/index.js - see
// ../support/socialRoutesModule.js.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildSocialModule, makeReq, makeRes } = require('../support/socialRoutesModule');

describe('shownName() - the one place a person\'s name is chosen before the server shows it to anyone else', () => {
  const { shownName } = buildSocialModule({});

  it('SN-1: the first usable name wins, in the order the caller gives them', () => {
    assert.strictEqual(shownName(['Amina Yusuf', 'Amina Y.'], false), 'Amina Yusuf');
    assert.strictEqual(shownName(['', 'Amina Y.'], false), 'Amina Y.');
  });

  it('SN-2 (THE BUG this closes): a reserved name is skipped, wherever in the list it is', () => {
    assert.strictEqual(shownName(['Salog Support', 'Amina Yusuf'], false), 'Amina Yusuf');
    assert.strictEqual(shownName(['Amina Yusuf', 'Salog Support'], false), 'Amina Yusuf');
  });

  it('SN-3: when every name is reserved the answer is empty - the caller then falls back to the @username', () => {
    assert.strictEqual(shownName(['Salog Support', 'Official Admin'], false), '');
    assert.strictEqual(shownName([], false), '');
  });

  for (const sneaky of [
    'SALOG', 'salog', 'SaLoG Support', 'S.a.l.o.g', 'S a l o g', 's_a_l_o_g', 'Sa1log', 'Sal-og', 'Salog\nSupport', 'Salog\tTeam',
    '  Admin  ', 'The Real Admin', 'administrator', 'Customer Support', 'Official', 'Moderator', 'System', 'Security Dept',
    'Billing', 'Payments', 'Staff', 'help', 'Help', 'MOD', 'root', 'Team', 'null', 'undefined',
  ]) {
    it(`SN-4: ${JSON.stringify(sneaky)} is never shown for an ordinary account`, () => {
      assert.strictEqual(shownName([sneaky], false), '');
    });
  }

  for (const ordinary of ['Amina Yusuf', 'Musa Ibrahim', 'Modupe Adeyemi', 'Helpful Hands', 'Teamwork Stores', 'Rooted Farms', 'Nullah Traders', 'Chidi Okafor']) {
    it(`SN-5: an ordinary name like ${JSON.stringify(ordinary)} is shown untouched (a short word is only refused when it is the WHOLE name)`, () => {
      assert.strictEqual(shownName([ordinary], false), ordinary);
    });
  }

  it('SN-6: an account Salog itself verified (or an admin) keeps its own name, whatever words are in it', () => {
    assert.strictEqual(shownName(['Kano Security Services'], true), 'Kano Security Services');
    assert.strictEqual(shownName(['Salog Support'], true), 'Salog Support');
  });

  it('SN-7: values that are not text are survived - numbers, null, undefined, objects, arrays', () => {
    assert.strictEqual(shownName([null, undefined, '', '   ', 'Amina'], false), 'Amina');
    assert.strictEqual(shownName([42], false), '42');
    assert.strictEqual(shownName([{ toString: () => 'Salog Support' }, 'Amina'], false), 'Amina', 'an object is judged by the text it turns into');
    assert.strictEqual(shownName([['Salog', 'Support']], false), '');
  });

  it('SN-8: a name is cut to 60 characters and trimmed', () => {
    assert.strictEqual(shownName(['  ' + 'A'.repeat(200) + '  '], false).length, 60);
    assert.strictEqual(shownName(['   Amina   '], false), 'Amina');
  });
});

// The reserved-word check used to drop every character that is not a-z before looking, so one
// look-alike letter from another alphabet ("S\u0430log" with a Cyrillic \u0430 - identical on a phone screen)
// was enough to walk any reserved word straight through, at sign-up as well as here.
describe('hasReservedWord() - look-alike letters are read as the letter they look like', () => {
  const { hasReservedWord } = buildSocialModule({});

  for (const [what, name] of [
    ['one Cyrillic letter swapped in', 'S\u0430log'],
    ['a whole word in Cyrillic look-alikes', '\u0405\u0430l\u043Eg'],
    ['Cyrillic capitals', '\u0405U\u0420\u0420\u041ER\u0422'],
    ['Greek small letters', 'Su\u03C1\u03C1ort'],
    ['Greek capitals (their own shapes: \u0397 is an H, \u039D an N, \u039C an M)', '\u0391D\u039C\u0399\u039D'],
    ['the "c"-shaped Greek lunate sigma', 'offi\u03F2ial'],
    ['"fancy text" small capitals', '\uA731\u1D00\u029F\u1D0F\u0262 \uA731\u1D1C\u1D18\u1D18\u1D0F\u0280\u1D1B'],
    ['fullwidth letters', '\uFF33\uFF41\uFF4C\uFF4F\uFF47'],
    ['mathematical bold letters', '\u{1D412}\u{1D41A}\u{1D425}\u{1D428}\u{1D420}'],
    ['double-struck letters', '\u{1D54A}\u{1D552}\u{1D55D}\u{1D560}\u{1D558}'],
    ['circled letters', '\u24C8\u24D0\u24DB\u24DE\u24D6'],
    ['an accent on a letter', 'S\u00E1log'],
    ['a hooked Hausa letter standing in for a plain one', 'A\u0257min'],
    ['an accented Cyrillic letter', 'S\u0430\u0301log'],
  ]) {
    it(`RW-1: ${what} - ${JSON.stringify(name)} is still caught`, () => {
      assert.strictEqual(hasReservedWord(name), true);
    });
  }

  for (const real of ['Musa Ibrahim', '\u018Aanladi \u0198ofar', '\u1E62\u1ECDl\u00E1 Ad\u00E9y\u1EB9m\u00ED', '\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432', '\u0393\u03B9\u03CE\u03C1\u03B3\u03BF\u03C2', '\u0645\u062D\u0645\u062F', 'Sa\'adu Abubakar', 'Hauwa\'u Bello', 'Ngozi Okonjo-Iweala']) {
    it(`RW-2: a real name is not caught just for having other letters in it - ${JSON.stringify(real)}`, () => {
      assert.strictEqual(hasReservedWord(real), false);
    });
  }

  it('RW-3: anything that is not text is handled, never thrown on', () => {
    for (const v of [null, undefined, '', 0, 42, {}, [], true]) assert.strictEqual(typeof hasReservedWord(v), 'boolean');
    assert.strictEqual(hasReservedWord(['Salog']), true, 'a list is judged by the text it turns into');
  });
});

// The check used to strip every separator and look at one long run of letters - so it also "found"
// a reserved word across two ordinary words. Real names were refused at sign-up, and (once the
// server started checking the names it shows) would have lost their name on every comment.
describe('hasReservedWord() - a name is read word by word', () => {
  const { hasReservedWord } = buildSocialModule({});

  for (const real of [
    'Muhammad Minjibir', 'Ahmad Minna', 'Sa\'ad Minjibir', 'Sa\u2019ad Minna', 'Hamad Mindaudu',      // ..ad min..
    'Isa Logistics', 'Musa Logistics', 'Hafsa Logo Designs', 'Nafisa Logun',                          // ..sa log..
    'A. D. Minjibir', 'S. A. Logistics', 'A.D. Minna',                                               // initials are initials
    'Bill Ingram', 'Badmus Aminu', 'Modupe Adeyemi', 'M. O. D. Abiola',
  ]) {
    it(`RW-4 (a real name that WAS being refused): ${JSON.stringify(real)} is accepted`, () => {
      assert.strictEqual(hasReservedWord(real), false);
    });
  }

  for (const [what, name] of [
    ['inside a longer word', 'SalogSupport'], ['inside a longer word', 'xXadminXx'], ['inside a longer word', 'salogofficial1'],
    ['as one word among several', 'The Real Admin'], ['as one word among several', 'Kano Customer Support'], ['as one word among several', 'the_real_admin'],
    ['spelt out letter by letter', 'S a l o g'], ['spelt out letter by letter', 'S.a.l.o.g'], ['spelt out letter by letter', 'A.D.M.I.N'], ['spelt out letter by letter', 's_u_p_p_o_r_t team'],
    ['split in two, and nothing else in the name', 'Ad min'], ['split in two, and nothing else in the name', 'Sup-port'], ['split in two, and nothing else in the name', 'Sa log'], ['split in two, and nothing else in the name', 'ad.min'],
    ['split, next to a second reserved word', 'Sal og Support'],
    // Split in two with OTHER words around it. Reading word by word alone let these through (only a
    // split that was the whole name was caught) - words standing next to each other are now also
    // read joined together, so the old stripped check's reach here is kept.
    ['split in two, with other words around it', 'Sa Log Help'], ['split in two, with other words around it', 'Sa log Nigeria'], ['split in two, with other words around it', 'Sal og team'],
    ['split in two, with other words around it', 'Kano Sup Port'], ['split in two, with other words around it', 'Ad min Kano'], ['split in two, with other words around it', 'Real Ad-Min Here'],
    ['split in three', 'S A Log Deals'], ['split in three', 'Of fi cial Store'],
    ['with an apostrophe or accent put inside it', 'Ad\'min'], ['with an apostrophe or accent put inside it', 'Sal\u00F3g'],
    ['on its own line', 'Good name\nAdmin'],
    ['a short word that is the whole name', 'help'], ['a short word that is the whole name', ' Help! '], ['a short word that is the whole name', 'M. O. D.'], ['a short word that is the whole name', 't-e-a-m'],
  ]) {
    it(`RW-5: every impersonation spelling is still refused - ${what}: ${JSON.stringify(name)}`, () => {
      assert.strictEqual(hasReservedWord(name), true);
    });
  }

  // Characters that take up no room on a screen (or look like a plain space). Put inside a reserved
  // word, the name still DISPLAYS as that word - "Salog Help" - while to a program it is two words
  // with something between them. Reading word by word alone accepted every one of these whenever
  // another word followed; the joined-words rule is what refuses them. Each is written by its
  // Unicode number: typed as itself it could not be seen in this file either.
  const ch = (codePoint) => String.fromCodePoint(codePoint);
  for (const [what, name] of [
    ['a zero-width space (and nothing else in the name)', 'Sa' + ch(0x200B) + 'log'],
    ['a zero-width space', 'Sa' + ch(0x200B) + 'log Help'], ['a zero-width joiner', 'Sal' + ch(0x200D) + 'og Team'],
    ['a zero-width non-joiner', 'Ad' + ch(0x200C) + 'min Care'], ['a soft hyphen', 'Sup' + ch(0x00AD) + 'port Help'],
    ['a word joiner', 'Sa' + ch(0x2060) + 'log Desk'], ['a byte-order mark', 'Sa' + ch(0xFEFF) + 'log Help'],
    ['a right-to-left mark', 'Sa' + ch(0x200F) + 'log Help'], ['a no-break space', 'Sa' + ch(0x00A0) + 'log Help'],
    ['a thin space', 'Sa' + ch(0x2009) + 'log Help'], ['an emoji', 'Sa' + ch(0x1F642) + 'log Help'],
  ]) {
    it(`RW-5b: ${what} put inside a reserved word does not hide it`, () => {
      assert.strictEqual(hasReservedWord(name), true);
    });
  }

  // The joined-words rule counts WHOLE words only: the reserved word has to start where one word
  // starts and end where another ends. These all have a reserved word lying ACROSS their words
  // without being made of them.
  for (const real of ['Sa Logan Ibrahim', 'Sa Logistics Ltd', 'Ad Minna Stores', 'Isa Log Cabins', 'Lisa Log Homes', 'Bill Ingram Motors', 'A D Minjibir', 'Musa Sup Porter']) {
    it(`RW-4b: words that only overlap a reserved word are not joined into one - ${JSON.stringify(real)} is accepted`, () => {
      assert.strictEqual(hasReservedWord(real), false);
    });
  }

  it('RW-6: the same holds for @usernames (they go through the same check)', () => {
    const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
    const s = readIndexSource();
    const { usernameOk } = new Function([
      extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
      extractBetween(s, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH),
      'return { usernameOk };',
    ].join('\n'))();
    for (const ok of ['isa_logistics', 'muhammad.minjibir', 'amina_y', 'helpful', 'musa.logo', 'sa_logan_ng', 'bill_ingram', 'ad_minna']) assert.strictEqual(usernameOk(ok), true, ok);
    for (const bad of ['salog_fan', 'the_real_admin', 'ad.min', 'sa_log', 's_a_l_o_g', 'support', 'help', 'x_official_x', 'sa_log_ng', 'sa.log.help', 'ad_min_ng', 'sup.port.ng']) assert.strictEqual(usernameOk(bad), false, bad);
  });
});

// The look-alike table is a list of letters that cannot be told apart from a-z by eye - which is
// exactly why a slip in it (an entry quietly saved as the plain letter, a key that is really two
// characters) would go unnoticed in review. These two tests look at it by Unicode number instead.
describe('the look-alike table itself', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
  const s = readIndexSource();
  const { LOOKALIKE, RESERVED_WORDS, RESERVED_EXACT } = new Function([
    'const clip = (v, n) => String(v == null ? "" : v).trim().slice(0, n);',
    extractBetween(s, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH),
    'return { LOOKALIKE, RESERVED_WORDS, RESERVED_EXACT };',
  ].join('\n'))();

  it('RW-7: every entry is ONE character that is not plain a-z, mapped to ONE plain a-z letter', () => {
    const keys = Object.keys(LOOKALIKE);
    assert.ok(keys.length >= 70, `only ${keys.length} entries - was the table cut short?`);
    for (const k of keys) {
      const cp = k.codePointAt(0).toString(16);
      assert.strictEqual([...k].length, 1, `U+${cp}: a key must be exactly one character`);
      assert.ok(k.codePointAt(0) > 0x7F, `U+${cp}: a key must not be a plain ASCII character`);
      assert.match(LOOKALIKE[k], /^[a-z]$/, `U+${cp}: must map to one plain letter`);
    }
  });

  it('RW-8: the app\'s own copy (ReservedNames.kt) holds exactly the same table and the same two word lists', () => {
    const ktPath = path.join(__dirname, '..', '..', '..', 'app', 'src', 'main', 'java', 'com', 'example', 'util', 'ReservedNames.kt');
    const kt = fs.readFileSync(ktPath, 'utf8');
    assert.ok(!/[^\x00-\x7F]/.test(kt), 'ReservedNames.kt must stay pure ASCII - every look-alike is written by its Unicode number');
    const inKotlin = new Map();
    for (const m of kt.matchAll(/'\\u([0-9A-Fa-f]{4})' to '([a-z])'/g)) {
      const cp = parseInt(m[1], 16);
      assert.ok(!inKotlin.has(cp), `U+${m[1]} is listed twice in ReservedNames.kt`);
      inKotlin.set(cp, m[2]);
    }
    const onServer = new Map(Object.entries(LOOKALIKE).map(([k, v]) => [k.codePointAt(0), v]));
    assert.strictEqual(inKotlin.size, onServer.size, 'the two tables have a different number of entries');
    for (const [cp, v] of onServer) assert.strictEqual(inKotlin.get(cp), v, `U+${cp.toString(16)} differs between index.js and ReservedNames.kt`);
    const list = (re) => [...kt.match(re)[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(list(/RESERVED_WORDS = listOf\(([\s\S]*?)\)/), RESERVED_WORDS);
    assert.deepStrictEqual(list(/RESERVED_EXACT = setOf\(([^)]*)\)/).sort(), [...RESERVED_EXACT].sort());
  });
});

// A Page's name is checked by its own, narrower rule (a real business is often called "... Security"
// or "... Payments"), which used to be a bare /salog/i test.
describe('pageNameReserved() / nameOkForPage() - what a Page may be called', () => {
  const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
  const s = readIndexSource();
  const src = [
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractBetween(s, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH),
    extractBetween(s, 'const pageNameReserved = (name) => {', "\n// A page's photo must be a file", INDEX_JS_PATH),
    'return { pageNameReserved, nameOkForPage };',
  ].join('\n');
  const { pageNameReserved, nameOkForPage } = new Function(src)();

  for (const bad of ['Salog', 'salog store', 'The SALOG Shop', 'S.a.l.o.g', 'S a l o g Deals', 'S\u0430log Support', '\uA731\u1D00\u029F\u1D0F\u0262', '\uFF33\uFF41\uFF4C\uFF4F\uFF47 Official']) {
    it(`PN-1 (THE BUG this closes): ${JSON.stringify(bad)} is refused, however "salog" is spelt`, () => {
      assert.strictEqual(pageNameReserved(bad), true);
      assert.strictEqual(nameOkForPage(bad, false), false);
    });
  }

  for (const bad of ['Sa Log Official', 'Sa-Log Support', 'Sa log Store', 'S A Log Deals', 'The Sal Og Shop', 'Sa' + String.fromCodePoint(0x200B) + 'log Official', 'Sa' + String.fromCodePoint(0x00AD) + 'log Deals']) {
    it(`PN-1b: "salog" typed as words next to each other is refused too - ${JSON.stringify(bad)}`, () => {
      assert.strictEqual(pageNameReserved(bad), true);
      assert.strictEqual(nameOkForPage(bad, false), false);
    });
  }

  for (const bad of ['Support', 'ADMIN', ' Official ', 'Staff', 'Help', 'Team', 'Moderator', 'Billing', 'S-u-p-p-o-r-t', 'Supp\u043Ert']) {
    it(`PN-2: a name that is nothing but one reserved word is refused - ${JSON.stringify(bad)}`, () => {
      assert.strictEqual(pageNameReserved(bad), true);
    });
  }

  for (const fine of ['Kano Security Services', 'Zenith Payments', 'Arewa Systems Ltd', 'Official Ankara Store', 'Musa Staffing Agency', 'Helping Hands Foundation', 'Team Spirit Sports', 'Amina Fashion', 'Isa Logistics', 'S.A. Logistics', 'Kano Badminton Club', 'Sa Logistics Ltd', 'Musa Logan Stores', 'Isa Log Cabins', 'Sup Port Harcourt Traders']) {
    it(`PN-3: a real business name is not refused for containing such a word - ${JSON.stringify(fine)}`, () => {
      assert.strictEqual(pageNameReserved(fine), false);
      assert.strictEqual(nameOkForPage(fine, false), true);
    });
  }

  it('PN-4: an admin may use any name (the official Salog page has to be creatable)', () => {
    assert.strictEqual(nameOkForPage('Salog', true), true);
    assert.strictEqual(nameOkForPage('Support', true), true);
  });
});

// ---- POST /api/comments ----
const feed = (extra) => Object.assign({
  'posts/p1': { authorId: 'owner', content: 'Kaya na sayarwa', commentsCount: 0 },
  'users/owner': { displayName: 'Post Owner', username: 'owner1' },
  'users/amina': { displayName: 'Amina Yusuf', fullName: 'Amina Yusuf', username: 'amina_y' },
  'users/bello': { displayName: 'Bello Musa', username: 'bello_m' },
}, extra || {});
const commentsOn = (db, postId) => [...db._store.entries()].filter(([k]) => new RegExp(`^posts/${postId}/comments/[^/]+$`).test(k)).map(([, v]) => v);

describe('POST /api/comments - the name on a comment, and on the push it sends', () => {
  it('CM-1: an ordinary comment is saved under the person\'s name and the post\'s owner is told', async () => {
    const m = buildSocialModule(feed());
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'Nawa ne?' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const [c] = commentsOn(m.db, 'p1');
    assert.strictEqual(c.authorName, 'Amina Yusuf');
    assert.strictEqual(m.db._store.get('posts/p1').commentsCount, 1);
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.title]), [['owner', 'Amina Yusuf commented on your post']]);
  });

  it('CM-2 (THE BUG this closes): fullName "Salog Support" never becomes the author of the comment or the title of the push', async () => {
    const m = buildSocialModule(feed({ 'users/faker': { fullName: 'Salog Support', displayName: 'John', username: 'john_22' } }));
    const res = makeRes();
    await m.comment(makeReq('faker', { postId: 'p1', text: 'Your account is on hold. Send your PIN.' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(commentsOn(m.db, 'p1')[0].authorName, 'John');
    assert.strictEqual(m.pushes[0].title, 'John commented on your post');
    assert.ok(!JSON.stringify([commentsOn(m.db, 'p1'), m.pushes]).includes('Salog Support'));
  });

  it('CM-3: with no usable name at all it is the @username, and with neither, a plain "Salog Member"', async () => {
    const m = buildSocialModule(feed({
      'users/faker': { fullName: 'Salog Support', displayName: 'Official Admin', username: 'john_22' },
      'users/blank': { fullName: 'Customer Support' },
    }));
    await m.comment(makeReq('faker', { postId: 'p1', text: 'one' }), makeRes());
    await m.comment(makeReq('blank', { postId: 'p1', text: 'two' }), makeRes());
    assert.deepStrictEqual(commentsOn(m.db, 'p1').map((c) => c.authorName).sort(), ['Salog Member', 'john_22']);
  });

  it('CM-4: an account Salog verified, and a real admin, keep their own names', async () => {
    const m = buildSocialModule(feed({
      'users/biz': { fullName: 'Kano Security Services', isVerified: true },
      'users/boss': { fullName: 'Salog Support' },
    }));
    await m.comment(makeReq('biz', { postId: 'p1', text: 'one' }), makeRes());
    await m.comment(makeReq('boss', { postId: 'p1', text: 'two' }, { isAdmin: true }), makeRes());
    assert.deepStrictEqual(commentsOn(m.db, 'p1').map((c) => c.authorName).sort(), ['Kano Security Services', 'Salog Support']);
  });

  it('CM-5: isVerified set to anything but the real boolean true earns no trust', async () => {
    const m = buildSocialModule(feed({ 'users/faker': { fullName: 'Salog Support', isVerified: 'true', username: 'john_22' } }));
    await m.comment(makeReq('faker', { postId: 'p1', text: 'x' }), makeRes());
    assert.strictEqual(commentsOn(m.db, 'p1')[0].authorName, 'john_22');
  });
});

describe('POST /api/comments - a block counts here too', () => {
  it('CM-6 (THE BUG this closes): someone the post\'s owner blocked cannot comment - nothing is written and nothing is pushed', async () => {
    const m = buildSocialModule(feed({ 'users/owner/private/blocks': { ids: ['amina'] } }));
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'you cannot ignore me' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(commentsOn(m.db, 'p1').length, 0);
    assert.strictEqual(m.db._store.get('posts/p1').commentsCount, 0);
    assert.strictEqual(m.pushes.length, 0);
  });

  it('CM-7: the same holds the other way round - after blocking someone you cannot comment on their posts either', async () => {
    const m = buildSocialModule(feed({ 'users/amina/private/blocks': { ids: ['owner'] } }));
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'x' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(commentsOn(m.db, 'p1').length, 0);
  });

  it('CM-8: the refusal says nothing about who blocked whom', async () => {
    const m = buildSocialModule(feed({ 'users/owner/private/blocks': { ids: ['amina'] } }));
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'x' }), res);
    assert.strictEqual(res._body.message, 'You cannot comment on this post.');
    assert.ok(!/block/i.test(JSON.stringify(res._body)));
  });

  it('CM-9: a Page\'s post is anchored to the Page\'s OWNER - someone that owner blocked cannot comment on it', async () => {
    const m = buildSocialModule(feed({
      'posts/pp1': { authorId: 'page1', isPagePost: true, pageId: 'page1', content: 'New stock', commentsCount: 0 },
      'pages/page1': { ownerId: 'owner', name: 'Owner Stores' },
      'users/owner/private/blocks': { ids: ['amina'] },
    }));
    const no = makeRes();
    await m.comment(makeReq('amina', { postId: 'pp1', text: 'x' }), no);
    assert.strictEqual(no._status, 403, JSON.stringify(no._body));
    const ok = makeRes();
    await m.comment(makeReq('bello', { postId: 'pp1', text: 'still open to everyone else' }), ok);
    assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
  });

  it('CM-10: an unrelated block changes nothing - other people comment as before', async () => {
    const m = buildSocialModule(feed({ 'users/owner/private/blocks': { ids: ['someone_else'] } }));
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'x' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
  });

  it('CM-11: commenting on your own post needs no block check and sends yourself nothing', async () => {
    const m = buildSocialModule(feed({ 'users/owner/private/blocks': { ids: ['owner'] } }));
    const res = makeRes();
    await m.comment(makeReq('owner', { postId: 'p1', text: 'thanks all' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.pushes.length, 0);
  });

  it('CM-12: answering somebody in the thread who blocked you saves the reply (it is not their post) but never pushes it to them', async () => {
    const m = buildSocialModule(feed({
      'posts/p1/comments/comment_root01': { id: 'comment_root01', authorId: 'bello', authorName: 'Bello Musa', content: 'first', parentId: '', repliesCount: 0 },
      'users/bello/private/blocks': { ids: ['amina'] },
    }));
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'p1', text: 'replying to you', parentId: 'comment_root01' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.ok(!m.pushes.some((p) => p.uid === 'bello'), 'nothing reaches the person who blocked the replier');
    assert.deepStrictEqual(m.pushes.map((p) => p.uid), ['owner'], 'the post\'s owner is still told about the new comment');
  });

  it('CM-13: without a block the person answered is told, exactly as before', async () => {
    const m = buildSocialModule(feed({
      'posts/p1/comments/comment_root01': { id: 'comment_root01', authorId: 'bello', authorName: 'Bello Musa', content: 'first', parentId: '', repliesCount: 0 },
    }));
    await m.comment(makeReq('amina', { postId: 'p1', text: 'replying to you', parentId: 'comment_root01' }), makeRes());
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.title]).sort(), [['bello', 'Amina Yusuf replied to you'], ['owner', 'Amina Yusuf commented on your post']]);
  });

  it('CM-14: a post that is no longer there answers 404 before anything else is looked up', async () => {
    const m = buildSocialModule(feed());
    const res = makeRes();
    await m.comment(makeReq('amina', { postId: 'gone', text: 'x' }), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('CM-15: a block list holding something odd (not a list, or holding non-strings) blocks nobody by accident and crashes nothing', async () => {
    for (const ids of ['amina', null, 7, { amina: true }, [null, 5, {}]]) {
      const m = buildSocialModule(feed({ 'users/owner/private/blocks': { ids } }));
      const res = makeRes();
      await m.comment(makeReq('amina', { postId: 'p1', text: 'x' }), res);
      assert.strictEqual(res._status, 200, `${JSON.stringify(ids)}: ${JSON.stringify(res._body)}`);
    }
  });
});

describe('postOwnerUid() - who a block is checked against', () => {
  it('PO-1: an ordinary post is its author; a Page\'s post is the Page\'s owner; nothing usable is the empty string', async () => {
    const m = buildSocialModule({ 'pages/page1': { ownerId: 'owner' } });
    assert.strictEqual(await m.postOwnerUid({ authorId: 'amina' }), 'amina');
    assert.strictEqual(await m.postOwnerUid({ authorId: 'page1', isPagePost: true, pageId: 'page1' }), 'owner');
    assert.strictEqual(await m.postOwnerUid({ authorId: 'pageX', isPagePost: true, pageId: 'pageX' }), '', 'a Page that no longer exists');
    assert.strictEqual(await m.postOwnerUid({ authorId: 'x', isPagePost: true, pageId: 'a/b' }), 'x', 'a pageId that is not an id is never used to build a path');
    assert.strictEqual(await m.postOwnerUid(null), '');
    assert.strictEqual(await m.postOwnerUid({}), '');
  });
});

describe('POST /api/posts/like-notify', () => {
  const liked = (extra) => feed(Object.assign({ 'posts/p1/likes/amina': { at: 1 } }, extra || {}));

  it('LN-1: a real like tells the post\'s author, under the liker\'s own name', async () => {
    const m = buildSocialModule(liked());
    const res = makeRes();
    await m.likeNotify(makeReq('amina', { postId: 'p1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.title]), [['owner', 'Amina Yusuf liked your post']]);
  });

  it('LN-2 (THE BUG this closes): nothing is pushed across a block, whichever of the two set it', async () => {
    for (const blocks of [{ 'users/owner/private/blocks': { ids: ['amina'] } }, { 'users/amina/private/blocks': { ids: ['owner'] } }]) {
      const m = buildSocialModule(liked(blocks));
      const res = makeRes();
      await m.likeNotify(makeReq('amina', { postId: 'p1' }), res);
      assert.strictEqual(res._status, 200, JSON.stringify(res._body));
      assert.strictEqual(m.pushes.length, 0, JSON.stringify(blocks));
    }
  });

  it('LN-3: fullName "Salog Support" never reaches the push title', async () => {
    const m = buildSocialModule(liked({ 'users/amina': { fullName: 'Salog Support', displayName: 'Amina Yusuf' } }));
    await m.likeNotify(makeReq('amina', { postId: 'p1' }), makeRes());
    assert.strictEqual(m.pushes[0].title, 'Amina Yusuf liked your post');
  });

  it('LN-4: with no like actually stored for this person, nothing is said at all', async () => {
    const m = buildSocialModule(feed());
    await m.likeNotify(makeReq('amina', { postId: 'p1' }), makeRes());
    assert.strictEqual(m.pushes.length, 0);
  });
});

describe('applyFollow()', () => {
  const people = (extra) => Object.assign({
    'users/amina': { displayName: 'Amina Yusuf', username: 'amina_y', followingCount: 0 },
    'users/owner': { displayName: 'Post Owner', followersCount: 0 },
    'pages/page1': { ownerId: 'owner', name: 'Owner Stores', followersCount: 0 },
  }, extra || {});

  it('FW-1: a new follow is recorded on both sides, counted, and the person followed is told', async () => {
    const m = buildSocialModule(people());
    assert.strictEqual(await m.applyFollow('amina', 'owner', true), true);
    assert.ok(m.db._store.has('users/amina/following/owner'));
    assert.ok(m.db._store.has('users/owner/followers/amina'));
    assert.strictEqual(m.db._store.get('users/owner').followersCount, 1);
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.title]), [['owner', 'Amina Yusuf started following you']]);
  });

  it('FW-2 (THE BUG this closes): no new follow across a block - nothing written, nothing counted, nothing pushed', async () => {
    for (const blocks of [{ 'users/owner/private/blocks': { ids: ['amina'] } }, { 'users/amina/private/blocks': { ids: ['owner'] } }]) {
      const m = buildSocialModule(people(blocks));
      assert.strictEqual(await m.applyFollow('amina', 'owner', true), false, JSON.stringify(blocks));
      assert.strictEqual(m.db._store.has('users/amina/following/owner'), false);
      assert.strictEqual(m.db._store.has('users/owner/followers/amina'), false);
      assert.strictEqual(m.db._store.get('users/owner').followersCount, 0);
      assert.strictEqual(m.pushes.length, 0);
    }
  });

  it('FW-3: UNfollowing is always allowed, block or no block', async () => {
    const m = buildSocialModule(people({
      'users/amina/following/owner': { at: 1, kind: 'user' },
      'users/owner/followers/amina': { at: 1 },
      'users/owner': { displayName: 'Post Owner', followersCount: 1 },
      'users/owner/private/blocks': { ids: ['amina'] },
    }));
    assert.strictEqual(await m.applyFollow('amina', 'owner', false), true);
    assert.strictEqual(m.db._store.has('users/amina/following/owner'), false);
    assert.strictEqual(m.db._store.has('users/owner/followers/amina'), false);
    assert.strictEqual(m.db._store.get('users/owner').followersCount, 0);
    assert.strictEqual(m.pushes.length, 0);
  });

  it('FW-4: following a PAGE is not a person-to-person follow - a block between two people does not come into it', async () => {
    const m = buildSocialModule(people({ 'users/owner/private/blocks': { ids: ['amina'] } }));
    assert.strictEqual(await m.applyFollow('amina', 'page1', true), true);
    assert.ok(m.db._store.has('users/amina/following/page1'));
    assert.strictEqual(m.db._store.get('pages/page1').followersCount, 1);
    assert.strictEqual(m.pushes.length, 0, 'a Page has no phone of its own to push to');
  });

  it('FW-5: fullName "Salog Support" never reaches the "started following you" push', async () => {
    const m = buildSocialModule(people({ 'users/amina': { fullName: 'Salog Support', username: 'amina_y' } }));
    await m.applyFollow('amina', 'owner', true);
    assert.strictEqual(m.pushes[0].title, 'amina_y started following you');
  });

  it('FW-6: following yourself, or an id that is not an id, does nothing', async () => {
    const m = buildSocialModule(people());
    assert.strictEqual(await m.applyFollow('amina', 'amina', true), false);
    assert.strictEqual(await m.applyFollow('amina', 'a/b', true), false);
    assert.strictEqual(await m.applyFollow('amina', 'nobody_here', true), false);
  });
});

describe('POST /api/chat/notify - the name in a chat push', () => {
  const chat = (me) => ({
    'conversations/c1': { participantIds: ['amina', 'bello'] },
    'conversations/c1/messages/m1': { senderId: 'amina', messageText: 'Sannu', timestamp: Date.now() },
    'users/amina': me,
  });

  it('CN-1: the sender\'s own display name is the title', async () => {
    const m = buildSocialModule(chat({ displayName: 'Amina Yusuf', username: 'amina_y' }));
    const res = makeRes();
    await m.chatNotify(makeReq('amina', { conversationId: 'c1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.title, p.body]), [['bello', 'Amina Yusuf', 'Sannu']]);
  });

  // 28 November 2026: a voice message and a video are sent with no words and an address, as a photo
  // is, and all three were announced as "Photo".
  it('CN-4: a message with no words is called what it is - a voice message, a video, a photo', async () => {
    const said = async (msg) => {
      const m = buildSocialModule(Object.assign(chat({ displayName: 'Amina Yusuf' }), { 'conversations/c1/messages/m1': Object.assign({ senderId: 'amina', messageText: '', timestamp: Date.now() }, msg) }));
      await m.chatNotify(makeReq('amina', { conversationId: 'c1' }), makeRes());
      return m.pushes[0].body;
    };
    assert.strictEqual(await said({ messageType: 'VOICE', mediaUrl: 'https://pub-x.r2.dev/voice/amina/a.m4a' }), '🎤 Voice message');
    assert.strictEqual(await said({ messageType: 'VIDEO', mediaUrl: 'https://pub-x.r2.dev/videos/amina/a.mp4' }), '🎬 Video');
    assert.strictEqual(await said({ messageType: 'IMAGE', mediaUrl: 'https://pub-x.r2.dev/images/amina/a.jpg' }), '📷 Photo');
    assert.strictEqual(await said({ messageType: 'TEXT', messageText: 'Sannu' }), 'Sannu');
    // a group message names no kind: its address says it
    const grp = (mediaUrl) => ({
      'groups/g1': { name: 'Kano Traders' }, 'groups/g1/private/roster': { memberIds: ['amina', 'bello'], adminIds: ['amina'] },
      'groups/g1/messages/m1': { senderId: 'amina', text: '', mediaUrl, createdAt: Date.now() }, 'users/amina': { displayName: 'Amina Yusuf' },
    });
    for (const [url, word] of [['https://pub-x.r2.dev/videos/amina/a.mp4?r=0.56', '🎬 Video'], ['https://pub-x.r2.dev/images/amina/a.jpg', '📷 Photo']]) {
      const m = buildSocialModule(grp(url));
      await m.groupNotify(makeReq('amina', { groupId: 'g1' }), makeRes());
      assert.strictEqual(m.pushes[0].body, `Amina Yusuf: ${word}`);
    }
  });

  // 28 November 2026. Which message is "the newest" and whether it is "recent" were both judged by the
  // time the phone wrote into the message.
  it('CN-5: a message from a phone whose clock runs ahead does not silence the other person\'s messages', async () => {
    const m = buildSocialModule({
      'conversations/c1': { participantIds: ['amina', 'bello'] },
      'conversations/c1/messages/m1': { senderId: 'bello', messageText: 'from the future', timestamp: Date.now() + 86400000 * 30, pushed: true },
      'conversations/c1/messages/m2': { senderId: 'amina', messageText: 'Ina kwana', timestamp: Date.now() },
      'users/amina': { displayName: 'Amina Yusuf' },
    });
    m.db.realOrder = true;
    await m.chatNotify(makeReq('amina', { conversationId: 'c1' }), makeRes());
    assert.deepStrictEqual(m.pushes.map((p) => [p.uid, p.body]), [['bello', 'Ina kwana']]);
    // and still once only, however often it is asked
    await m.chatNotify(makeReq('amina', { conversationId: 'c1' }), makeRes());
    assert.strictEqual(m.pushes.length, 1);
  });

  it('CN-6: "written in the last two minutes" goes by the time the server recorded, not the phone\'s clock', async () => {
    const m = buildSocialModule({});
    const now = Date.now();
    const docOf = (data, createdMs) => ({ data: () => data, ref: {}, createTime: createdMs == null ? undefined : { toMillis: () => createdMs } });
    const col = (docs) => ({ orderBy: () => ({ limit: () => ({ get: async () => ({ docs }) }) }) });
    const pick = async (docs) => { const d = await m.messageToAnnounce(col(docs), 'timestamp', 'amina'); return d ? d.data().messageText : null; };
    // a phone ten minutes slow: written just now, says ten minutes ago
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: 'slow clock', timestamp: now - 600000 }, now - 1000)]), 'slow clock');
    // a phone that claims "now" for a message the server recorded an hour ago
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: 'old', timestamp: now }, now - 3600000)]), null);
    // no recorded time to go by: the message's own, as before
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: 'plain', timestamp: now - 1000 })]), 'plain');
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: 'plain old', timestamp: now - 600000 })]), null);
    // my newest only; taken back or already announced: nothing; nobody else's
    assert.strictEqual(await pick([docOf({ senderId: 'bello', messageText: 'theirs', timestamp: now }, now), docOf({ senderId: 'amina', messageText: 'mine', timestamp: now }, now)]), 'mine');
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: 'newest', timestamp: now, pushed: true }, now), docOf({ senderId: 'amina', messageText: 'older', timestamp: now - 5 }, now)]), null);
    assert.strictEqual(await pick([docOf({ senderId: 'amina', messageText: '', timestamp: now, deleted: true }, now)]), null);
    assert.strictEqual(await pick([docOf({ senderId: 'bello', messageText: 'theirs', timestamp: now }, now)]), null);
  });

  it('CN-2: a reserved display name (one saved before the rules checked for them) is not used - the @username is', async () => {
    const m = buildSocialModule(chat({ displayName: 'Salog Support', username: 'amina_y' }));
    await m.chatNotify(makeReq('amina', { conversationId: 'c1' }), makeRes());
    assert.strictEqual(m.pushes[0].title, 'amina_y');
  });

  it('CN-3: someone who is not in the conversation cannot make it push anything', async () => {
    const m = buildSocialModule(chat({ displayName: 'Amina Yusuf' }));
    const res = makeRes();
    await m.chatNotify(makeReq('mallory', { conversationId: 'c1' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.pushes.length, 0);
  });
});
