/**
 * Launches a real VS Code with the extension loaded and runs test/integration/*.test.ts inside it.
 *
 * Everything this needs is kept under temp/ in this repository:
 *   temp/vscode-test/             the downloaded VS Code build, its user-data and extensions dirs
 *   temp/workspaces/integration/  the folder VS Code opens (a copy of test/fixtures/sample-repo)
 */
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  // Compiled location: <repo>/temp/out/test/runIntegration.js
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const cachePath = path.join(repoRoot, 'temp', 'vscode-test');
  const workspace = path.join(repoRoot, 'temp', 'workspaces', 'integration');

  await runTests({
    cachePath,
    extensionDevelopmentPath: repoRoot,
    extensionTestsPath: path.join(__dirname, 'integration', 'index.js'),
    launchArgs: [
      workspace,
      '--user-data-dir',
      path.join(cachePath, 'user-data'),
      '--extensions-dir',
      path.join(cachePath, 'extensions'),
      '--disable-extensions',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
    ],
  });
}

main().catch((err) => {
  console.error('Integration tests failed:', err);
  process.exit(1);
});
