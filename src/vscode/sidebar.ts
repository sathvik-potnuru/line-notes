/**
 * The "Line Notes" sidebar:
 *  - Current File: reading progress, comments and highlights of the active file.
 *  - All Files:    every annotated file in the workspace with its progress.
 */
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CommentThread, FileNotes, Highlight } from '../core/model';
import { formatLineRange, progressBar, readPercent, truncate } from '../core/progress';
import { AnnotationService, WorkspaceEntry } from './annotationService';
import { AnnotationRef, totalLines } from './util';

type Node =
  | { kind: 'progress'; uri: vscode.Uri; readLine: number | undefined; total: number }
  | { kind: 'group'; label: string; children: Node[] }
  | { kind: 'comment'; ref: AnnotationRef; thread: CommentThread }
  | { kind: 'highlight'; ref: AnnotationRef; highlight: Highlight; text: string }
  | { kind: 'file'; entry: WorkspaceEntry }
  | { kind: 'info'; label: string; description?: string };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Comment and highlight nodes for one file. `lineText` supplies live text when the file is open. */
function annotationNodes(uri: vscode.Uri, notes: FileNotes, lineText?: (line: number) => string | undefined): Node[] {
  const byLine = <T extends { startLine: number }>(a: T, b: T) => a.startLine - b.startLine;
  const comments: Node[] = [...notes.comments].sort(byLine).map((thread) => ({
    kind: 'comment',
    ref: { uri: uri.toString(), id: thread.id },
    thread,
  }));
  const highlights: Node[] = [...notes.highlights].sort(byLine).map((highlight) => ({
    kind: 'highlight',
    ref: { uri: uri.toString(), id: highlight.id },
    highlight,
    text: (lineText?.(highlight.startLine) ?? highlight.anchorText[0]).trim(),
  }));
  const nodes: Node[] = [];
  if (comments.length > 0) {
    nodes.push({ kind: 'group', label: `Comments (${comments.length})`, children: comments });
  }
  if (highlights.length > 0) {
    nodes.push({ kind: 'group', label: `Highlights (${highlights.length})`, children: highlights });
  }
  return nodes;
}

function revealCommand(uri: string, line: number): vscode.Command {
  return { command: 'lineNotes.revealLine', title: 'Go to Line', arguments: [uri, line] };
}

function toTreeItem(node: Node): vscode.TreeItem {
  switch (node.kind) {
    case 'progress': {
      const percent = readPercent(node.readLine, node.total);
      const item = new vscode.TreeItem(`${progressBar(percent)}  ${percent}% read`);
      if (node.readLine === undefined) {
        item.description = 'not started';
        item.tooltip = 'Put the cursor where you stopped reading and run "Line Notes: Mark Read Up To Here" (Ctrl+Alt+R).';
      } else {
        item.description = `line ${Math.min(node.readLine, Math.max(1, node.total))} of ${node.total}`;
        item.tooltip = 'Click to jump to the line you have read up to.';
        item.command = { command: 'lineNotes.goToReadMarker', title: 'Go to Read Marker' };
      }
      item.iconPath = new vscode.ThemeIcon(percent >= 100 ? 'pass-filled' : 'book');
      return item;
    }
    case 'group': {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.contextValue = 'group';
      return item;
    }
    case 'comment': {
      const { thread } = node;
      const first = thread.messages[0];
      const item = new vscode.TreeItem(truncate(first.body, 80));
      const replies = thread.messages.length - 1;
      item.description = [
        formatLineRange(thread.startLine, thread.endLine),
        first.author,
        replies > 0 ? `+${replies}` : '',
        thread.resolved ? 'resolved' : '',
        thread.outdated ? 'outdated' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const tooltip = new vscode.MarkdownString();
      for (const m of thread.messages) {
        tooltip.appendMarkdown('**');
        tooltip.appendText(m.author);
        tooltip.appendMarkdown('**\n\n');
        tooltip.appendText(m.body);
        tooltip.appendMarkdown('\n\n');
      }
      if (thread.outdated) {
        tooltip.appendMarkdown('---\n\nThe code this comment was written for has changed. Right-click → *Re-attach* to move it.');
      }
      item.tooltip = tooltip;
      item.iconPath = thread.outdated
        ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
        : new vscode.ThemeIcon(thread.resolved ? 'pass' : 'comment');
      item.contextValue = `comment${thread.resolved ? '.resolved' : ''}${thread.outdated ? '.outdated' : ''}`;
      item.command = revealCommand(node.ref.uri, thread.endLine);
      return item;
    }
    case 'highlight': {
      const { highlight } = node;
      const item = new vscode.TreeItem(node.text ? truncate(node.text, 80) : '(blank line)');
      item.description = [formatLineRange(highlight.startLine, highlight.endLine), highlight.outdated ? 'outdated' : '']
        .filter(Boolean)
        .join(' · ');
      item.tooltip = highlight.outdated
        ? 'The code this highlight was on has changed. Right-click → Re-attach to move it, or remove it.'
        : `${highlight.color} highlight`;
      item.iconPath = highlight.outdated
        ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
        : new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(`lineNotes.${highlight.color}HighlightMarker`));
      item.contextValue = `highlight${highlight.outdated ? '.outdated' : ''}`;
      item.command = revealCommand(node.ref.uri, highlight.startLine);
      return item;
    }
    case 'file': {
      const { entry } = node;
      const hasChildren = !!entry.notes && entry.notes.comments.length + entry.notes.highlights.length > 0;
      const item = new vscode.TreeItem(
        path.posix.basename(entry.relPath),
        hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      );
      item.resourceUri = entry.uri;
      item.iconPath = vscode.ThemeIcon.File;
      const dir = path.posix.dirname(entry.relPath);
      const parts: string[] = [];
      if (entry.error) {
        parts.push('notes file unreadable');
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
        item.tooltip = entry.error;
      } else if (entry.notes) {
        if (entry.missing) {
          parts.push('file not found');
        } else if (entry.totalLines !== undefined) {
          parts.push(`${readPercent(entry.notes.read?.line, entry.totalLines)}% read`);
        }
        if (entry.notes.comments.length > 0) {
          parts.push(plural(entry.notes.comments.length, 'comment'));
        }
        if (entry.notes.highlights.length > 0) {
          parts.push(plural(entry.notes.highlights.length, 'highlight'));
        }
        item.tooltip = `${entry.relPath}\n${parts.join(' · ')}`;
      }
      if (dir !== '.') {
        parts.unshift(dir);
      }
      item.description = parts.join(' · ');
      item.contextValue = 'file';
      if (!entry.missing) {
        item.command = { command: 'vscode.open', title: 'Open File', arguments: [entry.uri] };
      }
      return item;
    }
    case 'info': {
      const item = new vscode.TreeItem(node.label);
      item.description = node.description;
      item.iconPath = new vscode.ThemeIcon('info');
      return item;
    }
  }
}

