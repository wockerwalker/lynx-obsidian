# Lynx

![Lynx in Obsidian: the sidebar of folders and tags, the notes list, and the editor with tags and links above the note title](images/hero.webp)

A lean two-pane navigator for Obsidian, inspired by the best of Bear Notes, Apple Notes and Craft. Folders and tags on one side, a clean list of notes on the other. Works on desktop and mobile.

- **If you love Bear Notes:** nested tags with their own icons, in a sidebar built for browsing them.
- **If you love Apple Notes:** a familiar list with titles, previews and thumbnails, grouped by date if you like.
- **If you love Craft:** a calm, uncluttered page, with tags and links in one quiet line above the title.

Lynx opens in the left sidebar. When the sidebar is too narrow for two panes, it shows one at a time, and on touch screens you can swipe right to go back.

## Lynx vs Notebook Navigator

Wondering how this differs from Notebook Navigator? Lynx sets itself apart in 3 ways:

1. **Refinement:** Lynx is opinionated about simplicity and polish. NN eschews simplicity and polish for infinite flexibility.
2. **Noise:** NN doesn't touch the editor, whereas Lynx streamlines it with a quiet line for tags and links.
3. **Performance:** Lynx clocks in under 3% of the size of NN, and is faster as a result.

## Features

### Folders and tags

- Navigate folders and tags in one list.
- Give any tag or folder its own icon.
- Rename or delete a tag across every note that uses it.
- Create a new note directly in a folder or with a tag.
- Create and rename folders.
- Folder notes: on desktop and tablet, clicking a folder opens the note, canvas or base inside it with the same name.

### Notes list

- Rows of uniform height with title, preview text, tags and an image thumbnail.
- With Obsidian's "Detect all file extensions" on, also lists files Obsidian can't open, which open in their default app.
- Three densities: Comfortable, Cozy and Compact.
- Sort by modified date, created date or title. Group by date or folder.
- Pin notes to the top of a list.

### Drag and drop

On desktop and tablet:

- Drag notes onto a folder to move them.
- Drag notes onto a tag to add that tag.
- Drag a tag onto another tag to nest it there.
- Drag notes into the editor to insert links to them.

### Search

Find notes by title or text. Every word must match, and `"quotes"` search for an exact phrase. Title matches come first.

If the [Omnisearch](https://github.com/scambier/obsidian-omnisearch) plugin is enabled, Lynx uses it for search, including its ranking and fuzzy matching.

### Quiet line

Each note gets one quiet line showing its tags and a count of its links and backlinks. Add a tag from the **+** button, or open the link count to jump to a connected note.

> [!NOTE]
> Lynx **hides the properties block by default**. Your properties are not changed. To see them, turn on **All properties** under **Editor** in Lynx's settings.

### Fewer distractions

For a calmer window, Lynx can hide Obsidian's vault switcher, status bar and tab bar. Turn off any of them under **Interface** in Lynx's settings.

### Light and dark

Lynx follows your Obsidian theme and color scheme.

![Lynx in dark mode: folders and tags, the notes list with a selected note, and the editor](images/screenshot-dark.webp)

![Lynx in light mode: folders and tags, the notes list with a selected note, and the editor](images/screenshot-light.webp)

## Commands

| Command | What it does |
| --- | --- |
| Open | Show the Lynx view |
| Search notes | Search by title or text |
| Reveal active file | Show the current file in its folder |

No hotkeys are set by default. You can add your own under **Settings → Hotkeys**.

## Settings

- **Navigation:** show or hide Search, Folders and Tags.
- **Notes list:** density, sort order and grouping.
- **Editor:** show or hide tags, links and properties.
- **Interface:** show or hide the vault switcher, status bar and tab bar.

## What Lynx changes in your notes

Lynx only edits notes when you ask it to:

- **Adding a tag** writes it to the note's `tags` property.
- **Removing a tag** from a note takes it out of that property.
- **Renaming a tag** updates it in properties and in the text, including nested tags. Renaming to an existing tag merges the two.
- **Deleting a tag** removes it from properties. Where it is written in the text, the word stays and only the `#` is removed.

Tag edits keep each note's created date and its place in modified order (the modified time moves on by two seconds so sync tools notice the change). Deleted files go to the trash, following your Obsidian settings.

Renaming or deleting a tag can touch many notes at once, so keep a backup of your vault.

## Privacy

Lynx collects no data and needs no account. If a note embeds an image from the web, Lynx may load that image from its web address to show the thumbnail. The Cozy and Compact densities show no thumbnails.

---

Lynx is an independent plugin and is not affiliated with Bear, Apple, Craft or Notebook Navigator.
