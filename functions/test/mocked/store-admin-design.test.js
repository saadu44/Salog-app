'use strict';
// The shop's admin page, drawn in the shop app's own language (23 December 2026). Two things are held here:
// the band is the app's band - the same colours, light and dark, and the same S mark - so that the two cannot drift
// apart; and the one piece of logic the new design brought, the "More" under a card, loses no action.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
const common = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'storecore', 'src', 'main', 'java', 'com', 'salog', 'store', 'ui', 'Common.kt'), 'utf8');

describe('the admin page in the app\'s design', () => {
  it('ADMIN-DESIGN-1: its band, the words on it and its mark are the app\'s, light and dark', () => {
    const argb = (s) => '#' + s.slice(2).toUpperCase();
    const brand = argb(common.match(/private val Brand = Color\(0x([0-9A-Fa-f]{8})\)/)[1]);
    const light = common.match(/private val LightTones = StoreTones\(band = Brand, onBand = Color\.White, onBandQuiet = Color\(0x([0-9A-Fa-f]{8})\)/);
    const dark = common.match(/private val DarkTones = StoreTones\(band = Color\(0x([0-9A-Fa-f]{8})\), onBand = Color\(0x([0-9A-Fa-f]{8})\), onBandQuiet = Color\(0x([0-9A-Fa-f]{8})\)/);
    assert.ok(light && dark, 'the app\'s tones are where they were');
    const app = { light: [brand, '#FFFFFF', argb(light[1])], dark: [argb(dark[1]), argb(dark[2]), argb(dark[3])] };
    // the page's own: the first :root holds the light colours, the one under prefers-color-scheme:dark the dark
    const roots = [...page.matchAll(/:root\{([^}]*)\}/g)].map((m) => m[1]);
    const tones = (css) => ['--band', '--on-band', '--on-band-quiet'].map((k) => (css.match(new RegExp(k + ':(#[0-9A-Fa-f]{6})')) || [])[1]);
    assert.deepStrictEqual({ light: tones(roots[0]), dark: tones(roots[1]) }, app);
    assert.ok(/@media \(prefers-color-scheme:dark\)\{:root\{/.test(page));
    // the browser's own bar is the band's colour too
    assert.ok(page.includes(`<meta name="theme-color" content="${app.light[0]}" media="(prefers-color-scheme: light)">`));
    assert.ok(page.includes(`<meta name="theme-color" content="${app.dark[0]}" media="(prefers-color-scheme: dark)">`));
    // the mark is the app's S, at the sign-in and beside the name in the band (the tile: what is written on the band, the S in the band's colour)
    assert.ok(page.includes('<i class="tile" aria-hidden="true">S</i>'));
    assert.ok(page.includes("el('i',{class:'tile','aria-hidden':'true'},'S')"));
    assert.ok(/\.tile\{[^}]*background:var\(--on-band\);color:var\(--band\)/.test(page));
  });

  it('ADMIN-DESIGN-3: on a narrow phone (or the page made bigger) nothing is wider than the screen, and the band stays one line', () => {
    // a card in a list may be narrower than its longest line: before, Customer care handed a 360dp phone a page wider than itself,
    // which the phone then drew smaller (24 Dec 2026, measured in Chromium at 260, 320, 360 and 390 px)
    assert.ok(page.includes('.grid>*{min-width:0}'));
    // the bar at the foot clips what reaches past its edge (the last place's count did, on the narrowest screens)
    assert.ok(page.includes('.bottom{overflow:hidden}'));
    // the band's name and the line under it each keep to one line, cut with "..." - not a letter a line in a band half the screen tall
    assert.ok(page.includes('.top .mark b,.top .mark small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'));
    // on the narrowest the language's word is left out, its mark and its spoken name stay
    assert.ok(page.includes("@media (max-width:359px){.top .langword{display:none}}"));
    assert.ok(page.includes("icon('globe',18),el('span',{class:'langword'},HAUSA?'English':'Hausa')"));
    assert.ok(/const lang=\(\)=>el\('button',\{[^}]*'aria-label':t\('Change language','Canza harshe'\)\}/.test(page));
    // a select as wide as its longest choice no longer pushes past the screen
    assert.ok(page.includes('.viewsel{width:auto;max-width:100%;'));
  });

  it('ADMIN-DESIGN-2: under a card, "More" holds the rest of the actions - every one of them, what stops or undoes last; a short list is left whole', () => {
    const body = page.slice(page.indexOf('function tidy('), page.indexOf('function traderCard('));
    assert.ok(body.length > 100);
    const make = () => {
      const opened = [];
      const el = (tag, props, ...kids) => ({ tag, props: props || {}, kids: kids.flat(3).filter((k) => k != null && k !== false && k !== ''),
        classList: { contains: (c) => String((props || {}).class || '').split(' ').includes(c) } });
      const put = (node, ...kids) => { node.kids = kids.flat(3).filter(Boolean); };
      const sheet = (title, list) => { opened.push({ title, list }); return () => opened.push('closed'); };
      const tidy = new Function('el', 'put', 'sheet', 'icon', 't', body + '; return tidy;')(el, put, sheet, () => ({ mark: true }), (en) => en);
      const button = (label, cls) => el('button', cls ? { class: cls } : null, label);
      return { tidy, opened, button };
    };
    const { tidy, opened, button } = make();
    const words = (list) => list.map((b) => b.kids.filter((k) => typeof k === 'string').join(''));
    // a short list: nothing hidden - only the main one put first, and what stops or undoes put last
    const few = [button('Statement', 'quiet'), button('Put on hold', 'quiet warn'), button('Receive a payment', 'pri'), button('Change limit')];
    assert.deepStrictEqual(words(tidy(few, 2, 'Garba and Sons')), ['Receive a payment', 'Statement', 'Change limit', 'Put on hold'], 'three beside the main one need no "More"');
    assert.strictEqual(opened.length, 0);
    // a long one: the main one, two beside it, and "More"
    const all = [button('Receive a payment', 'pri'), button('Change limit'), button('Put on hold', 'quiet warn'), button('Statement', 'quiet'), button('Receipts', 'quiet'),
      button('Walk-in sales with their number', 'quiet'), button('Forget this customer', 'quiet warn'), button('Edit details', 'quiet')];
    const shown = tidy(all, 2, 'Garba and Sons');
    assert.deepStrictEqual(words(shown), ['Receive a payment', 'Change limit', 'Statement', 'More']);
    const more = shown[3];
    assert.ok(more.classList.contains('moreacts') && more.props['aria-haspopup'] === 'dialog');
    more.props.onclick();
    assert.strictEqual(opened.length, 1);
    assert.strictEqual(opened[0].title, 'Garba and Sons', 'the list says whose actions they are');
    const hidden = opened[0].list.kids;
    assert.deepStrictEqual(words(hidden), ['Receipts', 'Walk-in sales with their number', 'Edit details', 'Put on hold', 'Forget this customer']);
    // NOTHING LOST: what is in sight and what is under "More" are the actions given, each once, the very same buttons
    const reached = [...shown.slice(0, 3), ...hidden];
    assert.strictEqual(reached.length, all.length);
    for (const b of all) assert.strictEqual(reached.filter((x) => x === b).length, 1, words([b])[0]);
    // choosing one closes the list (the button itself does what it always did); a tap beside the buttons does not
    opened[0].list.props.onclick({ target: { closest: () => null } });
    assert.strictEqual(opened.length, 1);
    opened[0].list.props.onclick({ target: { closest: (s) => (s === 'button' ? hidden[0] : null) } });
    assert.strictEqual(opened[1], 'closed');
    // opened again, it holds the same list
    more.props.onclick();
    assert.deepStrictEqual(words(opened[2].list.kids), words(hidden));
    // the cards that use it: a trader's (two beside the main one) and an order's (three, inside the opened order - the one
    // thing to do now stays on the card: ADMIN-ORDERS-2)
    assert.ok(page.includes("acts.length?el('div',{class:'acts'},tidy(acts,2,name)):null);"));
    assert.ok(page.includes("later.length?el('div',{class:'acts'},tidy(later,3,title||o.id)):null);"));
  });
});