abstract class BaseProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  protected readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  protected readonly disposables: vscode.Disposable[] = [this.emitter];

  getTreeItem(node: Node): vscode.TreeItem {
    return toTreeItem(node);
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  abstract getChildren(node?: Node): vscode.ProviderResult<Node[]>;

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

class CurrentFileProvider extends BaseProvider {
  constructor(private readonly service: AnnotationService) {
    super();
    this.disposables.push(
      service.onDidChange(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
    );
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node) {
      return node.kind === 'group' ? node.children : [];
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.service.isSupported(editor.document)) {
      return [{ kind: 'info', label: 'Open a file to see its notes' }];
    }
    const doc = editor.document;
    const state = await this.service.ensureLoaded(doc);
    if (!state) {
      return [];
    }
    if (state.broken) {
      return [{ kind: 'info', label: 'The notes file for this file could not be read', description: state.broken }];
    }
    const nodes: Node[] = [{ kind: 'progress', uri: doc.uri, readLine: state.notes.read?.line, total: totalLines(doc) }];
    const annotations = annotationNodes(doc.uri, state.notes, (line) =>
      line >= 1 && line <= doc.lineCount ? doc.lineAt(line - 1).text : undefined,
    );
    if (annotations.length === 0) {
      nodes.push({ kind: 'info', label: 'No comments or highlights yet', description: 'right-click in the editor → Line Notes' });
    }
    return [...nodes, ...annotations];
  }
}

class WorkspaceProvider extends BaseProvider {
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly service: AnnotationService) {
    super();
    this.disposables.push(
      service.onDidChange(() => this.refreshSoon()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refreshSoon()),
      { dispose: () => this.timer && clearTimeout(this.timer) },
    );
  }

  /** Listing reads files from disk, so bursts of changes are collapsed into one refresh. */
  private refreshSoon(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.refresh();
    }, 300);
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node) {
      if (node.kind === 'file' && node.entry.notes) {
        return annotationNodes(node.entry.uri, node.entry.notes);
      }
      return node.kind === 'group' ? node.children : [];
    }
    const entries = await this.service.listWorkspace();
    if (entries.length === 0) {
      return [{ kind: 'info', label: 'No notes in this workspace yet' }];
    }
    return entries.map((entry) => ({ kind: 'file', entry }));
  }
}

export function registerSidebar(service: AnnotationService): vscode.Disposable {
  const current = new CurrentFileProvider(service);
  const workspace = new WorkspaceProvider(service);
  const refresh = vscode.commands.registerCommand('lineNotes.refresh', () => {
    current.refresh();
    workspace.refresh();
  });
  return vscode.Disposable.from(
    current,
    workspace,
    refresh,
    vscode.window.createTreeView('lineNotes.currentFile', { treeDataProvider: current }),
    vscode.window.createTreeView('lineNotes.workspace', { treeDataProvider: workspace }),
  );
}
