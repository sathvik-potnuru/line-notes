/**
 * Reading-progress maths and small text helpers shared by the status bar,
 * the sidebar and the hovers.
 */

/** Splits file content into lines the way the editor numbers them. */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * Number of lines that count for reading progress.
 *
 * Editors show one extra, empty line after a final newline; nobody "reads" that
 * line, so it is not counted — otherwise a fully read file would show 99%.
 */
export function effectiveLineCount(lineCount: number, lastLineIsEmpty: boolean): number {
  if (lineCount <= 0) {
    return 0;
  }
  return lastLineIsEmpty && lineCount > 1 ? lineCount - 1 : lineCount;
}

/** {@link effectiveLineCount} for raw file content. */
export function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  const lines = splitLines(text);
  return effectiveLineCount(lines.length, lines[lines.length - 1] === '');
}

/**
 * Whole-number percentage (0–100) of a file that has been read.
 * @param readLine   line of the read marker, or undefined when there is none
 * @param totalLines result of {@link effectiveLineCount}
 */
export function readPercent(readLine: number | undefined, totalLines: number): number {
  if (readLine === undefined || readLine < 1) {
    return 0;
  }
  if (totalLines <= 0) {
    return 100;
  }
  const percent = Math.floor((Math.min(readLine, totalLines) / totalLines) * 100);
  return Math.min(100, Math.max(0, percent));
}

/** A small text progress bar such as `▰▰▰▰▰▰▱▱▱▱`. */
export function progressBar(percent: number, width = 10): string {
  const clamped = Math.min(100, Math.max(0, percent));
  const filled = Math.round((clamped / 100) * width);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

/** First line of `text`, shortened to at most `maxLength` characters with an ellipsis. */
export function truncate(text: string, maxLength: number): string {
  const firstLine = text.trim().split(/\r\n|\r|\n/, 1)[0].trim();
  const multiLine = text.trim().length > firstLine.length;
  if (firstLine.length > maxLength) {
    return firstLine.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
  }
  return multiLine ? firstLine + ' …' : firstLine;
}

/** "L12" or "L12–18". */
export function formatLineRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`;
}

/** Human-friendly age such as "just now", "5 min ago", "3 days ago" or a date. */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (!iso || Number.isNaN(then.getTime())) {
    return '';
  }
  const seconds = Math.round((now.getTime() - then.getTime()) / 1000);
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return days === 1 ? 'yesterday' : `${days} days ago`;
  }
  return then.toISOString().slice(0, 10);
}
