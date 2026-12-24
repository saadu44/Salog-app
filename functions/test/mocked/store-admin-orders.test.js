'use strict';
// The orders on the admin page, short (24 December 2026). On a phone one order's card took the whole screen - its steps,
// its goods, the address and up to five buttons, finished orders too - so the list was read one order at a time. Now a
// card says who, how much, where the order stands and the one thing to do now; tapped, it opens on the rest. Held here:
// nothing is lost on the way (every action an order had, it still has, once), what shows before the tap, and that an
// opened order stays open when the list is drawn again after something is done to it.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
const body = page.slice(page.indexOf('const openOrders=new Set();'), page.indexOf('// A payment the company received itself'));
const tidyBody = page.slice(page.indexOf('function tidy('), page.indexOf('function traderCard('));

// A page of its own for each test: the card's code as written, drawn with stand-ins for the browser's elements.
function make() {
  const el = (tag, props, ...kids) => {
    const p = Object.assign({}, props || {}), cls = new Set(String(p.class || '').split(' ').filter(Boolean));
    const n = { tag, props: p, hidden: !!p.hidden, kids: kids.flat(3).filter((k) => k != null && k !== false && k !== ''),
      classList: { contains: (c) => cls.has(c), toggle: (c, on) => { if (on) cls.add(c); else cls.delete(c); } },
      classes: () => [...cls], setAttribute: (k, v) => { n.props[k] = v; } };
    return n;
  };
  const tidy = new Function('el', 'put', 'sheet', 'icon', 't', tidyBody + '; return tidy;')(el, () => {}, () => () => {}, () => ({ mark: true }), (en) => en);
  const names = ['el', 'icon', 't', 'naira', 'when', 'day', 'unitWord', 'stateWord', 'stateClass', 'deliveryFact', 'handWord', 'can', 'tidy',
    'ask', 'act', 'call', 'sheet', 'put', 'toast', 'showInvoice', 'showNote', 'recordPayment', 'takeBack', 'handBack', 'drawOrders', 'send', 'shrink'];
  const none = () => {};
  return new Function(...names, body + '; return { orderCard, openOrders };')(
    el, (name) => ({ mark: name }), (en) => en, (k) => 'N' + k, (x) => 'at' + x, (x) => 'day' + x, (u) => u, (s) => s, {},
    (d) => (d ? el('div', { class: 'fact' }, 'to ' + d.state) : null), (m) => m, () => true, tidy,
    none, none, none, none, none, none, none, none, none, none, none, none, none, none);
}
const words = (n) => (n == null ? [] : typeof n !== 'object' ? [String(n)] : (n.kids || []).flatMap(words));
const text = (n) => words(n).join(' ');
const buttons = (n) => (n == null || typeof n !== 'object' ? [] : [...(n.tag === 'button' && n.props.class !== 'ohead' ? [text(n)] : []), ...(n.kids || []).flatMap(buttons)]);
const parts = (card) => ({ head: card.kids.find((k) => k.props.class === 'ohead'), now: card.kids.find((k) => k.props.class === 'acts'), detail: card.kids.find((k) => k.props.class === 'odetail') });

const order = (o) => Object.assign({ id: 'STO-1', status: 'DELIVERED', createdAt: 7, channel: 'APP', pay: 'PAYSTACK', totalKobo: 13001000, deliveryKobo: 1001000,
  items: [{ productId: 'p1', qty: 1, unit: 'bag', title: 'Swvsh', lineKobo: 12000000 }], shopName: 'dddd', buyerName: 'Saadu', market: 'Maradi',
  buyerPhone: '+22770415895', delivery: { method: 'ABROAD', state: 'Dosso' }, tracking: '87876787', invoiceNo: 'INV-000030' }, o);

