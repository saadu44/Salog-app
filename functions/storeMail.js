'use strict';
// A PAPER SENT BY E-MAIL. The shop sends an invoice, a sales receipt or a credit note to an address the company
// types on its admin page; the message carries the paper itself, set out in the message, and the address of the
// page where it can be checked.
//
// OFF UNTIL THE COMPANY SETS IT UP. Sending needs an account with an e-mail service (Brevo: its "transactional
// e-mail" API). Two variables in the server's environment switch it on - nothing else, anywhere:
//   BREVO_API_KEY     the account's API key. A secret: it lives only in the Render environment; it is never read
//                     from, written to or shown by an admin page, and never touches Firestore or git.
//   STORE_MAIL_FROM   the address the papers come from (one the service has verified as the company's own).
// Without both, createMailer answers null and the shop says "e-mail is not set up": nothing is sent, nothing queued.
const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function createMailer({ fetch: fetchFn, key, from, fromName, log }) {
  const apiKey = String(key || '').trim(), sender = String(from || '').trim();
  if (!apiKey || !ADDRESS.test(sender) || typeof fetchFn !== 'function') return null;
  // One message to one address. Answers { ok } - or { ok: false, why } with the service's own answer, kept short.
  return async function send({ to, subject, html, text, name }) {
    if (!ADDRESS.test(String(to || ''))) return { ok: false, why: 'not an address' };
    try {
      const got = await fetchFn('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { name: String(name || fromName || 'Salog Store').slice(0, 70), email: sender }, to: [{ email: String(to) }], subject: String(subject || '').slice(0, 200), htmlContent: String(html || ''), textContent: String(text || '') }),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
      });
      if (got.ok) return { ok: true };
      const said = await got.text().catch(() => '');
      if (log) log.error('store mail: refused', got.status, String(said).slice(0, 200));
      return { ok: false, why: `the e-mail service answered ${got.status}` };
    } catch (e) {
      if (log) log.error('store mail: failed', e && e.message);
      return { ok: false, why: 'the e-mail service could not be reached' };
    }
  };
}

