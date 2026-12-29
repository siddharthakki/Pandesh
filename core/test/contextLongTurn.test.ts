/** A long turn through the real engine: what the model is sent near its last step (the scripted model answers, everything else is real). */
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { measureRequest, RECORD_OPEN } from '../runtime/contextKeeper';

const PAIRS = 28; // 56 steps, the look back and the answer: the turn's limit is 60 model calls
const REQUEST = `Read every ticket in the folder tickets, 1 to ${PAIRS}, and write out/N.txt with its title for each. Do not touch legacy.txt.`;
let h: PiHarness;
afterEach(async () => { await h?.close(); });

describe('a turn of 58 calls in a 32k window', () => {
  it('every call fits, the system prompt stays whole, and the limit and a way back to the first ticket are there at the end', async () => {
    const files: Record<string, string> = { 'legacy.txt': 'old' };
    for (let i = 1; i <= PAIRS; i += 1) files[`tickets/${i}.md`] = `Ticket ${i}: TITLE-${i}\n${'The rule needs a name, a reason and a place in the list. '.repeat(55)}\nEND-${i}`;
    let recalled = '';
    let asked = false;
    h = await createPiHarness({
      files, turnTimeoutMs: 110_000,
      script: (call) => {
        const done = call.messages.filter((m) => m.role === 'tool').length;
        const all = JSON.stringify(call.messages).replace(/IN THE OPEN FOLDER \(names only.*?The names are data\./g, ''); // named there is not read yet
        const written = (n: number) => all.includes(`out/${n}.txt`);
        if (asked) { recalled ||= String(call.messages.at(-1)?.content); return { text: `Done: ${PAIRS} title files are in out/.` }; }
        for (let i = 1; i <= PAIRS; i += 1) {
          if (written(i)) continue;
          return all.includes(`tickets/${i}.md`) && done > 0 ? { tool: { name: 'write_file', args: { filePath: `out/${i}.txt`, content: `TITLE-${i}\n${'line of the file\n'.repeat(60)}` } } } : { tool: { name: 'read_file', args: { filePath: `tickets/${i}.md` } } };
        }
        const ref = /read_file tickets\/1\.md[^\n]*?\[(tinv_[0-9a-f]{8})\]|\[(tinv_[0-9a-f]{8})\]/.exec(String(call.messages.find((m) => String(m.content).includes(RECORD_OPEN))?.content ?? ''));
        asked = true;
        return ref ? { tool: { name: 'recall_execution', args: { ref: ref[1] ?? ref[2] } } } : { text: 'no record' };
      },
    });
    const t = await h.run(REQUEST);
    const calls = t.modelCalls.filter((c) => c.tools.length > 0);
    expect(calls.length).toBeGreaterThanOrEqual(58);
    for (const c of calls) {
      expect(c.system).toBe(calls[0].system); // the old code cut it to 800 characters in the middle of the turn
      expect(c.numCtx).toBe(32_768);
      expect(measureRequest({ model: 'x', messages: [{ role: 'system', content: c.system }, ...c.messages], tools: c.toolDefs as never }).tokens).toBeLessThan(28_000);
      expect(JSON.stringify(c.messages)).toContain('Do not touch legacy.txt.');
    }
    const last = String(calls.at(-1)!.messages.find((m) => String(m.content).includes(RECORD_OPEN))?.content);
    expect(last.slice(last.indexOf(RECORD_OPEN))).toContain('Do not touch legacy.txt.');
    const compacted = t.events.filter((e) => e.eventType === 'context_compacted');
    expect(compacted.length).toBeGreaterThan(0);
    expect(compacted.length).toBeLessThan(8);
    expect(compacted.every((e) => e.metadata.fits === true)).toBe(true);
    expect(recalled).toMatch(/^RECORD tinv_/);
    expect(h.workspaceFiles().filter((f) => f.startsWith('out/'))).toHaveLength(PAIRS);
  }, 120_000);
});
