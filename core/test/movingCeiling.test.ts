import * as fs from 'node:fs'; import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
const engine = () => import('../runtime/piAgentEngine'); // after the harness has set the address of its model
import { createPiHarness } from './support/piHarness';

let h: Awaited<ReturnType<typeof createPiHarness>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('the limit of one turn', () => {
  it('a long order that keeps making new files is worked through to its end', async () => {
    let n = 0; const files = 66;
    h = await createPiHarness({ files: { 'list.txt': 'one file for each number' }, script: () => (n < files ? { tool: { name: 'write_file', args: { filePath: `part-${++n}.txt`, content: `This is part ${n}.` } } } : { text: `All ${files} parts are written.` }), turnTimeoutMs: 100_000 } as never);
    h.answer = 'approve';
    const t = await h.run(`Write ${files} files, part-1.txt to part-${files}.txt, each with one sentence that names its number.`);
    const kinds = t.events.map((e) => e.eventType);
    expect(kinds).toContain('step_ceiling_moved'); expect(kinds).not.toContain('step_ceiling_reached');
    expect(files).toBeGreaterThan((await engine()).PI_MAX_MODEL_CALLS_PER_TURN);
    expect(fs.existsSync(path.join(h.workspace, `part-${files}.txt`))).toBe(true);
    expect(t.reply).not.toMatch(/reached the limit/);
  }, 120_000);

  it('moves on only for new results, never past its end', async () => {
    const { movedCeilings, STEPS_GO_ON_AFTER_RESULTS } = await engine();
    const at = { modelCalls: 38, toolCalls: 80 };
    expect(movedCeilings({ modelCalls: 60, toolCalls: 80 }, at, 12)).toEqual({ modelCalls: 120, toolCalls: 160 });
    expect(movedCeilings({ modelCalls: 60, toolCalls: 80 }, at, STEPS_GO_ON_AFTER_RESULTS - 1)).toBeNull();
    expect(movedCeilings({ modelCalls: 120, toolCalls: 160 }, { modelCalls: 120, toolCalls: 130 }, 50)).toBeNull();
    expect(movedCeilings({ modelCalls: 120, toolCalls: 400 }, { modelCalls: 120, toolCalls: 90 }, 50)).toBeNull(); // an Auto folder: its next round goes on
  });
});
