/**
 * "For every file in this folder": the list is made by files, not by phases. A rehearsal with 16 files (2 January 2027) became "read all",
 * "write all", "verify", "report": the item that wrote had not read the files and knew the rules only in the planner's short words, and 15 of
 * 16 results were wrong. Here each item does the whole order for a handful of files, and the last one does what the order wants at the end.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MAX_LIST_ITEMS, type MissionStepInput } from '../domain/missions';

/** Files for one item: as many as one turn can read, work out and check with care. */
export const FILES_PER_ITEM = 4;
const FILES_AT_LEAST = 6;
const MOST_FILES = (MAX_LIST_ITEMS - 2) * FILES_PER_ITEM;

const KIND = String.raw`(?:[\p{L}\d.-]+\s+){0,3}?`;
const EACH_FILE = new RegExp(String.raw`\b(?:(?:for|für)\s+(?:every|each|jede[nrsm]?|all|alle[n]?)|(?:in|from|aus)\s+(?:every|each|jede[nrsm]?))\s+(?:of\s+the\s+|the\s+|der\s+|den\s+)?${KIND}[\p{L}]*(?:files?|documents?|dateien|datei|dokumente?|dokument)(?![\p{L}])`, 'iu');
const OF_KIND = /\b(?:every|each|all|jede[nrsm]?|alle[n]?)\s+(?:of\s+the\s+|the\s+|der\s+|den\s+)?\.?(pdf|txt|md|csv|json|docx|xlsx|html|ts|js|py)[\s-]*(?:files?|dateien|datei)/iu;

