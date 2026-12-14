'use strict';
// CUSTOMER SERVICE for the company's shop (store.js): complaints, reports of an order gone wrong,
// and writing to the company's support - ONE thing, kept in one place.
//
// A buyer opens a TICKET: about an order or not, of one of the kinds below. It has a number from an
// unbroken run (TKT-000001...), a state, a priority, and a conversation: what the buyer and the
// company's people write to each other, with pictures. "Write to support" in the app opens a ticket
// like any other; a REPORT OF AN ORDER (not delivered, wrong, damaged, short, not as shown) is a
// ticket of kind DISPUTE, which must name the order and cannot be settled without saying how.
//
//   store_tickets/<TKT-000001>            the ticket (see ticketView)
//   store_ticket_messages/<ticket>-<...>  what was written in it, one document each
//
// Both are the server's alone (firestore.rules lets nobody read or write them): a buyer is given
// only their own, a member of staff only if their role holds 'support.read' / 'support' (store.js,
// the gate). Nothing here deletes a ticket or a message - there is no route that could.
//
// NOT REAL-TIME, and not pretending to be: the app asks for a conversation when it is opened and
// again every few seconds while it is on screen; a reply is also pushed to the buyer's phone.
//
// Nothing here moves money or promises any. A refund is given only through a return (store.js,
// "goods returned") or a cancelled order; what a ticket records is what was decided, and why.

const CATEGORIES = ['PAYMENT', 'NOT_RECEIVED', 'WRONG_PRODUCT', 'DAMAGED', 'MISSING_ITEMS', 'NOT_AS_DESCRIBED', 'DELIVERY', 'REFUND', 'RETURN', 'ACCOUNT', 'OTHER'];
const DISPUTABLE = ['NOT_RECEIVED', 'WRONG_PRODUCT', 'DAMAGED', 'MISSING_ITEMS', 'NOT_AS_DESCRIBED'];
const TICKET_STATES = ['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_CUSTOMER', 'WAITING_FOR_ADMIN', 'RESOLVED', 'CLOSED'];
const DONE = ['RESOLVED', 'CLOSED'];
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
// how a report of an order ended (the company's decision; nothing is done by choosing one)
const OUTCOMES = ['REFUND', 'REPLACEMENT', 'RETURN', 'NO_ACTION', 'OTHER'];
// (the words of a ticket's own history: the company's record, kept in English)
const HISTORY = { opened: 'Opened by the buyer', reported: 'Order reported by the buyer', again: 'Opened again by the buyer' };
const MAX_OPEN = 5, MAX_MESSAGES = 400, PAGE = 30;

