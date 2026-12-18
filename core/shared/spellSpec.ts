/**
 * Spell Forge (directive Room #403, feature 4): a learned procedure as a TYPED, declarative file-organizing spell.
 *
 * A spell is data, never code: which files it takes, which fields it reads from each file (one bounded regular expression
 * per field), where each file goes (a path template made only of field placeholders) and whether it is moved or copied.
 * Core plans, runs and checks it deterministically (core/runtime/spellForge.ts) with no model call, so a warm run costs
 * no inference. Validation here refuses anything outside the catalog.
 */
export const SPELL_SCHEMA = 1;
export const SPELL_EXTENSIONS = ['.txt', '.md', '.csv', '.pdf', '.docx'] as const;
export const MAX_SPELL_FIELDS = 10;
export const MAX_PATTERN = 200;
export const MAX_TEMPLATE = 200;
export const MAX_SPELL_FILES = 500;
const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const BUILTIN = new Set(['name', 'stem', 'ext']);

/** from: the file's text, its name, or its last-modified date as YYYY-MM-DD (so "by month" is a pattern like (\d{4}-\d{2})). */
export interface SpellField { key: string; from: 'content' | 'name' | 'modified'; pattern: string; required: boolean; format?: 'text' | 'year' | 'slug' }
export interface SpellSpec {
  schema: 1;
  id: string;
  title: string;
  match: { extensions: string[] };
  fields: SpellField[];
  /** Folder under the output folder, e.g. "{vendor}/{year}". */
  destination: string;
  /** New file name; default "{name}" (the original). */
  rename?: string;
  action: 'move' | 'copy';
  /** Optional CSV written to the output folder listing what went where. */
  summary?: { file: string; columns: string[] };
}

export type SpellCheck = { ok: true; value: SpellSpec } | { ok: false; errors: string[] };

