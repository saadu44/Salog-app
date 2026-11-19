'use strict';
// Pulls named functions/routes OUT OF THE REAL, CURRENT functions/index.js (and admin.html) at test-run
// time, by searching for a unique, already-present piece of text and slicing up to (but not including)
// a second unique marker that is known to immediately follow it in the real file.
//
// Why: these tests exercise actual production payout/security logic without ever importing
// functions/index.js directly (it talks to real Firebase Admin/Firestore and starts a real server as
// soon as it is required, none of which belongs in a unit test). The old, scratchpad-only version of
// this suite got around that by hand-running `sed -n 'START,ENDp' index.js` ONCE and freezing the
// result into throwaway files - which is exactly what "permanent" cannot do: a later edit to index.js
// could silently drift out of sync with a frozen copy and no one would notice. Reading the real file
// fresh on every test run and slicing by CONTENT (not line numbers) fixes that: a line added or removed
// above a block does not break extraction, and if a marker genuinely goes missing (the named function
// was renamed, moved, or removed) extraction fails LOUDLY with a clear error naming the missing marker,
// rather than silently testing stale or wrong code.
const fs = require('fs');
const path = require('path');

const INDEX_JS_PATH = path.join(__dirname, '..', '..', 'index.js');
const ADMIN_HTML_PATH = path.join(__dirname, '..', '..', 'admin.html');

function readIndexSource() { return fs.readFileSync(INDEX_JS_PATH, 'utf8'); }
function readAdminHtmlSource() { return fs.readFileSync(ADMIN_HTML_PATH, 'utf8'); }

// Returns the single line containing `marker`, from its start up to (not including) the newline. For
// small one-line helpers (nowMs, clip, fail, ...) where "the rest of this line" is the whole thing.
function extractLine(source, marker, fileLabel) {
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`extractLine: marker not found in ${fileLabel} -- the real source may have changed; update this test's anchor. Marker: ${JSON.stringify(marker)}`);
  const end = source.indexOf('\n', start);
  return source.slice(start, end === -1 ? source.length : end);
}

// Returns everything from `startMarker` up to (not including) the next occurrence of `endMarker` that
// follows it. Both markers must be unique, already-present text in the real file (verified when this
// suite was written via `grep -c -F` against the live file - see the comment above each call site).
function extractBetween(source, startMarker, endMarker, fileLabel) {
  const start = source.indexOf(startMarker);
  if (start === -1) throw new Error(`extractBetween: start marker not found in ${fileLabel} -- the real source may have changed; update this test's anchor. Marker: ${JSON.stringify(startMarker)}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end === -1) throw new Error(`extractBetween: end marker not found after start marker, in ${fileLabel} -- the real source may have changed; update this test's anchor. End marker: ${JSON.stringify(endMarker)}`);
  return source.slice(start, end);
}

module.exports = { readIndexSource, readAdminHtmlSource, extractLine, extractBetween, INDEX_JS_PATH, ADMIN_HTML_PATH };
