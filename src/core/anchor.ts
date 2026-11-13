/**
 * Keeping annotations attached to the right lines.
 *
 * Line Notes never writes into the source file, so it has to cope with line
 * numbers drifting. Two mechanisms live here:
 *
 *  1. {@link shiftLine} / {@link shiftRange} — follow a single text edit made in
 *     the editor (typing, pasting, deleting lines).
 *  2. {@link reanchor} — after the file changed behind our back (git pull, branch
 *     switch, another editor), find where the annotated code went by comparing
 *     the remembered text of its first and last line.
 *
 * All line numbers are 1-based; columns are 0-based.
 */

/** Trim and collapse runs of whitespace, so re-indenting a line does not break its anchor. */
export function normalizeLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function clampLine(line: number, lineCount: number): number {
  return Math.min(Math.max(1, line), Math.max(1, lineCount));
}

/**
 * Normalised text of the first and last line of a range.
 * @param lines the document, one entry per line (index 0 is line 1)
 */
export function captureAnchorText(lines: readonly string[], startLine: number, endLine: number): [string, string] {
  return [normalizeLine(lines[startLine - 1] ?? ''), normalizeLine(lines[endLine - 1] ?? '')];
}

// ---------------------------------------------------------------------------
// 1. Following edits made in the editor
// ---------------------------------------------------------------------------

/** One replacement of text: the range that was replaced and what was put there. */
export interface TextChange {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  /** The text that replaced the range ('' for a pure deletion). */
  text: string;
}

export interface ShiftedLine {
  line: number;
  /** True when the line was inside a replaced block spanning several lines, so its new position is a guess. */
  swallowed: boolean;
}

function countLineBreaks(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      count++;
    }
  }
  return count;
}

/**
 * Where does the content that started at the beginning of `line` end up after `change`?
 *
 * The line is tracked by the position of its first character, which gives the
 * behaviour people expect: pressing Enter at the *start* of an annotated line
 * pushes the annotation down with the code; pressing Enter at the *end* leaves
 * it where it is.
 */
export function shiftLine(line: number, change: TextChange): ShiftedLine {
  const inserted = countLineBreaks(change.text);
  const delta = inserted - (change.endLine - change.startLine);

  // The start of the line is before the edit: nothing moves.
  if (line < change.startLine || (line === change.startLine && change.startCol > 0)) {
    return { line, swallowed: false };
  }
  // The start of the line is at or after the end of the edit: it moves with the text.
  if (line > change.endLine || (line === change.endLine && change.endCol === 0)) {
    return { line: line + delta, swallowed: false };
  }
  // The start of the line was inside the replaced text.
  const multiLine = change.endLine > change.startLine;
  if (line === change.startLine) {
    return { line, swallowed: multiLine };
  }
  return { line: change.startLine + inserted, swallowed: multiLine };
}

/** Like {@link shiftLine}, for the last line of a range: deleting trailing lines shrinks the range. */
function shiftEndLine(line: number, change: TextChange): ShiftedLine {
  const shifted = shiftLine(line, change);
  const insideDeletion =
    shifted.swallowed && line < change.endLine && change.startCol === 0 && change.text.length === 0;
  if (insideDeletion) {
    // Whole lines from change.startLine up to (at least) this one were removed.
    return { line: change.startLine - 1, swallowed: true };
  }
  return shifted;
}

export interface ShiftedRange {
  startLine: number;
  endLine: number;
  /**
   * True when the first line of the range was replaced as part of a multi-line
   * edit (or the whole range was deleted). The caller should then try
   * {@link reanchor} and flag the annotation as outdated if that fails.
   */
  swallowed: boolean;
}

/** Applies one text change to an inclusive line range. */
export function shiftRange(startLine: number, endLine: number, change: TextChange): ShiftedRange {
  const start = shiftLine(startLine, change);
  const end = shiftEndLine(endLine, change);
  let newStart = Math.max(1, start.line);
  let newEnd = end.line;
  let swallowed = start.swallowed;
  if (newEnd < newStart) {
    // Everything the range covered is gone; collapse onto the line now at that position.
    swallowed = swallowed || end.swallowed;
    newEnd = newStart;
  }
  newStart = Math.max(1, newStart);
  return { startLine: newStart, endLine: Math.max(newStart, newEnd), swallowed };
}

// ---------------------------------------------------------------------------
// 2. Finding annotations again after the file changed externally
// ---------------------------------------------------------------------------

export type ReanchorStatus =
  /** The remembered text is still at the remembered lines. */
  | 'unchanged'
  /** The code was found somewhere else (or slightly edited); the position was updated. */
  | 'moved'
  /** The code could not be found. The position is only clamped to the file length. */
  | 'outdated';

export interface ReanchorResult {
  startLine: number;
  endLine: number;
  status: ReanchorStatus;
}

export interface ReanchorOptions {
  /** Only accept exact text matches (no partial or "similar line" matches). */
  exactOnly?: boolean;
}

/** How far (in lines) around the old position to look for a similar-but-edited line. */
const FUZZY_WINDOW = 25;
/** Minimum similarity (0..1) for an edited line to still count as "the same line". */
const FUZZY_THRESHOLD = 0.6;
/** Lines shorter than this (e.g. `}`) are too generic to anchor a multi-line range on their own. */
const MIN_DISTINCTIVE_LENGTH = 4;

