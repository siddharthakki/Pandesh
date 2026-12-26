import { describe, expect, it } from 'vitest';
import { drivesIn, wakeDrives } from '../runtime/driveAwake';

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a drive is woken before a tool asks it', () => {
  it('finds the drives a call names, also in lists and commands, never the system drive or a web address', () => {
    expect(drivesIn({ filePath: 'V:\\Media\\list.txt' })).toEqual(['v:\\']);
    expect(drivesIn({ files: [{ filePath: 'v:/a.txt' }, { filePath: 'W:\\b.txt' }], root: null })).toEqual(['v:\\', 'w:\\']);
    expect(drivesIn({ command: 'copy "\\\\box\\share one\\a.txt" V:\\b.txt' }).sort()).toEqual(['\\\\box\\share one\\', 'v:\\'].sort());
    expect(drivesIn({ url: 'https://example.com/a', path: 'notes.txt', home: 'C:\\Users\\x\\a.txt', text: 'ratio 3:4' })).toEqual([]);
  });
  it('nothing else waits while a drive wakes up, and an awake one is not asked again', async () => {
    let asked = 0; let ticks = 0; const tick = setInterval(() => { ticks += 1; }, 5);
    const ask = async () => { asked += 1; await later(120); };
    expect(await wakeDrives({ p: 'q:\\a' }, { ask })).toEqual([]); clearInterval(tick);
    expect(ticks).toBeGreaterThan(5);
    await wakeDrives({ p: 'q:\\b' }, { ask }); expect(asked).toBe(1);
    await wakeDrives({ p: 'q:\\b' }, { ask, now: () => Date.now() + 60_000 }); expect(asked).toBe(2);
  });
  it('a drive that never answers is named after the wait, and is not asked in parallel again and again', async () => {
    let asked = 0; const ask = () => { asked += 1; return new Promise(() => undefined); };
    expect(await wakeDrives({ p: 'r:\\a' }, { ask, waitMs: 40 })).toEqual(['r:\\']);
    expect(await wakeDrives({ p: 'r:\\a' }, { ask, waitMs: 40 })).toEqual(['r:\\']); expect(asked).toBe(1);
  });
  it('a missing drive is an answer: the tool says what it means', async () => {
    expect(await wakeDrives({ p: 's:\\a' }, { ask: async () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); } })).toEqual([]);
  });
});
