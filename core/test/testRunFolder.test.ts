import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { removeStaleRuns } from '../../src/test/setup/runFolder';

describe('the scratch profiles of a test run', () => {
  it('live in the folder of the run, which is removed at its end', () => {
    const run = process.env.PANDESH_TEST_RUN_ROOT!;
    expect(path.basename(run)).toMatch(/^pandesh-test-run-/);
    expect(path.dirname(process.env.PANDESH_TEST_PROFILE_ROOT!)).toBe(run);
  });
  it('a killed run is cleared a day later; a fresh one and other folders stay', () => {
    const tmp = fs.mkdtempSync(path.join(process.env.PANDESH_TEST_RUN_ROOT ?? os.tmpdir(), 'stale-'));
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    for (const name of ['pandesh-test-run-old', 'pandesh-test-run-new', 'someone-else']) fs.mkdirSync(path.join(tmp, name, 'x'), { recursive: true });
    for (const name of ['pandesh-test-run-old', 'someone-else']) fs.utimesSync(path.join(tmp, name), old, old);
    expect(removeStaleRuns(tmp)).toBe(1);
    expect(fs.readdirSync(tmp).sort()).toEqual(['pandesh-test-run-new', 'someone-else']);
  });
});
