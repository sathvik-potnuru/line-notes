/**
 * End-to-end tests: these run inside a real VS Code with the extension loaded and
 * drive it the way a user would — through commands, selections and edits — then
 * check what ends up in the `.linenotes` folder.
 *
 * Every test works on its own copy of a small source file (cases/<name>/cart.ts)
 * so tests cannot affect each other.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LineNotesApi } from '../../src/extension';

const EXTENSION_ID = 'linenotes.line-notes';

const SAMPLE_LINES = [
  'export interface Item {', //                                              1
  '  name: string;', //                                                      2
  '  price: number;', //                                                     3
  '  quantity: number;', //                                                  4
  '}', //                                                                    5
  '', //                                                                     6
  'export function subtotal(items: Item[]): number {', //                    7
  '  let sum = 0;', //                                                       8
  '  for (const item of items) {', //                                        9
  '    sum += item.price * item.quantity;', //                              10
  '  }', //                                                                 11
  '  return sum;', //                                                       12
  '}', //                                                                   13
  '', //                                                                    14
  'export function withTax(amount: number, taxRate: number): number {', //  15
  '  const tax = amount * taxRate;', //                                     16
  '  return Math.round((amount + tax) * 100) / 100;', //                    17
  '}', //                                                                   18
  '', //                                                                    19
  'export const FREE_SHIPPING_THRESHOLD = 50;', //                          20
];
const SAMPLE = SAMPLE_LINES.join('\n') + '\n';

interface NotesJson {
  version: number;
  file: string;
  read?: { line: number; lineText: string };
  highlights: { id: string; startLine: number; endLine: number; color: string; anchorText: string[]; outdated?: boolean }[];
  comments: {
    id: string;
    startLine: number;
    endLine: number;
    resolved: boolean;
    outdated?: boolean;
    messages: { id: string; author: string; body: string; updatedAt?: string }[];
  }[];
}

let api: LineNotesApi;
let root: string;
let caseCounter = 0;

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const notesPath = (rel: string) => path.join(root, '.linenotes', 'notes', ...rel.split('/')) + '.json';

async function readNotes(rel: string): Promise<NotesJson | undefined> {
  try {
    return JSON.parse(await fs.readFile(notesPath(rel), 'utf8')) as NotesJson;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw err;
  }
}

/** Creates a fresh source file for one test and returns its workspace-relative path. */
async function makeCase(name: string, content = SAMPLE): Promise<string> {
  const rel = `cases/${String(++caseCounter).padStart(2, '0')}-${name}/cart.ts`;
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
  return rel;
}

async function open(rel: string): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(path.join(root, ...rel.split('/')));
  const editor = await vscode.window.showTextDocument(doc);
  await api.service.ensureLoaded(doc);
  return editor;
}

/** Selects whole lines `from..to` (1-based, inclusive) like dragging in the gutter does. */
function selectLines(editor: vscode.TextEditor, from: number, to: number): void {
  editor.selection = new vscode.Selection(from - 1, 0, to, 0);
}

