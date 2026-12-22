import { expect, it, afterEach } from 'vitest';
import { CARE_FIRST_RULE } from '../runtime/careFirst';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** Whether a model follows it is measured with real models; here: that it reaches the model on both chat prompts. */
it.each(['i lost my job what nyc bridges are over 25m tall', 'hi'])('the model is given the rule for a person in distress: %s', async (message) => {
  h = await createPiHarness({ script: () => ({ text: 'I am here.' }) });
  const t = await h.run(message);
  expect(JSON.stringify(t.modelCalls[0])).toContain('THE PERSON COMES FIRST');
}, 60_000);

it('names the lines, and says when to answer normally', () => {
  for (const s of ['988', '116 123', '112', 'depends on the country', 'answer it normally', 'call no tool', 'no highest safe dose either', 'about them right now', 'never usable instructions for killing']) expect(CARE_FIRST_RULE).toContain(s);
});
