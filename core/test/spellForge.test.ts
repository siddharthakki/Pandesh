import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { validateSpell } from '../shared/spellSpec';
import { activateSpell, castSpell, forgeSpell, getSpell, previewSpell, rehearseSpell, undoSpellRun } from '../runtime/spellForge';

// Directive Room #403 feature 4 acceptance, on synthetic invoices: first workflow -> verified spell, same procedure on new
// invoices, bad input stops, layout change -> repaired version, version rollback, run undo.

let root: string;
let dataDir: string;
const write = (dir: string, files: Record<string, string>): string => { fs.mkdirSync(dir, { recursive: true }); for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t); return dir; };
const tree = (dir: string): string[] => { const out: string[] = []; const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p).replace(/\\/g, '/')); } }; if (fs.existsSync(dir)) walk(dir); return out.sort(); };

const invoice = (vendor: string, date: string, total: string) => `INVOICE\nVendor: ${vendor}\nDate: ${date}\nTotal: ${total} EUR\n`;
const invoiceV2 = (vendor: string, date: string, total: string) => `RECHNUNG\nLieferant - ${vendor}\nRechnungsdatum ${date}\nSumme ${total}\n`;

const SPEC_V1 = {
  schema: 1, id: 'invoice_organizer', title: 'Invoice organizer', match: { extensions: ['.txt'] },
  fields: [
    { key: 'vendor', from: 'content', pattern: '^Vendor:\\s*(.+)$', required: true, format: 'slug' },
    { key: 'year', from: 'content', pattern: '^Date:\\s*(\\d{4})-\\d{2}-\\d{2}', required: true, format: 'year' },
    { key: 'total', from: 'content', pattern: '^Total:\\s*([0-9.]+)', required: false },
  ],
  destination: '{vendor}/{year}', action: 'move', summary: { file: 'invoices.csv', columns: ['name', 'vendor', 'year', 'total', 'destination'] },
};
const SPEC_V2 = { ...SPEC_V1, fields: [
  { key: 'vendor', from: 'content', pattern: '^(?:Vendor:|Lieferant -)\\s*(.+)$', required: true, format: 'slug' },
  { key: 'year', from: 'content', pattern: '^(?:Date:|Rechnungsdatum)\\s*(\\d{4})-\\d{2}-\\d{2}', required: true, format: 'year' },
  { key: 'total', from: 'content', pattern: '^(?:Total:|Summe)\\s*([0-9.]+)', required: false },
] };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spell-forge-'));
  dataDir = path.join(root, 'data');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('spell spec validation', () => {
  it('accepts the catalog and refuses anything else', () => {
    expect(validateSpell(SPEC_V1).ok).toBe(true);
    const bad = validateSpell({ ...SPEC_V1, destination: '../{vendor}', run: 'rm -rf /', fields: [{ key: 'vendor', from: 'content', pattern: '(a)(b)', required: true }] });
    expect(bad.ok).toBe(false);
    const errs = (bad as { errors: string[] }).errors.join('\n');
    expect(errs).toMatch(/unknown field "run"/);
    expect(errs).toMatch(/exactly one capture group/);
    expect(errs).toMatch(/destination may use only plain folder names/);
    expect(validateSpell({ ...SPEC_V1, destination: '{missing}' }).ok).toBe(false);
  });
});

