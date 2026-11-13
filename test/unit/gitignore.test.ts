import * as assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { ensureGitignoreEntry, ignoresDataDir, withDataDirIgnored } from '../../src/core/gitignore';
import { makeScratchDir, removeScratchDir } from './helpers';

describe('gitignore', () => {
  it('recognises existing entries in their common spellings', () => {
    for (const line of ['.linenotes', '.linenotes/', '/.linenotes', '/.linenotes/', '**/.linenotes', '  .linenotes/  ']) {
      assert.equal(ignoresDataDir(`node_modules\n${line}\n`), true, line);
    }
  });

  it('is not fooled by comments, negations or similar names', () => {
    for (const line of ['# .linenotes/', '!.linenotes/', '.linenotes-backup/', 'docs/.linenotes.md', '']) {
      assert.equal(ignoresDataDir(`node_modules\n${line}\n`), false, line);
    }
  });

  it('appends the entry, keeping existing content', () => {
    const result = withDataDirIgnored('node_modules\ndist\n');
    assert.ok(result.startsWith('node_modules\ndist\n'));
    assert.ok(result.endsWith('.linenotes/\n'));
    assert.equal(ignoresDataDir(result), true);
  });

  it('adds a missing final newline before appending', () => {
    const result = withDataDirIgnored('node_modules');
    assert.ok(result.startsWith('node_modules\n'));
    assert.deepEqual(result.split('\n').filter((l) => l === 'node_modules.linenotes/'), []);
  });

  it('keeps Windows line endings', () => {
    const result = withDataDirIgnored('node_modules\r\ndist\r\n');
    assert.ok(result.endsWith('.linenotes/\r\n'));
    assert.equal(result.replace(/\r\n/g, '').includes('\n'), false);
  });

  it('does not add the entry twice', () => {
    const once = withDataDirIgnored('a\n');
    assert.equal(withDataDirIgnored(once), once);
  });

  describe('on disk', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await makeScratchDir('gitignore');
    });

    afterEach(async () => {
      await removeScratchDir(dir);
    });

    it('creates .gitignore when there is none', async () => {
      assert.equal(await ensureGitignoreEntry(dir), 'created');
      assert.equal(ignoresDataDir(await readFile(path.join(dir, '.gitignore'), 'utf8')), true);
    });

    it('adds to an existing .gitignore, then reports it as already ignored', async () => {
      await writeFile(path.join(dir, '.gitignore'), 'node_modules\n', 'utf8');
      assert.equal(await ensureGitignoreEntry(dir), 'added');
      const content = await readFile(path.join(dir, '.gitignore'), 'utf8');
      assert.ok(content.startsWith('node_modules\n'));
      assert.equal(await ensureGitignoreEntry(dir), 'already-ignored');
      assert.equal(await readFile(path.join(dir, '.gitignore'), 'utf8'), content);
    });
  });
});
