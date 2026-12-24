'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseQuery, searchNotes, snippetAround, isHiddenPath } = require('./load');

const note = (path, mtime) => ({ path, basename: path.replace(/\.md$/, '').split('/').pop(), stat: { mtime } });

// ---- parseQuery ----

test('parseQuery splits words and lowercases', () => {
  assert.deepEqual(parseQuery('Foo  BAR'), ['foo', 'bar']);
});

test('parseQuery keeps quoted phrases together, including an unclosed quote', () => {
  assert.deepEqual(parseQuery('"red fox" jumps'), ['red fox', 'jumps']);
  assert.deepEqual(parseQuery('a "b c'), ['a', 'b c']);
});

test('parseQuery ignores blanks', () => {
  assert.deepEqual(parseQuery('   '), []);
});

// ---- searchNotes ----

test('searchNotes needs every term, in the title or the text', () => {
  const a = note('a.md', 1);
  const b = note('b.md', 2);
  const texts = new Map([['a.md', 'apple pie'], ['b.md', 'apple only']]);
  assert.deepEqual(searchNotes([a, b], texts, ['apple', 'pie']), [a]);
  assert.deepEqual(searchNotes([a, b], texts, []), []);
});

test('searchNotes lists title matches first, then newest first', () => {
  const body = note('old.md', 1);
  const newBody = note('new.md', 9);
  const title = note('apple.md', 0);
  const texts = new Map([['old.md', 'apple'], ['new.md', 'apple'], ['apple.md', '']]);
  assert.deepEqual(searchNotes([body, newBody, title], texts, ['apple']), [title, newBody, body]);
});

test('searchNotes caps results', () => {
  const files = Array.from({ length: 5 }, (_, i) => note(`n${i}.md`, i));
  const texts = new Map(files.map((f) => [f.path, 'hit']));
  assert.equal(searchNotes(files, texts, ['hit'], 3).length, 3);
});

test('snippetAround centers on the earliest match and collapses whitespace', () => {
  const text = `${'x'.repeat(100)}\n\nneedle   here ${'y'.repeat(300)}`;
  const s = snippetAround(text, ['needle', 'nothing']);
  assert.match(s, /needle here/);
  assert.doesNotMatch(s, /\s{2}/);
});

// ---- hidden folders ----

test('isHiddenPath hides the folder and everything inside it, not look-alikes', () => {
  const hidden = ['Archive', 'a/b'];
  assert.equal(isHiddenPath(hidden, 'Archive'), true);
  assert.equal(isHiddenPath(hidden, 'Archive/2020/note.md'), true);
  assert.equal(isHiddenPath(hidden, 'a/b/c'), true);
  assert.equal(isHiddenPath(hidden, 'Archive2'), false);
  assert.equal(isHiddenPath(hidden, 'a'), false);
  assert.equal(isHiddenPath([], 'anything'), false);
});
