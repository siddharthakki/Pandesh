/**
 * Typed app renderer, the data side (Instant App Materialization, first slice).
 *
 * An app is a DECLARATIVE spec: tables with typed columns, and views drawn from a fixed catalog (table, form, stats,
 * aggregate). A computed column is a small JSON expression tree evaluated here, never code: nothing in this file (or in the
 * renderer that draws it) evaluates a string, builds a function or writes HTML. The model proposes a spec; this module
 * validates it strictly, and the same pure functions compute rows, stats and groupings in Core and in the window.
 */

export type ColumnType = 'text' | 'number' | 'date' | 'bool' | 'select';
export type Cell = string | number | boolean | null;
export type Row = Record<string, Cell>;
export type AppData = Record<string, Row[]>;

export type Expr =
  | { op: 'col'; key: string }
  | { op: 'num'; value: number }
  | { op: 'text'; value: string }
  | { op: 'add' | 'sub' | 'mul' | 'div'; args: [Expr, Expr] }
  | { op: 'if_gt' | 'if_eq'; a: Expr; b: Expr; then: Expr; else: Expr }
  | { op: 'concat'; args: Expr[] };

export interface Column {
  key: string;
  label: string;
  type: ColumnType;
  options?: string[];
  required?: boolean;
  ref?: { table: string; column: string };
  compute?: Expr;
}

export type Metric = 'count' | 'sum' | 'avg';

export type View =
  | { kind: 'table'; table: string; title?: string }
  | { kind: 'form'; table: string; title?: string }
  | { kind: 'stats'; title?: string; items: Array<{ label: string; table: string; metric: Metric; column?: string; where?: { column: string; equals: string | number | boolean } }> }
  | { kind: 'aggregate'; title?: string; table: string; groupBy: string; metrics: Array<{ label: string; metric: Metric; column?: string }>; sort?: { by: string; dir: 'desc' | 'asc' } };

export interface AppSpec {
  schema: 1;
  id: string;
  title: string;
  tables: Record<string, { label: string; columns: Column[] }>;
  views: View[];
}

export const APP_LIMITS = {
  tables: 8, columns: 20, views: 12, rows: 2000, exprDepth: 6, exprNodes: 120, label: 80, text: 500, options: 50, statsItems: 12, metrics: 8,
} as const;

