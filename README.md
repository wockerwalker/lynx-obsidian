# Lynx

![Lynx in Obsidian: the sidebar of folders and tags, the notes list, and the editor with tags and links above the note title](images/hero.webp)

A lean two-pane navigator for Obsidian, inspired by the best of Bear and Apple Notes. Folders, tags and properties on one side, a clean list of notes on the other. Works on desktop and mobile.

- **If you love Bear:** nested tags with their own icons, in a sidebar built for browsing them.
- **If you love Apple Notes:** a familiar list with titles, previews and thumbnails.
- **If you love Obsidian:** the full power of properties and links, within easier reach.

## Lynx vs Notebook Navigator

Wondering how this differs from Notebook Navigator? Lynx sets itself apart in 3 ways:

1. **Refinement:** Lynx is opinionated about simplicity and polish. NN eschews those things for infinite flexibility.
2. **Noise:** NN doesn't touch the editor. Lynx streamlines it with a quiet line for tags, properties and links.
3. **Performance:** Lynx clocks in at under 3% of the size of NN, and is far faster as a result.

## Features

### Navigation

Folders, tags and properties in one sidebar.

- Browse nested folders and tags, with support for folder notes.
- Turn on **Properties** to browse notes by property and value.
- Create notes directly within a folder or tag.
- Hide any folder, tag or property you don't need to see.

### Notes list

Rich previews in rows of uniform height.

- Title, preview text and an image thumbnail.
- Inline tag and property previews.
- Three densities: Comfortable, Cozy and Compact.
- Sort by modified date, created date or title, and pin notes to the top.

### Editor

Tags, properties and links, streamlined into one quiet line above the title.

- Add a tag from the **+** button.
- Open the property count to see and edit properties.
- Open the link count to jump to linked or backlinked notes.

### Search

Search that just works. Find notes by title or text. `"quotes"` search for an exact phrase. Title matches come first.

If the [Omnisearch](https://github.com/scambier/obsidian-omnisearch) plugin is enabled, Lynx uses it for search, including its ranking and fuzzy matching.

### Tools

Organize your notes right from the sidebar.

- **Rename** folders, tags and properties. Tag and property renames update every note that uses them.
- **Nest** a tag by dragging it onto another.
- **Iconize** any folder, tag or property.
- **Delete** tags across notes.
- **Drag** notes onto a folder to move them, onto a tag to tag them, or into the editor to link them.

### Light and dark

Lynx follows your Obsidian theme and color scheme.

![Lynx in dark mode: folders and tags, the notes list with a selected note, and the editor](images/screenshot-dark.webp)

![Lynx in light mode: folders and tags, the notes list with a selected note, and the editor](images/screenshot-light.webp)

### Fewer distractions

For a calmer window, Lynx can hide Obsidian's vault switcher, status bar, tab bar, scrollbars and, on desktop, the breadcrumb above a note. Turn off any of them under **Interface** in Lynx's settings.

## Commands

| Command | What it does |
| --- | --- |
| Open | Show the Lynx view |
| Search notes | Search by title or text |
| Reveal active file | Show the current file in its folder |

No hotkeys are set by default. You can add your own under **Settings → Hotkeys**.

## Settings

- **Navigation:** show or hide Search, Folders, Tags and Properties.
- **Notes list:** density and sort order.
- **Editor:** show or hide tags, properties and links.
- **Interface:** show or hide the vault switcher, status bar, tab bar, breadcrumb and scrollbars.
- **Advanced:** hidden folders, tags and properties. It appears once you've hidden something.

## What Lynx changes in your notes

Lynx only edits notes when you ask it to:

- **Adding a tag** writes it to the note's `tags` property.
- **Removing a tag** from a note takes it out of that property.
- **Renaming a tag** updates it in properties and in the text, including nested tags. Renaming to an existing tag merges the two.
- **Renaming a property** updates its name in every note that has it.
- **Editing properties** above the title saves them as Obsidian normally does.
- **Deleting a tag** removes it from properties. Where it is written in the text, the word stays and only the `#` is removed.

Tag edits and property renames keep your notes' place in date sorting.

## Privacy

Lynx collects no data and needs no account. If a note embeds an image from the web, Lynx may load that image from its web address to show the thumbnail. The Cozy and Compact densities show no thumbnails.

---

Lynx is an independent plugin and is not affiliated with Bear, Apple, Obsidian or Notebook Navigator.
