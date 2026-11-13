/**
 * Shows comment threads with VS Code's built-in comment UI (the one used for
 * pull-request reviews): a "+" in the gutter, an inline box under the line,
 * replies, edit, delete and resolve.
 *
 * The service owns the data; this class only mirrors it into `vscode.CommentThread`
 * objects and turns clicks in the comment UI into service calls. Threads are
 * created collapsed, so a commented line only shows a gutter icon (and the faint
 * preview drawn by decorations.ts) until the user opens it.
 */
import * as vscode from 'vscode';
import { CommentThread } from '../core/model';
import { AnnotationService } from './annotationService';

interface ThreadRef {
  uri: vscode.Uri;
  threadId: string;
}

class NoteComment implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  contextValue = 'note';

  constructor(
    public readonly messageId: string,
    public readonly owner: ThreadRef,
    public body: string | vscode.MarkdownString,
    public author: vscode.CommentAuthorInformation,
    public timestamp: Date | undefined,
    public label: string | undefined,
  ) {}
}

function bodyText(body: string | vscode.MarkdownString): string {
  return typeof body === 'string' ? body : body.value;
}

export class CommentController implements vscode.Disposable {
  private readonly controller: vscode.CommentController;
  /** document URI -> thread id -> UI thread */
  private readonly threads = new Map<string, Map<string, vscode.CommentThread>>();
  private readonly refs = new WeakMap<vscode.CommentThread, ThreadRef>();
  private readonly signatures = new WeakMap<vscode.CommentThread, string>();
  /** The empty thread VS Code created for "add comment", waiting to become a real one. */
  private pendingAdopt: vscode.CommentThread | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly service: AnnotationService) {
    this.controller = vscode.comments.createCommentController('lineNotes', 'Line Notes');
    this.controller.options = {
      prompt: 'Add a note (stored in .linenotes, not in the source file)',
      placeHolder: 'Write a note about these lines…',
    };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (doc) =>
        this.service.isSupported(doc) ? [new vscode.Range(0, 0, Math.max(0, doc.lineCount - 1), 0)] : [],
    };

    const register = <T>(command: string, handler: (arg: T) => unknown) =>
      this.disposables.push(vscode.commands.registerCommand(command, handler));

    register<vscode.CommentReply>('lineNotes.comment.create', (reply) => this.createFromReply(reply));
    register<vscode.CommentReply>('lineNotes.comment.reply', (reply) => this.replyFromReply(reply));
    register<NoteComment>('lineNotes.comment.edit', (comment) => this.startEditing(comment));
    register<NoteComment>('lineNotes.comment.save', (comment) => this.saveEdit(comment));
    register<NoteComment>('lineNotes.comment.cancel', (comment) => this.cancelEdit(comment));
    register<NoteComment>('lineNotes.comment.delete', (comment) => this.deleteComment(comment));
    register<vscode.CommentThread>('lineNotes.thread.resolve', (thread) => this.setResolved(thread, true));
    register<vscode.CommentThread>('lineNotes.thread.reopen', (thread) => this.setResolved(thread, false));
    register<vscode.CommentThread>('lineNotes.thread.delete', (thread) => this.deleteThread(thread));

    this.disposables.push(
      this.controller,
      service.onDidChange((uri) => (uri ? this.sync(uri) : this.syncAll())),
    );
    this.syncAll();
  }

  dispose(): void {
    for (const docThreads of this.threads.values()) {
      for (const thread of docThreads.values()) {
        thread.dispose();
      }
    }
    this.threads.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  /** Opens (expands) the inline widget of a thread. */
  expand(uri: vscode.Uri, threadId: string): boolean {
    const thread = this.threads.get(uri.toString())?.get(threadId);
    if (!thread) {
      return false;
    }
    // Assigning the same value is ignored, so go through "collapsed" to force an update.
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    return true;
  }

  // -------------------------------------------------------------------------
  // Mirroring service state into the comment UI
  // -------------------------------------------------------------------------

  private syncAll(): void {
    const uris = new Map<string, vscode.Uri>();
    for (const uri of this.service.loadedUris()) {
      uris.set(uri.toString(), uri);
    }
    for (const key of this.threads.keys()) {
      if (!uris.has(key)) {
        uris.set(key, vscode.Uri.parse(key));
      }
    }
    for (const uri of uris.values()) {
      this.sync(uri);
    }
  }

  private sync(uri: vscode.Uri): void {
    const key = uri.toString();
    const wanted = this.service.get(uri)?.notes.comments ?? [];
    let docThreads = this.threads.get(key);
    if (!docThreads) {
      if (wanted.length === 0) {
        return;
      }
      docThreads = new Map();
      this.threads.set(key, docThreads);
    }

    const wantedIds = new Set(wanted.map((c) => c.id));
    for (const [id, thread] of docThreads) {
      if (!wantedIds.has(id)) {
        thread.dispose();
        docThreads.delete(id);
      }
    }

    for (const model of wanted) {
      const range = new vscode.Range(model.startLine - 1, 0, model.endLine - 1, 0);
      let thread = docThreads.get(model.id);
      if (!thread) {
        if (this.pendingAdopt && this.pendingAdopt.uri.toString() === key) {
          thread = this.pendingAdopt;
          this.pendingAdopt = undefined;
          thread.range = range;
        } else {
          thread = this.controller.createCommentThread(uri, range, []);
        }
        thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        thread.canReply = true;
        docThreads.set(model.id, thread);
        this.refs.set(thread, { uri, threadId: model.id });
      } else if (!thread.range || !thread.range.isEqual(range)) {
        thread.range = range;
      }
      this.applyModel(thread, model, { uri, threadId: model.id });
    }

    if (docThreads.size === 0) {
      this.threads.delete(key);
    }
  }

  private applyModel(thread: vscode.CommentThread, model: CommentThread, ref: ThreadRef): void {
    const signature = JSON.stringify([model.resolved, model.outdated ?? false, model.startLine, model.endLine, model.messages]);
    if (this.signatures.get(thread) === signature) {
      return;
    }
    this.signatures.set(thread, signature);
    thread.comments = model.messages.map((m) => {
      const created = new Date(m.updatedAt ?? m.createdAt);
      return new NoteComment(
        m.id,
        ref,
        new vscode.MarkdownString(m.body),
        { name: m.author },
        Number.isNaN(created.getTime()) ? undefined : created,
        m.updatedAt ? 'edited' : undefined,
      );
    });
    thread.state = model.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
    thread.contextValue = model.resolved ? 'resolved' : 'unresolved';
    const lines = model.startLine === model.endLine ? `line ${model.startLine}` : `lines ${model.startLine}–${model.endLine}`;
    thread.label = model.outdated
      ? `Note on ${lines} — the code this was written for has changed`
      : `Note on ${lines}${model.resolved ? ' (resolved)' : ''}`;
  }

  private forceResync(uri: vscode.Uri, threadId: string): void {
    const thread = this.threads.get(uri.toString())?.get(threadId);
    if (thread) {
      this.signatures.delete(thread);
    }
    this.sync(uri);
  }

  // -------------------------------------------------------------------------
  // Handling clicks in the comment UI
  // -------------------------------------------------------------------------

  private async createFromReply(reply: vscode.CommentReply): Promise<void> {
    const text = reply.text.trim();
    if (!text) {
      return;
    }
    const thread = reply.thread;
    if (this.refs.has(thread)) {
      return this.replyFromReply(reply);
    }
    const doc = await vscode.workspace.openTextDocument(thread.uri);
    const range = thread.range;
    const start = (range?.start.line ?? 0) + 1;
    let end = (range?.end.line ?? start - 1) + 1;
    if (range && !range.isEmpty && range.end.character === 0 && end > start) {
      end--;
    }
    this.pendingAdopt = thread;
    try {
      await this.service.addComment(doc, start, end, text);
    } finally {
      // If the thread was not adopted (e.g. the notes file is unreadable) the draft stays open.
      if (this.pendingAdopt === thread) {
        this.pendingAdopt = undefined;
      }
    }
  }

  private async replyFromReply(reply: vscode.CommentReply): Promise<void> {
    const text = reply.text.trim();
    const ref = this.refs.get(reply.thread);
    if (!text) {
      return;
    }
    if (!ref) {
      return this.createFromReply(reply);
    }
    const doc = await vscode.workspace.openTextDocument(ref.uri);
    await this.service.addReply(doc, ref.threadId, text);
  }

  private startEditing(comment: NoteComment): void {
    const thread = this.threads.get(comment.owner.uri.toString())?.get(comment.owner.threadId);
    if (!thread) {
      return;
    }
    comment.mode = vscode.CommentMode.Editing;
    thread.comments = [...thread.comments];
  }

  private async saveEdit(comment: NoteComment): Promise<void> {
    const { uri, threadId } = comment.owner;
    const text = bodyText(comment.body).trim();
    if (!text) {
      void vscode.window.showWarningMessage('A comment cannot be empty. Use Delete to remove it.');
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    await this.service.editMessage(doc, threadId, comment.messageId, text);
    this.forceResync(uri, threadId);
  }

  private cancelEdit(comment: NoteComment): void {
    this.forceResync(comment.owner.uri, comment.owner.threadId);
  }

  private async deleteComment(comment: NoteComment): Promise<void> {
    const choice = await vscode.window.showWarningMessage('Delete this comment? This cannot be undone.', { modal: true }, 'Delete');
    if (choice !== 'Delete') {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(comment.owner.uri);
    await this.service.deleteMessage(doc, comment.owner.threadId, comment.messageId);
  }

  private async setResolved(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
    const ref = this.refs.get(thread);
    if (!ref) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(ref.uri);
    await this.service.setResolved(doc, ref.threadId, resolved);
  }

  private async deleteThread(thread: vscode.CommentThread): Promise<void> {
    const ref = this.refs.get(thread);
    if (!ref) {
      thread.dispose();
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      'Delete this whole comment thread? This cannot be undone.',
      { modal: true },
      'Delete',
    );
    if (choice !== 'Delete') {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(ref.uri);
    await this.service.deleteThread(doc, ref.threadId);
  }
}
