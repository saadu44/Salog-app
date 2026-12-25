'use strict';
// A NUMBER PROVEN ONE'S OWN WITHOUT SMS (25 December 2026).
//
// The big apps send a code by SMS, which is paid for each time. Here the person does the sending instead: from their
// own WhatsApp they send Salog's WhatsApp number a message the app has already written, with a six-digit code in it.
// WhatsApp proved the number was theirs when they joined it, and tells this server which number sent the message
// (its "wa_id"), so a code that arrives from the number it was made for proves the number. A message a person sends
// a business costs nothing, and Salog sends nothing back - the app shows the answer - so no message is paid for.
//
// What is proven is kept where only the server reads it: phone_checks/{code} (the codes waiting, for ten minutes) and
// phone_owners/{+number} (which account a proven number belongs to - one account at a time, as in the big apps).
// firestore.rules lets no phone read or write either.
const crypto = require('crypto');

// the world's form of a number kept in Salog's form: "08031234567" -> "+2348031234567"; "+447700900123" as it is; '' else
function e164Of(kept) {
  const k = String(kept == null ? '' : kept).trim();
  if (/^\+[1-9]\d{6,14}$/.test(k)) return k;
  if (/^0[789][01]\d{8}$/.test(k)) return '+234' + k.slice(1);
  return '';
}

// WhatsApp's id for a number: its digits without the + ("+2348031234567" -> "2348031234567")
const waIdOf = (e164) => String(e164 == null ? '' : e164).replace(/^\+/, '');

// six digits, any of the million equally likely (leading zeros kept)
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

// the code in a message: the first run of exactly six digits ("Salog: 042917 - ..." -> "042917"); '' when none
function codeIn(text) {
  const m = String(text == null ? '' : text).match(/(?:^|\D)(\d{6})(?!\d)/);
  return m ? m[1] : '';
}

// Meta's signature of a notice: "sha256=" and the HMAC-SHA256 of the bytes exactly as they arrived, keyed with the
// app secret. Never true without a secret: an HMAC keyed with nothing is one anybody can work out.
function signedByMeta(raw, header, secret) {
  if (!secret || !Buffer.isBuffer(raw)) return false;
  const want = Buffer.from('sha256=' + crypto.createHmac('sha256', String(secret)).update(raw).digest('hex'), 'utf8');
  const got = Buffer.from(String(header == null ? '' : header), 'utf8');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// the text messages in one of WhatsApp's notices: [{ from (the sender's wa_id), text, id, to (Salog's phone_number_id) }]
function textsIn(payload) {
  const out = [];
  for (const e of (payload && Array.isArray(payload.entry) ? payload.entry : [])) {
    for (const c of (e && Array.isArray(e.changes) ? e.changes : [])) {
      const v = (c && c.value) || {};
      const to = String((v.metadata && v.metadata.phone_number_id) || '');
      for (const m of (Array.isArray(v.messages) ? v.messages : [])) {
        if (!m || m.type !== 'text' || !m.text) continue;
        out.push({ from: String(m.from || '').replace(/\D/g, ''), text: String(m.text.body || '').slice(0, 1000), id: String(m.id || ''), to });
      }
    }
  }
  return out;
}

// what the app keeps while it waits is a ticket; only its hash is kept here, so a copy of the database signs no one in
const hashOf = (ticket) => crypto.createHash('sha256').update(String(ticket == null ? '' : ticket)).digest('hex');
const newTicket = () => crypto.randomBytes(24).toString('hex');

module.exports = { e164Of, waIdOf, newCode, codeIn, signedByMeta, textsIn, hashOf, newTicket };
