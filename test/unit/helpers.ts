import { mkdir, rm } from 'node:fs/promises';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Scratch directories for unit tests are created inside this repository's
 * temp/ folder (never in the system temp directory).
 */
const SCRATCH_ROOT = path.join(process.cwd(), 'temp', 'unit');

export async function makeScratchDir(label: string): Promise<string> {
  const dir = path.join(SCRATCH_ROOT, `${label}-${randomBytes(4).toString('hex')}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function removeScratchDir(dir: string): Promise<void> {
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(SCRATCH_ROOT + path.sep)) {
    throw new Error(`Refusing to delete outside the scratch area: ${resolved}`);
  }
  await rm(resolved, { recursive: true, force: true });
}
