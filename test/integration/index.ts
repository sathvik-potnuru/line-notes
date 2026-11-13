/** Entry point loaded by VS Code's extension host: runs every *.test.js next to this file with Mocha. */
import { readdirSync } from 'node:fs';
import * as path from 'node:path';
import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'bdd', color: true, timeout: 30_000 });
  // Run a subset while debugging:  $env:LINENOTES_TEST_GREP = "renamed"; npm run test:integration
  if (process.env.LINENOTES_TEST_GREP) {
    mocha.grep(process.env.LINENOTES_TEST_GREP);
  }
  for (const file of readdirSync(__dirname).sort()) {
    if (file.endsWith('.test.js')) {
      mocha.addFile(path.join(__dirname, file));
    }
  }
  return new Promise((resolve, reject) => {
    try {
      mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} integration test(s) failed`)) : resolve()));
    } catch (err) {
      reject(err);
    }
  });
}