// The message for one paper (`v`: what invoiceOf or noteOf says). Everything in it is escaped: a customer's name
// or a product's title is text here, never markup. Set out with tables and inline styles, as e-mail programs need.
function paperMail(v, { naira, day }) {
  const note = v.kind === 'CREDIT_NOTE';
  const company = v.seller.legalName || v.seller.name || 'Salog Store';
  const what = note ? 'Credit note' : (v.title === 'SALES RECEIPT' ? 'Sales receipt' : 'Invoice');
  const subject = `${what} ${v.number} from ${company}`;
  const cell = 'padding:8px 6px;border-bottom:1px solid #e5e7eb;font-size:14px';
  const right = cell + ';text-align:right;white-space:nowrap';
  const rows = v.lines.map((l) => `<tr><td style="${cell}">${esc(l.title)}<br><span style="color:#657786;font-size:12px">${esc(l.qty)} × ${esc(naira(l.unitPriceKobo))}</span></td><td style="${right}">${esc(naira(l.lineKobo))}</td></tr>`).join('');
  const sum = (k, val, strong) => `<tr><td style="padding:4px 6px;font-size:14px;color:${strong ? '#14171a' : '#657786'};${strong ? 'font-weight:700;' : ''}">${esc(k)}</td><td style="padding:4px 6px;font-size:14px;text-align:right;white-space:nowrap;${strong ? 'font-weight:700;' : ''}">${esc(val)}</td></tr>`;
  const sums = [];
  if (note) {
    const L = Array.isArray(v.sumLabels) && v.sumLabels.length === 3 ? v.sumLabels : ['Goods returned', 'Deduction', 'Delivery fee returned'];
    sums.push(sum(L[0], naira(v.subtotalKobo)));
    if (v.discountKobo > 0) sums.push(sum(L[1], '−' + naira(v.discountKobo)));
    if (v.deliveryKobo > 0) sums.push(sum(L[2], naira(v.deliveryKobo)));
    sums.push(sum('Total credit', naira(v.totalKobo), true));
    (v.settled || []).forEach((r) => sums.push(sum(r.label, naira(r.amountKobo))));
  } else {
    sums.push(sum('Subtotal', naira(v.subtotalKobo)));
    if (v.discountKobo > 0) sums.push(sum('Discount', '−' + naira(v.discountKobo)));
    if (v.deliveryMethod !== 'COUNTER') sums.push(sum('Delivery', v.deliveryKobo ? naira(v.deliveryKobo) : 'Free'));
    sums.push(sum('Total', naira(v.totalKobo), true));
    if (v.status !== 'CANCELLED') {
      if (v.returnedKobo > 0) sums.push(sum(v.onCredit ? 'Goods returned' : 'Refunded for goods returned', naira(v.returnedKobo)));
      sums.push(sum('Amount paid', naira(v.paidKobo)));
      sums.push(sum('Balance due', naira(v.balanceKobo), true));
    }
  }
  const facts = [!note && v.receiptNo ? ['Receipt no', v.receiptNo] : null, [note ? 'Credit note no' : 'Invoice no', v.number], ['Date', day(v.date)], note && v.against ? ['Against invoice', v.against] : null, ['Order ref', v.orderId], !note && v.dueAt ? ['Due date', day(v.dueAt)] : null].filter(Boolean);
  const who = v.buyer.shopName || v.buyer.name || 'Customer';
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#14171a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;border-top:6px solid #6d28d9">
<tr><td style="padding:22px 22px 6px"><div style="font-size:18px;font-weight:700">${esc(company)}</div><div style="font-size:22px;font-weight:800;color:#6d28d9;margin-top:10px">${esc(what.toUpperCase())}</div></td></tr>
<tr><td style="padding:6px 22px"><p style="font-size:14px;margin:8px 0">Dear ${esc(who)},</p><p style="font-size:14px;margin:8px 0">${note ? (v.returnId ? 'Here is your credit note for goods returned.' : 'Here is the credit note that cancels your invoice.') : (v.title === 'SALES RECEIPT' ? 'Thank you for your payment. Here is your receipt.' : 'Here is your invoice.')}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:10px 0">${facts.map((f) => `<tr><td style="padding:2px 14px 2px 0;font-size:13px;color:#657786">${esc(f[0])}</td><td style="padding:2px 0;font-size:13px;font-weight:700">${esc(f[1])}</td></tr>`).join('')}</table></td></tr>
<tr><td style="padding:6px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
<tr><td style="padding:6px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${sums.join('')}</table>
${v.words ? `<p style="font-size:13px;color:#657786;margin:10px 6px 0">Amount in words: <span style="color:#14171a">${esc(v.words)}</span></p>` : ''}</td></tr>
${!note && v.payInstructions ? `<tr><td style="padding:10px 28px 0;font-size:13px"><b style="color:#657786">How to pay</b><br>${esc(v.payInstructions).replace(/\n/g, '<br>')}</td></tr>` : ''}
${v.verifyUrl ? `<tr><td style="padding:16px 28px 0;font-size:13px">To check that this paper is genuine, open <a href="${esc(v.verifyUrl)}" style="color:#6d28d9">${esc(v.verifyUrl)}</a></td></tr>` : ''}
<tr><td style="padding:18px 28px 22px;font-size:12px;color:#657786">${v.footer ? esc(v.footer) + '<br>' : ''}This is a computer-generated document from ${esc(company)}.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [`${what} ${v.number} from ${company}`, '', ...facts.map((f) => `${f[0]}: ${f[1]}`), '', ...v.lines.map((l) => `${l.title} - ${l.qty} x ${naira(l.unitPriceKobo)} = ${naira(l.lineKobo)}`), '',
    `${note ? 'Total credit' : 'Total'}: ${naira(v.totalKobo)}`, v.words ? `In words: ${v.words}` : null, !note && v.status !== 'CANCELLED' ? `Amount paid: ${naira(v.paidKobo)}\nBalance due: ${naira(v.balanceKobo)}` : null, v.verifyUrl ? `\nCheck this paper: ${v.verifyUrl}` : null].filter((x) => x !== null).join('\n');
  return { subject, html, text };
}
module.exports = { createMailer, paperMail, ADDRESS };
