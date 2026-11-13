/**
 * Keeping notes private: adding `.linenotes/` to a repository's `.gitignore`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { DATA_DIR_NAME } from './model';

export const GITIGNORE_ENTRY = `${DATA_DIR_NAME}/`;

/** True when the given .gitignore content already ignores the `.linenotes` folder. */
export function ignoresDataDir(content: string): boolean {
  return content.split(/\r?\n/).some((raw) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('!')) {
      return false;
    }
    const pattern = line.replace(/^\/+/, '').replace(/\/+$/, '');
    return pattern === DATA_DIR_NAME || pattern === `**/${DATA_DIR_NAME}`;
  });
}

/** Returns .gitignore content with the `.linenotes/` entry appended (unchanged if already present). */
export function withDataDirIgnored(content: string): string {
  if (ignoresDataDir(content)) {
    return content;
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const separator = content.length === 0 || content.endsWith('\n') ? '' : eol;
  const blank = content.trim().length === 0 ? '' : eol;
  return `${content}${separator}${blank}# Line Notes (private code-review notes)${eol}${GITIGNORE_ENTRY}${eol}`;
}

export type GitignoreResult = 'created' | 'added' | 'already-ignored';

/** Makes sure `<root>/.gitignore` ignores the `.linenotes` folder. */
export async function ensureGitignoreEntry(root: string): Promise<GitignoreResult> {
  const file = path.join(root, '.gitignore');
  let content: string | undefined;
  try {
    content = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  if (content === undefined) {
    await writeFile(file, withDataDirIgnored(''), 'utf8');
    return 'created';
  }
  if (ignoresDataDir(content)) {
    return 'already-ignored';
  }
  await writeFile(file, withDataDirIgnored(content), 'utf8');
  return 'added';
}
