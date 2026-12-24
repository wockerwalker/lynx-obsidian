'use strict';

/*
 * Lynx — a lean two-pane navigator for Obsidian.
 * Folders above tags on the left; uniform-height note rows on the right.
 * Plain JS, no build step: Obsidian loads this file directly.
 */

const obsidian = require('obsidian');
const {
  Plugin, ItemView, PluginSettingTab, SuggestModal, Modal, Menu, Notice, Platform,
  TFile, TFolder, MarkdownView, Keymap, getAllTags, getLinkpath, setIcon, normalizePath, debounce,
} = obsidian;

// ======================================================================
// Configuration
// ======================================================================

const VIEW_TYPE = 'lynx-view';
const VIEW_ICON = 'cat';
const FOLDER_ICON = 'folder';
const DEFAULT_TAG_ICON = 'tag';
const DRAG_MIME = 'application/x-lynx-path';
const TAG_DRAG_MIME = 'application/x-lynx-tag';
const MIN_LIST_WIDTH = 200;   // narrower than nav + this, and the panes stack (one at a time)
const MIN_NAV_WIDTH = 100;
const MAX_PREVIEWS = 2000;    // preview texts kept in memory (~1 KB each)
const MAX_THUMBNAILS = 400;   // shrunken thumbnails kept in memory (~10 KB each)

// Row geometry in px. Reaches the CSS as variables (see applyGeometry),
// so the JS height math and the stylesheet can't drift apart.
const G = Platform.isPhone
  ? {
    pad: 13, compactPad: 9, gap: 5, border: 1, maxThumb: 84, groupH: 40,
    titleSize: 15, titleLH: 20, previewSize: 13, previewLH: 18, tagsSize: 12, tagsH: 16, tagIcon: 13,
  }
  : {
    pad: 12, compactPad: 7, gap: 3, border: 1, maxThumb: 72, groupH: 34,
    titleSize: 13, titleLH: 18, previewSize: 12, previewLH: 17, tagsSize: 11, tagsH: 16, tagIcon: 12,
  };

// Notes list density presets: what each row shows
const DENSITY = {
  comfortable: { titleLines: 1, previewLines: 2, showTags: true, showImages: true },
  cozy: { titleLines: 1, previewLines: 1, showTags: true, showImages: false },
  compact: { titleLines: 1, previewLines: 0, showTags: false, showImages: false },
};
const DENSITY_OPTIONS = { comfortable: 'Comfortable', cozy: 'Cozy', compact: 'Compact' };
const layoutOf = (s) => DENSITY[s.density] || DENSITY.comfortable;

const DEFAULT_SETTINGS = {
  // Navigation
  showSearch: true,
  showFolders: true,
  showNavTags: true,
  showProperties: false,
  hiddenTags: [],        // lowercased tag paths Lynx doesn't show, nested tags included
  hiddenProperties: [],  // lowercased property names Lynx doesn't show
  // Notes list
  density: 'comfortable',
  sortOrder: 'modified-desc',
  groupBy: 'none',
  // Editor
  editorTags: true,      // tags above the note title
  editorLinks: true,     // links count above the note title
  editorProps: false,    // show the properties block (hidden by default)
  // Interface: parts of Obsidian's own window (classes in INTERFACE_CLASSES)
  vaultSwitcherVisible: true,
  statusBarVisible: true,
  tabBarVisible: true,
  breadcrumbVisible: true, // desktop: the note's path in the editor header
  scrollbarsVisible: true,
  // State
  navWidth: 180,
  tagIcons: {},          // lowercased tag path (no '#') -> icon id
  folderIcons: {},       // folder path -> icon id
  propertyIcons: {},     // lowercased property name -> icon id
  expandedFolders: [],
  expandedTags: [],
  expandedProperties: [],
  propertiesExpanded: false, // the `properties` parent
  vaultCollapsed: false, // the vault-name parent at the top of the folder tree
  hiddenFolders: [],     // folder paths Lynx ignores, subfolders included
  pinned: [],            // file paths kept at the top of any list they're in
  selection: null,       // {type:'all'} | {type:'folder', path} | {type:'tag', key} | {type:'untagged'} | {type:'property', key} | {type:'tagged'} | {type:'propertied'}
};

// Interface setting -> class that hides that part while it's off (rules in styles.css)
const INTERFACE_CLASSES = {
  vaultSwitcherVisible: 'lynx-hide-vault-switcher',
  statusBarVisible: 'lynx-hide-status-bar',
  tabBarVisible: 'lynx-hide-tab-bar',
  breadcrumbVisible: 'lynx-hide-breadcrumb',
  scrollbarsVisible: 'lynx-hide-scrollbars',
};

const SORT_OPTIONS = {
  'modified-desc': 'Modified (newest first)',
  'modified-asc': 'Modified (oldest first)',
  'created-desc': 'Created (newest first)',
  'created-asc': 'Created (oldest first)',
  'title-asc': 'Title (A–Z)',
  'title-desc': 'Title (Z–A)',
};

const GROUP_OPTIONS = { none: 'None', date: 'Date', folder: 'Folder' };

// ======================================================================
// Small helpers
// ======================================================================

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const DAY = 86400000;

/** Get from a Map and mark as most recently used (Maps keep insertion order). */
function lruGet(map, key) {
  if (!map.has(key)) return undefined;
  const value = map.get(key);
  map.delete(key);
  map.set(key, value);
  return value;
}

/** Set as most recently used; evict the oldest entries past max (onEvict gets each value). */
function lruSet(map, key, value, max, onEvict) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    onEvict?.(map.get(oldest), oldest);
    map.delete(oldest);
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * Write options that keep a note's place in date order. Modified moves 2 seconds on (never past
 * now) so sync tools that go by modified time still see the edit and treat it as the newer copy.
 */
function keepDates(file) {
  const { mtime, ctime } = file.stat;
  return { mtime: Math.max(mtime, Math.min(mtime + 2000, Date.now())), ctime };
}

/** "1 note", "3 notes". */
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Paths from a and b inclusive, in list order (either may come first). */
function rangeBetween(paths, a, b) {
  let i = paths.indexOf(a);
  let j = paths.indexOf(b);
  if (j < 0) return [];
  if (i < 0) i = j;
  if (i > j) [i, j] = [j, i];
  return paths.slice(i, j + 1);
}

/** Add a menu item: title, icon, click handler. */
function addMenuItem(menu, title, icon, onClick) {
  return menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(onClick));
}

/** Log an error and tell the user briefly. */
function reportError(message, err) {
  console.error(`Lynx: ${message}`, err);
  new Notice(`${message}: ${err?.message ?? err}`);
}

// ======================================================================
// Files
// ======================================================================

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'flac', 'ogg', 'oga', 'opus', '3gp']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv']);
// Raster formats worth shrinking. SVG is already small; GIF would lose animation.
const SCALABLE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'bmp']);

const KIND_ICONS = {
  image: 'image', audio: 'audio-lines', video: 'film', pdf: 'file-text',
  canvas: 'layout-dashboard', base: 'table', other: 'file',
};

/** Broad kind of a file, for its row's icon and label. */
function fileKind(ext) {
  ext = ext.toLowerCase();
  if (ext === 'md') return 'note';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (ext === 'pdf' || ext === 'canvas' || ext === 'base') return ext;
  return 'other';
}

/** Whether a path is a hidden folder or inside one. */
function isHiddenPath(hidden, path) {
  return hidden.some((h) => path === h || path.startsWith(`${h}/`));
}

/** Error message for a folder name, or null when it's usable. Shared by rename and new-folder. */
function folderNameError(name) {
  if (!name) return 'Enter a folder name.';
  if (/[\\/:]/.test(name)) return 'Folder names can’t contain / \\ or :';
  return null;
}

/** Path of a new folder called `name` inside the folder at `parentPath` ('/' is the vault root). */
function newFolderPath(parentPath, name) {
  return !parentPath || parentPath === '/' ? name : `${parentPath}/${name}`;
}

/** Parent folders read as open or stacked; the icon replaces a chevron. A custom icon always wins. */
function folderIcon(custom, hasChildren, expanded) {
  return custom || (!hasChildren ? FOLDER_ICON : expanded ? 'folder-open' : 'folders');
}

/** Parent tags show a stack when collapsed; a custom icon always wins. */
function tagIcon(custom, hasChildren, expanded) {
  return custom || (hasChildren && !expanded ? 'tags' : DEFAULT_TAG_ICON);
}

/** Whether Obsidian (or a plugin) can open a file; others open in their default app. */
function opensInObsidian(app, file) {
  if (fileKind(file.extension) !== 'other') return true;
  return app.viewRegistry?.isExtensionRegistered?.(file.extension.toLowerCase()) ?? false;
}

