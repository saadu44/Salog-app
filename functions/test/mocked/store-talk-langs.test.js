'use strict';
// What the shop's server says (storeTalk.js), in the Salog Store app's other four languages (storeTalkMore.js).
const { describe, it } = require('node:test');
const assert = require('node:assert');
const talk = require('../../storeTalk');
const more = require('../../storeTalkMore');

const FOUR = ['fr', 'ar', 'yo', 'ig'];
const holes = (s) => (String(s).match(/\$\d/g) || []).sort().join(',');

describe('The shop\'s server in French, Arabic, Yoruba and Igbo', () => {
  it('TL-1: every sentence that has Hausa has all four, and none is left over from a sentence that is gone', () => {
    const en = Object.keys(talk.SAME);
    assert.deepStrictEqual(Object.keys(more.SAME).sort(), en.slice().sort());
    for (const k of en) for (const l of FOUR) {
      const w = more.SAME[k][l];
      assert.ok(typeof w === 'string' && w.trim() === w && w.length > 1 && w !== k, `${l}: ${k}`);
      for (const kept of k.match(/\d[\d\s+]*\d|MB|JPEG|PNG|WebP|MP4|WebM|PDF|GIG Logistics|Salog Store/g) || []) {
        const as = l === 'fr' ? kept.replace(/MB/, 'Mo') : l === 'ar' ? kept.replace(/MB/, 'ميغابايت') : kept;
        assert.ok(w.includes(kept) || w.includes(as), `${l} keeps "${kept}": ${w}`);
      }
    }
  });

  it('TL-2: every sentence with something in it has all four, and each puts back what was caught', () => {
    assert.deepStrictEqual(Object.keys(more.SHAPED).sort(), talk.SHAPED.map(([re]) => re.source).sort());
    for (const [re, ha] of talk.SHAPED) for (const l of FOUR) {
      const w = more.SHAPED[re.source][l];
      assert.ok(typeof w === 'string' && w.length > 1, `${l}: ${re.source}`);
      assert.strictEqual(holes(w), holes(ha), `${l} has every $n of ${re.source}`);
    }
    assert.strictEqual(talk.say('Only 3 of "Rice 50kg" left.', 'yo'), '"Rice 50kg" 3 péré ló kù.');
    assert.strictEqual(talk.say('You owe ₦12,500. Pay that or less.', 'ar'), 'أنت مدين بـ ₦12,500. ادفع هذا المبلغ أو أقل.');
    assert.strictEqual(talk.say('A sentence nobody wrote', 'fr'), 'A sentence nobody wrote', 'one with no words here is English, as before');
  });

  it('TL-3: every notice has all four; what it carries (an amount, a name, an order) is in it, and nothing broken is', () => {
    const v = { amount: '₦12,500', days: 3, ref: 'STO-AB12', who: 'Musa Bello', title: 'Rice', left: 2, waiting: 1, phone: '08031234567', was: '08030000000', owed: '₦4,000', day: '2026-12-22', hand: '₦1', app: '₦2', sales: 4, late: '₦5', gaps: 1, credit: true, out: true };
    for (const kind of Object.keys(talk.NOTICES)) {
      const en = talk.notice(kind, 'en', v);
      for (const l of FOUR) {
        assert.ok(more.NOTICES[l][kind], `${l} ${kind}`);
        for (const vv of [v, {}]) {
          const n = talk.notice(kind, l, vv), e = talk.notice(kind, 'en', vv);
          const broken = (x) => /undefined|NaN|\[object|null/.test(x.title + x.body);
          assert.ok(n.title && n.body && (broken(e) || !broken(n)), `${l} ${kind}: ${n.title} / ${n.body}`);   // (with nothing given, only where English is whole too)
          assert.notStrictEqual(n.title, e.title, `${l} ${kind} is not English`);
        }
        const n = talk.notice(kind, l, v);
        for (const k of ['amount', 'ref', 'who', 'phone', 'owed']) if (en.body.includes(v[k])) assert.ok(n.body.includes(v[k]), `${l} ${kind} says ${k}`);
        if (en.body.includes(' 3 day')) assert.ok(n.body.includes('3'), `${l} ${kind} says the days`);
      }
    }
    // a number of days as each language says it (Arabic: one, two, three to ten, eleven and up are four forms)
    const due = (l, days) => talk.notice('DUE_SOON', l, { amount: '₦5,000', days }).body;
    assert.deepStrictEqual([1, 2, 3, 11].map((d) => due('ar', d)), ['يستحق ₦5,000 خلال يوم واحد.', 'يستحق ₦5,000 خلال يومين.', 'يستحق ₦5,000 خلال 3 أيام.', 'يستحق ₦5,000 خلال 11 يومًا.']);
    assert.deepStrictEqual([1, 30].map((d) => talk.notice('CREDIT_APPROVED', 'fr', { amount: '₦5,000', days: d }).body), ["Vous pouvez devoir jusqu'à ₦5,000, à payer sous 1 jour.", "Vous pouvez devoir jusqu'à ₦5,000, à payer sous 30 jours."]);
    assert.deepStrictEqual(Object.keys(more.NOTICES).sort(), FOUR.slice().sort());
    for (const l of FOUR) assert.deepStrictEqual(Object.keys(more.NOTICES[l]).sort(), Object.keys(talk.NOTICES).sort(), `${l}: no notice left over`);
  });

  it('TL-4: the language asked for - one of six, anything else English; English and Hausa as they were', () => {
    assert.deepStrictEqual(['fr', 'AR', 'yo-NG', 'ig', 'ha', 'en', 'de', '', undefined, null, {}, 'xx'].map(talk.langOf), ['fr', 'ar', 'yo', 'ig', 'ha', 'en', 'en', 'en', 'en', 'en', 'en', 'en']);
    assert.strictEqual(talk.say('Order not found', 'ha'), talk.hausa('Order not found'));
    assert.strictEqual(talk.say('Order not found', 'en'), 'Order not found');
    assert.deepStrictEqual(talk.answerIn({ error: 'Order not found', message: 'Order not found', ok: false }, 'ig'), { error: 'Achọtaghị ọda ahụ', message: 'Achọtaghị ọda ahụ', ok: false });
    for (const l of FOUR) for (const w of ['open', 'went']) assert.ok(more.PAID_PAGE[l][w].length > 3);
  });
});
