'use strict';
// SALOG STORE - STOCK, SUPPLIERS, EXPENSES AND THE ACCOUNTS.
//
// The company's own records of what its shop buys, holds, spends and is owed - kept beside the
// selling (store.js), and reached only through the shop's admin routes and their gate (each route
// here is placed under a permission in store.js `permOf`; none is open to a buyer).
//
// WHAT IS STORED, AND WHAT IS WORKED OUT
//
//   Stored (each written once, by the server, and never edited afterwards):
//     store_stock_moves   every change to a product's stock (store.js logMoves)
//     store_suppliers     who the company buys from
//     store_purchases     goods bought in from a supplier, and what has been paid on each
//     store_expenses      money the company spent that is not goods (rent, transport, ...)
//     store_funds         money that came in or went out and is NOT a sale or an expense:
//                         capital, a loan from a shareholder and its repayment, the owner's
//                         drawings, cash banked, and Paystack paying the bank what it collected
//   A mistake in an expense or a fund entry is not deleted: it is VOIDED, with the reason, and
//   stays on record (it is then left out of the accounts).
//
//   Worked out, every time they are asked for, from those records and from the shop's orders,
//   payments and returns: THE ACCOUNTS (`accounts` below). Nothing is posted to a ledger that could
//   then drift from the records it was posted from - the journal IS a reading of the records, in
//   double entry: every event becomes one entry whose debits equal its credits, and the trial
//   balance, the profit and loss account and the balance sheet are sums of those entries. A figure
//   on a report is therefore always traceable to the record it came from, and a correction is made
//   where the mistake is (void the expense; cancel the order), never in the report.
//
// WHAT THIS IS NOT. It is the company's book-keeping, to hand to an accountant - not audited
// accounts, and not a tax return. It works out no tax to pay. VAT, when the company switches it on,
// is only kept apart from sales (store.js `vatIn`); what is due, and when, is the accountant's work.

// The chart of accounts. type: A asset, L liability, E equity, I income, X expense.
const ACCOUNTS = {
  1000: ['Cash on hand', 'A'], 1010: ['Bank', 'A'], 1020: ['Paystack (collected, not yet in the bank)', 'A'],
  1100: ['Trade debtors (customers on credit)', 'A'], 1200: ['Stock of goods', 'A'],
  2000: ['Trade creditors (suppliers)', 'L'], 2100: ['Refunds owed to customers', 'L'], 2200: ['VAT collected', 'L'], 2300: ['Shareholder loans', 'L'],
  3000: ['Share capital', 'E'], 3100: ['Owner\'s drawings', 'E'], 3900: ['Opening balances', 'E'],
  4000: ['Sales', 'I'], 4100: ['Delivery charged to customers', 'I'], 4900: ['Sales returns', 'I'], 4950: ['Chargebacks (payments taken back by a bank)', 'I'],
  5000: ['Cost of goods sold', 'X'], 5100: ['Stock written off and adjusted', 'X'],
  6000: ['Rent', 'X'], 6100: ['Salaries and wages', 'X'], 6200: ['Transport and delivery', 'X'], 6300: ['Utilities and internet', 'X'],
  6400: ['Bank and payment charges', 'X'], 6500: ['Marketing', 'X'], 6600: ['Repairs and maintenance', 'X'], 6700: ['Taxes and licences', 'X'], 6900: ['Other expenses', 'X'],
};
const EXPENSE_ACCOUNT = { RENT: 6000, SALARIES: 6100, TRANSPORT: 6200, UTILITIES: 6300, BANK_CHARGES: 6400, MARKETING: 6500, REPAIRS: 6600, TAXES: 6700, OTHER: 6900 };
const EXPENSE_KINDS = Object.keys(EXPENSE_ACCOUNT);
// Money that is neither a sale nor an expense - so that a deposit is never mistaken for income.
const FUND_KINDS = ['CAPITAL', 'OWNER_LOAN', 'LOAN_REPAYMENT', 'DRAWING', 'BANK_DEPOSIT', 'PAYSTACK_SETTLEMENT'];
const STOCK_KINDS = ['RECEIVED', 'ADJUSTED', 'DAMAGED'];
const PAGE_OF_RECORDS = 1000, CEILING = 500000;
const MOST = 3000;   // the most records of one kind the accounts read; beyond it the report says it is incomplete