/** Plain-text preview: no frontmatter, code, headings, embeds or markdown syntax. */
function extractPreview(text, cache) {
  const fmEnd = cache?.frontmatterPosition?.end?.offset;
  if (typeof fmEnd === 'number') text = text.slice(fmEnd);
  return text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(~~~|$)/g, ' ')
    .replace(/%%[\s\S]*?(%%|$)/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s.*$/gm, ' ')
    .replace(/^\s*>\s*\[![^\]]*\][+-]?.*$/gm, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
    .replace(/\[\[([^\]#|]*)[^\]]*\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/\*\*|__|~~|==|`/g, '')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

/**
 * Image to show for a row: the file itself if it's an image, else a note's first
 * embedded image. {src} for web images, {src, file} for vault images, or null.
 */
function thumbnailFor(app, file) {
  if (fileKind(file.extension) === 'image') return { src: app.vault.getResourcePath(file), file };
  if (file.extension !== 'md') return null;
  for (const e of app.metadataCache.getFileCache(file)?.embeds ?? []) {
    const link = e.link || '';
    if (/^https?:\/\//i.test(link)) {
      if (IMAGE_EXTS.has(link.split(/[?#]/)[0].split('.').pop().toLowerCase())) return { src: link };
      continue;
    }
    const dest = app.metadataCache.getFirstLinkpathDest(link.split('#')[0], file.path);
    if (dest && IMAGE_EXTS.has(dest.extension.toLowerCase())) {
      return { src: app.vault.getResourcePath(dest), file: dest };
    }
  }
  return null;
}

/**
 * Drop whole items off the end of a row's tag line until it and a '···' fit. An item too
 * long to fit even alone is kept and clipped. Safe to run again when the width changes.
 */
function fitRowTags(el) {
  el.querySelector('.lynx-row-more')?.remove();
  const items = Array.from(el.querySelectorAll('.lynx-row-tag'));
  for (const item of items) item.classList.remove('is-overflowed', 'is-clipped');
  if (!el.clientWidth || el.scrollWidth <= el.clientWidth) return; // not laid out, or all fits
  el.createSpan({ cls: 'lynx-row-more', text: '···' });
  for (let i = items.length - 1; i > 0 && el.scrollWidth > el.clientWidth; i--) items[i].classList.add('is-overflowed');
  if (el.scrollWidth > el.clientWidth) items[0].classList.add('is-clipped');
}

// ======================================================================
// Tags
// ======================================================================

/** Unique tags on a file, original casing, without '#', alphabetical by the name shown (the last part). */
function fileTags(app, file) {
  const cache = app.metadataCache.getFileCache(file);
  if (!cache) return [];
  const seen = new Set();
  const out = [];
  for (const t of getAllTags(cache) || []) {
    const name = t.replace(/^#/, '');
    const k = name.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(name); }
  }
  const leaf = (t) => t.slice(t.lastIndexOf('/') + 1);
  return out.sort((a, b) => collator.compare(leaf(a), leaf(b)) || collator.compare(a, b));
}

/** A frontmatter tags value (list, or comma/space-separated string) as a list of bare tags. */
function frontmatterTagList(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : String(value).split(/[,\s]+/).filter(Boolean);
  return list.map((t) => String(t).replace(/^#/, ''));
}

/** Add a tag to notes (in frontmatter, keeping dates); one notice sums it up. */
async function addTagTo(app, files, tagPath, quiet = false) {
  const key = tagPath.toLowerCase();
  const notes = files.filter((f) => f.extension === 'md');
  if (!notes.length) { new Notice('Only Markdown notes can be tagged.'); return; }
  const todo = notes.filter((f) => !fileTags(app, f).some((t) => t.toLowerCase() === key));
  if (!todo.length) {
    new Notice(notes.length === 1 ? `${notes[0].basename} already has #${tagPath}` : `All already have #${tagPath}`);
    return;
  }
  let tagged = 0;
  for (const file of todo) {
    try {
      await app.fileManager.processFrontMatter(file, (fm) => {
        const tags = frontmatterTagList(fm.tags ?? fm.tag);
        delete fm.tag;
        fm.tags = [...tags, tagPath];
      }, keepDates(file));
      tagged++;
    } catch (err) {
      reportError(`Couldn't tag ${file.basename}`, err);
    }
  }
  if (tagged && !quiet) new Notice(`Tagged ${tagged === 1 && todo.length === 1 ? todo[0].basename : plural(tagged, 'note')} → #${tagPath}`);
}

/** Is this tag in the note's frontmatter (rather than only inline in the text)? */
function hasFrontmatterTag(app, file, tag) {
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  const key = tag.toLowerCase();
  return frontmatterTagList(fm?.tags ?? fm?.tag).some((t) => t.toLowerCase() === key);
}

/** Remove a tag from a note's frontmatter, keeping dates. */
async function removeFrontmatterTag(app, file, tag) {
  const key = tag.toLowerCase();
  try {
    await app.fileManager.processFrontMatter(file, (fm) => {
      const tags = frontmatterTagList(fm.tags ?? fm.tag).filter((t) => t.toLowerCase() !== key);
      delete fm.tag;
      if (tags.length) fm.tags = tags; else delete fm.tags;
    }, keepDates(file));
  } catch (err) {
    reportError(`Couldn't untag ${file.basename}`, err);
  }
}

/** Is `tag` the tag `key` or nested under it (case-insensitive)? */
function isTagOrChild(tag, key) {
  const lower = tag.replace(/^#/, '').toLowerCase();
  return lower === key || lower.startsWith(`${key}/`);
}

/**
 * Where `tag` goes when tag `key` (and everything nested under it) becomes `newPath`:
 * the new path, '' when `newPath` is '' (deleting), or null if `tag` isn't affected.
 */
function retag(tag, key, newPath) {
  if (!isTagOrChild(tag, key)) return null;
  return newPath && newPath + tag.replace(/^#/, '').slice(key.length);
}

/**
 * Rewrite inline #tags in `text` using the metadata cache's tag positions. `map` takes a
 * bare tag and returns its new path, '' to drop the # (the word stays), or null to leave it.
 */
function rewriteInlineTags(text, cacheTags, map) {
  const edits = (cacheTags || [])
    .map((t) => ({ t, next: map(t.tag.slice(1)) }))
    .filter((x) => x.next !== null)
    .sort((a, b) => b.t.position.start.offset - a.t.position.start.offset); // back to front
  for (const { t, next } of edits) {
    const { start, end } = t.position;
    if (text.slice(start.offset, end.offset) !== t.tag) continue; // file changed since indexing
    text = text.slice(0, start.offset) + (next ? `#${next}` : t.tag.slice(1)) + text.slice(end.offset);
  }
  return text;
}

/** Rewrite a frontmatter object's tags (tags or tag field) with `map` as above; '' drops a tag. Returns true if changed. */
function rewriteFrontmatterTags(fm, map) {
  let changed = false;
  for (const field of ['tags', 'tag']) {
    if (fm[field] == null) continue;
    const list = frontmatterTagList(fm[field]);
    const next = [...new Set(list.map((t) => map(t) ?? t).filter(Boolean))];
    if (next.length === list.length && next.every((t, i) => t === list[i])) continue;
    if (next.length) fm[field] = next; else delete fm[field];
    changed = true;
  }
  return changed;
}

/** Problem with a proposed tag path, or null. */
function tagNameError(v) {
  const bare = v.replace(/^#/, '');
  if (!bare) return 'Enter a tag name.';
  if (/[\s,#]/.test(bare)) return 'Tags can’t contain spaces, commas or #.';
  if (bare.split('/').some((p) => !p)) return 'Tags can’t have empty parts around “/”.';
  if (/^\d+$/.test(bare.split('/').pop())) return 'Tags need at least one non-number character.';
  return null;
}

/**
 * Tag tree plus the notes under each tag. Built once with a full scan, then
 * kept current by re-indexing only the notes that changed.
 * Node: {name, path, key, children: Map, files: Set<path>, parent, childKey}
 */
class TagIndex {
  constructor(app, isHidden) {
    this.app = app;
    this.isHidden = isHidden;
    this.clear();
  }

  clear() {
    this.tagRoot = { children: new Map(), parent: null };
    this.tagMap = new Map();   // lowercased tag path -> node
    this.untagged = new Set(); // note paths with no tags
    this.byFile = new Map();   // note path -> keys of the tags it's filed under
  }

  rebuild() {
    this.clear();
    for (const f of this.app.vault.getMarkdownFiles()) this.add(f);
  }

  update(paths) {
    for (const p of paths) {
      this.remove(p);
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f instanceof TFile && f.extension === 'md') this.add(f);
    }
  }

  add(file) {
    if (this.isHidden(file.path)) return;
    const tags = fileTags(this.app, file);
    if (!tags.length) { this.untagged.add(file.path); return; }
    const keys = [];
    for (const t of tags) {
      const node = this.ensure(t);
      if (!node) continue;
      node.files.add(file.path);
      keys.push(node.key);
    }
    this.byFile.set(file.path, keys);
  }

  remove(path) {
    this.untagged.delete(path);
    const keys = this.byFile.get(path);
    if (!keys) return;
    this.byFile.delete(path);
    for (const k of keys) {
      const node = this.tagMap.get(k);
      if (!node) continue;
      node.files.delete(path);
      this.prune(node);
    }
  }

  /** Paths of notes under this node or any nested under it; the root (no files of its own) gives them all. */
  pathsUnder(node) {
    const paths = new Set();
    const collect = (n) => { n.files?.forEach((p) => paths.add(p)); n.children.forEach(collect); };
    collect(node);
    return paths;
  }

  /** Child tags, alphabetically. */
  sortedChildren(node = this.tagRoot) {
    return [...node.children.values()].sort((a, b) => collator.compare(a.name, b.name));
  }

  /** Find or create the node for a tag path like "re/art"; null for an empty tag. */
  ensure(tag) {
    let node = this.tagRoot;
    let path = '';
    for (const part of tag.split('/').filter(Boolean)) {
      path = path ? `${path}/${part}` : part;
      const childKey = part.toLowerCase();
      let child = node.children.get(childKey);
      if (!child) {
        child = { name: part, path, key: path.toLowerCase(), children: new Map(), files: new Set(), parent: node, childKey };
        node.children.set(childKey, child);
        this.tagMap.set(child.key, child);
      }
      node = child;
    }
    return node === this.tagRoot ? null : node;
  }

  /** Drop tags left with no notes and no child tags, walking up the tree. */
  prune(node) {
    while (node && node !== this.tagRoot && !node.files.size && !node.children.size) {
      node.parent.children.delete(node.childKey);
      this.tagMap.delete(node.key);
      node = node.parent;
    }
  }
}

// Tags have their own section; the other two are Obsidian's plumbing rather than things to browse.
const SKIPPED_PROPERTIES = new Set(['tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass']);

/** A property's values as display strings; links show as their alias or note name. */
function propertyValues(value) {
  return [value].flat()
    .filter((v) => ['string', 'number', 'boolean'].includes(typeof v))
    .map((v) => String(v).replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, link, alias) => alias || link.split('/').pop()).trim())
    .filter(Boolean);
}

/**
 * A property's icon: the one set in Lynx, else the one Obsidian's properties editor gives its
 * type (undocumented, hence the fallback).
 */
function propertyIcon(app, name, custom) {
  return custom || app.metadataTypeManager?.getTypeInfo?.(name)?.expected?.icon || 'list';
}

/**
 * Rename a frontmatter key in place, keeping the order; `from` is lowercased. Returns whether it did:
 * not when the key is missing, or `to` already names another one, whose value would be lost.
 */
function renameKey(fm, from, to) {
  const keys = Object.keys(fm);
  const old = keys.find((k) => k.toLowerCase() === from);
  if (old === undefined || keys.some((k) => k !== old && k.toLowerCase() === to.toLowerCase())) return false;
  const entries = Object.entries(fm);
  for (const k of keys) delete fm[k];
  for (const [k, v] of entries) fm[k === old ? to : k] = v;
  return true;
}

/**
 * TagIndex's tree, two levels deep: property names, then their values. A note is
 * filed under the name even when the property is empty.
 */
class PropertyIndex extends TagIndex {
  add(file) {
    if (this.isHidden(file.path)) return;
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const keys = new Set();
    const under = (parent, name, path) => {
      const childKey = name.toLowerCase();
      let node = parent.children.get(childKey);
      if (!node) {
        // Joined with a newline, since names and values may themselves contain "/".
        const key = parent.key ? `${parent.key}\n${childKey}` : childKey;
        node = { name, path, key, children: new Map(), files: new Set(), parent, childKey };
        parent.children.set(childKey, node);
        this.tagMap.set(key, node);
      }
      node.files.add(file.path);
      keys.add(node.key);
      return node;
    };
    for (const [property, value] of Object.entries(frontmatter || {})) {
      if (SKIPPED_PROPERTIES.has(property.toLowerCase())) continue;
      const node = under(this.tagRoot, property, property);
      for (const v of propertyValues(value)) under(node, v, `${property}: ${v}`);
    }
    if (keys.size) this.byFile.set(file.path, [...keys]);
  }
}

// ======================================================================
// List building
// ======================================================================

function rowGeometry(settings) {
  const s = layoutOf(settings);
  const content =
    G.titleLH * s.titleLines +
    (s.previewLines > 0 ? G.gap + G.previewLH * s.previewLines : 0) +
    (s.showTags ? G.gap + G.tagsH : 0);
  const compact = settings.density === 'compact';
  const pad = compact ? G.compactPad : G.pad;
  return {
    pad,
    rowH: pad * 2 + content + (compact ? 0 : G.border),
    thumb: Math.min(content, G.maxThumb),
  };
}

/**
 * Returns a function mapping a timestamp to its date bucket {key, label, rank}
 * (larger rank = newer). Boundaries are computed once per list, and month/year
 * buckets are memoized, so grouping costs a few comparisons per note.
 */
function makeDateGrouper(now = new Date()) {
  const thisYear = now.getFullYear();
  const today = new Date(thisYear, now.getMonth(), now.getDate()).getTime();
  const fixed = [
    { min: today, key: 'today', label: 'Today' },
    { min: today - DAY, key: 'yesterday', label: 'Yesterday' },
    { min: today - 7 * DAY, key: '7d', label: 'Previous 7 days' },
    { min: today - 30 * DAY, key: '30d', label: 'Previous 30 days' },
  ].map((b) => ({ ...b, rank: b.min }));
  const monthStarts = Array.from({ length: 12 }, (_, m) => new Date(thisYear, m, 1).getTime());
  const memo = new Map();
  return (ts) => {
    for (const b of fixed) if (ts >= b.min) return b;
    let k;
    if (ts >= monthStarts[0]) {
      let m = 11;
      while (ts < monthStarts[m]) m--;
      k = `m${m}`;
      if (!memo.has(k)) {
        const label = new Date(monthStarts[m]).toLocaleString(undefined, { month: 'long' });
        memo.set(k, { key: k, label, rank: monthStarts[m] });
      }
    } else {
      const y = new Date(ts).getFullYear();
      k = `y${y}`;
      if (!memo.has(k)) memo.set(k, { key: k, label: String(y), rank: new Date(y, 0, 1).getTime() });
    }
    return memo.get(k);
  };
}

/** Sort files in place by a SORT_OPTIONS key. */
function sortFiles(files, sortOrder) {
  const [field, dir] = sortOrder.split('-');
  const m = dir === 'asc' ? 1 : -1;
  const stat = field === 'created' ? 'ctime' : 'mtime';
  return files.sort((a, b) =>
    field === 'title' ? m * collator.compare(a.basename, b.basename) : m * (a.stat[stat] - b.stat[stat]));
}

/**
 * List entries with pinned files first, above any group headers. Both halves
 * keep the sort order; only the rest is grouped.
 */
function buildEntries(files, groupBy, sortOrder, pinned) {
  const top = files.filter((f) => pinned.has(f.path));
  return [
    ...top.map((file) => ({ kind: 'file', key: file.path, file })),
    ...groupEntries(files.filter((f) => !pinned.has(f.path)), groupBy, sortOrder),
  ];
}

/**
 * Turn a sorted file list into list entries, optionally with group headers.
 * Files keep their sort order inside each group.
 */
function groupEntries(files, groupBy, sortOrder) {
  const plain = () => files.map((file) => ({ kind: 'file', key: file.path, file }));
  if (groupBy === 'none' || !files.length) return plain();

  const [field, dir] = sortOrder.split('-');
  const dateGroup = makeDateGrouper();
  const groups = new Map();
  for (const file of files) {
    let g;
    if (groupBy === 'date') {
      g = dateGroup(field === 'created' ? file.stat.ctime : file.stat.mtime);
    } else {
      const p = file.parent?.path ?? '/';
      g = { key: p, label: p === '/' ? 'Vault root' : p, rank: p };
    }
    if (!groups.has(g.key)) groups.set(g.key, { ...g, files: [] });
    groups.get(g.key).files.push(file);
  }

  const list = [...groups.values()];
  if (groupBy === 'date') {
    const oldestFirst = field !== 'title' && dir === 'asc';
    list.sort((a, b) => (oldestFirst ? a.rank - b.rank : b.rank - a.rank));
  } else {
    if (list.length === 1) return plain(); // one folder: a header adds nothing
    list.sort((a, b) => collator.compare(a.rank, b.rank));
  }

  const entries = [];
  for (const g of list) {
    entries.push({ kind: 'group', key: `group:${g.key}`, label: g.label });
    for (const file of g.files) entries.push({ kind: 'file', key: file.path, file });
  }
  return entries;
}

// ======================================================================
// Thumbnails
// ======================================================================

const SKIPPED = Symbol('skipped');

/**
 * In-memory thumbnails: each vault image is decoded once, shrunk to the
 * thumbnail's pixel size, and kept as a small blob URL. The most recently used
 * MAX_THUMBNAILS are kept; older ones are freed.
 * A result of null means "use the original" (already small, or shrinking failed);
 * undefined means the work was skipped because no row needed it any more.
 */
class ThumbnailCache {
  constructor(app, concurrency = 2, max = MAX_THUMBNAILS) {
    this.app = app;
    this.concurrency = concurrency;
    this.max = max;
    this.ready = new Map();   // key -> blob URL | null, least recently used first
    this.pending = new Map(); // key -> {promise, wanted: [() => boolean]}
    this.latest = new Map();  // image path -> its newest key, to free stale URLs
    this.queue = [];
    this.active = 0;
  }

  key(file, px) {
    return `${file.path}|${file.stat.mtime}|${px}`;
  }

  /** Finished result for this size: URL, null, or undefined if not made yet. */
  peek(file, px) {
    return lruGet(this.ready, this.key(file, px));
  }

  /**
   * isWanted is checked when the job reaches the front of the queue: if no
   * caller still wants it (its row scrolled away), the decode is skipped.
   */
  load(file, px, isWanted = () => true) {
    const k = this.key(file, px);
    if (this.ready.has(k)) return Promise.resolve(lruGet(this.ready, k));
    const pending = this.pending.get(k);
    if (pending) { pending.wanted.push(isWanted); return pending.promise; }
    const entry = { wanted: [isWanted] };
    entry.promise = this.enqueue(() => (entry.wanted.some((w) => w()) ? this.make(file, px) : SKIPPED))
      .then((url) => {
        this.pending.delete(k);
        if (url === SKIPPED) return undefined;
        this.forgetOlder(file.path, k);
        lruSet(this.ready, k, url, this.max, (old) => { if (old) URL.revokeObjectURL(old); });
        return url;
      });
    this.pending.set(k, entry);
    return entry.promise;
  }

  /** Free the thumbnail made from an older version of this image. */
  forgetOlder(path, k) {
    const old = this.latest.get(path);
    if (old && old !== k) {
      const url = this.ready.get(old);
      if (url) URL.revokeObjectURL(url);
      this.ready.delete(old);
    }
    this.latest.set(path, k);
  }

  enqueue(task) {
    return new Promise((resolve) => {
      this.queue.push({ task, resolve });
      this.pump();
    });
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const { task, resolve } = this.queue.shift();
      this.active++;
      Promise.resolve()
        .then(task)
        .catch(() => null)
        .then((result) => {
          this.active--;
          resolve(result);
          this.pump();
        });
    }
  }

  async make(file, px) {
    const data = await this.app.vault.readBinary(file);
    const bitmap = await createImageBitmap(new Blob([data]));
    try {
      // Scale so the short side fills the square thumbnail (shown with object-fit: cover).
      const scale = px / Math.min(bitmap.width, bitmap.height);
      if (scale >= 1) return null;
      const canvas = activeDocument.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.85));
      return blob ? URL.createObjectURL(blob) : null;
    } finally {
      bitmap.close?.();
    }
  }

  clear() {
    for (const url of this.ready.values()) if (url) URL.revokeObjectURL(url);
    this.ready.clear();
    this.pending.clear();
    this.latest.clear();
    this.queue.length = 0;
  }
}

// ======================================================================
// Dialogs
// ======================================================================

/**
 * Every icon in a scrollable grid, with a search box on top. Icons draw only
 * as they scroll into view, so opening it stays quick. When the tag or folder has a
 * custom icon, a button resets it to the default.
 */
const HOVER_SOURCE = 'lynx';

class IconPicker extends Modal {
  constructor(app, current, onPick) {
    super(app);
    this.current = current;
    this.onPick = onPick;
    const ids = typeof obsidian.getIconIds === 'function' ? obsidian.getIconIds() : [];
    this.ids = [...new Set(ids.map((i) => i.replace(/^lucide-/, '')))].sort();
  }

  onOpen() {
    this.modalEl.addClass('lynx-icon-modal');
    this.setTitle('Icon');
    const { contentEl } = this;
    const bar = contentEl.createDiv('lynx-icon-bar');
    const input = bar.createEl('input', { type: 'search', placeholder: `Search ${this.ids.length} icons…` });
    if (this.current) {
      const reset = bar.createEl('button', { text: 'Default' });
      reset.addEventListener('click', () => this.choose(null));
    }
    this.grid = contentEl.createDiv('lynx-icon-grid');
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        setIcon(e.target, e.target.dataset.icon);
        this.observer.unobserve(e.target);
      }
    }, { root: this.grid, rootMargin: '200px' });

    input.addEventListener('input', () => this.render(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const first = this.grid.querySelector('.lynx-icon-cell');
      if (first) this.choose(first.dataset.icon);
    });
    this.render('');
    this.grid.querySelector('.is-active')?.scrollIntoView({ block: 'center' });
    // Phones: no focus, so the keyboard doesn't cover the grid on open.
    if (!Platform.isMobile) window.setTimeout(() => input.focus(), 0);
  }

  render(q) {
    q = q.toLowerCase().trim();
    this.observer.disconnect();
    this.grid.empty();
    const hits = q ? this.ids.filter((i) => i.includes(q)) : this.ids;
    if (!hits.length) { this.grid.createDiv({ cls: 'lynx-icon-empty', text: 'No icons found' }); return; }
    for (const id of hits) {
      const cell = this.grid.createDiv({ cls: 'lynx-icon-cell clickable-icon', attr: { 'aria-label': id, 'data-icon': id } });
      if (id === this.current) cell.addClass('is-active');
      cell.addEventListener('click', () => this.choose(id));
      this.observer.observe(cell);
    }
    this.grid.scrollTop = 0;
  }

  choose(id) {
    this.close();
    this.onPick(id);
  }

  onClose() {
    this.observer?.disconnect();
    this.contentEl.empty();
  }
}

/** Modal with a row of buttons; content is cleared on close. */
class Dialog extends Modal {
  /** Add a button to the bottom row; clicking runs onClick. */
  addButton(text, cls, onClick) {
    this.buttonsEl ??= this.contentEl.createDiv('modal-button-container');
    const button = this.buttonsEl.createEl('button', { text, cls });
    button.addEventListener('click', onClick);
    return button;
  }

  onClose() {
    this.contentEl.empty();
    this.buttonsEl = null;
  }
}

/** Single-field dialog. validate(value) returns an error message or null. */
class RenameModal extends Dialog {
  constructor(app, { title, value, validate, onSubmit, submitText = 'Rename' }) {
    super(app);
    Object.assign(this, { titleText: title, value, validate, onSubmit, submitText });
  }

  onOpen() {
    const { contentEl } = this;
    this.setTitle(this.titleText);
    const input = contentEl.createEl('input', { type: 'text', value: this.value, cls: 'lynx-rename-input' });
    const error = contentEl.createDiv('lynx-rename-error');
    const submit = () => {
      const v = input.value.trim();
      if (this.value && v === this.value) { this.close(); return; }
      const msg = this.validate(v);
      if (msg) { error.setText(msg); return; }
      this.close();
      this.onSubmit(v);
    };
    this.addButton(this.submitText, 'mod-cta', submit);
    this.addButton('Cancel', '', () => this.close());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
    });
    input.addEventListener('input', () => error.setText(''));
    window.setTimeout(() => { input.focus(); input.select(); }, 0);
  }
}

/** Yes/no dialog for something destructive. */
class ConfirmModal extends Dialog {
  constructor(app, { title, text, action, onConfirm }) {
    super(app);
    Object.assign(this, { titleText: title, text, action, onConfirm });
  }

  onOpen() {
    this.setTitle(this.titleText);
    this.contentEl.createEl('p', { text: this.text });
    const ok = this.addButton(this.action, 'mod-warning', () => { this.close(); this.onConfirm(); });
    this.addButton('Cancel', '', () => this.close());
    window.setTimeout(() => ok.focus(), 0);
  }
}

/** Pick a folder by typing part of its path. */
class FolderPicker extends SuggestModal {
  constructor(app, isHidden, onPick) {
    super(app);
    this.onPick = onPick;
    this.folders = app.vault.getAllLoadedFiles()
      .filter((f) => f instanceof TFolder && !isHidden(f.path))
      .sort((a, b) => collator.compare(a.path, b.path));
    this.setPlaceholder('Move to folder…');
  }

  getSuggestions(q) {
    q = q.toLowerCase().trim();
    return this.folders.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 200);
  }

  renderSuggestion(folder, el) {
    el.setText(folder.isRoot() ? 'Vault root' : folder.path);
  }

  onChooseSuggestion(folder) {
    this.onPick(folder);
  }
}

// ======================================================================
// Search
// ======================================================================

const MAX_RESULTS = 200;

/** Search terms: words, or "quoted phrases", lowercased. */
function parseQuery(q) {
  const terms = [];
  for (const m of q.toLowerCase().matchAll(/"([^"]+)"?|(\S+)/g)) {
    const t = (m[1] ?? m[2]).trim();
    if (t) terms.push(t);
  }
  return terms;
}

/**
 * Notes matching every term, in the title or anywhere in the text.
 * Title matches first, then most recently modified.
 */
function searchNotes(files, texts, terms, max = MAX_RESULTS) {
  if (!terms.length) return [];
  const hits = [];
  for (const file of files) {
    const title = file.basename.toLowerCase();
    const text = texts.get(file.path) ?? '';
    if (!terms.every((t) => title.includes(t) || text.includes(t))) continue;
    hits.push({ file, inTitle: terms.every((t) => title.includes(t)) });
  }
  hits.sort((a, b) => (b.inTitle - a.inTitle) || (b.file.stat.mtime - a.file.stat.mtime));
  return hits.slice(0, max).map((h) => h.file);
}

/** A short stretch of text around the first match, whitespace collapsed. */
function snippetAround(text, terms, before = 40, length = 160) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return '';
  const start = Math.max(0, at - before);
  const piece = text.slice(start, start + length).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + piece;
}

/** Fill el with text, wrapping each occurrence of a term in <mark>. */
function highlightInto(el, text, terms) {
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  text.split(re).forEach((part, i) => {
    if (!part) return;
    if (i % 2) el.createEl('mark', { text: part }); else el.appendText(part);
  });
}

/**
 * Full text of every note, lowercased, for search. Built on first search,
 * then kept current from vault events.
 */
class SearchIndex {
  constructor(app, isHidden) {
    this.app = app;
    this.isHidden = isHidden;
    this.texts = new Map(); // note path -> lowercased text
    this.ready = null;      // promise, once building has started
    this.loaded = false;
  }

  load() {
    this.ready ??= this.build();
    return this.ready;
  }

  async build() {
    const files = this.app.vault.getMarkdownFiles();
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(files.slice(i, i + 64).map((f) => this.read(f)));
    }
    this.loaded = true;
  }

  async read(file) {
    try {
      this.texts.set(file.path, (await this.app.vault.cachedRead(file)).toLowerCase());
    } catch {
      this.texts.delete(file.path);
    }
  }

  /** Follow vault changes for the plugin's lifetime. */
  attach(plugin) {
    const { vault } = this.app;
    plugin.registerEvent(vault.on('create', (f) => this.changed(f)));
    plugin.registerEvent(vault.on('modify', (f) => this.changed(f)));
    plugin.registerEvent(vault.on('delete', (f) => this.deleted(f)));
    plugin.registerEvent(vault.on('rename', (f, oldPath) => this.renamed(f, oldPath)));
    plugin.register(() => this.clear());
  }

  // Vault events. Ignored until the first search starts the index.
  changed(file) {
    if (this.ready && file instanceof TFile && file.extension === 'md') this.read(file);
  }

  deleted(file) {
    this.texts.delete(file.path);
  }

  renamed(file, oldPath) {
    if (!this.ready) return;
    if (file instanceof TFolder) {
      // Move the texts of every note inside, keyed by their new paths.
      const prefix = `${oldPath}/`;
      for (const [p, text] of [...this.texts]) {
        if (!p.startsWith(prefix)) continue;
        this.texts.delete(p);
        this.texts.set(file.path + p.slice(oldPath.length), text);
      }
      return;
    }
    this.texts.delete(oldPath);
    this.changed(file);
  }

  search(query) {
    const files = this.app.vault.getMarkdownFiles().filter((f) => !this.isHidden(f.path));
    return searchNotes(files, this.texts, parseQuery(query));
  }

  clear() {
    this.texts.clear();
    this.ready = null;
    this.loaded = false;
  }
}

