/**
 * Everything the user can trigger from the Command Palette, keyboard shortcuts,
 * the editor context menu, hovers and the sidebar.
 */
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ensureGitignoreEntry } from '../core/gitignore';
import { HIGHLIGHT_COLORS, HighlightColor, isHighlightColor } from '../core/model';
import { findNotesRoot } from '../core/repoLocator';
import { AnnotationService } from './annotationService';
import { CommentController } from './commentController';
import { readSettings, selectionToLines, toRef } from './util';

/** Optional arguments accepted by the editor commands (handy for keybindings with args and for tests). */
interface LineArgs {
  startLine?: number;
  endLine?: number;
  line?: number;
  color?: string;
  body?: string;
}

function activeFileEditor(service: AnnotationService): vscode.TextEditor | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showInformationMessage('Line Notes: open a file first.');
    return undefined;
  }
  if (!service.isSupported(editor.document)) {
    void vscode.window.showInformationMessage('Line Notes works on files that are saved on disk.');
    return undefined;
  }
  return editor;
}

function reveal(editor: vscode.TextEditor, line: number): void {
  const index = Math.min(Math.max(0, line - 1), editor.document.lineCount - 1);
  const position = new vscode.Position(index, 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

async function openEditor(uri: vscode.Uri): Promise<vscode.TextEditor> {
  const visible = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString());
  return vscode.window.showTextDocument(visible?.document ?? (await vscode.workspace.openTextDocument(uri)), {
    viewColumn: visible?.viewColumn,
    preserveFocus: false,
  });
}

/** Lines to act on: explicit arguments win, otherwise each selection of the editor. */
function targetSpans(editor: vscode.TextEditor, args?: LineArgs): { start: number; end: number }[] {
  if (args && typeof args.startLine === 'number') {
    return [{ start: args.startLine, end: typeof args.endLine === 'number' ? args.endLine : args.startLine }];
  }
  return editor.selections.map(selectionToLines);
}

export function registerCommands(service: AnnotationService, comments: CommentController): vscode.Disposable {
  const disposables: vscode.Disposable[] = [];
  const register = (command: string, handler: (...args: never[]) => unknown) =>
    disposables.push(vscode.commands.registerCommand(command, handler as (...args: unknown[]) => unknown));

  // ---- Comments -----------------------------------------------------------

  register('lineNotes.addComment', async (args?: LineArgs) => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    if (args && typeof args.body === 'string' && args.body.trim()) {
      const [span] = targetSpans(editor, args);
      return service.addComment(editor.document, span.start, span.end, args.body.trim());
    }
    try {
      // Opens VS Code's inline comment box on the current line / selection.
      await vscode.commands.executeCommand('workbench.action.addComment');
    } catch {
      const [span] = targetSpans(editor);
      const body = await vscode.window.showInputBox({
        title: `Line Notes: comment on ${span.start === span.end ? `line ${span.start}` : `lines ${span.start}–${span.end}`}`,
        placeHolder: 'Write a note about these lines…',
      });
      if (body?.trim()) {
        await service.addComment(editor.document, span.start, span.end, body.trim());
      }
    }
    return undefined;
  });

  register('lineNotes.openThread', async (arg: unknown) => {
    const ref = toRef(arg);
    if (!ref) {
      return;
    }
    const uri = vscode.Uri.parse(ref.uri);
    const editor = await openEditor(uri);
    const state = await service.ensureLoaded(editor.document);
    const thread = state?.notes.comments.find((c) => c.id === ref.id);
    if (thread) {
      reveal(editor, thread.endLine);
      comments.expand(uri, ref.id);
    }
  });

  register('lineNotes.replyToThread', async (arg: unknown) => {
    const ref = toRef(arg);
    if (!ref) {
      return;
    }
    const body = await vscode.window.showInputBox({ title: 'Line Notes: reply', placeHolder: 'Write a reply…' });
    if (body?.trim()) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(ref.uri));
      await service.addReply(doc, ref.id, body.trim());
    }
  });

  register('lineNotes.toggleResolved', async (arg: unknown) => {
    const ref = toRef(arg);
    if (!ref) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(ref.uri));
    const state = await service.ensureLoaded(doc);
    const thread = state?.notes.comments.find((c) => c.id === ref.id);
    if (thread) {
      await service.setResolved(doc, ref.id, !thread.resolved);
    }
  });

  register('lineNotes.deleteThread', async (arg: unknown) => {
    const ref = toRef(arg);
    if (!ref) {
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      'Delete this whole comment thread? This cannot be undone.',
      { modal: true },
      'Delete',
    );
    if (choice === 'Delete') {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(ref.uri));
      await service.deleteThread(doc, ref.id);
    }
  });

  // ---- Highlights ---------------------------------------------------------

  register('lineNotes.toggleHighlight', async (args?: LineArgs) => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    const color = isHighlightColor(args?.color) ? args.color : undefined;
    for (const span of targetSpans(editor, args)) {
      await service.toggleHighlight(editor.document, span.start, span.end, color);
    }
  });

  register('lineNotes.highlightWithColor', async (args?: LineArgs) => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    let color: HighlightColor | undefined = isHighlightColor(args?.color) ? args.color : undefined;
    if (!color) {
      const defaultColor = readSettings().defaultColor;
      const picked = await vscode.window.showQuickPick(
        HIGHLIGHT_COLORS.map((c) => ({
          label: c.charAt(0).toUpperCase() + c.slice(1),
          description: c === defaultColor ? 'default' : undefined,
          iconPath: new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(`lineNotes.${c}HighlightMarker`)),
          color: c,
        })),
        { title: 'Line Notes: highlight colour', placeHolder: 'Pick a colour for the selected lines' },
      );
      color = picked?.color;
    }
    if (!color) {
      return;
    }
    for (const span of targetSpans(editor, args)) {
      await service.setHighlight(editor.document, span.start, span.end, color);
    }
  });

  register('lineNotes.removeHighlight', async (args?: LineArgs) => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    for (const span of targetSpans(editor, args)) {
      await service.removeHighlight(editor.document, span.start, span.end);
    }
  });

  register('lineNotes.deleteHighlight', async (arg: unknown) => {
    const ref = toRef(arg);
    if (ref) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(ref.uri));
      await service.deleteHighlight(doc, ref.id);
    }
  });

  // ---- Read marker --------------------------------------------------------

  register('lineNotes.markReadToHere', async (args?: LineArgs) => {
    const editor = activeFileEditor(service);
    if (editor) {
      const line = typeof args?.line === 'number' ? args.line : editor.selection.active.line + 1;
      await service.setReadMarker(editor.document, line);
    }
  });

  register('lineNotes.markFileRead', async () => {
    const editor = activeFileEditor(service);
    if (editor) {
      const doc = editor.document;
      // The empty line after a final newline is not a line anyone reads.
      const last = doc.lineCount > 1 && doc.lineAt(doc.lineCount - 1).text === '' ? doc.lineCount - 1 : doc.lineCount;
      await service.setReadMarker(doc, last);
    }
  });

  register('lineNotes.clearReadMarker', async () => {
    const editor = activeFileEditor(service);
    if (editor) {
      await service.clearReadMarker(editor.document);
    }
  });

  register('lineNotes.goToReadMarker', async () => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    const state = await service.ensureLoaded(editor.document);
    if (!state?.notes.read) {
      void vscode.window.showInformationMessage(
        'No read marker in this file yet. Put the cursor where you stopped and run "Line Notes: Mark Read Up To Here" (Ctrl+Alt+R).',
      );
      return;
    }
    reveal(editor, state.notes.read.line);
  });

  // ---- Navigation ---------------------------------------------------------

  const jump = async (direction: 1 | -1) => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    const state = await service.ensureLoaded(editor.document);
    const lines = new Set<number>();
    for (const h of state?.notes.highlights ?? []) {
      lines.add(h.startLine);
    }
    for (const c of state?.notes.comments ?? []) {
      lines.add(c.endLine);
    }
    if (state?.notes.read) {
      lines.add(state.notes.read.line);
    }
    const sorted = [...lines].sort((a, b) => a - b);
    if (sorted.length === 0) {
      void vscode.window.showInformationMessage('Line Notes: nothing annotated in this file yet.');
      return;
    }
    const current = editor.selection.active.line + 1;
    const target =
      direction === 1
        ? (sorted.find((l) => l > current) ?? sorted[0])
        : ([...sorted].reverse().find((l) => l < current) ?? sorted[sorted.length - 1]);
    reveal(editor, target);
  };
  register('lineNotes.nextAnnotation', () => jump(1));
  register('lineNotes.previousAnnotation', () => jump(-1));

  register('lineNotes.revealLine', async (uri: string, line: number) => {
    if (typeof uri === 'string' && typeof line === 'number') {
      reveal(await openEditor(vscode.Uri.parse(uri)), line);
    }
  });

  // ---- Moving an outdated annotation by hand ------------------------------

  register('lineNotes.reattach', async (arg: unknown) => {
    const ref = toRef(arg);
    const editor = vscode.window.activeTextEditor;
    if (!ref) {
      return;
    }
    if (!editor || editor.document.uri.toString() !== ref.uri) {
      void vscode.window.showInformationMessage(
        'Open the file, put the cursor on (or select) the lines this note belongs to, then choose Re-attach again.',
      );
      return;
    }
    const span = selectionToLines(editor.selection);
    await service.reattach(editor.document, ref.id, span.start, span.end);
  });

  // ---- The .linenotes folder ----------------------------------------------

  const pickRoot = async (): Promise<string | undefined> => {
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.uri.scheme === 'file') {
      const existing = await findNotesRoot(path.dirname(editor.document.uri.fsPath));
      if (existing) {
        return existing;
      }
      const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
      if (folder) {
        return folder.uri.fsPath;
      }
    }
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
    if (folders.length === 1) {
      return folders[0].uri.fsPath;
    }
    if (folders.length > 1) {
      return (await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which folder?' }))?.uri.fsPath;
    }
    void vscode.window.showInformationMessage('Line Notes: open a folder first.');
    return undefined;
  };

  register('lineNotes.init', async () => {
    const root = await pickRoot();
    if (!root) {
      return;
    }
    const created = await service.initDataDir(root);
    if (!created) {
      void vscode.window.showInformationMessage(`Line Notes: ${path.join(root, '.linenotes')} already exists.`);
    }
  });

  register('lineNotes.addToGitignore', async () => {
    const root = await pickRoot();
    if (!root) {
      return;
    }
    const result = await ensureGitignoreEntry(root);
    void vscode.window.showInformationMessage(
      result === 'already-ignored'
        ? 'Line Notes: .linenotes/ is already in .gitignore.'
        : `Line Notes: added .linenotes/ to ${path.join(root, '.gitignore')}. Your notes stay on this machine.`,
    );
  });

  register('lineNotes.openNotesFile', async () => {
    const editor = activeFileEditor(service);
    if (!editor) {
      return;
    }
    await service.ensureLoaded(editor.document);
    const file = service.notesFilePath(editor.document.uri);
    const exists = file ? await stat(file).then(() => true, () => false) : false;
    if (!file || !exists) {
      void vscode.window.showInformationMessage('Line Notes: this file has no notes yet.');
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true, viewColumn: vscode.ViewColumn.Beside });
  });

  return vscode.Disposable.from(...disposables);
}
