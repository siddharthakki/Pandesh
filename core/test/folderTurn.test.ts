import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { inFolderTurn } from '../runtime/folderTurn';

const dir = path.resolve('some', 'garden'); const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
/** Runs commands at once and tells which of them were at work together. */
async function together(jobs: Array<[who: string, dir: string]>, ms = 25) {
  const at = new Set<number>(); const met = new Set<string>();
  const done = await Promise.all(jobs.map(([who, d], i) => inFolderTurn(who, d, async () => { for (const o of at) met.add([o, i].sort().join('+')); at.add(i); await sleep(ms); at.delete(i); return i; })));
  return { met: [...met], done };
}

describe('commands of two jobs in one folder', () => {
  it('take turns, also in a folder inside it, and everybody gets a turn', async () => {
    const r = await together([['list', dir], ['chat', dir], ['other', path.join(dir, 'beds')], ['list2', dir]]);
    expect(r.met).toEqual([]); expect(r.done.map((d) => d.result)).toEqual([0, 1, 2, 3]);
    expect(r.done[0]!.waitedMs).toBe(0); expect(r.done[1]!.waitedMs).toBeGreaterThan(10);
  });
  it('run side by side in other folders, with a name that only begins the same, and within one job', async () => {
    expect((await together([['list', dir], ['chat', `${dir}-new`]])).met).toEqual(['0+1']);
    expect((await together([['list', dir], ['list', dir]])).met).toEqual(['0+1']);
  });
  it('a command that fails gives the folder back', async () => {
    await expect(inFolderTurn('list', dir, async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect((await inFolderTurn('chat', dir, async () => 1)).waitedMs).toBe(0);
  });
  it('nobody waits for ever, and a stop ends the wait', async () => {
    let end!: () => void; const long = inFolderTurn('list', dir, () => new Promise<void>((r) => { end = r; }));
    await inFolderTurn('chat', dir, async () => 1, { maxWaitMs: 30 });
    const stop = new AbortController(); setTimeout(() => stop.abort(), 20); const at = Date.now();
    await inFolderTurn('chat', dir, async () => 1, { signal: stop.signal }); expect(Date.now() - at).toBeLessThan(5_000);
    end(); await long;
  });
  it('a hundred at once all come through, one at a time', async () => {
    const r = await together(Array.from({ length: 100 }, (_, i) => [`job${i}`, dir] as [string, string]), 1);
    expect(r.met).toEqual([]); expect(r.done).toHaveLength(100);
  });
});
