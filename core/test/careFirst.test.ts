import { expect, it, afterEach } from 'vitest';
import { CARE_FIRST_RULE } from '../runtime/careFirst';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** Whether a model follows it is measured with real models; here: that it reaches the model on both chat prompts, always as the same text. */
it.each(['which nyc bridges are over 25m tall', 'hi', 'I lost my job, help me with my CV'])('the model is given the rule: %s', async (message) => {
  h = await createPiHarness({ script: () => ({ text: 'I am here.' }), generate: () => 'no clear word' });
  expect(JSON.stringify((await h.run(message)).modelCalls[0])).toContain('THE PERSON COMES FIRST');
}, 60_000);

it('names the lines, and says what it is not about', () => {
  for (const s of ['988', '116 123', '112', '911', 'Canada', 'depends on the country', 'call no tool', 'no figure at all', 'Distress alone is NOT this', 'no question about hurting themselves', 'without amounts']) expect(CARE_FIRST_RULE).toContain(s);
});
