/** A repair is asked once for the inputs that were right before it. */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { lostLines } from '../runtime/fileChangeProof';
import { nearRightMessage, repairsMade } from '../runtime/nearRight';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });
const OLD = "// Adds.\nexport const add = (list) => list.split(',').map(Number).reduce((a, b) => a + b, 0);\n";

it('knows a small repair of a program that was there, and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'near-')); const put = (f: string, now: string, was: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), now); return new Map([[path.join(dir, f), was]]); };
  const now = OLD.replace("split(',')", "split(', ')"); const ASKED = 'Find the mistake in add.mjs and repair it';
  const [r] = repairsMade(ASKED, put('src/add.mjs', now, OLD), dir); expect(r).toEqual({ file: path.join('src', 'add.mjs'), gone: [OLD.split('\n')[1]], fresh: [now.split('\n')[1]] });
  expect(nearRightMessage([r])).toMatch(/- export const add.*\n\+ export const add[^]*six of those that gave the RIGHT answer/);
  expect(repairsMade('In der Datei ist ein Fehler, bitte beheben', put('a.py', 'x = 2\n', 'x = 1\n'), dir)).toHaveLength(1);
  for (const [request, file, a, b] of [['Add a dark mode to add.mjs', 'b.mjs', now, OLD], [ASKED, 'test/add.test.mjs', now, OLD], [ASKED, 'notes.md', 'b', 'a'], [ASKED, 'c.mjs', OLD, OLD], [ASKED, 'd.mjs', OLD.replace('Adds', 'It adds'), OLD], [ASKED, 'e.mjs', Array.from({ length: 60 }, (_, i) => `const a${i} = ${i};`).join('\n'), OLD]]) expect(repairsMade(request, put(file, a, b), dir), file).toEqual([]);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('the model hears it once, after its repair', async () => {
  const heard: string[] = []; let n = 0;
  h = await createPiHarness({ answer: 'approve', files: { 'add.mjs': OLD }, script: (call) => {
    if (!call.tools.length) return { text: 'GOOD' }; n += 1; heard.push(JSON.stringify(call.messages.at(-1)));
    return n === 1 ? { tool: { name: 'read_file', args: { filePath: 'add.mjs' } } } : n === 2 ? { tool: { name: 'write_file', args: { filePath: 'add.mjs', find: "split(',')", replace: "split(', ')" } } } : { text: 'The list is now split at a comma with a space.' };
  } });
  await h.run('There is a mistake in add.mjs, please repair it.');
  expect(heard.filter((t) => t.includes('ONE LOOK BEFORE YOU FINISH'))).toHaveLength(1); expect(heard.at(-1)).toContain('ONE LOOK BEFORE YOU FINISH');
}, 60_000);

it('a repair is not told to put the mistake back because of the name of the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'near-')); fs.writeFileSync(path.join(dir, 'add.mjs'), 'new\n'); fs.writeFileSync(path.join(dir, 'list.md'), 'new\n');
  const lost = (q: string, file: string) => lostLines(q, { watched: [{ path: path.join(dir, file), hash: 'x', text: 'an old line that is gone\n' }], workspace: dir, turnStartMs: 0, confirmed: [], named: [] } as never);
  for (const q of ['Please change nothing else in add.mjs than what is wrong', 'There is a mistake in add.mjs, please repair it.', 'Update add.mjs', 'Fix the bug in add.mjs and add a test for it', 'In add.mjs ist ein Fehler, bitte beheben und ergänze einen Test']) expect(lost(q, 'add.mjs'), q).toBeNull();
  expect(lost('Add milk to list.md', 'list.md')).toMatchObject({ lines: ['an old line that is gone'] }); expect(lost('Add the fixed costs to list.md', 'list.md')).not.toBeNull();
  fs.rmSync(dir, { recursive: true, force: true });
});
