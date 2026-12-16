'use strict';
// AN AMOUNT OF MONEY IN WORDS, as a paper writes it beside its figures: "One hundred and thirty thousand, one
// hundred naira only". Figures can be altered with one stroke of a pen; the words beside them say what was meant.
// Whole kobo in (the shop keeps all money as whole kobo), British wording ("one hundred and five"), as papers in
// Nigeria are written. An amount that is not a whole number from 0 to 999,999,999,999.99 naira has no words: ''.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const below100 = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''));
const below1000 = (n) => (n < 100 ? below100(n) : ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' and ' + below100(n % 100) : ''));
function whole(n) {
  if (n === 0) return 'zero';
  const groups = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']], parts = [];
  let rest = n;
  for (const [size, name] of groups) { const g = Math.floor(rest / size); if (g) parts.push(below1000(g) + ' ' + name); rest %= size; }
  // the last group: "one thousand and five" (under a hundred, joined by "and"), "one thousand, five hundred"
  if (rest) parts.push(parts.length && rest < 100 ? 'and ' + below100(rest) : below1000(rest));
  return parts.reduce((all, p) => (all ? all + (p.startsWith('and ') ? ' ' : ', ') + p : p), '');
}
function nairaWords(kobo) {
  if (!Number.isInteger(kobo) || kobo < 0 || kobo > 99999999999999) return '';
  const naira = Math.floor(kobo / 100), k = kobo % 100;
  const said = whole(naira) + ' naira' + (k ? ', ' + below100(k) + ' kobo' : '') + ' only';
  return said[0].toUpperCase() + said.slice(1);
}
module.exports = { nairaWords };
