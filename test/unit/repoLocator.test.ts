import * as assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { chooseInitRoot, findGitRoot, findNotesRoot, isInsideDataDir, toRelPath } from '../../src/core/repoLocator';
import { makeScratchDir, removeScratchDir } from './helpers';

describe('repoLocator', () => {
  let scratch: string;

  beforeEach(async () => {
    scratch = await makeScratchDir('locator');
  });

  afterEach(async () => {
    await removeScratchDir(scratch);
  });

  // NOTE: the scratch folder lives inside this repository, which may itself contain
  // a .git (and, when dog-fooding, a .linenotes) folder. Tests therefore always
  // create their own markers and only assert on paths inside the scratch folder.

  it('finds .linenotes in the starting folder', async () => {
    await mkdir(path.join(scratch, 'repo', '.linenotes'), { recursive: true });
    assert.equal(await findNotesRoot(path.join(scratch, 'repo')), path.join(scratch, 'repo'));
  });

  it('walks up through parent folders, like git does', async () => {
    await mkdir(path.join(scratch, 'repo', '.linenotes'), { recursive: true });
    await mkdir(path.join(scratch, 'repo', 'src', 'deep', 'deeper'), { recursive: true });
    assert.equal(await findNotesRoot(path.join(scratch, 'repo', 'src', 'deep', 'deeper')), path.join(scratch, 'repo'));
  });

  it('prefers the nearest .linenotes for nested repositories', async () => {
    await mkdir(path.join(scratch, 'outer', '.linenotes'), { recursive: true });
    await mkdir(path.join(scratch, 'outer', 'packages', 'inner', '.linenotes'), { recursive: true });
    await mkdir(path.join(scratch, 'outer', 'packages', 'inner', 'src'), { recursive: true });
    await mkdir(path.join(scratch, 'outer', 'packages', 'other'), { recursive: true });
    assert.equal(
      await findNotesRoot(path.join(scratch, 'outer', 'packages', 'inner', 'src')),
      path.join(scratch, 'outer', 'packages', 'inner'),
    );
    assert.equal(await findNotesRoot(path.join(scratch, 'outer', 'packages', 'other')), path.join(scratch, 'outer'));
  });

  it('ignores a plain file that happens to be called .linenotes', async () => {
    await mkdir(path.join(scratch, 'outer', '.linenotes'), { recursive: true });
    await mkdir(path.join(scratch, 'outer', 'inner'), { recursive: true });
    await writeFile(path.join(scratch, 'outer', 'inner', '.linenotes'), 'not a folder', 'utf8');
    assert.equal(await findNotesRoot(path.join(scratch, 'outer', 'inner')), path.join(scratch, 'outer'));
  });

  it('finds a git root whether .git is a folder or a file (worktree)', async () => {
    await mkdir(path.join(scratch, 'a', '.git'), { recursive: true });
    await mkdir(path.join(scratch, 'a', 'src'), { recursive: true });
    await mkdir(path.join(scratch, 'b', 'src'), { recursive: true });
    await writeFile(path.join(scratch, 'b', '.git'), 'gitdir: elsewhere', 'utf8');
    assert.equal(await findGitRoot(path.join(scratch, 'a', 'src')), path.join(scratch, 'a'));
    assert.equal(await findGitRoot(path.join(scratch, 'b', 'src')), path.join(scratch, 'b'));
  });

  it('computes relative paths with forward slashes', () => {
    const root = path.join(scratch, 'repo');
    assert.equal(toRelPath(root, path.join(root, 'src', 'deep', 'app.ts')), 'src/deep/app.ts');
    assert.equal(toRelPath(root, path.join(root, 'top.ts')), 'top.ts');
  });

  it('returns undefined for files outside the root', () => {
    const root = path.join(scratch, 'repo');
    assert.equal(toRelPath(root, path.join(scratch, 'elsewhere', 'x.ts')), undefined);
    assert.equal(toRelPath(root, path.join(scratch, 'repo-sibling', 'x.ts')), undefined);
    assert.equal(toRelPath(root, root), undefined);
  });

  it('recognises files inside a .linenotes folder', () => {
    assert.equal(isInsideDataDir(path.join(scratch, '.linenotes', 'notes', 'a.ts.json')), true);
    assert.equal(isInsideDataDir(path.join(scratch, 'src', 'linenotes.ts')), false);
    assert.equal(isInsideDataDir(path.join(scratch, 'src', '.linenotes.md')), false);
  });

  it('creates new .linenotes folders in the workspace folder when the file is inside it', async () => {
    const workspace = path.join(scratch, 'ws');
    await mkdir(path.join(workspace, 'pkg', '.git'), { recursive: true });
    const file = path.join(workspace, 'pkg', 'src', 'a.ts');
    assert.equal(await chooseInitRoot(file, workspace), workspace);
  });

  it('falls back to the git root, then to the file folder', async () => {
    await mkdir(path.join(scratch, 'repo', '.git'), { recursive: true });
    await mkdir(path.join(scratch, 'repo', 'src'), { recursive: true });
    const file = path.join(scratch, 'repo', 'src', 'a.ts');
    assert.equal(await chooseInitRoot(file), path.join(scratch, 'repo'));
    // a workspace folder that does not contain the file is ignored
    assert.equal(await chooseInitRoot(file, path.join(scratch, 'unrelated')), path.join(scratch, 'repo'));
  });
});