/**
 * Similarity of two strings between 0 (nothing in common) and 1 (identical),
 * using the Sørensen–Dice coefficient over character pairs.
 */
export function similarity(a: string, b: string): number {
  if (a === b) {
    return 1;
  }
  if (a.length < 2 || b.length < 2) {
    return 0;
  }
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const pair = a.substring(i, i + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.substring(i, i + 2);
    const count = pairs.get(pair) ?? 0;
    if (count > 0) {
      pairs.set(pair, count - 1);
      overlap++;
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/**
 * Finds the current position of an annotation in `lines`.
 *
 * Strategy, most to least trustworthy:
 *  1. the remembered text is still at the remembered position;
 *  2. first and last line found elsewhere, same distance apart (nearest wins);
 *  3. first and last line found, with lines added/removed in between;
 *  4. only the first or only the last line found (if distinctive enough);
 *  5. a line similar to the first line near the old position (the line was edited);
 *  6. give up: `outdated`.
 *
 * @param lines the document, one entry per line (index 0 is line 1)
 */
export function reanchor(
  anchor: { startLine: number; endLine: number; anchorText: readonly [string, string] },
  lines: readonly string[],
  options: ReanchorOptions = {},
): ReanchorResult {
  const n = Math.max(1, lines.length);
  const norm = lines.length === 0 ? [''] : lines.map(normalizeLine);
  const [first, last] = anchor.anchorText;
  const span = Math.max(0, anchor.endLine - anchor.startLine);
  const clampedStart = clampLine(anchor.startLine, n);
  const clampedEnd = clampLine(clampedStart + span, n);
  const outdated: ReanchorResult = { startLine: clampedStart, endLine: clampedEnd, status: 'outdated' };

  // 1. Still in place.
  if (anchor.endLine <= n && norm[anchor.startLine - 1] === first && norm[anchor.endLine - 1] === last) {
    return { startLine: anchor.startLine, endLine: anchor.endLine, status: 'unchanged' };
  }
  // Nothing to compare or search with: the anchor was on blank lines, or the notes
  // file was written by hand without anchor text. Trust the line numbers.
  if (first === '' && last === '') {
    return anchor.endLine <= n ? { startLine: anchor.startLine, endLine: anchor.endLine, status: 'unchanged' } : outdated;
  }

  const distance = (line: number) => Math.abs(line - anchor.startLine);
  const nearest = (candidates: number[]): number | undefined =>
    candidates.length === 0 ? undefined : candidates.reduce((best, c) => (distance(c) < distance(best) ? c : best));

  // 2. Same shape, different place.
  const sameSpan: number[] = [];
  for (let i = 1; i + span <= n; i++) {
    if (norm[i - 1] === first && norm[i + span - 1] === last) {
      sameSpan.push(i);
    }
  }
  const exact = nearest(sameSpan);
  if (exact !== undefined) {
    return { startLine: exact, endLine: exact + span, status: 'moved' };
  }

  const firstMatches: number[] = [];
  const lastMatches: number[] = [];
  for (let i = 1; i <= n; i++) {
    if (first !== '' && norm[i - 1] === first) {
      firstMatches.push(i);
    }
    if (last !== '' && norm[i - 1] === last) {
      lastMatches.push(i);
    }
  }

  // 3. Both ends found, but the range grew or shrank in between.
  if (span > 0 && firstMatches.length > 0 && lastMatches.length > 0) {
    const maxSpanChange = Math.max(10, span);
    let best: { start: number; end: number; cost: number } | undefined;
    for (const i of firstMatches) {
      for (const j of lastMatches) {
        const spanChange = Math.abs(j - i - span);
        if (j < i || spanChange > maxSpanChange) {
          continue;
        }
        const cost = distance(i) + 2 * spanChange;
        if (!best || cost < best.cost) {
          best = { start: i, end: j, cost };
        }
      }
    }
    if (best) {
      return { startLine: best.start, endLine: best.end, status: 'moved' };
    }
  }

  if (options.exactOnly) {
    return outdated;
  }

  // 4. Only one end found.
  if (span > 0) {
    if (first.length >= MIN_DISTINCTIVE_LENGTH && firstMatches.length > 0) {
      const start = nearest(firstMatches)!;
      return { startLine: start, endLine: clampLine(start + span, n), status: 'moved' };
    }
    if (last.length >= MIN_DISTINCTIVE_LENGTH && lastMatches.length > 0) {
      const end = lastMatches.reduce((best, c) =>
        Math.abs(c - anchor.endLine) < Math.abs(best - anchor.endLine) ? c : best,
      );
      return { startLine: clampLine(end - span, n), endLine: end, status: 'moved' };
    }
  }

  // 5. The first line was edited but is still recognisable, close to where it was.
  if (first.length >= MIN_DISTINCTIVE_LENGTH) {
    let best: { line: number; score: number } | undefined;
    const from = Math.max(1, anchor.startLine - FUZZY_WINDOW);
    const to = Math.min(n, anchor.startLine + FUZZY_WINDOW);
    for (let i = from; i <= to; i++) {
      const score = similarity(first, norm[i - 1]);
      if (score < FUZZY_THRESHOLD) {
        continue;
      }
      if (!best || score > best.score || (score === best.score && distance(i) < distance(best.line))) {
        best = { line: i, score };
      }
    }
    if (best) {
      return { startLine: best.line, endLine: clampLine(best.line + span, n), status: 'moved' };
    }
  }

  return outdated;
}
