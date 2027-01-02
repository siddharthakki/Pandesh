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
export function resultsPerFile(order: string, files: readonly string[]): string[][] {
  const made = new Map<string, (stem: string) => string>();
  for (const sentence of order.split(/(?<=[.!?])\s+|\n+/)) for (const m of sentence.matchAll(PER_FILE)) {
    if (!ON_CONDITION.test(sentence.slice(0, m.index))) made.set(m[0].toLowerCase(), (stem) => `${m[1].replace(/\\/g, '/')}${stem}${m[2]}.${m[3]}`);
  }
  return files.map((f) => [...made.values()].map((of) => of(f.replace(/\.[^.]+$/, ''))));
}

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
    items.push({
      agentId, kind: 'work', parallel: false,
      title: some.length === 1 ? some[0] : `${some[0]} to ${some[some.length - 1]}`,
      brief: `Carry out the person's order for ${some.length === 1 ? 'this one' : `these ${some.length}`}: ${from.join(', ')}.${named} One after the other: read it from the first line to the last, work it out by the order's own rules, and make everything the order wants for it before you go to the next. An empty one counts too. Other items do the rest of the ${of.files.length} and what comes at the end. To a file that all items share (a register, a list) add your lines at its end with append: true; what other items put there stays.`,
      doneWhen: `${results.length ? `${results.join(', ')} ${results.length > 1 ? 'are' : 'is'} there, and ` : ''}all the order wants for ${some.length === 1 ? 'it' : `these ${some.length}`} was made, with each value held against its source again`,
    });
  }
  items.push({
    agentId, kind: 'work', parallel: false, title: 'What the order wants at the end',
    brief: `The ${of.files.length} ${of.folder ? `in ${where}` : where} have had their item. First count: is what the order wants there for every one, once and not twice, with the headings it asks for? Do what is missing by the order's own rules, reading what it is about. Then do what the order wants once all are through, with numbers counted from the files that are there now, not from what the items said.`,
    doneWhen: 'nothing is missing or there twice, and what the order wants at the end is there with counted numbers',
  });
  return { files: of.files.length, steps: items };
}
