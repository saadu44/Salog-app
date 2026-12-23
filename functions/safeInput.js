'use strict';
// WHAT ARRIVES IS MADE SAFE TO READ, before any route of the server sees it (index.js, right after the JSON body is
// read). Found by running every Salog route with the wrong kind of value in every field (23 December 2026).
//
// A JSON body can hold an object that carries its own "toString" or "valueOf" - {"text": {"toString": "x"}}. The
// moment a route turns such a value into words (String(v), `${v}`, v + '') JavaScript throws "Cannot convert object
// to primitive value", and the route answered 500 - 70 of them did - instead of saying what was wrong. A key
// "__proto__" copied onto another object (Object.assign) changes what that other object IS. None of these keys is
// ever part of anything the apps or the admin pages send: they are taken out here, at every depth. A body nested
// deeper than anything they send is cut there.
//
// The address's own part (?a=1&b=2) needs nothing from here: index.js has Express read it the plain way, which gives
// words and lists of words only - never objects (the default way read "?q[toString]=x" as an object too).
//
// asText: what a route keeps as TEXT. A number is written as its digits; true, false, an object, a list, NaN are no
// text at all (''), never the words "true" or "[object Object]" - which is what a page name, a note to a seller or a
// support message became when one of those was sent in its place.

const ODD_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'toJSON', 'toLocaleString',
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable']);
const MAX_DEPTH = 12;

function defused(v, depth = 0) {
  if (v === null || typeof v !== 'object' || Buffer.isBuffer(v) || ArrayBuffer.isView(v)) return v;
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.map((x) => defused(x, depth + 1));
  const out = {};
  for (const k of Object.keys(v)) if (!ODD_KEYS.has(k)) out[k] = defused(v[k], depth + 1);
  return out;
}

const asText = (v) => (typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : ''));

// the middleware: a body that was read as JSON is replaced by its safe copy (bytes - a picture, a webhook - are left as they are)
function safeBody(req, res, next) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !ArrayBuffer.isView(req.body)) req.body = defused(req.body);
  next();
}

module.exports = { ODD_KEYS, MAX_DEPTH, defused, asText, safeBody };
