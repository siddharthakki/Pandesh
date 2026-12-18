import { describe, expect, it } from 'vitest';
import { aggregate, computeRow, stats, validateAll, validateRows, validateSpec, APP_LIMITS, type AppSpec, type Expr, type View } from '../shared/appSpec';
import { badmintonData, badmintonSpec, expensesData, expensesSpec } from './personalAppFixtures';

const ok = (x: unknown): AppSpec => { const r = validateSpec(x); expect(r.errors).toEqual([]); return r.spec!; };
const withCompute = (compute: unknown): unknown => {
  const s = badmintonSpec() as any;
  s.tables.fixtures.columns.push({ key: 'extra', label: 'Extra', type: 'number', compute });
  return s;
};
const nest = (depth: number): Expr => { let e: Expr = { op: 'num', value: 1 }; for (let i = 1; i < depth; i++) e = { op: 'add', args: [e, { op: 'num', value: 1 }] }; return e; };

describe('appSpec: spec validation', () => {
  it('accepts the badminton and the expenses apps', () => {
    ok(badmintonSpec());
    ok(expensesSpec());
  });
  it('rejects unknown ops, unknown fields and non-object input', () => {
    expect(validateSpec(withCompute({ op: 'eval', code: '1+1' })).ok).toBe(false);
    expect(validateSpec(withCompute({ op: 'eval', code: '1+1' })).errors.join('\n')).toContain('unknown op "eval"');
    expect(validateSpec(withCompute({ op: 'col', key: 'nope' })).ok).toBe(false);
    expect(validateSpec(withCompute({ op: 'num', value: '1' })).ok).toBe(false);
    expect(validateSpec(null).ok).toBe(false);
    expect(validateSpec('{"schema":1}').ok).toBe(false);
    const extra = badmintonSpec() as any; extra.script = 'alert(1)';
    expect(validateSpec(extra).errors.join('\n')).toContain('unknown field "script"');
    const col = badmintonSpec() as any; col.tables.players.columns[0].onClick = 'x';
    expect(validateSpec(col).ok).toBe(false);
  });
  it('allows nesting up to 6 levels and rejects 7', () => {
    expect(validateSpec(withCompute(nest(6))).ok).toBe(true);
    const deep = validateSpec(withCompute(nest(7)));
    expect(deep.ok).toBe(false);
    expect(deep.errors.join('\n')).toContain('deeper than 6');
  });
  it('rejects bad keys, too many tables, columns and views, and an over-long label', () => {
    for (const bad of ['Players', '1abc', 'a-b', 'a b', '', 'x'.repeat(33)]) {
      const s = badmintonSpec() as any; s.tables[bad] = { label: 'x', columns: [{ key: 'a', label: 'A', type: 'text' }] };
      expect(validateSpec(s).ok, `table key ${bad}`).toBe(false);
    }
    const colKey = badmintonSpec() as any; colKey.tables.players.columns[0].key = 'Name';
    expect(validateSpec(colKey).ok).toBe(false);
    const tables: any = {}; for (let i = 0; i <= APP_LIMITS.tables; i++) tables[`t${i}`] = { label: 'T', columns: [{ key: 'a', label: 'A', type: 'text' }] };
    expect(validateSpec({ schema: 1, id: 'big', title: 'Big', tables, views: [{ kind: 'table', table: 't0' }] }).ok).toBe(false);
    const cols = Array.from({ length: APP_LIMITS.columns + 1 }, (_, i) => ({ key: `c${i}`, label: 'C', type: 'text' }));
    expect(validateSpec({ schema: 1, id: 'wide', title: 'Wide', tables: { t: { label: 'T', columns: cols } }, views: [{ kind: 'table', table: 't' }] }).ok).toBe(false);
    const views = Array.from({ length: APP_LIMITS.views + 1 }, () => ({ kind: 'table', table: 'players' }));
    const many = badmintonSpec() as any; many.views = views;
    expect(validateSpec(many).ok).toBe(false);
    const longLabel = badmintonSpec() as any; longLabel.title = 'x'.repeat(81);
    expect(validateSpec(longLabel).ok).toBe(false);
    const dup = badmintonSpec() as any; dup.tables.players.columns.push({ key: 'name', label: 'Again', type: 'text' });
    expect(validateSpec(dup).ok).toBe(false);
  });
  it('rejects views that point at nothing, a sum over text, and a sort by an unknown label', () => {
    const base = () => badmintonSpec() as any;
    let s = base(); s.views.push({ kind: 'table', table: 'ghosts' }); expect(validateSpec(s).ok).toBe(false);
    s = base(); s.views.push({ kind: 'stats', items: [{ label: 'x', table: 'players', metric: 'sum', column: 'name' }] }); expect(validateSpec(s).ok).toBe(false);
    s = base(); s.views.push({ kind: 'aggregate', table: 'fixtures', groupBy: 'ghost', metrics: [{ label: 'n', metric: 'count' }] }); expect(validateSpec(s).ok).toBe(false);
    s = base(); s.views.push({ kind: 'aggregate', table: 'fixtures', groupBy: 'winner', metrics: [{ label: 'n', metric: 'count' }], sort: { by: 'missing', dir: 'asc' } }); expect(validateSpec(s).ok).toBe(false);
    s = base(); s.views.push({ kind: 'html', body: '<b>x</b>' }); expect(validateSpec(s).ok).toBe(false);
  });
  it('rejects a ref to a missing column and a computed column that loops or is also a ref', () => {
    const s = badmintonSpec() as any; s.tables.fixtures.columns[0].ref = { table: 'players', column: 'ghost' };
    expect(validateSpec(s).ok).toBe(false);
    const loop = badmintonSpec() as any;
    loop.tables.fixtures.columns.push({ key: 'p', label: 'P', type: 'number', compute: { op: 'col', key: 'q' } }, { key: 'q', label: 'Q', type: 'number', compute: { op: 'col', key: 'p' } });
    expect(validateSpec(loop).errors.join('\n')).toContain('loop');
    const both = badmintonSpec() as any; both.tables.fixtures.columns[4].ref = { table: 'players', column: 'name' };
    expect(validateSpec(both).ok).toBe(false);
  });
});

