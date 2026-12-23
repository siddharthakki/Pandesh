/**
 * Many equal file actions in one call: move_file, copy_file and delete_file take {items: [...]}. A sorting job used one call for each
 * file and ended at the step limit of the turn (comparison kit, 23 December 2026).
 *
 * All items are looked at first; what cannot be done is named, the person gets ONE card for the rest, and each item then runs as the
 * single action it is, with every check of its own. Items are recorded one by one (toolSteps.ts): the same call sent again, or by a
 * turn that goes on after a restart, does only what is still open.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Args, ToolProblem } from './toolPipeline';
import { reportText, StepSheet, type StepEnd, type StepReport, type StepStore } from './toolSteps';

export const BATCH_TOOLS = ['move_file', 'copy_file', 'delete_file'] as const;
export type BatchTool = typeof BATCH_TOOLS[number];
export const isBatchTool = (name: string): name is BatchTool => (BATCH_TOOLS as readonly string[]).includes(name);
export const MAX_ITEMS = 100;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const isBatch = (args: unknown): args is { items: unknown[] } => Array.isArray((args as { items?: unknown } | null)?.items);

/** The items as the single call takes them: {from, to}, or {path} (a plain path is one, too). */
export function itemsOf(tool: BatchTool, args: Args): Args[] {
  const fields = tool === 'delete_file' ? ['path'] : ['from', 'to'];
  return (args.items as unknown[]).map((raw) => {
    const o: Args = typeof raw === 'string' ? { path: raw } : { ...(raw as Args) };
    // A place that is the same for all may stand once beside the list.
    return Object.fromEntries(fields.map((f) => [f, text(o[f]) || text(args[f])]));
  });
}

/** What is wrong with the form of a call to one of these tools; no side effects. */
export function batchProblem(tool: BatchTool, args: Args): ToolProblem | null {
  const one = tool === 'delete_file' ? { path: 'old/draft.txt' } : { from: 'draft.txt', to: 'archive/' };
  const example = { items: tool === 'delete_file' ? [{ path: 'old/a.txt' }, { path: 'old/b.txt' }] : [{ from: 'a.txt', to: 'archive/' }, { from: 'b.txt', to: 'archive/' }] };
  if (!isBatch(args)) {
    const missing = Object.keys(one).filter((k) => !text(args[k]));
    return missing.length ? { field: missing.join('", "'), wrong: 'it is missing', right: `${JSON.stringify(one)} for one file, {"items": [...]} for several`, example } : null;
  }
  if (!args.items.length) return { field: 'items', wrong: 'the list is empty', example };
  if (args.items.length > MAX_ITEMS) return { field: 'items', wrong: `${args.items.length} items are too many for one call`, right: `at most ${MAX_ITEMS} in one call; send the rest in the next` };
  const at = itemsOf(tool, args).findIndex((i) => Object.values(i).some((v) => !v));
  return at < 0 ? null : { field: `items[${at}]`, wrong: `it needs ${Object.keys(one).map((k) => `"${k}"`).join(' and ')}`, example };
}

const VERB: Record<BatchTool, string> = { move_file: 'move', copy_file: 'copy', delete_file: 'delete' };
export const itemLabel = (tool: BatchTool, item: Args): string => (tool === 'delete_file' ? `delete ${item.path}` : `${VERB[tool]} ${item.from} to ${item.to}`);

/** The card for all of them: every file by name, so that the person sees what they say yes to. */
export function batchCard(tool: BatchTool, items: readonly Args[], folder: string | null): string {
  const what = tool === 'move_file' ? 'rename or move' : VERB[tool];
  const after = tool === 'delete_file' ? 'They go to the recycle bin, from where you can put them back.' : tool === 'copy_file' ? 'The originals stay where they are and nothing is overwritten.' : 'Their contents stay as they are and nothing is overwritten.';
  return [`Pandesh wants to ${what} ${items.length} file${items.length === 1 ? '' : 's'}${folder ? ` in ${folder}` : ''}:`, ...items.map((i) => (tool === 'delete_file' ? `- ${i.path}` : `- ${i.from}  →  ${i.to}`)), after].join('\n');
}

/** How many of the files, from the first, one card can name: what the person says yes to is always there to read. */
export function fitsOneCard(tool: BatchTool, items: readonly Args[], folder: string | null, bytes = 6_000): number {
  let n = items.length;
  while (n > 1 && Buffer.byteLength(JSON.stringify(batchCard(tool, items.slice(0, n), folder)), 'utf8') > bytes) n -= 1;
  return n;
}

/** Whether the disk shows that an item is done: the file is at its new place and no longer at the old one. Only asked about an item that was begun. */
export function itemSeen(tool: BatchTool, item: Args, folder: string | null): 'happened' | 'not_happened' | 'unknown' {
  const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const from = path.resolve(folder ?? '.', String(tool === 'delete_file' ? item.path : item.from));
  if (tool === 'delete_file') return fs.existsSync(from) ? 'not_happened' : 'happened';
  const to = String(item.to);
  const there = [path.resolve(folder ?? '.', to), path.join(path.resolve(folder ?? '.', to), path.basename(from)), ...(/[\\/]/.test(to) ? [] : [path.join(path.dirname(from), to)])].some(isFile);
  return tool === 'move_file' ? (there && !isFile(from) ? 'happened' : isFile(from) ? 'not_happened' : 'unknown') : there ? 'happened' : 'not_happened';
}

export interface BatchHost {
  tool: BatchTool;
  items: readonly Args[];
  folder: string | null;
  store: StepStore;
  /** Why an item cannot be done, looked at before the card; null when it can. */
  cannot: (item: Args) => string | null;
  /** One question for all of them: how many of them, from the first, may run (a card shows every file, and it is not endless), or why none may. */
  allow: (items: readonly Args[]) => Promise<number | string>;
  /** The single action, with every check of its own. */
  one: (item: Args) => Promise<StepEnd>;
  stopped: () => boolean;
}

export async function runBatch(host: BatchHost): Promise<{ report: StepReport; text: string }> {
  const { tool, items, folder } = host;
  const sheet = StepSheet.open(host.store, { toolName: tool, target: (folder ?? '').toLowerCase() }, items.map((item) => ({ key: item, label: itemLabel(tool, item), look: () => itemSeen(tool, item, folder) })), { independent: true });
  const open: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const skip = await sheet.skip(i);
    // An item whose end is not known stays as it is; the others do not wait for it.
    if (skip) continue;
    const why = host.cannot(items[i]);
    if (why) sheet.ended(i, { ok: false, why }); else open.push(i);
  }
  const allowed = open.length ? await host.allow(open.map((i) => items[i])) : 0;
  if (typeof allowed === 'string') sheet.blocked(allowed);
  else for (const [n, i] of open.entries()) {
    if (n >= allowed) { sheet.blocked(`one card shows ${allowed} of these files`, 'send the same call again for the rest'); break; }
    if (host.stopped()) { sheet.blocked('the task was stopped'); break; }
    sheet.began(i);
    let end: StepEnd;
    try { end = await host.one(items[i]); } catch (e) { end = { ok: false, why: e instanceof Error ? e.message : String(e), happened: 'unknown' }; }
    sheet.ended(i, end);
  }
  const report = sheet.close();
  return { report, text: reportText(report) };
}
