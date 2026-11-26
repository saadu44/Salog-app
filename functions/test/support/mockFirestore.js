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
  let autoIdCounter = 0;   // see collection().doc() below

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
      } else if (v && typeof v === 'object' && v.__delete === true) {
        // Real Firestore FieldValue.delete(): the field is removed from the document altogether.
        delete out[k];
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function doc(p) {
    return {
      __path: p,
      // The document's own id (its last path segment), same as a real DocumentReference's .id - a
      // route that creates a document with an auto-generated id reads it back from here.
      id: p.slice(p.lastIndexOf('/') + 1),
      get: async () => { if (onGetHook) await onGetHook(p); return { id: p.slice(p.lastIndexOf('/') + 1), exists: store.has(p), data: () => store.get(p) }; },
      set: async (data, opts) => { if (onWriteHook) await onWriteHook(p, 'set'); store.set(p, (opts && opts.merge) ? applyPatch(store.get(p), data) : data); versions.set(p, (versions.get(p) || 0) + 1); },
      // Real DocumentReference.create(): writes the document only if there is none at this path yet;
      // if there is one it rejects with gRPC status 6 (ALREADY_EXISTS) and changes nothing.
      create: async (data) => {
        if (onWriteHook) await onWriteHook(p, 'create');
        if (store.has(p)) { const e = new Error(`6 ALREADY_EXISTS: Document already exists: ${p}`); e.code = 6; throw e; }
        store.set(p, data); versions.set(p, (versions.get(p) || 0) + 1);
      },
      update: async (patch) => { if (onWriteHook) await onWriteHook(p, 'update'); store.set(p, applyPatch(store.get(p), patch)); versions.set(p, (versions.get(p) || 0) + 1); },
      delete: async () => { if (onWriteHook) await onWriteHook(p, 'delete'); store.delete(p); versions.set(p, (versions.get(p) || 0) + 1); },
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
  // A range filter only ever matches a stored value of the SAME type as the one asked for, like real
  // Firestore (where('n', '>', 5) never matches a string, where('s', '>', '') never matches a number
  // or a missing field). Numbers and strings are the two types index.js actually ranges over.
  const comparable = (v, value) => (typeof v === 'number' || typeof v === 'string') && typeof v === typeof value;
  function matchesOp(v, op, value) {
    if (op === '==') return v === value;
    if (op === '>') return comparable(v, value) && v > value;
    if (op === '>=') return comparable(v, value) && v >= value;
    if (op === '<') return comparable(v, value) && v < value;
    if (op === '<=') return comparable(v, value) && v <= value;
    if (op === 'in') return Array.isArray(value) && value.includes(v);
    if (op === 'array-contains') return Array.isArray(v) && v.includes(value);
    throw new Error(`mockFirestore: unsupported where() operator ${op}`);
  }
  function collection(name) {
    const filters = [];
    let limitN = Infinity, byName = false, afterId = null, orderField = null, orderDesc = false, selected = null;
    const chain = {
      where: (field, op, value) => { filters.push([field, op, value]); return chain; },
      limit: (n) => { limitN = n; return chain; },
      // orderBy('__name__') + startAfter(lastDoc) is how index.js's allDocs() reads a whole query a page
      // at a time: documents come back in document-id order, and the next page starts after the last
      // one already seen. Any other orderBy() is still accepted and ignored (insertion order), as before
      // - unless the test has switched db.realOrder on (see below).
      orderBy: (field, dir) => { if (field === '__name__') byName = true; else { orderField = field; orderDesc = dir === 'desc'; } return chain; },
      startAfter: (last) => { afterId = last && last.id !== undefined ? last.id : last; return chain; },
      // select(...fields): accepted and ignored (the whole document comes back), as before - unless the
      // test has switched db.realOrder on, when each document comes back with only the fields that
      // were asked for, as real Firestore returns it. Code that reads a field it forgot to select
      // then gets nothing for it here too, instead of passing here and failing only for real.
      select: (...fields) => { selected = fields; return chain; },
      // q.onSnapshot(onNext, onError) -> unsubscribe: a live query. The first snapshot (every matching
      // document, as get() would return them) is sent straight after; db.liveQueries lets a test send
      // later snapshots of changes, or a failure, itself - it plays Firestore's part for those.
      onSnapshot: (onNext, onError) => {
        const live = { name, open: true, next: onNext, fail: onError, changes: (list) => onNext({ docs: [], docChanges: () => list.map(([type, id, data]) => ({ type, doc: { id, data: () => data } })) }) };
        liveQueries.push(live);
        chain.get().then((s) => { if (live.open) onNext({ docs: s.docs, docChanges: () => s.docs.map((d) => ({ type: 'added', doc: d })) }); },
          (e) => { if (live.open && onError) onError(e); });
        return () => { live.open = false; };
      },
      // q.count().get() - the aggregate the admin overview uses: how many documents match, without
      // returning them.
      count: () => ({ get: async () => { const n = (await chain.get()).size; return { data: () => ({ count: n }) }; } }),
      get: async () => {
        const prefix = name + '/';
        let docs = [];
        if (realOrder) {
          // db.realOrder = true: the order real Firestore gives. With no orderBy(), by document id
          // ("By default, a query retrieves all documents that satisfy the query in ascending order by
          // document ID" - Firebase, "Order and limit data"). With orderBy(field, dir), by that field,
          // equal values by id in the same direction, and a document that does not have the field is
          // not returned at all. startAfter(doc) carries on after that document in the same order.
          for (const [p, data] of store.entries()) {
            if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;
            if (!filters.every(([field, op, value]) => matchesOp(data ? data[field] : undefined, op, value))) continue;
            if (orderField && (!data || data[orderField] === undefined || data[orderField] === null)) continue;
            docs.push({ id: p.slice(prefix.length), data: () => data, ref: doc(p) });
          }
          const key = (d) => (orderField ? d.data()[orderField] : d.id);
          const up = (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          docs.sort(orderField && orderDesc ? (a, b) => up(b, a) : up);
          if (afterId !== null) { const at = docs.findIndex((d) => d.id === afterId); docs = at < 0 ? docs : docs.slice(at + 1); }
          docs = docs.slice(0, limitN);
          if (selected) {
            const only = (data) => { const out = {}; for (const f of selected) if (data && f in data) out[f] = data[f]; return out; };
            docs = docs.map((d) => ({ id: d.id, data: () => only(d.data()), ref: d.ref }));
          }
          return { empty: docs.length === 0, size: docs.length, docs };
        }
        for (const [p, data] of store.entries()) {
          if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;   // direct children only
          if (!filters.every(([field, op, value]) => matchesOp(data ? data[field] : undefined, op, value))) continue;
          docs.push({ id: p.slice(prefix.length), data: () => data, ref: doc(p) });
          if (!byName && docs.length >= limitN) break;
        }
        if (byName) {
          docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          if (afterId !== null) docs = docs.filter((d) => d.id > afterId);
          docs = docs.slice(0, limitN);
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    // .doc() with no id at all asks for a brand-new document with an auto-generated id, exactly like
    // real Firestore - without this the path would end in the literal text "undefined", so two
    // "new" documents in one test would silently be the same one.
    const autoId = () => 'auto_' + (++autoIdCounter).toString().padStart(4, '0');
    return Object.assign({ add: async (data) => { store.set(name + '/_log_' + Math.random().toString(36).slice(2), data); return {}; }, doc: (id) => doc(`${name}/${id === undefined ? autoId() : id}`) }, chain);
  }

  const liveQueries = [];   // every onSnapshot() started on this database, in order
  let onReadHook = null;
  // db.onWrite can be set by a test to make one specific plain (non-transactional) write fail: it is
  // awaited with (path, 'set' | 'update' | 'delete') just before the write is applied, and a throw
  // from it means that write never lands - on whichever reference the code under test reached the
  // document through (db.doc(...), a query result's .ref, a batch), since they all end up here.
  let onWriteHook = null;
  // db.onGet can be set by a test to make one specific plain (non-transactional) document read fail:
  // it is awaited with (path) just before the read answers, and a throw from it means the read fails,
  // the way a real one does when Firestore cannot be reached. (A read inside a transaction goes through
  // onRead above instead.)
  let onGetHook = null;
  // db.realOrder = true makes queries come back in the order real Firestore returns them, and with
  // only the fields a select() asked for (see collection().get above). Off by default: the tests
  // written before it existed seed their documents in the order they expect to read them back.
  let realOrder = false;

  async function runTransaction(fn, attempt = 0) {
    let snapshot = null;
    const readPaths = new Set();
    const staged = [];
    const tx = {
      get: async (ref) => {
        // The real Admin SDK refuses a read that comes after a write in the same transaction, with
        // exactly this message, and the whole transaction fails. A stand-in that allowed it would let
        // code pass here that can never run against a real database.
        if (staged.length) throw new Error('Firestore transactions require all reads to be executed before all writes.');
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
  // first and then, optionally, one trailing plain options object (never itself a ref). With a
  // fieldMask in it, each document comes back with only those (top-level) fields, as real Firestore
  // returns it - so code that reads a field it left out of its own mask, or misspelt in it, gets
  // nothing for that field here too. Each answer carries the document's own id, as a real
  // DocumentSnapshot does.
  async function getAll(...args) {
    const last = args[args.length - 1];
    const hasOpts = args.length > 0 && last && typeof last === 'object' && typeof last.__path === 'undefined';
    const refs = hasOpts ? args.slice(0, -1) : args;
    const mask = hasOpts && Array.isArray(last.fieldMask) ? last.fieldMask : null;
    const only = (data) => { if (!mask || !data) return data; const out = {}; for (const f of mask) if (f in data) out[f] = data[f]; return out; };
    return refs.map((ref) => ({ id: ref.__path.slice(ref.__path.lastIndexOf('/') + 1), exists: store.has(ref.__path), data: () => only(store.get(ref.__path)) }));
  }

  // db.batch(): writes are only staged until commit(), then applied together in the order they were
  // added - a real WriteBatch never reads anything, so there is no conflict/retry to model here.
  function batch() {
    const staged = [];
    const b = {
      set: (ref, data, opts) => { staged.push(() => ref.set(data, opts)); return b; },
      update: (ref, patch) => { staged.push(() => ref.update(patch)); return b; },
      delete: (ref) => { staged.push(() => ref.delete()); return b; },
      commit: async () => { for (const w of staged) await w(); },
    };
    return b;
  }

  // db.recursiveDelete(ref): the document itself and everything stored anywhere underneath it.
  async function recursiveDelete(ref) {
    for (const k of [...store.keys()]) {
      if (k === ref.__path || k.startsWith(ref.__path + '/')) { store.delete(k); versions.set(k, (versions.get(k) || 0) + 1); }
    }
  }

  const dbObj = { doc, collection, runTransaction, getAll, batch, recursiveDelete, _store: store, liveQueries };
  Object.defineProperty(dbObj, 'onRead', { get: () => onReadHook, set: (v) => { onReadHook = v; } });
  Object.defineProperty(dbObj, 'onWrite', { get: () => onWriteHook, set: (v) => { onWriteHook = v; } });
  Object.defineProperty(dbObj, 'onGet', { get: () => onGetHook, set: (v) => { onGetHook = v; } });
  Object.defineProperty(dbObj, 'realOrder', { get: () => realOrder, set: (v) => { realOrder = v === true; } });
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
