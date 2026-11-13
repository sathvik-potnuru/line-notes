/**
 * Reading and writing the `.linenotes` folder.
 *
 * Layout (relative to the "root", i.e. the folder that contains `.linenotes`):
 *
 *   .linenotes/config.json            { "version": 1 }
 *   .linenotes/notes/<path>.json      notes for the source file at <path>
 *
 * e.g. the notes for `src/app.ts` live in `.linenotes/notes/src/app.ts.json`.
 */
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  CONFIG_FILE_NAME,
  DATA_DIR_NAME,
  FileNotes,
  isEmptyNotes,
  NOTES_DIR_NAME,
  NotesFormatError,
  parseNotesText,
  SCHEMA_VERSION,
  serializeNotes,
} from './model';

const NOTES_SUFFIX = '.json';

export function dataDir(root: string): string {
  return path.join(root, DATA_DIR_NAME);
}

export function notesDir(root: string): string {
  return path.join(root, DATA_DIR_NAME, NOTES_DIR_NAME);
}

/** Absolute path of the notes file for the source file at `relPath` (which uses `/` separators). */
export function notesPathFor(root: string, relPath: string): string {
  return path.join(notesDir(root), ...relPath.split('/')) + NOTES_SUFFIX;
}

/**
 * The reverse of {@link notesPathFor}: given the absolute path of a notes file,
 * returns the root and the relative path of the source file it describes.
 */
export function sourceForNotesPath(notesFilePath: string): { root: string; relPath: string } | undefined {
  const parts = path.resolve(notesFilePath).split(path.sep);
  const index = parts.lastIndexOf(DATA_DIR_NAME);
  if (index < 1 || parts[index + 1] !== NOTES_DIR_NAME || parts.length < index + 3) {
    return undefined;
  }
  const rel = parts.slice(index + 2).join('/');
  if (!rel.endsWith(NOTES_SUFFIX)) {
    return undefined;
  }
  return { root: parts.slice(0, index).join(path.sep), relPath: rel.slice(0, -NOTES_SUFFIX.length) };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes sure `<root>/.linenotes` exists with its config file.
 * @returns true when the folder was created by this call
 */
export async function ensureDataDir(root: string): Promise<boolean> {
  const dir = dataDir(root);
  const created = !(await pathExists(dir));
  await mkdir(notesDir(root), { recursive: true });
  const configPath = path.join(dir, CONFIG_FILE_NAME);
  if (!(await pathExists(configPath))) {
    await writeFile(configPath, JSON.stringify({ version: SCHEMA_VERSION }, null, 2) + '\n', 'utf8');
  }
  return created;
}

/** Raw text of a notes file, or undefined when it does not exist. */
export async function readNotesText(root: string, relPath: string): Promise<string | undefined> {
  try {
    return await readFile(notesPathFor(root, relPath), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw err;
  }
}

export interface LoadedNotes {
  notes: FileNotes;
  /** The exact text that was read, used to tell our own writes from external changes. */
  text: string;
}

/**
 * Loads the notes of one source file.
 * @returns undefined when there are none
 * @throws NotesFormatError when the file exists but is malformed
 */
export async function loadNotes(root: string, relPath: string): Promise<LoadedNotes | undefined> {
  const text = await readNotesText(root, relPath);
  if (text === undefined) {
    return undefined;
  }
  const notes = parseNotesText(text, relPath);
  // The location of the notes file, not its "file" field, decides which source file it belongs to.
  notes.file = relPath;
  return { notes, text };
}

async function writeFileAtomic(target: string, content: string): Promise<void> {
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await writeFile(tmp, content, 'utf8');
  // On Windows a rename can fail briefly while a virus scanner or watcher holds the target open.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        await rm(tmp, { force: true });
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

/** Removes now-empty folders between `fromDir` and the notes folder (exclusive). */
async function pruneEmptyDirs(root: string, fromDir: string): Promise<void> {
  const stop = path.resolve(notesDir(root));
  let dir = path.resolve(fromDir);
  while (dir !== stop && dir.startsWith(stop + path.sep)) {
    try {
      await rmdir(dir); // fails (and stops the loop) when the folder is not empty
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

/**
 * Writes the notes of one source file. When there is nothing left to store, the
 * notes file is deleted instead, so the folder never fills with empty files.
 *
 * @returns the text written, or undefined when the file was removed
 */
export async function saveNotes(root: string, notes: FileNotes): Promise<string | undefined> {
  const target = notesPathFor(root, notes.file);
  if (isEmptyNotes(notes)) {
    await rm(target, { force: true });
    await pruneEmptyDirs(root, path.dirname(target));
    return undefined;
  }
  await ensureDataDir(root);
  await mkdir(path.dirname(target), { recursive: true });
  const text = serializeNotes(notes);
  await writeFileAtomic(target, text);
  return text;
}

export interface ListedNotes {
  relPath: string;
  notes?: FileNotes;
  /** Set instead of `notes` when the file could not be read. */
  error?: string;
}

/** Lists the notes of every annotated file under `root`, sorted by path. */
export async function listNotes(root: string): Promise<ListedNotes[]> {
  const base = notesDir(root);
  const result: ListedNotes[] = [];

  async function walk(dir: string, relDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && entry.name.endsWith(NOTES_SUFFIX)) {
        const relPath = rel.slice(0, -NOTES_SUFFIX.length);
        try {
          const loaded = await loadNotes(root, relPath);
          if (loaded && !isEmptyNotes(loaded.notes)) {
            result.push({ relPath, notes: loaded.notes });
          }
        } catch (err) {
          result.push({ relPath, error: (err as Error).message });
        }
      }
    }
  }

  await walk(base, '');
  return result.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

async function rewriteFileField(root: string, relPath: string): Promise<void> {
  try {
    const loaded = await loadNotes(root, relPath);
    if (loaded) {
      await writeFileAtomic(notesPathFor(root, relPath), serializeNotes(loaded.notes));
    }
  } catch (err) {
    if (!(err instanceof NotesFormatError)) {
      throw err;
    }
    // A malformed file is moved as-is; it is reported when the source file is opened.
  }
}

/**
 * Moves notes along when a source file — or a whole folder — is renamed.
 * Does nothing when there are no notes for the old path.
 *
 * @returns the relative paths (new names) of the source files whose notes were moved
 */
export async function moveNotes(root: string, oldRelPath: string, newRelPath: string): Promise<string[]> {
  const moved: string[] = [];

  // A single file: notes/<old>.json -> notes/<new>.json
  const oldFile = notesPathFor(root, oldRelPath);
  if (await pathExists(oldFile)) {
    const newFile = notesPathFor(root, newRelPath);
    await mkdir(path.dirname(newFile), { recursive: true });
    await rename(oldFile, newFile);
    await rewriteFileField(root, newRelPath);
    await pruneEmptyDirs(root, path.dirname(oldFile));
    moved.push(newRelPath);
  }

  // A folder: notes/<old>/ -> notes/<new>/
  const oldDir = path.join(notesDir(root), ...oldRelPath.split('/'));
  if (await stat(oldDir).then((s) => s.isDirectory(), () => false)) {
    const newDir = path.join(notesDir(root), ...newRelPath.split('/'));
    await mkdir(path.dirname(newDir), { recursive: true });
    await rename(oldDir, newDir);
    await pruneEmptyDirs(root, path.dirname(oldDir));
    const prefix = `${newRelPath}/`;
    for (const entry of await listNotes(root)) {
      if (entry.relPath.startsWith(prefix)) {
        await rewriteFileField(root, entry.relPath);
        moved.push(entry.relPath);
      }
    }
  }
  return moved;
}
