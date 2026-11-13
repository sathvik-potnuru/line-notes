// Builds the installable .vsix into temp/ (never into the repository root).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const outDir = path.join(repoRoot, 'temp');
const outFile = path.join(outDir, `${pkg.name}-${pkg.version}.vsix`);

mkdirSync(outDir, { recursive: true });

const vsce = path.join(repoRoot, 'node_modules', '@vscode', 'vsce', 'vsce');
execFileSync(
  process.execPath,
  [
    vsce,
    'package',
    '--no-dependencies', // the extension is bundled into dist/extension.js
    '--allow-missing-repository',
    // README pictures are shipped inside the package (docs/images) and referenced relatively;
    // without a public repository there is nothing to rewrite the links to.
    '--no-rewrite-relative-links',
    '--out',
    outFile,
  ],
  { cwd: repoRoot, stdio: 'inherit' },
);

console.log(`\nPackaged: ${outFile}`);
