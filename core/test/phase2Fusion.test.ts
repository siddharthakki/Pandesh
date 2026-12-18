import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createApp, getApp, updateRows } from '../runtime/personalApps';
import { createLink, listLinks, propagate, unlink } from '../runtime/fusion';

// Fusion (Phase 2, directive Room #404 feature 7) on personal apps: research -> budget -> plan, typed, in order, no loops,
// no duplicate runs, unlink keeps rows.

let dir: string;
const must = <T,>(r: { ok: true; value: T } | { ok: false; message: string; errors?: string[] }): T => { if (!r.ok) throw new Error(`${r.message} ${(r.errors ?? []).join('; ')}`); return r.value; };
const app = (id: string, title: string, table: string, columns: unknown[], data: Record<string, unknown[]> = {}) => must(createApp(dir, { schema: 1, id, title, tables: { [table]: { label: table, columns } }, views: [{ kind: 'table', table }] }, data));

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Fusion', () => {
  it('feeds downstream tables in order, refuses loops, bad types and double feeds, skips unchanged sources, and unlinks', () => {
    const research = app('research', 'Holiday research', 'places', [
      { key: 'name', label: 'Place', type: 'text', required: true },
      { key: 'nights', label: 'Nights', type: 'number' },
      { key: 'per_night', label: 'Per night', type: 'number' },
      { key: 'total', label: 'Total', type: 'number', compute: { op: 'mul', args: [{ op: 'col', key: 'nights' }, { op: 'col', key: 'per_night' }] } },
      { key: 'pick', label: 'Pick', type: 'select', options: ['yes', 'no'] },
    ], { places: [{ name: 'Lake Garda', nights: 3, per_night: 120, pick: 'yes' }, { name: 'Venice', nights: 2, per_night: 300, pick: 'no' }, { name: 'Verona', nights: 1, per_night: 90, pick: 'yes' }] });
    const budget = app('budget', 'Trip budget', 'items', [
      { key: 'what', label: 'What', type: 'text', required: true },
      { key: 'amount', label: 'Amount', type: 'number' },
    ]);
    const plan = app('plan', 'Itinerary', 'stops', [
      { key: 'stop', label: 'Stop', type: 'text', required: true },
      { key: 'cost', label: 'Cost', type: 'number' },
    ]);

    const l1 = createLink(dir, { from: { appId: research.id, table: 'places', where: { column: 'pick', equals: 'yes' } }, to: { appId: budget.id, table: 'items' }, map: { what: 'name', amount: 'total' } });
    if (!l1.ok) throw new Error(l1.errors.join('; '));
    const l2 = createLink(dir, { from: { appId: budget.id, table: 'items' }, to: { appId: plan.id, table: 'stops' }, map: { stop: 'what', cost: 'amount' } });
    if (!l2.ok) throw new Error(l2.errors.join('; '));
    // A loop and a second feed of the same table are refused.
    const loop = createLink(dir, { from: { appId: plan.id, table: 'stops' }, to: { appId: research.id, table: 'places' }, map: { name: 'stop' } });
    expect(loop.ok === false && loop.errors.join(' ')).toMatch(/loop/);
    const twice = createLink(dir, { from: { appId: research.id, table: 'places' }, to: { appId: budget.id, table: 'items' }, map: { what: 'name' } });
    expect(twice.ok === false && twice.errors.join(' ')).toMatch(/already fed/);

    // First run: in dependency order, research -> budget -> plan.
    expect(propagate(dir, research.id).map((r) => [r.linkId, r.message])).toEqual([[l1.link.id, '2 row(s) fed'], [l2.link.id, '2 row(s) fed']]);
    expect(getApp(dir, plan.id)!.data.stops).toEqual([{ stop: 'Lake Garda', cost: 360 }, { stop: 'Verona', cost: 90 }]);
    // Nothing changed: nothing runs again.
    expect(propagate(dir, research.id)).toEqual([]);
    // Change the source (Venice picked, Garda cheaper): both downstream tables follow.
    const r = getApp(dir, research.id)!;
    must(updateRows(dir, r.id, 'places', [{ name: 'Lake Garda', nights: 3, per_night: 100, pick: 'yes' }, { name: 'Venice', nights: 2, per_night: 300, pick: 'yes' }, { name: 'Verona', nights: 1, per_night: 90, pick: 'yes' }], r.revision));
    expect(propagate(dir, research.id)).toHaveLength(2);
    expect(getApp(dir, plan.id)!.data.stops!.map((s) => s.cost)).toEqual([300, 600, 90]);
    // Editing an unrelated app runs nothing.
    const other = app('other', 'Other', 'rows', [{ key: 'x', label: 'X', type: 'text' }]);
    expect(propagate(dir, other.id)).toEqual([]);

    // Incompatible data is refused whole and the destination keeps its rows.
    const bad = createLink(dir, { from: { appId: research.id, table: 'places' }, to: { appId: other.id, table: 'rows' }, map: { x: 'nights' } });
    if (!bad.ok) throw new Error(bad.errors.join('; '));
    const before = getApp(dir, other.id)!.revision;
    const res = propagate(dir, research.id, new Date(), { force: true }).find((x) => x.linkId === bad.link.id)!;
    expect(res.ok).toBe(false);
    expect(getApp(dir, other.id)!.revision).toBe(before);

    // Unlink: rows stay, feeding stops.
    expect(unlink(dir, l2.link.id)).toBe(true);
    const r2 = getApp(dir, research.id)!;
    must(updateRows(dir, r2.id, 'places', [{ name: 'Verona', nights: 1, per_night: 90, pick: 'yes' }], r2.revision));
    propagate(dir, research.id);
    expect(getApp(dir, budget.id)!.data.items).toEqual([{ what: 'Verona', amount: 90 }]);
    expect(getApp(dir, plan.id)!.data.stops!.map((s) => s.stop)).toEqual(['Lake Garda', 'Venice', 'Verona']);
    expect(listLinks(dir).map((l) => l.id)).toEqual([l1.link.id, bad.link.id]);
  });
});
