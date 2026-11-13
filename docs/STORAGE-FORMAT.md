# The `.linenotes` folder

Line Notes stores everything as plain, pretty-printed JSON so that it can be read, diffed, merged and — if need be — fixed by hand.

## Layout

```
<root>/
└── .linenotes/
    ├── config.json                 { "version": 1 }
    └── notes/
        ├── README.md.json          notes for <root>/README.md
        └── src/
            ├── cart.ts.json        notes for <root>/src/cart.ts
            └── utils/
                └── format.ts.json  notes for <root>/src/utils/format.ts
```

- `<root>` is the folder that contains `.linenotes`. A file belongs to the **nearest** `.linenotes` found by walking up from the file's own folder — exactly how git locates `.git`. Nested roots are allowed; the nearest one wins.
- The notes for the source file at `<root>/<path>` are in `.linenotes/notes/<path>.json`. The location of the notes file decides which source file it belongs to.
- A notes file is deleted when its last annotation is removed, and empty folders are cleaned up, so the tree only contains files that have notes.
- If no `.linenotes` exists yet, the first annotation creates one in the workspace folder that contains the file (or, for a file outside any workspace folder, in its git repository root, or failing that, next to the file).

## A notes file

```json
{
  "version": 1,
  "file": "src/cart.ts",
  "read": {
    "line": 20,
    "lineText": "}",
    "updatedAt": "2026-11-14T09:12:44.103Z"
  },
  "highlights": [
    {
      "id": "3f9a1c0b7d2e",
      "startLine": 11,
      "endLine": 13,
      "anchorText": ["for (const item of items) {", "}"],
      "color": "yellow",
      "createdAt": "2026-11-14T08:40:02.551Z"
    }
  ],
  "comments": [
    {
      "id": "a41be07c9912",
      "startLine": 18,
      "endLine": 19,
      "anchorText": ["const tax = amount * taxRate;", "return Math.round((amount + tax) * 100) / 100;"],
      "resolved": false,
      "messages": [
        {
          "id": "5d0c2e88f1a3",
          "author": "Sam",
          "body": "Why is taxRate a plain number?",
          "createdAt": "2026-11-14T07:45:10.000Z"
        },
        {
          "id": "77aa90b3c4d1",
          "author": "Priya",
          "body": "Agreed.",
          "createdAt": "2026-11-14T09:00:31.000Z",
          "updatedAt": "2026-11-14T09:01:02.000Z"
        }
      ]
    }
  ]
}
```

### Fields

| Field | Meaning |
|---|---|
| `version` | Format version (currently `1`). A file with a higher version is left untouched and reported, so an older extension never damages newer data. |
| `file` | Path of the source file relative to `<root>`, with `/` separators. Informational: the location of the notes file is what counts. |
| `read` | Optional. The read marker: everything up to and including `line` has been read. |
| `highlights[]` | Highlighted line ranges. They never overlap. `color` is one of `yellow`, `green`, `blue`, `pink`, `orange`, `purple` (an unknown colour is shown as yellow). |
| `comments[]` | Comment threads. `messages` has at least one entry; the first is the comment, the rest are replies. `body` is Markdown. |
| `startLine`, `endLine`, `line` | **1-based** line numbers, as shown in the editor. Ranges include both ends. |
| `anchorText` | The text of the first and last line of the range (see below). |
| `lineText` | Same idea for the read marker's single line. |
| `outdated` | Present (and `true`) only when the annotated code could not be found any more. |
| `id` | Random identifier, unique within the file. |
| `createdAt`, `updatedAt` | ISO-8601 timestamps (UTC). |

Entries are written sorted by line with a fixed key order and a trailing newline, so two people editing notes for the same file produce small, mergeable diffs.

### Writing notes by hand

Only `startLine` is strictly required for a highlight, and `startLine` plus one message with a `body` for a comment — ids, timestamps, `endLine` and `anchorText` are filled in the next time Line Notes writes the file. Annotations without `anchorText` are simply trusted to be on the lines given.

## How anchoring works

Line numbers alone would go stale as soon as someone adds a line above an annotation, so each annotation also remembers `anchorText`: the text of its first and last line with leading/trailing whitespace removed and runs of whitespace collapsed to one space (re-indenting does not matter).

**While the file is open** annotations are shifted along with every edit. The stored line numbers and anchor text are refreshed when the file is saved, so what is on disk always describes the saved file.

**When a file is opened**, each annotation is checked against the actual text, trying in order:

1. the anchor text is still at the stored lines → nothing to do;
2. first and last line found elsewhere, the same distance apart → move there (nearest match wins);
3. both found, but lines were added or removed between them → move and resize;
4. only the first or only the last line found (and it is not something generic like `}`) → move, keeping the size;
5. a line *similar* to the first line within 25 lines of the old position → the line was edited; stay with it;
6. otherwise → keep the position, set `outdated: true`.

The read marker uses the same search for its single line and is never marked outdated; if its line is gone it stays at the same line number.

Known limits of this approach: if a multi-line range ends on a generic line (such as `}`) and lines are added inside it by another tool, an identical line may still sit at the old end position and the growth goes unnoticed; and of several identical lines, the nearest is chosen. Neither affects edits made inside VS Code.

## Sharing and merging

- **Private:** add `.linenotes/` to `.gitignore` (the extension offers to do it).
- **Shared:** commit the folder. Because there is one file per source file, people annotating different files never conflict. If two people annotate the same file, git merges the JSON like any text; if it reports a conflict, keep both entries — order does not matter, the file is re-sorted on the next write.
- Line Notes re-reads a notes file whenever it changes on disk, and always checks the file on disk before writing, so notes pulled in by git are not overwritten.
