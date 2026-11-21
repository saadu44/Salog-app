'use strict';
// A Firestore-like in-memory mock with REAL optimistic-concurrency transaction semantics, used by every
// suite in test/mocked/. This is explicitly NOT a real Firestore connection -- see test/integration/
// README.md for what that distinction means and why none exist yet.
//
// Every document a transaction attempt reads is version-stamped at read time, from ONE consistent
// snapshot taken at that attempt's first read (never a fresh live value per individual get() --
// Firestore transactions are isolated from uncommitted concurrent writes for their whole duration, not
// just at the instant of each read). If any document that attempt read was modified by another
// transaction's successful commit before this attempt's own commit, the whole callback is discarded and
// re-run with a fresh snapshot -- this mirrors Firestore's own documented behaviour: a transaction's
// write operations only complete if none of the documents it read changed during its execution, and the
// client library automatically retries a transaction that fails due to data contention.
// Source: https://firebase.google.com/docs/firestore/transaction-data-contention
//
// db.onRead can be set by a test to observe/pause a specific read (after its snapshot value is fixed,
// before it is returned) to force a genuine, deterministic interleaving between two "concurrent"
// transactions, instead of hoping Node's own scheduler happens to cooperate.
function makeMockFirestore(initial) {
  const store = new Map(Object.entries(initial || {}));
  const versions = new Map();
  for (const k of store.keys()) versions.set(k, 0);

  function applyPatch(current, patch) {
    const out = Object.assign({}, current);
    for (const k in patch) {
      const v = patch[k];
      if (v && typeof v === 'object' && '__increment' in v) {
        out[k] = ((current && current[k]) || 0) + v.__increment;
      } else if (v && typeof v === 'object' && '__arrayUnion' in v) {
        // Real Firestore arrayUnion: append only the values not already present, keep existing order.
        const base = Array.isArray(current && current[k]) ? current[k] : [];
        out[k] = base.concat(v.__arrayUnion.filter((x) => !base.includes(x)));
      } else if (v && typeof v === 'object' && '__arrayRemove' in v) {
        const base = Array.isArray(current && current[k]) ? current[k] : [];
        out[k] = base.filter((x) => !v.__arrayRemove.includes(x));
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function doc(p) {
    return {
      __path: p,
      get: async () => ({ exists: store.has(p), data: () => store.get(p) }),
      set: async (data, opts) => { store.set(p, (opts && opts.merge) ? applyPatch(store.get(p), data) : data); versions.set(p, (versions.get(p) || 0) + 1); },
      update: async (patch) => { store.set(p, applyPatch(store.get(p), patch)); versions.set(p, (versions.get(p) || 0) + 1); },
      delete: async () => { store.delete(p); versions.set(p, (versions.get(p) || 0) + 1); },
      // Subcollection access, e.g. db.doc('pages/p1').collection('team').doc('roster') -- scopes the
      // SAME collection() below at the nested path, so it gets real doc()/get() behaviour for free.
      collection: (name) => collection(`${p}/${name}`),
    };
  }

  // Real top-level-field filtering for db.collection(name).where(...).limit(n).get() - every call
  // site in index.js that reaches this (retryPendingItemRefunds, reconcileCheckouts, the payout
  // destination-history lookup) reads the LIVE store directly, outside any transaction, exactly like
  // real Firestore does for a plain (non-transactional) query. Supports the operators index.js
  // actually uses against this mock (==, >, >=, <, <=, in, array-contains); chained .where() calls
  // combine with AND, same as real Firestore. Only matches DIRECT children of [name] - a doc under a
  // nested subcollection path never matches a shallower collection() query, same as real Firestore.
  function matchesOp(v, op, value) {
    if (op === '==') return v === value;
    if (op === '>') return typeof v === 'number' && v > value;
    if (op === '>=') return typeof v === 'number' && v >= value;
    if (op === '<') return typeof v === 'number' && v < value;
    if (op === '<=') return typeof v === 'number' && v <= value;
    if (op === 'in') return Array.isArray(value) && value.includes(v);
    if (op === 'array-contains') return Array.isArray(v) && v.includes(value);
    throw new Error(`mockFirestore: unsupported where() operator ${op}`);
  }
  function collection(name) {
    const filters = [];
    let limitN = Infinity;
    const chain = {
      where: (field, op, value) => { filters.push([field, op, value]); return chain; },
      limit: (n) => { limitN = n; return chain; },
      orderBy: () => chain,
      select: () => chain,
      get: async () => {
        const prefix = name + '/';
        const docs = [];
        for (const [p, data] of store.entries()) {
          if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;   // direct children only
          if (!filters.every(([field, op, value]) => matchesOp(data ? data[field] : undefined, op, value))) continue;
          docs.push({ id: p.slice(prefix.length), data: () => data, ref: doc(p) });
          if (docs.length >= limitN) break;
        }
        return { empty: docs.length === 0, docs };
      },
    };
    return Object.assign({ add: async (data) => { store.set(name + '/_log_' + Math.random().toString(36).slice(2), data); return {}; }, doc: (id) => doc(`${name}/${id}`) }, chain);
  }

  let onReadHook = null;

  async function runTransaction(fn, attempt = 0) {
    let snapshot = null;
    const readPaths = new Set();
    const staged = [];
    const tx = {
      get: async (ref) => {
        if (!snapshot) snapshot = { versions: new Map(versions), data: new Map(store) };
        readPaths.add(ref.__path);
        const result = { exists: snapshot.data.has(ref.__path), data: () => snapshot.data.get(ref.__path) };
        if (onReadHook) await onReadHook(ref.__path, attempt, result);
        return result;
      },
      set: (ref, data, opts) => staged.push({ type: 'set', ref, data, opts }),
      update: (ref, patch) => staged.push({ type: 'update', ref, patch }),
      delete: (ref) => staged.push({ type: 'delete', ref }),
    };
    const result = await fn(tx);   // a throw here means `staged` below never runs -- nothing commits, exactly like a real aborted transaction
    for (const p of readPaths) {
      if ((versions.get(p) || 0) !== (snapshot.versions.get(p) || 0)) {
        if (attempt >= 10) throw new Error('transaction conflict - too many retries');
        return runTransaction(fn, attempt + 1);   // real Firestore: automatic retry, with a fresh snapshot
      }
    }
    for (const w of staged) {
      if (w.type === 'set') store.set(w.ref.__path, (w.opts && w.opts.merge) ? applyPatch(store.get(w.ref.__path), w.data) : w.data);
      else if (w.type === 'update') store.set(w.ref.__path, applyPatch(store.get(w.ref.__path), w.patch));
      else if (w.type === 'delete') store.delete(w.ref.__path);
      versions.set(w.ref.__path, (versions.get(w.ref.__path) || 0) + 1);
    }
    return result;
  }

  // db.getAll(ref1, ref2, ..., [{fieldMask: [...]}]) - every real call site in index.js spreads refs
  // first and then, optionally, one trailing plain options object (never itself a ref) - a field mask
  // is a real-Firestore bandwidth optimization with nothing to simulate here, so it's simply ignored.
  async function getAll(...args) {
    const last = args[args.length - 1];
    const hasOpts = args.length > 0 && last && typeof last === 'object' && typeof last.__path === 'undefined';
    const refs = hasOpts ? args.slice(0, -1) : args;
    return refs.map((ref) => ({ exists: store.has(ref.__path), data: () => store.get(ref.__path) }));
  }

  const dbObj = { doc, collection, runTransaction, getAll, _store: store };
  Object.defineProperty(dbObj, 'onRead', { get: () => onReadHook, set: (v) => { onReadHook = v; } });
  return dbObj;
}

// Convenience for assertions on db.collection(name).add(...) calls (e.g. admin_logs): returns every
// logged document's data for that collection, in insertion order.
function collectionEntries(db, name) {
  const out = [];
  for (const [k, v] of db._store.entries()) if (k.startsWith(name + '/_log_')) out.push(v);
  return out;
}

module.exports = { makeMockFirestore, collectionEntries };
