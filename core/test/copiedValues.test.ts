/** A value the request says is in a file, written into the new code as a number (copiedValues.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bareCode, copiedValues, saysNothing, settingsIn } from '../runtime/copiedValues';
import { createPiHarness, type PiHarness } from './support/piHarness';

let root = ''; let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; if (root) fs.rmSync(root, { recursive: true, force: true }); root = ''; });
const SETTINGS = '{ "name": "Boats", "crew": 5, "limit": 5000, "tax": { "local": 0.077 }, "maxWeight": 1375 }';
const ORDER = 'Add the tax to the total. The tax is in settings.json.';
/** Writes the files; every file but the settings counts as new in this turn. */
function look(files: Record<string, string>, request = ORDER, old: string[] = []) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-copied-'));
  const all = { 'settings.json': SETTINGS, ...files };
  for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); }
  return copiedValues(root, request, Object.entries(files).map(([f, text]) => ({ file: path.join(root, f), diff: text.split('\n').filter((l) => !old.includes(l)).map((l) => `+${l}`).join('\n') })));
}

describe('found', () => {
  it.each([
    ['src/sum.mjs', 'export const total = (n) => n * (1 + 0.077);', ORDER],
    ['sum.py', 'def total(n):\n    return n * 1 + n * 0.077', 'Add the tax to the total, read it from settings.json.'],
    ['sum.ts', 'const heavy = (kg: number) => kg > 1375;', 'Mark heavy boats. The limit for the weight is in the file settings.json.'],
    ['sum.js', 'const tax = 0.077;', 'Rechne die Steuer dazu. Der Satz steht in der settings.json.'],
    ['sum.js', 'const t = `${n * 0.077} CHF`;', 'Rechne die Steuer dazu, nimm den Satz aus settings.json.'],
  ])('%s: %s', (file, text, request) => { const r = look({ [file]: text }, request); expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ file, source: 'settings.json' }); });
  it('with the line and the name of the setting', () => { expect(look({ 'a.mjs': '// sum\nconst x = 1;\nconst tax = 0.077;' })).toEqual([{ file: 'a.mjs', line: 3, value: '0.077', key: 'local', source: 'settings.json' }]); });
});

describe('quiet', () => {
  it.each([
    ['read from the file', { 'a.mjs': 'const tax = settings.tax.local;' }], ['in a comment', { 'a.mjs': 'const tax = s.tax; // 0.077 today\n/* 100 * 0.077\n = 7.70 */' }], ['in a Python comment', { 'a.py': 'tax = s["tax"]  # 0.077' }],
    ['in quoted text', { 'a.mjs': "console.log('for example 0.077');" }], ['in a test', { 'test/a.mjs': 'const s = { tax: 0.077 };' }], ['in a test beside the code', { 'src/a.test.ts': 'expect(tax()).toBe(0.077);' }],
    ['in data', { 'other.json': '{ "tax": 0.077 }', 'README.md': 'The tax is 0.077.' }], ['as the value when nothing is there', { 'a.mjs': 'const tax = s.tax?.local ?? 0.077;' }], ['a number that is everywhere', { 'a.mjs': 'const crew = 5; const max = 5000;' }],
    ['a longer number', { 'a.mjs': 'const x = 10.0775; const y = 0.0771; const v = "1.0.077";' }], ['the script of a page', { 'a.js': "document.title = 'x'; const tax = 0.077;" }],
  ] as Array<[string, Record<string, string>]>)('%s', (_, files) => expect(look(files)).toEqual([]));
  it('a line that was there before', () => expect(look({ 'a.mjs': 'const tax = 0.077;\nconst b = 2;' }, ORDER, ['const tax = 0.077;'])).toEqual([]));
  it('the person gave the number, or no place for it', () => {
    expect(look({ 'a.mjs': 'const tax = 0.077;' }, 'Use 0.077 as the tax, as in settings.json.')).toEqual([]);
    expect(look({ 'a.mjs': 'const tax = 0.077;' }, 'Add a tax of 7.7 percent.')).toEqual([]);
  });
  it('the file with the value was made in this turn', () => expect(look({ 'settings.json': SETTINGS, 'a.mjs': 'const tax = 0.077;' })).toEqual([]));
  it('rows of a table are no settings', () => expect(settingsIn('[{ "price": 12.35 }, { "price": 9.85 }]')).toEqual([]));
  it('a commented-out line is no setting', () => {
    expect(settingsIn('# tax = 0.077\n; limit = 1375\n! old = 5\nmaxWeight = 1375')).toEqual([{ key: 'maxWeight', value: '1375' }]);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-copied-'));
    fs.writeFileSync(path.join(root, 'settings.ini'), '# tax = 0.077\nmaxWeight = 1375\n');
    fs.writeFileSync(path.join(root, 'sum.mjs'), 'const tax = 0.077;\n');
    const r = copiedValues(root, 'Add the tax to the total. The tax is in settings.ini.', [{ file: path.join(root, 'sum.mjs'), diff: '+const tax = 0.077;' }]);
    expect(r).toEqual([]);
  });
  it.each(['0', '1', '0.5', '0.25', '0.1', '0.01', '12', '60', '1000', '1024', '255', '2026'])('%s says nothing', (n) => expect(saysNothing(n)).toBe(true));
  it('lines stay where they are when comments go', () => expect(bareCode('a /* b\nc */ d\n"http://x" e', 'a.js').split('\n')).toHaveLength(3));
});

describe('in a turn', () => {
  const start = (second: string) => createPiHarness({ files: { 'settings.json': SETTINGS }, script: (c) => {
    const said = JSON.stringify(c.messages); const wrote = said.match(/Successfully wrote/g)?.length ?? 0;
    if (!wrote) return { tool: { name: 'write_file', args: { filePath: 'tax.mjs', content: 'export const withTax = (n) => n * (1 + 0.077);\n' } } };
    if (wrote === 1 && /written in as a number/.test(said) && second) return { tool: { name: 'write_file', args: { filePath: 'tax.mjs', content: second } } };
    return { text: 'tax.mjs is written, and the tax comes from settings.json.' };
  } });
  const ASK = 'Write tax.mjs with a function that adds the tax to an amount. The tax is in settings.json.';
  it('goes back once with the place, and is done when the file is read', async () => {
    h = await start("import fs from 'node:fs';\nexport const withTax = (n) => n * (1 + JSON.parse(fs.readFileSync('settings.json', 'utf8')).tax.local);\n");
    const t = await h.run(ASK);
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
    expect(fs.readFileSync(path.join(h.workspace, 'tax.mjs'), 'utf8')).toContain('readFileSync'); expect(t.reply).not.toContain('written in');
  }, 60_000);
  it('is not called done when it stays', async () => {
    h = await start(''); const t = await h.run(ASK);
    expect(t.reply).toContain('local from settings.json (tax.mjs line 1 has 0.077 written in)');
  }, 60_000);
});
