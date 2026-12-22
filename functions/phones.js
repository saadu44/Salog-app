'use strict';
// PHONE NUMBERS OF EVERY COUNTRY (22 December 2026; until then Nigerian mobile numbers alone).
//
// One form for each number, so that the same number written two ways is found as one:
//   - a Nigerian number is kept as before, 0 and ten digits: "08031234567" - however it was typed
//     ("0803 123 4567", "+234 803 123 4567", "2348031234567", "+234 0803...", "8031234567");
//   - any other country's is kept as + and its country code and number, as the world writes it (E.164):
//     "+447700900123". It must be typed with its country code - "+44 7700 900123" or "0044 7700 900123" -
//     since without one a number cannot be told from a Nigerian number mistyped.
//
// The apps hold the same rule (Salog: AuthViewModel.kt phoneNumber; Salog Store: Api.phoneNumber), and
// these tests hold all three to it: functions/test/mocked/phones.test.js, and the apps' own unit tests.

// a number taken in now: its one form, or '' when it is not a mobile number of any country
function mobileOf(v) {
  const raw = String(v == null ? '' : v).trim();
  let d = raw.replace(/\D/g, '');
  const plus = /^(\+|00)/.test(raw);
  if (raw.startsWith('00')) d = d.slice(2);
  // another country's: + (or 00), a country code (not 0, not Nigeria's), 7 to 15 digits in all (the shortest: Niue's and Tokelau's, +683 and four)
  if (plus && !d.startsWith('234')) return /^[1-9]\d{6,14}$/.test(d) ? '+' + d : '';
  // Nigeria's: a mobile number, 070/080/081/090/091..., with 234, 0 or neither (and "+234 0803..." too)
  if (d.length === 14 && d.startsWith('2340')) d = d.slice(4);
  else if (d.length === 13 && d.startsWith('234')) d = d.slice(3);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[789][01]\d{8}$/.test(d) ? '0' + d : '';
}

// a number already kept (read, never turned away): its one form. Numbers kept before 22 December 2026 were all
// Nigerian, kept loosely; another country's is recognised by its +.
function phoneOf(v) {
  const raw = String(v == null ? '' : v).trim();
  let d = raw.replace(/\D/g, '');
  if (/^(\+|00)/.test(raw)) {
    if (raw.startsWith('00')) d = d.slice(2);
    if (!d.startsWith('234')) return /^[1-9]\d{6,14}$/.test(d) ? '+' + d : '';
  }
  return d.length >= 10 && d.length <= 13 ? '0' + d.slice(-10) : '';
}

// the ways a number in its one form may have been written on a record, to find it by: a Nigerian one in its three
// (and bare ten); another country's with and without its +
function formsOf(p) {
  const one = phoneOf(p);
  if (!one) return [];
  if (one.startsWith('+')) return [one, one.slice(1)];
  const tail = one.slice(-10);
  return ['0' + tail, '234' + tail, '+234' + tail, tail];
}

// "+447700900123" or "08031234567": for a person to read
const isForeign = (p) => String(p || '').startsWith('+');

module.exports = { mobileOf, phoneOf, formsOf, isForeign };
