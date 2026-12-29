/** An answer the model wrote to its end is not thrown away for its last character; a fragment still is replaced by one from the tool results. */
import { afterEach, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });
const turn = async (answer: string) => {
  let asked = 0;
  h = await createPiHarness({ files: { 'photos/beach.jpg': 'x', 'photos/lake.jpg': 'y' }, script: (call) => {
    if (JSON.stringify(call.messages).includes('using only these results')) { asked += 1; return { text: 'The tools returned two files in the folder photos.' }; }
    if (!call.tools.length) return { text: 'GOOD' };
    return JSON.stringify(call.messages).includes('beach.jpg\\') ? { text: answer } : { tool: { name: 'list_directory', args: { dirPath: 'photos' } } };
  } });
  const t = await h.run('Can you sort out the thing with the photos?'); return { t, asked };
};
const WHOLE = 'There are two pictures in your folder photos, beach and lake. They are different pictures, so there is no copy that could go. I can put them into folders by the month in which they were taken, or give them names that say what is in them. Nothing has been changed until now. Just tell me which of the two you would like, by month or by name:';

it('a whole answer that ends on a colon is shown as it was written', async () => {
  const { t, asked } = await turn(WHOLE); expect(t.reply).toContain('by month or by name'); expect(t.reply).not.toContain('The tools returned'); expect(asked).toBe(0);
}, 60_000);
it('a fragment is not', async () => { const { t } = await turn('Based on'); expect(t.reply).toContain('two files in the folder photos'); }, 60_000);
