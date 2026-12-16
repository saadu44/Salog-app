'use strict';
// A QR CODE, MADE HERE. The shop's papers carry one that leads to the page where the paper can be checked
// (store.js, "/store/check"). The server makes the pattern once and sends it with the paper; the phone and the
// admin page only draw its squares - so there is one maker, and no package to trust with it.
//
// What is made: bytes ("byte mode"), error correction level M (a quarter of the code may be dirtied or torn and
// it is still read), versions 1 to 6 (up to 106 bytes - an address of ours is about 60), mask pattern chosen by
// the standard's own penalty rules. ISO/IEC 18004.

// version -> [data codewords in all, error-correction codewords per block, blocks], at level M
const SHAPE = { 1: [16, 10, 1], 2: [28, 16, 1], 3: [44, 26, 1], 4: [64, 18, 2], 5: [86, 24, 2], 6: [108, 16, 4] };
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };

// GF(256) with the polynomial x^8 + x^4 + x^3 + x^2 + 1
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

// the error-correction codewords of one block: the remainder of the data, as a polynomial, divided by the generator
function correction(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) { const next = new Array(gen.length + 1).fill(0); for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); } gen = next; }
  const rem = new Array(n).fill(0);
  for (const d of data) { const f = d ^ rem.shift(); rem.push(0); for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f); }
  return rem;
}

// the fifteen bits that say "level M, mask m", protected by their own code
function formatBits(mask) {
  const data = (0 << 3) | mask;               // level M is 00
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  return ((data << 10) | rem) ^ 0x5412;
}

const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];

// how hard a finished pattern is to read, by the standard's four rules: the mask with the least is used
function penalty(m) {
  const n = m.length; let p = 0;
  const runs = (get) => { for (let a = 0; a < n; a++) { let run = 1; for (let b = 1; b < n; b++) { if (get(a, b) === get(a, b - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p += 1; } else run = 1; } } };
  runs((a, b) => m[a][b]); runs((a, b) => m[b][a]);
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) p += 3;
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const like = (get, a, b, pat) => pat.every((v, i) => (get(a, b + i) ? 1 : 0) === v);
  for (let a = 0; a < n; a++) for (let b = 0; b + 11 <= n; b++) {
    if (like((x, y) => m[x][y], a, b, A) || like((x, y) => m[x][y], a, b, B)) p += 40;
    if (like((x, y) => m[y][x], a, b, A) || like((x, y) => m[y][x], a, b, B)) p += 40;
  }
  let dark = 0; for (const row of m) for (const v of row) if (v) dark++;
  p += Math.floor(Math.abs(dark * 100 / (n * n) - 50) / 5) * 10;
  return p;
}

/**
 * The pattern for [text]: an array of rows, each a string of '1' (dark) and '0' (light), with no quiet border
 * (whoever draws it leaves four squares of white around). Null when the text is empty or too long for version 6.
 */
function qrRows(text) {
  const bytes = [...Buffer.from(String(text == null ? '' : text), 'utf8')];
  if (!bytes.length) return null;
  const version = [1, 2, 3, 4, 5, 6].find((v) => bytes.length <= SHAPE[v][0] - 2);
  if (!version) return null;
  const [total, ecPer, blocks] = SHAPE[version], n = 17 + 4 * version;

  // the data: "bytes follow", how many, the bytes, an end mark, then filled out to the size of the version
  const bits = [];
  const push = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  push(0b0100, 4); push(bytes.length, 8); for (const b of bytes) push(b, 8);
  push(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const words = []; for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0; words.length < total; pad ^= 1) words.push(pad ? 0x11 : 0xEC);

  // in blocks, each with its error correction; then dealt out a codeword from each block in turn
  const per = total / blocks, data = [], ec = [];
  for (let b = 0; b < blocks; b++) { data.push(words.slice(b * per, (b + 1) * per)); ec.push(correction(data[b], ecPer)); }
  const stream = [];
  for (let i = 0; i < per; i++) for (let b = 0; b < blocks; b++) stream.push(data[b][i]);
  for (let i = 0; i < ecPer; i++) for (let b = 0; b < blocks; b++) stream.push(ec[b][i]);
  const all = []; for (const w of stream) for (let i = 7; i >= 0; i--) all.push((w >> i) & 1);

  // the squares every code has: three corners to find it by, the timing lines between them, the small squares to hold it flat
  const m = Array.from({ length: n }, () => new Array(n).fill(false)), fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) { m[r][c] = !!v; fixed[r][c] = true; } };
  const finder = (r0, c0) => { for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) { const edge = r === 0 || r === 6 || c === 0 || c === 6, core = r >= 2 && r <= 4 && c >= 2 && c <= 4; set(r0 + r, c0 + c, r >= 0 && r <= 6 && c >= 0 && c <= 6 && (edge || core)); } };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const a = ALIGN[version];
  for (const r of a) for (const c of a) { if (fixed[r][c]) continue; for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1); }
  // where the fifteen format bits will go (kept clear of data), and the one square that is always dark
  for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(8, i, false); if (!fixed[i][8]) set(i, 8, false); }
  for (let i = 0; i < 8; i++) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }
  set(n - 8, 8, true);

  // the data, laid from the bottom right upwards and back, two columns at a time, stepping over the timing column
  const where = [];
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) { const r = up ? n - 1 - i : i; for (const c of [right, right - 1]) if (!fixed[r][c]) where.push([r, c]); }
  }
  where.forEach(([r, c], i) => { m[r][c] = i < all.length ? all[i] === 1 : false; });

  // each of the eight masks tried; the one easiest to read is kept, with its name written into the format bits
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const t = m.map((row) => row.slice());
    for (const [r, c] of where) if (MASKS[mask](r, c)) t[r][c] = !t[r][c];
    const f = formatBits(mask), bit = (i) => ((f >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) t[8][i] = bit(14 - i);
    t[8][7] = bit(8); t[8][8] = bit(7); t[7][8] = bit(6);
    for (let i = 0; i <= 5; i++) t[5 - i][8] = bit(5 - i);
    for (let i = 0; i <= 6; i++) t[n - 1 - i][8] = bit(14 - i);
    for (let i = 0; i <= 7; i++) t[8][n - 8 + i] = bit(7 - i);
    const p = penalty(t);
    if (!best || p < best.p) best = { p, t };
  }
  return best.t.map((row) => row.map((v) => (v ? '1' : '0')).join(''));
}

module.exports = { qrRows };