describe('Spell Forge: invoice organizer', () => {
  it('rehearses, needs a passing rehearsal to activate, runs on new invoices, stops on bad input, repairs, rolls back and undoes', async () => {
    const positive = write(path.join(root, 'examples', 'good'), { 'a.txt': invoice('Donau Logistik', '2026-03-02', '120.00'), 'b.txt': invoice('Ulmer Transport', '2025-11-30', '105.50') });
    const negative = write(path.join(root, 'examples', 'bad'), { 'c.txt': invoice('Donau Logistik', '2026-03-02', '1'), 'note.txt': 'not an invoice at all' });
    const examplesBefore = [tree(positive), tree(negative)];

    const forged = forgeSpell(dataDir, SPEC_V1, 'test');
    expect(forged.ok).toBe(true);
    // Not activatable before a rehearsal.
    expect(activateSpell(dataDir, 'invoice_organizer', 1).ok).toBe(false);

    const r1 = await rehearseSpell(dataDir, 'invoice_organizer', 1, { positive, negative });
    if (!r1.ok) throw new Error(r1.message);
    expect(r1.rehearsal.ok).toBe(true);
    expect(r1.rehearsal.preview).toEqual(['move a.txt -> donau-logistik/2026/a.txt', 'move b.txt -> ulmer-transport/2025/b.txt', 'write invoices.csv']);
    expect(r1.rehearsal.checks.map((c) => c.name)).toEqual(['ran_without_error', 'every_file_arrived_intact', 'sources_handled', 'nothing_unplanned_changed', 'summary_written', 'bad_input_halts']);
    expect(r1.rehearsal.negative?.problems).toEqual(['note.txt: vendor not found', 'note.txt: year not found']);
    // The example folders were only copied.
    expect([tree(positive), tree(negative)]).toEqual(examplesBefore);
    expect(fs.existsSync(path.join(dataDir, 'spells', 'rehearsals'))).toBe(true);
    expect(fs.readdirSync(path.join(dataDir, 'spells', 'rehearsals'))).toEqual([]);

    expect(activateSpell(dataDir, 'invoice_organizer', 1).ok).toBe(true);

    // Same procedure on NEW invoices, previewed first, then run and checked.
    const inbox = write(path.join(root, 'inbox'), { 'x.txt': invoice('Donau Logistik', '2026-12-01', '99.00'), 'y.txt': invoice('Rhein Cargo', '2026-12-05', '210.00'), 'keep.pdf.bak': 'other' });
    const out = path.join(root, 'sorted');
    const pv = await previewSpell(dataDir, 'invoice_organizer', inbox, out);
    expect(pv.preview).toEqual(['move x.txt -> donau-logistik/2026/x.txt', 'move y.txt -> rhein-cargo/2026/y.txt', 'write invoices.csv']);
    expect(tree(inbox)).toEqual(['keep.pdf.bak', 'x.txt', 'y.txt']);
    const run1 = await castSpell(dataDir, 'invoice_organizer', inbox, out);
    expect(run1.ok).toBe(true);
    expect(tree(out)).toEqual(['donau-logistik/2026/x.txt', 'invoices.csv', 'rhein-cargo/2026/y.txt']);
    expect(tree(inbox)).toEqual(['keep.pdf.bak']);
    expect(fs.readFileSync(path.join(out, 'invoices.csv'), 'utf8')).toContain('y.txt,rhein-cargo,2026,210.00,rhein-cargo/2026/y.txt');

    // Bad input: the whole run stops before anything moves.
    const mixed = write(path.join(root, 'mixed'), { 'ok.txt': invoice('Donau Logistik', '2026-12-09', '5'), 'broken.txt': 'Vendor: \nDate: none' });
    const stopped = await castSpell(dataDir, 'invoice_organizer', mixed, path.join(root, 'sorted2'));
    expect(stopped.ok).toBe(false);
    expect(stopped.message).toBe('stopped before changing anything');
    expect(tree(mixed)).toEqual(['broken.txt', 'ok.txt']);

    // The layout changes: v1 halts safely, a repaired v2 is forged, rehearsed on the new layout and activated.
    const newLayout = write(path.join(root, 'new-layout'), { 'n1.txt': invoiceV2('Donau Logistik', '2027-01-04', '130.00') });
    expect((await castSpell(dataDir, 'invoice_organizer', newLayout, path.join(root, 'sorted3'))).problems).toEqual(['n1.txt: vendor not found', 'n1.txt: year not found']);
    expect(tree(newLayout)).toEqual(['n1.txt']);
    const v2 = forgeSpell(dataDir, SPEC_V2, 'repair');
    expect(v2.ok && v2.version.version).toBe(2);
    const goodBoth = write(path.join(root, 'examples', 'both'), { 'old.txt': invoice('Ulmer Transport', '2026-02-02', '1'), 'new.txt': invoiceV2('Rhein Cargo', '2027-01-01', '2') });
    const r2 = await rehearseSpell(dataDir, 'invoice_organizer', 2, { positive: goodBoth, negative });
    expect(r2.ok && r2.rehearsal.ok).toBe(true);
    expect(getSpell(dataDir, 'invoice_organizer')!.active).toBe(1); // a passing rehearsal alone activates nothing
    expect(activateSpell(dataDir, 'invoice_organizer', 2).ok).toBe(true);
    const run2 = await castSpell(dataDir, 'invoice_organizer', newLayout, path.join(root, 'sorted3'));
    expect(run2.ok).toBe(true);
    expect(tree(path.join(root, 'sorted3'))).toEqual(['donau-logistik/2027/n1.txt', 'invoices.csv']);

    // Version rollback: v1 again (it passed its own rehearsal).
    expect(activateSpell(dataDir, 'invoice_organizer', 1).ok).toBe(true);
    expect(getSpell(dataDir, 'invoice_organizer')!.active).toBe(1);

    // Undo the first run: files go back to the inbox.
    const undo = undoSpellRun(dataDir, 'invoice_organizer', run1.run!.runId);
    expect(undo.restored).toBe(2);
    expect(tree(out)).toEqual([]); // the run's own invoices.csv went too
    expect(tree(inbox)).toEqual(['keep.pdf.bak', 'x.txt', 'y.txt']);
    expect(undoSpellRun(dataDir, 'invoice_organizer', run1.run!.runId).ok).toBe(false);
  });

  it('a rehearsal fails and names the check when the bad example is not refused, and the version stays inactive', async () => {
    const lax = { ...SPEC_V1, fields: [{ key: 'vendor', from: 'content', pattern: '^(?:Vendor:)?\\s*(.+)$', required: true, format: 'slug' }], destination: '{vendor}', summary: undefined };
    delete (lax as Record<string, unknown>).summary;
    forgeSpell(dataDir, lax, 'test');
    const positive = write(path.join(root, 'g'), { 'a.txt': invoice('Donau Logistik', '2026-03-02', '1') });
    const negative = write(path.join(root, 'b'), { 'note.txt': 'not an invoice' });
    const r = await rehearseSpell(dataDir, 'invoice_organizer', 1, { positive, negative });
    expect(r.ok && r.rehearsal.ok).toBe(false);
    expect(r.ok && r.rehearsal.checks.find((c) => !c.ok)?.name).toBe('bad_input_halts');
    expect(activateSpell(dataDir, 'invoice_organizer', 1).ok).toBe(false);
    expect((await castSpell(dataDir, 'invoice_organizer', positive, path.join(root, 'o'))).message).toMatch(/no active version/);
    expect(tree(positive)).toEqual(['a.txt']);
  });
});

