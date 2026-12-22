/**
 * Whole turn (2026-12-22): "follow readme.txt" needs the files next to it. Reads inside the folder the person selected
 * reach the scope judge; a read outside it still ends the question. The folder must travel from the chat to the receipt.
 */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';
import { getTurnReceipt } from '../runtime/turnReceipt';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const read = (filePath: string) => ({ tool: { name: 'read_file', args: { filePath } } });

it('reads of neighbouring files in the selected folder are candidates, not final extras', async () => {
  h = await createPiHarness({ script: sequence([read('readme.txt'), read('bills/a.txt')], { text: 'The bill is 12 euros.' }) });
  fs.mkdirSync(path.join(h.workspace, 'bills'));
  fs.writeFileSync(path.join(h.workspace, 'readme.txt'), 'The bill is in the bills folder.');
  fs.writeFileSync(path.join(h.workspace, 'bills', 'a.txt'), '12 euros');
  await h.run('Follow readme.txt and tell me what the bill is');
  const { attemptId } = h.db.get<{ attemptId: string }>('SELECT attemptId FROM attempt_receipts ORDER BY judgedAt DESC LIMIT 1')!;
  const receipt = getTurnReceipt(h.db, attemptId)!;
  expect(receipt.evidence.filesRead.map((f) => path.basename(f)).sort()).toEqual(['a.txt', 'readme.txt']);
  expect(receipt.dimensions.scope.extras).toEqual([]);
  expect(receipt.dimensions.scope.pending.map((c) => [c.kind, path.basename(c.target)])).toEqual([['read', 'a.txt']]);
  expect(receipt.state).not.toBe('OUT_OF_SCOPE');
  expect(receipt.dimensions.scope.result).toBe('not_assessed'); // no judge in this test: never "within"
}, 60_000);