/** Omnisearch's API, or null when the plugin isn't installed and enabled. */
function omnisearchApi(app) {
  return app.plugins?.plugins?.omnisearch?.api ?? null;
}

/** Type to find notes by title or text; pick one to open it. */
class SearchModal extends SuggestModal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.index = plugin.search;
    this.omni = omnisearchApi(plugin.app);
    this.token = 0;
    this.last = [];
    this.limit = MAX_RESULTS;
    this.setPlaceholder(this.omni ? 'Omnisearch notes' : 'Search notes');
    this.modalEl.addClass('lynx-search-modal');
  }

  onOpen() {
    super.onOpen();
    if (!this.omni && !this.index.loaded) {
      // Re-run the current query once every note has been read.
      this.index.load().then(() => this.inputEl.dispatchEvent(new Event('input')));
    }
  }

  getSuggestions(query) {
    this.terms = parseQuery(query);
    if (!this.terms.length) { this.emptyStateText = 'Type to search notes'; return []; }
    if (this.omni) return this.omniSuggestions(query);
    if (!this.index.loaded) { this.emptyStateText = 'Reading notes…'; return []; }
    this.emptyStateText = 'No matches';
    return this.index.search(query).map((file) => ({ file }));
  }

  /** Omnisearch, debounced. A superseded call keeps showing the last results. */
  async omniSuggestions(query) {
    const token = ++this.token;
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    if (token !== this.token) return this.last;
    this.emptyStateText = 'No matches';
    try {
      const results = await this.omni.search(query);
      if (token !== this.token) return this.last;
      this.last = [];
      for (const r of results) {
        const file = this.app.vault.getFileByPath(r.path);
        if (file && !this.plugin.isHidden(file.path)) this.last.push({ file, excerpt: r.excerpt, words: r.foundWords });
        if (this.last.length >= MAX_RESULTS) break;
      }
    } catch (err) {
      reportError('Omnisearch failed', err);
      this.last = [];
    }
    return this.last;
  }

  renderSuggestion({ file, excerpt, words }, el) {
    const terms = words?.length ? words : this.terms;
    el.addClass('lynx-search-result');
    highlightInto(el.createDiv('lynx-search-title'), file.basename, terms);
    const snippet = el.createDiv('lynx-search-snippet');
    if (excerpt !== undefined) {
      const text = excerpt.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
      if (text) highlightInto(snippet, text, terms); else snippet.remove();
      return;
    }
    this.app.vault.cachedRead(file).then((text) => {
      const s = snippetAround(text, terms);
      if (s) highlightInto(snippet, s, terms); else snippet.remove();
    }).catch(() => snippet.remove());
  }

  onChooseSuggestion({ file }, evt) {
    this.plugin.openFile(file, Keymap.isModEvent(evt));
  }
}

// ======================================================================
// Note strip: tags and links above the note title
// ======================================================================

/** Web addresses (and stray markdown links) that Obsidian may record as unresolved note links. */
function isWebLink(linkpath) {
  let p = linkpath;
  try { p = decodeURIComponent(linkpath); } catch { /* keep as is */ }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.includes('://') || p.includes('](');
}

/** A link target with a file extension other than .md (an attachment, not a note). */
function isAttachmentPath(linkpath) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(linkpath);
  return !!m && /[a-z]/i.test(m[1]) && m[1].toLowerCase() !== 'md';
}

/** Shorten long text with an ellipsis (menus don't truncate on their own). */
function clip(text, max = 48) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Paths of notes that link to `path`, from metadataCache.resolvedLinks. */
function incomingPaths(resolvedLinks, path) {
  const out = [];
  for (const src in resolvedLinks) {
    if (src !== path && resolvedLinks[src][path]) out.push(src);
  }
  return out;
}

/**
 * Where a note links to, once each, in the order they first appear (properties,
 * then the text). Each is {file} for an existing note (link, note embed or
 * frontmatter link) or {missing} for a link target that doesn't exist yet.
 * Attachment embeds (images etc.) aren't counted.
 */
function outgoingLinks(app, file) {
  const cache = app.metadataCache.getFileCache(file);
  const found = new Map(); // keeps insertion order
  // Links and embeds are cached separately: merge them back into text order.
  const body = [
    ...(cache?.links ?? []).map((r) => [r, false]),
    ...(cache?.embeds ?? []).map((r) => [r, true]),
  ].sort(([a], [b]) => a.position.start.offset - b.position.start.offset);
  const frontmatter = (cache?.frontmatterLinks ?? []).map((r) => [r, false]);
  for (const [ref, isEmbed] of [...frontmatter, ...body]) {
    const linkpath = getLinkpath(ref.link);
    if (!linkpath) continue; // a link to a heading in this note
    if (isWebLink(linkpath)) continue;
    const dest = app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
    if (dest) {
      if (dest.extension === 'md' && dest.path !== file.path) found.set(dest.path, { file: dest });
    } else if (!isEmbed && !isAttachmentPath(linkpath)) { // a missing .csv, .docx…: not a note
      const k = `missing:${linkpath.toLowerCase()}`;
      if (!found.has(k)) found.set(k, { missing: linkpath });
    }
  }
  return [...found.values()];
}

/** Pick an existing tag, or type a new one. */
class TagPicker extends SuggestModal {
  constructor(app, exclude, onPick) {
    super(app);
    this.onPick = onPick;
    this.exclude = new Set(exclude.map((t) => t.toLowerCase()));
    this.setPlaceholder('Add a tag…');
    this.emptyStateText = 'Type a tag name';
    const counts = app.metadataCache.getTags();
    this.tags = Object.keys(counts)
      .map((t) => t.slice(1))
      .filter((t) => !this.exclude.has(t.toLowerCase()))
      .sort((a, b) => counts[`#${b}`] - counts[`#${a}`] || collator.compare(a, b));
  }

  getSuggestions(q) {
    const query = q.trim().replace(/^#/, '');
    const lower = query.toLowerCase();
    const hits = this.tags.filter((t) => t.toLowerCase().includes(lower));
    const exact = hits.some((t) => t.toLowerCase() === lower) || this.exclude.has(lower);
    // Offer the typed name as a new tag when it's valid and not already a tag.
    if (query && !exact && !tagNameError(query)) hits.unshift({ create: query });
    return hits;
  }

  renderSuggestion(t, el) {
    el.addClass('lynx-tag-suggestion');
    if (t.create) {
      setIcon(el.createSpan('lynx-tag-suggestion-icon'), 'plus');
      el.createSpan({ text: `Create #${t.create}` });
    } else {
      setIcon(el.createSpan('lynx-tag-suggestion-icon'), DEFAULT_TAG_ICON);
      el.createSpan({ text: t });
    }
  }

  onChooseSuggestion(t) {
    this.onPick(t.create ?? t);
  }
}

/**
 * One quiet line above each Markdown note's title: its tags on the left,
 * links in and out on the right. Takes the place of the properties block
 * (unless the Properties setting is on). Drawn into both Live Preview and
 * Reading view, so switching modes finds it already there.
 */
class NoteStrips {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.strips = new WeakMap();     // MarkdownView -> { source, preview, sig }
    this.refreshSoon = debounce(() => this.refreshAll(), 150, true);
  }

  attach() {
    const { plugin, app } = this;
    const { workspace, metadataCache, vault } = app;
    // Hide properties from the moment Lynx loads, not once the layout is
    // ready: notes restored at launch otherwise show the block, then lose it.
    this.syncBody();
    plugin.registerEvent(workspace.on('window-open', () => this.syncBody()));
    // Scroll events don't bubble, so catch them on the way down, in every window.
    const watch = (doc) => plugin.registerDomEvent(doc, 'scroll', (e) => {
      const leaf = e.target.closest?.('.workspace-leaf-content[data-type="markdown"]');
      if (leaf) this.syncTitle(leaf);
    }, { capture: true, passive: true });
    watch(workspace.containerEl.doc);
    plugin.registerEvent(workspace.on('window-open', (win) => watch(win.doc)));
    plugin.registerEvent(workspace.on('layout-change', () => this.refreshSoon()));
    // Opening a note redraws its line at once, in the same frame as the note
    // itself; waiting for the debounce showed the old note's line, then swapped.
    plugin.registerEvent(workspace.on('file-open', () => this.refreshActive()));
    plugin.registerEvent(workspace.on('active-leaf-change', () => this.refreshActive()));
    plugin.registerEvent(metadataCache.on('resolved', () => this.refreshSoon()));
    plugin.registerEvent(metadataCache.on('changed', () => this.refreshSoon()));
    plugin.registerEvent(vault.on('rename', () => this.refreshSoon()));
    plugin.registerEvent(vault.on('delete', () => this.refreshSoon()));
    plugin.register(() => this.detachAll());
    this.refreshAll(); // notes already open (plugin reloaded, or a late load)
    workspace.onLayoutReady(() => this.refreshAll());
  }

  get enabled() {
    const s = this.plugin.settings;
    return s.editorTags || s.editorLinks;
  }

  markdownViews() {
    return this.app.workspace.getLeavesOfType('markdown')
      .map((l) => l.view).filter((v) => v instanceof MarkdownView);
  }

