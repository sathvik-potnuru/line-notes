/**
 * Finding the `.linenotes` folder that owns a file — the same way git finds `.git`:
 * start in the file's folder and walk up through the parents until one contains it.
 */
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import { DATA_DIR_NAME } from './model';

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function findUp(startDir: string, test: (dir: string) => Promise<boolean>): Promise<string | undefined> {
  let dir = path.resolve(startDir);
  for (;;) {
    if (await test(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/**
 * Returns the nearest folder, starting at `startDir` and going up, that contains
 * a `.linenotes` directory — or undefined when there is none.
 */
export function findNotesRoot(startDir: string): Promise<string | undefined> {
  return findUp(startDir, (dir) => isDirectory(path.join(dir, DATA_DIR_NAME)));
}

/** Returns the nearest folder at or above `startDir` that is the top of a git working tree. */
export function findGitRoot(startDir: string): Promise<string | undefined> {
  // `.git` is a directory in a normal clone and a file in worktrees / submodules.
  return findUp(startDir, (dir) => exists(path.join(dir, '.git')));
}

/** True when `filePath` is inside a `.linenotes` folder (such files cannot be annotated). */
export function isInsideDataDir(filePath: string): boolean {
  return path.resolve(filePath).split(/[\\/]/).includes(DATA_DIR_NAME);
}

/**
 * Path of `filePath` relative to `root`, always with `/` separators.
 * Returns undefined when the file is not inside `root`.
 */
export function toRelPath(root: string, filePath: string): string | undefined {
  const rel = path.relative(path.resolve(root), path.resolve(filePath));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return undefined;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Picks the folder in which a new `.linenotes` folder should be created for a
 * file that does not belong to one yet: the workspace folder if the file is in
 * one, otherwise the git repository root, otherwise the file's own folder.
 */
export async function chooseInitRoot(filePath: string, workspaceFolder?: string): Promise<string> {
  const dir = path.dirname(path.resolve(filePath));
  if (workspaceFolder && toRelPath(workspaceFolder, filePath) !== undefined) {
    return path.resolve(workspaceFolder);
  }
  return (await findGitRoot(dir)) ?? dir;
}