describe('appSpec: rows', () => {
  const spec = ok(badmintonSpec());
  it('checks types, required cells and select options', () => {
    const e = ok(expensesSpec());
    expect(validateRows(e, 'expenses', expensesData().expenses).ok).toBe(true);
    const bad = validateRows(e, 'expenses', [{ on: '31/12/2026', category: 'Cars', amount: 'ten', paid: 'yes' }, { on: '2026-02-30', category: 'Food', amount: 1 }, { category: 'Food' }, { on: '2026-12-01', category: 'Food', amount: 1, ghost: 1 }]);
    expect(bad.ok).toBe(false);
    const text = bad.errors.map((x) => `${x.row}:${x.column}`).join(' ');
    for (const needle of ['0:on', '0:category', '0:amount', '0:paid', '1:on', '2:on', '2:amount', '3:ghost']) expect(text).toContain(needle);
  });
  it('ignores computed columns in the input and refuses more than 2,000 rows', () => {
    const r = validateRows(spec, 'fixtures', [{ player_a: 'Asha', player_b: 'Ravi', winner: 'cheat' }], { players: [{ name: 'Asha' }, { name: 'Ravi' }] });
    expect(r.ok).toBe(true);
    expect(r.rows![0]).not.toHaveProperty('winner');
    const many = Array.from({ length: APP_LIMITS.rows + 1 }, (_, i) => ({ name: `p${i}` }));
    expect(validateRows(spec, 'players', many).ok).toBe(false);
    expect(validateRows(spec, 'players', Array.from({ length: APP_LIMITS.rows }, (_, i) => ({ name: `p${i}` }))).ok).toBe(true);
  });
  it('refuses a fixture whose player is not in the players table', () => {
    const players = { players: [{ name: 'Asha' }, { name: 'Ravi' }] };
    expect(validateRows(spec, 'fixtures', [{ player_a: 'Asha', player_b: 'Ravi' }], players).ok).toBe(true);
    const r = validateRows(spec, 'fixtures', [{ player_a: 'Asha', player_b: 'Zed' }], players);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatchObject({ row: 0, column: 'player_b' });
    expect(r.errors[0].message).toContain('Zed');
  });
  it('validateAll checks every table and the refs between them', () => {
    expect(validateAll(spec, badmintonData()).ok).toBe(true);
    const data = badmintonData(); data.fixtures.push({ player_a: 'Nobody', player_b: 'Asha', score_a: 1, score_b: 2 });
    const r = validateAll(spec, data);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatchObject({ table: 'fixtures', column: 'player_a' });
    expect(validateAll(spec, { ghosts: [] }).ok).toBe(false);
  });
});