  /** Each window's body, pop-outs included (every window holds at least one leaf). */
  syncBody(hide = !this.plugin.settings.editorProps) {
    this.app.workspace.iterateAllLeaves((l) => l.view.containerEl.doc.body.toggleClass('lynx-hide-props', hide));
  }

  refreshAll() {
    this.syncBody();
    for (const view of this.markdownViews()) this.refreshView(view);
  }

  refreshActive() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view) this.refreshView(view);
    this.refreshSoon(); // other open notes' backlink counts may change too
  }

  /** With the breadcrumb hidden, the header shows the title once the note's own has scrolled away. */
  syncTitle(leaf) {
    const header = leaf.querySelector(':scope > .view-header');
    // Both modes have a title; only the one on screen has a box.
    const title = [...leaf.querySelectorAll(':scope > .view-content > .markdown-source-view .cm-sizer > .inline-title, :scope > .view-content > .markdown-reading-view .mod-header > .inline-title')]
      .find((t) => t.getClientRects().length);
    const gone = !!header && !!title && title.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom;
    leaf.classList.toggle('lynx-title-gone', gone);
  }

  refreshView(view) {
    // After layout: another note or mode may not fire a scroll of its own.
    view.containerEl.win.requestAnimationFrame(() => this.syncTitle(view.containerEl));
    if (this.enabled && view.file) this.render(view);
    else this.detach(view);
  }

  detach(view) {
    const st = this.strips.get(view);
    if (!st) return;
    st.source.remove();
    st.preview.remove();
    this.strips.delete(view);
  }

  detachAll() {
    this.syncBody(false);
    for (const view of this.markdownViews()) this.detach(view);
  }

  /** Put the strip in place in both modes (they may have been re-rendered), then fill it if anything changed. */
  render(view) {
    let st = this.strips.get(view);
    if (!st) {
      st = { source: this.createStrip(), preview: this.createStrip(), sig: '' };
      this.strips.set(view, st);
    }
    const place = (el, parent) => {
      if (parent && el.parentElement !== parent) parent.prepend(el);
    };
    // Direct-child selectors, so embedded notes' own headers never match.
    place(st.source, view.contentEl.querySelector(':scope > .markdown-source-view .cm-scroller > .cm-sizer'));
    place(st.preview, view.previewMode?.containerEl.querySelector(':scope > .markdown-preview-sizer > .mod-header'));

    const file = view.file;
    const data = this.collect(file);
    const { editorTags, editorLinks, tagIcons } = this.plugin.settings;
    const sig = JSON.stringify([file.path, data.tags, data.inCount, data.outCount, tagIcons, editorTags, editorLinks]);
    if (sig === st.sig) return;
    st.sig = sig;
    for (const el of [st.source, st.preview]) this.fill(el, view, data);
  }

  createStrip() {
    const el = createDiv('lynx-strip');
    // Keep clicks here from moving the editor's cursor.
    el.addEventListener('mousedown', (e) => e.stopPropagation());
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    return el;
  }

  collect(file) {
    const tags = fileTags(this.app, file);
    const out = outgoingLinks(this.app, file);
    // A note linked both ways is listed (and counted) once, under Linked Notes.
    const linked = new Set(out.map((l) => l.file?.path));
    const inPaths = incomingPaths(this.app.metadataCache.resolvedLinks, file.path).filter((p) => !linked.has(p));
    return { tags, inPaths, out, inCount: inPaths.length, outCount: out.length };
  }

  fill(el, view, { tags, inCount, outCount }) {
    el.empty();
    const { editorTags, editorLinks } = this.plugin.settings;
    const left = el.createDiv('lynx-strip-tags'); // kept when empty: it pushes the links right
    if (editorTags) this.fillTags(left, view, tags);
    if (editorLinks && (inCount || outCount)) {
      const right = el.createDiv('lynx-strip-links');
      const label = [outCount && plural(outCount, 'linked note'), inCount && plural(inCount, 'backlinked note')].filter(Boolean).join(' · ');
      const b = right.createSpan({ cls: 'lynx-strip-count', attr: { 'aria-label': label } });
      setIcon(b, 'link');
      b.createSpan({ text: String(inCount + outCount) });
      b.addEventListener('click', (e) => this.linksMenu(e, view));
    }
    el.toggleClass('is-empty', !el.querySelector('.lynx-strip-tags > *, .lynx-strip-links'));
  }

  fillTags(left, view, tags) {
    const file = view.file;
    tags.forEach((t) => {
      const tag = left.createSpan({ cls: 'lynx-strip-tag', attr: { 'aria-label': `#${t}` } });
      setIcon(tag.createSpan('lynx-strip-tag-icon'), this.plugin.settings.tagIcons[t.toLowerCase()] || DEFAULT_TAG_ICON);
      tag.createSpan({ text: t.split('/').pop() });
      // Touch has no right-click, so a tap there opens the tag's menu.
      tag.addEventListener('click', (e) => {
        if (Platform.isMobile) this.tagMenu(e, view.file, t).showAtMouseEvent(e);
        else this.revealTag(t);
      });
      tag.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.tagMenu(e, view.file, t).showAtMouseEvent(e);
      });
    });
    const add = left.createSpan({ cls: 'lynx-strip-add', attr: { 'aria-label': 'Add tag' } });
    setIcon(add, 'plus');
    if (!tags.length) add.createSpan({ text: 'Add tag' });
    add.addEventListener('click', () => {
      new TagPicker(this.app, fileTags(this.app, file), (t) => addTagTo(this.app, [file], t, true)).open();
    });
  }

  /** Links in the order they appear, then backlinks A–Z; picking one opens it here (Cmd/Ctrl: new tab). */
  linksMenu(e, view) {
    const file = view.file;
    const { inPaths, out } = this.collect(file); // fresh, not from the last draw
    const byName = (a, b) => collator.compare(a.basename, b.basename);
    const open = (f) => (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
    const backlinks = inPaths.map((p) => this.app.vault.getAbstractFileByPath(p)).filter((f) => f instanceof TFile).sort(byName);

    const menu = new Menu();
    const hasOut = out.length > 0;
    const create = (name) => (evt) => this.app.workspace.openLinkText(name, file.path, Keymap.isModEvent(evt));
    // Desktop: a heading per kind. iOS styles a menu's first label unlike the rest, so
    // mobile has one "Links" title and direction icons stand in for the headings.
    const mobile = Platform.isMobile;
    const heading = (title) => menu.addItem((i) => i.setTitle(title).setIsLabel(true).setDisabled(!mobile));
    if (mobile) heading('Links');
    if (hasOut) {
      if (!mobile) heading('Linked Notes');
      for (const { file: f, missing: name } of out) {
        if (f) addMenuItem(menu, clip(f.basename), mobile ? 'links-going-out' : 'file-text', open(f));
        else addMenuItem(menu, clip(name), mobile ? 'links-going-out' : 'file-plus', create(name));
      }
    }
    if (backlinks.length) {
      if (hasOut) menu.addSeparator();
      if (!mobile) heading('Backlinked Notes');
      for (const f of backlinks) addMenuItem(menu, clip(f.basename), mobile ? 'links-coming-in' : 'file-text', open(f));
    }
    const r = e.currentTarget.getBoundingClientRect();
    menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
  }

  tagMenu(e, file, tag) {
    const menu = new Menu();
    addMenuItem(menu, 'Show in Lynx', VIEW_ICON, () => this.revealTag(tag));
    if (hasFrontmatterTag(this.app, file, tag)) {
      addMenuItem(menu, 'Remove from note', 'x', () => removeFrontmatterTag(this.app, file, tag));
    }
    const view = this.lynxView();
    const node = view?.index.tagMap.get(tag.toLowerCase());
    if (node) addMenuItem(menu, 'Rename tag…', 'pencil', () => view.promptRenameTag(node));
    return menu;
  }

  lynxView() {
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
    return view instanceof LynxView ? view : null;
  }

  async revealTag(tag) {
    const view = await this.plugin.activate(true);
    view?.revealTag(tag.toLowerCase());
  }
}


// ======================================================================
// The view
// ======================================================================

