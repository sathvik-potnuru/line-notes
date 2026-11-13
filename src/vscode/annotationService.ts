/**
 * The heart of the extension: holds the notes of every open document in memory,
 * keeps them attached to the right lines while the user edits, and reads/writes
 * the `.linenotes` folder.
 *
 * Everything visual (decorations, comment threads, sidebar, status bar) listens
 * to {@link AnnotationService.onDidChange} and redraws from the state held here.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { captureAnchorText, clampLine, normalizeLine, reanchor, shiftLine, shiftRange, TextChange } from '../core/anchor';
import { addHighlight, carveHighlights, HighlightContext, isFullyHighlighted } from '../core/highlights';
import {
  Anchor,
  CommentThread,
  CONFIG_FILE_NAME,
  DATA_DIR_NAME,
  emptyNotes,
  FileNotes,
  HighlightColor,
  isEmptyNotes,
  newId,
  NOTES_DIR_NAME,
  serializeNotes,
} from '../core/model';
import { countLines } from '../core/progress';
import { chooseInitRoot, findNotesRoot, isInsideDataDir, toRelPath } from '../core/repoLocator';
import {
  ensureDataDir,
  listNotes,
  loadNotes,
  moveNotes,
  notesPathFor,
  readNotesText,
  saveNotes,
  sourceForNotesPath,
} from '../core/store';
import { docLines, isSameOrInside, readSettings, samePath } from './util';

/** Notes of one open document. */
export interface DocState {
  readonly uri: vscode.Uri;
  /** Folder containing the `.linenotes` folder this file belongs to; undefined until one exists. */
  root?: string;
  /** Path of the file relative to `root`, with `/` separators. */
  relPath?: string;
  notes: FileNotes;
  /** Set when the notes file exists but could not be read. Nothing is written in that case. */
  broken?: string;
  /** Text of the notes file on disk as last read or written by us (undefined = no file). */
  lastWritten?: string;
}

/** One annotated file, as shown in the "All Files" view. */
export interface WorkspaceEntry {
  root: string;
  relPath: string;
  uri: vscode.Uri;
  notes?: FileNotes;
  /** Set when the notes file could not be read. */
  error?: string;
  /** Lines in the source file, when it could be read. */
  totalLines?: number;
  /** True when the source file no longer exists. */
  missing: boolean;
}

export type ToggleResult = 'added' | 'removed';

export class AnnotationService implements vscode.Disposable {
  private readonly states = new Map<string, DocState>();
  private readonly loading = new Map<string, Promise<DocState | undefined>>();
  private readonly authorCache = new Map<string, string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly rootWatchers = new Map<string, vscode.Disposable>();
  private queue: Promise<unknown> = Promise.resolve();
  private workspaceChangeTimer: NodeJS.Timeout | undefined;

  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri | undefined>();
  /** Fires when the notes of a document changed (with its URI), or when anything may have changed (undefined). */
  readonly onDidChange = this.changeEmitter.event;

  private readonly dataDirCreatedEmitter = new vscode.EventEmitter<string>();
  /** Fires with the root folder when a new `.linenotes` folder was created. */
  readonly onDidCreateDataDir = this.dataDirCreatedEmitter.event;

