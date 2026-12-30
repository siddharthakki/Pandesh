import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { folderBusyText, inFolderTurn } from '../runtime/folderTurn';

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
    expect(r.met).toEqual([]); expect(r.done.map((d) => d.ran && d.result)).toEqual([0, 1, 2, 3]);
    expect(r.done[0]!.waitedMs).toBe(0); expect(r.done[1]!.waitedMs).toBeGreaterThan(10);
  });
  it('take turns in one folder that is called by two names', async () => {
    const at = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-')); const real = path.join(at, 'garden'); const link = path.join(at, 'link'); fs.mkdirSync(real); fs.symlinkSync(real, link, 'junction');
    try { expect((await together([['list', real], ['chat', link]])).met).toEqual([]); } finally { fs.unlinkSync(link); fs.rmSync(at, { recursive: true, force: true }); }
  });
  it('run side by side in other folders, with a name that only begins the same, and within one job', async () => {
    expect((await together([['list', dir], ['chat', `${dir}-new`]])).met).toEqual(['0+1']);
    expect((await together([['list', dir], ['list', dir]])).met).toEqual(['0+1']);
  });
  it('a command that fails gives the folder back', async () => {
    await expect(inFolderTurn('list', dir, async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect((await inFolderTurn('chat', dir, async () => 1)).waitedMs).toBe(0);
  });
  it('nobody waits for ever, and who waited too long or was stopped never starts beside the other one', async () => {
    let end!: () => void; const long = inFolderTurn('list', dir, () => new Promise<void>((r) => { end = r; }));
    let started = 0; const work = async () => { started++; return 1; };
    expect(await inFolderTurn('chat', dir, work, { maxWaitMs: 30 })).toMatchObject({ ran: false, why: 'busy' });
    const stop = new AbortController(); setTimeout(() => stop.abort(), 20); const at = Date.now();
    expect(await inFolderTurn('chat', dir, work, { signal: stop.signal })).toMatchObject({ ran: false, why: 'stopped' }); expect(Date.now() - at).toBeLessThan(5_000);
    expect(started).toBe(0);
    // Another folder goes on meanwhile, and the one that was turned away gets in once the folder is free.
    expect(await inFolderTurn('chat', `${dir}-new`, work, { maxWaitMs: 30 })).toMatchObject({ ran: true, waitedMs: 0 });
    end(); await long;
    expect(await inFolderTurn('chat', dir, work, { maxWaitMs: 30 })).toMatchObject({ ran: true, result: 1, waitedMs: 0 }); expect(started).toBe(2);
    expect(folderBusyText(600_000)).toMatch(/^Not run: .* 10 minute/);
  });
  it('a hundred at once all come through, one at a time', async () => {
    const r = await together(Array.from({ length: 100 }, (_, i) => [`job${i}`, dir] as [string, string]), 1);
    expect(r.met).toEqual([]); expect(r.done).toHaveLength(100);
  });
});
