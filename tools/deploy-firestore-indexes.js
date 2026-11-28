// Creates, in the live Firebase project, every index listed in firestore.indexes.json that is not
// there yet. Runs on every push to main, after the rules (see .github/workflows/deploy-firestore-rules.yml).
// Before this existed (28 November 2026) the project had no way to create an index except by hand in
// the Firebase console, so the code was written around every query that would need one.
//
// It only ever ADDS. An index that exists in the project and is not in the file is left alone and
// named in the log: it may have been made by hand, and something may be using it.
// Firestore builds an index in the background (minutes, on a large collection). This script asks for
// it and does not wait: a query must not rely on a new index until this log shows it as READY.
'use strict';
const fs = require('fs');
const path = require('path');

const API = 'https://firestore.googleapis.com/v1';
const ORDERS = ['ASCENDING', 'DESCENDING'];

// The file's own mistakes, as a list of sentences (empty when it is sound).
function problemsOf(file) {
  const out = [];
  if (!file || !Array.isArray(file.indexes)) return ['"indexes" must be a list'];
  const seen = new Set();
  file.indexes.forEach((ix, i) => {
    const at = `index ${i + 1}`;
    if (!ix || typeof ix.collectionGroup !== 'string' || !/^[A-Za-z0-9_]+$/.test(ix.collectionGroup)) { out.push(`${at}: collectionGroup must be one plain collection name`); return; }
    if (ix.queryScope !== 'COLLECTION' && ix.queryScope !== 'COLLECTION_GROUP') out.push(`${at}: queryScope must be COLLECTION or COLLECTION_GROUP`);
    if (!Array.isArray(ix.fields) || ix.fields.length < 2) { out.push(`${at}: an index made here has at least two fields (Firestore makes the one-field ones itself)`); return; }
    for (const f of ix.fields) {
      if (!f || typeof f.fieldPath !== 'string' || !f.fieldPath || f.fieldPath === '__name__') out.push(`${at}: every field needs a fieldPath (and not __name__)`);
      else if (!ORDERS.includes(f.order) && f.arrayConfig !== 'CONTAINS') out.push(`${at}: field ${f.fieldPath} needs order ASCENDING or DESCENDING, or arrayConfig CONTAINS`);
    }
    const key = keyOf(ix);
    if (seen.has(key)) out.push(`${at}: listed twice`);
    seen.add(key);
  });
  (file.fieldOverrides || []).forEach((o, i) => {
    const at = `field ${i + 1}`;
    if (!o || typeof o.collectionGroup !== 'string' || !/^[A-Za-z0-9_]+$/.test(o.collectionGroup)) { out.push(`${at}: collectionGroup must be one plain collection name`); return; }
    if (typeof o.fieldPath !== 'string' || !/^[A-Za-z0-9_]+$/.test(o.fieldPath)) { out.push(`${at}: fieldPath must be one plain field name`); return; }
    if (!Array.isArray(o.indexes) || !o.indexes.length) { out.push(`${at}: needs its list of indexes`); return; }
    for (const x of o.indexes) {
      if (!x || (x.queryScope !== 'COLLECTION' && x.queryScope !== 'COLLECTION_GROUP') || (!ORDERS.includes(x.order) && x.arrayConfig !== 'CONTAINS')) out.push(`${at}: each index needs a queryScope and an order or arrayConfig CONTAINS`);
    }
    const key = `${o.collectionGroup}.${o.fieldPath}`;
    if (seen.has(key)) out.push(`${at}: listed twice`);
    seen.add(key);
  });
  return out;
}

// One index of ONE field ("adminIds, for a query across every collection called team") as a string -
// again the same for the file's way of writing it ({queryScope, order}) and for Firestore's
// ({queryScope, fields: [{fieldPath, order}]}).
const fieldKeyOf = (x) => { const f = (x.fields && x.fields[0]) || x; return `${x.queryScope}:${f.order || f.arrayConfig}`; };

// What one field needs, given how Firestore has it now: the indexes to ask for, which are those it
// has together with the wanted ones it lacks - so that nothing it has is taken away - or null when
// it lacks none.
function fieldPlan(override, current) {
  const have = new Map((current || []).map((x) => [fieldKeyOf(x), x]));
  const lacking = override.indexes.filter((x) => !have.has(fieldKeyOf(x)));
  if (!lacking.length) return null;
  const asApi = (x) => { const f = (x.fields && x.fields[0]) || x; return { queryScope: x.queryScope, fields: [Object.assign({ fieldPath: override.fieldPath }, f.order ? { order: f.order } : { arrayConfig: f.arrayConfig })] }; };
  return { lacking: lacking.map(fieldKeyOf), indexes: (current || []).map(asApi).concat(lacking.map(asApi)) };
}

// One index as one string, the same for the file's way of writing it and for Firestore's
// (Firestore adds a last field, __name__, to what it reports: that one is not part of the comparison).
function keyOf(ix) {
  const group = ix.collectionGroup || String(ix.name || '').split('/collectionGroups/')[1].split('/')[0];
  const fields = (ix.fields || []).filter((f) => f.fieldPath !== '__name__').map((f) => `${f.fieldPath}:${f.order || f.arrayConfig}`);
  return `${group}|${ix.queryScope}|${fields.join(',')}`;
}

