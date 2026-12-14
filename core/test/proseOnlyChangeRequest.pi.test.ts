/**
 * Ported to the production path from runtimeExecutor.test.ts ("M55: a prose-only reply to a Saath Kar change request is never
 * reported as completed"). On Pi the lifecycle may end 'completed' (the turn ran), but Core's judged outcome and the reply
 * must not claim the work was done.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('a prose-only reply to a change request (production path)', () => {
  it('is judged as not done, and the reply says so instead of claiming success', async () => {
    h = await createPiHarness({ files: { 'notes.txt': 'hello\n' }, script: () => ({ text: 'Done! I made a copy of notes.txt, formatted it, and organized everything.' }) });
    const t = await h.run('make a new copy of notes.txt and format, organize and refactor it');
    expect(t.toolRows.filter((r) => /write|copy|move/.test(r.toolName))).toEqual([]);
    expect(t.outcome).toMatchObject({ passed: false });
    expect(['failed', 'partial', 'blocked', 'unknown']).toContain(t.outcome.state);
    expect(t.reply).toMatch(/NOT DONE|not done|Nothing is confirmed|no tool did it/i);
    expect(h.workspaceFiles()).toEqual(['notes.txt']);
  }, 60_000);
});