export const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLUMN_TYPES: readonly ColumnType[] = ['text', 'number', 'date', 'bool', 'select'];
const METRICS: readonly Metric[] = ['count', 'sum', 'avg'];
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isDate = (s: string): boolean => {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], where: string, errors: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${where}: unknown field "${k}"`);
}
function label(v: unknown, where: string, errors: string[], optional = false): string | undefined {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || !v.trim()) { errors.push(`${where}: a non-empty text of at most ${APP_LIMITS.label} characters is required`); return undefined; }
  if (v.length > APP_LIMITS.label) { errors.push(`${where}: longer than ${APP_LIMITS.label} characters`); return undefined; }
  return v;
}

// ---------------------------------------------------------------------------------------------------------- expressions

const ARITH = ['add', 'sub', 'mul', 'div'] as const;

/** Validates an expression tree; `columns` are the keys of the table it computes over. Returns the clean tree. */
function parseExpr(x: unknown, columns: ReadonlySet<string>, where: string, errors: string[], state: { nodes: number }, depth = 1): Expr | null {
  if (depth > APP_LIMITS.exprDepth) { errors.push(`${where}: nested deeper than ${APP_LIMITS.exprDepth} levels`); return null; }
  if (++state.nodes > APP_LIMITS.exprNodes) { errors.push(`${where}: more than ${APP_LIMITS.exprNodes} expression nodes`); return null; }
  if (!isObj(x) || typeof x.op !== 'string') { errors.push(`${where}: an expression is an object with an "op"`); return null; }
  const op = x.op;
  if (op === 'col') {
    onlyKeys(x, ['op', 'key'], where, errors);
    if (typeof x.key !== 'string' || !columns.has(x.key)) { errors.push(`${where}: column "${String(x.key)}" does not exist in this table`); return null; }
    return { op: 'col', key: x.key };
  }
  if (op === 'num') {
    onlyKeys(x, ['op', 'value'], where, errors);
    if (typeof x.value !== 'number' || !Number.isFinite(x.value)) { errors.push(`${where}: "num" needs a finite number`); return null; }
    return { op: 'num', value: x.value };
  }
  if (op === 'text') {
    onlyKeys(x, ['op', 'value'], where, errors);
    if (typeof x.value !== 'string' || x.value.length > APP_LIMITS.text) { errors.push(`${where}: "text" needs a text of at most ${APP_LIMITS.text} characters`); return null; }
    return { op: 'text', value: x.value };
  }
  if ((ARITH as readonly string[]).includes(op)) {
    onlyKeys(x, ['op', 'args'], where, errors);
    if (!Array.isArray(x.args) || x.args.length !== 2) { errors.push(`${where}: "${op}" needs exactly two args`); return null; }
    const a = parseExpr(x.args[0], columns, `${where}.args[0]`, errors, state, depth + 1);
    const b = parseExpr(x.args[1], columns, `${where}.args[1]`, errors, state, depth + 1);
    return a && b ? { op: op as typeof ARITH[number], args: [a, b] } : null;
  }
  if (op === 'if_gt' || op === 'if_eq') {
    onlyKeys(x, ['op', 'a', 'b', 'then', 'else'], where, errors);
    const parts = (['a', 'b', 'then', 'else'] as const).map((k) => parseExpr(x[k], columns, `${where}.${k}`, errors, state, depth + 1));
    return parts.every(Boolean) ? { op, a: parts[0]!, b: parts[1]!, then: parts[2]!, else: parts[3]! } : null;
  }
  if (op === 'concat') {
    onlyKeys(x, ['op', 'args'], where, errors);
    if (!Array.isArray(x.args) || x.args.length < 1 || x.args.length > 8) { errors.push(`${where}: "concat" needs 1 to 8 args`); return null; }
    const args = x.args.map((a, i) => parseExpr(a, columns, `${where}.args[${i}]`, errors, state, depth + 1));
    return args.every(Boolean) ? { op: 'concat', args: args as Expr[] } : null;
  }
  errors.push(`${where}: unknown op "${op.slice(0, 40)}"`);
  return null;
}

function exprColumns(e: Expr, into: Set<string>): void {
  switch (e.op) {
    case 'col': into.add(e.key); break;
    case 'num': case 'text': break;
    case 'add': case 'sub': case 'mul': case 'div': case 'concat': for (const a of e.args) exprColumns(a, into); break;
    case 'if_gt': case 'if_eq': for (const a of [e.a, e.b, e.then, e.else]) exprColumns(a, into); break;
  }
}

type Value = string | number | boolean | null;

/** Evaluates an expression over one row. Arithmetic on anything but numbers gives null; division by zero gives null. */
function evalExpr(e: Expr, get: (key: string) => Value): Value {
  switch (e.op) {
    case 'col': return get(e.key);
    case 'num': return e.value;
    case 'text': return e.value;
    case 'add': case 'sub': case 'mul': case 'div': {
      const a = evalExpr(e.args[0], get); const b = evalExpr(e.args[1], get);
      if (typeof a !== 'number' || typeof b !== 'number') return null;
      const r = e.op === 'add' ? a + b : e.op === 'sub' ? a - b : e.op === 'mul' ? a * b : (b === 0 ? NaN : a / b);
      return Number.isFinite(r) ? r : null;
    }
    case 'if_gt': {
      const a = evalExpr(e.a, get); const b = evalExpr(e.b, get);
      return typeof a === 'number' && typeof b === 'number' && a > b ? evalExpr(e.then, get) : evalExpr(e.else, get);
    }
    case 'if_eq': {
      const a = evalExpr(e.a, get); const b = evalExpr(e.b, get);
      return a !== null && b !== null && a === b ? evalExpr(e.then, get) : evalExpr(e.else, get);
    }
    case 'concat': return e.args.map((a) => { const v = evalExpr(a, get); return v === null ? '' : String(v); }).join('');
  }
}

// -------------------------------------------------------------------------------------------------------------- spec

export interface SpecValidation { ok: boolean; spec?: AppSpec; errors: string[] }

export function validateSpec(x: unknown): SpecValidation {
  const errors: string[] = [];
  if (!isObj(x)) return { ok: false, errors: ['the spec must be an object'] };
  onlyKeys(x, ['schema', 'id', 'title', 'tables', 'views'], 'spec', errors);
  if (x.schema !== 1) errors.push('spec.schema must be 1');
  if (typeof x.id !== 'string' || !KEY_RE.test(x.id)) errors.push('spec.id must be a lowercase key like "badminton_2026" (letters, digits, underscore; max 32)');
  const title = label(x.title, 'spec.title', errors);
  const tables: AppSpec['tables'] = {};
  if (!isObj(x.tables)) errors.push('spec.tables must be an object of tables');
  else {
    const keys = Object.keys(x.tables);
    if (keys.length < 1) errors.push('spec.tables needs at least one table');
    if (keys.length > APP_LIMITS.tables) errors.push(`spec.tables: at most ${APP_LIMITS.tables} tables`);
    for (const tk of keys.slice(0, APP_LIMITS.tables)) {
      const where = `tables.${tk.slice(0, 40)}`;
      if (!KEY_RE.test(tk)) { errors.push(`${where}: table keys look like "players" (a-z, 0-9, underscore; max 32)`); continue; }
      const t = (x.tables as Record<string, unknown>)[tk];
      if (!isObj(t)) { errors.push(`${where}: must be an object`); continue; }
      onlyKeys(t, ['label', 'columns'], where, errors);
      const tl = label(t.label, `${where}.label`, errors);
      if (!Array.isArray(t.columns) || t.columns.length < 1) { errors.push(`${where}.columns: at least one column is required`); continue; }
      if (t.columns.length > APP_LIMITS.columns) errors.push(`${where}.columns: at most ${APP_LIMITS.columns} columns`);
      const cols: Column[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < Math.min(t.columns.length, APP_LIMITS.columns); i++) {
        const cw = `${where}.columns[${i}]`;
        const c = t.columns[i];
        if (!isObj(c)) { errors.push(`${cw}: must be an object`); continue; }
        onlyKeys(c, ['key', 'label', 'type', 'options', 'required', 'ref', 'compute'], cw, errors);
        if (typeof c.key !== 'string' || !KEY_RE.test(c.key)) { errors.push(`${cw}.key: a key like "score_a" is required`); continue; }
        if (seen.has(c.key)) { errors.push(`${cw}.key: "${c.key}" is used twice`); continue; }
        seen.add(c.key);
        const cl = label(c.label, `${cw}.label`, errors);
        if (typeof c.type !== 'string' || !COLUMN_TYPES.includes(c.type as ColumnType)) { errors.push(`${cw}.type: one of ${COLUMN_TYPES.join(', ')}`); continue; }
        const col: Column = { key: c.key, label: cl ?? c.key, type: c.type as ColumnType };
        if (c.type === 'select') {
          if (!Array.isArray(c.options) || c.options.length < 1 || c.options.length > APP_LIMITS.options || !c.options.every((o) => typeof o === 'string' && o.length > 0 && o.length <= APP_LIMITS.label)) errors.push(`${cw}.options: 1 to ${APP_LIMITS.options} non-empty texts are required for a select`);
          else col.options = [...c.options as string[]];
        } else if (c.options !== undefined) errors.push(`${cw}.options: only a select has options`);
        if (c.required !== undefined) { if (typeof c.required !== 'boolean') errors.push(`${cw}.required must be true or false`); else if (c.required) col.required = true; }
        if (c.ref !== undefined) {
          if (!isObj(c.ref) || typeof c.ref.table !== 'string' || typeof c.ref.column !== 'string') errors.push(`${cw}.ref: {table, column} is required`);
          else { onlyKeys(c.ref, ['table', 'column'], `${cw}.ref`, errors); col.ref = { table: c.ref.table, column: c.ref.column }; }
        }
        if (c.compute !== undefined) col.compute = c.compute as Expr; // parsed below, once every column key is known
        cols.push(col);
      }
      if (tl !== undefined) tables[tk] = { label: tl, columns: cols };
      else tables[tk] = { label: tk, columns: cols };
    }
  }

  // Second pass: expressions, refs and cycles (every table and column key is known now).
  for (const [tk, t] of Object.entries(tables)) {
    const keys = new Set(t.columns.map((c) => c.key));
    const deps = new Map<string, Set<string>>();
    for (const col of t.columns) {
      const cw = `tables.${tk}.columns.${col.key}`;
      if (col.compute !== undefined) {
        if (col.type === 'bool' || col.type === 'select') errors.push(`${cw}: a computed column is text, number or date`);
        if (col.required || col.ref || col.options) errors.push(`${cw}: a computed column cannot be required, a ref or have options`);
        const parsed = parseExpr(col.compute, keys, `${cw}.compute`, errors, { nodes: 0 });
        if (parsed) {
          col.compute = parsed;
          const used = new Set<string>(); exprColumns(parsed, used);
          if (used.has(col.key)) errors.push(`${cw}.compute: a column cannot use itself`);
          deps.set(col.key, used);
        } else delete col.compute;
      }
      if (col.ref) {
        const target = tables[col.ref.table]?.columns.find((c) => c.key === col.ref!.column);
        if (!target) errors.push(`${cw}.ref: ${col.ref.table}.${col.ref.column} does not exist`);
        else if (target.type === 'bool') errors.push(`${cw}.ref: cannot point at a yes/no column`);
      }
    }
    // A computed column may use other computed columns, but never in a loop.
    const state = new Map<string, 1 | 2>();
    const visit = (k: string): boolean => {
      if (state.get(k) === 2) return false;
      if (state.get(k) === 1) return true;
      state.set(k, 1);
      for (const d of deps.get(k) ?? []) if (deps.has(d) && visit(d)) return true;
      state.set(k, 2);
      return false;
    };
    for (const k of deps.keys()) if (visit(k)) { errors.push(`tables.${tk}: computed columns use each other in a loop (${k})`); break; }
  }

  const views: View[] = [];
  if (!Array.isArray(x.views) || x.views.length < 1) errors.push('spec.views: at least one view is required');
  else {
    if (x.views.length > APP_LIMITS.views) errors.push(`spec.views: at most ${APP_LIMITS.views} views`);
    const colOf = (table: string, key: unknown) => tables[table]?.columns.find((c) => c.key === key);
    x.views.slice(0, APP_LIMITS.views).forEach((v, i) => {
      const vw = `views[${i}]`;
      if (!isObj(v) || typeof v.kind !== 'string') { errors.push(`${vw}: a view is an object with a "kind"`); return; }
      const vt = v.title === undefined ? undefined : label(v.title, `${vw}.title`, errors);
      const needTable = (): string | null => {
        if (typeof v.table !== 'string' || !tables[v.table]) { errors.push(`${vw}.table: "${String(v.table).slice(0, 40)}" is not a table of this app`); return null; }
        return v.table;
      };
      const metricOf = (m: Record<string, unknown>, mw: string, table: string): { metric: Metric; column?: string } | null => {
        if (typeof m.metric !== 'string' || !METRICS.includes(m.metric as Metric)) { errors.push(`${mw}.metric: one of ${METRICS.join(', ')}`); return null; }
        if (m.metric === 'count') return m.column === undefined ? { metric: 'count' } : (colOf(table, m.column) ? { metric: 'count', column: m.column as string } : (errors.push(`${mw}.column: unknown column`), null));
        const c = colOf(table, m.column);
        if (!c || c.type !== 'number') { errors.push(`${mw}.column: a number column of "${table}" is required for ${m.metric}`); return null; }
        return { metric: m.metric as Metric, column: c.key };
      };
      if (v.kind === 'table' || v.kind === 'form') {
        onlyKeys(v, ['kind', 'table', 'title'], vw, errors);
        const table = needTable();
        if (table) views.push(vt ? { kind: v.kind, table, title: vt } : { kind: v.kind, table });
      } else if (v.kind === 'stats') {
        onlyKeys(v, ['kind', 'title', 'items'], vw, errors);
        if (!Array.isArray(v.items) || v.items.length < 1 || v.items.length > APP_LIMITS.statsItems) { errors.push(`${vw}.items: 1 to ${APP_LIMITS.statsItems} items`); return; }
        const items: Extract<View, { kind: 'stats' }>['items'] = [];
        v.items.forEach((it, j) => {
          const iw = `${vw}.items[${j}]`;
          if (!isObj(it)) { errors.push(`${iw}: must be an object`); return; }
          onlyKeys(it, ['label', 'table', 'metric', 'column', 'where'], iw, errors);
          const l = label(it.label, `${iw}.label`, errors);
          if (typeof it.table !== 'string' || !tables[it.table]) { errors.push(`${iw}.table: not a table of this app`); return; }
          const m = metricOf(it, iw, it.table);
          let where: { column: string; equals: string | number | boolean } | undefined;
          if (it.where !== undefined) {
            if (!isObj(it.where) || !colOf(it.table, it.where.column) || !['string', 'number', 'boolean'].includes(typeof it.where.equals)) errors.push(`${iw}.where: {column, equals} with a known column and a text, number or yes/no value`);
            else { onlyKeys(it.where, ['column', 'equals'], `${iw}.where`, errors); where = { column: it.where.column as string, equals: it.where.equals as string | number | boolean }; }
          }
          if (l && m) items.push({ label: l, table: it.table, metric: m.metric, ...(m.column ? { column: m.column } : {}), ...(where ? { where } : {}) });
        });
        views.push(vt ? { kind: 'stats', title: vt, items } : { kind: 'stats', items });
      } else if (v.kind === 'aggregate') {
        onlyKeys(v, ['kind', 'title', 'table', 'groupBy', 'metrics', 'sort'], vw, errors);
        const table = needTable();
        if (!table) return;
        if (!colOf(table, v.groupBy)) { errors.push(`${vw}.groupBy: "${String(v.groupBy).slice(0, 40)}" is not a column of ${table}`); return; }
        if (!Array.isArray(v.metrics) || v.metrics.length < 1 || v.metrics.length > APP_LIMITS.metrics) { errors.push(`${vw}.metrics: 1 to ${APP_LIMITS.metrics} metrics`); return; }
        const metrics: Extract<View, { kind: 'aggregate' }>['metrics'] = [];
        v.metrics.forEach((m, j) => {
          const mw = `${vw}.metrics[${j}]`;
          if (!isObj(m)) { errors.push(`${mw}: must be an object`); return; }
          onlyKeys(m, ['label', 'metric', 'column'], mw, errors);
          const l = label(m.label, `${mw}.label`, errors); const r = metricOf(m, mw, table);
          if (l && r) metrics.push({ label: l, metric: r.metric, ...(r.column ? { column: r.column } : {}) });
        });
        let sort: { by: string; dir: 'desc' | 'asc' } | undefined;
        if (v.sort !== undefined) {
          const so = v.sort;
          if (!isObj(so) || (so.dir !== 'desc' && so.dir !== 'asc') || typeof so.by !== 'string' || !metrics.some((m) => m.label === so.by)) errors.push(`${vw}.sort: {by: one of the metric labels, dir: "desc" or "asc"}`);
          else sort = { by: so.by, dir: so.dir };
        }
        views.push({ kind: 'aggregate', ...(vt ? { title: vt } : {}), table, groupBy: v.groupBy as string, metrics, ...(sort ? { sort } : {}) });
      } else errors.push(`${vw}.kind: "${v.kind.slice(0, 40)}" is not a view (table, form, stats, aggregate)`);
    });
  }
  if (errors.length || title === undefined) return { ok: false, errors: errors.length ? errors : ['the spec is invalid'] };
  return { ok: true, spec: { schema: 1, id: x.id as string, title, tables, views }, errors: [] };
}

// --------------------------------------------------------------------------------------------------------------- rows

/** Fills the computed columns of one row (the stored cells are never changed; a copy is returned). */
export function computeRow(spec: AppSpec, table: string, row: Row): Row {
  const t = spec.tables[table];
  if (!t) return { ...row };
  const byKey = new Map(t.columns.map((c) => [c.key, c]));
  const out: Row = { ...row };
  const done = new Set<string>();
  const resolving = new Set<string>();
  const get = (key: string): Cell => {
    const c = byKey.get(key);
    if (!c) return null;
    if (!c.compute) return out[key] ?? null;
    if (done.has(key)) return out[key] ?? null;
    if (resolving.has(key)) return null; // a loop (validateSpec refuses these)
    resolving.add(key);
    const v = evalExpr(c.compute, get);
    resolving.delete(key);
    out[key] = c.type === 'number' ? (typeof v === 'number' ? v : null) : (v === null ? null : String(v));
    done.add(key);
    return out[key];
  };
  for (const c of t.columns) if (c.compute) get(c.key);
  return out;
}

const computedRows = (spec: AppSpec, table: string, data: AppData): Row[] => (data[table] ?? []).map((r) => computeRow(spec, table, r));

export interface RowIssue { row: number; column?: string; message: string }
export interface RowValidation { ok: boolean; rows?: Row[]; errors: RowIssue[] }

/**
 * Types, required cells, select options and refs for the whole row set of one table. Computed columns are ignored in the
 * input (they are derived). `data` supplies the other tables for ref checks; this table's own rows are the ones given.
 */
export function validateRows(spec: AppSpec, table: string, rows: unknown, data: AppData = {}, opts: { skipRefs?: boolean } = {}): RowValidation {
  const t = spec.tables[table];
  if (!t) return { ok: false, errors: [{ row: -1, message: `"${table}" is not a table of this app` }] };
  if (!Array.isArray(rows)) return { ok: false, errors: [{ row: -1, message: 'rows must be a list' }] };
  if (rows.length > APP_LIMITS.rows) return { ok: false, errors: [{ row: -1, message: `at most ${APP_LIMITS.rows} rows per table` }] };
  const errors: RowIssue[] = [];
  const clean: Row[] = [];
  rows.forEach((raw, i) => {
    if (!isObj(raw)) { errors.push({ row: i, message: 'a row must be an object' }); return; }
    const out: Row = {};
    for (const k of Object.keys(raw)) if (!t.columns.some((c) => c.key === k)) errors.push({ row: i, column: k, message: `unknown column "${k.slice(0, 40)}"` });
    for (const c of t.columns) {
      if (c.compute) continue;
      const v = raw[c.key];
      const empty = v === undefined || v === null || v === '';
      if (empty) {
        if (c.required) errors.push({ row: i, column: c.key, message: `${c.label} is required` });
        out[c.key] = null;
        continue;
      }
      switch (c.type) {
        case 'text':
          if (typeof v !== 'string') errors.push({ row: i, column: c.key, message: `${c.label} must be text` });
          else if (v.length > APP_LIMITS.text) errors.push({ row: i, column: c.key, message: `${c.label} is longer than ${APP_LIMITS.text} characters` });
          else out[c.key] = v;
          break;
        case 'number':
          if (typeof v !== 'number' || !Number.isFinite(v)) errors.push({ row: i, column: c.key, message: `${c.label} must be a number` });
          else out[c.key] = v;
          break;
        case 'date':
          if (typeof v !== 'string' || !isDate(v)) errors.push({ row: i, column: c.key, message: `${c.label} must be a date like 2026-12-31` });
          else out[c.key] = v;
          break;
        case 'bool':
          if (typeof v !== 'boolean') errors.push({ row: i, column: c.key, message: `${c.label} must be yes or no` });
          else out[c.key] = v;
          break;
        case 'select':
          if (typeof v !== 'string' || !(c.options ?? []).includes(v)) errors.push({ row: i, column: c.key, message: `${c.label} must be one of: ${(c.options ?? []).join(', ')}` });
          else out[c.key] = v;
          break;
      }
    }
    clean.push(out);
  });
  // Refs: the value must exist in the referenced table's column (this table's new rows count when it points at itself).
  for (const c of t.columns) {
    if (!c.ref || opts.skipRefs) continue;
    const source = c.ref.table === table ? clean : computedRows(spec, c.ref.table, data);
    const allowed = new Set(source.map((r) => r[c.ref!.column]).filter((v) => v !== null && v !== undefined && v !== '').map((v) => String(v)));
    clean.forEach((r, i) => {
      const v = r[c.key];
      if (v !== null && v !== undefined && !allowed.has(String(v))) errors.push({ row: i, column: c.key, message: `${c.label} "${String(v).slice(0, 40)}" is not in ${spec.tables[c.ref!.table]?.label ?? c.ref!.table}` });
    });
  }
  return errors.length ? { ok: false, errors } : { ok: true, rows: clean, errors: [] };
}

/** Every table's rows against the spec, refs included (used for seed data and after any edit that could orphan a ref). */
export function validateAll(spec: AppSpec, data: unknown): { ok: boolean; data?: AppData; errors: Array<RowIssue & { table: string }> } {
  const errors: Array<RowIssue & { table: string }> = [];
  const out: AppData = {};
  const src = isObj(data) ? data : {};
  for (const k of Object.keys(src)) if (!spec.tables[k]) errors.push({ table: k, row: -1, message: `"${k.slice(0, 40)}" is not a table of this app` });
  // Shape first (no refs), then refs against the cleaned rows of every table.
  for (const tk of Object.keys(spec.tables)) {
    const r = validateRows(spec, tk, src[tk] ?? [], {}, { skipRefs: true });
    if (r.ok) out[tk] = r.rows ?? []; else for (const e of r.errors) errors.push({ table: tk, ...e });
  }
  if (errors.length) return { ok: false, errors };
  for (const tk of Object.keys(spec.tables)) {
    const r = validateRows(spec, tk, out[tk], out);
    if (!r.ok) for (const e of r.errors) errors.push({ table: tk, ...e });
  }
  return errors.length ? { ok: false, errors } : { ok: true, data: out, errors: [] };
}

// ------------------------------------------------------------------------------------------------------ stats, groups

const inputOf = (c: Row, key: string | undefined): number | null => (key && typeof c[key] === 'number' ? c[key] as number : null);

function measure(rows: Row[], metric: Metric, column: string | undefined): number {
  if (metric === 'count') return column ? rows.filter((r) => r[column] !== null && r[column] !== undefined && r[column] !== '').length : rows.length;
  const nums = rows.map((r) => inputOf(r, column)).filter((n): n is number => n !== null);
  if (nums.length === 0) return 0;
  const sum = nums.reduce((a, b) => a + b, 0);
  return metric === 'sum' ? sum : sum / nums.length;
}

/** The values of a stats view, in item order. */
export function stats(spec: AppSpec, view: Extract<View, { kind: 'stats' }>, data: AppData): Array<{ label: string; value: number }> {
  return view.items.map((it) => {
    let rows = computedRows(spec, it.table, data);
    if (it.where) { const w = it.where; rows = rows.filter((r) => r[w.column] === w.equals || String(r[w.column]) === String(w.equals)); }
    return { label: it.label, value: round(measure(rows, it.metric, it.column)) };
  });
}

export interface AggregateResult { groupLabel: string; metricLabels: string[]; rows: Array<{ group: string; values: number[] }> }

/** Groups a table (computed columns allowed as the key), skips rows with no group value, and sorts as the view asks. */
export function aggregate(spec: AppSpec, view: Extract<View, { kind: 'aggregate' }>, data: AppData): AggregateResult {
  const t = spec.tables[view.table];
  const groups = new Map<string, Row[]>();
  for (const r of computedRows(spec, view.table, data)) {
    const g = r[view.groupBy];
    if (g === null || g === undefined || g === '') continue;
    const key = String(g);
    const list = groups.get(key); if (list) list.push(r); else groups.set(key, [r]);
  }
  const rows = [...groups.entries()].map(([group, list]) => ({ group, values: view.metrics.map((m) => round(measure(list, m.metric, m.column))) }));
  if (view.sort) {
    const idx = view.metrics.findIndex((m) => m.label === view.sort!.by);
    const dir = view.sort.dir === 'asc' ? 1 : -1;
    if (idx >= 0) rows.sort((a, b) => (a.values[idx] - b.values[idx]) * dir || a.group.localeCompare(b.group));
  }
  return { groupLabel: t?.columns.find((c) => c.key === view.groupBy)?.label ?? view.groupBy, metricLabels: view.metrics.map((m) => m.label), rows };
}

function round(n: number): number { return Math.round(n * 1e6) / 1e6; }

/** One short line per table for a tool result or a card. */
export function rowCounts(spec: AppSpec, data: AppData): Record<string, number> {
  return Object.fromEntries(Object.keys(spec.tables).map((k) => [k, (data[k] ?? []).length]));
}
