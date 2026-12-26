import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; });

const ask = async (answer: string) => {
  let read = false;
  h = await createPiHarness({ script: () => { if (read) return { text: answer }; read = true; return { tool: { name: 'read_file', args: { filePath: 'bills.txt' } } }; } });
  fs.writeFileSync(path.join(h.workspace, 'bills.txt'), 'Rent 640.00 EUR\nPower 71.50 EUR\nStreaming 9.99 EUR\n');
  return (await h.run('What do I pay each month? See bills.txt.')).reply;
};

describe('amounts after reading a file', () => {
  it('an invented fee is named under the answer', async () => {
    expect(await ask('Rent is 640.00 €, power 71.50 €, streaming 9.99 €, and a service fee of 23.40 €.')).toMatch(/amounts:\*\* 23\.40 € is in nothing I read/);
  });
  it('a right answer with its sum stays as it is', async () => {
    expect(await ask('Rent 640.00 €, power 71.50 € and streaming 9.99 €: together 721.49 € a month.')).not.toMatch(/amounts:\*\*/);
  });
});