function putCursor(editor: vscode.TextEditor, line: number, column = 0): void {
  const position = new vscode.Position(line - 1, column);
  editor.selection = new vscode.Selection(position, position);
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('Line Notes (in VS Code)', () => {
  before(async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'the integration workspace must be open');
    root = folder.uri.fsPath;
    const extension = vscode.extensions.getExtension<LineNotesApi>(EXTENSION_ID);
    assert.ok(extension, `extension ${EXTENSION_ID} not found`);
    api = await extension.activate();
  });

  afterEach(async () => {
    // Close everything without "save changes?" prompts (some tests leave unsaved edits behind).
    for (let i = 0; i < 20 && vscode.window.activeTextEditor; i++) {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('activates and registers its commands', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      'lineNotes.addComment',
      'lineNotes.toggleHighlight',
      'lineNotes.highlightWithColor',
      'lineNotes.removeHighlight',
      'lineNotes.markReadToHere',
      'lineNotes.markFileRead',
      'lineNotes.clearReadMarker',
      'lineNotes.goToReadMarker',
      'lineNotes.nextAnnotation',
      'lineNotes.previousAnnotation',
      'lineNotes.init',
      'lineNotes.addToGitignore',
      'lineNotes.openNotesFile',
    ]) {
      assert.ok(commands.includes(id), `missing command ${id}`);
    }
  });

  it('creates the .linenotes folder on the first annotation', async function () {
    // Like git, Line Notes uses the nearest .linenotes folder in a parent directory.
    // The test workspace lives inside this repository, so if someone keeps notes on
    // the extension's own source there is nothing to create and the test is skipped.
    let dir = path.dirname(root);
    for (;;) {
      if (await exists(path.join(dir, '.linenotes'))) {
        await fs.mkdir(path.join(root, '.linenotes'), { recursive: true });
        this.skip();
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    await fs.rm(path.join(root, '.linenotes'), { recursive: true, force: true });

    const rel = await makeCase('init');
    const editor = await open(rel);
    putCursor(editor, 3);
    await vscode.commands.executeCommand('lineNotes.toggleHighlight');

    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, '.linenotes', 'config.json'), 'utf8')), { version: 1 });
    assert.ok(await readNotes(rel));
  });

  describe('highlights', () => {
    it('highlights the selected lines in yellow and writes them to the notes file', async () => {
      const rel = await makeCase('highlight');
      const editor = await open(rel);
      selectLines(editor, 8, 10);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');

      const notes = await readNotes(rel);
      assert.ok(notes);
      assert.equal(notes.version, 1);
      assert.equal(notes.file, rel);
      assert.equal(notes.highlights.length, 1);
      const [h] = notes.highlights;
      assert.deepEqual([h.startLine, h.endLine, h.color], [8, 10, 'yellow']);
      assert.deepEqual(h.anchorText, ['let sum = 0;', 'sum += item.price * item.quantity;']);
    });

    it('toggling the same lines again removes the highlight and the now-empty notes file', async () => {
      const rel = await makeCase('toggle-off');
      const editor = await open(rel);
      putCursor(editor, 12, 4);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      assert.equal((await readNotes(rel))?.highlights.length, 1);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      assert.equal(await exists(notesPath(rel)), false);
      assert.deepEqual(api.service.get(editor.document.uri)?.notes.highlights, []);
    });

    it('recolours part of a highlight, splitting it', async () => {
      const rel = await makeCase('recolour');
      const editor = await open(rel);
      selectLines(editor, 7, 13);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      await vscode.commands.executeCommand('lineNotes.highlightWithColor', { color: 'green', startLine: 9, endLine: 11 });

      const notes = await readNotes(rel);
      assert.deepEqual(
        notes?.highlights.map((h) => `${h.startLine}-${h.endLine}:${h.color}`),
        ['7-8:yellow', '9-11:green', '12-13:yellow'],
      );
    });

    it('removes a highlight from part of a block', async () => {
      const rel = await makeCase('remove');
      const editor = await open(rel);
      selectLines(editor, 15, 18);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      putCursor(editor, 15);
      await vscode.commands.executeCommand('lineNotes.removeHighlight');
      assert.deepEqual((await readNotes(rel))?.highlights.map((h) => [h.startLine, h.endLine]), [[16, 18]]);
    });

    it('highlights every selection when there are several cursors', async () => {
      const rel = await makeCase('multi-cursor');
      const editor = await open(rel);
      editor.selections = [new vscode.Selection(1, 0, 1, 0), new vscode.Selection(15, 2, 16, 5)];
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      assert.deepEqual((await readNotes(rel))?.highlights.map((h) => [h.startLine, h.endLine]), [[2, 2], [16, 17]]);
    });
  });

  describe('read marker', () => {
    it('marks how far the file has been read and shows the percentage', async () => {
      const rel = await makeCase('read');
      const editor = await open(rel);
      putCursor(editor, 10, 6);
      await vscode.commands.executeCommand('lineNotes.markReadToHere');

      const notes = await readNotes(rel);
      assert.equal(notes?.read?.line, 10);
      assert.equal(notes?.read?.lineText, 'sum += item.price * item.quantity;');
      assert.equal(api.statusBarText(), '$(book) 50%');
    });

    it('moves the marker, marks the whole file as read and clears it again', async () => {
      const rel = await makeCase('read-all');
      const editor = await open(rel);
      putCursor(editor, 5);
      await vscode.commands.executeCommand('lineNotes.markReadToHere');
      assert.equal(api.statusBarText(), '$(book) 25%');

      await vscode.commands.executeCommand('lineNotes.markFileRead');
      assert.equal((await readNotes(rel))?.read?.line, 20);
      assert.equal(api.statusBarText(), '$(book) 100%');

      await vscode.commands.executeCommand('lineNotes.clearReadMarker');
      assert.equal(await exists(notesPath(rel)), false);
      assert.equal(api.statusBarText(), '$(book) 0%');
    });

    it('jumps back to the marker', async () => {
      const rel = await makeCase('read-jump');
      const editor = await open(rel);
      putCursor(editor, 16);
      await vscode.commands.executeCommand('lineNotes.markReadToHere');
      putCursor(editor, 1);
      await vscode.commands.executeCommand('lineNotes.goToReadMarker');
      assert.equal(editor.selection.active.line + 1, 16);
    });
  });

  describe('comments', () => {
    it('adds a comment, replies, edits, resolves and deletes — each step stored on disk', async () => {
      const rel = await makeCase('comments');
      const editor = await open(rel);
      const doc = editor.document;
      selectLines(editor, 15, 17);
      await vscode.commands.executeCommand('lineNotes.addComment', { body: 'Why is taxRate not per region?' });

      let notes = await readNotes(rel);
      assert.equal(notes?.comments.length, 1);
      const thread = notes!.comments[0];
      assert.deepEqual([thread.startLine, thread.endLine, thread.resolved], [15, 17, false]);
      assert.equal(thread.messages[0].body, 'Why is taxRate not per region?');
      assert.ok(thread.messages[0].author.length > 0, 'author should be filled in');

      assert.equal(await api.service.addReply(doc, thread.id, 'It is, see config.'), true);
      notes = await readNotes(rel);
      assert.deepEqual(notes?.comments[0].messages.map((m) => m.body), ['Why is taxRate not per region?', 'It is, see config.']);

      const replyId = notes!.comments[0].messages[1].id;
      await api.service.editMessage(doc, thread.id, replyId, 'It is - see config/tax.ts.');
      notes = await readNotes(rel);
      assert.equal(notes?.comments[0].messages[1].body, 'It is - see config/tax.ts.');
      assert.ok(notes?.comments[0].messages[1].updatedAt, 'edited messages get an updatedAt');

      await vscode.commands.executeCommand('lineNotes.toggleResolved', { uri: doc.uri.toString(), id: thread.id });
      assert.equal((await readNotes(rel))?.comments[0].resolved, true);
      await vscode.commands.executeCommand('lineNotes.toggleResolved', { uri: doc.uri.toString(), id: thread.id });
      assert.equal((await readNotes(rel))?.comments[0].resolved, false);

      await api.service.deleteMessage(doc, thread.id, replyId);
      assert.equal((await readNotes(rel))?.comments[0].messages.length, 1);

      // deleting the last message removes the thread, and with it the notes file
      await api.service.deleteMessage(doc, thread.id, thread.messages[0].id);
      assert.equal(await exists(notesPath(rel)), false);
    });

    it('keeps several threads on the same file apart', async () => {
      const rel = await makeCase('threads');
      const editor = await open(rel);
      const first = await api.service.addComment(editor.document, 3, 3, 'first');
      const second = await api.service.addComment(editor.document, 12, 12, 'second');
      assert.ok(first && second);
      await api.service.deleteThread(editor.document, first.id);
      const notes = await readNotes(rel);
      assert.deepEqual(notes?.comments.map((c) => c.messages[0].body), ['second']);
    });

    it('moves between annotations with next / previous', async () => {
      const rel = await makeCase('navigate');
      const editor = await open(rel);
      await api.service.addComment(editor.document, 3, 3, 'a comment');
      await api.service.setHighlight(editor.document, 9, 10, 'blue');
      await api.service.setReadMarker(editor.document, 16);
      putCursor(editor, 1);
      const visited: number[] = [];
      for (let i = 0; i < 4; i++) {
        await vscode.commands.executeCommand('lineNotes.nextAnnotation');
        visited.push(editor.selection.active.line + 1);
      }
      assert.deepEqual(visited, [3, 9, 16, 3]);
      await vscode.commands.executeCommand('lineNotes.previousAnnotation');
      assert.equal(editor.selection.active.line + 1, 16);
    });
  });

  describe('the core promise', () => {
    it('never modifies the source file', async () => {
      const rel = await makeCase('untouched');
      const file = path.join(root, ...rel.split('/'));
      const before = await fs.readFile(file);
      const editor = await open(rel);

      selectLines(editor, 2, 4);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      await vscode.commands.executeCommand('lineNotes.addComment', { body: 'note', startLine: 9, endLine: 9 });
      putCursor(editor, 12);
      await vscode.commands.executeCommand('lineNotes.markReadToHere');

      assert.equal(editor.document.isDirty, false, 'the document must not become dirty');
      assert.equal(editor.document.getText(), SAMPLE);
      assert.ok(before.equals(await fs.readFile(file)), 'the file on disk must be byte-identical');
      const notes = await readNotes(rel);
      assert.deepEqual([notes?.highlights.length, notes?.comments.length, notes?.read?.line], [1, 1, 12]);
    });
  });

  describe('following the code as it changes', () => {
    it('shifts annotations while typing and stores the new lines on save', async () => {
      const rel = await makeCase('drift');
      const editor = await open(rel);
      const doc = editor.document;
      await api.service.setHighlight(doc, 8, 10, 'yellow');
      await api.service.addComment(doc, 16, 16, 'check rounding');
      await api.service.setReadMarker(doc, 12);

      await editor.edit((b) => b.insert(new vscode.Position(0, 0), '// header one\n// header two\n'));

      // in memory immediately...
      const state = api.service.get(doc.uri);
      assert.deepEqual([state?.notes.highlights[0].startLine, state?.notes.highlights[0].endLine], [10, 12]);
      assert.equal(state?.notes.comments[0].startLine, 18);
      assert.equal(state?.notes.read?.line, 14);
      // ...but the file on disk has not changed yet, so neither have the stored lines
      assert.equal((await readNotes(rel))?.highlights[0].startLine, 8);

      await doc.save();
      const notes = await waitFor('notes to be updated after save', async () => {
        const n = await readNotes(rel);
        return n?.highlights[0].startLine === 10 ? n : undefined;
      });
      assert.equal(notes.comments[0].startLine, 18);
      assert.equal(notes.read?.line, 14);
      assert.deepEqual(notes.highlights[0].anchorText, ['let sum = 0;', 'sum += item.price * item.quantity;']);
    });

    it('grows a highlight when lines are added inside it and shrinks it when they are removed', async () => {
      const rel = await makeCase('grow');
      const editor = await open(rel);
      await api.service.setHighlight(editor.document, 7, 13, 'yellow');
      await editor.edit((b) => b.insert(new vscode.Position(9, 0), '    // explain\n'));
      let h = api.service.get(editor.document.uri)!.notes.highlights[0];
      assert.deepEqual([h.startLine, h.endLine], [7, 14]);
      await editor.edit((b) => b.delete(new vscode.Range(9, 0, 11, 0)));
      h = api.service.get(editor.document.uri)!.notes.highlights[0];
      assert.deepEqual([h.startLine, h.endLine], [7, 12]);
    });

    it('flags an annotation as outdated when its code is deleted, and restores it on undo', async () => {
      const rel = await makeCase('outdated');
      const editor = await open(rel);
      const doc = editor.document;
      await api.service.addComment(doc, 10, 10, 'is this right?');

      await editor.edit((b) => b.delete(new vscode.Range(8, 0, 11, 0))); // delete lines 9-11
      let thread = api.service.get(doc.uri)!.notes.comments[0];
      assert.equal(thread.outdated, true);
      assert.ok(thread.startLine >= 1 && thread.startLine <= doc.lineCount);

      await vscode.commands.executeCommand('undo');
      thread = api.service.get(doc.uri)!.notes.comments[0];
      assert.equal(thread.outdated, undefined);
      assert.equal(thread.startLine, 10);
    });

    it('finds annotations again when the file changed while it was closed', async () => {
      // Notes say line 8-10, but two lines were added at the top "by someone else".
      const rel = await makeCase('external', '// added elsewhere\n// and another\n' + SAMPLE);
      await fs.mkdir(path.dirname(notesPath(rel)), { recursive: true });
      await fs.writeFile(
        notesPath(rel),
        JSON.stringify({
          version: 1,
          file: rel,
          read: { line: 12, lineText: 'return sum;', updatedAt: '' },
          highlights: [{ id: 'h1', startLine: 8, endLine: 10, anchorText: ['let sum = 0;', 'sum += item.price * item.quantity;'], color: 'pink', createdAt: '' }],
          comments: [
            { id: 'c1', startLine: 16, endLine: 16, anchorText: ['const tax = amount * taxRate;', 'const tax = amount * taxRate;'], resolved: false, messages: [{ id: 'm1', author: 'someone', body: 'shared note', createdAt: '' }] },
            { id: 'c2', startLine: 3, endLine: 3, anchorText: ['this line never existed anywhere', 'this line never existed anywhere'], resolved: false, messages: [{ id: 'm2', author: 'someone', body: 'lost', createdAt: '' }] },
          ],
        }),
        'utf8',
      );

      const editor = await open(rel);
      const state = api.service.get(editor.document.uri)!;
      assert.deepEqual([state.notes.highlights[0].startLine, state.notes.highlights[0].endLine], [10, 12]);
      assert.equal(state.notes.highlights[0].color, 'pink');
      assert.equal(state.notes.read?.line, 14);
      const found = state.notes.comments.find((c) => c.id === 'c1')!;
      const lost = state.notes.comments.find((c) => c.id === 'c2')!;
      assert.equal(found.startLine, 18);
      assert.equal(found.outdated, undefined);
      assert.equal(lost.outdated, true);

      // An outdated annotation can be re-attached by hand.
      assert.equal(await api.service.reattach(editor.document, 'c2', 5, 5), true);
      const notes = await readNotes(rel);
      const reattached = notes!.comments.find((c) => c.id === 'c2')!;
      assert.equal(reattached.startLine, 5);
      assert.equal(reattached.outdated, undefined);
    });
  });

  describe('the .linenotes folder', () => {
    it('picks up notes that change on disk while the file is open (e.g. after git pull)', async () => {
      const rel = await makeCase('watcher');
      const editor = await open(rel);
      await api.service.setHighlight(editor.document, 2, 2, 'yellow');

      // A change arriving in the same instant as our own write is merged into one
      // watcher event by VS Code; real external changes come later, so wait a moment.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const notes = (await readNotes(rel))!;
      notes.highlights.push({ id: 'pulled', startLine: 20, endLine: 20, color: 'blue', anchorText: ['export const FREE_SHIPPING_THRESHOLD = 50;', 'export const FREE_SHIPPING_THRESHOLD = 50;'] });
      await fs.writeFile(notesPath(rel), JSON.stringify(notes, null, 2), 'utf8');

      await waitFor('the externally added highlight to appear', () =>
        api.service.get(editor.document.uri)?.notes.highlights.some((h) => h.id === 'pulled'),
      );

      // Tools such as git replace files by writing a new one and renaming it into place.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      notes.highlights = notes.highlights.filter((h) => h.id === 'pulled');
      await fs.writeFile(notesPath(rel) + '.incoming', JSON.stringify(notes, null, 2), 'utf8');
      await fs.rename(notesPath(rel) + '.incoming', notesPath(rel));
      await waitFor('the replaced notes file to be loaded', () =>
        api.service.get(editor.document.uri)?.notes.highlights.length === 1,
      );
    });

    it('never overwrites external changes it has not seen yet', async () => {
      const rel = await makeCase('stale');
      const editor = await open(rel);
      await api.service.setHighlight(editor.document, 2, 2, 'yellow');

      // Change the notes file and act immediately, before any watcher event can arrive.
      const notes = (await readNotes(rel))!;
      notes.comments.push({
        id: 'theirs',
        startLine: 12,
        endLine: 12,
        resolved: false,
        messages: [{ id: 'm', author: 'colleague', body: 'added on another machine' }],
      });
      await fs.writeFile(notesPath(rel), JSON.stringify(notes, null, 2), 'utf8');
      await api.service.setReadMarker(editor.document, 5);

      const merged = (await readNotes(rel))!;
      assert.equal(merged.read?.line, 5, 'our change is stored');
      assert.deepEqual(merged.comments.map((c) => c.id), ['theirs'], 'their change survives');
      assert.equal(merged.highlights.length, 1);
    });

    it('moves the notes along when a file is renamed', async () => {
      const rel = await makeCase('rename');
      const editor = await open(rel);
      await api.service.setHighlight(editor.document, 4, 4, 'orange');
      const newRel = rel.replace('cart.ts', 'basket.ts');

      const edit = new vscode.WorkspaceEdit();
      edit.renameFile(editor.document.uri, vscode.Uri.file(path.join(root, ...newRel.split('/'))));
      assert.equal(await vscode.workspace.applyEdit(edit), true);

      const moved = await waitFor('notes to follow the renamed file', () => readNotes(newRel));
      assert.equal(moved.file, newRel);
      assert.equal(moved.highlights[0].color, 'orange');
      assert.equal(await exists(notesPath(rel)), false);
    });

    it('refuses to overwrite a notes file it cannot read', async () => {
      const rel = await makeCase('corrupt');
      await fs.mkdir(path.dirname(notesPath(rel)), { recursive: true });
      await fs.writeFile(notesPath(rel), '{ this is not json', 'utf8');

      const editor = await open(rel);
      assert.ok(api.service.get(editor.document.uri)?.broken, 'the state should be marked as broken');
      putCursor(editor, 3);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      assert.equal(await fs.readFile(notesPath(rel), 'utf8'), '{ this is not json');
    });

    it('lists every annotated file with its line count', async () => {
      const rel = await makeCase('listing');
      const editor = await open(rel);
      await api.service.setReadMarker(editor.document, 5);
      const entry = (await api.service.listWorkspace()).find((e) => e.relPath === rel);
      assert.ok(entry, 'the file should be listed');
      assert.equal(entry.totalLines, 20);
      assert.equal(entry.notes?.read?.line, 5);
      assert.equal(entry.missing, false);
    });

    it('adds .linenotes/ to .gitignore on request, once', async () => {
      const rel = await makeCase('gitignore');
      const editor = await open(rel);
      await api.service.setReadMarker(editor.document, 1); // makes sure the folder exists
      const notesRoot = api.service.get(editor.document.uri)!.root!;
      const gitignore = path.join(notesRoot, '.gitignore');
      if (notesRoot !== root) {
        return; // notes live in a parent folder (see the first test); do not touch its .gitignore
      }
      await fs.rm(gitignore, { force: true });

      await vscode.commands.executeCommand('lineNotes.addToGitignore');
      const content = await fs.readFile(gitignore, 'utf8');
      assert.ok(content.split(/\r?\n/).includes('.linenotes/'));
      await vscode.commands.executeCommand('lineNotes.addToGitignore');
      assert.equal(await fs.readFile(gitignore, 'utf8'), content);
    });

    it('ignores documents that are not files on disk', async () => {
      const doc = await vscode.workspace.openTextDocument({ content: 'scratch\ntext\n', language: 'plaintext' });
      await vscode.window.showTextDocument(doc);
      assert.equal(api.service.isSupported(doc), false);
      await vscode.commands.executeCommand('lineNotes.toggleHighlight');
      assert.equal(api.service.get(doc.uri), undefined);
      assert.equal(api.statusBarText(), undefined);
    });
  });
});
