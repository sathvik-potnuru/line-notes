import * as assert from 'node:assert/strict';
import {
  emptyNotes,
  FileNotes,
  isEmptyNotes,
  newId,
  NotesFormatError,
  parseNotes,
  parseNotesText,
  SCHEMA_VERSION,
  serializeNotes,
} from '../../src/core/model';

function sample(): FileNotes {
  return {
    version: SCHEMA_VERSION,
    file: 'src/app.ts',
    read: { line: 12, lineText: 'return total;', updatedAt: '2026-01-01T00:00:00.000Z' },
    highlights: [
      { id: 'h2', startLine: 30, endLine: 31, anchorText: ['c', 'd'], color: 'green', createdAt: 't2' },
      { id: 'h1', startLine: 4, endLine: 6, anchorText: ['a', 'b'], color: 'yellow', createdAt: 't1' },
    ],
    comments: [
      {
        id: 'c1',
        startLine: 8,
        endLine: 8,
        anchorText: ['x', 'x'],
        resolved: false,
        messages: [
          { id: 'm1', author: 'Ann', body: 'Why?', createdAt: 't1' },
          { id: 'm2', author: 'Bob', body: 'Because.', createdAt: 't2', updatedAt: 't3' },
        ],
      },
    ],
  };
}

describe('model', () => {
  it('round-trips notes through serialise and parse', () => {
    const original = sample();
    const parsed = parseNotesText(serializeNotes(original), 'src/app.ts');
    assert.deepEqual(parsed.read, original.read);
    assert.deepEqual(parsed.comments, original.comments);
    assert.equal(parsed.highlights.length, 2);
  });

  it('writes highlights sorted by line, with a trailing newline and stable output', () => {
    const text = serializeNotes(sample());
    assert.ok(text.endsWith('}\n'));
    const json = JSON.parse(text);
    assert.deepEqual(json.highlights.map((h: { id: string }) => h.id), ['h1', 'h2']);
    assert.deepEqual(Object.keys(json), ['version', 'file', 'read', 'highlights', 'comments']);
    assert.equal(serializeNotes(parseNotesText(text, 'src/app.ts')), text);
  });

  it('only writes "outdated" when it is true', () => {
    const notes = sample();
    notes.highlights[0].outdated = true;
    const json = JSON.parse(serializeNotes(notes));
    assert.equal(json.highlights[1].outdated, true); // h2 sorts second
    assert.equal('outdated' in json.highlights[0], false);
    assert.equal(parseNotes(json, 'f').highlights[1].outdated, true);
  });

  it('treats missing lists as empty and fills in defaults', () => {
    const notes = parseNotes({ version: 1 }, 'a.ts');
    assert.deepEqual(notes, emptyNotes('a.ts'));
    const withHighlight = parseNotes({ highlights: [{ startLine: 3 }] }, 'a.ts');
    assert.equal(withHighlight.highlights[0].endLine, 3);
    assert.equal(withHighlight.highlights[0].color, 'yellow');
    assert.ok(withHighlight.highlights[0].id.length > 0);
  });

  it('falls back to yellow for an unknown colour', () => {
    const notes = parseNotes({ highlights: [{ startLine: 1, endLine: 1, color: 'chartreuse' }] }, 'a.ts');
    assert.equal(notes.highlights[0].color, 'yellow');
  });

  it('rejects malformed data instead of guessing', () => {
    const bad: unknown[] = [
      null,
      [],
      'text',
      { highlights: {} },
      { highlights: [{ startLine: 0 }] },
      { highlights: [{ startLine: 2.5 }] },
      { highlights: [{ startLine: 5, endLine: 2 }] },
      { comments: [{ startLine: 1, messages: [] }] },
      { comments: [{ startLine: 1, messages: [{ author: 'a' }] }] },
      { read: { line: 'three' } },
      { version: 'one' },
    ];
    for (const raw of bad) {
      assert.throws(() => parseNotes(raw, 'a.ts'), NotesFormatError, JSON.stringify(raw));
    }
  });

  it('rejects files written by a newer format version with a helpful message', () => {
    assert.throws(() => parseNotes({ version: SCHEMA_VERSION + 1 }, 'a.ts'), /newer version/);
  });

  it('reports invalid JSON as a format error', () => {
    assert.throws(() => parseNotesText('{ not json', 'a.ts'), NotesFormatError);
  });

  it('knows when notes are empty', () => {
    assert.equal(isEmptyNotes(emptyNotes('a.ts')), true);
    assert.equal(isEmptyNotes(sample()), false);
    const onlyRead = emptyNotes('a.ts');
    onlyRead.read = { line: 1, lineText: '', updatedAt: '' };
    assert.equal(isEmptyNotes(onlyRead), false);
  });

  it('generates distinct ids', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newId()));
    assert.equal(ids.size, 200);
  });
});
