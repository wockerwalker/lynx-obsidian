# Lynx

**Craft, without sacrificing the power of Obsidian.**

![Lynx in Obsidian: the sidebar of folders and tags, the notes list, and the editor with tags and links above the note title](images/hero.webp)

A lean two-pane navigator for Obsidian, inspired by the best of Bear Notes, Apple Notes and Craft Notes. Folders and tags on one side, a clean list of notes on the other. Works on desktop and mobile.

- **If you love Bear Notes:** nested tags with their own icons, in a sidebar built for browsing them.
- **If you love Apple Notes:** a familiar list with titles, previews and thumbnails, grouped by date if you like.
- **If you love Craft Notes:** a calm, uncluttered page, with tags and links in one quiet line above the title.

Lynx opens in the left sidebar. When the sidebar is too narrow for two panes, it shows one at a time, and on touch screens you can swipe right to go back.

## Features

### Folders and tags

- Folders sit above tags, and nested tags form a tree.
- **Untagged** collects the notes that have no tags.
- Give any tag its own icon.
- Rename or delete a tag across every note that uses it.
- Create a new note directly in a folder or with a tag.

### Notes list

- Rows of uniform height with title, preview text, tags and an image thumbnail.
- Three densities: Comfortable, Cozy and Compact.
- Sort by modified date, created date or title. Group by date or folder.
- Select several files to open, move or delete them together.

### Drag and drop

On desktop and tablet:

- Drag notes onto a folder to move them.
- Drag notes onto a tag to add that tag.
- Drag notes into the editor to insert links to them.

### Search

Find notes by title or text. Every word must match, and `"quotes"` search for an exact phrase. Title matches come first.

### Above the note title

Each note gets one quiet line showing its tags and a count of its links and backlinks. Add a tag from the **+** button, or open the link count to jump to a connected note.

> [!NOTE]
> Lynx **hides the properties block by default**. Your properties are not changed. To see them, turn on **Properties** under **Editor** in the Lynx settings.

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

## What Lynx changes in your notes

Lynx only edits notes when you ask it to:

- **Adding a tag** writes it to the note's `tags` property.
- **Removing a tag** from a note takes it out of that property.
- **Renaming a tag** updates it in properties and in the text, including nested tags. Renaming to an existing tag merges the two.
- **Deleting a tag** removes it from properties. Where it is written in the text, the word stays and only the `#` is removed.

Tag edits keep each note's created and modified dates. Deleted files go to the trash, following your Obsidian settings.

Renaming or deleting a tag can touch many notes at once, so keep a backup of your vault.

## Privacy

Lynx collects no data and needs no account. If a note embeds an image from the web, Lynx may load that image from its web address to show the thumbnail. The Cozy and Compact densities show no thumbnails.

---

Lynx is an independent plugin and is not affiliated with Bear, Apple or Craft.
