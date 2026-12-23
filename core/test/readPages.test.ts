/** read_file on the production path: a page holds whole lines that fit, its heading is true, and it says how to go on. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const LONG = Array.from({ length: 900 }, (_, i) => `Entry ${i + 1}: ${'word '.repeat(14)}end-${i + 1}`);
type Args = Record<string, unknown>;
/** Reads as the steps say and gives back every result as the model saw it. `next` gets the last result. */
async function read(files: Record<string, string>, first: Args, next: (last: string, n: number) => Args | null = () => null): Promise<string[]> {
  const seen: string[] = [];
  h = await createPiHarness({
    files,
    script: (call) => {
      const results = call.messages.filter((m) => m.role === 'tool');
      if (!results.length) return { tool: { name: 'read_file', args: first } };
      seen.push(String(results.at(-1)!.content));
      const args = next(seen.at(-1)!, seen.length);
      return args ? { tool: { name: 'read_file', args } } : { text: 'I have read it.' };
    },
  });
  await h.run('Read the file I name and tell me what is in it.');
  return seen;
}
const numbers = (text: string) => [...text.matchAll(/^(\d+): /gm)].map((m) => Number(m[1]));

describe('read_file gives true pages', () => {
  it('a long file: whole lines, a true heading, and the next startLine leads through to the end without a gap', async () => {
    const pages = await read({ 'long.txt': LONG.join('\n') }, { filePath: 'long.txt' }, (last, n) => {
      const go = /startLine=(\d+)/.exec(last);
      return go && n < 20 ? { filePath: 'long.txt', startLine: Number(go[1]) } : null;
    });
    expect(pages[0]).toMatch(/^PARTIAL/);
    expect(pages[0]).not.toContain('characters of this result were left out');
    const all = pages.flatMap((p) => {
      const shown = numbers(p);
      const [, from, to, of] = /\(lines (\d+)-(\d+) of (\d+)\)/.exec(p)!.map(Number);
      expect([shown[0], shown.at(-1), of]).toEqual([from, to, 900]);
      expect(p).toContain(`end-${to}`);
      return shown;
    });
    expect(all).toEqual(LONG.map((_, i) => i + 1));
    expect(pages.at(-1)).not.toMatch(/startLine=/);
  });

  it('a short file is not called partial', async () => {
    const [page] = await read({ 'short.txt': 'a\nb\nc' }, { filePath: 'short.txt' });
    expect(page).toMatch(/^\[.*short\.txt \(lines 1-3 of 3\)\]:\n1: a\n2: b\n3: c$/);
  });

  it('a start behind the end says how many lines there are', async () => {
    const [page] = await read({ 'short.txt': 'a\nb\nc' }, { filePath: 'short.txt', startLine: 50 });
    expect(page).toMatch(/has 3 lines/);
    expect(page).toMatch(/startLine=50|line 50/);
  });

  it('a line longer than the room is shown in part, and the next page goes on behind it', async () => {
    const pages = await read({ 'wide.txt': `head\n${'x'.repeat(90_000)}\ntail` }, { filePath: 'wide.txt' }, (last, n) => {
      const go = /startLine=(\d+)/.exec(last);
      return go && n < 8 ? { filePath: 'wide.txt', startLine: Number(go[1]) } : null;
    });
    expect(pages.length).toBeLessThanOrEqual(3);
    expect(pages.some((p) => /line 2 .*90,?000 characters/.test(p))).toBe(true);
    expect(pages.at(-1)).toContain('3: tail');
    for (const p of pages) expect(p.length).toBeLessThan(25_000);
  });

  it('several files in one call share the room: each has its own true heading, the short one is whole', async () => {
    const [text] = await read({ 'a.txt': LONG.join('\n'), 'b.txt': 'only line', 'c.txt': LONG.join('\n') }, { files: [{ filePath: 'a.txt' }, { filePath: 'b.txt' }, { filePath: 'c.txt' }] });
    expect(text).not.toContain('characters of this result were left out');
    const heads = [...text.matchAll(/\((lines \d+-\d+ of \d+)\)\]/g)].map((m) => m[1]);
    expect(heads).toHaveLength(3);
    expect(heads[1]).toBe('lines 1-1 of 1');
    for (const part of [text.split('b.txt')[0], text.split('c.txt (')[1]]) expect(part).toContain(`end-${numbers(part).at(-1)}`);
  });

  it('the other engine cuts a whole-file read at a line too and names the next one', async () => {
    const { CoreToolRunner } = await import('../runtime/toolRunner');
    h = await createPiHarness({ files: { 'long.txt': `${LONG.join('\n')}\n` } });
    const r = await new CoreToolRunner().run({ name: 'read_file', arguments: { path: 'long.txt' } }, { cwd: h.workspace, signal: new AbortController().signal });
    const [, to] = /^LINES 1-(\d+) of 900\n/.exec(r.output)!.map(Number);
    expect(r.output).toContain(`end-${to}\n…[truncated at line ${to}; continue with startLine=${to + 1}]`);
    expect(fs.existsSync(path.join(h.workspace, 'long.txt'))).toBe(true);
  });
});
