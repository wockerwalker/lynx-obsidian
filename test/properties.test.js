'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TagIndex, PropertyIndex, propertyValues, renameKey, propertyCss, NoteStrips, LynxView, obsidian } = require('./load');

/** An index over notes given as {path: frontmatter}; editing `notes` and calling update re-reads them. */
function indexOf(notes) {
  const file = (p) => Object.assign(new obsidian.TFile(), { path: p, extension: 'md' });
  const app = {
    vault: { getMarkdownFiles: () => Object.keys(notes).map(file), getAbstractFileByPath: (p) => (p in notes ? file(p) : null) },
    metadataCache: { getFileCache: (f) => ({ frontmatter: notes[f.path] }) },
  };
  const index = new PropertyIndex(app, () => false);
  index.rebuild();
  return index;
}

test('propertyValues flattens lists, shows link names and drops empties', () => {
  assert.deepEqual(propertyValues(['[[People/Ann]]', '[[b|Bee]]', '', null, 3, false, {}]), ['Ann', 'Bee', '3', 'false']);
});

test('notes are filed by property name and value, skipping tags and aliases', () => {
  const index = indexOf({
    'a.md': { Species: 'Elf', tags: ['x'], aliases: ['y'] },
    'b.md': { species: ['elf', 'a/b'] },
    'c.md': { species: null },
  });
  assert.deepEqual(index.sortedChildren().map((n) => n.name), ['Species']);
  const species = index.tagMap.get('species');
  assert.equal(index.pathsUnder(species).size, 3);
  assert.deepEqual([...index.tagMap.get('species\nelf').files], ['a.md', 'b.md']);
  assert.equal(index.tagMap.get('species\na/b').path, 'species: a/b');
});

test('updating a note drops values and names nothing uses any more', () => {
  const notes = { 'a.md': { species: 'elf' } };
  const index = indexOf(notes);
  notes['a.md'] = { home: 'north' };
  index.update(['a.md']);
  assert.deepEqual([...index.tagMap.keys()], ['home', 'home\nnorth']);
});

test('the top of the tag tree covers every tagged note, once', () => {
  const index = new TagIndex({}, () => false);
  index.ensure('work/a').files.add('a.md');
  index.ensure('home').files.add('a.md');
  index.ensure('home').files.add('b.md');
  assert.deepEqual([...index.pathsUnder(index.tagRoot)].sort(), ['a.md', 'b.md']);
});

test('hiding a tag or property covers what is under it, not look-alikes', () => {
  const view = { s: { hiddenTags: ['work'], hiddenProperties: ['species'] } };
  const tag = (t) => LynxView.prototype.isTagHidden.call(view, t);
  const property = (k) => LynxView.prototype.isPropertyHidden.call(view, k);
  assert.deepEqual([tag('work'), tag('work/a'), tag('workshop')], [true, true, false]);
  assert.deepEqual([property('species'), property('species\nelf'), property('specie')], [true, true, false]);
});

test('renameKey keeps the order and value, and never overwrites another property', () => {
  const fm = { a: 1, Species: 'elf', b: 2 };
  assert.equal(renameKey(fm, 'species', 'Kind'), true);
  assert.deepEqual(Object.entries(fm), [['a', 1], ['Kind', 'elf'], ['b', 2]]);
  assert.equal(renameKey(fm, 'kind', 'A'), false);
  assert.equal(renameKey(fm, 'missing', 'x'), false);
  assert.equal(renameKey(fm, 'kind', 'kind'), true);
  assert.deepEqual(Object.keys(fm), ['a', 'kind', 'b']);
});

test('property rules quote names safely, and mask in a custom icon', () => {
  assert.equal(propertyCss([], {}), '');
  assert.match(propertyCss(['a "b"'], {}), /\[data-property-key="a \\"b\\""\] \{ display: none/);
  assert.match(propertyCss([], { status: '<svg a="1"/>' }), /"status"\] \.metadata-property-icon svg \{[^}]*mask: url\("data:image\/svg\+xml,%3Csvg%20a%3D%221%22%2F%3E"\)/);
});

test('unfolding properties holds for every note', () => {
  const settings = { editorTagsProps: 'subtle', editorPropsOpen: false };
  const strips = new NoteStrips({ settings, saveSoon() {}, app: {} });
  strips.refreshSoon = () => {};
  strips.fill = () => {};
  strips.collect = (file) => ({ tags: [], propCount: file.count, inCount: 0, outCount: 0 });
  const viewOf = (path, count) => {
    const classes = new Set();
    const view = {
      file: { path, count },
      contentEl: { querySelector: () => null },
      containerEl: { classList: { contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } },
    };
    strips.strips.set(view, { source: {}, preview: {}, sig: '' });
    return view;
  };
  const isOpen = (view) => view.containerEl.classList.contains('lynx-props-open');
  const show = (view) => { strips.render(view); return isOpen(view); };
  const a = viewOf('a.md', 2), b = viewOf('b.md', 1), bare = viewOf('bare.md', 0);

  strips.toggleProperties(a);
  assert.deepEqual([show(a), show(b), show(bare)], [true, true, true]);
  // A note without properties folds and unfolds them like any other.
  strips.toggleProperties(bare);
  assert.deepEqual([show(a), show(b), show(bare)], [false, false, false]);
  strips.toggleProperties(bare);
  assert.deepEqual([show(a), show(b), show(bare)], [true, true, true]);
});
