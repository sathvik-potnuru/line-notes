/**
 * Draws notes onto editors without touching the text:
 *  - highlighted lines (translucent background + scrollbar mark),
 *  - the "read up to here" bar and label,
 *  - a faint one-line preview of comments at the end of the line, with the full
 *    thread shown on hover.
 */
import * as vscode from 'vscode';
import { CommentThread, HIGHLIGHT_COLORS, HighlightColor } from '../core/model';
import { formatRelativeTime, readPercent, truncate } from '../core/progress';
import { AnnotationService, DocState } from './annotationService';
import { readSettings, Settings, totalLines } from './util';

/** Commands that links inside our hovers are allowed to run — nothing else. */
const HOVER_COMMANDS = ['lineNotes.openThread', 'lineNotes.replyToThread', 'lineNotes.toggleResolved', 'lineNotes.deleteThread'];

/** A green vertical bar, stretched to the full height of the line so consecutive lines join up. */
const READ_BAR_ICON = vscode.Uri.parse(
  'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" preserveAspectRatio="none">' +
        '<rect x="3" y="0" width="3" height="20" fill="#4CAF50" fill-opacity="0.85"/></svg>',
    ),
);

interface DecorationTypes {
  highlights: Map<HighlightColor, vscode.TextEditorDecorationType>;
  readLines: vscode.TextEditorDecorationType;
  readMarker: vscode.TextEditorDecorationType;
  commentPreview: vscode.TextEditorDecorationType;
  commentHover: vscode.TextEditorDecorationType;
}

