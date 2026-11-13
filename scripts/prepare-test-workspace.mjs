// Copies test/fixtures/sample-repo into temp/workspaces/<name> so tests and manual
// experiments never touch the fixture itself (and never leave this repository).
//
//   node scripts/prepare-test-workspace.mjs                 -> temp/workspaces/integration (recreated)
//   node scripts/prepare-test-workspace.mjs playground --keep -> created once, then left alone
import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const name = args.find((a) => !a.startsWith('--')) ?? 'integration';

if (!/^[a-z0-9-]+$/i.test(name)) {
  throw new Error(`Invalid workspace name: ${name}`);
}

const source = path.join(repoRoot, 'test', 'fixtures', 'sample-repo');
const workspacesDir = path.join(repoRoot, 'temp', 'workspaces');
const target = path.join(workspacesDir, name);

const exists = await stat(target).then(() => true, () => false);
if (exists && keep) {
  console.log(`Workspace already exists, keeping it: ${target}`);
} else {
  await mkdir(workspacesDir, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await cp(source, target, { recursive: true });
  console.log(`Prepared workspace: ${target}`);
}
