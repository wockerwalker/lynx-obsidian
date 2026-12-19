'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { navIndentOf, DEFAULT_SETTINGS } = require('./load');

test('navIndentOf maps each preset to its indent step', () => {
  assert.equal(navIndentOf({ navIndent: 'comfortable' }), 24);
  assert.equal(navIndentOf({ navIndent: 'cozy' }), 18);
  assert.equal(navIndentOf({ navIndent: 'compact' }), 12);
});

test('navIndentOf falls back to the original step for unknown values', () => {
  assert.equal(navIndentOf({}), 24);
  assert.equal(navIndentOf({ navIndent: 'wide' }), 24);
});

test('the default folder indent keeps the original spacing', () => {
  assert.equal(DEFAULT_SETTINGS.navIndent, 'comfortable');
  assert.equal(navIndentOf(DEFAULT_SETTINGS), 24);
});
