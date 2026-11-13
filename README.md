# Line Notes

Comment on lines, highlight lines, and remember how far you have read — **without changing a single character of the source code**.

Line Notes is a VS Code extension for code walkthroughs and reviews. Think of the comment and highlighter tools in Google Docs or Word, but for code, plus a bookmark that says *"I have read up to here"*.

![Line Notes showing highlights, a read marker, comment previews and the sidebar](docs/images/overview-dark.png)

## What you get

| | |
|---|---|
| **Comments** | Attach a note (and replies) to any line or range of lines. A commented line shows a small icon and a faint one-line preview; hover to read the whole thread, click to open it. |
| **Highlights** | Mark important lines with a translucent colour — yellow by default; green, blue, pink, orange and purple are also available. |
| **Read marker** | One marker per file: *"I have read up to this line."* Everything above gets a green bar in the gutter, and the status bar shows the percentage read. |
| **Sidebar** | A *Line Notes* view listing the comments, highlights and reading progress of the current file, plus an overview of every annotated file in the workspace. |
| **Stored in your repo** | Everything lives in a `.linenotes/` folder as plain JSON. No cloud, no account. Commit the folder to share your notes, or add it to `.gitignore` to keep them to yourself. |

## Install

Line Notes is not on the Marketplace. Build the installable package and install it:

```bash
npm install
```

```bash
npm run package
```

```bash
code --install-extension temp/line-notes-0.1.0.vsix
```

Then reload VS Code. (To try it without installing, open this folder in VS Code and press <kbd>F5</kbd>.)

## Using it

Everything is available in three places: keyboard shortcuts, the right-click menu in the editor (**Line Notes ▸**), and the Command Palette (type "Line Notes").

| Action | Shortcut | What happens |
|---|---|---|
| Add Comment | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> | Opens a comment box under the current line or selection. You can also click the **+** that appears in the gutter. |
| Toggle Highlight | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> | Highlights the current line or selected lines; press again to remove. |
| Highlight with Colour… | — | Pick one of six colours. |
| Mark Read Up To Here | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> | Moves the read marker to the cursor line. |
| Go to Read Marker | click the `📖 58%` in the status bar | Jumps to where you stopped. |
| Next / Previous Annotation | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>N</kbd> / <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>P</kbd> | Hops between comments, highlights and the read marker. |

On macOS the shortcuts are the same keys (<kbd>Control</kbd>+<kbd>Option</kbd>+…). All shortcuts can be changed in *Keyboard Shortcuts*.

### Comments stay out of your way

A comment is not shown in full until you ask for it. Hover a commented line to read the thread and act on it:

![Hovering a commented line shows the whole thread with Reply, Open thread, Resolve and Delete](docs/images/hover-dark.png)

Open the thread to reply, edit, resolve or delete — this is VS Code's own review UI, so it will feel familiar:

![An open comment thread under the code](docs/images/thread-dark.png)

The full guide, including every command and setting, is in [docs/USAGE.md](docs/USAGE.md).

## Where notes are stored

The first time you annotate a file, Line Notes creates a `.linenotes/` folder at the top of your workspace folder and asks whether to keep it private (adds it to `.gitignore`) or share it through git.

```
your-repo/
├── .linenotes/
│   ├── config.json
│   └── notes/
│       └── src/
│           └── cart.ts.json      ← notes for src/cart.ts
└── src/
    └── cart.ts                   ← never modified
```

It works the way `.git` does: from any file, Line Notes walks up the parent folders to find the nearest `.linenotes/`. One small JSON file per source file keeps git diffs readable and merge conflicts rare. The format is documented in [docs/STORAGE-FORMAT.md](docs/STORAGE-FORMAT.md).

## Notes follow the code

Because the source is never touched, Line Notes keeps annotations on the right lines itself:

- **While you edit** in VS Code, annotations move with the text as you add and remove lines.
- **After changes made elsewhere** (a `git pull`, a branch switch, another editor), each annotation is found again by the text of the lines it was attached to.
- If the code an annotation pointed at is gone, the annotation is **kept and flagged as outdated** (⚠ in the sidebar) rather than deleted. Right-click it there and choose *Re-attach* to move it.

## Good to know

- **Local folders only.** Remote workspaces (SSH, WSL, Dev Containers) and virtual workspaces have not been tested and are not supported yet.
- **Notes are not part of undo.** Deleting a comment asks for confirmation; removing a highlight does not (it is one keystroke to put back).
- **The built-in Comments panel** may pop open the first time you open a file with comments. If you would rather it didn't, set `"comments.openView": "never"` in your settings.
- When a file changes outside VS Code, a multi-line annotation whose last line is something generic like `}` can end up a few lines too short or long. Edits made inside VS Code are tracked exactly.

## Development

```bash
npm install
```

```bash
npm test
```

`npm test` runs 99 unit tests in plain Node and 25 end-to-end tests inside a real VS Code. Everything that is downloaded or generated — the npm cache, the VS Code test build, scratch workspaces, compiled tests, the `.vsix` — stays inside this repository under `temp/`. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

[MIT](LICENSE)
