import * as vscode from 'vscode';
import { effectiveLineCount } from '../core/progress';
import { DEFAULT_HIGHLIGHT_COLOR, HighlightColor, isHighlightColor } from '../core/model';

/** All lines of a document (index 0 is line 1). */
export function docLines(doc: vscode.TextDocument): string[] {
  const lines: string[] = new Array(doc.lineCount);
  for (let i = 0; i < doc.lineCount; i++) {
    lines[i] = doc.lineAt(i).text;
  }
  return lines;
}

/** Number of lines that count for reading progress (ignores the empty line after a final newline). */
export function totalLines(doc: vscode.TextDocument): number {
  if (doc.lineCount === 1 && doc.lineAt(0).text === '') {
    return 0;
  }
  return effectiveLineCount(doc.lineCount, doc.lineAt(doc.lineCount - 1).text === '');
}

/** An inclusive, 1-based range of lines. */
export interface LineSpan {
  start: number;
  end: number;
}

/**
 * The lines covered by a selection. A selection that ends at column 0 of a line
 * (as produced by selecting whole lines) does not include that last line.
 */
export function selectionToLines(selection: vscode.Selection): LineSpan {
  const start = selection.start.line;
  let end = selection.end.line;
  if (!selection.isEmpty && selection.end.character === 0 && end > start) {
    end--;
  }
  return { start: start + 1, end: end + 1 };
}

/** File-system path comparison that ignores case on Windows. */
export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `child` is `parent` or lies inside it. */
export function isSameOrInside(parent: string, child: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/[\\/]+$/, '');
  const p = norm(parent);
  const c = norm(child);
  return c === p || c.startsWith(p + '\\') || c.startsWith(p + '/');
}

export interface Settings {
  defaultColor: HighlightColor;
  inlinePreview: boolean;
  inlinePreviewMaxLength: number;
  dimReadLines: boolean;
  showMarkerLabel: boolean;
  statusBar: boolean;
  authorName: string;
}

export function readSettings(): Settings {
  const cfg = vscode.workspace.getConfiguration('lineNotes');
  const color = cfg.get<string>('highlight.defaultColor');
  return {
    defaultColor: isHighlightColor(color) ? color : DEFAULT_HIGHLIGHT_COLOR,
    inlinePreview: cfg.get<boolean>('comments.inlinePreview', true),
    inlinePreviewMaxLength: Math.max(10, cfg.get<number>('comments.inlinePreviewMaxLength', 60)),
    dimReadLines: cfg.get<boolean>('read.dimReadLines', false),
    showMarkerLabel: cfg.get<boolean>('read.showMarkerLabel', true),
    statusBar: cfg.get<boolean>('statusBar.enabled', true),
    authorName: cfg.get<string>('authorName', '').trim(),
  };
}

/** Reference to one annotation, as passed around between commands, hovers and tree items. */
export interface AnnotationRef {
  uri: string;
  id: string;
}

/** Accepts either a plain {@link AnnotationRef} or an object carrying one in `.ref` (a tree node). */
export function toRef(arg: unknown): AnnotationRef | undefined {
  const candidate = (arg as { ref?: unknown } | undefined)?.ref ?? arg;
  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as AnnotationRef).uri === 'string' &&
    typeof (candidate as AnnotationRef).id === 'string'
  ) {
    return { uri: (candidate as AnnotationRef).uri, id: (candidate as AnnotationRef).id };
  }
  return undefined;
}
