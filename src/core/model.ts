/**
 * Data model for everything Line Notes stores about one source file.
 *
 * This module (like everything in src/core) has no dependency on the VS Code API,
 * so it can be unit-tested in plain Node.
 *
 * All line numbers are 1-based, exactly as shown in the editor gutter and as
 * written to the JSON files, so a notes file can be read by a human.
 */
import { randomBytes } from 'node:crypto';

/** Version of the on-disk format. Bump when the format changes incompatibly. */
export const SCHEMA_VERSION = 1;

/** Name of the folder that marks a "Line Notes repository" (like `.git`). */
export const DATA_DIR_NAME = '.linenotes';
/** Sub-folder of {@link DATA_DIR_NAME} holding one JSON file per annotated source file. */
export const NOTES_DIR_NAME = 'notes';
export const CONFIG_FILE_NAME = 'config.json';

export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'orange', 'purple'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];
export const DEFAULT_HIGHLIGHT_COLOR: HighlightColor = 'yellow';

export function isHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === 'string' && (HIGHLIGHT_COLORS as readonly string[]).includes(value);
}

/**
 * Where an annotation sits in the file.
 *
 * `anchorText` remembers the (whitespace-normalised) text of the first and last
 * line. When the file changes outside the editor, that text is used to find the
 * annotation's new position. See anchor.ts.
 */
export interface Anchor {
  startLine: number;
  endLine: number;
  anchorText: [first: string, last: string];
  /** True when the code this annotation pointed at can no longer be found. */
  outdated?: boolean;
}

export interface Highlight extends Anchor {
  id: string;
  color: HighlightColor;
  createdAt: string;
}

export interface CommentMessage {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  updatedAt?: string;
}

/** A comment and its replies, attached to a range of lines. */
export interface CommentThread extends Anchor {
  id: string;
  resolved: boolean;
  messages: CommentMessage[];
}

/** "I have read this file up to and including this line." */
export interface ReadMarker {
  line: number;
  lineText: string;
  updatedAt: string;
}

export interface FileNotes {
  version: number;
  /** Path of the source file relative to the folder containing `.linenotes`, with `/` separators. */
  file: string;
  read?: ReadMarker;
  highlights: Highlight[];
  comments: CommentThread[];
}

/** Thrown when a notes file exists but cannot be understood. The file is never overwritten in that case. */
export class NotesFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotesFormatError';
  }
}

export function emptyNotes(file: string): FileNotes {
  return { version: SCHEMA_VERSION, file, highlights: [], comments: [] };
}

export function isEmptyNotes(notes: FileNotes): boolean {
  return !notes.read && notes.highlights.length === 0 && notes.comments.length === 0;
}

/** Short random identifier, unique enough for annotations within one file. */
export function newId(): string {
  return randomBytes(6).toString('hex');
}

// ---------------------------------------------------------------------------
// Parsing / validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(what: string): never {
  throw new NotesFormatError(`Invalid notes file: ${what}`);
}

function lineNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(`${what} must be a whole number, 1 or greater`);
  }
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') {
    fail(`${what} must be text`);
  }
  return value;
}

function optionalText(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function parseAnchor(raw: Record<string, unknown>, what: string): Anchor {
  const startLine = lineNumber(raw.startLine, `${what}.startLine`);
  const endLine = raw.endLine === undefined ? startLine : lineNumber(raw.endLine, `${what}.endLine`);
  if (endLine < startLine) {
    fail(`${what}.endLine is before startLine`);
  }
  let anchorText: [string, string] = ['', ''];
  if (Array.isArray(raw.anchorText) && raw.anchorText.length === 2) {
    anchorText = [optionalText(raw.anchorText[0], ''), optionalText(raw.anchorText[1], '')];
  }
  const anchor: Anchor = { startLine, endLine, anchorText };
  if (raw.outdated === true) {
    anchor.outdated = true;
  }
  return anchor;
}

function parseHighlight(raw: unknown, index: number): Highlight {
  const what = `highlights[${index}]`;
  if (!isRecord(raw)) {
    fail(`${what} must be an object`);
  }
  return {
    ...parseAnchor(raw, what),
    id: optionalText(raw.id, '') || newId(),
    // An unknown colour (e.g. from a newer version) falls back to the default instead of failing.
    color: isHighlightColor(raw.color) ? raw.color : DEFAULT_HIGHLIGHT_COLOR,
    createdAt: optionalText(raw.createdAt, ''),
  };
}

function parseMessage(raw: unknown, what: string): CommentMessage {
  if (!isRecord(raw)) {
    fail(`${what} must be an object`);
  }
  const message: CommentMessage = {
    id: optionalText(raw.id, '') || newId(),
    author: optionalText(raw.author, 'unknown'),
    body: text(raw.body, `${what}.body`),
    createdAt: optionalText(raw.createdAt, ''),
  };
  if (typeof raw.updatedAt === 'string') {
    message.updatedAt = raw.updatedAt;
  }
  return message;
}

function parseThread(raw: unknown, index: number): CommentThread {
  const what = `comments[${index}]`;
  if (!isRecord(raw)) {
    fail(`${what} must be an object`);
  }
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    fail(`${what}.messages must contain at least one message`);
  }
  return {
    ...parseAnchor(raw, what),
    id: optionalText(raw.id, '') || newId(),
    resolved: raw.resolved === true,
    messages: raw.messages.map((m, i) => parseMessage(m, `${what}.messages[${i}]`)),
  };
}

