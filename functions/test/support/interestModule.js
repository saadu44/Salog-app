'use strict';
// The INTEREST PROFILE part of functions/index.js - applySignals (what a person is after, learned from
// what they do), "bought together" (noteBoughtTogether / boughtTogetherWith) and productFacts -
// extracted byte-for-byte from the CURRENT index.js, for the modules whose routes use it (the
// marketplace's, the listings'). Globals it needs from its host: db, FieldValue, nowMs, okId.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { interestWords } = require('../../catalog');

function extractInterestSource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const NG_STATES = [', INDEX_JS_PATH),
    extractBetween(s, '// INTEREST PROFILE: what each person likes', '\nconst signalLimit = rateLimit(', INDEX_JS_PATH),
  ];
}
const interestGlobals = { interestWords };

module.exports = { extractInterestSource, interestGlobals };