function createBooks(deps) {
  const { db, crypto, nowMs, clip, fail, wholeKobo, idOk, naira, logMoves, moveId, forgetProducts, getStoreSettings, handHow } = deps;
  const newId = (prefix) => `${prefix}-${nowMs().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const bookId = (id) => typeof id === 'string' && /^(SUP|PUR|EXP|FND|POR)-[0-9A-Z]{6,14}-[0-9A-F]{8}$/.test(id);
  // where money received or paid by hand sits: cash in the till, or the bank (a transfer, or the POS machine)
  const moneyAccount = (method) => (method === 'CASH' ? 1000 : 1010);
  // THE SHOP'S DAY IS NIGERIA'S (UTC+1, the whole year): a day begins at midnight in Lagos, and so does a month and a
  // year. (They used to begin at midnight UTC - one in the morning in Lagos - so that what was sold in the first hour
  // of a day was counted with the day, the month and the closed period before it.) Records made before this was so
  // carry midnight UTC as the time of their day: that is one o'clock of the same Lagos day, and they stay where they were.
  const LAGOS_MS = 3600000;
  // (a real day: "2026-02-31" has the shape of one and is none - the audit of 22 December 2026)
  const realDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(Date.parse(v + 'T00:00:00Z')).toISOString().slice(0, 10) === v;
  const dayStart = (v) => (realDay(v) ? Date.parse(v + 'T00:00:00Z') - LAGOS_MS : NaN);
  // a day the admin chose ("2026-12-13"), as the time it began - or now, if none was given; never in the future
  const dayOf = (v) => { const t = dayStart(v); return Number.isFinite(t) && t <= nowMs() + 86400000 ? t : nowMs(); };

  // ---------------------------------------------------------------- the accounts
  // Every event the shop has on record, as a journal entry: { at, ref, memo, lines: [[account, debit, credit]] }.
  // `notes`: what the reader has to know about what could not be read into the accounts.
  // The accounts read every record there is, so a reading is SHARED by the reports asked for WHILE it is under way (the
  // books page asks for several at once): one reading, not one each - every reading costs a Firestore read per record,
  // and the free allowance is 50,000 a day. Once it has finished, the next report reads afresh: nothing written after
  // it is ever left out. (Closing a month always reads afresh.)
  let journalSeen = null;
  function journal() {
    if (journalSeen) return journalSeen;
    journalSeen = readJournal().finally(() => { journalSeen = null; });
    return journalSeen;
  }
  async function readJournal() {
    const notes = [];
    // EVERY record is read, a thousand at a time in the order of their names - not the first few thousand.
    // (Until 14 December 2026 at most 3000 of a kind were read, and the report said so when there were more:
    // true, but accounts that leave sales out are not accounts.) A ceiling far above any shop's size stays, said if met.
    const read = async (name) => {
      const out = []; let last = null;
      for (;;) {
        let q = db.collection(name).orderBy('__name__').limit(PAGE_OF_RECORDS);
        if (last) q = q.startAfter(last);
        const docs = (await q.get()).docs;
        out.push(...docs);
        if (docs.length < PAGE_OF_RECORDS) break;
        if (out.length >= CEILING) { notes.push(`There are more than ${CEILING} records in ${name}: the accounts below do not include all of them.`); break; }
        last = docs[docs.length - 1];
      }
      return out;
    };
    const [orders, payments, returns, moves, purchases, expenses, funds, chargebacks] = await Promise.all(['store_orders', 'store_payments', 'store_returns', 'store_stock_moves', 'store_purchases', 'store_expenses', 'store_funds', 'store_chargebacks'].map(read));
    const entries = [];
    const post = (at, ref, memo, lines) => { const kept = lines.filter((l) => l[1] > 0 || l[2] > 0); if (kept.length) entries.push({ at: at || 0, ref, memo, lines: kept }); };
    const handPay = {};   // payments the company received by hand, by their order: how each came
    payments.forEach((d) => { const p = d.data(); if (p.by === 'ADMIN') (handPay[p.orderId] = handPay[p.orderId] || []).push(p); });
    let unknownMethod = 0, handBack = 0;

    orders.forEach((d) => {
      const o = d.data(), id = d.id, total = o.totalKobo || 0, delivery = o.deliveryKobo || 0, vat = Math.min(total, Math.max(0, wholeKobo(o.vatKobo) || 0));
      const income = (at, debitAccount) => post(at, id, 'Sale', [[debitAccount, total, 0], [4000, 0, total - delivery - vat], [4100, 0, delivery], [2200, 0, vat]]);
      const sold = ['PAID', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED'].includes(o.status);
      if (o.pay === 'CREDIT') {
        if (!sold) return;   // cancelled: nothing is owed, and what was paid on it went back
        income(o.createdAt, 1100);
        (Array.isArray(o.creditPayments) ? o.creditPayments : []).forEach((p) => {
          if (p.by === 'RETURN') return post(p.at, id, 'Goods returned, taken off the debt', [[4900, p.amountKobo || 0, 0], [1100, 0, p.amountKobo || 0]]);
          if (p.by === 'PAYSTACK') return post(p.at, id, 'Received from customer (Paystack)', [[1020, p.amountKobo || 0, 0], [1100, 0, p.amountKobo || 0]]);
          if (!p.method) unknownMethod += 1;
          post(p.at, id, 'Received from customer', [[moneyAccount(p.method || 'CASH'), p.amountKobo || 0, 0], [1100, 0, p.amountKobo || 0]]);
        });
        return;
      }
      const byHand = o.paidBy === 'HAND', held = byHand ? moneyAccount(o.paidMethod) : 1020;
      if (sold) return income(o.paidAt, held);
      // paid, and not kept: the money is owed back until it has gone
      if (o.status === 'REFUND_PENDING') return post(o.paidAt, id, 'Payment to be refunded', [[1020, o.paidKobo || total, 0], [2100, 0, o.paidKobo || total]]);
      if (o.status === 'CANCELLED' && byHand && (o.returnByHandKobo || 0) > 0) {
        post(o.paidAt, id, 'Paid by hand, order cancelled: to be returned', [[held, o.returnByHandKobo, 0], [2100, 0, o.returnByHandKobo]]);
        // the company has recorded handing it back (POST /orders/:id/handed-back): owed no more, and out of the till or the bank
        const h = o.handedBack;
        if (h && h.at) post(h.at, id, 'Returned to the customer by hand', [[2100, h.amountKobo || o.returnByHandKobo, 0], [moneyAccount(h.method), 0, h.amountKobo || o.returnByHandKobo]]);
        else handBack += 1;
      }
    });
    if (unknownMethod) notes.push(`${unknownMethod} payment(s) received by hand before the method was recorded are shown as cash.`);
    if (handBack) notes.push(`${handBack} cancelled order(s) were paid by hand and their money is not yet recorded as handed back, so it still shows under "Refunds owed to customers". Once each is returned, record it on the order ("Money handed back").`);

    // a second payment through Paystack for an order already paid by hand: held until it has gone back
    payments.forEach((d) => { const p = d.data(); if (p.second === true && p.open === true) post(p.at, d.id, 'Second payment, to be refunded', [[1020, p.returnKobo || 0, 0], [2100, 0, p.returnKobo || 0]]); });

    returns.forEach((d) => {
      const r = d.data();
      if (!['REFUNDING', 'REFUND_DUE', 'REFUNDED'].includes(r.status)) return;
      // (what was taken off a debt for returned goods is already in the order's own payments, above)
      const money = r.way === 'PAYSTACK' ? (r.refundKobo || 0) : (r.way === 'HAND' ? (r.handKobo || 0) : 0);
      if (!(money > 0)) return;
      const onCredit = r.paidHow === 'CREDIT';
      // on credit, the hand-back is of money the trader had paid: sales come down by it too
      const gone = r.status === 'REFUNDED';
      const from = r.way === 'PAYSTACK' ? 1020 : (r.given ? moneyAccount(r.given.method) : 1000);
      post(r.receivedAt || r.createdAt, d.id, onCredit ? 'Goods returned, money to be handed back' : 'Goods returned', [[4900, money, 0], [gone ? from : 2100, 0, money]]);
    });

    moves.forEach((d) => {
      const m = d.data(), v = Math.max(0, wholeKobo(m.valueKobo) || 0);
      if (!(v > 0)) return;
      if (m.kind === 'SOLD') post(m.at, m.ref || d.id, 'Cost of goods sold', [[5000, v, 0], [1200, 0, v]]);
      else if (m.kind === 'CANCELLED' || m.kind === 'RETURNED') post(m.at, m.ref || d.id, 'Goods back into stock', [[1200, v, 0], [5000, 0, v]]);
      else if (m.kind === 'DAMAGED') post(m.at, d.id, 'Stock written off', [[5100, v, 0], [1200, 0, v]]);
      else if (m.kind === 'ADJUSTED') post(m.at, d.id, 'Stock adjusted', m.qty > 0 ? [[1200, v, 0], [5100, 0, v]] : [[5100, v, 0], [1200, 0, v]]);
      else if (m.kind === 'RECEIVED' || m.kind === 'OPENING') post(m.at, d.id, 'Stock brought in (not bought through a supplier here)', [[1200, v, 0], [3900, 0, v]]);
      // PURCHASED: the purchase itself is the entry, below
    });

    purchases.forEach((d) => {
      const p = d.data();
      post(p.at, d.id, 'Goods bought from ' + (p.supplierName || 'supplier'), [[1200, p.totalKobo || 0, 0], [2000, 0, p.totalKobo || 0]]);
      (Array.isArray(p.payments) ? p.payments : []).forEach((x) => post(x.at, d.id, 'Paid to ' + (p.supplierName || 'supplier'), [[2000, x.amountKobo || 0, 0], [moneyAccount(x.method), 0, x.amountKobo || 0]]));
    });
    // (an expense that waits for the owner, or that the owner refused, is not in the accounts)
    expenses.forEach((d) => { const e = d.data(); if (e.voided || e.state === 'PENDING' || e.state === 'REJECTED') return; post(e.at, d.id, 'Expense: ' + (e.note || e.kind), [[EXPENSE_ACCOUNT[e.kind] || 6900, e.amountKobo || 0, 0], [moneyAccount(e.method), 0, e.amountKobo || 0]]); });
    // a payment a bank took back from the company (a chargeback the company lost - recorded by a person, from Paystack's dashboard)
    chargebacks.forEach((d) => { const c = d.data(); if (c.outcome === 'LOST' && (c.amountKobo || 0) > 0) post(c.decidedAt || c.at, d.id, 'Chargeback lost: taken back by the bank', [[4950, c.amountKobo, 0], [1020, 0, c.amountKobo]]); });
    funds.forEach((d) => {
      const f = d.data(), a = f.amountKobo || 0, money = moneyAccount(f.method);
      if (f.voided) return;
      if (f.kind === 'CAPITAL') post(f.at, d.id, 'Capital paid in', [[money, a, 0], [3000, 0, a]]);
      else if (f.kind === 'OWNER_LOAN') post(f.at, d.id, 'Loan from a shareholder', [[money, a, 0], [2300, 0, a]]);
      else if (f.kind === 'LOAN_REPAYMENT') post(f.at, d.id, 'Shareholder loan repaid', [[2300, a, 0], [money, 0, a]]);
      else if (f.kind === 'DRAWING') post(f.at, d.id, 'Taken out by the owner', [[3100, a, 0], [money, 0, a]]);
      else if (f.kind === 'BANK_DEPOSIT') post(f.at, d.id, 'Cash paid into the bank', [[1010, a, 0], [1000, 0, a]]);
      else if (f.kind === 'PAYSTACK_SETTLEMENT') post(f.at, d.id, 'Paystack paid the bank', [[1010, a, 0], [6400, f.feeKobo || 0, 0], [1020, 0, a + (f.feeKobo || 0)]]);
    });
    return { entries, notes };
  }

  // The accounts for a period: the profit and loss account covers [from, to); the balance sheet is
  // as at `to`. Sums of the journal, and nothing else.
  // CLOSING A MONTH. The accounts are worked out from the shop's records each time they are opened, so
  // a month's figures could change after they were reported. Closing a month (the owner's act) does two things:
  //   - it KEEPS the month's figures as they stood (store_periods/<YYYY-MM>: the trial balance as at its
  //     last day, its profit), so that what was reported can always be read again and compared;
  //   - it SHUTS the month to dated entries: an expense, a fund entry or a purchase cannot be dated into
  //     it, and one in it cannot be voided, until the owner opens the month again - saying why.
  // A record of a sale cannot be shut this way (an order of last month may be returned this month); what
  // such a change does to a closed month is SHOWN: the month's figures worked out afresh beside the kept ones (driftKobo).
  const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
  const monthOf = (at) => new Date(at + LAGOS_MS).toISOString().slice(0, 7);
  const monthRange = (m) => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)); return [Date.UTC(y, mo - 1, 1) - LAGOS_MS, Date.UTC(y, mo, 1) - LAGOS_MS]; };
  let closedSeen = null;
  async function closedMonths() {
    if (closedSeen && nowMs() - closedSeen.at < 15000) return closedSeen.set;
    const set = new Set((await db.collection('store_periods').limit(400).get()).docs.filter((d) => d.data().closed === true).map((d) => d.id));
    closedSeen = { at: nowMs(), set };
    return set;
  }
  const locked = async (at) => (await closedMonths()).has(monthOf(at));
  const SHUT = 'The accounts of that month are closed. Date it in an open month, or ask the owner to open the month again.';
  async function accounts(from, to, had) {
    const got = had || await journal(), entries = got.entries, notes = got.notes.slice();
    const upTo = entries.filter((e) => e.at < to);
    const sum = (list) => { const t = {}; list.forEach((e) => e.lines.forEach(([acc, dr, cr]) => { t[acc] = t[acc] || { debit: 0, credit: 0 }; t[acc].debit += dr; t[acc].credit += cr; })); return t; };
    const all = sum(upTo), inPeriod = sum(upTo.filter((e) => e.at >= from));
    const name = (acc) => ACCOUNTS[acc][0], type = (acc) => ACCOUNTS[acc][1];
    const codes = Object.keys(ACCOUNTS).map(Number);
    // the balance of an account on its natural side: assets and expenses by debit, the rest by credit
    const bal = (t, acc) => { const x = t[acc] || { debit: 0, credit: 0 }; return type(acc) === 'A' || type(acc) === 'X' ? x.debit - x.credit : x.credit - x.debit; };
    const rows = (t, kinds) => codes.filter((c) => kinds.includes(type(c)) && bal(t, c) !== 0).map((c) => ({ code: c, name: name(c), kobo: bal(t, c) }));
    const total = (list) => list.reduce((s, r) => s + r.kobo, 0);
    // (sales returns are income with a debit balance: they come OFF sales)
    const incomeRows = rows(inPeriod, ['I']).map((r) => (r.code === 4900 ? Object.assign(r, { kobo: -Math.abs(r.kobo) }) : r));
    const income = incomeRows.reduce((s, r) => s + r.kobo, 0);
    const cogs = bal(inPeriod, 5000) + bal(inPeriod, 5100);
    const expenseRows = rows(inPeriod, ['X']).filter((r) => r.code >= 6000);
    const profit = income - cogs - total(expenseRows);
    // everything earned and spent up to `to`, which the balance sheet carries as retained profit
    const everIncome = codes.filter((c) => type(c) === 'I').reduce((s, c) => s + bal(all, c), 0), everCost = codes.filter((c) => type(c) === 'X').reduce((s, c) => s + bal(all, c), 0);
    const assets = rows(all, ['A']), liabilities = rows(all, ['L']);
    const equity = rows(all, ['E']).map((r) => (r.code === 3100 ? Object.assign(r, { kobo: -Math.abs(r.kobo) }) : r)).concat([{ code: 0, name: 'Profit kept (all sales less all costs to date)', kobo: everIncome - everCost }]);
    const debits = upTo.reduce((s, e) => s + e.lines.reduce((x, l) => x + l[1], 0), 0), credits = upTo.reduce((s, e) => s + e.lines.reduce((x, l) => x + l[2], 0), 0);
    return {
      from, to, notes,
      trial: codes.filter((c) => all[c]).map((c) => ({ code: c, name: name(c), debitKobo: Math.max(0, all[c].debit - all[c].credit), creditKobo: Math.max(0, all[c].credit - all[c].debit) })),
      balanced: debits === credits, debitsKobo: debits, creditsKobo: credits,
      profitAndLoss: { income: incomeRows, incomeKobo: income, costOfSalesKobo: cogs, grossProfitKobo: income - cogs, expenses: expenseRows, expensesKobo: total(expenseRows), netProfitKobo: profit },
      balanceSheet: { assets, assetsKobo: total(assets), liabilities, liabilitiesKobo: total(liabilities), equity, equityKobo: total(equity) },
      // the journal itself for the period, newest first (for the CSV an accountant reads): at most 1000 entries
      entries: upTo.filter((e) => e.at >= from).sort((a, b) => b.at - a.at).slice(0, 1000).map((e) => ({ at: e.at, ref: e.ref, memo: e.memo, lines: e.lines.map(([acc, dr, cr]) => ({ code: acc, name: name(acc), debitKobo: dr, creditKobo: cr })) })),
    };
  }

  // ---------------------------------------------------------------- routes
  function register(app, mw) {
    const { adminAuth, adminAudit, adminLimit, oops } = mw;

    // ---- stock
    // The history of the stock: ?productId= for one product; the newest 300.
    app.get('/api/admin/store/stock-moves', adminLimit, adminAuth, async (req, res) => {
      try {
        const pid = String(req.query.productId || '');
        const q = idOk(pid) ? db.collection('store_stock_moves').where('productId', '==', pid).limit(500) : db.collection('store_stock_moves').orderBy('at', 'desc').limit(300);
        const rows = (await q.get()).docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 300);
        res.json({ moves: rows.map((m) => ({ id: m.id, productId: m.productId || '', title: m.title || '', kind: m.kind || '', qty: m.qty || 0, after: m.after || 0, unitCostKobo: m.unitCostKobo || 0, valueKobo: m.valueKobo || 0, ref: m.ref || '', note: m.note || '', at: m.at || 0 })) });
      } catch (e) { oops(res, 'admin stock moves', e); }
    });
    // Stock changed by hand: { kind, qty, unitCostKobo, note }.
    //   RECEIVED: goods came in, outside a purchase recorded here (qty > 0; what each cost, if known)
    //   DAMAGED:  goods that can no longer be sold are taken out (qty > 0)
    //   ADJUSTED: the count was wrong - qty is the change, + or -
    // A note is required: a stock change nobody can explain later is how stock goes missing.
    app.post('/api/admin/store/products/:id/stock', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Product not found');
        const kind = String(req.body.kind || ''), qty = wholeKobo(req.body.qty), note = clip(req.body.note, 200);
        if (!STOCK_KINDS.includes(kind)) return fail(res, 400, 'Choose what happened to the stock');
        if (!Number.isInteger(qty) || qty === 0 || Math.abs(qty) > 1000000 || (kind !== 'ADJUSTED' && qty < 0)) return fail(res, 400, 'Write how many, as a whole number');
        if (note.length < 3) return fail(res, 400, 'Write a note saying why the stock changed');
        const hasCost = !(req.body.unitCostKobo === undefined || req.body.unitCostKobo === null || req.body.unitCostKobo === '');
        const cost = hasCost ? wholeKobo(req.body.unitCostKobo) : NaN;
        if (hasCost && !(cost >= 0 && cost <= 100000000000)) return fail(res, 400, 'The cost of each is not an amount');
        const sign = kind === 'DAMAGED' || qty < 0 ? -1 : 1, n = Math.abs(qty);
        const ref = db.doc(`store_products/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const p = snap.data(), before = Math.max(0, Number(p.stock) || 0), old = Math.max(0, wholeKobo(p.costKobo) || 0);
          if (sign < 0 && n > before) return `Only ${before} are in stock`;
          const patch = { stock: before + sign * n, updatedAt: nowMs() };
          // goods coming in at a known cost move the product's cost price to the average of what is held
          if (kind === 'RECEIVED' && hasCost) patch.costKobo = before > 0 && old > 0 ? Math.round((before * old + n * cost) / (before + n)) : cost;
          logMoves(tx, [Object.assign({ productId: req.params.id, title: p.title, qty: n }, kind === 'RECEIVED' && hasCost ? { unitCostKobo: cost } : {})], [snap], kind, sign, '', req.uid, note);
          tx.update(ref, patch);
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Product not found');
        if (out) return fail(res, 400, out);
        forgetProducts();
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin stock change', e); }
    });
    // What a product costs the company, and whether VAT is charged on it: { costKobo, vatZero }.
    // Either may be left out. (The cost price also moves by itself when goods are bought in.)
    app.post('/api/admin/store/products/:id/books', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!idOk(req.params.id)) return fail(res, 404, 'Product not found');
        const patch = { updatedAt: nowMs() };
        if (!(req.body.costKobo === undefined || req.body.costKobo === null || req.body.costKobo === '')) {
          const c = wholeKobo(req.body.costKobo);
          if (!(c >= 0 && c <= 100000000000)) return fail(res, 400, 'The cost price is not an amount');
          patch.costKobo = c;
        }
        if (typeof req.body.vatZero === 'boolean') patch.vatZero = req.body.vatZero;
        const ref = db.doc(`store_products/${req.params.id}`);
        if (!(await ref.get()).exists) return fail(res, 404, 'Product not found');
        await ref.update(patch);
        forgetProducts();
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin product books', e); }
    });

    // ---- suppliers, and goods bought from them
    const purchaseView = (id, p) => ({ id, grnNo: p.grnNo || '', orderId: p.orderId || '', orderNumber: p.orderNumber || '', byUid: p.byUid || '', supplierId: p.supplierId || '', supplierName: p.supplierName || '', invoiceRef: p.invoiceRef || '', at: p.at || 0, note: p.note || '',
      lines: Array.isArray(p.lines) ? p.lines : [], totalKobo: p.totalKobo || 0, paidKobo: p.paidKobo || 0, owedKobo: Math.max(0, (p.totalKobo || 0) - (p.paidKobo || 0)), payments: Array.isArray(p.payments) ? p.payments : [] });
    app.get('/api/admin/store/suppliers', adminLimit, adminAuth, async (req, res) => {
      try {
        const [sup, pur] = await Promise.all([db.collection('store_suppliers').limit(500).get(), db.collection('store_purchases').limit(MOST).get()]);
        const owed = {}, bought = {};
        pur.docs.forEach((d) => { const p = d.data(); owed[p.supplierId] = (owed[p.supplierId] || 0) + Math.max(0, (p.totalKobo || 0) - (p.paidKobo || 0)); bought[p.supplierId] = (bought[p.supplierId] || 0) + (p.totalKobo || 0); });
        res.json({ suppliers: sup.docs.map((d) => ({ id: d.id, name: d.data().name || '', phone: d.data().phone || '', address: d.data().address || '', note: d.data().note || '', owedKobo: owed[d.id] || 0, boughtKobo: bought[d.id] || 0 })).sort((a, b) => a.name.localeCompare(b.name)) });
      } catch (e) { oops(res, 'admin suppliers', e); }
    });
    // Adds a supplier, or (with `id`) changes one: { id, name, phone, address, note }.
    app.post('/api/admin/store/suppliers', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const name = clip(req.body.name, 100);
        if (name.length < 2) return fail(res, 400, 'Write the supplier\'s name');
        const body = { name, phone: clip(req.body.phone, 20).replace(/[^0-9+]/g, ''), address: clip(req.body.address, 200), note: clip(req.body.note, 300), updatedAt: nowMs(), updatedBy: req.uid };
        const given = String(req.body.id || '');
        if (given && !(bookId(given) && given.startsWith('SUP-'))) return fail(res, 404, 'Supplier not found');
        const id = given || newId('SUP'), ref = db.doc(`store_suppliers/${id}`), had = await ref.get();
        if (given && !had.exists) return fail(res, 404, 'Supplier not found');
        await ref.set(Object.assign(had.exists ? had.data() : { createdAt: nowMs(), createdBy: req.uid }, body));
        res.json({ id });
      } catch (e) { oops(res, 'admin supplier save', e); }
    });
    // The goods on a purchase or a purchase order, as sent: [{ productId, qty, unitCostKobo }] - or, in words, what is wrong with them.
    const goodsLines = (sent) => {
      const lines = [];
      for (const l of (Array.isArray(sent) ? sent : []).filter((x) => x && typeof x === 'object').slice(0, 60)) {
        const qty = wholeKobo(l.qty), cost = wholeKobo(l.unitCostKobo);
        if (!idOk(String(l.productId || '')) || !(qty >= 1 && qty <= 1000000) || !(cost >= 0 && cost <= 100000000000)) return 'Each line needs a product, how many, and what each cost';
        if (lines.some((x) => x.productId === l.productId)) return 'A product is on the list twice: put it on one line';
        lines.push({ productId: l.productId, qty, unitCostKobo: cost, lineKobo: qty * cost });
      }
      return lines.length ? lines : 'Add the goods that were bought';
    };
    // ---- purchase orders: asking to buy, the decision, and the goods arriving
    // A PURCHASE ORDER says what the company means to buy from a supplier, before anything arrives or
    // is owed:   REQUESTED -> APPROVED (it gets its number, PO-000001...) or REJECTED
    //            APPROVED  -> RECEIVED (the goods came: a purchase is recorded against it - see
    //                         POST /purchases with `orderId`) or CANCELLED
    // It moves no stock and no money: only the goods' arrival does (the purchase, which is also the
    // goods-received note, numbered GRN-000001...). Whoever asked does not decide their own request,
    // unless they are the owner. With "purchases need an approved order" switched on in the settings,
    // goods are received only against an approved order - except by the owner.
    const PO_STATES = ['REQUESTED', 'APPROVED', 'REJECTED', 'RECEIVED', 'CANCELLED'];
    const poIdOk = (id) => bookId(id) && String(id).startsWith('POR-');
    const poView = (id, p) => ({ id, number: p.number || '', state: PO_STATES.includes(p.state) ? p.state : 'REQUESTED', supplierId: p.supplierId || '', supplierName: p.supplierName || '',
      lines: Array.isArray(p.lines) ? p.lines : [], totalKobo: p.totalKobo || 0, note: p.note || '', requestedBy: p.requestedBy || '', requestedAt: p.requestedAt || 0,
      decidedBy: p.decidedBy || '', decidedAt: p.decidedAt || 0, answer: p.answer || '', purchaseId: p.purchaseId || '', receivedAt: p.receivedAt || 0 });
    const docNo = (prefix, n) => `${prefix}-${String(n).padStart(6, '0')}`;
    app.get('/api/admin/store/purchase-orders', adminLimit, adminAuth, async (req, res) => {
      try { res.json({ orders: (await db.collection('store_purchase_orders').orderBy('requestedAt', 'desc').limit(200).get()).docs.map((d) => poView(d.id, d.data())) }); } catch (e) { oops(res, 'admin purchase orders', e); }
    });
    // Asks to buy: { supplierId, lines: [{ productId, qty, unitCostKobo }], note, key }. The cost is what is expected; what is actually paid is written when the goods arrive.
    app.post('/api/admin/store/purchase-orders', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const sid = String(req.body.supplierId || '');
        if (!(bookId(sid) && sid.startsWith('SUP-'))) return fail(res, 400, 'Choose the supplier');
        const lines = goodsLines(req.body.lines);
        if (typeof lines === 'string') return fail(res, 400, lines);
        const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const id = `POR-${key.slice(0, 8).toUpperCase().padEnd(8, '0')}-${crypto.createHash('sha256').update('POR' + sid + key).digest('hex').slice(0, 8).toUpperCase()}`;
        const ref = db.doc(`store_purchase_orders/${id}`), sRef = db.doc(`store_suppliers/${sid}`);
        const refs = lines.map((l) => db.doc(`store_products/${l.productId}`));
        const out = await db.runTransaction(async (tx) => {
          const had = await tx.get(ref), sup = await tx.get(sRef);
          const snaps = [];
          for (const r of refs) snaps.push(await tx.get(r));
          if (had.exists) return '';   // this very request, sent again
          if (!sup.exists) return 'Choose the supplier';
          if (snaps.some((s) => !s.exists)) return 'A product on the list no longer exists';
          lines.forEach((l, i) => { l.title = clip(snaps[i].data().title, 140); l.unit = snaps[i].data().unit || 'piece'; });
          tx.set(ref, { state: 'REQUESTED', supplierId: sid, supplierName: sup.data().name || '', lines, totalKobo: lines.reduce((s, l) => s + l.lineKobo, 0), note: clip(req.body.note, 300), requestedBy: req.uid, requestedAt: nowMs() });
          return '';
        });
        if (out) return fail(res, 400, out);
        res.json({ id });
      } catch (e) { oops(res, 'admin purchase order', e); }
    });
    // The decision: { action: 'approve' | 'reject' | 'cancel', note }. A refusal says why. `cancel` withdraws an approved order nothing has arrived for.
    app.post('/api/admin/store/purchase-orders/:id/decide', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!poIdOk(req.params.id)) return fail(res, 404, 'Purchase order not found');
        const action = String(req.body.action || ''), note = clip(req.body.note, 300);
        if (!['approve', 'reject', 'cancel'].includes(action)) return fail(res, 400, 'Choose to approve, to refuse or to cancel');
        if (action !== 'approve' && note.length < 3) return fail(res, 400, 'Say why');
        const ref = db.doc(`store_purchase_orders/${req.params.id}`), cRef = db.doc('store_counters/documents');
        const owner = deps.roleOf(req) === 'OWNER';
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref), counters = await tx.get(cRef);
          if (!snap.exists) return 'missing';
          const p = snap.data(), to = action === 'approve' ? 'APPROVED' : (action === 'reject' ? 'REJECTED' : 'CANCELLED');
          if (p.state === to) return '';   // said twice
          if (!((p.state === 'REQUESTED' && to !== 'CANCELLED') || (p.state === 'APPROVED' && to === 'CANCELLED'))) return 'This purchase order has already been dealt with';
          // nobody approves what they asked for themselves - except the owner, who answers to nobody here
          if (to === 'APPROVED' && p.requestedBy === req.uid && !owner) return 'You asked for this yourself: someone else has to approve it';
          const change = { state: to, answer: note, decidedBy: req.uid, decidedAt: nowMs() };
          if (to === 'APPROVED') { const n = (Math.max(0, Math.floor(Number(counters.exists && counters.data().po)) || 0)) + 1; change.number = docNo('PO', n); tx.set(cRef, { po: n }, { merge: true }); }
          tx.update(ref, change);
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Purchase order not found');
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin purchase order decide', e); }
    });
    app.get('/api/admin/store/purchases', adminLimit, adminAuth, async (req, res) => {
      try {
        const sid = String(req.query.supplierId || '');
        const q = bookId(sid) ? db.collection('store_purchases').where('supplierId', '==', sid).limit(500) : db.collection('store_purchases').orderBy('at', 'desc').limit(200);
        res.json({ purchases: (await q.get()).docs.map((d) => purchaseView(d.id, d.data())).sort((a, b) => b.at - a.at) });
      } catch (e) { oops(res, 'admin purchases', e); }
    });
    // GOODS BOUGHT IN: { supplierId, invoiceRef, date, note, lines: [{ productId, qty, unitCostKobo }], key }.
    // In one transaction the goods go into stock, each product's cost price moves to the average of
    // what is now held, the stock's history is written, and the purchase is recorded as owed to the
    // supplier. `key`: made once by the page for one entry - sent twice, it is one purchase.
    app.post('/api/admin/store/purchases', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (await locked(dayOf(req.body.date))) return fail(res, 400, SHUT);
        const sid = String(req.body.supplierId || '');
        if (!(bookId(sid) && sid.startsWith('SUP-'))) return fail(res, 400, 'Choose the supplier');
        const lines = goodsLines(req.body.lines);
        if (typeof lines === 'string') return fail(res, 400, lines);
        // AGAINST A PURCHASE ORDER (orderId), or not. With "purchases need an approved order" on, only the owner receives goods without one.
        const orderId = String(req.body.orderId || '');
        if (orderId && !poIdOk(orderId)) return fail(res, 404, 'Purchase order not found');
        if (!orderId && (await getStoreSettings()).approvals.purchaseOrders && deps.roleOf(req) !== 'OWNER') return fail(res, 400, 'Goods are received against an approved purchase order. Ask for one first.');
        const oRef = orderId ? db.doc(`store_purchase_orders/${orderId}`) : null, cRef = db.doc('store_counters/documents');
        const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const id = `PUR-${key.slice(0, 8).toUpperCase().padEnd(8, '0')}-${crypto.createHash('sha256').update(sid + key).digest('hex').slice(0, 8).toUpperCase()}`;
        const pRef = db.doc(`store_purchases/${id}`), sRef = db.doc(`store_suppliers/${sid}`);
        const refs = lines.map((l) => db.doc(`store_products/${l.productId}`));
        const out = await db.runTransaction(async (tx) => {
          const had = await tx.get(pRef), sup = await tx.get(sRef), order = oRef ? await tx.get(oRef) : null, counters = await tx.get(cRef);
          const snaps = [];
          for (const r of refs) snaps.push(await tx.get(r));
          if (had.exists) return '';   // this very entry, sent again
          if (!sup.exists) return 'Choose the supplier';
          if (snaps.some((s) => !s.exists)) return 'A product on the list no longer exists';
          if (oRef) {
            if (!order.exists) return 'Purchase order not found';
            const po = order.data();
            if (po.state !== 'APPROVED') return po.state === 'RECEIVED' ? 'The goods of this purchase order have already been received' : 'Only an approved purchase order can be received against';
            if (po.supplierId !== sid) return 'This purchase order is for another supplier';
            const ordered = (Array.isArray(po.lines) ? po.lines : []).map((l) => l.productId);
            if (lines.some((l) => !ordered.includes(l.productId))) return 'Something on the list was not on the purchase order';
          }
          const at = nowMs();
          lines.forEach((l, i) => { l.title = clip(snaps[i].data().title, 140); l.unit = snaps[i].data().unit || 'piece'; });
          // the goods-received note's number: one unbroken run, given with the purchase
          const grn = (Math.max(0, Math.floor(Number(counters.exists && counters.data().grn)) || 0)) + 1;
          tx.set(cRef, { grn }, { merge: true });
          if (oRef) tx.update(oRef, { state: 'RECEIVED', purchaseId: id, receivedAt: at, receivedBy: req.uid });
          logMoves(tx, lines, snaps, 'PURCHASED', 1, id, req.uid);
          snaps.forEach((s, i) => {
            const before = Math.max(0, Number(s.data().stock) || 0), old = Math.max(0, wholeKobo(s.data().costKobo) || 0), l = lines[i];
            tx.update(refs[i], { stock: before + l.qty, costKobo: before > 0 && old > 0 ? Math.round((before * old + l.qty * l.unitCostKobo) / (before + l.qty)) : l.unitCostKobo, updatedAt: at });
          });
          tx.set(pRef, { supplierId: sid, supplierName: sup.data().name || '', invoiceRef: clip(req.body.invoiceRef, 60), note: clip(req.body.note, 300), lines, grnNo: docNo('GRN', grn), orderId, orderNumber: oRef ? (order.data().number || '') : '',
            totalKobo: lines.reduce((s, l) => s + l.lineKobo, 0), paidKobo: 0, payments: [], at: dayOf(req.body.date), createdAt: at, byUid: req.uid });
          return '';
        });
        if (out) return fail(res, 400, out);
        forgetProducts();
        res.json({ id });
      } catch (e) { oops(res, 'admin purchase', e); }
    });
    // Money paid to a supplier for one purchase: { amountKobo, method, reference, note, key }. Never more than is owed on it.
    app.post('/api/admin/store/purchases/:id/pay', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!(bookId(req.params.id) && req.params.id.startsWith('PUR-'))) return fail(res, 404, 'Purchase not found');
        const amount = wholeKobo(req.body.amountKobo), how = handHow(req.body);
        if (!(amount > 0)) return fail(res, 400, 'Write how much was paid');
        if (typeof how === 'string') return fail(res, 400, how.replace('was received', 'was paid'));
        const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
        const ref = db.doc(`store_purchases/${req.params.id}`);
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          const p = snap.data(), pays = Array.isArray(p.payments) ? p.payments : [];
          if (pays.some((x) => x.key === key)) return '';
          const left = Math.max(0, (p.totalKobo || 0) - (p.paidKobo || 0));
          if (amount > left) return `Only ${naira(left)} is owed on this purchase`;
          tx.update(ref, { paidKobo: (p.paidKobo || 0) + amount, payments: pays.concat([{ amountKobo: amount, method: how.method, reference: how.reference, note: clip(req.body.note, 200), key, byUid: req.uid, at: nowMs() }]) });
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Purchase not found');
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin purchase pay', e); }
    });

    // ---- expenses, and money that is neither a sale nor an expense
    const moneyRoutes = (name, col, prefix, kinds) => {
      app.get(`/api/admin/store/${name}`, adminLimit, adminAuth, async (req, res) => {
        try {
          const rows = (await db.collection(col).orderBy('at', 'desc').limit(300).get()).docs.map((d) => Object.assign({ id: d.id }, d.data()));
          res.json({ [name]: rows.map((r) => ({ id: r.id, kind: r.kind || '', amountKobo: r.amountKobo || 0, feeKobo: r.feeKobo || 0, method: r.method || '', reference: r.reference || '', note: r.note || '', at: r.at || 0, voided: r.voided === true, state: r.state === 'PENDING' || r.state === 'REJECTED' ? r.state : 'APPROVED', voidReason: r.voidReason || '' })), kinds });
        } catch (e) { oops(res, 'admin ' + name, e); }
      });
      // { kind, amountKobo, method, reference, note, date, feeKobo (a Paystack settlement's charge), key }
      app.post(`/api/admin/store/${name}`, adminLimit, adminAuth, adminAudit, async (req, res) => {
        try {
          const kind = String(req.body.kind || ''), amount = wholeKobo(req.body.amountKobo), note = clip(req.body.note, 300);
          if (!kinds.includes(kind)) return fail(res, 400, 'Choose what kind of entry this is');
          if (!(amount > 0 && amount <= 100000000000)) return fail(res, 400, 'Write the amount');
          if (note.length < 3) return fail(res, 400, 'Write a note saying what it was for');
          // a movement between the till, the bank and Paystack has no "how": it says where the money went by its kind
          const moved = kind === 'BANK_DEPOSIT' || kind === 'PAYSTACK_SETTLEMENT';
          const how = moved ? { method: 'TRANSFER', reference: clip(req.body.reference, 60) } : handHow(req.body);
          if (typeof how === 'string') return fail(res, 400, how.replace('the payment was received', 'the money moved').replace('was received', 'moved'));
          const fee = kind === 'PAYSTACK_SETTLEMENT' && req.body.feeKobo !== undefined && req.body.feeKobo !== '' ? wholeKobo(req.body.feeKobo) : 0;
          if (!(fee >= 0 && fee <= amount)) return fail(res, 400, 'The charge is not an amount');
          if (await locked(dayOf(req.body.date))) return fail(res, 400, SHUT);
          // AN EXPENSE THAT WAITS FOR THE OWNER: with a limit set in the settings, one of that size or more, recorded by anyone but the
          // owner, is not in the accounts until the owner has approved it (POST /expenses/:id/decide)
          const limit = name === 'expenses' ? (await getStoreSettings()).approvals.expensesAboveKobo : null;
          const waits = limit !== null && amount >= limit && deps.roleOf(req) !== 'OWNER';
          const key = /^[0-9a-f]{8,32}$/.test(String(req.body.key || '')) ? String(req.body.key) : crypto.randomBytes(8).toString('hex');
          const id = `${prefix}-${key.slice(0, 8).toUpperCase().padEnd(8, '0')}-${crypto.createHash('sha256').update(prefix + key).digest('hex').slice(0, 8).toUpperCase()}`;
          const ref = db.doc(`${col}/${id}`);
          await db.runTransaction(async (tx) => {
            if ((await tx.get(ref)).exists) return;   // this very entry, sent again
            tx.set(ref, { kind, amountKobo: amount, feeKobo: fee, method: how.method, reference: how.reference, note, at: dayOf(req.body.date), createdAt: nowMs(), byUid: req.uid, voided: false, state: waits ? 'PENDING' : 'APPROVED' });
          });
          res.json({ id, state: waits ? 'PENDING' : 'APPROVED' });
        } catch (e) { oops(res, 'admin ' + name + ' add', e); }
      });
      // A mistake is not deleted: it is voided, with the reason, and stays on record: { note }.
      app.post(`/api/admin/store/${name}/:id/void`, adminLimit, adminAuth, adminAudit, async (req, res) => {
        try {
          if (!(bookId(req.params.id) && req.params.id.startsWith(prefix + '-'))) return fail(res, 404, 'Entry not found');
          const note = clip(req.body.note, 300);
          if (note.length < 3) return fail(res, 400, 'Say why this entry is being voided');
          const ref = db.doc(`${col}/${req.params.id}`);
          const had = await ref.get();
          if (!had.exists) return fail(res, 404, 'Entry not found');
          if (await locked(had.data().at || 0)) return fail(res, 400, SHUT);
          await ref.update({ voided: true, voidReason: note, voidedBy: req.uid, voidedAt: nowMs() });
          res.json({ ok: true });
        } catch (e) { oops(res, 'admin ' + name + ' void', e); }
      });
    };
    moneyRoutes('expenses', 'store_expenses', 'EXP', EXPENSE_KINDS);
    // The owner's answer to an expense that waits: { action: 'approve' | 'reject', note }. (Placed under no permission: the owner's alone.)
    app.post('/api/admin/store/expenses/:id/decide', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!(bookId(req.params.id) && req.params.id.startsWith('EXP-'))) return fail(res, 404, 'Entry not found');
        const action = String(req.body.action || ''), note = clip(req.body.note, 300);
        if (action !== 'approve' && action !== 'reject') return fail(res, 400, 'Choose to approve or to refuse');
        if (action === 'reject' && note.length < 3) return fail(res, 400, 'Say why');
        const ref = db.doc(`store_expenses/${req.params.id}`), to = action === 'approve' ? 'APPROVED' : 'REJECTED';
        const out = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return 'missing';
          if (snap.data().state === to) return '';
          if (snap.data().state !== 'PENDING') return 'This expense is not waiting for a decision';
          tx.update(ref, { state: to, decidedBy: req.uid, decidedAt: nowMs(), answer: note });
          return '';
        });
        if (out === 'missing') return fail(res, 404, 'Entry not found');
        if (out) return fail(res, 400, out);
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin expense decide', e); }
    });
    moneyRoutes('funds', 'store_funds', 'FND', FUND_KINDS);

    // ---- the bank account against the bank's own statement
    // BANK RECONCILIATION. Every movement the books show in the bank account (1010) - money in and
    // money out, from the journal - is listed, and each can be ticked as SEEN ON THE BANK'S STATEMENT.
    // Given the statement's closing balance, the page then shows whether the two agree, and what
    // makes the difference: what the books have that the bank has not shown yet, and anything the
    // bank shows that was never recorded here (which then has to be recorded - an expense, a
    // settlement, a deposit - never just ticked away).
    //   GET  /bank?to=YYYY-MM-DD       the movements up to that day (the last 800), newest first
    //   POST /bank/tick { key, seen }   tick or untick one
    // A tick is a note about a movement (store_bank_seen/<key>): it changes nothing in the accounts.
    const bankKey = (e, i) => crypto.createHash('sha256').update([e.ref, e.at, e.memo, i].join('|')).digest('hex').slice(0, 32);
    app.get('/api/admin/store/bank', adminLimit, adminAuth, async (req, res) => {
      try {
        const day = dayStart;
        const to = Number.isFinite(day(req.query.to)) ? day(req.query.to) + 86400000 : nowMs() + 1;
        const { entries } = await journal();
        const rows = [];
        // (a movement's key is made from what it is - its record, day and words - and its place among those that share all three)
        const seenCount = {};
        entries.filter((e) => e.at < to).forEach((e) => e.lines.forEach(([acc, dr, cr]) => {
          if (acc !== 1010) return;
          const same = [e.ref, e.at, e.memo].join('|'); seenCount[same] = (seenCount[same] || 0) + 1;
          rows.push({ key: bankKey(e, seenCount[same]), at: e.at, ref: e.ref || '', memo: e.memo || '', inKobo: dr, outKobo: cr });
        }));
        const ticks = new Set((await db.collection('store_bank_seen').limit(MOST).get()).docs.filter((d) => d.data().seen === true).map((d) => d.id));
        const all = rows.map((r) => Object.assign(r, { seen: ticks.has(r.key) }));
        const total = (list) => list.reduce((s, r) => s + r.inKobo - r.outKobo, 0);
        res.json({ bookKobo: total(all), seenKobo: total(all.filter((r) => r.seen)), notSeenInKobo: all.filter((r) => !r.seen).reduce((s, r) => s + r.inKobo, 0), notSeenOutKobo: all.filter((r) => !r.seen).reduce((s, r) => s + r.outKobo, 0),
          rows: all.sort((a, b) => b.at - a.at).slice(0, 800), count: all.length });
      } catch (e) { oops(res, 'admin bank', e); }
    });
    app.post('/api/admin/store/bank/tick', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const key = String(req.body.key || '');
        if (!/^[0-9a-f]{32}$/.test(key)) return fail(res, 400, 'Choose the movement');
        await db.doc(`store_bank_seen/${key}`).set({ seen: req.body.seen === true, byUid: req.uid, at: nowMs() });
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin bank tick', e); }
    });

    // ---- the accounts: ?from=YYYY-MM-DD&to=YYYY-MM-DD (to: the last day included). With none, this year to today.
    app.get('/api/admin/store/books', adminLimit, adminAuth, async (req, res) => {
      try {
        const day = dayStart;
        const now = nowMs(), yearStart = Date.UTC(new Date(now + LAGOS_MS).getUTCFullYear(), 0, 1) - LAGOS_MS;
        const from = Number.isFinite(day(req.query.from)) ? day(req.query.from) : yearStart;
        const to = Number.isFinite(day(req.query.to)) ? day(req.query.to) + 86400000 : now + 1;
        if (!(from < to)) return fail(res, 400, 'The first day must be before the last');
        const [a, settings, products] = await Promise.all([accounts(from, to), getStoreSettings(), db.collection('store_products').limit(MOST).get()]);
        // the stock as it is counted now, at cost - beside the "Stock of goods" account, which is worked out from what came in and went out
        let stockKobo = 0, noCost = 0;
        products.docs.forEach((d) => { const p = d.data(), s = Math.max(0, Number(p.stock) || 0), c = Math.max(0, wholeKobo(p.costKobo) || 0); if (s > 0 && !c) noCost += 1; stockKobo += s * c; });
        if (noCost) a.notes.push(`${noCost} product(s) in stock have no cost price: their stock is valued at nothing, and their sales show no cost. Give each its cost price.`);
        // PAYSTACK'S ACCOUNT here is what came in through Paystack less what was refunded, charged back and paid
        // out to the bank. It matches the balance Paystack shows only if every payout is recorded with its charge.
        const row = a.trial.find((x) => x.code === 1020), held = row ? row.debitKobo - row.creditKobo : 0;
        const lastPaid = (await db.collection('store_funds').orderBy('at', 'desc').limit(300).get()).docs.map((d) => d.data()).filter((f) => f.kind === 'PAYSTACK_SETTLEMENT' && !f.voided).map((f) => f.at || 0)[0] || 0;
        if (held > 0 && now - lastPaid > 7 * 86400000) a.notes.push(`These accounts show ${naira(held)} still held by Paystack, and no payout from Paystack has been recorded ${lastPaid ? 'for more than a week' : 'yet'}. Record each payout (Other money: "Paystack paid the bank") with its charge, so that this figure matches your Paystack balance.`);
        if (held < 0) a.notes.push(`The Paystack account is ${naira(-held)} below zero: more has been recorded as paid out, refunded or charged back than came in. Check the payouts recorded.`);
        a.paystack = { heldKobo: held, lastPayoutAt: lastPaid };
        a.closedMonths = [...(await closedMonths())].sort();
        res.json(Object.assign(a, { stockAtCostKobo: stockKobo, vat: { enabled: settings.tax.vatEnabled, bp: settings.tax.vatBp }, chart: Object.keys(ACCOUNTS).map((c) => ({ code: Number(c), name: ACCOUNTS[c][0], type: ACCOUNTS[c][1] })) }));
      } catch (e) { oops(res, 'admin books', e); }
    });
  }

  // ---- closing months (see "closing a month", above). Registered with the rest; reading: books.read; closing and opening: the owner's alone.
  function registerPeriods(app, { adminAuth, adminAudit, adminLimit, oops }) {
    const view = (id, p, fresh) => ({ month: id, closed: p.closed === true, closedAt: p.closedAt || 0, closedBy: p.closedBy || '', profitKobo: p.profitKobo || 0, debitsKobo: p.debitsKobo || 0, trial: Array.isArray(p.trial) ? p.trial : [],
      reopenedAt: p.reopenedAt || 0, reopenReason: p.reopenReason || '', history: Array.isArray(p.history) ? p.history : [],
      // what the month comes to worked out NOW, less what was kept when it was closed: 0 unless a record of that month has changed since
      driftKobo: fresh && p.closed === true ? fresh.reduce((n, x) => { const was = (Array.isArray(p.trial) ? p.trial : []).find((y) => y.code === x.code) || { debitKobo: 0, creditKobo: 0 }; return n + Math.abs((x.debitKobo - x.creditKobo) - (was.debitKobo - was.creditKobo)); },
        (Array.isArray(p.trial) ? p.trial : []).filter((y) => !fresh.some((x) => x.code === y.code)).reduce((n, y) => n + Math.abs(y.debitKobo - y.creditKobo), 0)) : 0 });
    app.get('/api/admin/store/periods', adminLimit, adminAuth, async (req, res) => {
      try {
        const docs = (await db.collection('store_periods').limit(400).get()).docs.sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 36), had = await journal(), out = [];
        for (const d of docs) { const [from, to] = monthRange(d.id); out.push(view(d.id, d.data(), d.data().closed === true ? (await accounts(from, to, had)).trial : null)); }
        res.json({ periods: out });
      } catch (e) { oops(res, 'admin periods', e); }
    });
    app.post('/api/admin/store/periods/:id/close', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const m = String(req.params.id || '');
        if (!MONTH.test(m)) return fail(res, 400, 'Name the month as 2026-12');
        const [from, to] = monthRange(m);
        if (to > nowMs()) return fail(res, 400, 'Only a month that has ended can be closed');
        const a = await accounts(from, to, await readJournal()), ref = db.doc(`store_periods/${m}`);
        if (!a.balanced) return fail(res, 400, 'The accounts do not balance: nothing is closed until they do');
        if (a.notes.some((n) => /do not include all/.test(n))) return fail(res, 400, 'The accounts are incomplete: nothing is closed until every record is read');
        const out = await db.runTransaction(async (tx) => {
          const s = await tx.get(ref), p = s.exists ? s.data() : {};
          if (p.closed === true) return 'This month is already closed';
          tx.set(ref, Object.assign({}, p, { closed: true, closedAt: nowMs(), closedBy: req.uid, trial: a.trial, profitKobo: a.profitAndLoss.netProfitKobo, debitsKobo: a.debitsKobo, creditsKobo: a.creditsKobo,
            history: (Array.isArray(p.history) ? p.history : []).concat([{ at: nowMs(), by: req.uid, what: 'CLOSED', why: clip(req.body.note, 200) }]).slice(-40) }));
          return '';
        });
        if (out) return fail(res, 400, out);
        closedSeen = null;
        res.json({ period: view(m, (await ref.get()).data(), a.trial) });
      } catch (e) { oops(res, 'admin period close', e); }
    });
    // Opening a closed month again: { note } - why. What was kept at its close stays in its history's count; it is closed afresh when the correction is in.
    app.post('/api/admin/store/periods/:id/reopen', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        const m = String(req.params.id || ''), why = clip(req.body.note, 200);
        if (!MONTH.test(m)) return fail(res, 400, 'Name the month as 2026-12');
        if (why.length < 5) return fail(res, 400, 'Say why the month is being opened again');
        const ref = db.doc(`store_periods/${m}`);
        const out = await db.runTransaction(async (tx) => {
          const s = await tx.get(ref);
          if (!s.exists || s.data().closed !== true) return 'This month is not closed';
          const p = s.data();
          tx.set(ref, Object.assign({}, p, { closed: false, reopenedAt: nowMs(), reopenedBy: req.uid, reopenReason: why,
            history: (Array.isArray(p.history) ? p.history : []).concat([{ at: nowMs(), by: req.uid, what: 'REOPENED', why, profitKobo: p.profitKobo || 0 }]).slice(-40) }));
          return '';
        });
        if (out) return fail(res, 400, out);
        closedSeen = null;
        res.json({ ok: true });
      } catch (e) { oops(res, 'admin period reopen', e); }
    });
  }

  return { register, registerPeriods, locked, accounts, journal, _: { ACCOUNTS, EXPENSE_KINDS, FUND_KINDS } };
}

module.exports = { createBooks, ACCOUNTS, EXPENSE_KINDS, FUND_KINDS };