const filesIn = (dir: string): string[] => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !/^[.~]|^(?:thumbs\.db|desktop\.ini)$/i.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); } catch { return []; } };
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The folder whose files the order is about, and the files; null when the order is not one for every file of a folder. */
export function filesOfTheOrder(order: string, workspace: string | null): { folder: string; files: string[] } | null {
  if (!workspace || !EACH_FILE.test(order)) return null;
  let names: string[];
  try { names = fs.readdirSync(workspace, { withFileTypes: true }).filter((e) => e.isDirectory() && !/^(?:\.|node_modules$)/.test(e.name)).map((e) => e.name); } catch { return null; }
  // Named as a folder: in quotes, behind "folder", or as the start of a path. The one named first is the one to read from.
  const at = (n: string) => order.search(new RegExp(String.raw`["“„'\x60]${escaped(n)}[\\/]?["”“'\x60]|\b(?:folder|directory|ordner|verzeichnis)\s+${escaped(n)}(?![\p{L}\d_-])|(?<![\p{L}\d_\\/-])${escaped(n)}[\\/]`, 'iu'));
  const named = names.map((n) => ({ n, i: at(n) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0]?.n;
  if (!named && !/\b(?:this|the|diesem|dem)\s+(?:folder|directory|ordner|verzeichnis)\b/i.test(order)) return null;
  const kind = OF_KIND.exec(order)?.[1]?.toLowerCase();
  const files = filesIn(named ? path.join(workspace, named) : workspace).filter((f) => !kind || f.toLowerCase().endsWith(`.${kind}`));
  return files.length >= FILES_AT_LEAST && files.length <= MOST_FILES ? { folder: named ?? '', files } : null;
}

/** "cards/<case>.json" in the order: what it wants for every file. Not one that hangs on a condition ("when the customer is next, letters/<case>.txt"). */
const PER_FILE = /(?<![\p{L}\d_/\\.-])((?:[\p{L}\d_.-]+[\\/])*)[<{\[][\p{L}\d _-]{1,40}[>}\]]([\p{L}\d_-]*)\.([a-z][a-z0-9]{1,5})(?![\p{L}\d])/giu;
const ON_CONDITION = /(?<![\p{L}])(?:when|if|unless|only|where|wenn|falls|sofern|nur)(?![\p{L}])/iu;
const stemOf = (file: string) => file.replace(/\.[^.]+$/, '');
interface Wanted { of: (stem: string) => string; always: boolean }
function wantedPerFile(order: string): Wanted[] {
  const made = new Map<string, Wanted>();
  // The condition may stand a sentence earlier in the same paragraph ("When it is ill, write a letter. Then add a line to sent.csv").
  for (const line of order.split(/\n+/)) for (const m of line.matchAll(PER_FILE)) {
    made.set(m[0].toLowerCase(), { of: (stem) => `${m[1].replace(/\\/g, '/')}${stem}${m[2]}.${m[3]}`, always: !ON_CONDITION.test(line.slice(0, m.index)) });
  }
  return [...made.values()];
}
export function resultsPerFile(order: string, files: readonly string[]): string[][] {
  const wanted = wantedPerFile(order).filter((w) => w.always);
  return files.map((f) => wanted.map((w) => w.of(stemOf(f))));
}

/** "Add one line for the case to register.csv": the tables that get a line for a file, and whether for every one. */
const LINE_IN = /(?<![\p{L}])(?:one|a|eine)\s+(?:line|row|zeile)(?![\p{L}])[^\n]{0,60}?(?<![\p{L}\d_.-])((?:[\p{L}\d_.-]+[\\/])*[\p{L}\d_-]+\.(?:csv|tsv))(?![\p{L}\d])/giu;
function tablesOf(order: string): Array<{ table: string; always: boolean }> {
  const found = new Map<string, { table: string; always: boolean }>();
  for (const line of order.split(/\n+/)) for (const m of line.matchAll(LINE_IN)) {
    const table = m[1].replace(/\\/g, '/'); if (!found.has(table.toLowerCase())) found.set(table.toLowerCase(), { table, always: !ON_CONDITION.test(line.slice(0, m.index)) });
  }
  return [...found.values()];
}
const textOf = (file: string): string => { try { return fs.readFileSync(file, 'utf8').slice(0, 5_000_000); } catch { return ''; } };
const linesWith = (text: string, stem: string): number => { const has = new RegExp(`(?<![\\p{L}\\d_-])${escaped(stem)}(?![\\p{L}\\d_-])`, 'iu'); return text.split(/\r?\n/).filter((l) => has.test(l)).length; };

/** The lines an item of planByFiles owes the shared tables: read from its own brief, so that the check of a turn can look for them. */
export function linesOwed(brief: string): Array<{ table: string; stem: string }> {
  const files = /\bCarry out the person's order for (?:this one|these \d+): (.+?)\. (?:Write|Put|Think) /.exec(brief)?.[1]; const tables = /\bPut one line for each into (.+?)\. Think /.exec(brief)?.[1];
  return files && tables ? tables.split(' and into ').flatMap((table) => files.split(', ').map((f) => ({ table, stem: stemOf(f.split('/').pop()!) }))) : [];
}
export const owedLineThere = (workspace: string, owed: { table: string; stem: string }): boolean => linesWith(textOf(path.join(workspace, owed.table)), owed.stem) > 0;

const some = (names: string[]): string => (names.length > 40 ? `${names.slice(0, 40).join(', ')} and ${names.length - 40} more` : names.join(', '));
/**
 * What is there, counted by Core for the last item. Its model counted by looking: the report named six letters where none had been written, and a
 * wrong number of open cases (rehearsal, 2 January 2027).
 */
export function countedNow(order: string, workspace: string | null): string {
  const of = filesOfTheOrder(order, workspace); if (!of || !workspace) return '';
  const stems = of.files.map(stemOf); const out: string[] = [];
  for (const w of wantedPerFile(order)) {
    const there = stems.filter((s) => { try { return fs.statSync(path.join(workspace, w.of(s))).size > 0; } catch { return false; } }); const gone = stems.filter((s) => !there.includes(s));
    out.push(`${w.of('<name>')}: ${there.length} there of ${stems.length}${w.always ? (gone.length ? `; MISSING for ${some(gone)}` : '') : ` (only where the order's condition holds)${there.length ? `: ${some(there)}` : ''}`}.`);
    if (!/\.json$/i.test(w.of('x'))) continue;
    // Fields with a handful of different values are what a report counts: which value how often, and where.
    const values = new Map<string, Map<string, string[]>>(); let broken: string[] = [];
    for (const s of there) { try { for (const [k, v] of Object.entries(JSON.parse(textOf(path.join(workspace, w.of(s)))) as Record<string, unknown>)) if (v === null || ['string', 'boolean', 'number'].includes(typeof v)) { const by = values.get(k) ?? new Map<string, string[]>(); const key = JSON.stringify(v); by.set(key, [...(by.get(key) ?? []), s]); values.set(k, by); } } catch { broken = [...broken, s]; } }
    if (broken.length) out.push(`  Not readable as JSON: ${some(broken)}.`);
    for (const [k, by] of values) if (by.size <= 5 && by.size < there.length) out.push(`  "${k}": ${[...by].sort((x, y) => y[1].length - x[1].length).map(([v, names], i) => `${v} ${names.length} times${i ? ` (${some(names)})` : ''}`).join(', ')}.`);
  }
  for (const { table, always } of tablesOf(order)) {
    const text = textOf(path.join(workspace, table)); const rows = text.split(/\r?\n/).filter((l) => l.trim()); const n = stems.map((s) => linesWith(text, s));
    const none = stems.filter((_, i) => n[i] === 0); const twice = stems.filter((_, i) => n[i] > 1);
    out.push(`${table}: ${rows.length ? `${n.filter((x) => x > 0).length} of ${stems.length} have a line${always && none.length ? `; MISSING for ${some(none)}` : ''}${twice.length ? `; MORE THAN ONE for ${some(twice)}` : ''}; first line: ${rows[0].slice(0, 200)}` : 'not there or empty'}.`);
  }
  return out.length ? `COUNTED BY PANDESH just before this item (the files as they are, not what the items said). Repair what is missing or there twice first; these counts are right until you change something:\n${out.join('\n')}` : '';
}
export const LAST_ITEM_TITLE = 'What the order wants at the end';

/** True when the plan already gives every file its item, a few at a time. */
function byFiles(files: readonly string[], steps: ReadonlyArray<Pick<MissionStepInput, 'title' | 'brief'>>): boolean {
  const said = steps.map((s) => { const t = `${s.title}\n${s.brief}`.toLowerCase(); return files.filter((f) => t.includes(f.toLowerCase())); });
  return said.every((s) => s.length <= FILES_PER_ITEM * 2) && new Set(said.flat()).size === files.length;
}

/** The plan by files, or null when the plan can stay as it is. */
export function planByFiles(order: string, workspace: string | null, steps: readonly MissionStepInput[], makes: (agentId: string) => boolean): { files: number; steps: MissionStepInput[] } | null {
  const of = filesOfTheOrder(order, workspace);
  if (!of || byFiles(of.files, steps)) return null;
  const agentId = steps.filter((s) => s.kind !== 'review').map((s) => s.agentId).find(makes);
  if (!agentId) return null;
  const where = of.folder ? `${of.folder}/` : 'here';
  const items: MissionStepInput[] = [];
  for (let i = 0; i < of.files.length; i += FILES_PER_ITEM) {
    const some = of.files.slice(i, i + FILES_PER_ITEM); const from = some.map((f) => (of.folder ? `${of.folder}/${f}` : f));
    const results = resultsPerFile(order, some).flat();
    const named = results.length ? ` Write ${results.length > 1 ? `${results.slice(0, -1).join(', ')} and ` : ''}${results.at(-1)}.` : '';
    const tables = tablesOf(order).filter((x) => x.always).map((x) => x.table);
    const lines = tables.length ? ` Put one line for each into ${tables.join(' and into ')}.` : '';
    items.push({
      agentId, kind: 'work', parallel: false,
      title: some.length === 1 ? some[0] : `${some[0]} to ${some[some.length - 1]}`,
      brief: `Carry out the person's order for ${some.length === 1 ? 'this one' : `these ${some.length}`}: ${from.join(', ')}.${named}${lines} Think it through carefully, one after the other: read it from the first line to the last and go through its entries in their order; note what each one changes and what it takes back. What counts is how things stand at the end. Hold every value against the entry it comes from, and read again what the order says each allowed value means. Make everything the order wants for one before you go to the next. An empty one counts too. Other items do the rest of the ${of.files.length} and what comes at the end. To a file that all items share (a register, a list) add your lines at its end with append: true (its heading first when it is not there yet); what other items put there stays.`,
      doneWhen: `${results.length ? `${results.join(', ')} ${results.length > 1 ? 'are' : 'is'} there, and ` : ''}all the order wants for ${some.length === 1 ? 'it' : `these ${some.length}`} was made, with each value held against its source again`,
    });
  }
  items.push({
    agentId, kind: 'work', parallel: false, title: LAST_ITEM_TITLE,
    brief: `The ${of.files.length} ${of.folder ? `in ${where}` : where} have had their item. First count: is what the order wants there for every one, once and not twice, with the headings it asks for? Do what is missing by the order's own rules, reading what it is about. Then do what the order wants once all are through, with numbers counted from the files that are there now, not from what the items said.`,
    doneWhen: 'nothing is missing or there twice, and what the order wants at the end is there with counted numbers',
  });
  return { files: of.files.length, steps: items };
}
