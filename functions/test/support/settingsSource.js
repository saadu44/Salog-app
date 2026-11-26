'use strict';
// Two slices of the settings code at the top of the CURRENT functions/index.js (by content - see
// extractSource.js):
//
// extractFeeGuards()    - ADMIN_ONLY_SETTINGS, settingsNotSet() and feesNotSet(): the few lines a
//                         route uses to refuse to price something while the admin has not set its
//                         fee. For a test module that supplies its OWN getSettings() (a plain object
//                         of settings) and only needs the real guard around it.
// extractSettingsBlock()- everything from DEFAULT_SETTINGS to the real getSettings(), including
//                         cleanSettings() and the one-time carry-over, for tests of the settings
//                         themselves. It reads and writes app_settings/fees through `db`.
const { extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');

const CARRY_OVER_MARKER = '\n// ---------------------------------------------------------------\n// ONE-TIME CARRY-OVER';

function extractFeeGuards(source) {
  return [
    extractLine(source, 'const ADMIN_ONLY_SETTINGS = [', INDEX_JS_PATH),
    extractBetween(source, 'const settingsNotSet = ', CARRY_OVER_MARKER, INDEX_JS_PATH),
  ].join('\n');
}

function extractSettingsBlock(source) {
  return extractBetween(source, 'const DEFAULT_SETTINGS = {', '\n// ---------------------------------------------------------------\n// PAYSTACK KEYS', INDEX_JS_PATH);
}

module.exports = { extractFeeGuards, extractSettingsBlock };
