import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { activateSpell, forgeSpell, getSpell, rehearseSpell } from '../runtime/spellForge';
import { assertScratch, runAcademy } from '../runtime/academy';

// Academy (Phase 2, directive Room #405 feature 10) in scratch: a known failing route, two candidate repairs, hold-out
// cases; the winner is staged INACTIVE only if it improves without regressions; resumable; refuses non-scratch folders.

let root: string; let dataDir: string;
const put = (dir: string, files: Record<string, string>) => { fs.mkdirSync(dir, { recursive: true }); for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t); return dir; };
const oldInv = (v: string, d: string) => `INVOICE\nVendor: ${v}\nDate: ${d}\n`;
const newInv = (v: string, d: string) => `RECHNUNG\nLieferant - ${v}\nRechnungsdatum ${d}\n`;
const base = { schema: 1, id: 'inv', title: 'Invoices', match: { extensions: ['.txt'] }, destination: '{vendor}/{year}', action: 'move' };
const V1 = { ...base, fields: [{ key: 'vendor', from: 'content', pattern: '^Vendor:\\s*(.+)$', required: true, format: 'slug' }, { key: 'year', from: 'content', pattern: '^Date:\\s*(\\d{4})', required: true, format: 'year' }] };
const ONLY_NEW = { ...base, fields: [{ key: 'vendor', from: 'content', pattern: '^Lieferant -\\s*(.+)$', required: true, format: 'slug' }, { key: 'year', from: 'content', pattern: '^Rechnungsdatum\\s*(\\d{4})', required: true, format: 'year' }] };
const BOTH = { ...base, fields: [{ key: 'vendor', from: 'content', pattern: '^(?:Vendor:|Lieferant -)\\s*(.+)$', required: true, format: 'slug' }, { key: 'year', from: 'content', pattern: '^(?:Date:|Rechnungsdatum)\\s*(\\d{4})', required: true, format: 'year' }] };
const LAX = { ...base, fields: [{ key: 'vendor', from: 'content', pattern: '^(.+)$', required: true, format: 'slug' }], destination: '{vendor}' };

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'academy-'));
  dataDir = path.join(root, 'profile');
  const good = put(path.join(root, 'ex', 'good'), { 'a.txt': oldInv('Donau', '2026-01-01') });
  forgeSpell(dataDir, V1, 'test');
  await rehearseSpell(dataDir, 'inv', 1, { positive: good });
  activateSpell(dataDir, 'inv', 1);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const cases = () => ({
  train: [put(path.join(root, 'c', 'train'), { 'n1.txt': newInv('Rhein Cargo', '2027-01-02'), 'o1.txt': oldInv('Ulm', '2026-05-05') })],
  holdout: [put(path.join(root, 'c', 'hold-new'), { 'n2.txt': newInv('Donau', '2027-02-03') }), put(path.join(root, 'c', 'hold-old'), { 'o2.txt': oldInv('Main', '2026-07-07') })],
  refuse: [put(path.join(root, 'c', 'refuse'), { 'note.txt': 'call the accountant' })],
});

describe('Academy', () => {
  it('accepts only the candidate that passes every hold-out without losing a refusal, and stages it inactive', async () => {
    const r = await runAcademy({ dataDir, spellId: 'inv', candidates: [{ name: 'only-new', spec: ONLY_NEW }, { name: 'both', spec: BOTH }, { name: 'lax', spec: LAX }, { name: 'broken', spec: { schema: 1 } }], cases: cases(), scratchRoot: root });
    expect(r.baseline.passed).toEqual({ train: 0, holdout: 1, refuse: 1 });
    expect(r.candidates.map((c) => [c.name, c.passed])).toEqual([
      ['only-new', { train: 0, holdout: 1, refuse: 1 }], ['both', { train: 1, holdout: 2, refuse: 1 }], ['lax', { train: 1, holdout: 2, refuse: 0 }], ['broken', { train: 0, holdout: 0, refuse: 0 }],
    ]);
    expect(r.decision).toMatchObject({ accepted: 'both', stagedVersion: 2 });
    const s = getSpell(dataDir, 'inv')!;
    expect(s.active).toBe(1); // never activated by the Academy
    expect(s.rehearsals.at(-1)).toMatchObject({ version: 2, ok: true });
    const reports = fs.readdirSync(path.join(dataDir, 'academy'));
    expect(reports.filter((n) => n.endsWith('.md'))).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, 'academy', reports.find((n) => n.endsWith('.md'))!), 'utf8')).toContain('**Decision:** both passed 2/2 hold-out');
    // The example and case folders were only copied.
    expect(fs.readdirSync(path.join(root, 'c', 'train')).sort()).toEqual(['n1.txt', 'o1.txt']);
  });

  it('rejects everything when no candidate is better, stops at the gate and resumes from its checkpoint', async () => {
    let calls = 0;
    const first = await runAcademy({ dataDir, spellId: 'inv', candidates: [{ name: 'only-new', spec: ONLY_NEW }], cases: cases(), scratchRoot: root, gate: () => (++calls > 3 ? 'GPU busy (owner is using the PC)' : null) });
    expect(first.stoppedEarly).toBe('GPU busy (owner is using the PC)');
    expect(first.finishedAt).toBeNull();
    const done = await runAcademy({ dataDir, spellId: 'inv', candidates: [{ name: 'only-new', spec: ONLY_NEW }], cases: cases(), scratchRoot: root });
    expect(done.baseline.cases).toHaveLength(4); // the three from the first pass were not run again
    expect(done.decision.accepted).toBeNull();
    expect(getSpell(dataDir, 'inv')!.versions).toHaveLength(1);
  });

  it('refuses any data folder outside the scratch environment', () => {
    expect(() => assertScratch('C:\\Users\\someone\\AppData\\Roaming\\Pandesh', 'D:\\Scratch')).toThrow(/only in the scratch environment/);
    expect(() => assertScratch('D:\\Scratch\\profile', 'D:\\Scratch')).not.toThrow();
    expect(() => assertScratch('D:\\Scratch\\profile', '')).toThrow(/set PANDESH_SCRATCH_ROOT/);
    expect(() => assertScratch('E:\\Pandesh\\profile', 'E:\\')).toThrow(/not a drive root/);
  });
});

describe('Academy checkpoint is bound to its inputs (ChatGPT review #444)', () => {
  it('a resume with changed case files starts over instead of mixing results', async () => {
    const c = cases();
    let calls = 0;
    const first = await runAcademy({ dataDir, spellId: 'inv', candidates: [{ name: 'both', spec: BOTH }], cases: c, scratchRoot: root, gate: () => (++calls > 2 ? 'stop' : null) });
    expect(first.baseline.cases).toHaveLength(2);
    fs.writeFileSync(path.join(c.holdout[0]!, 'n2.txt'), oldInv('Changed', '2026-01-01'));
    const again = await runAcademy({ dataDir, spellId: 'inv', candidates: [{ name: 'both', spec: BOTH }], cases: c, scratchRoot: root, gate: () => 'stop' });
    expect(again.baseline.cases).toHaveLength(0); // the old partial results were not reused
  });
});