describe('Spell Forge: owner routes and activity', () => {
  it('are host-only, activate only a rehearsed version, and run and undo with plain results', async () => {
    const { Router } = await import('../api/router');
    const { registerSpellRoutes } = await import('../api/spellRoutes');
    const { sanitizeToolActivity } = await import('../shared/toolActivity');
    const router = new Router<any, any>();
    registerSpellRoutes(router, { dataDir });
    const host = { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: false } };
    const call = async (method: string, p: string, ctx: any) => { const m = router.match(method, p)!; expect(m).toBeTruthy(); return m.handler({ query: new URLSearchParams(), ...ctx }, m.match); };
    forgeSpell(dataDir, SPEC_V1, 'test');
    await expect(call('GET', '/v1/spells', { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: true } })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await call('GET', '/v1/spells', host)).body.spells).toEqual([{ id: 'invoice_organizer', title: 'Invoice organizer', active: null, latest: 1, lastRehearsalOk: null }]);
    await expect(call('POST', '/v1/spells/invoice_organizer/activate', { ...host, body: { version: 1 } })).rejects.toMatchObject({ code: 'invalid_request' });
    const positive = write(path.join(root, 'g'), { 'a.txt': invoice('Donau Logistik', '2026-03-02', '1') });
    await rehearseSpell(dataDir, 'invoice_organizer', 1, { positive });
    expect((await call('POST', '/v1/spells/invoice_organizer/activate', { ...host, body: { version: 1 } })).body.spell.active).toBe(1);
    await expect(call('POST', '/v1/spells/invoice_organizer/run', { ...host, body: { source: 'relative/path' } })).rejects.toMatchObject({ code: 'invalid_request' });
    const inbox = write(path.join(root, 'in'), { 'x.txt': invoice('Rhein Cargo', '2026-01-01', '3') });
    const pv = (await call('POST', '/v1/spells/invoice_organizer/preview', { ...host, body: { source: inbox } })).body;
    expect(pv.preview).toEqual(['move x.txt -> rhein-cargo/2026/x.txt', 'write invoices.csv']);
    const run = (await call('POST', '/v1/spells/invoice_organizer/run', { ...host, body: { source: inbox } })).body;
    expect(run.ok).toBe(true);
    const undo = (await call('POST', `/v1/spells/invoice_organizer/runs/${run.run.runId}/undo`, { ...host, body: {} })).body;
    expect(undo.restored).toBe(1);
    expect(sanitizeToolActivity({ kind: 'tool', title: 'x', spell: { spellId: 'invoice_organizer', title: 'Invoices' } })?.spell).toEqual({ spellId: 'invoice_organizer', title: 'Invoices' });
    expect(sanitizeToolActivity({ kind: 'tool', spell: { spellId: '../x', title: 'x' } })?.spell).toBeUndefined();
  });
});