const placeholders = (t: string): string[] => [...t.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((m) => m[1]!);

function checkTemplate(t: unknown, what: string, keys: Set<string>, errors: string[]): string | undefined {
  if (typeof t !== 'string' || !t.trim() || t.length > MAX_TEMPLATE) { errors.push(`${what} must be a template of at most ${MAX_TEMPLATE} characters`); return undefined; }
  if (/^\s*\//.test(t) || /[\\:*?"<>|]|\.\./.test(t.replace(/\{[a-z0-9_]+\}/g, ''))) errors.push(`${what} may use only plain folder names separated by "/" and {field} placeholders`);
  const stray = t.replace(/\{[a-z][a-z0-9_]*\}/g, '');
  if (/[{}]/.test(stray)) errors.push(`${what} has a broken placeholder`);
  for (const p of placeholders(t)) if (!keys.has(p)) errors.push(`${what} uses {${p}}, which is not a field (fields: ${[...keys].join(', ')})`);
  return t;
}

export function validateSpell(raw: unknown): SpellCheck {
  const errors: string[] = [];
  const s = raw as Record<string, unknown>;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return { ok: false, errors: ['spec must be an object'] };
  const allowed = new Set(['schema', 'id', 'title', 'match', 'fields', 'destination', 'rename', 'action', 'summary']);
  for (const k of Object.keys(s)) if (!allowed.has(k)) errors.push(`unknown field "${k}"`);
  if (s.schema !== SPELL_SCHEMA) errors.push('schema must be 1');
  if (typeof s.id !== 'string' || !KEY.test(s.id)) errors.push('id must match ^[a-z][a-z0-9_]{0,31}$');
  if (typeof s.title !== 'string' || !s.title.trim() || s.title.length > 80) errors.push('title must be 1 to 80 characters');
  const match = s.match as Record<string, unknown> | undefined;
  const exts = Array.isArray(match?.extensions) ? match!.extensions.map((e) => String(e).toLowerCase()) : [];
  if (exts.length === 0 || exts.some((e) => !(SPELL_EXTENSIONS as readonly string[]).includes(e))) errors.push(`match.extensions must list some of ${SPELL_EXTENSIONS.join(', ')}`);
  const fields: SpellField[] = [];
  const keys = new Set(BUILTIN);
  if (!Array.isArray(s.fields) || s.fields.length === 0 || s.fields.length > MAX_SPELL_FIELDS) errors.push(`fields must have 1 to ${MAX_SPELL_FIELDS} entries`);
  else for (const [i, f] of (s.fields as Array<Record<string, unknown>>).entries()) {
    const where = `fields[${i}]`;
    if (!f || typeof f !== 'object') { errors.push(`${where} must be an object`); continue; }
    for (const k of Object.keys(f)) if (!['key', 'from', 'pattern', 'required', 'format'].includes(k)) errors.push(`${where}: unknown field "${k}"`);
    if (typeof f.key !== 'string' || !KEY.test(f.key) || BUILTIN.has(f.key) || keys.has(f.key)) { errors.push(`${where}.key must be a new lowercase key (not name, stem or ext)`); continue; }
    if (f.from !== 'content' && f.from !== 'name' && f.from !== 'modified') errors.push(`${where}.from must be "content", "name" or "modified"`);
    if (typeof f.pattern !== 'string' || !f.pattern || f.pattern.length > MAX_PATTERN) { errors.push(`${where}.pattern must be a regular expression of at most ${MAX_PATTERN} characters`); continue; }
    try {
      const re = new RegExp(f.pattern, 'm');
      const groups = new RegExp(`${re.source}|`).exec('')!.length - 1;
      if (groups !== 1) errors.push(`${where}.pattern must have exactly one capture group (it has ${groups})`);
    } catch (err) { errors.push(`${where}.pattern is not a valid regular expression: ${(err as Error).message}`); continue; }
    if (f.format !== undefined && !['text', 'year', 'slug'].includes(String(f.format))) errors.push(`${where}.format must be text, year or slug`);
    keys.add(f.key);
    fields.push({ key: f.key, from: f.from as SpellField['from'], pattern: f.pattern, required: f.required === true, ...(f.format ? { format: f.format as SpellField['format'] } : {}) });
  }
  const destination = checkTemplate(s.destination, 'destination', keys, errors);
  const rename = s.rename === undefined ? undefined : checkTemplate(s.rename, 'rename', keys, errors);
  if (rename !== undefined && rename.includes('/')) errors.push('rename is a file name, without "/"');
  if (s.action !== 'move' && s.action !== 'copy') errors.push('action must be "move" or "copy"');
  let summary: SpellSpec['summary'];
  if (s.summary !== undefined) {
    const sm = s.summary as Record<string, unknown>;
    const cols = Array.isArray(sm?.columns) ? sm.columns.map(String) : [];
    if (typeof sm?.file !== 'string' || !/^[A-Za-z0-9 _.-]{1,60}\.csv$/.test(sm.file)) errors.push('summary.file must be a plain .csv file name');
    if (cols.length === 0 || cols.some((c) => !keys.has(c) && c !== 'destination')) errors.push('summary.columns must be field keys, name, stem, ext or destination');
    summary = { file: String(sm?.file), columns: cols };
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { schema: 1, id: s.id as string, title: (s.title as string).trim(), match: { extensions: exts }, fields, destination: destination!, ...(rename ? { rename } : {}), action: s.action as SpellSpec['action'], ...(summary ? { summary } : {}) } };
}

/** Normalizes an extracted value into one safe path segment (or a year). Empty means "not found". */
export function formatValue(raw: string, format: SpellField['format']): string {
  const v = raw.replace(/\s+/g, ' ').trim();
  if (format === 'year') { const m = /\b(19|20)\d{2}\b/.exec(v); return m ? m[0] : ''; }
  const safe = v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 80).trim();
  if (format === 'slug') return safe.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return safe;
}

export function fillTemplate(t: string, values: Record<string, string>): string {
  return t.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, k: string) => values[k] ?? '');
}
