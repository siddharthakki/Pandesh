/** What must not stop a list: a guide that is not there, "(e.g." taken for a file, a settings file every check names. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { guideOnly, guidesNotThere, requestedInputsNotFound } from '../runtime/blockedNextStep';
import { missingInputs } from '../runtime/missingInputs';
import { needsOf } from '../runtime/itemNeeds';

const text = (r: unknown) => String((r as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? '');
const say = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const gone = (name: string) => ({ tool: 'read_file', status: 'failed', args: { filePath: name }, result: say(`File not found: ${name}`, true) });
const wrote = { tool: 'write_file', status: 'completed', args: { filePath: 'src/a.ts' }, result: say('Written.') };

describe('a guide that is not there', () => {
  const brief = 'Job 1 of 3. First read WORK_TRACKER.md and CLAUDE.md in the folder. Read BUG.md which records the fault. Repair src/a.ts and prove it with a test.';
  it('does not undo work that was done; without work, or when it is what the work is about, it counts', () => {
    expect(requestedInputsNotFound(brief, [gone('WORK_TRACKER.md'), wrote], text)).toEqual([]);
    expect(requestedInputsNotFound(brief, [gone('WORK_TRACKER.md')], text)).toEqual(['work_tracker.md']);
    expect(requestedInputsNotFound(brief, [gone('BUG.md'), wrote], text)).toEqual(['bug.md']);
    for (const r of ['First read STATUS.md and write a summary of it to short.md.', 'Update CHANGELOG.md with the last change.', 'Tell me what is in TODO.md.']) {
      const name = /[A-Z]+\.md/.exec(r)![0]; expect(requestedInputsNotFound(r, [gone(name), wrote], text), r).toEqual([name.toLowerCase()]);
    }
    // What the work is made from is never a guide, however it is asked for.
    expect(guideOnly('First read prices.md, then make the table.', 'prices.md', [wrote])).toBe(false);
  });

  it('also when the agent says itself that it was not there, and the person is told', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-')); fs.writeFileSync(path.join(ws, 'CLAUDE.md'), 'x');
    const q = { requestText: brief, reply: 'Repaired. WORK_TRACKER.md does not exist in this folder.', calls: [wrote], resultText: text, workspace: ws, listItem: true };
    expect(missingInputs(q as never)).toEqual([]);
    expect(guidesNotThere(brief, ws, [wrote])).toEqual(['WORK_TRACKER.md']);
    expect(guidesNotThere(brief, ws, [])).toEqual([]);
    fs.rmSync(ws, { recursive: true, force: true });
  });
});

describe('what one job needs from another', () => {
  const steps = (briefs: string[]) => ({ steps: briefs.map((brief, idx) => ({ idx, title: `job ${idx + 1}`, brief, doneWhen: 'npx tsc -p tsconfig.core.json --noEmit is clean', dependsOn: idx ? [idx - 1] : [] })) }) as never;
  const needs = (briefs: string[], i: number) => { const m = steps(briefs) as { steps: never[] }; const n = needsOf(m as never, m.steps[i]); return { proven: [...n.proven], claimed: [...n.claimed] }; };
  it('is no "(e.g." and no settings file that every check names', () => {
    const jobs = ['Repair the language guard (e.g. the comparison is wrong). Run npx tsc -p tsconfig.core.json --noEmit.', 'After job 1: ask the accounts together (e.g. with Promise.all). Run npx tsc -p tsconfig.core.json --noEmit.'];
    expect(needs(jobs, 1)).toEqual({ proven: [], claimed: [0] });
  });
  it('is still a file that the other one makes', () => {
    expect(needs(['Write the captions to captions.csv.', 'Build album.html from captions.csv.'], 1).proven).toEqual([0]);
  });
});
