/**
 * Line Notes — comments, highlights and reading progress for code, stored in a
 * `.linenotes` folder next to the code instead of inside it.
 *
 * This file only wires the parts together:
 *
 *   core/*                    pure logic (data model, storage, anchoring) — no VS Code API
 *   vscode/annotationService  in-memory state of open files + persistence
 *   vscode/decorations        highlights, read marker, inline comment previews
 *   vscode/commentController  native comment threads
 *   vscode/sidebar            "Current File" and "All Files" views
 *   vscode/statusBar          "% read" indicator
 *   vscode/commands           everything the user can trigger
 */
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ensureGitignoreEntry, ignoresDataDir } from './core/gitignore';
import { findGitRoot } from './core/repoLocator';
import { AnnotationService } from './vscode/annotationService';
import { registerCommands } from './vscode/commands';
import { CommentController } from './vscode/commentController';
import { DecorationManager } from './vscode/decorations';
import { registerSidebar } from './vscode/sidebar';
import { ReadStatusBar } from './vscode/statusBar';

/** Returned from {@link activate}; used by the integration tests and available to other extensions. */
export interface LineNotesApi {
  readonly service: AnnotationService;
  /** Text of the status-bar item, or undefined while it is hidden. */
  statusBarText(): string | undefined;
}

export function activate(context: vscode.ExtensionContext): LineNotesApi {
  const service = new AnnotationService();
  const comments = new CommentController(service);
  const statusBar = new ReadStatusBar(service);

  const loadVisibleEditors = () => {
    for (const editor of vscode.window.visibleTextEditors) {
      void service.ensureLoaded(editor.document);
    }
  };

  context.subscriptions.push(
    service,
    comments,
    statusBar,
    new DecorationManager(service),
    registerSidebar(service),
    registerCommands(service, comments),
    vscode.window.onDidChangeVisibleTextEditors(loadVisibleEditors),
    service.onDidCreateDataDir((root) => void offerGitignore(root)),
  );
  loadVisibleEditors();

  return { service, statusBarText: () => statusBar.text };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}

/**
 * The first time a `.linenotes` folder appears inside a git repository, ask
 * whether the notes should stay private. Nothing is changed without a click.
 */
async function offerGitignore(root: string): Promise<void> {
  if (!(await findGitRoot(root))) {
    return;
  }
  const existing = await readFile(path.join(root, '.gitignore'), 'utf8').catch(() => '');
  if (ignoresDataDir(existing)) {
    return; // already private
  }
  const keepPrivate = 'Keep Private (add to .gitignore)';
  const share = 'Share via Git';
  const choice = await vscode.window.showInformationMessage(
    `Line Notes created a .linenotes folder in "${path.basename(root)}". Keep your notes private, or share them with everyone who uses this repository?`,
    keepPrivate,
    share,
  );
  if (choice === keepPrivate) {
    await ensureGitignoreEntry(root);
    void vscode.window.showInformationMessage('Line Notes: .linenotes/ was added to .gitignore.');
  }
}
