'use strict';

// Loads main.js without Obsidian or any build step: `obsidian` is a stub, and the
// functions under test are read out of the file's own scope. main.js stays untouched.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Stub {}
const obsidian = {
  Platform: { isPhone: false },
  getAllTags: () => [],
  getLinkpath: (s) => s,
  normalizePath: (s) => s,
  debounce: (fn) => fn,
  setIcon() {},
  Keymap: {},
  Notice: class { constructor(message) { obsidian.notices.push(message); } },
  notices: [],
};
for (const name of ['Plugin', 'ItemView', 'PluginSettingTab', 'SuggestModal', 'Modal', 'Menu', 'TFile', 'TFolder', 'MarkdownView']) {
  obsidian[name] = class extends Stub {};
}

const NAMES = [
  'retag', 'isTagOrChild', 'rewriteInlineTags', 'rewriteFrontmatterTags', 'frontmatterTagList',
  'tagNameError', 'folderNameError', 'newFolderPath', 'parseQuery', 'searchNotes', 'snippetAround', 'isHiddenPath', 'LynxView',
  'NoteStrips', 'TagIndex', 'PropertyIndex', 'propertyValues', 'renameKey', 'propertyCss',
];

const file = path.join(__dirname, '..', 'main.js');
const source = `${fs.readFileSync(file, 'utf8')}\nmodule.exports.__test = { ${NAMES.join(', ')} };`;
const mod = { exports: {} };
vm.compileFunction(source, ['require', 'module', 'exports'], { filename: file })(
  (id) => { if (id === 'obsidian') return obsidian; throw new Error(`unexpected require(${id})`); },
  mod, mod.exports,
);

module.exports = { ...mod.exports.__test, obsidian };