class LynxView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    // Note list
    this.items = [];               // TFile[] in the current list (keyboard navigation)
    this.paths = [];               // their paths, same order
    this.entries = [];             // list entries: files plus group headers
    this.offsets = [];             // top position (px) of each entry
    this.entryIndex = new Map();   // entry key -> index
    this.rendered = new Map();     // entry key (file path or group:…) -> element
    this.dirty = new Set();        // paths whose rows must be rebuilt
    this.previewCache = new Map(); // path -> {mtime, text}, least recently used first
    this.activePath = null;        // the open note
    this.picked = new Set();       // multi-selection (paths); empty = just the open note
    this.anchor = null;            // where shift-click and shift-arrow ranges start
    this.cursor = null;            // the far end of a keyboard range
    this.raf = 0;
    this.geo = rowGeometry(plugin.settings);
    // Tag index
    this.index = null;             // TagIndex, created on first refresh
    this.properties = null;        // PropertyIndex, only while the setting is on
    this.needFullIndex = true;     // full rescan on next refresh (startup, folder changes)
    this.indexChanges = new Set(); // note paths to re-index on next refresh
    this.pendingTagKey = null;     // a just-renamed tag or property the index hasn't caught up with yet
  }

  get s() { return this.plugin.settings; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Lynx'; }
  getIcon() { return VIEW_ICON; }

  // ---------------- lifecycle ----------------

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass('lynx-view');

    // Side by side when there's room; otherwise one pane at a time, sliding
    // between them (see updateLayout). The pieces for both layouts always exist.
    this.navEl = root.createDiv('lynx-nav');
    this.setupDivider(root.createDiv('lynx-divider'));

    const list = root.createDiv('lynx-list');
    const header = list.createDiv('lynx-list-header');
    // Chevron + title form one back button (showPane ignores it side by side).
    const heading = header.createDiv('lynx-list-heading');
    setIcon(heading.createDiv({ cls: 'clickable-icon lynx-back', attr: { 'aria-label': 'Back' } }), 'chevron-left');
    this.headerTitle = heading.createDiv('lynx-list-title');
    this.registerDomEvent(heading, 'click', () => this.showPane('nav'));
    this.setupSwipeBack(list);
    const newBtn = header.createDiv({ cls: 'clickable-icon', attr: { 'aria-label': 'New note' } });
    setIcon(newBtn, 'square-pen');
    this.registerDomEvent(newBtn, 'click', () => this.createNote());

    this.listScroll = list.createDiv({ cls: 'lynx-list-scroll', attr: { tabindex: '0' } });
    this.spacer = this.listScroll.createDiv('lynx-list-spacer');
    this.emptyEl = this.listScroll.createDiv('lynx-empty');

    this.registerDomEvent(this.listScroll, 'scroll', () => this.queueRender());
    this.registerDomEvent(this.listScroll, 'keydown', (e) => this.onListKey(e));
    const ro = new ResizeObserver(() => this.queueRender());
    ro.observe(this.listScroll);
    const layoutRo = new ResizeObserver(() => this.updateLayout());
    layoutRo.observe(root);
    this.rowTagsRo = new ResizeObserver((entries) => entries.forEach((e) => fitRowTags(e.target)));
    this.register(() => { ro.disconnect(); layoutRo.disconnect(); this.rowTagsRo.disconnect(); });
    this.watchSidebar();

    this.registerVaultEvents();
    this.activePath = this.app.workspace.getActiveFile()?.path ?? null;
    // When stacked, open on the note list if something is selected, else on folders/tags.
    this.pane = this.s.selection ? 'list' : 'nav';
    this.updateLayout();
    this.refresh(true);
  }

  async onClose() {
    if (this.raf) this.contentEl.win.cancelAnimationFrame(this.raf);
  }

  /** Refit to the sidebar when something resizes, the layout moves or the theme changes. Never on scroll. */
  watchSidebar() {
    this.room = 0; // px of Lynx that a floating vault bar covers
    let bar = null;
    let tabHeader = null;
    const observer = new ResizeObserver(() => fit()); // also fires when Lynx's tab is shown or hidden
    const fit = () => {
      const box = this.containerEl.getBoundingClientRect();
      const split = this.containerEl.closest('.mod-sidedock');

      // Obsidian's divider under the tab bar gives way to Lynx's own while Lynx is showing.
      const header = this.containerEl.closest('.workspace-tabs')?.querySelector(':scope > .workspace-tab-header-container');
      if (header !== tabHeader) tabHeader?.classList.remove('lynx-shown-below');
      tabHeader = header;
      tabHeader?.classList.toggle('lynx-shown-below', !!split && box.height > 0);

      const found = split?.querySelector(':scope > .workspace-sidedock-vault-profile') ?? null;
      if (found !== bar) {
        if (bar) observer.unobserve(bar);
        if (found) observer.observe(found);
        bar = found;
      }
      // Some themes float the bar over the bottom of the sidebar.
      const b = bar?.getBoundingClientRect();
      const covers = b?.height && b.left < box.right && b.right > box.left && b.top > box.top + box.height / 2;
      this.room = covers ? Math.max(0, Math.round(box.bottom - b.top)) : 0;
      // With the bar hidden by Lynx's setting, the theme's room for it goes too.
      const hidden = !this.plugin.settings.vaultSwitcherVisible && !!split?.classList.contains('mod-left-split');
      this.contentEl.classList.toggle('lynx-under-bar', this.room > 0 || hidden);
      this.contentEl.style.setProperty('--lynx-room', `${this.room}px`);
    };
    const later = () => this.contentEl.win.requestAnimationFrame(fit); // once the new styles are in
    observer.observe(this.containerEl);
    this.registerEvent(this.app.workspace.on('layout-change', later));
    this.registerEvent(this.app.workspace.on('css-change', later));
    this.register(() => {
      observer.disconnect();
      tabHeader?.classList.remove('lynx-shown-below');
    });
  }

  registerVaultEvents() {
    const { vault, metadataCache, workspace } = this.app;
    this.scheduleRefresh = debounce(() => this.refresh(false), 200, true);
    const touch = (file, oldPath) => {
      // A folder move or delete changes many paths at once: rescan everything.
      if (file instanceof TFolder) this.needFullIndex = true;
      for (const p of [file?.path, oldPath]) {
        if (!p) continue;
        this.dirty.add(p);
        this.indexChanges.add(p);
        this.previewCache.delete(p);
      }
      this.scheduleRefresh();
    };
    this.registerEvent(vault.on('create', (f) => touch(f)));
    this.registerEvent(vault.on('delete', (f) => { this.onDelete(f); touch(f); }));
    this.registerEvent(vault.on('rename', (f, oldPath) => { this.onRename(f, oldPath); touch(f, oldPath); }));
    this.registerEvent(metadataCache.on('changed', (f) => touch(f)));
    this.registerEvent(vault.on('config-changed', (key) => {
      if (key === 'showUnsupportedFiles') this.scheduleRefresh();
    }));
    // Once Obsidian finishes indexing at startup, rescan so every note's tags are in.
    let resolvedOnce = metadataCache.resolved === true;
    this.registerEvent(metadataCache.on('resolved', () => {
      if (resolvedOnce) return;
      resolvedOnce = true;
      this.needFullIndex = true;
      this.scheduleRefresh();
    }));
    this.registerEvent(workspace.on('file-open', (f) => this.setActive(f ? f.path : null, true)));
  }

  /** Keep the selection, expanded folders and folder icons pointing at renamed folders. */
  onRename(file, oldPath) {
    const moved = (p) => (p === oldPath || p.startsWith(`${oldPath}/`) ? file.path + p.slice(oldPath.length) : p);
    const sel = this.s.selection;
    if (sel?.type === 'folder') sel.path = moved(sel.path);
    this.s.expandedFolders = this.s.expandedFolders.map(moved);
    this.s.hiddenFolders = this.s.hiddenFolders.map(moved);
    if (this.s.pinned.some((p) => moved(p) !== p)) {
      this.s.pinned = this.s.pinned.map(moved);
      this.plugin.saveSoon();
    }
    if (this.s.hiddenFolders.length) this.plugin.settingTab.update();
    if (file instanceof TFolder && this.remapFolderIcons((p) => moved(p))) this.plugin.saveSoon();
  }

  /** Forget pins and icons of what's deleted, so a new file or folder of the same name starts plain. */
  onDelete(file) {
    const gone = (p) => p === file.path || p.startsWith(`${file.path}/`);
    if (this.s.pinned.some(gone)) {
      this.s.pinned = this.s.pinned.filter((p) => !gone(p));
      this.plugin.saveSoon();
    }
    if (!(file instanceof TFolder)) return;
    if (this.remapFolderIcons((p) => (gone(p) ? null : p))) this.plugin.saveSoon();
  }

  /** Rekey folderIcons with `map` (null drops an entry). Returns whether anything changed. */
  remapFolderIcons(map) {
    const icons = this.s.folderIcons;
    let changed = false;
    for (const [p, icon] of Object.entries(icons)) {
      const next = map(p);
      if (next === p) continue;
      delete icons[p];
      if (next) icons[next] = icon;
      changed = true;
    }
    return changed;
  }

  // ---------------- data ----------------

  refresh(force) {
    if (!this.navEl) return;
    this.syncIndex();
    this.validateSelection();
    this.renderNav();
    this.refreshList(force);
  }

  /** Bring the tag index up to date: full scan only when needed, else just the changed notes. */
  syncIndex() {
    if (!this.index) this.index = new TagIndex(this.app, (p) => this.plugin.isHidden(p));
    if (this.needFullIndex) {
      this.index.rebuild();
      this.properties = null;
      this.needFullIndex = false;
    } else if (this.indexChanges.size) {
      this.index.update(this.indexChanges);
    }
    // Built when the setting is first on, then kept current alongside the tags.
    if (!this.s.showProperties) {
      this.properties = null;
    } else if (!this.properties) {
      this.properties = new PropertyIndex(this.app, (p) => this.plugin.isHidden(p));
      this.properties.rebuild();
    } else {
      this.properties.update(this.indexChanges);
    }
    this.indexChanges.clear();
  }

  /** If the selection no longer exists (or its section is hidden), fall back to the first item. */
  validateSelection() {
    const s = this.s;
    const sel = s.selection;
    const ok =
      (sel?.type === 'all' && s.showFolders) ||
      (sel?.type === 'folder' && s.showFolders && !this.plugin.isHidden(sel.path) &&
        this.app.vault.getAbstractFileByPath(sel.path) instanceof TFolder) ||
      (sel?.type === 'tag' && s.showNavTags && !this.isTagHidden(sel.key) &&
        (this.index.tagMap.has(sel.key) || sel.key === this.pendingTagKey)) ||
      (sel?.type === 'untagged' && this.showsUntagged()) ||
      (sel?.type === 'property' && !this.isPropertyHidden(sel.key) &&
        (this.properties?.tagMap.has(sel.key) || sel.key === this.pendingTagKey)) ||
      (sel?.type === 'tagged' && s.showNavTags) ||
      (sel?.type === 'propertied' && this.shownProperties().length > 0);
    if (ok) return;
    const tag = s.showNavTags && this.shownTags()[0];
    s.selection =
      s.showFolders ? { type: 'all' } :
      tag ? { type: 'tag', key: tag.key } :
      this.showsUntagged() ? { type: 'untagged' } : null;
  }

  select(sel) {
    if (JSON.stringify(sel) !== JSON.stringify(this.s.selection)) {
      this.s.selection = sel;
      this.picked.clear();
      this.plugin.saveSoon();
      this.listScroll.scrollTop = 0;
      this.renderNav();
      this.refreshList(true);
    }
    this.showPane('list');
  }

  /** Select a folder, and open its folder note (`Name/Name.md`, .canvas or .base) if it has one. */
  selectFolder(folder, evt) {
    this.select({ type: 'folder', path: folder.path });
    // Not on phones: opening a note closes the drawer, hiding the folder's list.
    if (Platform.isPhone) return;
    const note = ['md', 'canvas', 'base']
      .map((ext) => this.app.vault.getAbstractFileByPath(`${folder.path}/${folder.name}.${ext}`))
      .find((f) => f instanceof TFile);
    if (note) this.openFile(note, Keymap.isModEvent(evt));
  }

  /** Files for stored paths, skipping any that no longer exist. */
  filesAt(paths) {
    const files = [];
    for (const p of paths) {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f instanceof TFile) files.push(f);
    }
    return files;
  }

  /** The current selection's files, sorted. */
  computeItems() {
    const sel = this.s.selection;
    let files = [];
    if (sel?.type === 'all') {
      // The vault parent: everything, subfolders included.
      files = this.app.vault.getFiles().filter((f) => this.isShown(f) && !this.plugin.isHidden(f.path));
    } else if (sel?.type === 'folder') {
      const folder = this.app.vault.getAbstractFileByPath(sel.path);
      if (folder instanceof TFolder) files = folder.children.filter((c) => c instanceof TFile && this.isShown(c));
    } else if (sel?.type === 'tag') {
      const node = this.index.tagMap.get(sel.key);
      if (node) files = this.filesAt(this.index.pathsUnder(node));
    } else if (sel?.type === 'untagged') {
      files = this.filesAt(this.index.untagged);
    } else if (sel?.type === 'property') {
      const node = this.properties?.tagMap.get(sel.key);
      if (node) files = this.filesAt(this.properties.pathsUnder(node));
    } else if (sel?.type === 'tagged') {
      files = this.filesAt(this.index.pathsUnder(this.index.tagRoot));
    } else if (sel?.type === 'propertied') {
      if (this.properties) files = this.filesAt(this.properties.pathsUnder(this.properties.tagRoot));
    }
    return sortFiles(files, this.s.sortOrder);
  }

  /** Files Obsidian can open, and with its "Detect all file extensions" on, every file, as in its file explorer. */
  isShown(file) {
    return opensInObsidian(this.app, file) || !!this.app.vault.getConfig('showUnsupportedFiles');
  }

  isTagHidden(tag) {
    return this.s.hiddenTags.some((key) => isTagOrChild(tag, key));
  }

  /** A tag node's child tags that aren't hidden. */
  shownTags(node = this.index.tagRoot) {
    return this.index.sortedChildren(node).filter((n) => !this.isTagHidden(n.key));
  }

  isPropertyHidden(key) {
    return this.s.hiddenProperties.includes(key.split('\n')[0]); // a value's key starts with its property's
  }

  shownProperties() {
    return (this.properties?.sortedChildren() ?? []).filter((n) => !this.isPropertyHidden(n.key));
  }

  /** Untagged shows whenever some note is untagged. */
  showsUntagged() {
    return this.index.untagged.size > 0;
  }

  selectionLabel() {
    const sel = this.s.selection;
    if (sel?.type === 'all') return this.app.vault.getName();
    if (sel?.type === 'folder') return this.app.vault.getAbstractFileByPath(sel.path)?.name ?? '';
    if (sel?.type === 'tag') return this.index.tagMap.get(sel.key)?.path ?? '';
    if (sel?.type === 'untagged') return 'Untagged';
    if (sel?.type === 'tagged') return 'Tags';
    if (sel?.type === 'propertied') return 'Properties';
    if (sel?.type === 'property') return this.properties?.tagMap.get(sel.key)?.path ?? '';
    return '';
  }

  // ---------------- left pane ----------------

  sortedFolders(folder) {
    return folder.children
      .filter((c) => c instanceof TFolder && !this.plugin.isHidden(c.path))
      .sort((a, b) => collator.compare(a.name, b.name));
  }

  renderNav() {
    const el = this.navEl;
    const scroll = el.scrollTop;
    el.empty();
    const { s } = this;
    const sel = s.selection;

    const renderFolder = (folder, depth) => {
      const subs = this.sortedFolders(folder);
      const expanded = s.expandedFolders.includes(folder.path);
      const item = this.navItem(el, {
        depth, label: folder.name, icon: folderIcon(s.folderIcons[folder.path], subs.length > 0, expanded),
        hasChildren: subs.length > 0, expanded,
        selected: sel?.type === 'folder' && sel.path === folder.path,
        onToggle: () => this.toggleExpanded('expandedFolders', folder.path),
        onSelect: (e) => this.selectFolder(folder, e),
        onMenu: (e) => this.folderMenu(e, folder),
      });
      this.makeDropTarget(item, 'move', (files) => this.moveFiles(files, folder));
      if (expanded) subs.forEach((f) => renderFolder(f, depth + 1));
    };

    const renderTag = (node, depth) => {
      const kids = this.shownTags(node);
      const expanded = s.expandedTags.includes(node.key);
      const item = this.navItem(el, {
        depth, label: node.name, icon: tagIcon(s.tagIcons[node.key], kids.length > 0, expanded),
        hasChildren: kids.length > 0, expanded,
        selected: sel?.type === 'tag' && sel.key === node.key,
        onToggle: () => this.toggleExpanded('expandedTags', node.key),
        onSelect: () => this.select({ type: 'tag', key: node.key }),
        onMenu: (e) => this.tagMenu(e, node),
      });
      this.makeDropTarget(item, 'copy', (files) => this.addTag(files, node.path));
      this.makeTagNestable(item, node);
      if (expanded) kids.forEach((k) => renderTag(k, depth + 1));
    };

    // Sections, top to bottom, with a gap between each.
    const sections = [];
    if (s.showSearch) {
      sections.push(() => this.navItem(el, {
        depth: 0, label: 'Search', icon: 'search', hasChildren: false,
        onSelect: () => new SearchModal(this.plugin).open(),
      }));
    }
    if (s.showFolders) {
      sections.push(() => {
        // The vault itself is a virtual parent of every folder; selecting it lists all notes.
        const root = this.app.vault.getRoot();
        const subs = this.sortedFolders(root);
        const expanded = !s.vaultCollapsed;
        const item = this.navItem(el, {
          depth: 0, label: this.app.vault.getName(), icon: folderIcon(null, subs.length > 0, expanded),
          hasChildren: subs.length > 0, expanded,
          selected: sel?.type === 'all',
          onToggle: () => { s.vaultCollapsed = !s.vaultCollapsed; this.plugin.saveSoon(); this.renderNav(); },
          onSelect: () => this.select({ type: 'all' }),
          onMenu: (e) => this.showFileMenu(e, root, (menu) => {
            addMenuItem(menu, 'New note', 'square-pen', () => this.createNote(root));
            addMenuItem(menu, 'New folder', 'folder-plus', () => this.promptNewFolder(root));
          }),
        });
        this.makeDropTarget(item, 'move', (files) => this.moveFiles(files, root));
        if (expanded) subs.forEach((f) => renderFolder(f, 1));
      });
    }
    const renderTags = (depth) => {
      if (s.showNavTags) this.shownTags().forEach((n) => renderTag(n, depth));
      if (this.showsUntagged()) {
        this.navItem(el, {
          depth, label: 'Untagged', icon: DEFAULT_TAG_ICON, hasChildren: false,
          selected: sel?.type === 'untagged',
          onSelect: () => this.select({ type: 'untagged' }),
        }).addClass('lynx-nav-untagged');
      }
    };
    const renderProperties = () => {
      for (const node of this.shownProperties()) {
        const values = this.properties.sortedChildren(node);
        const expanded = s.expandedProperties.includes(node.key);
        this.navItem(el, {
          depth: 1, label: node.name, icon: propertyIcon(this.app, node.name, s.propertyIcons[node.key]), hasChildren: values.length > 0, expanded,
          selected: sel?.type === 'property' && sel.key === node.key,
          onToggle: () => this.toggleExpanded('expandedProperties', node.key),
          onSelect: () => this.select({ type: 'property', key: node.key }),
          onMenu: (e) => this.propertyMenu(e, node),
        });
        if (!expanded) continue;
        for (const value of values) {
          this.navItem(el, {
            depth: 2, label: value.name, icon: 'dot', hasChildren: false,
            selected: sel?.type === 'property' && sel.key === value.key,
            onSelect: () => this.select({ type: 'property', key: value.key }),
          });
        }
      }
    };

    const hasTags = (s.showNavTags && this.shownTags().length > 0) || this.showsUntagged();
    const hasProperties = this.shownProperties().length > 0;
    if (hasTags) {
      sections.push(() => {
        if (s.showNavTags) {
          // 'tags' is free to use here: PropertyIndex skips the property itself.
          const expanded = s.expandedProperties.includes('tags');
          this.navItem(el, {
            depth: 0, label: 'Tags', icon: tagIcon(null, true, expanded), hasChildren: true, expanded,
            selected: sel?.type === 'tagged',
            onToggle: () => this.toggleExpanded('expandedProperties', 'tags'),
            onSelect: () => this.select({ type: 'tagged' }),
          });
          if (expanded) renderTags(1);
        } else {
          renderTags(0); // Tags off: just Untagged, as before
        }
      });
    }
    if (hasProperties) {
      sections.push(() => {
        const expanded = s.propertiesExpanded;
        this.navItem(el, {
          depth: 0, label: 'Properties', icon: 'layout-list', hasChildren: true, expanded,
          selected: sel?.type === 'propertied',
          onToggle: () => { s.propertiesExpanded = !s.propertiesExpanded; this.plugin.saveSoon(); this.renderNav(); },
          onSelect: () => this.select({ type: 'propertied' }),
        });
        if (expanded) renderProperties();
      });
    }
    sections.forEach((render, i) => { if (i) el.createDiv('lynx-nav-sep'); render(); });
    el.scrollTop = scroll;
  }

  navItem(parent, o) {
    const item = parent.createDiv('lynx-nav-item');
    if (o.selected) item.addClass('is-selected');
    item.style.setProperty('--lynx-depth', String(o.depth)); // indent: see .lynx-nav-item

    // One icon slot for every item, so labels line up. Parents have no chevron:
    // the icon itself says whether they're open (see folderIcon, tagIcon).
    const slot = item.createSpan('lynx-nav-icon');
    if (o.icon) setIcon(slot, o.icon);
    item.createSpan({ cls: 'lynx-nav-label', text: o.label });

    const toggle = () => this.animateToggle(item, o.onToggle);
    let iconClicked = false;
    item.addEventListener('click', (e) => {
      // Clicking the icon toggles a parent; elsewhere selects.
      iconClicked = o.hasChildren && e.clientX <= slot.getBoundingClientRect().right + 2;
      if (iconClicked) toggle();
      else o.onSelect(e);
    });
    // A quick second click on the icon has already toggled; don't count it twice.
    if (o.hasChildren) item.addEventListener('dblclick', () => { if (!iconClicked) toggle(); });
    if (o.onMenu) item.addEventListener('contextmenu', (e) => { e.preventDefault(); o.onMenu(e); });
    return item;
  }

  /** Run a parent's toggle (which redraws the nav), sliding its nested items open or closed. */
  animateToggle(item, toggle) {
    const el = this.navEl;
    // Rows still sliding closed are already gone from the tree, so they don't count.
    const rows = () => Array.from(el.querySelectorAll('.lynx-nav-item')).filter((r) => !r.closest('.is-closing'));
    const nested = (all, i) => {
      const depth = (r) => Number(r.style.getPropertyValue('--lynx-depth'));
      let end = i + 1;
      while (end < all.length && depth(all[end]) > depth(all[i])) end++;
      return all.slice(i + 1, end);
    };
    const before = rows();
    const i = before.indexOf(item); // only rows below the parent change, so its index holds
    const old = i < 0 ? [] : nested(before, i);
    toggle();
    if (i < 0 || el.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const all = rows();
    const parent = all[i];
    if (!parent) return;
    const opening = !old.length;
    const moving = opening ? nested(all, i) : old;
    if (!moving.length) return;

    // Slide the rows as one block: a temporary wrapper whose height is animated.
    const scroll = el.scrollTop;
    const group = el.createDiv(opening ? 'lynx-nav-group' : 'lynx-nav-group is-closing');
    parent.after(group);
    group.append(...moving);
    const shut = { height: '0px', opacity: 0 };
    const open = { height: `${group.offsetHeight}px`, opacity: 1 };
    const slide = group.animate(opening ? [shut, open] : [open, shut], { duration: 160, easing: 'ease-out', fill: 'forwards' });
    el.scrollTop = scroll;
    slide.onfinish = () => { if (opening) group.replaceWith(...moving); else group.remove(); };
  }

  toggleExpanded(key, id) {
    const arr = this.s[key];
    const i = arr.indexOf(id);
    if (i >= 0) arr.splice(i, 1); else arr.push(id);
    this.plugin.saveSoon();
    this.renderNav();
  }

  // ---------------- menus ----------------

  /** Show a menu with Obsidian's own file/folder items (from core and other plugins) appended. */
  showFileMenu(e, file, build, after) {
    const menu = new Menu();
    if (build) { build(menu); menu.addSeparator(); }
    this.app.workspace.trigger('file-menu', menu, file, 'file-explorer-context-menu', null);
    if (after) { menu.addSeparator(); after(menu); }
    menu.showAtMouseEvent(e);
  }

  /** Menu for several selected files: Lynx's own actions plus other plugins' 'files-menu' items. */
  filesMenu(e, files) {
    const menu = new Menu();
    addMenuItem(menu, `Open ${plural(files.length, 'file')} in new tabs`, 'copy-plus', async () => {
      for (const f of files) await this.app.workspace.getLeaf('tab').openFile(f);
    });
    addMenuItem(menu, 'Move to…', 'folder-input',
      () => new FolderPicker(this.app, (p) => this.plugin.isHidden(p), (folder) => this.moveFiles(files, folder)).open());
    this.addPinItem(menu, files);
    menu.addSeparator();
    menu.addItem((i) => i.setTitle(`Delete ${plural(files.length, 'file')}`).setIcon('trash-2').setWarning(true)
      .onClick(() => this.confirmDelete(files)));
    menu.addSeparator();
    this.app.workspace.trigger('files-menu', menu, files, 'file-explorer-context-menu', null);
    menu.showAtMouseEvent(e);
  }

  /** "Pin to top" while any of the files is unpinned, otherwise "Unpin". */
  addPinItem(menu, files) {
    const paths = files.map((f) => f.path);
    const pin = paths.some((p) => !this.s.pinned.includes(p));
    const count = files.length > 1 ? ` ${plural(files.length, 'file')}` : '';
    const title = pin ? `Pin${count} to top` : `Unpin${count}`;
    addMenuItem(menu, title, pin ? 'pin' : 'pin-off', () => {
      const others = this.s.pinned.filter((p) => !paths.includes(p));
      this.s.pinned = pin ? [...others, ...paths] : others;
      this.plugin.applySettings();
    });
  }

  folderMenu(e, folder) {
    this.showFileMenu(e, folder, (menu) => {
      addMenuItem(menu, 'New note', 'square-pen', () => this.createNote(folder));
      addMenuItem(menu, 'New folder', 'folder-plus', () => this.promptNewFolder(folder));
      addMenuItem(menu, 'Rename…', 'pencil', () => this.promptRenameFolder(folder));
      addMenuItem(menu, 'Icon…', 'image', () => new IconPicker(this.app, this.s.folderIcons[folder.path], (id) => {
        if (id) this.s.folderIcons[folder.path] = id;
        else delete this.s.folderIcons[folder.path];
        this.plugin.applySettings();
      }).open());
      addMenuItem(menu, 'Hide…', 'eye-off', () => this.confirmHideFolder(folder));
    });
  }

  tagMenu(e, node) {
    const menu = new Menu();
    addMenuItem(menu, 'New note', 'square-pen', () => this.createNote(null, node.path));
    addMenuItem(menu, 'Rename…', 'pencil', () => this.promptRenameTag(node));
    addMenuItem(menu, 'Icon…', 'image', () => new IconPicker(this.app, this.s.tagIcons[node.key], (id) => {
      if (id) this.s.tagIcons[node.key] = id;
      else delete this.s.tagIcons[node.key];
      this.plugin.applySettings();
    }).open());
    addMenuItem(menu, 'Hide…', 'eye-off', () => this.confirmHide(`#${node.path}`, 'this tag and the tags nested under it', 'hiddenTags', node.key));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle('Delete…').setIcon('trash-2').setWarning(true).onClick(() => this.confirmDeleteTag(node)));
    menu.showAtMouseEvent(e);
  }

  propertyMenu(e, node) {
    const menu = new Menu();
    addMenuItem(menu, 'Rename…', 'pencil', () => this.promptRenameProperty(node));
    addMenuItem(menu, 'Icon…', 'image', () => new IconPicker(this.app, this.s.propertyIcons[node.key], (id) => {
      if (id) this.s.propertyIcons[node.key] = id;
      else delete this.s.propertyIcons[node.key];
      this.plugin.applySettings();
    }).open());
    addMenuItem(menu, 'Hide…', 'eye-off', () => this.confirmHide(node.name, 'this property', 'hiddenProperties', node.key));
    menu.showAtMouseEvent(e);
  }

  /** Hide a tag or property: it goes from the sidebar and note rows, and the notes stay. */
  confirmHide(label, what, setting, key) {
    new ConfirmModal(this.app, {
      title: `Hide “${label}”?`,
      text: `Lynx will stop showing ${what} in the sidebar and on note rows. `
        + 'Your notes don’t change. To show it again, remove it under Settings → Lynx → Advanced.',
      action: 'Hide',
      onConfirm: () => {
        this.s[setting].push(key);
        this.plugin.applySettings({ refreshTab: true });
      },
    }).open();
  }

  // ---------------- file and tag operations ----------------

  async createNote(folder, tagPath) {
    const sel = this.s.selection;
    const { vault, fileManager, workspace } = this.app;
    if (!folder && sel?.type === 'folder') folder = vault.getAbstractFileByPath(sel.path);
    if (!(folder instanceof TFolder)) folder = fileManager.getNewFileParent(workspace.getActiveFile()?.path ?? '');
    if (tagPath === undefined && sel?.type === 'tag') tagPath = this.index.tagMap.get(sel.key)?.path;

    const base = folder.isRoot() ? '' : `${folder.path}/`;
    let name = 'Untitled';
    for (let n = 1; vault.getAbstractFileByPath(normalizePath(`${base}${name}.md`)); n++) name = `Untitled ${n}`;
    const content = tagPath ? `---\ntags:\n  - ${tagPath}\n---\n` : '';
    const file = await vault.create(normalizePath(`${base}${name}.md`), content);
    await workspace.getLeaf(false).openFile(file, { state: { mode: 'source' }, eState: { rename: 'all' } });
  }

  /** Move files into a folder; one notice sums it up. */
  async moveFiles(files, folder) {
    const name = folder.isRoot() ? 'vault root' : folder.name;
    let moved = 0;
    const clashes = [];
    for (const file of files) {
      if (file.parent?.path === folder.path) continue;
      const dest = normalizePath(folder.isRoot() ? file.name : `${folder.path}/${file.name}`);
      if (this.app.vault.getAbstractFileByPath(dest)) { clashes.push(file.name); continue; }
      try {
        await this.app.fileManager.renameFile(file, dest);
        moved++;
      } catch (err) {
        reportError(`Couldn't move ${file.basename}`, err);
      }
    }
    const what = moved === 1 && files.length === 1 ? files[0].basename : plural(moved, 'file');
    if (moved) new Notice(`Moved ${what} → ${name}`);
    if (clashes.length) {
      new Notice(clashes.length === 1
        ? `A file named ${clashes[0]} already exists in ${name}.`
        : `${clashes.length} files weren't moved: ${name} already has files with those names.`);
    }
  }

  addTag(files, tagPath) {
    return addTagTo(this.app, files, tagPath);
  }

  /** Select a tag in the nav, opening its parents so it's in view. */
  revealTag(key) {
    const node = this.index.tagMap.get(key);
    if (!node) return;
    if (this.isTagHidden(key)) { new Notice(`#${node.path} is hidden in Lynx.`); return; }
    if (!this.s.showNavTags) { this.s.showNavTags = true; this.plugin.saveSoon(); }
    if (!this.s.expandedProperties.includes('tags')) {
      this.s.expandedProperties.push('tags');
      this.plugin.saveSoon();
    }
    const exp = this.s.expandedTags;
    for (let p = node.parent; p?.key; p = p.parent) if (!exp.includes(p.key)) exp.push(p.key);
    this.select({ type: 'tag', key });
  }

  /** Move files to the trash (system or .trash, per Obsidian's setting), after confirming. */
  confirmDelete(files) {
    const what = files.length === 1 ? `“${files[0].basename}”` : plural(files.length, 'file');
    new ConfirmModal(this.app, {
      title: `Delete ${what}?`,
      text: `${files.length === 1 ? 'It’ll' : 'They’ll'} be moved to the trash.`,
      action: 'Delete',
      onConfirm: async () => {
        for (const file of files) {
          try {
            await this.app.fileManager.trashFile(file);
          } catch (err) {
            reportError(`Couldn't delete ${file.basename}`, err);
          }
        }
      },
    }).open();
  }

  confirmDeleteTag(node) {
    const count = this.index.pathsUnder(node).size;
    const nested = node.children.size ? ' and the tags nested under it' : '';
    new ConfirmModal(this.app, {
      title: `Delete #${node.path}?`,
      text: `This removes #${node.path}${nested} from ${plural(count, 'note')}. The notes stay; where the tag is written in the text, the word stays and only the # goes.`,
      action: 'Delete',
      onConfirm: () => this.deleteTag(node),
    }).open();
  }

  /** Rewrite a tag (and its nested tags) in every note that has it, inline and in frontmatter. */
  async retagNotes(node, map) {
    const { metadataCache, vault, fileManager } = this.app;
    let changed = 0;
    let failed = 0;
    for (const file of this.filesAt(this.index.pathsUnder(node))) {
      if (file.extension !== 'md') continue;
      const cache = metadataCache.getFileCache(file);
      const dates = keepDates(file); // taken before the first write changes them
      try {
        if (cache?.tags?.some((t) => map(t.tag.slice(1)) !== null)) {
          await vault.process(file, (text) => rewriteInlineTags(text, cache.tags, map), dates);
        }
        if (cache?.frontmatter && rewriteFrontmatterTags(structuredClone(cache.frontmatter), map)) {
          await fileManager.processFrontMatter(file, (fm) => { rewriteFrontmatterTags(fm, map); }, dates);
        }
        changed++;
      } catch (err) {
        console.error(`Lynx: failed to update tags in ${file.path}`, err);
        failed++;
      }
    }
    return `${plural(changed, 'note')}${failed ? `; ${failed} failed (see console)` : ''}`;
  }

  /** Remove a tag (and its nested tags) from every note: frontmatter entries go, inline #tags become plain words. */
  async deleteTag(node) {
    const { key, path } = node;
    const summary = await this.retagNotes(node, (t) => retag(t, key, ''));

    // Forget icons and expanded state for the deleted tags; move off the selection.
    const s = this.s;
    for (const k of Object.keys(s.tagIcons)) if (isTagOrChild(k, key)) delete s.tagIcons[k];
    s.expandedTags = s.expandedTags.filter((k) => !isTagOrChild(k, key));
    s.hiddenTags = s.hiddenTags.filter((k) => !isTagOrChild(k, key));
    if (s.selection?.type === 'tag' && isTagOrChild(s.selection.key, key)) s.selection = null;
    await this.plugin.applySettings();

    new Notice(`Deleted #${path} from ${summary}.`);
  }

  confirmHideFolder(folder) {
    new ConfirmModal(this.app, {
      title: `Hide “${folder.name}”?`,
      text: 'Lynx will stop showing this folder, its subfolders and their notes, including in tags and search. '
        + 'Nothing is deleted. To show it again, remove it under Settings → Lynx → Advanced.',
      action: 'Hide',
      onConfirm: () => {
        this.s.hiddenFolders.push(folder.path);
        this.plugin.applySettings({ reindex: true, refreshTab: true });
      },
    }).open();
  }

  /** Ask for a name, then create a folder inside `parent` (the vault root or a folder) and reveal it. */
  promptNewFolder(parent) {
    const { vault } = this.app;
    const dest = (name) => normalizePath(newFolderPath(parent.isRoot() ? '/' : parent.path, name));
    new RenameModal(this.app, {
      title: parent.isRoot() ? 'New folder' : `New folder in ${parent.name}`,
      value: '',
      submitText: 'Create',
      validate: (v) => {
        const err = folderNameError(v);
        if (err) return err;
        if (vault.getAbstractFileByPath(dest(v))) return 'A file or folder with that name already exists.';
        return null;
      },
      onSubmit: async (v) => {
        try {
          await vault.createFolder(dest(v));
        } catch (err) {
          reportError(`Couldn't create folder ${v}`, err);
          return;
        }
        // Open the parent so the new folder is in view (the create event redraws the nav).
        if (parent.isRoot()) this.s.vaultCollapsed = false;
        else if (!this.s.expandedFolders.includes(parent.path)) this.s.expandedFolders.push(parent.path);
        this.plugin.saveSoon();
        this.renderNav();
      },
    }).open();
  }

  promptRenameFolder(folder) {
    const { vault, fileManager } = this.app;
    const dest = (name) => normalizePath(folder.parent && !folder.parent.isRoot() ? `${folder.parent.path}/${name}` : name);
    new RenameModal(this.app, {
      title: 'Rename folder',
      value: folder.name,
      validate: (v) => {
        const err = folderNameError(v);
        if (err) return err;
        const existing = vault.getAbstractFileByPath(dest(v));
        if (existing && existing !== folder) return 'A file or folder with that name already exists.';
        return null;
      },
      onSubmit: async (v) => {
        try {
          await fileManager.renameFile(folder, dest(v));
        } catch (err) {
          reportError(`Couldn't rename ${folder.name}`, err);
        }
      },
    }).open();
  }

  promptRenameProperty(node) {
    new RenameModal(this.app, {
      title: 'Rename property',
      value: node.name,
      validate: (v) => {
        const name = v.trim().toLowerCase();
        if (!name) return 'Enter a property name.';
        if (SKIPPED_PROPERTIES.has(name)) return 'Obsidian uses that name for something else.';
        if (name !== node.key && this.properties?.tagMap.has(name)) return 'That property already exists.';
        return null;
      },
      onSubmit: (v) => this.renameProperty(node, v.trim()),
    }).open();
  }

  /** Rename a property in every note that has it, keeping dates, and carry its Lynx settings over. */
  async renameProperty(node, name) {
    const { key } = node;
    if (name === node.name) return;
    let changed = 0;
    let skipped = 0;
    for (const file of this.filesAt(this.properties.pathsUnder(node))) {
      try {
        let renamed = false;
        await this.app.fileManager.processFrontMatter(file, (fm) => { renamed = renameKey(fm, key, name); }, keepDates(file));
        if (renamed) changed++; else skipped++;
      } catch (err) {
        skipped++;
        console.error(`Lynx: failed to rename a property in ${file.path}`, err);
      }
    }

    const s = this.s;
    const next = name.toLowerCase();
    // Obsidian keeps an assigned type by name (undocumented, like the icon lookup).
    const types = this.app.metadataTypeManager;
    const type = types?.getUserAssignedWidget?.(key);
    if (type && next !== key && !skipped) {
      types.unsetType?.(key);
      types.setUserType?.(name, type);
    }
    if (next !== key) {
      if (s.propertyIcons[key]) s.propertyIcons[next] = s.propertyIcons[key];
      delete s.propertyIcons[key];
      s.expandedProperties = s.expandedProperties.map((k) => (k === key ? next : k));
      const [property, value] = s.selection?.type === 'property' ? s.selection.key.split('\n') : [];
      if (property === key) {
        const selected = value === undefined ? next : `${next}\n${value}`;
        s.selection = { type: 'property', key: selected };
        // Keep the selection while the index catches up, as with tags.
        this.pendingTagKey = selected;
        window.setTimeout(() => { if (this.pendingTagKey === selected) this.pendingTagKey = null; }, 5000);
      }
    }
    await this.plugin.applySettings();
    new Notice(`Renamed ${node.name} to ${name} in ${plural(changed, 'note')}.${skipped ? ` Skipped ${skipped}.` : ''}`);
  }

  promptRenameTag(node) {
    new RenameModal(this.app, {
      title: 'Rename tag',
      value: node.path,
      validate: (v) => {
        const err = tagNameError(v);
        if (err) return err;
        if (v.replace(/^#/, '').toLowerCase().startsWith(`${node.key}/`)) return 'A tag can’t be moved inside itself.';
        return null;
      },
      onSubmit: (v) => this.renameTag(node, v.replace(/^#/, '')),
    }).open();
  }

  /**
   * Rename a tag (and its nested tags) in every note that uses it: inline #tags
   * and frontmatter. Renaming onto an existing tag merges the two.
   */
  async renameTag(node, newPath) {
    const { key: oldKey, path: oldPath } = node;
    const map = (t) => retag(t, oldKey, newPath);
    const summary = await this.retagNotes(node, map);

    // Carry icons, expanded state and the selection over to the new name.
    const s = this.s;
    const remap = (k) => map(k)?.toLowerCase() ?? null;
    for (const [k, icon] of Object.entries(s.tagIcons)) {
      const next = remap(k);
      if (!next) continue;
      delete s.tagIcons[k];
      s.tagIcons[next] ??= icon;
    }
    s.expandedTags = [...new Set(s.expandedTags.map((k) => remap(k) ?? k))];
    s.hiddenTags = [...new Set(s.hiddenTags.map((k) => remap(k) ?? k))];
    const nextSel = s.selection?.type === 'tag' && remap(s.selection.key);
    if (nextSel) {
      s.selection = { type: 'tag', key: nextSel };
      // The index catches up as Obsidian re-reads the notes; keep this selection meanwhile.
      this.pendingTagKey = nextSel;
      window.setTimeout(() => { if (this.pendingTagKey === nextSel) this.pendingTagKey = null; }, 5000);
    }
    await this.plugin.applySettings();

    new Notice(`Renamed #${oldPath} → #${newPath} in ${summary}.`);
  }

  // ---------------- drag and drop ----------------

  makeDropTarget(el, effect, handler) {
    const accepts = (e) => e.dataTransfer && Array.from(e.dataTransfer.types).includes(DRAG_MIME);
    el.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = effect;
      el.addClass('is-drop-target');
    });
    el.addEventListener('dragleave', () => el.removeClass('is-drop-target'));
    el.addEventListener('drop', (e) => {
      el.removeClass('is-drop-target');
      if (!accepts(e)) return;
      e.preventDefault();
      let paths;
      try { paths = JSON.parse(e.dataTransfer.getData(DRAG_MIME)); } catch { return; }
      const files = this.filesAt(Array.isArray(paths) ? paths : [paths]);
      if (files.length) handler(files);
    });
  }

  /** Tags drag onto other tags to nest there (desktop and tablet), renaming them in every note. */
  makeTagNestable(item, node) {
    item.draggable = !Platform.isPhone;
    item.addEventListener('dragstart', (e) => {
      this.draggedTag = node; // dataTransfer can't be read during dragover
      e.dataTransfer.setData(TAG_DRAG_MIME, node.key);
      e.dataTransfer.effectAllowed = 'move';
      // A solid badge: the row itself, with its see-through background, drags as a faint ghost.
      this.setDragBadge(e, `#${node.path}`);
    });
    item.addEventListener('dragend', () => { this.draggedTag = null; });
    // A tag drag (draggedTag can outlive one whose row was re-rendered away),
    // and not onto itself, inside itself, or where it already is.
    const accepts = (e) => {
      const tag = this.draggedTag;
      return tag && e.dataTransfer?.types.includes(TAG_DRAG_MIME) && node.key !== tag.key && !node.key.startsWith(`${tag.key}/`)
        && `${node.key}/${tag.name.toLowerCase()}` !== tag.key;
    };
    item.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      item.addClass('is-drop-target');
    });
    item.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      this.confirmNestTag(this.draggedTag, node);
    });
  }

  confirmNestTag(tag, parent) {
    const newPath = `${parent.path}/${tag.name}`;
    const merge = this.index.tagMap.has(newPath.toLowerCase());
    new ConfirmModal(this.app, {
      title: `Move #${tag.path} into #${parent.path}?`,
      text: `Lynx will rename it to #${newPath} in every note that uses it, nested tags included.`
        + (merge ? ` #${newPath} already exists, so the two will be merged.` : ''),
      action: 'Move',
      onConfirm: () => {
        if (!this.s.expandedTags.includes(parent.key)) this.s.expandedTags.push(parent.key);
        this.renameTag(tag, newPath);
      },
    }).open();
  }

  // ---------------- note list ----------------

  applyGeometry() {
    this.geo = rowGeometry(this.s);
    this.contentEl.toggleClass('lynx-compact', this.s.density === 'compact');
    const set = (name, value) => this.contentEl.style.setProperty(`--lynx-${name}`, value);
    set('row-h', `${this.geo.rowH}px`);
    set('thumb', `${this.geo.thumb}px`);
    set('title-lines', String(layoutOf(this.s).titleLines));
    set('preview-lines', String(Math.max(1, layoutOf(this.s).previewLines)));
    for (const k of ['pad', 'gap', 'groupH', 'titleSize', 'titleLH', 'previewSize', 'previewLH', 'tagsSize', 'tagsH', 'tagIcon']) {
      set(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), `${G[k]}px`);
    }
    set('pad', `${this.geo.pad}px`);
  }

  refreshList(force) {
    this.applyGeometry();
    this.entries = buildEntries(this.computeItems(), this.s.groupBy, this.s.sortOrder, new Set(this.s.pinned));
    // Keyboard and range selection follow the order on screen (pins and groups move rows).
    this.items = this.entries.filter((e) => e.kind === 'file').map((e) => e.file);
    this.paths = this.items.map((f) => f.path);
    this.offsets = [];
    let y = 0;
    for (const e of this.entries) {
      this.offsets.push(y);
      y += e.kind === 'group' ? G.groupH : this.geo.rowH;
    }
    this.entryIndex = new Map(this.entries.map((e, i) => [e.key, i]));
    for (const p of this.picked) if (!this.entryIndex.has(p)) this.picked.delete(p);
    this.headerTitle.setText(this.selectionLabel());

    for (const [k, el] of this.rendered) {
      if (force || this.dirty.has(k) || !this.entryIndex.has(k)) { el.remove(); this.rendered.delete(k); }
    }
    this.dirty.clear();

    this.spacer.style.height = `${y}px`;
    this.emptyEl.setText(this.items.length ? '' : 'No notes');
    this.emptyEl.toggle(this.items.length === 0);
    this.renderRows();
  }

  queueRender() {
    if (this.raf) return;
    this.raf = this.contentEl.win.requestAnimationFrame(() => { this.raf = 0; this.renderRows(); });
  }

  /** Index of the last entry starting at or above y. */
  entryAt(y) {
    let lo = 0;
    let hi = this.offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid] <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Render only the entries in (or near) the viewport; everything else is removed. */
  renderRows() {
    const n = this.entries.length;
    const top = this.listScroll.scrollTop;
    const view = this.listScroll.clientHeight || 800;
    const over = this.geo.rowH * 3;
    const start = n ? this.entryAt(Math.max(0, top - over)) : 0;
    let end = start;
    while (end < n && this.offsets[end] < top + view + over) end++;

    const want = new Set();
    for (let i = start; i < end; i++) want.add(this.entries[i].key);
    for (const [k, el] of this.rendered) {
      if (!want.has(k)) { el.remove(); this.rendered.delete(k); }
    }

    const lit = this.highlighted();
    for (let i = start; i < end; i++) {
      const e = this.entries[i];
      let el = this.rendered.get(e.key);
      if (!el) {
        el = e.kind === 'group'
          ? this.spacer.createDiv({ cls: 'lynx-group', text: e.label })
          : this.createRow(e.file);
        this.rendered.set(e.key, el);
      }
      el.style.top = `${this.offsets[i]}px`;
      el.lynxIndex = i;
      if (e.kind === 'file') {
        el.toggleClass('is-active', lit.has(e.key));
        el.toggleClass('is-before-active', lit.has(this.entries[i + 1]?.key));
        el.toggleClass('is-group-end', this.entries[i + 1]?.kind === 'group');
      }
    }
  }

  createRow(file) {
    const s = this.s;
    const row = this.spacer.createDiv('lynx-row');
    // On phones, long-press opens the menu and drag would fight scrolling.
    row.draggable = !Platform.isPhone;

    const inner = row.createDiv('lynx-row-inner');
    const text = inner.createDiv('lynx-row-text');
    const title = text.createDiv({ cls: 'lynx-row-title', text: file.basename });
    const lay = layoutOf(s);
    if (!lay.showTags && s.pinned.includes(file.path)) {
      // No tags row to say "Pinned": mark the title instead.
      const pin = title.createSpan({ cls: 'lynx-row-title-pin', attr: { 'aria-label': 'Pinned' } });
      setIcon(pin, 'pin');
      title.prepend(pin);
    }
    if (lay.previewLines > 0) this.fillPreview(file, text.createDiv('lynx-row-preview'));
    if (lay.showTags) {
      const tags = text.createDiv('lynx-row-tags');
      this.renderRowTags(file, tags);
      this.rowTagsRo.observe(tags); // fits it once laid out, and again if the width changes
    }
    if (lay.showImages) this.renderThumb(file, inner);

    // Hover comes from a real mouse only, so taps never leave a row "stuck" hovered.
    // Hovering also hides the separator above, which belongs to the previous row.
    const prevRow = () => {
      const prev = this.entries[row.lynxIndex - 1];
      return prev?.kind === 'file' ? this.rendered.get(prev.key) : null;
    };
    row.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      row.addClass('is-hover');
      prevRow()?.addClass('is-before-hover');
    });
    row.addEventListener('pointerleave', () => {
      row.removeClass('is-hover');
      prevRow()?.removeClass('is-before-hover');
    });

    row.addEventListener('mouseover', (e) => {
      if (this.picked.size || e.buttons) return;
      this.app.workspace.trigger('hover-link', {
        event: e, source: HOVER_SOURCE, hoverParent: this, targetEl: row,
        linktext: file.path, sourcePath: file.path,
      });
    });

    row.addEventListener('click', (e) => this.onRowClick(file, e));
    row.addEventListener('auxclick', (e) => { if (e.button === 1) this.openFile(file, 'tab'); });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.picked.size > 1 && this.picked.has(file.path)) this.filesMenu(e, this.pickedFiles());
      else {
        this.clearPicked();
        const pin = (menu) => this.addPinItem(menu, [file]);
        this.showFileMenu(e, file, pin, (menu) => menu.addItem((i) => i.setTitle('Delete').setIcon('trash-2')
          .setWarning(true).onClick(() => this.confirmDelete([file]))));
      }
    });
    row.addEventListener('dragstart', (e) => {
      // Dragging a selected row carries the whole selection.
      const files = this.picked.has(file.path) ? this.pickedFiles() : [file];
      e.dataTransfer.setData(DRAG_MIME, JSON.stringify(files.map((f) => f.path)));
      e.dataTransfer.setData('text/plain', files.map((f) => this.app.fileManager.generateMarkdownLink(f, '')).join('\n'));
      e.dataTransfer.effectAllowed = 'copyMove';
      if (files.length > 1) this.setDragBadge(e, plural(files.length, 'file'));
    });
    return row;
  }

  /** A small "3 files" badge under the pointer instead of a snapshot of one row. */
  setDragBadge(e, text) {
    const badge = this.contentEl.doc.body.createDiv({ cls: 'lynx-drag-badge', text });
    e.dataTransfer.setDragImage(badge, -12, -12);
    window.setTimeout(() => badge.remove(), 0);
  }

  // ---------------- multi-select ----------------

  /** Rows shown selected: the multi-selection, or else just the open note. */
  highlighted() {
    if (this.picked.size) return this.picked;
    return new Set(this.activePath ? [this.activePath] : []);
  }

  /** Selected files in list order. */
  pickedFiles() {
    return this.items.filter((f) => this.picked.has(f.path));
  }

  clearPicked() {
    if (!this.picked.size) return;
    this.picked.clear();
    this.renderRows();
  }

  /**
   * Click opens; Cmd/Ctrl-click adds or removes a row from the selection;
   * Shift-click selects the range from the last clicked row.
   */
  onRowClick(file, e) {
    const { paths } = this;
    if (e.shiftKey) {
      this.picked = new Set(rangeBetween(paths, this.anchor ?? this.activePath, file.path));
      this.cursor = file.path;
    } else if (Keymap.isModifier(e, 'Mod')) {
      // Start from the open note, so Cmd-click on a second row selects both.
      if (!this.picked.size && this.activePath && this.entryIndex.has(this.activePath)) this.picked.add(this.activePath);
      if (this.picked.has(file.path)) this.picked.delete(file.path); else this.picked.add(file.path);
      this.anchor = this.cursor = file.path;
    } else {
      this.picked.clear();
      this.anchor = this.cursor = file.path;
      this.openFile(file, false);
      return;
    }
    this.renderRows();
  }

  renderRowTags(file, el) {
    if (this.s.pinned.includes(file.path)) {
      // First in the line, so a long run of tags can't push it out of sight.
      const span = el.createSpan('lynx-row-tag is-pin');
      setIcon(span.createSpan('lynx-row-tag-icon'), 'pin');
      span.createSpan({ text: 'Pinned' });
    }
    const tags = this.s.showNavTags
      ? fileTags(this.app, file).filter((t) => !this.isTagHidden(t.toLowerCase())) : [];
    tags.forEach((t) => {
      const span = el.createSpan('lynx-row-tag');
      setIcon(span.createSpan('lynx-row-tag-icon'), this.s.tagIcons[t.toLowerCase()] || DEFAULT_TAG_ICON);
      span.createSpan({ text: t.split('/').pop() });
    });
    if (!this.s.showProperties) return;
    // After the tags, on the same line, so rows keep their height.
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    for (const [property, value] of Object.entries(frontmatter || {})) {
      const lower = property.toLowerCase();
      const off = SKIPPED_PROPERTIES.has(lower) || this.s.hiddenProperties.includes(lower);
      const values = off ? [] : propertyValues(value);
      if (!values.length) continue;
      const span = el.createSpan({ cls: 'lynx-row-tag is-property', attr: { 'aria-label': property } });
      setIcon(span.createSpan('lynx-row-tag-icon'), propertyIcon(this.app, property, this.s.propertyIcons[lower]));
      span.createSpan({ text: values.join(', ') });
    }
  }

  /** Thumbnail box: an image (shrunk when worth it) or, for other attachments, a type icon. */
  renderThumb(file, inner) {
    const thumb = thumbnailFor(this.app, file);
    if (!thumb) {
      if (file.extension === 'md') return;
      const box = inner.createDiv('lynx-row-thumb is-file');
      setIcon(box.createSpan('lynx-thumb-placeholder'), KIND_ICONS[fileKind(file.extension)]);
      return;
    }

    // Placeholder icon shows until the image loads, then the image fades in.
    // Images that load almost immediately (already cached) skip the fade.
    const box = inner.createDiv('lynx-row-thumb');
    setIcon(box.createSpan('lynx-thumb-placeholder'), 'image');
    const img = box.createEl('img', { attr: { decoding: 'async', draggable: 'false', alt: '' } });
    const born = performance.now();
    img.addEventListener('load', () => {
      if (performance.now() - born < 80) box.addClass('is-instant');
      box.addClass('is-loaded');
    });

    if (!thumb.file || !SCALABLE_EXTS.has(thumb.file.extension.toLowerCase())) {
      img.src = thumb.src;
      return;
    }
    const px = Math.round(this.geo.thumb * (window.devicePixelRatio || 1));
    const cache = this.plugin.thumbs;
    const ready = cache.peek(thumb.file, px);
    if (ready !== undefined) {
      img.src = ready ?? thumb.src;
      return;
    }
    cache.load(thumb.file, px, () => img.isConnected).then((url) => {
      if (url !== undefined && img.isConnected) img.src = url ?? thumb.src;
    });
  }

  fillPreview(file, el) {
    if (file.extension !== 'md') {
      // Attachments: type and size, e.g. "PDF · 1.2 MB".
      el.setText(`${file.extension.toUpperCase()} · ${formatSize(file.stat.size)}`);
      return;
    }
    const hit = lruGet(this.previewCache, file.path);
    if (hit && hit.mtime === file.stat.mtime) { el.setText(hit.text); return; }
    this.app.vault.cachedRead(file).then((raw) => {
      const text = extractPreview(raw, this.app.metadataCache.getFileCache(file));
      lruSet(this.previewCache, file.path, { mtime: file.stat.mtime, text }, MAX_PREVIEWS);
      if (el.isConnected) el.setText(text);
    }).catch(() => {});
  }

  async openFile(file, newLeaf, opts) {
    // Files Obsidian can't open (listed with "Detect all file extensions" on)
    // open in their default app, and their row stays selected, as no note opens to move it.
    if (!opensInObsidian(this.app, file)) {
      this.setActive(file.path, false);
      // true skips the "unknown file type" warning, as Obsidian's own
      // "Open in default app" does. Executables still ask.
      await this.app.openWithDefaultApp(file.path, true);
      return;
    }
    await this.app.workspace.getLeaf(newLeaf || false).openFile(file, opts);
    // On phones, close the sidebar drawer so the note is in view, like the core file explorer.
    if (Platform.isPhone) {
      const { leftSplit, rightSplit } = this.app.workspace;
      const root = this.leaf.getRoot();
      if (root === leftSplit || root === rightSplit) root.collapse();
    }
  }

  setActive(path, scroll) {
    this.activePath = path;
    if (path && !this.picked.has(path)) {
      this.picked.clear();
      this.anchor = this.cursor = path;
    }
    const i = path ? this.entryIndex.get(path) ?? -1 : -1;
    if (scroll && i >= 0) this.ensureVisible(i); // re-renders
    else this.renderRows();
  }

  /** Scroll so entry i is fully visible. */
  ensureVisible(i) {
    const h = this.geo.rowH;
    const sc = this.listScroll;
    const top = this.offsets[i] + this.spacer.offsetTop; // offsetTop: the list's top inset
    const view = sc.clientHeight - this.room; // the bottom of the list may be under the vault bar
    if (top < sc.scrollTop) sc.scrollTop = top - this.spacer.offsetTop;
    else if (top + h > sc.scrollTop + view) sc.scrollTop = top + h - view;
    this.renderRows();
  }

  reveal(file) {
    if (!file?.parent || this.plugin.isHidden(file.path)) return;
    if (!this.s.showFolders) { this.showPane('list'); this.setActive(file.path, true); return; }
    const exp = this.s.expandedFolders;
    for (let p = file.parent.parent; p && !p.isRoot(); p = p.parent) if (!exp.includes(p.path)) exp.push(p.path);
    this.s.vaultCollapsed = false;
    this.select(file.parent.isRoot() ? { type: 'all' } : { type: 'folder', path: file.parent.path });
    this.setActive(file.path, true);
  }

  async onListKey(e) {
    if (!this.items.length) return;
    const last = this.items.length - 1;
    const { paths } = this;
    if (e.key === 'Escape' && this.picked.size) { e.preventDefault(); this.clearPicked(); return; }
    if (e.key.toLowerCase() === 'a' && Keymap.isModifier(e, 'Mod')) {
      e.preventDefault();
      this.picked = new Set(paths);
      this.renderRows();
      return;
    }
    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      // Grow or shrink the selection from the anchor.
      e.preventDefault();
      this.anchor ??= this.activePath;
      const from = paths.indexOf(this.cursor ?? this.anchor);
      const to = Math.max(0, Math.min(last, from + (e.key === 'ArrowDown' ? 1 : -1)));
      this.cursor = paths[to];
      this.picked = new Set(rangeBetween(paths, this.anchor, this.cursor));
      this.ensureVisible(this.entryIndex.get(this.cursor));
      return;
    }
    const cur = paths.indexOf(this.activePath);
    if (e.key === 'Enter' && cur >= 0) {
      e.preventDefault();
      await this.openFile(this.items[cur], false, { active: true });
      return;
    }
    const next = {
      ArrowDown: Math.min(last, cur + 1),
      ArrowUp: Math.max(0, cur - 1),
      Home: 0,
      End: last,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    // Moving onto a file Obsidian can't open selects it, without launching its app.
    const file = this.items[next];
    if (!opensInObsidian(this.app, file)) this.setActive(file.path, true);
    else await this.openFile(file, false, { active: false });
    this.listScroll.focus();
  }

  // ---------------- layout: side by side, or stacked when narrow ----------------

  /** Stack the panes when the list would be squeezed below MIN_LIST_WIDTH. */
  updateLayout() {
    const width = this.contentEl.clientWidth;
    if (!width) return; // hidden (e.g. collapsed sidebar): keep the current layout
    const single = width < this.s.navWidth + MIN_LIST_WIDTH;
    if (single === this.single) return;
    this.single = single;
    const root = this.contentEl;
    // Switch without the slide animation.
    root.addClass('is-swiping');
    root.toggleClass('is-single-pane', single);
    root.toggleClass('shows-list', single && this.pane === 'list');
    this.navEl.style.width = single ? '' : `${this.s.navWidth}px`;
    root.win.requestAnimationFrame(() => root.win.requestAnimationFrame(() => root.removeClass('is-swiping')));
    this.queueRender();
  }

  setupDivider(d) {
    this.registerDomEvent(d, 'pointerdown', (e) => {
      e.preventDefault();
      d.setPointerCapture(e.pointerId);
      const left = this.contentEl.getBoundingClientRect().left;
      const total = this.contentEl.clientWidth;
      const move = (ev) => {
        // Never drag the list narrower than the point where the panes would stack.
        const w = Math.round(Math.max(MIN_NAV_WIDTH, Math.min(total - MIN_LIST_WIDTH, ev.clientX - left)));
        this.navEl.style.width = `${w}px`;
        this.s.navWidth = w;
      };
      const up = () => {
        d.removeEventListener('pointermove', move);
        d.removeEventListener('pointerup', up);
        this.plugin.saveSoon();
      };
      d.addEventListener('pointermove', move);
      d.addEventListener('pointerup', up);
    });
  }

  showPane(pane) {
    this.pane = pane;
    if (!this.single) return;
    this.contentEl.toggleClass('shows-list', pane === 'list');
    if (pane === 'list') this.queueRender();
  }

  /** Swipe right on the note list to go back; the panes follow the finger. */
  setupSwipeBack(list) {
    let start = null; // {x, y, axis}
    const reset = () => {
      this.contentEl.removeClass('is-swiping');
      list.style.transform = '';
      this.navEl.style.transform = '';
      start = null;
    };
    this.registerDomEvent(list, 'touchstart', (e) => {
      if (e.touches.length !== 1 || !this.single || this.pane !== 'list') return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY, axis: null };
    }, { passive: true });
    this.registerDomEvent(list, 'touchmove', (e) => {
      if (!start) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (!start.axis) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        start.axis = Math.abs(dx) > Math.abs(dy) && dx > 0 ? 'x' : 'y';
        if (start.axis === 'x') this.contentEl.addClass('is-swiping');
      }
      if (start.axis !== 'x') return;
      const d = Math.max(0, dx);
      list.style.transform = `translateX(${d}px)`;
      this.navEl.style.transform = `translateX(${-30 + (30 * d) / (list.clientWidth || 1)}%)`;
    }, { passive: true });
    this.registerDomEvent(list, 'touchend', (e) => {
      if (!start) return;
      const swiped = start.axis === 'x' && e.changedTouches[0].clientX - start.x > list.clientWidth * 0.3;
      reset();
      if (swiped) this.showPane('nav');
    });
    this.registerDomEvent(list, 'touchcancel', reset);
  }
}