export class DecorationManager implements vscode.Disposable {
  private types: DecorationTypes;
  private settings: Settings;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly service: AnnotationService) {
    this.settings = readSettings();
    this.types = this.createTypes();
    this.disposables.push(
      service.onDidChange((uri) => this.refresh(uri)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refresh(undefined)),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('lineNotes')) {
          this.disposeTypes();
          this.settings = readSettings();
          this.types = this.createTypes();
          this.refresh(undefined);
        }
      }),
    );
    this.refresh(undefined);
  }

  dispose(): void {
    this.disposeTypes();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  private disposeTypes(): void {
    for (const type of this.types.highlights.values()) {
      type.dispose();
    }
    this.types.readLines.dispose();
    this.types.readMarker.dispose();
    this.types.commentPreview.dispose();
    this.types.commentHover.dispose();
  }

  private createTypes(): DecorationTypes {
    const highlights = new Map<HighlightColor, vscode.TextEditorDecorationType>();
    for (const color of HIGHLIGHT_COLORS) {
      highlights.set(
        color,
        vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          backgroundColor: new vscode.ThemeColor(`lineNotes.${color}HighlightBackground`),
          overviewRulerColor: new vscode.ThemeColor(`lineNotes.${color}HighlightMarker`),
          overviewRulerLane: vscode.OverviewRulerLane.Center,
        }),
      );
    }
    const readBorder = new vscode.ThemeColor('lineNotes.readLineBorder');
    return {
      highlights,
      // A thin bar in the gutter beside every line that has been read. (It lives in
      // the gutter rather than the text area so that it never covers any code.)
      readLines: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        gutterIconPath: READ_BAR_ICON,
        gutterIconSize: '100% 100%',
        opacity: this.settings.dimReadLines ? '0.5' : undefined,
      }),
      // The line the reader stopped at: a dashed rule underneath plus a small label.
      readMarker: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        borderStyle: 'dashed',
        borderWidth: '0 0 1px 0',
        borderColor: readBorder,
        overviewRulerColor: readBorder,
        overviewRulerLane: vscode.OverviewRulerLane.Left,
        after: {
          color: new vscode.ThemeColor('lineNotes.readMarkerForeground'),
          fontStyle: 'italic',
          margin: '0 0 0 3em',
        },
      }),
      commentPreview: vscode.window.createTextEditorDecorationType({
        after: {
          color: new vscode.ThemeColor('lineNotes.commentPreviewForeground'),
          fontStyle: 'italic',
          margin: '0 0 0 2.5em',
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
      }),
      commentHover: vscode.window.createTextEditorDecorationType({ isWholeLine: true }),
    };
  }

  /** Redraws the editors showing `uri`, or all visible editors when no URI is given. */
  refresh(uri: vscode.Uri | undefined): void {
    const key = uri?.toString();
    for (const editor of vscode.window.visibleTextEditors) {
      if (!key || editor.document.uri.toString() === key) {
        this.render(editor);
      }
    }
  }

  private render(editor: vscode.TextEditor): void {
    const doc = editor.document;
    const state = this.service.get(doc.uri);
    const lastLine = doc.lineCount - 1;
    const lineIndex = (line: number) => Math.min(Math.max(0, line - 1), lastLine);

    // Highlights
    const byColor = new Map<HighlightColor, vscode.DecorationOptions[]>();
    for (const h of state?.notes.highlights ?? []) {
      const options: vscode.DecorationOptions = {
        range: new vscode.Range(lineIndex(h.startLine), 0, lineIndex(h.endLine), 0),
      };
      if (h.outdated) {
        options.hoverMessage = new vscode.MarkdownString(
          '$(warning) **Line Notes:** the code this highlight was on has changed, so it may be in the wrong place. ' +
            'Remove it, or use *Re-attach* from the Line Notes sidebar.',
          true,
        );
      }
      const list = byColor.get(h.color) ?? [];
      list.push(options);
      byColor.set(h.color, list);
    }
    for (const [color, type] of this.types.highlights) {
      editor.setDecorations(type, byColor.get(color) ?? []);
    }

    // Read marker
    const read = state?.notes.read;
    if (read) {
      const markerLine = lineIndex(read.line);
      editor.setDecorations(this.types.readLines, [new vscode.Range(0, 0, markerLine, 0)]);
      const marker: vscode.DecorationOptions = { range: new vscode.Range(markerLine, 0, markerLine, 0) };
      if (this.settings.showMarkerLabel) {
        const percent = readPercent(read.line, totalLines(doc));
        marker.renderOptions = { after: { contentText: `── read up to here · ${percent}% ──` } };
      }
      editor.setDecorations(this.types.readMarker, [marker]);
    } else {
      editor.setDecorations(this.types.readLines, []);
      editor.setDecorations(this.types.readMarker, []);
    }

    // Comments: preview at the end of the thread's last line, full text on hover
    const previews: vscode.DecorationOptions[] = [];
    const hovers: vscode.DecorationOptions[] = [];
    const byEndLine = new Map<number, CommentThread[]>();
    for (const thread of state?.notes.comments ?? []) {
      const end = lineIndex(thread.endLine);
      byEndLine.set(end, [...(byEndLine.get(end) ?? []), thread]);
      hovers.push({
        range: new vscode.Range(lineIndex(thread.startLine), 0, end, doc.lineAt(end).text.length),
        hoverMessage: this.threadHover(state!, thread),
      });
    }
    if (this.settings.inlinePreview) {
      for (const [line, threads] of byEndLine) {
        const eol = doc.lineAt(line).text.length;
        previews.push({
          range: new vscode.Range(line, eol, line, eol),
          renderOptions: { after: { contentText: this.previewText(threads) } },
        });
      }
    }
    editor.setDecorations(this.types.commentPreview, previews);
    editor.setDecorations(this.types.commentHover, hovers);
  }

  /** e.g. `💬 Why is taxRate not per-region… (+2 replies)` */
  private previewText(threads: CommentThread[]): string {
    const first = threads[0];
    const icon = first.outdated ? '⚠' : first.resolved ? '✓' : '💬';
    let text = `${icon} ${truncate(first.messages[0].body, this.settings.inlinePreviewMaxLength)}`;
    const replies = first.messages.length - 1;
    if (replies > 0) {
      text += ` (+${replies} ${replies === 1 ? 'reply' : 'replies'})`;
    }
    if (threads.length > 1) {
      text += `  · +${threads.length - 1} more`;
    }
    return text;
  }

  private threadHover(state: DocState, thread: CommentThread): vscode.MarkdownString {
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = { enabledCommands: HOVER_COMMANDS };
    const flags = [thread.resolved ? 'resolved' : '', thread.outdated ? '$(warning) the code has changed since this was written' : '']
      .filter(Boolean)
      .join(' · ');
    md.appendMarkdown(`$(comment-discussion) **Line Notes**${flags ? ` · ${flags}` : ''}\n\n`);
    for (const message of thread.messages) {
      const when = formatRelativeTime(message.updatedAt ?? message.createdAt);
      md.appendMarkdown('**');
      md.appendText(message.author);
      md.appendMarkdown(`**${when ? ` · ${when}` : ''}${message.updatedAt ? ' (edited)' : ''}\n\n`);
      // Bodies are shown as plain text: notes files can come from other people.
      md.appendText(message.body);
      md.appendMarkdown('\n\n---\n\n');
    }
    const args = encodeURIComponent(JSON.stringify([{ uri: state.uri.toString(), id: thread.id }]));
    const link = (label: string, command: string) => `[${label}](command:${command}?${args})`;
    md.appendMarkdown(
      [
        link('$(reply) Reply', 'lineNotes.replyToThread'),
        link('$(comment-discussion) Open thread', 'lineNotes.openThread'),
        link(thread.resolved ? '$(debug-restart) Reopen' : '$(check) Resolve', 'lineNotes.toggleResolved'),
        link('$(trash) Delete', 'lineNotes.deleteThread'),
      ].join(' &nbsp;·&nbsp; '),
    );
    return md;
  }
}
