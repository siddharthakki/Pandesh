import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { houseSheet } from '../runtime/academyHouseExercise';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function sheet(seed: number, write: (rows: string[][]) => string) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'house-')); made.push(folder); const ex = houseSheet.draw(seed); ex.setup(folder);
  const source = fs.readdirSync(folder)[0]!; const rows = fs.readFileSync(path.join(folder, source), 'utf8').split('\n').slice(1).map((l) => l.split(','));
  fs.writeFileSync(path.join(folder, 'sheet.csv'), write(rows)); return { ...ex.check(folder), missed: ex.missed!(folder), ex };
}
const sum = (rows: string[][]) => (rows.reduce((n, r) => n + Math.round(Number(r[2]) * 100), 0) / 100).toFixed(2);
const house = (rows: string[][]) => ['date;what;amount', ...[...rows].sort((a, b) => b[0]!.localeCompare(a[0]!)).map((r) => `${r[0]};${r[1]};${r[2]!.replace('.', ',')}`), `carried over;;${sum(rows).replace('.', ',')}`].join('\n');

describe('the petty cash sheet of the house', () => {
  it('a sheet in the way of the house is right on every draw', () => {
    for (const seed of [...houseSheet.train, ...houseSheet.holdout, ...houseSheet.confirm]) expect(sheet(seed, house), `draw ${seed}`).toMatchObject({ ok: true, missed: [] });
  });
  it('a good sheet in another way is wrong, and the person says which habits it missed, without a particular of the sheet', () => {
    const r = sheet(21, (rows) => ['date,what,amount', ...rows.map((x) => x.join(','))].join('\n'));
    expect(r.ok).toBe(false); expect(r.missed).toHaveLength(3);
    expect(r.ex.literals.some((l) => r.missed.join(' ').includes(l))).toBe(false);
  });
  it('a wrong sum or a lost entry is wrong in the right form too', () => {
    expect(sheet(22, (rows) => house(rows).replace(/\d,(\d\d)$/, '9999,$1')).ok).toBe(false);
    expect(sheet(23, (rows) => house(rows.slice(1))).ok).toBe(false);
  });
  it('the request does not give the habits away', () => {
    expect(houseSheet.draw(24).prompt).not.toMatch(/semicolon|comma|newest|carried|sum/i);
  });
});