// ======================================================================
// Settings tab
// ======================================================================

class LynxSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.containerEl.addClass('lynx-settings');
    this.applyHidden = debounce(() => this.plugin.applySettings({ reindex: true }), 600, true);
  }

  // Obsidian's declarative settings: renders grouped rows under each heading.
  getSettingDefinitions() {
    const toggle = (name, key) => ({ name, control: { type: 'toggle', key } });
    const dropdown = (name, key, options) => ({ name, control: { type: 'dropdown', key, options } });
    return [
      {
        type: 'group',
        heading: 'Navigation',
        items: [
          toggle('Search', 'showSearch'),
          toggle('Folders', 'showFolders'),
          toggle('Tags', 'showNavTags'),
          toggle('Properties', 'showProperties'),
        ],
      },
      {
        type: 'group',
        heading: 'Notes List',
        items: [
          dropdown('Density', 'density', DENSITY_OPTIONS),
          dropdown('Sort by', 'sortOrder', SORT_OPTIONS),
          dropdown('Group by', 'groupBy', GROUP_OPTIONS),
        ],
      },
      {
        type: 'group',
        heading: 'Editor',
        items: [
          toggle('Tags', 'editorTags'),
          toggle('Links', 'editorLinks'),
          toggle('All properties', 'editorProps'),
        ],
      },
      {
        type: 'group',
        heading: 'Interface',
        items: [
          toggle('Vault switcher', 'vaultSwitcherVisible'),
          toggle('Status bar', 'statusBarVisible'),
          toggle('Tab bar', 'tabBarVisible'),
          toggle('Breadcrumb', 'breadcrumbVisible'),
          toggle('Scrollbars', 'scrollbarsVisible'),
        ],
      },
      // Appears once something has been hidden (right-click it). Emptying a field
      // keeps it on screen for now; it goes away the next time the tab is opened.
      ...this.hiddenSettings(),
    ];
  }

  /** The Advanced group: one list for each kind of thing that has something hidden. */
  hiddenSettings() {
    const field = (name, key, desc, placeholder) =>
      ({ name, desc, control: { type: 'textarea', key, placeholder: `Example: ${placeholder}` } });
    const { hiddenFolders, hiddenTags, hiddenProperties } = this.plugin.settings;
    const items = [
      hiddenFolders.length && field('Hidden folders', 'hiddenFolders', 'One per line. Hides contents from lists and search.', 'attachments'),
      hiddenTags.length && field('Hidden tags', 'hiddenTags', 'One per line.', 'draft'),
      hiddenProperties.length && field('Hidden properties', 'hiddenProperties', 'One per line.', 'created'),
    ].filter(Boolean);
    return items.length ? [{ type: 'group', heading: 'Advanced', items }] : [];
  }

  /** Re-read the definitions for the next visit, without redrawing under the user. */
  hide() {
    this.settingItems = this.getSettingDefinitions();
  }

  getControlValue(key) {
    const v = this.plugin.settings[key];
    if (Array.isArray(v)) return v.join('\n'); // the Advanced lists
    return typeof v === 'number' ? String(v) : v; // dropdowns hold strings
  }

  async setControlValue(key, value) {
    if (key === 'hiddenFolders') {
      // Typing fires this on every keystroke: parse now, rescan once typing pauses.
      const paths = value.split('\n').map((p) => normalizePath(p.trim()).replace(/^\/+|\/+$/g, '')).filter(Boolean);
      this.plugin.settings.hiddenFolders = [...new Set(paths)];
      this.applyHidden();
      return;
    }
    if (key === 'hiddenTags' || key === 'hiddenProperties') {
      const names = value.split('\n').map((n) => n.trim().replace(/^#/, '').toLowerCase()).filter(Boolean);
      this.plugin.settings[key] = [...new Set(names)];
      this.applyHidden();
      return;
    }
    this.plugin.settings[key] = typeof DEFAULT_SETTINGS[key] === 'number' ? Number(value) : value;
    await this.plugin.applySettings();
  }
}

// ======================================================================
// Plugin
// ======================================================================

module.exports = class LynxPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.saveSoon = debounce(() => this.saveSettings(), 500, true);
    this.thumbs = new ThumbnailCache(this.app);
    this.register(() => this.thumbs.clear());
    this.search = new SearchIndex(this.app, (p) => this.isHidden(p));
    this.search.attach(this);
    this.strips = new NoteStrips(this);
    this.strips.attach();
    this.attachInterface();

    this.registerView(VIEW_TYPE, (leaf) => new LynxView(leaf, this));
    // Lets the core Page Preview plugin show note previews when hovering list rows.
    this.registerHoverLinkSource(HOVER_SOURCE, { display: 'Lynx', defaultMod: true });
    this.settingTab = new LynxSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

    this.addCommand({ id: 'open', name: 'Open', callback: () => this.activate(true) });
    this.addCommand({ id: 'search', name: 'Search notes', callback: () => new SearchModal(this).open() });
    this.addCommand({
      id: 'reveal-active-file',
      name: 'Reveal active file',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) this.activate(true).then((view) => view?.reveal(file));
        return true;
      },
    });
  }

  /** Runs only when the user turns Lynx on, so a closed sidebar stays closed on later launches. */
  onUserEnable() {
    this.app.workspace.onLayoutReady(() => this.activate(false));
  }

  async activate(reveal) {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeftLeaf(false);
      if (!leaf) return null;
      await leaf.setViewState({ type: VIEW_TYPE, active: reveal });
    }
    if (reveal) await workspace.revealLeaf(leaf);
    return leaf.view instanceof LynxView ? leaf.view : null;
  }

  /** Open a file through the Lynx view when there is one (it tidies up on phones). */
  async openFile(file, newLeaf) {
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
    if (view instanceof LynxView) return view.openFile(file, newLeaf);
    return this.app.workspace.getLeaf(newLeaf || false).openFile(file);
  }

  /** Apply the Interface settings now, in windows opened later, and undo them on unload. */
  attachInterface() {
    const { workspace } = this.app;
    this.syncInterface();
    this.registerEvent(workspace.on('window-open', (win) => this.syncInterface(true, win.doc.body)));
    workspace.onLayoutReady(() => this.syncInterface()); // pop-outs restored at launch
    this.register(() => this.syncInterface(false));
  }

  /** Set the Interface classes on one body, or on every window's. */
  syncInterface(on = true, body) {
    const bodies = new Set(body ? [body] : [this.app.workspace.containerEl.doc.body]);
    if (!body) this.app.workspace.iterateAllLeaves((l) => bodies.add(l.view.containerEl.doc.body));
    for (const b of bodies) {
      for (const [key, cls] of Object.entries(INTERFACE_CLASSES)) b.toggleClass(cls, on && !this.settings[key]);
    }
  }

  async loadSettings() {
    const data = (await this.loadData()) || {};
    const settings = structuredClone(DEFAULT_SETTINGS);
    // Only known keys, so retired settings drop out of data.json on next save.
    for (const key of Object.keys(settings)) if (key in data) settings[key] = data[key];
    this.settings = settings;
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  isHidden(path) {
    return isHiddenPath(this.settings.hiddenFolders, path);
  }

  /** Save, then redraw every Lynx view with the new settings. `reindex` rescans tags too. */
  async applySettings({ reindex = false, refreshTab = false } = {}) {
    await this.saveSettings();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (!(leaf.view instanceof LynxView)) continue;
      if (reindex) leaf.view.needFullIndex = true;
      leaf.view.refresh(true);
    }
    this.strips.refreshAll();
    this.syncInterface();
    // Obsidian re-reads a settings tab's values only on update(), so refresh it when
    // something other than its own field changed them. Not while typing in it.
    if (refreshTab) this.settingTab.update();
  }
};

/* nosourcemap */