// What to do, given the file and the indexes the project already has.
function plan(file, existing) {
  const have = new Map(existing.map((ix) => [keyOf(ix), ix]));
  const wanted = new Set(file.indexes.map(keyOf));
  return {
    create: file.indexes.filter((ix) => !have.has(keyOf(ix))),
    present: file.indexes.filter((ix) => have.has(keyOf(ix))).map((ix) => ({ key: keyOf(ix), state: have.get(keyOf(ix)).state || '' })),
    notInFile: existing.filter((ix) => !wanted.has(keyOf(ix))).map(keyOf),
  };
}

async function run({ projectId, token, file, fetch, log }) {
  const problems = problemsOf(file);
  if (problems.length) throw new Error('firestore.indexes.json: ' + problems.join('; '));
  const base = `${API}/projects/${projectId}/databases/(default)/collectionGroups`;
  const call = async (url, init) => {
    const r = await fetch(url, Object.assign({ headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, init));
    let body = {}; try { body = await r.json(); } catch (e) { /* an empty reply */ }
    return { status: r.status, body };
  };
  // every index of the project, whatever its collection ("-" stands for all of them).
  // No pageSize: asked for all collections at once, Firestore refuses any ("Invalid page size. Only 0
  // is supported" - the first run on main, 28 November 2026, stopped here before asking for anything).
  const existing = [];
  let pageToken = '';
  do {
    const r = await call(`${base}/-/indexes${pageToken ? '?pageToken=' + encodeURIComponent(pageToken) : ''}`);
    if (r.status !== 200) throw new Error(`the project's indexes could not be listed (${r.status}): ${(r.body.error && r.body.error.message) || 'no reason given'}`);
    existing.push(...(r.body.indexes || []));
    pageToken = r.body.nextPageToken || '';
  } while (pageToken);

  const todo = plan(file, existing);
  for (const p of todo.present) log(`there already (${p.state || 'state unknown'}): ${p.key}`);
  for (const k of todo.notInFile) log(`in the project but not in the file - left alone: ${k}`);
  let failed = 0;
  for (const ix of todo.create) {
    const r = await call(`${base}/${ix.collectionGroup}/indexes`, { method: 'POST', body: JSON.stringify({ queryScope: ix.queryScope, fields: ix.fields }) });
    if (r.status === 200) log(`asked for (Firestore is building it): ${keyOf(ix)}`);
    else if (r.status === 409) log(`there already: ${keyOf(ix)}`);
    else { failed++; log(`FAILED (${r.status}) ${keyOf(ix)}: ${(r.body.error && r.body.error.message) || 'no reason given'}`); }
  }
  const created = todo.create.length - failed;
  // The indexes of single fields. Firestore makes these itself for a query inside one collection; a
  // query across every collection of one name (collectionGroup) needs its own, and without it that
  // query is refused. Each field is read as it is and only what it lacks is added to what it has.
  let fieldsAsked = 0, fieldsPresent = 0;
  for (const o of file.fieldOverrides || []) {
    const name = `${o.collectionGroup}.${o.fieldPath}`, url = `${base}/${o.collectionGroup}/fields/${encodeURIComponent(o.fieldPath)}`;
    const now = await call(url);
    if (now.status !== 200) { failed++; log(`FAILED (${now.status}) field ${name} could not be read: ${(now.body.error && now.body.error.message) || 'no reason given'}`); continue; }
    const todoField = fieldPlan(o, (now.body.indexConfig && now.body.indexConfig.indexes) || []);
    if (!todoField) { fieldsPresent++; log(`there already: field ${name}`); continue; }
    const r = await call(`${url}?updateMask=indexConfig`, { method: 'PATCH', body: JSON.stringify({ indexConfig: { indexes: todoField.indexes } }) });
    if (r.status === 200) { fieldsAsked++; log(`asked for (Firestore is building it): field ${name} + ${todoField.lacking.join(', ')}`); }
    else { failed++; log(`FAILED (${r.status}) field ${name}: ${(r.body.error && r.body.error.message) || 'no reason given'}`); }
  }
  return { created, present: todo.present.length, notInFile: todo.notInFile.length, fieldsAsked, fieldsPresent, failed };
}

module.exports = { problemsOf, keyOf, plan, fieldPlan, run };

if (require.main === module) {
  (async () => {
    let sa;
    try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT secret missing or not valid JSON'); process.exit(1); }
    const admin = require('firebase-admin');
    const token = (await admin.credential.cert(sa).getAccessToken()).access_token;
    const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firestore.indexes.json'), 'utf8'));
    const done = await run({ projectId: sa.project_id, token, file, fetch, log: (m) => console.log(m) });
    if (done.failed) {
      console.error(`FAILED: ${done.failed} index(es) could not be asked for. If the reason above is a missing permission, the service account needs the role "Cloud Datastore Index Admin" in the Google Cloud console.`);
      process.exit(1);
    }
    console.log(`OK: firestore indexes - ${done.created} asked for, ${done.present} there already, ${done.notInFile} in the project only; single fields - ${done.fieldsAsked} asked for, ${done.fieldsPresent} there already`);
  })().catch((e) => {
    console.error('FAILED:', e.message);
    console.error('If this is a missing permission, the service account needs the role "Cloud Datastore Index Admin" in the Google Cloud console.');
    process.exit(1);
  });
}