describe('the orders on the admin page, short', () => {
  it('ADMIN-ORDERS-1: a finished order is two lines - who, how much, where it stands - and the rest is inside, nothing lost', () => {
    const { orderCard } = make();
    const card = orderCard(order({}));
    const { head, now, detail } = parts(card);
    assert.ok(card.classList.contains('ocard') && !card.classList.contains('open'));
    assert.strictEqual(now, undefined, 'nothing to do now: no button under it');
    assert.strictEqual(head.props['aria-expanded'], 'false');
    assert.strictEqual(head.props['aria-controls'], detail.props.id);
    assert.strictEqual(detail.hidden, true);
    assert.deepStrictEqual(words(head), ['dddd', 'N13001000', 'DELIVERED', 'at7 · Maradi']);
    // inside: who bought it, its steps, its goods and delivery, the phone, where it goes, the tracking, its number, and its actions
    const inside = text(detail);
    for (const w of ['Saadu', 'Ordered', 'Delivered', '1 bag · Swvsh', 'N12000000', 'Delivery', 'N1001000', '+22770415895', 'to Dosso', 'Tracking: 87876787', 'STO-1'])
      assert.ok(inside.includes(w), w + ' is inside');
    assert.deepStrictEqual(buttons(detail), ['Where it is', 'Invoice INV-000030', 'Goods brought back']);
  });

  it('ADMIN-ORDERS-2: the one thing to do now is on the card, unopened; cancelling and the like wait inside', () => {
    const { orderCard } = make();
    const steps = [['PAID', 'Start preparing'], ['PROCESSING', 'Sent out'], ['SHIPPED', 'Delivered'], ['READY_FOR_PICKUP', 'Collected']];
    for (const [status, next] of steps) {
      const { now, detail } = parts(orderCard(order({ status, delivery: status === 'READY_FOR_PICKUP' ? { method: 'PICKUP' } : { method: 'COMPANY', state: 'Kano' } })));
      assert.deepStrictEqual(buttons(now), [next], status);
      assert.ok(!buttons(detail).includes(next), status + ': not twice');
    }
    const paid = parts(orderCard(order({ status: 'PAID' })));
    assert.ok(buttons(paid.detail).includes('Cancel order'));
    assert.ok(paid.now.kids[0].classList.contains('pri'));
    // not paid yet: the buyer pays in the app - nothing to do now; "paid outside the app" is inside, with cancelling
    const unpaid = parts(orderCard(order({ status: 'AWAITING_PAYMENT', invoiceNo: '' })));
    assert.strictEqual(unpaid.now, undefined);
    assert.deepStrictEqual(buttons(unpaid.detail), ['Paid outside the app', 'Cancel order']);
    // a refund stuck at Paystack, money to hand back: on the card
    assert.deepStrictEqual(buttons(parts(orderCard(order({ status: 'REFUND_PENDING' }))).now), ['Ask Paystack again']);
    assert.deepStrictEqual(buttons(parts(orderCard(order({ status: 'CANCELLED', returnByHandKobo: 500, invoiceNo: '' }))).now), ['Money handed back']);
  });

  it('ADMIN-ORDERS-3: owed money says how much on the card, red when overdue, with the way to record a payment', () => {
    const { orderCard } = make();
    const late = order({ status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', creditDueAt: 1, creditRemainingKobo: 22550000, creditPaidKobo: 0, creditPayments: [] });
    const card = orderCard(late);
    const { head, now } = parts(card);
    assert.ok(card.classList.contains('overdue'));
    assert.ok(text(head).includes('Overdue N22550000'));
    assert.deepStrictEqual(buttons(now), ['Record payment']);
    const owing = parts(orderCard(Object.assign({}, late, { creditDueAt: Date.now() + 86400000 })));
    assert.ok(text(owing.head).includes('Owes N22550000'));
  });

  it('ADMIN-ORDERS-4: tapped, it opens; drawn again (after an action) it is still open; tapped again, it closes - and one order found is open', () => {
    const { orderCard, openOrders } = make();
    const o = order({ id: 'STO-9' });
    const card = orderCard(o);
    const { head, detail } = parts(card);
    head.props.onclick();
    assert.ok(card.classList.contains('open'));
    assert.strictEqual(detail.hidden, false);
    assert.strictEqual(head.props['aria-expanded'], 'true');
    assert.ok(openOrders.has('STO-9'));
    const again = orderCard(o);
    assert.ok(again.classList.contains('open') && parts(again).detail.hidden === false);
    head.props.onclick();
    assert.ok(!card.classList.contains('open') && detail.hidden === true && !openOrders.has('STO-9'));
    assert.ok(!orderCard(o).classList.contains('open'));
    // a search that finds one order opens it
    assert.ok(orderCard(order({ id: 'STO-7' }), true).classList.contains('open'));
    assert.ok(page.includes('found.map(o=>orderCard(o,found.length===1))'));
    assert.ok(page.includes('orders.map(o=>orderCard(o))'), 'a list passes no index as "open"');
  });

  it('ADMIN-ORDERS-5: the page hides what is closed, whatever the inside is laid out as', () => {
    assert.ok(page.includes('.odetail[hidden]{display:none}'));
    assert.ok(page.includes('.ohead .who{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'));
  });
});
