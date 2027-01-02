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
  const where = of.folder ? `the folder "${of.folder}"` : 'the folder';
  const items: MissionStepInput[] = [];
  for (let i = 0; i < of.files.length; i += FILES_PER_ITEM) {
    const some = of.files.slice(i, i + FILES_PER_ITEM);
    items.push({
      agentId, kind: 'work', parallel: false,
      title: some.length === 1 ? some[0] : `${some[0]} to ${some[some.length - 1]}`,
      brief: `Everything the person's order wants for each file, for these ${some.length} of ${of.files.length} files in ${where}: ${some.join(', ')}. Read each one whole yourself, from the first line to the last, before you decide anything about it. One file after the other: read it, work it out by the order's own rules, write what the order wants for it. Other items do the other files and what comes at the end. In files that all items share, add only what belongs to these files; look first whether it is there already, and never write such a file anew.`,
      doneWhen: `all the order wants for each of these ${some.length} files is there once, and each value was held against its file again`,
    });
  }
  items.push({
    agentId, kind: 'work', parallel: false, title: 'What the order wants at the end',
    brief: `All ${of.files.length} files of ${where} have had their item. First count: is what the order wants there for every file, once and not twice? Do what is missing by the order's own rules, reading the file it is about. Then do what the order wants once all are through, with numbers counted from the files that are there now, not from what the items said.`,
    doneWhen: 'nothing is missing or there twice, and what the order wants at the end is there with counted numbers',
  });
  return { files: of.files.length, steps: items };
}
