/**
 * One folder per test run for the scratch profiles, removed when the run ends.
 *
 * Every test file gets its own scratch profile (isolatedProfile.ts). Nothing removed them, and on 2027-01-01 a PC held
 * 102,486 of them in its Temp folder. A run that is killed leaves one folder behind; the next run a day later removes it.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const PREFIX = 'pandesh-test-run-';
const DAY = 24 * 60 * 60_000;

/** Removes the run folders of killed runs. A folder that is in use or cannot be read stays. */
export function removeStaleRuns(tmp: string, now = Date.now()): number {
  let removed = 0;
  for (const entry of fs.readdirSync(tmp, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
    const dir = path.join(tmp, entry.name);
    try {
      if (now - fs.statSync(dir).mtimeMs < DAY) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed++;
    } catch { /* in use: the next run tries again */ }
  }
  return removed;
}

export default function setup(): () => void {
  const tmp = os.tmpdir();
  try { removeStaleRuns(tmp); } catch { /* an unreadable Temp folder is no reason to stop the tests */ }
  const root = fs.mkdtempSync(path.join(tmp, PREFIX));
  process.env.PANDESH_TEST_RUN_ROOT = root;
  return () => {
    delete process.env.PANDESH_TEST_RUN_ROOT;
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a program a test started may still hold a file */ }
  };
}
