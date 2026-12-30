/** When the text of the files leaves, what stands where in them stays (a job read 138 of 196 times what it had read before, 29 December 2026). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as path from 'node:path';
import { mapLines, outlineOf, outlineText, readPage } from '../runtime/codeOutline';
import { createContextKeeper, type KeeperMessage } from '../runtime/contextKeeper';
import { collectHandover, renderHandover } from '../runtime/jobHandover';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });
const numbered = (text: string) => text.split('\n').map((l, i): [number, string] => [i + 1, l]);
const names = (text: string) => outlineOf(numbered(text)).map((e) => `${e.line} ${e.name}`);
/** A file of `n` functions of 20 lines each: work1 in line 1, work2 in line 21. */
const program = (word: string, n: number) => Array.from({ length: n }, (_, i) => [`function ${word}${i + 1}(a) {`, ...Array.from({ length: 18 }, (_, k) => `  a = a + ${k}; // a line of work in ${word}`), '}'].join('\n')).join('\n');
const page = (file: string, text: string, from = 1, to = text.split('\n').length) => `[C:\\work\\${file} (lines ${from}-${to} of ${text.split('\n').length})]:\n${text.split('\n').slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join('\n')}`;

describe('the map of a file', () => {
  it('names what is declared, and nothing that only looks like it', () => {
    expect(names("export async function load(a: string) {\n  if (a) {\n  for (const x of a) {\n}\nclass Box<T> {\n  private async open(id: string): Promise<void> {\n    return run(() => {\nexport const pick = (a) => a;\nconst n = 5;\ntype Row = { a: 1 };\n  it('keeps the title', () => {\n    if (url === '/api/undo') {\ndef total(rows):\n# Heading of a text\n// ---------"))
      .toEqual(['1 load', '5 Box', '6 open', '8 pick', '10 Row', "11 'keeps the title", "12 '/api/undo'", '13 total', '14 # Heading of a text']);
  });
  it('stays within its room, and small files leave theirs to the large ones', () => {
    const many = outlineOf(numbered(program('step', 400))); expect(outlineText(many, 500).length).toBeLessThanOrEqual(500); expect(outlineText(many, 500)).toContain('step1');
    const [small, large] = mapLines([{ name: 'a.ts', of: 200, entries: many.slice(0, 4) }, { name: 'b.ts', of: 8000, entries: many }], 2_000);
    expect(small).toContain('61 step4'); expect(large.length).toBeGreaterThan(900); expect(mapLines([{ name: 'c.ts', of: 300, entries: many.slice(0, 2) }], 500)).toEqual([]);
  });
  it('reads the lines of a page, and leaves another text alone', () => {
    expect(readPage(page('a.js', program('w', 10), 21, 40))).toMatchObject({ path: 'C:\\work\\a.js', from: 21, to: 40, of: 200 }); expect(readPage('Nothing was found.')).toBeNull();
  });
  it('reads a page whose file name holds a bracket, so its map is not lost', () => {
    expect(readPage(page('rep[ort].js', program('w', 10)))).toMatchObject({ path: 'C:\\work\\rep[ort].js', from: 1, to: 200, of: 200 });
  });
});

describe('a turn that runs out of room', () => {
  const run = (tail: (add: (name: string, args: unknown, text: string, thinking?: string) => void) => void = () => undefined) => {
    const keeper = createContextKeeper({ windowTokens: 32_768, model: 'm', requestText: 'Build it.', countThinking: true });
    const messages: KeeperMessage[] = [{ role: 'system', content: 'You are Pandesh.' }, { role: 'user', content: [{ type: 'text', text: 'Build it.' }] }]; let n = 0; let sent = ''; let tokens = 0; let limit = 0;
    const add = (name: string, args: unknown, text: string, thinking?: string) => {
      n += 1; messages.push({ role: 'assistant', content: [...(thinking ? [{ type: 'thinking', thinking }] : []), { type: 'toolCall', id: `c${n}`, name, arguments: args }] }, { role: 'toolResult', toolCallId: `c${n}`, content: [{ type: 'text', text }] });
      const p = keeper.prepare(messages, { requestIndex: 1, tools: [] }); sent = JSON.stringify(p.messages); tokens = p.tokens; limit = p.limitTokens;
    };
    add('read_file', { filePath: 'one.js' }, page('one.js', program('alpha', 40)), `${'I look at every part of it. '.repeat(30)}So the list belongs into alpha7.`);
    add('read_file', { filePath: 'short.js' }, page('short.js', program('tiny', 4)));
    tail(add);
    for (const f of ['two', 'three', 'four']) add('read_file', { filePath: `${f}.js` }, page(`${f}.js`, program(f, 40)));
    return { sent, tokens, limit };
  };
  it('keeps where things stand and what it had concluded, and says to go on in parts', () => {
    const { sent, tokens, limit } = run();
    expect(sent).toContain('one.js (800 lines): 1 alpha1, 21 alpha2'); expect(sent).toContain('121 alpha7'); expect(sent).not.toContain('function alpha9(a)'); expect(sent).toContain('So the list belongs into alpha7.'); expect(sent).toContain('Take one part of the job');
    expect(sent).not.toContain('short.js (80 lines)'); expect(tokens).toBeLessThanOrEqual(limit);
  });
  it('says so when the file was changed since', () => {
    expect(run((add) => add('write_file', { filePath: 'one.js', find: 'x', replace: 'y' }, 'Successfully wrote file: one.js')).sent).toContain('one.js (800 lines; you changed it since');
  });
});

it('the next round gets the map with the lines as they are now', async () => {
  const text = program('alpha', 30); let n = 0;
  h = await createPiHarness({ answer: 'approve', files: { 'one.js': text, 'notes.md': '# a\n'.repeat(200) }, script: (call) => { if (!call.tools.length) return { text: 'GOOD' }; n += 1; return [{ tool: { name: 'read_file', args: { filePath: 'one.js' } } }, { tool: { name: 'read_file', args: { filePath: 'notes.md' } } }][n - 1] ?? { text: 'It has 30 functions.' }; } });
  const t = await h.run('What is in one.js and notes.md?'); fs.writeFileSync(path.join(h.workspace, 'one.js'), `// new\n// new\n${text}`);
  const facts = collectHandover(h.db, t.attemptId); expect(facts.whereInFiles).toHaveLength(1); expect(facts.whereInFiles[0]).toContain('one.js (602 lines): 3 alpha1, 23 alpha2');
  expect(renderHandover(facts, { purpose: 'round' })).toMatch(/WHAT STANDS WHERE[\s\S]*alpha30[\s\S]*Go on with the SAME goal/);
}, 90_000);
