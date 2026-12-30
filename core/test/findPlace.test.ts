import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readsAnywhereLocally } from '../domain/capabilityDispatch';
import { findPlaces, nameLikeness } from '../runtime/findPlace';
import { insideNamedPlace, namedNetworkPlaces, networkDrives, parseDrives } from '../runtime/networkPlaces';

const NET = 'Y:|\\\\BOX\\homes\r\nZ:|\\\\BOX\\my files\r\n|\\\\OTHER\\ipc\r\nGet-SmbMapping : not there\r\n';
const DRIVES = [{ letter: 'Y:', share: '\\\\BOX\\homes' }, { letter: 'Z:', share: '\\\\BOX\\my files' }];
const no = () => false;

describe('a folder found from a vague name', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'find-place-')); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = (...p: string[]) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  const search = (name: string, extra: object = {}) => findPlaces({ name, roots: [root], skip: new Set(['node_modules']), allowed: () => true, ...extra });

  it('"tradebot" is "trading-bot", "Trade Bot" and "my-tradebot-old", not "traders" or "robot"', () => {
    for (const n of ['tradebot', 'Trade Bot', 'trade_bot', 'trading-bot', 'my-tradebot-old']) expect(nameLikeness(n, 'tradebot'), n).toBeGreaterThanOrEqual(0.65);
    for (const n of ['traders', 'robot', 'OpenBot', 'tradition', 'Projects', '']) expect(nameLikeness(n, 'tradebot'), n).toBe(0);
  });
  it('finds it three levels down, says what kind of project it is and when it was last worked on', async () => {
    const bot = make('Projects', 'Projects', 'trading-bot'); fs.writeFileSync(path.join(bot, 'requirements.txt'), 'x'); fs.utimesSync(path.join(bot, 'requirements.txt'), new Date('2026-09-28'), new Date('2026-09-28'));
    make('Projects', 'node_modules', 'tradebot'); make('Music');
    const r = await search('tradebot');
    expect(r.places).toEqual([{ path: bot, likeness: 0.7, project: 'python', changed: '2026-09-28' }]);
    expect(r.complete).toBe(true); expect(r.notReached).toEqual([]);
  });
  it('the same name comes before a similar one; a place that may not be read is not named', async () => {
    const same = make('b', 'tradebot'); make('a', 'trading-bot'); const closed = make('c', 'tradebot-secret');
    expect((await search('tradebot', { allowed: (d: string) => d !== closed })).places.map((p) => p.path)).toEqual([same, path.join(root, 'a', 'trading-bot')]);
  });
  it('the same name is the same name even without Latin letters to compare', () => {
    expect(nameLikeness('Отчёт', 'Отчёт')).toBe(1);
    expect(nameLikeness('数据报告', '数据报告')).toBe(1);
    expect(nameLikeness('Отчёт', 'Отчёты')).toBe(0); // not the same name, nothing to compare: still unknown
    expect(nameLikeness('', '')).toBe(0); // two empty names are not a match either
  });
  it('a folder named without Latin letters is found by its own name', async () => {
    const rep = make('Отчёт');
    const r = await search('Отчёт');
    expect(r.places.map((p) => p.path)).toEqual([rep]);
    expect(r.places[0].likeness).toBe(1);
  });
  it('stops at its time limit and says so; a drive that is gone is named', async () => {
    make('a', 'b'); let t = 0;
    expect((await search('zzz', { budgetMs: 5, now: () => (t += 3) })).complete).toBe(false);
    expect((await findPlaces({ name: 'x', roots: [path.join(root, 'gone')], skip: new Set(), allowed: () => true })).notReached).toHaveLength(1);
  });
});

describe('network drives the person names', () => {
  it('reads the list of Windows, also names with a space; an entry without a letter is no drive', async () => {
    expect(parseDrives(NET)).toEqual(DRIVES);
    expect(await networkDrives(async () => { throw new Error('no'); })).toEqual([]);
  });
  it.each([
    ['There is a tradebot folder somewhere either in c projects or nas projects', 2], ['look on my NAS', 2], ['auf dem Netzlaufwerk', 2], ['what is in Z:\\Photos', 1], ['drive z please', 1],
    ['\\\\box\\my files\\a.txt', 2], ['find my tax folder', 0], ['quiz: who won', 0], ['the nasal spray', 0],
  ])('%s names %i', (text, count) => expect(namedNetworkPlaces(text as string, DRIVES)).toHaveLength(count as number));
  it('inside a named place, never everybody\'s homes, keys or recycle bins', () => {
    const inside = (p: string, d = DRIVES) => insideNamedPlace(p, d, (x) => /\.pem$/.test(x));
    for (const p of ['Z:\\', 'Z:\\Projects\\bot', '\\\\BOX\\my files\\Projects', '\\\\box\\MY FILES']) expect(inside(p), p).toBe(true);
    for (const p of ['Y:\\anna', '\\\\BOX\\homes\\anna', '\\\\BOX\\my files2\\x', 'C:\\x', 'Z:\\k.pem', 'Z:\\bot\\.env', 'Z:\\bot\\.env.local', 'Z:\\#recycle\\x', 'Z:\\.ssh\\id']) expect(inside(p), p).toBe(false);
    expect(inside('Z:\\Projects', [])).toBe(false);
  });
  it('without a name in the message, or on a model elsewhere, a card stays', () => {
    const here = os.tmpdir(); const letter = here.slice(0, 2).toUpperCase(); const named = [{ letter, share: '\\\\BOX\\x' }];
    expect(readsAnywhereLocally(here, false, named)).toBe(false);
    expect(readsAnywhereLocally(here, true, named)).toBe(true);
  });
});