function createCare(deps) {
  const { db, crypto, nowMs, clip, fail, log, idOk, tell, tellStaff, uploadImage, r2Config, listInOrder } = deps;
  const ticketOk = (id) => typeof id === 'string' && /^TKT-\d{6,9}$/.test(id);
  const short = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 20);
  // pictures: only ones this server stored for support (never an address someone typed)
  const filesOf = (list) => {
    const cfg = r2Config(), base = cfg && cfg.publicUrl ? cfg.publicUrl + '/store/support/' : null;
    return [...new Set((Array.isArray(list) ? list : []).filter((u) => typeof u === 'string' && base && u.startsWith(base) && /^[A-Za-z0-9._/-]+$/.test(u.slice(base.length))))].slice(0, 3);
  };
  const note = (t, by, what) => (Array.isArray(t.history) ? t.history : []).concat([{ at: nowMs(), by: by || '', what: clip(what, 160) }]).slice(-60);
  // What a buyer is shown of their ticket: nothing of who in the company holds it, its priority, or its notes.
  const forBuyer = (id, t) => ({
    id, kind: t.kind === 'DISPUTE' ? 'DISPUTE' : 'COMPLAINT', category: CATEGORIES.includes(t.category) ? t.category : 'OTHER', subject: t.subject || '', orderId: t.orderId || '',
    status: TICKET_STATES.includes(t.status) ? t.status : 'OPEN', createdAt: t.createdAt || 0, updatedAt: t.updatedAt || 0, lastMessageAt: t.lastMessageAt || 0, last: t.last || '',
    unread: t.buyerUnread || 0, resolution: t.resolution || '', outcome: t.outcome || '', resolvedAt: t.resolvedAt || 0,
  });
  const forStaff = (id, t) => Object.assign(forBuyer(id, t), {
    buyerId: t.buyerId || '', buyerName: t.buyerName || '', shopName: t.shopName || '', buyerPhone: t.buyerPhone || '', priority: PRIORITIES.includes(t.priority) ? t.priority : 'NORMAL',
    assignedTo: t.assignedTo || '', assignedName: t.assignedName || '', unread: t.staffUnread || 0, lastFrom: t.lastFrom || 'BUYER', messageCount: t.messageCount || 0,
    history: Array.isArray(t.history) ? t.history : [], resolvedBy: t.resolvedBy || '',
  });
  // (a buyer is not told which member of staff wrote: the company answers as one)
  const messageView = (id, m, buyer) => ({ id, from: m.from || 'BUYER', by: buyer ? '' : (m.byName || ''), text: m.text || '', files: Array.isArray(m.files) ? m.files : [], at: m.at || 0, read: (m.readAt || 0) > 0 });
  const messagesOf = async (id) => (await listInOrder('store_ticket_messages', 'ticketId', id, 'at', 'asc', MAX_MESSAGES + 50, MAX_MESSAGES + 50));
  // what was written is marked read by the other side when they open the conversation
  async function markRead(id, docs, from, field) {
    const tRef = db.doc(`store_tickets/${id}`);
    for (const d of docs) if (d.data().from === from && !(d.data().readAt > 0)) await db.doc(`store_ticket_messages/${d.id}`).update({ readAt: nowMs() });
    await tRef.update({ [field]: 0 });
  }
  const staffName = async (req) => {
    if (req.isAdmin === true) return 'Admin';
    const s = await db.doc(`store_staff/${req.uid}`).get();
    return (s.exists && clip(s.data().name, 60)) || 'Staff';
  };

  function registerBuyers(app, mw) {
    const { auth, readLimit, payLimit, rawImage } = mw;
    const oops = (res, where, e) => { log.error('store care:', where, e && e.message); fail(res, 500, 'Something went wrong. Please try again.'); };
    const mine = async (req) => {
      if (!ticketOk(req.params.id)) return null;
      const snap = await db.doc(`store_tickets/${req.params.id}`).get();
      return snap.exists && snap.data().buyerId === req.uid ? snap : null;   // someone else's ticket is, to me, no ticket
    };
    // ---- care: for buyers
    // A picture to go with a complaint or a message (at most three with each).
    app.post('/api/store/support-file', payLimit, auth, rawImage, async (req, res) => {
      try {
        const r = await uploadImage(req.body, 'support');
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'file', e); }
    });
    // Opens a ticket: { category, subject, text, orderId, dispute, files, key }.
    //   dispute: true - a report of an order gone wrong: needs the order, and one of the kinds that an order can go wrong in.
    //   key: a name the app made up for this attempt - sent twice (a tap repeated, a retry), it opens one ticket.
    app.post('/api/store/tickets', payLimit, auth, async (req, res) => {
      try {
        const category = String(req.body.category || ''), subject = clip(req.body.subject, 120), text = clip(req.body.text, 2000);
        const dispute = req.body.dispute === true, orderId = String(req.body.orderId || ''), key = clip(req.body.key, 40);
        if (!CATEGORIES.includes(category)) return fail(res, 400, 'Choose what the complaint is about');
        if (dispute && !DISPUTABLE.includes(category)) return fail(res, 400, 'Choose what is wrong with the order');
        if (dispute && !orderId) return fail(res, 400, 'Choose the order you are reporting');
        if (subject.length < 3) return fail(res, 400, 'Write a short subject');
        if (text.length < 10) return fail(res, 400, 'Describe the problem in a few words');
        let o = null;
        if (orderId) {
          const snap = idOk(orderId) ? await db.doc(`store_orders/${orderId}`).get() : null;
          if (!snap || !snap.exists || snap.data().buyerId !== req.uid) return fail(res, 404, 'Order not found');
          o = snap.data();
        }
        if (dispute && ['AWAITING_PAYMENT', 'CANCELLED', 'EXPIRED'].includes(o.status)) return fail(res, 400, 'Only an order that was paid for can be reported');
        const had = await listInOrder('store_tickets', 'buyerId', req.uid, 'createdAt', 'desc', 60, 200);
        const again = key ? had.find((d) => d.data().key === key) : null;
        if (again) return res.json({ ticket: forBuyer(again.id, again.data()) });   // said twice
        const open = had.filter((d) => !DONE.includes(d.data().status));
        if (dispute && open.some((d) => d.data().kind === 'DISPUTE' && d.data().orderId === orderId)) return fail(res, 400, 'You have already reported this order. Open that report to add to it.');
        if (open.length >= MAX_OPEN) return fail(res, 400, 'You have several complaints still open. Write in one of them, or wait for an answer.');
        const b = await db.doc(`store_buyers/${req.uid}`).get(), who = b.exists ? b.data() : {};
        const files = filesOf(req.body.files), at = nowMs(), cRef = db.doc('store_counters/documents');
        let id = '';
        await db.runTransaction(async (tx) => {
          const c = await tx.get(cRef), n = ((c.exists && Number(c.data().ticket)) || 0) + 1;
          id = `TKT-${String(n).padStart(6, '0')}`;
          tx.set(cRef, Object.assign({}, c.exists ? c.data() : {}, { ticket: n }));
          tx.set(db.doc(`store_tickets/${id}`), { number: n, key, buyerId: req.uid, buyerName: clip((o && o.buyerName) || who.name, 80), shopName: clip((o && o.shopName) || who.shopName, 80), buyerPhone: clip((o && o.buyerPhone) || who.phone, 20),
            kind: dispute ? 'DISPUTE' : 'COMPLAINT', category, subject, orderId, priority: dispute ? 'HIGH' : 'NORMAL', status: 'OPEN', assignedTo: '', assignedName: '',
            createdAt: at, updatedAt: at, lastMessageAt: at, lastFrom: 'BUYER', last: clip(text, 120), buyerUnread: 0, staffUnread: 1, messageCount: 1, resolution: '', outcome: '',
            history: [{ at, by: '', what: dispute ? HISTORY.reported : HISTORY.opened }] });
          tx.set(db.doc(`store_ticket_messages/${id}-0`), { ticketId: id, buyerId: req.uid, from: 'BUYER', byUid: req.uid, byName: '', text, files, at, readAt: 0 });
        });
        if (dispute) await db.doc(`store_orders/${orderId}`).update({ disputeId: id, disputeOpen: true, updatedAt: nowMs() });
        await tell(req.uid, 'TICKET_OPENED', { ref: id }, orderId, id);
        await tellStaff('NEW_TICKET', { ref: id, who: clip((o && o.shopName) || who.shopName || (o && o.buyerName) || who.name || '', 60) });
        res.json({ ticket: forBuyer(id, (await db.doc(`store_tickets/${id}`).get()).data()) });
      } catch (e) { oops(res, 'open', e); }
    });
    // One's own tickets, newest first, and how many answers are unread in all.
    app.get('/api/store/tickets', readLimit, auth, async (req, res) => {
      try {
        const list = (await listInOrder('store_tickets', 'buyerId', req.uid, 'createdAt', 'desc', 60, 200)).map((d) => forBuyer(d.id, d.data()));
        res.json({ tickets: list, unread: list.reduce((n, t) => n + t.unread, 0) });
      } catch (e) { oops(res, 'list', e); }
    });
    // One of them, with its conversation. Opening it is reading it.
    app.get('/api/store/tickets/:id', readLimit, auth, async (req, res) => {
      try {
        const snap = await mine(req);
        if (!snap) return fail(res, 404, 'Complaint not found');
        const docs = await messagesOf(snap.id);
        const out = { ticket: Object.assign(forBuyer(snap.id, snap.data()), { unread: 0 }), messages: docs.map((d) => messageView(d.id, d.data(), true)) };
        if ((snap.data().buyerUnread || 0) > 0) await markRead(snap.id, docs, 'STAFF', 'buyerUnread');
        res.json(out);
      } catch (e) { oops(res, 'read', e); }
    });
    // Writes in it: { text, files, key }. A ticket that was settled opens again; one that was closed does not.
    app.post('/api/store/tickets/:id/messages', payLimit, auth, async (req, res) => {
      try {
        const first = await mine(req);
        if (!first) return fail(res, 404, 'Complaint not found');
        const text = clip(req.body.text, 2000), files = filesOf(req.body.files), key = clip(req.body.key, 40);
        if (!text && !files.length) return fail(res, 400, 'Write a message');
        const id = first.id, tRef = db.doc(`store_tickets/${id}`);
        const mRef = db.doc(`store_ticket_messages/${id}-${key ? 'K' + short(key) : nowMs().toString(36) + crypto.randomBytes(5).toString('hex')}`);
        const out = await db.runTransaction(async (tx) => {
          const ts = await tx.get(tRef), ms = await tx.get(mRef);
          const t = ts.data();
          if (ms.exists) return '';   // said twice
          if (t.status === 'CLOSED') return 'This complaint is closed. Open a new one if you still need help.';
          if ((t.messageCount || 0) >= MAX_MESSAGES) return 'This conversation is full. Open a new complaint.';
          const back = t.status === 'RESOLVED';
          tx.set(mRef, { ticketId: id, buyerId: req.uid, from: 'BUYER', byUid: req.uid, byName: '', text, files, at: nowMs(), readAt: 0 });
          tx.update(tRef, Object.assign({ status: 'WAITING_FOR_ADMIN', updatedAt: nowMs(), lastMessageAt: nowMs(), lastFrom: 'BUYER', last: clip(text || 'Picture', 120), staffUnread: (t.staffUnread || 0) + 1, messageCount: (t.messageCount || 0) + 1 },
            back ? { history: note(t, '', HISTORY.again) } : {}));
          return 'sent';
        });
        if (out && out !== 'sent') return fail(res, 400, out);
        if (out === 'sent') {
          const t = (await tRef.get()).data();
          if (t.kind === 'DISPUTE' && t.orderId) await db.doc(`store_orders/${t.orderId}`).update({ disputeOpen: true, updatedAt: nowMs() });
          await tellStaff('NEW_MESSAGE', { ref: id });
        }
        res.json({ ok: true });
      } catch (e) { oops(res, 'write', e); }
    });
    // ---- care: for the company
  }

  function registerCompany(app, mw) {
    const { adminAuth, adminAudit, adminLimit, rawImage } = mw;
    const oops = (res, where, e) => { log.error('store care:', where, e && e.message); fail(res, 500, 'Something went wrong. Please try again.'); };
    const fold = (s) => String(s || '').toLowerCase();
    const dayStart = (s, end) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - 3600000 + (end ? 86400000 : 0) : 0; };   // (the company's day: Lagos, an hour ahead of UTC)
    const recent = async () => (await db.collection('store_tickets').orderBy('createdAt', 'desc').limit(600).get()).docs;

    // What waits for customer service right now, as numbers.
    app.get('/api/admin/store/care', adminLimit, adminAuth, async (req, res) => {
      try {
        const tickets = (await recent()).map((d) => d.data()), open = tickets.filter((t) => !DONE.includes(t.status));
        const returns = (await db.collection('store_returns').orderBy('createdAt', 'desc').limit(300).get()).docs.map((d) => d.data());
        const due = returns.filter((r) => r.status === 'REFUNDING' || r.status === 'REFUND_DUE');
        const late = open.filter((t) => t.kind === 'DISPUTE' || t.category === 'NOT_RECEIVED' || t.category === 'DELIVERY');
        res.json({
          returnsToAnswer: returns.filter((r) => r.status === 'REQUESTED').length, returnsAwaitingGoods: returns.filter((r) => r.status === 'APPROVED').length,
          refundsPending: due.length, refundsPendingKobo: due.reduce((n, r) => n + (r.status === 'REFUND_DUE' ? (r.handKobo || 0) : (r.refundKobo || 0)), 0),
          ticketsOpen: open.length, unanswered: open.filter((t) => t.lastFrom === 'BUYER').length, disputesOpen: open.filter((t) => t.kind === 'DISPUTE').length,
          deliveryIssues: new Set(late.map((t) => t.orderId || t.buyerId)).size, mine: open.filter((t) => t.assignedTo === req.uid).length,
          resolved30: tickets.filter((t) => DONE.includes(t.status) && (t.resolvedAt || t.updatedAt || 0) > nowMs() - 30 * 86400000).length,
        });
      } catch (e) { oops(res, 'overview', e); }
    });
    // The tickets: ?status= (not given: those not yet settled; ALL; or one state) &kind= &category= &priority=
    // &mine=1 &q= (number, subject, name, phone, order) &from= &to= (days) &page=. Thirty to a page,
    // from the newest six hundred.
    app.get('/api/admin/store/tickets', adminLimit, adminAuth, async (req, res) => {
      try {
        const q = req.query || {}, want = String(q.status || ''), words = fold(clip(q.q, 80)).split(/\s+/).filter(Boolean);
        const from = dayStart(q.from), to = dayStart(q.to, true), page = Math.max(0, Math.min(50, parseInt(q.page, 10) || 0));
        const all = (await recent()).map((d) => forStaff(d.id, d.data())).filter((t) => {
          if (want === 'ALL') { /* every one */ } else if (TICKET_STATES.includes(want)) { if (t.status !== want) return false; } else if (DONE.includes(t.status)) return false;
          if (q.kind && t.kind !== q.kind) return false;
          if (q.category && t.category !== q.category) return false;
          if (q.priority && t.priority !== q.priority) return false;
          if (q.mine === '1' && t.assignedTo !== req.uid) return false;
          if (q.buyer && t.buyerId !== q.buyer) return false;
          if (from && t.createdAt < from) return false;
          if (to && t.createdAt >= to) return false;
          const hay = fold([t.id, t.subject, t.shopName, t.buyerName, t.buyerPhone, t.orderId].join(' '));
          return words.every((w) => hay.includes(w));
        });
        // those waiting for the company first, then the newest
        all.sort((a, b) => (Number(b.lastFrom === 'BUYER' && !DONE.includes(b.status)) - Number(a.lastFrom === 'BUYER' && !DONE.includes(a.status))) || (b.lastMessageAt - a.lastMessageAt));
        res.json({ tickets: all.slice(page * PAGE, page * PAGE + PAGE).map((t) => Object.assign({}, t, { history: undefined })), total: all.length, page, more: all.length > (page + 1) * PAGE });
      } catch (e) { oops(res, 'tickets', e); }
    });
    // One ticket in full: its conversation and everything that was done to it. Opening it is reading it.
    app.get('/api/admin/store/tickets/:id', adminLimit, adminAuth, async (req, res) => {
      try {
        if (!ticketOk(req.params.id)) return fail(res, 404, 'Ticket not found');
        const snap = await db.doc(`store_tickets/${req.params.id}`).get();
        if (!snap.exists) return fail(res, 404, 'Ticket not found');
        const docs = await messagesOf(snap.id);
        const staff = (await db.collection('store_staff').limit(100).get()).docs.filter((d) => d.data().active !== false).map((d) => ({ uid: d.id, name: d.data().name || '', role: d.data().role || '' }));
        const out = { ticket: Object.assign(forStaff(snap.id, snap.data()), { unread: 0 }), messages: docs.map((d) => messageView(d.id, d.data(), false)), staff };
        if ((snap.data().staffUnread || 0) > 0) await markRead(snap.id, docs, 'BUYER', 'staffUnread');
        res.json(out);
      } catch (e) { oops(res, 'ticket', e); }
    });
    app.post('/api/admin/store/tickets-file', adminLimit, adminAuth, adminAudit, rawImage, async (req, res) => {
      try {
        const r = await uploadImage(req.body, 'support');
        if (r.error) return fail(res, r.status, r.error);
        res.json({ url: r.url });
      } catch (e) { oops(res, 'staff file', e); }
    });
    // The company answers: { text, files, key }. The ticket then waits for the buyer; whoever answers
    // a ticket nobody holds, holds it.
    app.post('/api/admin/store/tickets/:id/reply', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!ticketOk(req.params.id)) return fail(res, 404, 'Ticket not found');
        const text = clip(req.body.text, 2000), files = filesOf(req.body.files), key = clip(req.body.key, 40);
        if (!text && !files.length) return fail(res, 400, 'Write an answer');
        const id = req.params.id, tRef = db.doc(`store_tickets/${id}`), name = await staffName(req);
        const mRef = db.doc(`store_ticket_messages/${id}-${key ? 'S' + short(key) : nowMs().toString(36) + crypto.randomBytes(5).toString('hex')}`);
        let buyerId = '', orderId = '';
        const out = await db.runTransaction(async (tx) => {
          const ts = await tx.get(tRef), ms = await tx.get(mRef);
          if (!ts.exists) return 'missing';
          const t = ts.data();
          buyerId = t.buyerId || ''; orderId = t.orderId || '';
          if (ms.exists) return '';   // said twice
          if (DONE.includes(t.status)) return 'Open the ticket again before writing in it';
          if ((t.messageCount || 0) >= MAX_MESSAGES) return 'This conversation is full';
          tx.set(mRef, { ticketId: id, buyerId, from: 'STAFF', byUid: req.uid, byName: name, text, files, at: nowMs(), readAt: 0 });
          tx.update(tRef, Object.assign({ status: 'WAITING_FOR_CUSTOMER', updatedAt: nowMs(), lastMessageAt: nowMs(), lastFrom: 'STAFF', last: clip(text || 'Picture', 120), buyerUnread: (t.buyerUnread || 0) + 1, messageCount: (t.messageCount || 0) + 1 },
            t.assignedTo ? {} : { assignedTo: req.uid, assignedName: name, history: note(t, req.uid, `Taken by ${name}`) }));
          return 'sent';
        });
        if (out === 'missing') return fail(res, 404, 'Ticket not found');
        if (out && out !== 'sent') return fail(res, 400, out);
        if (out === 'sent') await tell(buyerId, 'SUPPORT_REPLY', { ref: id }, orderId, mRef.id);
        res.json({ ok: true });
      } catch (e) { oops(res, 'reply', e); }
    });
    // Everything else done to a ticket: { priority, assignTo, status, resolution, outcome }.
    //   assignTo: a member of staff's uid, 'me', or '' (nobody).
    //   status: UNDER_REVIEW (also: open again one that was settled or closed), WAITING_FOR_CUSTOMER,
    //     RESOLVED (says how, in words the buyer reads; a report of an order also says what was decided), CLOSED.
    app.post('/api/admin/store/tickets/:id/update', adminLimit, adminAuth, adminAudit, async (req, res) => {
      try {
        if (!ticketOk(req.params.id)) return fail(res, 404, 'Ticket not found');
        const b = req.body || {}, id = req.params.id, tRef = db.doc(`store_tickets/${id}`), name = await staffName(req);
        const to = b.status === undefined ? '' : String(b.status), resolution = clip(b.resolution, 600), outcome = String(b.outcome || '');
        if (b.priority !== undefined && !PRIORITIES.includes(b.priority)) return fail(res, 400, 'Choose a priority');
        if (to && !['UNDER_REVIEW', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED'].includes(to)) return fail(res, 400, 'A ticket cannot be put in that state from here');
        let holder = null;
        if (b.assignTo !== undefined) {
          const uid = b.assignTo === 'me' ? req.uid : String(b.assignTo || '');
          if (!uid) holder = { uid: '', name: '' };
          else if (uid === req.uid) holder = { uid, name };
          else {
            const s = idOk(uid) ? await db.doc(`store_staff/${uid}`).get() : null;
            if (!s || !s.exists || s.data().active === false) return fail(res, 400, 'Choose a member of staff who is active');
            holder = { uid, name: clip(s.data().name, 60) || 'Staff' };
          }
        }
        let told = '', buyerId = '', orderId = '', kind = '';
        const out = await db.runTransaction(async (tx) => {
          told = '';
          const ts = await tx.get(tRef);
          if (!ts.exists) return 'missing';
          const t = ts.data(), change = { updatedAt: nowMs() };
          buyerId = t.buyerId || ''; orderId = t.orderId || ''; kind = t.kind || '';
          let history = Array.isArray(t.history) ? t.history : [];
          const wrote = (what) => { history = note({ history }, req.uid, what); };
          if (b.priority !== undefined && b.priority !== t.priority) { change.priority = b.priority; wrote(`Priority: ${b.priority} (${name})`); }
          if (holder && holder.uid !== (t.assignedTo || '')) { change.assignedTo = holder.uid; change.assignedName = holder.name; wrote(holder.uid ? `Given to ${holder.name} by ${name}` : `Taken from ${t.assignedName || 'its holder'} by ${name}`); }
          if (to && to !== t.status) {
            const again = DONE.includes(t.status) && to === 'UNDER_REVIEW';
            if (DONE.includes(t.status) && !again && !(t.status === 'RESOLVED' && to === 'CLOSED')) return 'Open the ticket again first';
            if (to === 'RESOLVED' || (to === 'CLOSED' && t.status !== 'RESOLVED')) {
              if (resolution.length < 5) return 'Write how the complaint was settled: the buyer reads it';
              if (t.kind === 'DISPUTE' && !OUTCOMES.includes(outcome)) return 'Choose what was decided about the order';
              Object.assign(change, { resolution, outcome: t.kind === 'DISPUTE' ? outcome : '', resolvedAt: nowMs(), resolvedBy: req.uid });
              tx.set(db.doc(`store_ticket_messages/${id}-R${nowMs().toString(36)}`), { ticketId: id, buyerId, from: 'SYSTEM', byUid: req.uid, byName: name, text: resolution, files: [], at: nowMs(), readAt: 0 });
              Object.assign(change, { buyerUnread: (t.buyerUnread || 0) + 1, messageCount: (t.messageCount || 0) + 1, lastMessageAt: nowMs(), lastFrom: 'STAFF', last: clip(resolution, 120) });
              told = 'TICKET_RESOLVED';
            }
            if (to === 'CLOSED') change.closedAt = nowMs();
            change.status = to;
            wrote(again ? `Opened again by ${name}` : `${to === 'RESOLVED' ? 'Settled' : to === 'CLOSED' ? 'Closed' : to === 'UNDER_REVIEW' ? 'Being looked into' : 'Waiting for the buyer'} (${name})`);
          }
          if (Object.keys(change).length === 1) return '';   // nothing was different
          change.history = history;
          tx.update(tRef, change);
          return change.status || 'saved';
        });
        if (out === 'missing') return fail(res, 404, 'Ticket not found');
        if (out && !TICKET_STATES.includes(out) && out !== 'saved') return fail(res, 400, out);
        if (kind === 'DISPUTE' && orderId && TICKET_STATES.includes(out)) await db.doc(`store_orders/${orderId}`).update({ disputeOpen: !DONE.includes(out), updatedAt: nowMs() });
        if (told) await tell(buyerId, told, { ref: id }, orderId, `${id}|${told}|${nowMs()}`);
        res.json({ ticket: forStaff(id, (await tRef.get()).data()) });
      } catch (e) { oops(res, 'update', e); }
    });
    // Everything the shop knows of one buyer, for whoever is answering them: who they are, their
    // newest orders, returns and tickets.
    app.get('/api/admin/store/customers/:id/history', adminLimit, adminAuth, async (req, res) => {
      try {
        const uid = req.params.id;
        if (!idOk(uid)) return fail(res, 404, 'Buyer not found');
        const b = await db.doc(`store_buyers/${uid}`).get(), who = b.exists ? b.data() : {};
        const orders = await listInOrder('store_orders', 'buyerId', uid, 'createdAt', 'desc', 20, 200);
        const returns = await listInOrder('store_returns', 'buyerId', uid, 'createdAt', 'desc', 20, 200);
        const tickets = await listInOrder('store_tickets', 'buyerId', uid, 'createdAt', 'desc', 20, 200);
        res.json({
          buyer: { uid, name: who.name || '', shopName: who.shopName || '', phone: who.phone || '', market: who.market || '', state: who.state || '' },
          orders: orders.map((d) => ({ id: d.id, status: d.data().status || '', totalKobo: d.data().totalKobo || 0, createdAt: d.data().createdAt || 0, pay: d.data().pay === 'CREDIT' ? 'CREDIT' : 'PAYSTACK' })),
          returns: returns.map((d) => ({ id: d.id, orderId: d.data().orderId || '', status: d.data().status || '', refundKobo: d.data().refundKobo || 0, createdAt: d.data().createdAt || 0 })),
          tickets: tickets.map((d) => Object.assign(forStaff(d.id, d.data()), { history: undefined })),
        });
      } catch (e) { oops(res, 'customer', e); }
    });
  }

  return { registerBuyers, registerCompany };
}

module.exports = { createCare, CATEGORIES, DISPUTABLE, TICKET_STATES, PRIORITIES, OUTCOMES };
