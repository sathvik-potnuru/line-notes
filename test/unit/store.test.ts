import * as assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { emptyNotes, FileNotes, NotesFormatError } from '../../src/core/model';
import {
  ensureDataDir,
  listNotes,
  loadNotes,
  moveNotes,
  notesPathFor,
  saveNotes,
  sourceForNotesPath,
} from '../../src/core/store';
import { makeScratchDir, removeScratchDir } from './helpers';

const exists = (p: string) => stat(p).then(() => true, () => false);

function notesWithHighlight(file: string, line = 3): FileNotes {
  const notes = emptyNotes(file);
  notes.highlights.push({ id: 'h1', startLine: line, endLine: line, anchorText: ['x', 'x'], color: 'yellow', createdAt: 't' });
  return notes;
}

describe('store', () => {
  let root: string;

  beforeEach(async () => {
    root = await makeScratchDir('store');
  });

  afterEach(async () => {
    await removeScratchDir(root);
  });

  it('maps source paths to notes paths and back', () => {
    const notesPath = notesPathFor(root, 'src/deep/app.ts');
    assert.equal(notesPath, path.join(root, '.linenotes', 'notes', 'src', 'deep', 'app.ts.json'));
    assert.deepEqual(sourceForNotesPath(notesPath), { root, relPath: 'src/deep/app.ts' });
  });

  it('does not mistake other files for notes files', () => {
    assert.equal(sourceForNotesPath(path.join(root, '.linenotes', 'config.json')), undefined);
    assert.equal(sourceForNotesPath(path.join(root, 'src', 'data.json')), undefined);
    assert.equal(sourceForNotesPath(path.join(root, '.linenotes', 'notes', 'readme.txt')), undefined);
  });

  it('creates the data folder once, with a config file', async () => {
    assert.equal(await ensureDataDir(root), true);
    assert.equal(await ensureDataDir(root), false);
    const config = JSON.parse(await readFile(path.join(root, '.linenotes', 'config.json'), 'utf8'));
    assert.deepEqual(config, { version: 1 });
    assert.equal(await exists(path.join(root, '.linenotes', 'notes')), true);
  });

  it('returns undefined for a file without notes', async () => {
    assert.equal(await loadNotes(root, 'nothing/here.ts'), undefined);
  });

  it('saves and loads notes, creating folders as needed', async () => {
    const written = await saveNotes(root, notesWithHighlight('src/deep/app.ts'));
    const loaded = await loadNotes(root, 'src/deep/app.ts');
    assert.ok(loaded);
    assert.equal(loaded.text, written);
    assert.equal(loaded.notes.highlights[0].id, 'h1');
    assert.equal(await exists(path.join(root, '.linenotes', 'config.json')), true);
  });

  it('leaves no temporary files behind', async () => {
    await saveNotes(root, notesWithHighlight('a.ts'));
    await saveNotes(root, notesWithHighlight('a.ts', 9));
    const files = await readdir(path.join(root, '.linenotes', 'notes'));
    assert.deepEqual(files, ['a.ts.json']);
  });

  it('deletes the notes file and empty folders when notes become empty', async () => {
    await saveNotes(root, notesWithHighlight('src/deep/app.ts'));
    await saveNotes(root, notesWithHighlight('src/other.ts'));
    assert.equal(await saveNotes(root, emptyNotes('src/deep/app.ts')), undefined);
    assert.equal(await exists(notesPathFor(root, 'src/deep/app.ts')), false);
    assert.equal(await exists(path.join(root, '.linenotes', 'notes', 'src', 'deep')), false);
    // sibling notes and the notes folder itself survive
    assert.equal(await exists(notesPathFor(root, 'src/other.ts')), true);
    await saveNotes(root, emptyNotes('src/other.ts'));
    assert.equal(await exists(path.join(root, '.linenotes', 'notes')), true);
  });

  it('saving empty notes for a file that never had any is harmless', async () => {
    assert.equal(await saveNotes(root, emptyNotes('never.ts')), undefined);
    assert.equal(await exists(path.join(root, '.linenotes')), false);
  });

  it('throws a format error for a corrupt notes file and does not touch it', async () => {
    const target = notesPathFor(root, 'bad.ts');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, '{ definitely not json', 'utf8');
    await assert.rejects(loadNotes(root, 'bad.ts'), NotesFormatError);
    assert.equal(await readFile(target, 'utf8'), '{ definitely not json');
  });

  it('trusts the location of a notes file over its "file" field', async () => {
    const target = notesPathFor(root, 'real/name.ts');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify({ version: 1, file: 'stale/name.ts', highlights: [{ startLine: 1 }] }), 'utf8');
    const loaded = await loadNotes(root, 'real/name.ts');
    assert.equal(loaded?.notes.file, 'real/name.ts');
  });

  it('lists all notes, sorted, reporting unreadable files', async () => {
    await saveNotes(root, notesWithHighlight('src/b.ts'));
    await saveNotes(root, notesWithHighlight('src/a.ts'));
    await saveNotes(root, notesWithHighlight('top.ts'));
    await writeFile(notesPathFor(root, 'src/broken.ts'), 'nope', 'utf8');
    const listed = await listNotes(root);
    assert.deepEqual(listed.map((l) => l.relPath), ['src/a.ts', 'src/b.ts', 'src/broken.ts', 'top.ts']);
    assert.ok(listed[2].error);
    assert.ok(listed[0].notes);
  });

  it('lists nothing when there is no data folder', async () => {
    assert.deepEqual(await listNotes(root), []);
  });

  it('moves notes when a file is renamed', async () => {
    await saveNotes(root, notesWithHighlight('src/old.ts'));
    const moved = await moveNotes(root, 'src/old.ts', 'lib/new.ts');
    assert.deepEqual(moved, ['lib/new.ts']);
    assert.equal(await loadNotes(root, 'src/old.ts'), undefined);
    const loaded = await loadNotes(root, 'lib/new.ts');
    assert.equal(loaded?.notes.highlights.length, 1);
    assert.equal(JSON.parse(loaded!.text).file, 'lib/new.ts');
    assert.equal(await exists(path.join(root, '.linenotes', 'notes', 'src')), false);
  });

  it('moves the notes of every file when a folder is renamed', async () => {
    await saveNotes(root, notesWithHighlight('src/a.ts'));
    await saveNotes(root, notesWithHighlight('src/sub/b.ts'));
    await saveNotes(root, notesWithHighlight('keep.ts'));
    const moved = await moveNotes(root, 'src', 'source');
    assert.deepEqual(moved.sort(), ['source/a.ts', 'source/sub/b.ts']);
    assert.equal(JSON.parse((await loadNotes(root, 'source/sub/b.ts'))!.text).file, 'source/sub/b.ts');
    assert.deepEqual((await listNotes(root)).map((l) => l.relPath), ['keep.ts', 'source/a.ts', 'source/sub/b.ts']);
  });

  it('moving a file without notes does nothing', async () => {
    assert.deepEqual(await moveNotes(root, 'none.ts', 'other.ts'), []);
  });
});
