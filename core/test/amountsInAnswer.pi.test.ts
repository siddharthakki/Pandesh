import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; });

const WRONG = 'Rent is 640.00 €, power 71.50 €, streaming 9.99 €, and a service fee of 23.40 €.';
/** Reads the file, answers, and when Core asks for a correction gives the second text. */
const ask = async (answer: string, second = answer) => {
  let step = 0; const calls: string[] = [];
  h = await createPiHarness({ script: (call) => {
    step += 1; if (step === 1) return { tool: { name: 'read_file', args: { filePath: 'bills.txt' } } };
    const said = JSON.stringify(call); if (step > 2) calls.push(said);
    return { text: step === 2 ? answer : second };
  } });
  fs.writeFileSync(path.join(h.workspace, 'bills.txt'), 'Rent 640.00 EUR\nPower 71.50 EUR\nStreaming 9.99 EUR\n');
  return { reply: (await h.run('What do I pay each month? See bills.txt.')).reply, calls };
};

describe('amounts after reading a file', () => {
  it('the model takes an invented fee out itself, with the lines it had read in front of it', async () => {
    const { reply, calls } = await ask(WRONG, 'Rent is 640.00 €, power 71.50 € and streaming 9.99 €. No service fee is listed.');
    expect(reply).toContain('No service fee is listed'); expect(reply).not.toMatch(/23\.40|amounts:\*\*/);
    expect(calls).toHaveLength(1); expect(calls[0]).toMatch(/calculated that gives them: 23\.40 €/); expect(calls[0]).toContain('Streaming 9.99 EUR');
  });
  it('a correction that invents again, or loses a right amount, is not taken: the first answer stands and the amount is named', async () => {
    for (const second of [WRONG, WRONG.replace('23.40', '25.10'), 'Rent is 640.00 €. The rest of your monthly bills is not known to me, please look yourself.']) {
      const { reply, calls } = await ask(WRONG, second);
      expect(reply, second).toContain(WRONG); expect(reply, second).toMatch(/amounts:\*\* 23\.40 € is in nothing I read/); expect(calls).toHaveLength(1);
      await h?.close(); h = null;
    }
  });
  it('a right answer with its sum stays as it is and costs no second call', async () => {
    const { reply, calls } = await ask('Rent 640.00 €, power 71.50 € and streaming 9.99 €: together 721.49 € a month.');
    expect(reply).not.toMatch(/amounts:\*\*/); expect(calls).toHaveLength(0);
  });
});
