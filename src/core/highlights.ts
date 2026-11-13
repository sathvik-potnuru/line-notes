/**
 * Pure operations on the list of highlights of one file.
 *
 * Highlights behave like a highlighter pen in Word / Google Docs: a line has at
 * most one colour, highlighting over an existing highlight replaces it, and
 * "un-highlighting" the middle of a block splits it in two.
 */
import { Highlight, HighlightColor } from './model';

/** Things the operations need from the outside world (injected so tests are deterministic). */
export interface HighlightContext {
  /** Normalised text of the first and last line of a range, for anchoring. */
  anchorText(startLine: number, endLine: number): [string, string];
  now(): string;
  newId(): string;
}

/** True when every line from `startLine` to `endLine` is covered by some highlight. */
export function isFullyHighlighted(highlights: readonly Highlight[], startLine: number, endLine: number): boolean {
  for (let line = startLine; line <= endLine; line++) {
    if (!highlights.some((h) => h.startLine <= line && line <= h.endLine)) {
      return false;
    }
  }
  return true;
}

/** The highlight covering `line`, if any. */
export function highlightAt(highlights: readonly Highlight[], line: number): Highlight | undefined {
  return highlights.find((h) => h.startLine <= line && line <= h.endLine);
}

/**
 * Removes the lines `startLine..endLine` from all highlights, shrinking or
 * splitting the ones that only partly overlap. Returns a new list.
 */
export function carveHighlights(
  highlights: readonly Highlight[],
  startLine: number,
  endLine: number,
  ctx: HighlightContext,
): Highlight[] {
  const result: Highlight[] = [];
  for (const h of highlights) {
    if (h.endLine < startLine || h.startLine > endLine) {
      result.push(h);
      continue;
    }
    // Part above the carved lines keeps the original id.
    if (h.startLine < startLine) {
      const end = startLine - 1;
      result.push({ ...h, endLine: end, anchorText: ctx.anchorText(h.startLine, end), outdated: undefined });
    }
    // Part below the carved lines.
    if (h.endLine > endLine) {
      const start = endLine + 1;
      result.push({
        ...h,
        id: h.startLine < startLine ? ctx.newId() : h.id,
        startLine: start,
        anchorText: ctx.anchorText(start, h.endLine),
        outdated: undefined,
      });
    }
  }
  return result.map(stripUndefinedOutdated);
}

/**
 * Highlights `startLine..endLine` in `color`, replacing whatever highlight was
 * there, and merging with directly adjacent highlights of the same colour.
 * Returns a new list.
 */
export function addHighlight(
  highlights: readonly Highlight[],
  startLine: number,
  endLine: number,
  color: HighlightColor,
  ctx: HighlightContext,
): Highlight[] {
  const rest = carveHighlights(highlights, startLine, endLine, ctx);
  let merged: Highlight = {
    id: ctx.newId(),
    startLine,
    endLine,
    anchorText: ctx.anchorText(startLine, endLine),
    color,
    createdAt: ctx.now(),
  };
  const result: Highlight[] = [];
  for (const h of rest) {
    const touches = h.color === color && !h.outdated && (h.endLine + 1 === merged.startLine || merged.endLine + 1 === h.startLine);
    if (!touches) {
      result.push(h);
      continue;
    }
    const start = Math.min(h.startLine, merged.startLine);
    const end = Math.max(h.endLine, merged.endLine);
    merged = {
      ...merged,
      // Keep the identity and age of the older highlight being extended.
      id: h.id,
      createdAt: h.createdAt || merged.createdAt,
      startLine: start,
      endLine: end,
      anchorText: ctx.anchorText(start, end),
    };
  }
  result.push(merged);
  return result.sort((a, b) => a.startLine - b.startLine);
}

function stripUndefinedOutdated(h: Highlight): Highlight {
  if ('outdated' in h && h.outdated === undefined) {
    const { outdated: _outdated, ...rest } = h;
    return rest;
  }
  return h;
}