describe('appSpec: computed columns', () => {
  const spec = ok(badmintonSpec());
  it('computes the winner and the margin, and leaves them empty for an unplayed fixture', () => {
    expect(computeRow(spec, 'fixtures', { player_a: 'Asha', player_b: 'Ravi', score_a: 21, score_b: 15 })).toMatchObject({ winner: 'Asha', margin: 6 });
    expect(computeRow(spec, 'fixtures', { player_a: 'Asha', player_b: 'Ravi', score_a: 10, score_b: 21 })).toMatchObject({ winner: 'Ravi', margin: -11 });
    expect(computeRow(spec, 'fixtures', { player_a: 'Asha', player_b: 'Ravi', score_a: 20, score_b: 20 })).toMatchObject({ winner: '', margin: 0 });
    expect(computeRow(spec, 'fixtures', { player_a: 'Asha', player_b: 'Ravi', score_a: null, score_b: null })).toMatchObject({ winner: '', margin: null });
  });
  it('divides safely, concatenates, and compares with if_eq', () => {
    const s = ok({ schema: 1, id: 'calc', title: 'Calc', tables: { t: { label: 'T', columns: [
      { key: 'a', label: 'A', type: 'number' }, { key: 'b', label: 'B', type: 'number' }, { key: 'name', label: 'Name', type: 'text' },
      { key: 'ratio', label: 'Ratio', type: 'number', compute: { op: 'div', args: [{ op: 'col', key: 'a' }, { op: 'col', key: 'b' }] } },
      { key: 'label', label: 'Label', type: 'text', compute: { op: 'concat', args: [{ op: 'col', key: 'name' }, { op: 'text', value: ': ' }, { op: 'col', key: 'ratio' }] } },
      { key: 'same', label: 'Same', type: 'text', compute: { op: 'if_eq', a: { op: 'col', key: 'a' }, b: { op: 'col', key: 'b' }, then: { op: 'text', value: 'equal' }, else: { op: 'text', value: 'different' } } },
    ] } }, views: [{ kind: 'table', table: 't' }] });
    expect(computeRow(s, 't', { a: 6, b: 3, name: 'x' })).toMatchObject({ ratio: 2, label: 'x: 2', same: 'different' });
    expect(computeRow(s, 't', { a: 6, b: 0, name: 'x' })).toMatchObject({ ratio: null, label: 'x: ', same: 'different' });
    expect(computeRow(s, 't', { a: 4, b: 4 })).toMatchObject({ same: 'equal' });
  });
});

describe('appSpec: stats and aggregates', () => {
  const spec = ok(badmintonSpec());
  const standings = spec.views.find((v) => v.kind === 'aggregate') as Extract<View, { kind: 'aggregate' }>;

  it('badminton: standings are in the right order and recalculate when a score is edited', () => {
    const data = badmintonData();
    const first = aggregate(spec, standings, data);
    expect(first.groupLabel).toBe('Winner');
    expect(first.metricLabels).toEqual(['Wins', 'Points won']);
    // Asha 2 wins (21 + 21 points as player A), Meera 1, Dev 1; Ravi 0 and the unplayed fixture have no winner row.
    expect(first.rows.map((r) => r.group)).toEqual(['Asha', 'Dev', 'Meera']);
    expect(first.rows[0].values).toEqual([2, 42]);
    expect(first.rows[1].values[0]).toBe(1);
    // Ravi's unplayed match against Meera gets a score: Ravi beats Meera 21-5, so Ravi now has a win.
    data.fixtures[4] = { player_a: 'Ravi', player_b: 'Meera', score_a: 21, score_b: 5 };
    const second = aggregate(spec, standings, data);
    expect(second.rows.map((r) => r.group)).toEqual(['Asha', 'Dev', 'Meera', 'Ravi']);
    // Edit a finished score so that Dev's loss turns around: Dev beats Meera 25-21 instead.
    data.fixtures[1] = { player_a: 'Meera', player_b: 'Dev', score_a: 19, score_b: 21 };
    const third = aggregate(spec, standings, data);
    expect(third.rows.map((r) => [r.group, r.values[0]])).toEqual([['Asha', 2], ['Dev', 2], ['Ravi', 1]]);
    // Meera has no wins left, so she is not in the list; an equal count is ordered by name.
  });
  it('badminton: a stats view counts fixtures and players', () => {
    const view = spec.views.find((v) => v.kind === 'stats') as Extract<View, { kind: 'stats' }>;
    expect(stats(spec, view, badmintonData())).toEqual([{ label: 'Fixtures', value: 5 }, { label: 'Players', value: 4 }]);
  });
  it('expenses: totals per category, sorted by total, with totals and a filtered count', () => {
    const e = ok(expensesSpec());
    const per = aggregate(e, e.views.find((v) => v.kind === 'aggregate') as any, expensesData());
    expect(per.rows).toEqual([
      { group: 'Fuel', values: [4000, 2] },
      { group: 'Bills', values: [4500, 1] },
      { group: 'Food', values: [2000.5, 2] },
    ].sort((a, b) => b.values[0] - a.values[0]));
    expect(per.rows.map((r) => r.group)).toEqual(['Bills', 'Fuel', 'Food']);
    const st = stats(e, e.views.find((v) => v.kind === 'stats') as any, expensesData());
    expect(st).toEqual([{ label: 'Total spent', value: 10500.5 }, { label: 'Unpaid', value: 2 }]);
  });
  it('avg is the mean of the numbers present, 0 when there are none', () => {
    const e = ok(expensesSpec());
    const view: Extract<View, { kind: 'stats' }> = { kind: 'stats', items: [{ label: 'Average', table: 'expenses', metric: 'avg', column: 'amount' }] };
    expect(stats(e, view, expensesData())[0].value).toBe(2100.1);
    expect(stats(e, view, { expenses: [] })[0].value).toBe(0);
  });
});
