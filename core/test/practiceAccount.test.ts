import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { taxOf } from '../domain/practiceAccount';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { practiceAccount, practiceAccountTool, readEntries } from '../runtime/practiceAccountTool';

let dir: string; const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`);
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-')); }); afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const go = (day: string, args: Record<string, unknown>, hour = 12) => practiceAccount(dir, args, at(day, hour));
const from = { price_from: 'the person said it' }, open = { action: 'open', money: 10_000, benchmark: 'World ETF', benchmark_price: 100 };

describe('practice account', () => {
  it('reckons cost, tax and the comparison to the cent', () => {
    go('2026-01-05', open);
    expect(go('2026-01-05', { action: 'buy', name: 'Acme', pieces: 20, price: 100, reason: 'new product', stop: 90, ...from }).details.cash).toBe(7_997); // 2000 + 2 + 1
    const sold = go('2026-03-02', { action: 'sell', name: 'acme', all: true, price: 200, ...from });
    expect(sold.text).toContain('result 1,992.00 EUR before tax'); expect(sold.text).toContain('"new product"'); // 4000 - 4 - 1 - 2003
    expect(sold.details.cash).toBe(11_730.36); // 7997 + 3995 - (1992 - 1000) * 26.375 %
    go('2026-03-03', { action: 'price', name: 'World ETF', price: 120, ...from });
    // 9999 / 100.1 = 99.8901 pieces; at 120 less cost 11973.83; 70 % of the gain less the allowance: 381.68 taxed, 100.67
    const shown = go('2026-03-03', { action: 'show' }).text; expect(shown).toContain('World ETF, bought once and held: 11,873.16 EUR'); expect(shown).toContain('BEHIND by 142.80 EUR'); expect(shown).toContain('1 sale: under about 30');
  });

  it('a loss on a share lowers only gains on shares, and is carried into the next year', () => {
    expect(taxOf([{ day: '2026-02-01', kind: 'share', gain: 1_992 }, { day: '2026-05-01', kind: 'share', gain: -500 }])).toBe(129.77);
    expect(taxOf([{ day: '2026-02-01', kind: 'share', gain: -3_000 }, { day: '2026-05-01', kind: 'other', gain: 2_000 }])).toBe(263.75);
    expect(taxOf([{ day: '2026-02-01', kind: 'share', gain: -3_000 }, { day: '2027-05-01', kind: 'share', gain: 5_000 }])).toBe(263.75);
    expect(taxOf([{ day: '2026-02-01', kind: 'other', gain: -3_000 }, { day: '2026-05-01', kind: 'share', gain: 3_000 }])).toBe(0); expect(taxOf([{ day: '2026-02-01', kind: 'crypto', gain: 9_000 }])).toBe(0);
  });

  it('names the loss at the stop, and compares from the second day on', () => {
    expect(go('2026-01-05', open).text).toContain('from tomorrow on'); const t = go('2026-01-05', { action: 'buy', name: 'Acme', pieces: 20, price: 100, reason: 'r', stop: 90, ...from }).text;
    expect(t).toContain('Stop 90, sold there it would be -205.80 EUR'); expect(t).not.toContain('BEHIND'); // 1800 - 1.80 - 1 - 2003
  });

  it('sells the oldest pieces first', () => {
    go('2026-01-05', { ...open, cost_percent: 0, fee: 0 }); for (const [day, price] of [['2026-01-06', 10], ['2026-01-07', 20]] as const) go(day, { action: 'buy', name: 'X', pieces: 10, price, reason: 'r', ...from });
    expect(go('2026-01-08', { action: 'sell', name: 'X', pieces: 15, price: 20, ...from }).text).toContain('result 100.00 EUR');
  });

  it('refuses what a real account would refuse, and books nothing', () => {
    expect(() => go('2026-01-05', { action: 'show' })).toThrow(/no practice account yet/); go('2026-01-05', open); const before = readEntries(dir).length;
    const buy = { action: 'buy', name: 'Acme', pieces: 20, price: 100, reason: 'r', ...from };
    expect(() => go('2026-01-05', { ...buy, pieces: 100 })).toThrow(/10011\.00 with fees, and 10000\.00/); expect(() => go('2026-01-05', { ...buy, price_from: undefined })).toThrow(/Never a price from memory/); expect(() => go('2026-01-05', { ...buy, reason: '' })).toThrow(/reason is missing/);
    expect(() => go('2026-01-05', { ...buy, day: '2026-01-09' })).toThrow(/future/); expect(() => go('2026-01-05', { ...buy, day: '2026-01-02' })).toThrow(/afterwards/); expect(() => go('2026-01-05', { ...buy, stop: 101 })).toThrow(/below/);
    expect(() => go('2026-01-05', { action: 'sell', name: 'Acme', pieces: 1, price: 100, ...from })).toThrow(/not in the account/); expect(() => go('2026-01-05', { action: 'open' })).toThrow(/already[\s\S]*Cash: 10,000/); expect(readEntries(dir)).toHaveLength(before);
  });

  it('the same order twice in a moment stands once; wanted again it is booked', () => {
    go('2026-01-05', open); const buy = { action: 'buy', name: 'Acme', pieces: 5, price: 100, reason: 'r', ...from };
    go('2026-01-05', buy); for (let i = 0; i < 300; i += 1) expect(() => go('2026-01-05', buy)).toThrow(/ALREADY BOOKED/); expect(readEntries(dir)).toHaveLength(2);
    go('2026-01-05', { ...buy, again: true }); go('2026-01-05', buy, 15); expect(readEntries(dir)).toHaveLength(4);
  });

  it('a line torn by a power cut never happened; a damaged one in the middle stops everything', () => {
    go('2026-01-05', open); const file = path.join(dir, 'finance', 'practice-account.jsonl'); fs.appendFileSync(file, '{"type":"buy","na');
    expect(readEntries(dir)).toHaveLength(1); go('2026-01-06', { action: 'buy', name: 'Acme', amount: 1_000, price: 100, reason: 'r', ...from }); expect(readEntries(dir)).toHaveLength(2);
    const lines = fs.readFileSync(file, 'utf8').split('\n'); fs.writeFileSync(file, ['broken', ...lines].join('\n')); expect(() => readEntries(dir)).toThrow(/line 1 .* damaged/);
  });

  it('says when a stop is reached and when prices are old; starting over keeps the list', async () => {
    go('2026-01-05', open); go('2026-01-05', { action: 'buy', name: 'Acme', pieces: 5, price: 100, reason: 'r', stop: 90, ...from }); go('2026-01-06', { action: 'price', name: 'Acme', price: 89, ...from });
    const s = go('2026-01-08', { action: 'show' }).text; expect(s).toContain('REACHED'); expect(s).toContain('however long they are held'); expect(s).toContain('OLD PRICES: Acme of 2026-01-06');
    expect(go('2026-01-08', { action: 'start_over' }).text).toContain('CLOSED'); expect(readEntries(dir)).toEqual([]); expect(fs.readdirSync(path.join(dir, 'finance'))).toHaveLength(1);
    const r = await practiceAccountTool(dir).execute('1', { action: 'show' }); expect(r.isError).toBe(true); expect(r.content[0].text).toContain('NOT DONE, nothing was booked');
  });
});

describe('in a whole turn', () => {
  let h: PiHarness; afterEach(async () => { await h?.close(); });
  it('"Bought" stands without "I have not ordered it", and needs no click', async () => {
    let n = 0; const call = (args: Record<string, unknown>) => ({ tool: { name: 'practice_account', args } });
    h = await createPiHarness({ files: { 'a.txt': 'x' }, script: () => { n += 1; return n === 1 ? call({ action: 'open', money: 5_000 }) : n === 2 ? call({ action: 'buy', name: 'Siemens', pieces: 10, price: 231.5, price_from: 'broker app of the person', reason: 'more orders' }) : { text: 'Bought in the practice account: **10 Siemens at 231.50 EUR** (2,318.31 EUR with costs). Cash left: 2,681.69 EUR.' }; } });
    const t = await h.run('Open a practice account with 5000 euro of play money and buy 10 Siemens at 231.50, my broker app shows that price. I think they get more orders.');
    expect(t.toolRows.map((r) => `${r.toolName} ${r.status}`)).toEqual(['practice_account succeeded', 'practice_account succeeded']);
    expect(t.reply).toContain('Bought in the practice account'); expect(t.reply).not.toMatch(/not ordered|NOT DONE/); expect(t.events.map((e) => e.eventType)).not.toContain('approval_requested');
  }, 60_000);
});