/**
 * Turns parsed JSON into a {@link FileNotes}, checking that it is well formed.
 *
 * @param raw     the result of `JSON.parse`
 * @param file    relative path to use when the JSON does not carry one
 * @throws NotesFormatError when the data is malformed or written by a newer version
 */
export function parseNotes(raw: unknown, file: string): FileNotes {
  if (!isRecord(raw)) {
    fail('the top level must be an object');
  }
  const version = raw.version === undefined ? SCHEMA_VERSION : raw.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    fail('"version" must be a positive whole number');
  }
  if (version > SCHEMA_VERSION) {
    throw new NotesFormatError(
      `This notes file was written by a newer version of Line Notes (format ${version}; this version understands ${SCHEMA_VERSION}). Please update the extension.`,
    );
  }
  const notes = emptyNotes(file);
  if (raw.highlights !== undefined) {
    if (!Array.isArray(raw.highlights)) {
      fail('"highlights" must be a list');
    }
    notes.highlights = raw.highlights.map(parseHighlight);
  }
  if (raw.comments !== undefined) {
    if (!Array.isArray(raw.comments)) {
      fail('"comments" must be a list');
    }
    notes.comments = raw.comments.map(parseThread);
  }
  if (raw.read !== undefined && raw.read !== null) {
    if (!isRecord(raw.read)) {
      fail('"read" must be an object');
    }
    notes.read = {
      line: lineNumber(raw.read.line, 'read.line'),
      lineText: optionalText(raw.read.lineText, ''),
      updatedAt: optionalText(raw.read.updatedAt, ''),
    };
  }
  return notes;
}

/** Parses the text of a notes file. */
export function parseNotesText(textContent: string, file: string): FileNotes {
  let raw: unknown;
  try {
    raw = JSON.parse(textContent);
  } catch (err) {
    throw new NotesFormatError(`Notes file is not valid JSON: ${(err as Error).message}`);
  }
  return parseNotes(raw, file);
}

function anchorFields(a: Anchor): Record<string, unknown> {
  const out: Record<string, unknown> = {
    startLine: a.startLine,
    endLine: a.endLine,
    anchorText: [a.anchorText[0], a.anchorText[1]],
  };
  if (a.outdated) {
    out.outdated = true;
  }
  return out;
}

/**
 * Serialises notes to the exact text written to disk: stable key order, sorted
 * by line, two-space indentation and a trailing newline — so that git diffs of
 * shared notes stay small and predictable.
 */
export function serializeNotes(notes: FileNotes): string {
  const byLine = <T extends Anchor>(a: T, b: T) => a.startLine - b.startLine || a.endLine - b.endLine;
  const out: Record<string, unknown> = { version: SCHEMA_VERSION, file: notes.file };
  if (notes.read) {
    out.read = { line: notes.read.line, lineText: notes.read.lineText, updatedAt: notes.read.updatedAt };
  }
  out.highlights = [...notes.highlights].sort(byLine).map((h) => ({
    id: h.id,
    ...anchorFields(h),
    color: h.color,
    createdAt: h.createdAt,
  }));
  out.comments = [...notes.comments].sort(byLine).map((c) => ({
    id: c.id,
    ...anchorFields(c),
    resolved: c.resolved,
    messages: c.messages.map((m) => ({
      id: m.id,
      author: m.author,
      body: m.body,
      createdAt: m.createdAt,
      ...(m.updatedAt ? { updatedAt: m.updatedAt } : {}),
    })),
  }));
  return JSON.stringify(out, null, 2) + '\n';
}
