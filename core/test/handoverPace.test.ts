/** A new round of a job with many files is told how many calls the steps before held (jobHandover.ts, PACE). */
import { afterEach, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { collectHandover, renderHandover } from '../runtime/jobHandover';
import { recordRuntimeEvent } from '../domain/runtimeEvents';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

it('names the pace when several files were made in each step, and only then', async () => {
  let n = 0;
  h = await createPiHarness({ files: {}, script: () => ((n += 1) <= 12 ? { tool: { name: 'write_file', args: { filePath: `card-${n}.md`, content: `card ${n}\n` } } } : { text: 'Twelve cards are written.' }) });
  const t = await h.run('Write twelve cards, card-1.md to card-12.md.');
  const told = () => renderHandover(collectHandover(h!.db, t.attemptId), { purpose: 'round', round: 2 });
  expect(told()).not.toContain('PACE:');
  for (let i = 0; i < 30; i += 1) recordRuntimeEvent(h.db, { domain: 'attempt', entityId: t.attemptId, eventType: 'model_call', actor: 'test', metadata: { toolCalls: i % 3 ? 8 : 1 } });
  expect(told()).toContain('PACE: the rounds before made about 8 calls in one step');
}, 60_000);
