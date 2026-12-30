import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as path from 'node:path';
import { rewordedInRewrite, rewordedText } from '../runtime/lostInRewrite';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });
const LINES = Array.from({ length: 30 }, (_, i) => `export const rule${i} = 'the text of rule number ${i} stays as it is';`);
const FILE = [...LINES, `export const why = 'It can create and change files and run commands there';`].join('\n') + '\n';
const NEW = `${FILE.replace(' and run commands there', ' there')}export const added = 'a new rule';\n`;

it('names a line that reads differently after a whole rewrite, and nothing when only something was added or most of it is new', () => {
  expect(rewordedInRewrite(FILE, NEW)).toEqual([{ was: `export const why = 'It can create and change files and run commands there';`, now: `export const why = 'It can create and change files there';` }]);
  expect(rewordedInRewrite(FILE, `${FILE}export const added = 1;\n`)).toEqual([]); expect(rewordedInRewrite(FILE, LINES.map((l) => l.replace('stays', 'goes')).join('\n'))).toEqual([]); expect(rewordedInRewrite('a b c d\n', 'a b c e\n')).toEqual([]);
  expect(rewordedText([])).toBe(''); const long = `x ${'word '.repeat(120)}`; const t = rewordedText([{ was: `${long}and run commands ${long}`, now: `${long}${long}` }]); expect(t).toContain('and run commands'); expect(t.length).toBeLessThan(1_100);
});
it('the model hears it with the result of the write, and puts the line back', async () => {
  let told = ''; let n = 0;
  h = await createPiHarness({ answer: 'approve', files: { 'rules.ts': FILE }, script: (call) => {
    if (!call.tools.length) return { text: 'GOOD' }; n += 1; const last = JSON.stringify(call.messages.at(-1));
    if (n === 1) return { tool: { name: 'read_file', args: { filePath: 'rules.ts' } } };
    if (n === 2) return { tool: { name: 'write_file', args: { filePath: 'rules.ts', content: NEW } } };
    if (n === 3) { told = last; return { tool: { name: 'write_file', args: { filePath: 'rules.ts', find: 'change files there', replace: 'change files and run commands there' } } }; }
    return { text: 'The new rule is in rules.ts.' };
  } });
  await h.run('Add a constant named added with the text a new rule to rules.ts.');
  expect(told).toContain('LOOK AT THIS'); expect(told).toContain('and run commands there'); const now = fs.readFileSync(path.join(h.workspace, 'rules.ts'), 'utf8'); expect(now).toContain('and run commands there'); expect(now).toContain('added');
}, 60_000);

describe('a line that went without one like it', () => {
  const FILE = [...LINES, `['Search for libraries that read bank statements', 'find-code'],`, `['Is the rent of my landlord too high?', 'guide'],`].join('\n');
  const NEW = FILE.replace('libraries that read bank statements', 'repositories with trading robots').replace('of my landlord', 'of the landlord');
  it('is named as gone, next to the ones that read differently', () => {
    const pairs = rewordedInRewrite(FILE, NEW, 'Add a test for midnight.');
    expect(pairs).toHaveLength(2); expect(pairs[0].now).toContain('of the landlord'); expect(pairs[1]).toEqual({ was: "['Search for libraries that read bank statements', 'find-code'],", now: '' });
    expect(rewordedText(pairs)).toMatch(/2 lines that were there before now read differently or are gone:[\s\S]*- gone: \['Search for libraries/);
  });
  it('not when the person wants lines to go', () => { expect(rewordedInRewrite(FILE, NEW, 'Remove the question about libraries.')).toHaveLength(1); });
});