  constructor() {
    this.disposables.push(
      this.changeEmitter,
      this.dataDirCreatedEmitter,
      // Catches `.linenotes` folders appearing anywhere in the workspace (e.g. after a git pull).
      this.watch(`**/${DATA_DIR_NAME}/${NOTES_DIR_NAME}/**/*.json`),
      // File watchers can miss changes (e.g. made while the window was in the background on a
      // network drive), so notes files are also compared with what we know when the window regains focus.
      vscode.window.onDidChangeWindowState((window) => {
        if (window.focused) {
          void this.checkForExternalChanges();
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => this.onDocumentChanged(e)),
      vscode.workspace.onDidSaveTextDocument((doc) => void this.onDocumentSaved(doc)),
      vscode.workspace.onDidCloseTextDocument((doc) => this.onDocumentClosed(doc)),
      vscode.workspace.onDidRenameFiles((e) => void this.onFilesRenamed(e)),
    );
  }

  dispose(): void {
    if (this.workspaceChangeTimer) {
      clearTimeout(this.workspaceChangeTimer);
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    for (const w of this.rootWatchers.values()) {
      w.dispose();
    }
    this.rootWatchers.clear();
    this.states.clear();
  }

  private watch(pattern: vscode.GlobPattern): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const handle = (uri: vscode.Uri) => void this.onNotesFileEvent(uri);
    return vscode.Disposable.from(watcher, watcher.onDidChange(handle), watcher.onDidCreate(handle), watcher.onDidDelete(handle));
  }

  /**
   * Watches the notes folder of one root directly. This also covers roots that
   * lie outside the workspace folders, or in places the workspace-wide watcher
   * skips.
   */
  private watchRoot(root: string): void {
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    if (!this.rootWatchers.has(key)) {
      const base = vscode.Uri.file(path.join(root, DATA_DIR_NAME, NOTES_DIR_NAME));
      this.rootWatchers.set(key, this.watch(new vscode.RelativePattern(base, '**/*.json')));
    }
  }

  // -------------------------------------------------------------------------
  // Reading state
  // -------------------------------------------------------------------------

  /** Line Notes works on real files on disk, except the notes files themselves. */
  isSupported(doc: vscode.TextDocument): boolean {
    return doc.uri.scheme === 'file' && !isInsideDataDir(doc.uri.fsPath);
  }

  /** The notes of a document, if they have been loaded already. */
  get(uri: vscode.Uri): DocState | undefined {
    return this.states.get(uri.toString());
  }

  /** URIs of all documents whose notes are currently held in memory. */
  loadedUris(): vscode.Uri[] {
    return [...this.states.values()].map((s) => s.uri);
  }

  /** Loads the notes of a document (once) and returns them. */
  ensureLoaded(doc: vscode.TextDocument): Promise<DocState | undefined> {
    if (!this.isSupported(doc)) {
      return Promise.resolve(undefined);
    }
    const key = doc.uri.toString();
    const existing = this.states.get(key);
    if (existing) {
      return Promise.resolve(existing);
    }
    let pending = this.loading.get(key);
    if (!pending) {
      pending = this.load(doc).finally(() => this.loading.delete(key));
      this.loading.set(key, pending);
    }
    return pending;
  }

  private async load(doc: vscode.TextDocument): Promise<DocState | undefined> {
    const fsPath = doc.uri.fsPath;
    const state: DocState = { uri: doc.uri, notes: emptyNotes('') };
    const root = await findNotesRoot(path.dirname(fsPath));
    const relPath = root ? toRelPath(root, fsPath) : undefined;
    if (root && relPath) {
      state.root = root;
      state.relPath = relPath;
      state.notes = emptyNotes(relPath);
      await this.readFromDisk(state);
    }
    if (doc.isClosed) {
      return undefined;
    }
    this.reanchorAll(state, doc);
    this.states.set(doc.uri.toString(), state);
    this.changeEmitter.fire(doc.uri);
    if (state.broken) {
      this.reportBroken(state);
    }
    return state;
  }

  private async readFromDisk(state: DocState): Promise<void> {
    if (!state.root || !state.relPath) {
      return;
    }
    this.watchRoot(state.root);
    state.broken = undefined;
    try {
      const loaded = await loadNotes(state.root, state.relPath);
      state.notes = loaded?.notes ?? emptyNotes(state.relPath);
      state.lastWritten = loaded?.text;
    } catch (err) {
      state.notes = emptyNotes(state.relPath);
      state.broken = (err as Error).message;
      state.lastWritten = await readNotesText(state.root, state.relPath).catch(() => undefined);
    }
  }

  private reportBroken(state: DocState): void {
    const open = 'Open Notes File';
    void vscode.window
      .showWarningMessage(
        `Line Notes could not read the notes for ${state.relPath}: ${state.broken} The file was left untouched.`,
        open,
      )
      .then((choice) => {
        if (choice === open && state.root && state.relPath) {
          void vscode.window.showTextDocument(vscode.Uri.file(notesPathFor(state.root, state.relPath)));
        }
      });
  }

  /** Every annotated file in the workspace (for the "All Files" view). */
  async listWorkspace(): Promise<WorkspaceEntry[]> {
    const roots = new Map<string, string>();
    const addRoot = (root: string) => roots.set(process.platform === 'win32' ? root.toLowerCase() : root, root);

    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme === 'file') {
        const root = await findNotesRoot(folder.uri.fsPath);
        if (root) {
          addRoot(root);
        }
      }
    }
    const configs = await vscode.workspace.findFiles(`**/${DATA_DIR_NAME}/${CONFIG_FILE_NAME}`, '**/node_modules/**', 200);
    for (const config of configs) {
      addRoot(path.dirname(path.dirname(config.fsPath)));
    }
    for (const state of this.states.values()) {
      if (state.root) {
        addRoot(state.root);
      }
    }

    const entries: WorkspaceEntry[] = [];
    for (const root of roots.values()) {
      for (const listed of await listNotes(root)) {
        const fsPath = path.join(root, ...listed.relPath.split('/'));
        const open = this.findStateByPath(fsPath);
        const doc = open && vscode.workspace.textDocuments.find((d) => d.uri.toString() === open.uri.toString());
        if (open && doc && !open.broken) {
          if (!isEmptyNotes(open.notes)) {
            entries.push({ root, relPath: listed.relPath, uri: open.uri, notes: open.notes, totalLines: countLines(doc.getText()), missing: false });
          }
          continue;
        }
        const entry: WorkspaceEntry = {
          root,
          relPath: listed.relPath,
          uri: vscode.Uri.file(fsPath),
          notes: listed.notes,
          error: listed.error,
          missing: false,
        };
        try {
          const info = await stat(fsPath);
          if (info.size <= 5 * 1024 * 1024) {
            entry.totalLines = countLines(await readFile(fsPath, 'utf8'));
          }
        } catch {
          entry.missing = true;
        }
        entries.push(entry);
      }
    }
    return entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  private findStateByPath(fsPath: string): DocState | undefined {
    for (const state of this.states.values()) {
      if (samePath(state.uri.fsPath, fsPath)) {
        return state;
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Changing notes
  // -------------------------------------------------------------------------

  /**
   * Highlights the given lines, or removes the highlight when all of them are
   * highlighted already.
   */
  async toggleHighlight(doc: vscode.TextDocument, startLine: number, endLine: number, color?: HighlightColor): Promise<ToggleResult | undefined> {
    return this.mutate(doc, (state, lines) => {
      const [start, end] = this.clampRange(startLine, endLine, lines.length);
      const ctx = this.highlightContext(lines);
      if (isFullyHighlighted(state.notes.highlights, start, end)) {
        state.notes.highlights = carveHighlights(state.notes.highlights, start, end, ctx);
        return 'removed';
      }
      state.notes.highlights = addHighlight(state.notes.highlights, start, end, color ?? readSettings().defaultColor, ctx);
      return 'added';
    });
  }

  /** Highlights the given lines in a specific colour (replacing any existing highlight there). */
  async setHighlight(doc: vscode.TextDocument, startLine: number, endLine: number, color: HighlightColor): Promise<void> {
    await this.mutate(doc, (state, lines) => {
      const [start, end] = this.clampRange(startLine, endLine, lines.length);
      state.notes.highlights = addHighlight(state.notes.highlights, start, end, color, this.highlightContext(lines));
    });
  }

  /** Removes any highlight from the given lines. */
  async removeHighlight(doc: vscode.TextDocument, startLine: number, endLine: number): Promise<void> {
    await this.mutate(doc, (state, lines) => {
      const [start, end] = this.clampRange(startLine, endLine, lines.length);
      state.notes.highlights = carveHighlights(state.notes.highlights, start, end, this.highlightContext(lines));
    });
  }

  async deleteHighlight(doc: vscode.TextDocument, id: string): Promise<void> {
    await this.mutate(doc, (state) => {
      state.notes.highlights = state.notes.highlights.filter((h) => h.id !== id);
    });
  }

  /** Records that the file has been read up to and including `line`. */
  async setReadMarker(doc: vscode.TextDocument, line: number): Promise<void> {
    await this.mutate(doc, (state, lines) => {
      const clamped = clampLine(line, lines.length);
      state.notes.read = {
        line: clamped,
        lineText: normalizeLine(lines[clamped - 1] ?? ''),
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async clearReadMarker(doc: vscode.TextDocument): Promise<void> {
    await this.mutate(doc, (state) => {
      state.notes.read = undefined;
    });
  }

  /** Starts a new comment thread on the given lines. */
  async addComment(doc: vscode.TextDocument, startLine: number, endLine: number, body: string): Promise<CommentThread | undefined> {
    const author = await this.getAuthor(doc);
    return this.mutate(doc, (state, lines) => {
      const [start, end] = this.clampRange(startLine, endLine, lines.length);
      const now = new Date().toISOString();
      const thread: CommentThread = {
        id: newId(),
        startLine: start,
        endLine: end,
        anchorText: captureAnchorText(lines, start, end),
        resolved: false,
        messages: [{ id: newId(), author, body, createdAt: now }],
      };
      state.notes.comments.push(thread);
      return thread;
    });
  }

  async addReply(doc: vscode.TextDocument, threadId: string, body: string): Promise<boolean> {
    const author = await this.getAuthor(doc);
    return (
      (await this.mutate(doc, (state) => {
        const thread = state.notes.comments.find((c) => c.id === threadId);
        if (!thread) {
          return false;
        }
        thread.messages.push({ id: newId(), author, body, createdAt: new Date().toISOString() });
        return true;
      })) ?? false
    );
  }

  async editMessage(doc: vscode.TextDocument, threadId: string, messageId: string, body: string): Promise<boolean> {
    return (
      (await this.mutate(doc, (state) => {
        const message = state.notes.comments.find((c) => c.id === threadId)?.messages.find((m) => m.id === messageId);
        if (!message) {
          return false;
        }
        if (message.body !== body) {
          message.body = body;
          message.updatedAt = new Date().toISOString();
        }
        return true;
      })) ?? false
    );
  }

  /** Deletes one message; deleting the last message of a thread deletes the thread. */
  async deleteMessage(doc: vscode.TextDocument, threadId: string, messageId: string): Promise<void> {
    await this.mutate(doc, (state) => {
      const thread = state.notes.comments.find((c) => c.id === threadId);
      if (!thread) {
        return;
      }
      thread.messages = thread.messages.filter((m) => m.id !== messageId);
      if (thread.messages.length === 0) {
        state.notes.comments = state.notes.comments.filter((c) => c.id !== threadId);
      }
    });
  }

  async deleteThread(doc: vscode.TextDocument, threadId: string): Promise<void> {
    await this.mutate(doc, (state) => {
      state.notes.comments = state.notes.comments.filter((c) => c.id !== threadId);
    });
  }

  async setResolved(doc: vscode.TextDocument, threadId: string, resolved: boolean): Promise<void> {
    await this.mutate(doc, (state) => {
      const thread = state.notes.comments.find((c) => c.id === threadId);
      if (thread) {
        thread.resolved = resolved;
      }
    });
  }

  /** Moves a comment thread or highlight to new lines (used to fix "outdated" annotations by hand). */
  async reattach(doc: vscode.TextDocument, id: string, startLine: number, endLine: number): Promise<boolean> {
    return (
      (await this.mutate(doc, (state, lines) => {
        const [start, end] = this.clampRange(startLine, endLine, lines.length);
        const target: Anchor | undefined =
          state.notes.comments.find((c) => c.id === id) ?? state.notes.highlights.find((h) => h.id === id);
        if (!target) {
          return false;
        }
        target.startLine = start;
        target.endLine = end;
        target.anchorText = captureAnchorText(lines, start, end);
        delete target.outdated;
        return true;
      })) ?? false
    );
  }

  /** Creates the `.linenotes` folder in `root` if it does not exist yet. */
  async initDataDir(root: string): Promise<boolean> {
    const created = await ensureDataDir(root);
    if (created) {
      this.dataDirCreatedEmitter.fire(root);
      this.changeEmitter.fire(undefined);
    }
    return created;
  }

  /** Path of the notes file of a document, when the document belongs to a `.linenotes` folder. */
  notesFilePath(uri: vscode.Uri): string | undefined {
    const state = this.get(uri);
    return state?.root && state.relPath ? notesPathFor(state.root, state.relPath) : undefined;
  }

  /** Re-reads the notes of a document from disk, discarding what is in memory. */
  async reload(doc: vscode.TextDocument): Promise<DocState | undefined> {
    const key = doc.uri.toString();
    this.states.delete(key);
    await this.loading.get(key)?.catch(() => undefined);
    this.states.delete(key);
    return this.ensureLoaded(doc);
  }

  // -------------------------------------------------------------------------
  // Internals: mutation + persistence
  // -------------------------------------------------------------------------

  /** Runs tasks one after another so that concurrent commands cannot interleave their writes. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private mutate<T>(doc: vscode.TextDocument, change: (state: DocState, lines: string[]) => T): Promise<T | undefined> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded(doc);
      if (!state) {
        void vscode.window.showWarningMessage('Line Notes works on files that are saved on disk.');
        return undefined;
      }
      // Never build on stale data: if the notes file changed on disk since we last
      // looked (and the watcher has not told us yet), pick that up first.
      await this.syncWithDisk(state, doc);
      if (state.broken) {
        this.reportBroken(state);
        return undefined;
      }
      if (!state.root && !(await this.attachRoot(state, doc))) {
        return undefined;
      }
      const result = change(state, docLines(doc));
      await this.persist(state, doc);
      this.changeEmitter.fire(doc.uri);
      return result;
    });
  }

  /** Finds (or creates) the `.linenotes` folder for a document that did not have one when it was loaded. */
  private async attachRoot(state: DocState, doc: vscode.TextDocument): Promise<boolean> {
    const fsPath = doc.uri.fsPath;
    let root = await findNotesRoot(path.dirname(fsPath));
    if (!root) {
      const workspaceFolder = vscode.workspace.getWorkspaceFolder(doc.uri);
      root = await chooseInitRoot(fsPath, workspaceFolder?.uri.scheme === 'file' ? workspaceFolder.uri.fsPath : undefined);
      if (await ensureDataDir(root)) {
        this.dataDirCreatedEmitter.fire(root);
      }
    }
    const relPath = toRelPath(root, fsPath);
    if (!relPath) {
      void vscode.window.showErrorMessage(`Line Notes could not work out where to store notes for ${fsPath}.`);
      return false;
    }
    state.root = root;
    state.relPath = relPath;
    state.notes.file = relPath;
    // Someone else may have created notes for this file in the meantime.
    await this.readFromDisk(state);
    if (state.broken) {
      this.reportBroken(state);
      return false;
    }
    this.reanchorAll(state, doc);
    return true;
  }

  private async persist(state: DocState, doc: vscode.TextDocument): Promise<void> {
    if (!state.root || !state.relPath || state.broken) {
      return;
    }
    this.refreshAnchorText(state, docLines(doc));
    state.notes.file = state.relPath;
    state.lastWritten = await saveNotes(state.root, state.notes);
    this.scheduleWorkspaceChange();
  }

  /** Re-captures the text each annotation is anchored to (skipping outdated ones, whose old text is all we have). */
  private refreshAnchorText(state: DocState, lines: string[]): void {
    for (const a of this.anchors(state)) {
      if (!a.outdated) {
        a.anchorText = captureAnchorText(lines, a.startLine, a.endLine);
      }
    }
    if (state.notes.read) {
      state.notes.read.lineText = normalizeLine(lines[state.notes.read.line - 1] ?? '');
    }
  }

  private anchors(state: DocState): Anchor[] {
    return [...state.notes.highlights, ...state.notes.comments];
  }

  private clampRange(startLine: number, endLine: number, lineCount: number): [number, number] {
    const start = clampLine(Math.min(startLine, endLine), lineCount);
    const end = clampLine(Math.max(startLine, endLine), lineCount);
    return [start, end];
  }

  private highlightContext(lines: string[]): HighlightContext {
    return {
      anchorText: (start, end) => captureAnchorText(lines, start, end),
      now: () => new Date().toISOString(),
      newId,
    };
  }

  private async getAuthor(doc: vscode.TextDocument): Promise<string> {
    const configured = readSettings().authorName;
    if (configured) {
      return configured;
    }
    const dir = path.dirname(doc.uri.fsPath);
    let author = this.authorCache.get(dir);
    if (author === undefined) {
      author = (await gitUserName(dir)) || safeOsUserName() || 'me';
      this.authorCache.set(dir, author);
    }
    return author;
  }

  // -------------------------------------------------------------------------
  // Internals: keeping annotations on the right lines
  // -------------------------------------------------------------------------

  /**
   * After loading: checks every annotation against the document text and moves
   * (or flags as outdated) the ones whose code is no longer where it was.
   */
  private reanchorAll(state: DocState, doc: vscode.TextDocument): void {
    if (isEmptyNotes(state.notes)) {
      return;
    }
    const lines = docLines(doc);
    for (const a of this.anchors(state)) {
      const found = reanchor(a, lines);
      a.startLine = found.startLine;
      a.endLine = found.endLine;
      if (found.status === 'outdated') {
        a.outdated = true;
      } else {
        delete a.outdated;
        if (found.status === 'moved') {
          a.anchorText = captureAnchorText(lines, a.startLine, a.endLine);
        }
      }
    }
    const read = state.notes.read;
    if (read) {
      const found = reanchor({ startLine: read.line, endLine: read.line, anchorText: [read.lineText, read.lineText] }, lines);
      read.line = found.startLine;
      if (found.status === 'moved') {
        read.lineText = normalizeLine(lines[read.line - 1] ?? '');
      }
    }
  }

  /** While typing: shifts annotations along with the text. */
  private onDocumentChanged(e: vscode.TextDocumentChangeEvent): void {
    const state = this.states.get(e.document.uri.toString());
    if (!state || e.contentChanges.length === 0 || isEmptyNotes(state.notes)) {
      return;
    }
    // Change ranges refer to the document before the event; applying them from the
    // bottom up means earlier ranges are not affected by later ones.
    const changes = [...e.contentChanges].sort((a, b) => b.range.start.compareTo(a.range.start));
    const anchors = this.anchors(state);
    const swallowed = new Set<Anchor>();
    let changed = false;
    let insertedLines = false;

    for (const c of changes) {
      const change: TextChange = {
        startLine: c.range.start.line + 1,
        startCol: c.range.start.character,
        endLine: c.range.end.line + 1,
        endCol: c.range.end.character,
        text: c.text,
      };
      insertedLines = insertedLines || c.text.includes('\n');
      for (const a of anchors) {
        const shifted = shiftRange(a.startLine, a.endLine, change);
        if (shifted.startLine !== a.startLine || shifted.endLine !== a.endLine) {
          a.startLine = shifted.startLine;
          a.endLine = shifted.endLine;
          changed = true;
        }
        if (shifted.swallowed) {
          swallowed.add(a);
        }
      }
      if (state.notes.read) {
        const shifted = shiftLine(state.notes.read.line, change);
        if (shifted.line !== state.notes.read.line) {
          state.notes.read.line = shifted.line;
          changed = true;
        }
      }
    }

    const lineCount = e.document.lineCount;
    for (const a of anchors) {
      a.startLine = clampLine(a.startLine, lineCount);
      a.endLine = Math.max(a.startLine, clampLine(a.endLine, lineCount));
    }
    if (state.notes.read) {
      state.notes.read.line = clampLine(state.notes.read.line, lineCount);
    }

    let lines: string[] | undefined;
    const getLines = () => (lines ??= docLines(e.document));

    // Annotations whose first line was replaced wholesale: look for their code again.
    for (const a of swallowed) {
      if (a.outdated) {
        continue;
      }
      const found = reanchor(a, getLines());
      if (found.status === 'outdated') {
        a.outdated = true;
      } else {
        a.startLine = found.startLine;
        a.endLine = found.endLine;
      }
      changed = true;
    }
    // Text came back (undo, paste): outdated annotations may be findable again.
    if (insertedLines) {
      for (const a of anchors) {
        if (!a.outdated || swallowed.has(a)) {
          continue;
        }
        const found = reanchor(a, getLines(), { exactOnly: true });
        if (found.status !== 'outdated') {
          a.startLine = found.startLine;
          a.endLine = found.endLine;
          delete a.outdated;
          changed = true;
        }
      }
    }

    if (changed) {
      this.changeEmitter.fire(e.document.uri);
    }
  }

  /** On save: the buffer now matches the file on disk, so store the current positions. */
  private async onDocumentSaved(doc: vscode.TextDocument): Promise<void> {
    const state = this.states.get(doc.uri.toString());
    if (!state || !state.root || !state.relPath || state.broken) {
      return;
    }
    await this.enqueue(async () => {
      if (this.states.get(doc.uri.toString()) !== state) {
        return; // the document was closed or reloaded in the meantime
      }
      // Pick up changes made to the notes file by something else before writing over it.
      const reloaded = await this.syncWithDisk(state, doc);
      if (state.broken) {
        return;
      }
      this.refreshAnchorText(state, docLines(doc));
      const text = isEmptyNotes(state.notes) ? undefined : serializeNotes({ ...state.notes, file: state.relPath! });
      if (text !== state.lastWritten) {
        await this.persist(state, doc);
      }
      if (reloaded) {
        this.changeEmitter.fire(doc.uri);
      }
    });
  }

  private onDocumentClosed(doc: vscode.TextDocument): void {
    if (this.states.delete(doc.uri.toString())) {
      this.changeEmitter.fire(doc.uri);
    }
  }

  /** A notes file changed on disk (git pull, manual edit, another window). */
  private async onNotesFileEvent(uri: vscode.Uri): Promise<void> {
    const source = sourceForNotesPath(uri.fsPath);
    if (!source) {
      return;
    }
    const state = this.findStateByPath(path.join(source.root, ...source.relPath.split('/')));
    const doc = state && vscode.workspace.textDocuments.find((d) => d.uri.toString() === state.uri.toString());
    if (state && doc) {
      if (!state.root) {
        // A .linenotes folder appeared for a file that had none when it was opened.
        await this.reload(doc);
      } else {
        await this.enqueue(async () => {
          if (await this.syncWithDisk(state, doc)) {
            this.changeEmitter.fire(doc.uri);
          }
        });
      }
    }
    this.scheduleWorkspaceChange();
  }

  /**
   * Re-reads a document's notes when the file on disk is not what we last read
   * or wrote (i.e. it was changed by something else). Must run inside the queue.
   * @returns true when the in-memory notes were replaced
   */
  private async syncWithDisk(state: DocState, doc: vscode.TextDocument): Promise<boolean> {
    if (!state.root || !state.relPath) {
      return false;
    }
    let onDisk: string | undefined;
    try {
      onDisk = await readNotesText(state.root, state.relPath);
    } catch {
      return false;
    }
    if (onDisk === state.lastWritten) {
      return false; // nothing changed, or it was our own write
    }
    const wasBroken = !!state.broken;
    await this.readFromDisk(state);
    this.reanchorAll(state, doc);
    if (state.broken && !wasBroken) {
      this.reportBroken(state);
    }
    return true;
  }

  private async checkForExternalChanges(): Promise<void> {
    for (const state of [...this.states.values()]) {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === state.uri.toString());
      if (!doc || !state.root) {
        continue;
      }
      await this.enqueue(async () => {
        if (this.states.get(doc.uri.toString()) === state && (await this.syncWithDisk(state, doc))) {
          this.changeEmitter.fire(doc.uri);
        }
      });
    }
  }

  /** A file or folder was renamed in VS Code: take its notes along. */
  private async onFilesRenamed(e: vscode.FileRenameEvent): Promise<void> {
    for (const { oldUri, newUri } of e.files) {
      if (oldUri.scheme !== 'file' || newUri.scheme !== 'file') {
        continue;
      }
      await this.enqueue(async () => {
        const root = await findNotesRoot(path.dirname(oldUri.fsPath));
        const newRoot = await findNotesRoot(path.dirname(newUri.fsPath));
        if (!root || !newRoot || !samePath(root, newRoot)) {
          return;
        }
        const oldRel = toRelPath(root, oldUri.fsPath);
        const newRel = toRelPath(root, newUri.fsPath);
        if (!oldRel || !newRel) {
          return;
        }
        const moved = await moveNotes(root, oldRel, newRel);
        if (moved.length === 0) {
          return;
        }
        for (const doc of vscode.workspace.textDocuments) {
          if (this.isSupported(doc) && isSameOrInside(newUri.fsPath, doc.uri.fsPath)) {
            await this.reload(doc);
          }
        }
      }).catch((err) => {
        void vscode.window.showWarningMessage(`Line Notes could not move the notes of ${path.basename(oldUri.fsPath)}: ${(err as Error).message}`);
      });
    }
    this.scheduleWorkspaceChange();
  }

  private scheduleWorkspaceChange(): void {
    if (this.workspaceChangeTimer) {
      clearTimeout(this.workspaceChangeTimer);
    }
    this.workspaceChangeTimer = setTimeout(() => {
      this.workspaceChangeTimer = undefined;
      this.changeEmitter.fire(undefined);
    }, 250);
  }
}

function gitUserName(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['config', 'user.name'], { cwd, timeout: 3000, windowsHide: true }, (err, stdout) => {
      resolve(err ? '' : String(stdout).trim());
    });
  });
}

function safeOsUserName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}
