/** Two unrelated apps drawn from the same catalog (used by the appSpec, personalApps and tool tests). */
import type { AppSpec } from '../shared/appSpec';

export const badmintonSpec = (): AppSpec => ({
  schema: 1,
  id: 'badminton',
  title: 'Family badminton tournament',
  tables: {
    players: { label: 'Players', columns: [{ key: 'name', label: 'Name', type: 'text', required: true }] },
    fixtures: {
      label: 'Fixtures',
      columns: [
        { key: 'player_a', label: 'Player A', type: 'text', required: true, ref: { table: 'players', column: 'name' } },
        { key: 'player_b', label: 'Player B', type: 'text', required: true, ref: { table: 'players', column: 'name' } },
        { key: 'score_a', label: 'Score A', type: 'number' },
        { key: 'score_b', label: 'Score B', type: 'number' },
        {
          key: 'winner', label: 'Winner', type: 'text',
          compute: {
            op: 'if_gt', a: { op: 'col', key: 'score_a' }, b: { op: 'col', key: 'score_b' }, then: { op: 'col', key: 'player_a' },
            else: { op: 'if_gt', a: { op: 'col', key: 'score_b' }, b: { op: 'col', key: 'score_a' }, then: { op: 'col', key: 'player_b' }, else: { op: 'text', value: '' } },
          },
        },
        { key: 'margin', label: 'Margin', type: 'number', compute: { op: 'sub', args: [{ op: 'col', key: 'score_a' }, { op: 'col', key: 'score_b' }] } },
      ],
    },
  },
  views: [
    { kind: 'table', table: 'players', title: 'Players' },
    { kind: 'table', table: 'fixtures', title: 'Fixtures and scores' },
    { kind: 'form', table: 'fixtures', title: 'Add a fixture' },
    { kind: 'aggregate', table: 'fixtures', title: 'Standings', groupBy: 'winner', metrics: [{ label: 'Wins', metric: 'count' }, { label: 'Points won', metric: 'sum', column: 'score_a' }], sort: { by: 'Wins', dir: 'desc' } },
    { kind: 'stats', title: 'Tournament', items: [{ label: 'Fixtures', table: 'fixtures', metric: 'count' }, { label: 'Players', table: 'players', metric: 'count' }] },
  ],
});

export const badmintonData = () => ({
  players: [{ name: 'Asha' }, { name: 'Ravi' }, { name: 'Meera' }, { name: 'Dev' }],
  fixtures: [
    { player_a: 'Asha', player_b: 'Ravi', score_a: 21, score_b: 15 },
    { player_a: 'Meera', player_b: 'Dev', score_a: 21, score_b: 19 },
    { player_a: 'Asha', player_b: 'Meera', score_a: 21, score_b: 18 },
    { player_a: 'Ravi', player_b: 'Dev', score_a: 12, score_b: 21 },
    { player_a: 'Ravi', player_b: 'Meera', score_a: null, score_b: null },
  ],
});

export const expensesSpec = (): AppSpec => ({
  schema: 1,
  id: 'household_expenses',
  title: 'Household expenses',
  tables: {
    expenses: {
      label: 'Expenses',
      columns: [
        { key: 'on', label: 'Date', type: 'date', required: true },
        { key: 'category', label: 'Category', type: 'select', options: ['Food', 'Fuel', 'Bills'], required: true },
        { key: 'amount', label: 'Amount', type: 'number', required: true },
        { key: 'paid', label: 'Paid', type: 'bool' },
      ],
    },
  },
  views: [
    { kind: 'form', table: 'expenses' },
    { kind: 'table', table: 'expenses' },
    { kind: 'aggregate', table: 'expenses', title: 'Per category', groupBy: 'category', metrics: [{ label: 'Total', metric: 'sum', column: 'amount' }, { label: 'Entries', metric: 'count' }], sort: { by: 'Total', dir: 'desc' } },
    { kind: 'stats', items: [{ label: 'Total spent', table: 'expenses', metric: 'sum', column: 'amount' }, { label: 'Unpaid', table: 'expenses', metric: 'count', where: { column: 'paid', equals: false } }] },
  ],
});

export const expensesData = () => ({
  expenses: [
    { on: '2026-12-01', category: 'Food', amount: 1200, paid: true },
    { on: '2026-12-02', category: 'Fuel', amount: 3000, paid: true },
    { on: '2026-12-03', category: 'Food', amount: 800.5, paid: false },
    { on: '2026-12-04', category: 'Bills', amount: 4500, paid: false },
    { on: '2026-12-05', category: 'Fuel', amount: 1000, paid: true },
  ],
});
