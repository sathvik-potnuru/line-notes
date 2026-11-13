# Developing Line Notes

## Setup

Requirements: Node.js 20 or newer, and VS Code 1.90 or newer.

```bash
npm install
```

Nothing is installed globally. `.npmrc` points npm's cache at `temp/npm-cache`, so even the download cache stays in this repository.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run compile` | Type-check, lint and bundle to `dist/extension.js`. |
| `npm run watch` | Rebuild the bundle on every change. |
| `npm run test:unit` | Unit tests for `src/core` in plain Node (fast, no VS Code). |
| `npm run test:integration` | End-to-end tests inside a real VS Code. |
| `npm test` | Both. |
| `npm run package` | Build `temp/line-notes-<version>.vsix`. |
| `npm run playground` | Create `temp/workspaces/playground`, a copy of the sample repo to experiment in. |
| `npm run screenshots` | Regenerate the pictures in `docs/images`. |

### Trying it by hand

Open this folder in VS Code and press <kbd>F5</kbd>. Two launch configurations exist:

- **Run Extension** — a second VS Code window with the extension loaded; open any folder in it.
- **Run Extension (sample repo in temp/)** — the same, opened on a throw-away copy of `test/fixtures/sample-repo`.

## The `temp/` folder

Everything downloaded or generated goes here and the whole folder is git-ignored. It is safe to delete at any time.

| Path | Contents |
|---|---|
| `temp/npm-cache/` | npm's download cache and logs |
| `temp/vscode-test/` | the VS Code build used by the integration tests, with its own user-data and extensions folders |
| `temp/workspaces/` | scratch copies of the sample repo (`integration`, `playground`, `screenshots`) |
| `temp/out/` | compiled tests |
| `temp/unit/` | scratch folders created (and removed) by unit tests |
| `temp/*.vsix` | packaged extension |

The only things outside `temp/` that tools create are `node_modules/` and `dist/`, both git-ignored. (VS Code itself, being a Chromium application, may also write a few crash-reporter or GPU-cache files to the operating system's temp directory while the tests run; that is outside this project's control.)

## Code map

```
src/
├── extension.ts               activate(): wires the parts together
├── core/                      no VS Code API — plain, unit-tested TypeScript
│   ├── model.ts               types, validation, (de)serialisation of a notes file
│   ├── anchor.ts              following edits (shiftRange) and re-finding code (reanchor)
│   ├── highlights.ts          add / carve / merge highlight ranges
│   ├── store.ts               reading and writing the .linenotes folder
│   ├── repoLocator.ts         finding the nearest .linenotes (like git finds .git)
│   ├── progress.ts            % read, progress bar, small text helpers
│   └── gitignore.ts           adding .linenotes/ to .gitignore
└── vscode/
    ├── annotationService.ts   state of open documents, mutations, persistence, file watching
    ├── decorations.ts         highlights, read marker, comment previews and hovers
    ├── commentController.ts   native comment threads (VS Code Comments API)
    ├── sidebar.ts             "Current File" and "All Files" tree views
    ├── statusBar.ts           "% read" item
    ├── commands.ts            command handlers
    └── util.ts                shared helpers
```

### How data flows

```
 user action ──► commands.ts / commentController.ts
                        │
                        ▼
              AnnotationService.mutate()        (one change at a time, queued)
                 1. make sure notes are loaded, and not stale compared to disk
                 2. apply the change to the in-memory FileNotes
                 3. write .linenotes/notes/<file>.json (atomically)
                 4. fire onDidChange(uri)
                        │
        ┌───────────────┼────────────────┬───────────────┐
        ▼               ▼                ▼               ▼
  decorations     comment threads     sidebar       status bar      (all redraw from the service)
```

`AnnotationService` is the single source of truth. The UI classes never keep their own copy of the data; they re-render from `service.get(uri)` whenever `onDidChange` fires. That is also why integration tests can drive the service directly and trust what they read from disk.

Design rules worth keeping:

- **`src/core` must not import `vscode`.** It is what makes the logic testable in milliseconds.
- **Line numbers are 1-based** everywhere in `core` and on disk; convert at the VS Code boundary (`Range`, `Position` are 0-based).
- **Never overwrite what you cannot read.** A malformed or newer-format notes file puts that document in a `broken` state in which nothing is written.
- **Never trust the editor to be the only writer.** Before every write the notes file is compared with the last known content and re-read if it differs.

## Tests

**Unit tests** (`test/unit`, Mocha) cover the `core` modules: the notes format and its validation, storage and path mapping, repository discovery, edit tracking, re-anchoring, highlight arithmetic, progress maths and `.gitignore` handling. Tests that need files create them under `temp/unit/` and remove them afterwards.

**Integration tests** (`test/integration`, Mocha inside VS Code via `@vscode/test-electron`) drive the extension through its commands in a real editor and assert on the files in `.linenotes`. `test/runIntegration.ts` downloads VS Code into `temp/vscode-test` on the first run (about 150 MB) and opens `temp/workspaces/integration`, which `scripts/prepare-test-workspace.mjs` recreates from `test/fixtures/sample-repo` each time. Each test works on its own copy of a source file so tests are independent.

Run a subset while debugging (PowerShell):

```powershell
$env:LINENOTES_TEST_GREP = "renamed"; npm run test:integration; Remove-Item Env:LINENOTES_TEST_GREP
```

Close other instances of the *test* VS Code before running; your normal VS Code can stay open.

What the automated tests do not cover: how things *look*. `npm run screenshots` regenerates the README pictures from a real VS Code window, which doubles as a visual check after changing `decorations.ts`.

## Releasing

1. Update `version` in `package.json` and add a section to `CHANGELOG.md`.
2. `npm test`
3. `npm run package` → `temp/line-notes-<version>.vsix`
4. Install with `code --install-extension temp/line-notes-<version>.vsix`.

To publish to the Marketplace you would additionally need your own publisher id in `package.json` (`publisher` is a placeholder), a `repository` field, and `vsce publish`.
