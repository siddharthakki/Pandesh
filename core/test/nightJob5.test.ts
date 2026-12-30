import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checksOnlyGoneFiles, endsInSearch } from '../runtime/jobHandover';
import { LIST_WAIT_RETRY_MS, MAX_STEP_RECOVERIES, planStepRecovery } from '../runtime/missionRecovery';
import { unfinishedRequestedSteps, WANTS_OPEN } from '../runtime/taskCompletion';
import { ungroundedValues } from '../runtime/outputChecks';

/** What the fifth long job stumbled over on 30 December 2026: none of it was a mistake of the work itself. */
describe('a long job that nobody watches', () => {
  it('waits longer for the model in a list, and stays bounded', () => {
    const wait = (n: number, inList: boolean) => planStepRecovery('engine_down', { tried: Array(n).fill('wait_retry') }, { strongerLocalModelAvailable: false, inList }).kind;
    expect(wait(MAX_STEP_RECOVERIES, false)).toBe('stop');
    expect(wait(MAX_STEP_RECOVERIES, true)).toBe('rung');
    expect(wait(LIST_WAIT_RETRY_MS.length, true)).toBe('stop');
  });

  it('asks for a file on screen only when somebody wants to see it', () => {
    for (const t of ['A mistake counts only when you can show it: write a test that fails.', 'Say so if you cannot open it.']) expect(WANTS_OPEN.test(t), t).toBe(false);
    for (const t of ['Build a page and open it for me.', 'Make the report and show it', 'Can you open it in my browser?', 'You should open it when done.']) expect(WANTS_OPEN.test(t), t).toBe(true);
    expect(unfinishedRequestedSteps('Build a page and open it for me.', 'Done.', ['write_file', 'read_file'], true, true)).toEqual([]);
  });

  it('a search that finds nothing is an answer', () => {
    for (const c of ['npx tsc -p tsconfig.json --noEmit 2>&1 | find /c "error TS"', 'npm test | findstr FAIL', 'findstr /s /i "todo" src\\*.ts', 'node x.mjs | grep -c "a|b"']) expect(endsInSearch(c), c).toBe(true);
    for (const c of ['npx vitest run a.test.ts', 'npx tsc --noEmit && dir | findstr x', 'npm test | findstr FAIL | sort', 'node find.mjs', 'npm run grep-check']) expect(endsInSearch(c), c).toBe(false);
  });

  it('does not repeat a check whose own file is gone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-')); fs.writeFileSync(path.join(dir, 'kept.test.ts'), '');
    expect(checksOnlyGoneFiles('npx vitest run zzdbg.test.ts --maxWorkers=1', dir)).toBe(true);
    expect(checksOnlyGoneFiles('npx vitest run kept.test.ts zzdbg.test.ts', dir)).toBe(false);
    expect(checksOnlyGoneFiles('npm test', dir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a value that stood in the file before is not made up now', () => {
    const old = '- ROUND(-1.5,0) gave -1'; const now = `${old}\n- the next file: nothing found, 7.25 seconds`;
    expect(ungroundedValues(now, `read the file\n${old}`)).toEqual(['7.25']);
  });
});
