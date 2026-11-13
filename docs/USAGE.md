# Using Line Notes

- [Comments](#comments)
- [Highlights](#highlights)
- [Read marker](#read-marker)
- [The sidebar](#the-sidebar)
- [Private or shared notes](#private-or-shared-notes)
- [When the code changes](#when-the-code-changes)
- [All commands](#all-commands)
- [Settings](#settings)
- [Colours](#colours)
- [Troubleshooting](#troubleshooting)

Line Notes works on files that are saved on disk in a local folder. It never writes to those files.

## Comments

**Add one:** put the cursor on a line (or select several lines) and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd>, or hover the gutter just right of the line numbers and click the **+**. Type your note and press **Add Comment**.

After you add it, the box closes. What stays visible is deliberately small:

- a comment icon in the gutter,
- a faint, shortened preview at the end of the line, e.g. `💬 Why is taxRate a plain number? … (+1 reply)`.

**Read one:** hover the line. The whole thread appears, with links to *Reply*, *Open thread*, *Resolve* and *Delete*.

**Work with one:** click the gutter icon (or *Open thread* in the hover) to open the thread under the code. There you can:

| | |
|---|---|
| Reply | type in the box at the bottom |
| Edit a comment | pencil icon on the comment |
| Delete a comment | bin icon on the comment (asks first — there is no undo) |
| Resolve / reopen the thread | tick icon in the thread header |
| Delete the whole thread | bin icon in the thread header (asks first) |
| Close the box | the `^` icon in the header, or <kbd>Esc</kbd> |

Resolved threads show `✓` instead of `💬` in the preview. Comments accept Markdown.

Your name on comments comes from the `lineNotes.authorName` setting; if that is empty, from `git config user.name`; otherwise from your operating-system user name.

## Highlights

**Highlight:** select lines (or just put the cursor on one) and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd>. Whole lines are highlighted.

**Remove:** press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> again on highlighted lines, or use *Line Notes: Remove Highlight*. Removing the middle of a highlighted block splits it in two, as a highlighter pen in a document would.

**Other colours:** *Line Notes: Highlight with Colour…* offers yellow, green, blue, pink, orange and purple. Highlighting over an existing highlight replaces its colour. Change the colour used by the shortcut with the `lineNotes.highlight.defaultColor` setting.

With several cursors/selections, every selection is highlighted. Highlights also show as marks in the scrollbar.

## Read marker

Each file has at most one read marker, meaning *"I have read everything up to and including this line."*

| | |
|---|---|
| Set / move it | cursor on the line, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> |
| Jump back to it | click `📖 58%` in the status bar, or *Line Notes: Go to Read Marker* |
| Finished the file | *Line Notes: Mark Whole File Read* |
| Remove it | *Line Notes: Clear Read Marker* |

What you see: a green bar in the gutter beside every line you have read, a dashed rule and a small `── read up to here · 58% ──` label on the marker line, and the percentage in the status bar.

The percentage is *marker line ÷ lines in the file*, rounded down — it only says 100% when the last line is reached.

If you would like read lines to fade out, turn on `lineNotes.read.dimReadLines`.

## The sidebar

Click the Line Notes icon in the activity bar.

**Current File** shows, for the file you are looking at:

- a progress line — `▰▰▰▰▰▰▱▱▱▱ 58% read · line 20 of 34` (click to jump to the marker),
- **Comments** — first line of each thread, with its line number, author and number of replies,
- **Highlights** — the highlighted code with a colour swatch and line range.

Click an entry to jump to it. Hover an entry for quick actions (resolve, delete); right-click for more (*Open Comment Thread*, *Reply…*, *Re-attach to Current Line / Selection*).

**All Files** lists every annotated file in the workspace with its percentage read and number of comments and highlights. Expand a file to see its notes; click to open it.

## Private or shared notes

Notes live in a `.linenotes/` folder (see [STORAGE-FORMAT.md](STORAGE-FORMAT.md)). The first time the folder is created inside a git repository you are asked:

- **Keep Private** — adds `.linenotes/` to `.gitignore`. Your notes stay on your machine.
- **Share via Git** — nothing is changed; commit `.linenotes/` like any other folder and your teammates see your notes when they pull (if they have Line Notes installed).

You can change your mind later: run *Line Notes: Add .linenotes to .gitignore*, or remove that line from `.gitignore` again.

Line Notes finds the folder like git finds `.git`: it starts in the file's folder and walks up. So a `.linenotes/` at the top of a repository covers everything inside it, and a nested project can have its own. To put the folder somewhere specific, create an empty `.linenotes` folder there yourself, or run *Line Notes: Initialise .linenotes Folder*.

## When the code changes

- **Edits in VS Code** move annotations along with the text immediately. The new positions are written to `.linenotes/` when you save the file.
- **Changes from outside** (git, other tools) are handled when the file is opened: each annotation remembers the text of its first and last line and is looked up again — at the same place, elsewhere in the file, or, for lightly edited lines, by similarity near the old position.
- **Outdated notes.** If the code can no longer be found, the note is kept and marked ⚠ *outdated* in the sidebar and in the thread header. To fix one: put the cursor on the line(s) it belongs to, right-click the note in the sidebar and choose *Re-attach to Current Line / Selection*. Or simply delete it.
- **Renaming** a file or folder inside VS Code moves its notes with it. If you rename with another tool, move the matching file under `.linenotes/notes/` the same way.
- **Notes changed on disk** while a file is open (for example after `git pull`) are picked up automatically.

## All commands

| Command | Default shortcut |
|---|---|
| Line Notes: Add Comment | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> |
| Line Notes: Toggle Highlight | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> |
| Line Notes: Highlight with Colour… | |
| Line Notes: Remove Highlight | |
| Line Notes: Mark Read Up To Here | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> |
| Line Notes: Mark Whole File Read | |
| Line Notes: Clear Read Marker | |
| Line Notes: Go to Read Marker | |
| Line Notes: Go to Next Annotation | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>N</kbd> |
| Line Notes: Go to Previous Annotation | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>P</kbd> |
| Line Notes: Open Notes File for Current File | |
| Line Notes: Initialise .linenotes Folder | |
| Line Notes: Add .linenotes to .gitignore (Keep Notes Private) | |
| Line Notes: Refresh | |

To change a shortcut: *File ▸ Preferences ▸ Keyboard Shortcuts*, search for "Line Notes".

Shortcuts can also carry arguments. For example, a one-key green highlighter in `keybindings.json`:

```json
{ "key": "ctrl+alt+g", "command": "lineNotes.highlightWithColor", "args": { "color": "green" }, "when": "editorTextFocus" }
```

## Settings

| Setting | Default | |
|---|---|---|
| `lineNotes.highlight.defaultColor` | `yellow` | Colour used by Toggle Highlight. |
| `lineNotes.comments.inlinePreview` | `true` | Show the faint comment preview at the end of the line. Turn off to see only the gutter icon. |
| `lineNotes.comments.inlinePreviewMaxLength` | `60` | How many characters of the comment the preview shows. |
| `lineNotes.read.dimReadLines` | `false` | Fade out lines above the read marker. |
| `lineNotes.read.showMarkerLabel` | `true` | Show the "read up to here" label on the marker line. |
| `lineNotes.statusBar.enabled` | `true` | Show the percentage read in the status bar. |
| `lineNotes.authorName` | *(empty)* | Name recorded on your comments. |

## Colours

Every colour can be adjusted for your theme in `settings.json`:

```json
"workbench.colorCustomizations": {
  "lineNotes.yellowHighlightBackground": "#ffeb3b30",
  "lineNotes.commentPreviewForeground": "#888888"
}
```

Available ids: `lineNotes.<colour>HighlightBackground` and `lineNotes.<colour>HighlightMarker` (for yellow, green, blue, pink, orange, purple), `lineNotes.readLineBorder`, `lineNotes.readMarkerForeground`, `lineNotes.commentPreviewForeground`.

## Troubleshooting

**The Comments panel opens at the bottom when I open a file.** That is VS Code's default for files with comments. Add `"comments.openView": "never"` to your settings.

**A shortcut does nothing.** Another extension or your keyboard layout may use it (on some layouts <kbd>Ctrl</kbd>+<kbd>Alt</kbd> is <kbd>AltGr</kbd>). Rebind it under *Keyboard Shortcuts*.

**"Line Notes could not read the notes for …"** The JSON file under `.linenotes/notes/` is damaged or was written by a newer version. Line Notes will not overwrite it. Click *Open Notes File* to fix or delete it; the notes reload as soon as the file is valid again.

**A note is on the wrong line / marked outdated.** See [When the code changes](#when-the-code-changes).

**"Line Notes works on files that are saved on disk."** Untitled documents, diff views of old revisions and remote/virtual files cannot be annotated.
