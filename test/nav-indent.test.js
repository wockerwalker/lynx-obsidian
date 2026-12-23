'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { navIndentOf, DEFAULT_SETTINGS } = require('./load');

test('navIndentOf maps the tighter presets to their indent step', () => {
  assert.equal(navIndentOf({ navIndent: 'cozy' }), 18);
  assert.equal(navIndentOf({ navIndent: 'compact' }), 12);
});

test('Comfortable leaves the indent unset so the CSS default applies', () => {
  // The CSS default is calc(slot + gap): 24px on desktop, 32px on mobile.
  // Setting a fixed px here would change existing mobile spacing.
  assert.equal(navIndentOf({ navIndent: 'comfortable' }), null);
});

test('navIndentOf falls back to the CSS default for unknown values', () => {
  assert.equal(navIndentOf({}), null);
  assert.equal(navIndentOf({ navIndent: 'wide' }), null);
});

test('the default subfolder indent keeps the original spacing', () => {
  assert.equal(DEFAULT_SETTINGS.navIndent, 'comfortable');
  assert.equal(navIndentOf(DEFAULT_SETTINGS), null);
});
