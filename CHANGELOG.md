# Changelog

## 0.1.0

First version.

- Comments on lines and line ranges, with replies, edit, delete and resolve, using VS Code's native comment threads. Threads stay collapsed; a faint preview and a hover show the content.
- Line highlights in six colours (translucent yellow by default).
- One read marker per file, with a gutter bar, a "read up to here" label and the percentage read in the status bar.
- "Line Notes" sidebar: comments, highlights and progress of the current file, and an overview of all annotated files.
- Storage in a `.linenotes/` folder discovered like `.git`, one JSON file per source file; optional `.gitignore` entry to keep notes private.
- Annotations follow the code while editing and are re-anchored by text after external changes; annotations whose code disappeared are flagged as outdated instead of being removed.
