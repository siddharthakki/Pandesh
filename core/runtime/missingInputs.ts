/**
 * A file the request works FROM that is not there. Live 2026-12-23: a job was to turn a file into a table; the search said "No files match", the
 * agent said so, and Core answered "still missing: <the table>, create it now". The second try wrote the table with made-up values. When the
 * input is missing, nothing pushes for the output, and the turn ends with that reason.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { guideOnly, requestedInputsNotFound } from './blockedNextStep';
import { fileNamesIn, namedOutputFiles } from './deliverableLedger';

export interface MissingInputsQuery {
  requestText: string;
  reply: string;
  calls: readonly { tool: string; status?: string; args?: unknown; result?: unknown }[];
  resultText: (result: unknown) => string;
  workspace: string | null;
  /** An item of a list: work is ordered whatever its words are. */
  listItem: boolean;
}

const baseOf = (p: string) => (p.trim().split(/[\\/]/).pop() ?? '').toLowerCase();
/** The request asks whether a file is there: "it is not" is then the answer, not an obstacle. */
const ASKS_IF_THERE = /\b(?:is|are) there (?:a|an|any)\b|\bgibt es\b|\b(?:whether|(?:check|see|tell me|say|know|find out) if|does|ob)\b(?:[^.!?\n]|\.(?=\w)){0,120}\b(?:exists?|there|missing|present|existiert|vorhanden|gibt)\b/i;
const SAYS_NOT_THERE = /\b(?:not found|(?:does|do|did)(?: not|n['’]t) exist|(?:could|can|was unable to|am unable to|unable to)(?: ?not|n['’]t)? (?:find|locate)|no such file|no file (?:named|called)|there is no|is missing|not there|nicht (?:gefunden|finden|vorhanden)|existiert nicht|fehlt)\b/i;
const SEARCH = /^(?:search_files|find_files|glob_files)$/;
const PATH_ARG = /path|file|source|dest|target|^from$|^to$/i;

/** What to do when the file is not there is part of the request: "if the file is not there, change nothing and tell me". */
const IF_NOT_THERE = /\b(?:if|when|in case|should)\b[^\n]{0,120}?\b(?:(?:is|are|was)(?:\s+not|n['’]t)\s+(?:there|found|present|available)|(?:does|do)(?:\s+not|n['’]t)\s+exist|not (?:be )?(?:there|found|exist)|(?:cannot|can['’]?t) (?:be found|find)|is missing|(?:is|are) no (?:such )?file)|(?<!\p{L})(?:falls|wenn|sollte)(?!\p{L})[^\n]{0,120}?(?<!\p{L})(?:nicht (?:da|vorhanden|existier\p{L}*|gibt|geben|finde\p{L}*|gefunden\p{L}*)|nicht (?:da )?(?:ist|sein)|fehlt|fehlen|existiert nicht|keine? (?:solche )?Datei)/iu;

/**
 * Files the request names that are not there, as the reply says and the disk confirms. `told`: the request itself said what to do in
 * that case, so saying it IS the result (live 2026-12-23: "NOT DONE" stood above "report-2019.txt was not found, so I changed nothing").
 */
export function saidNotThere(requestText: string, reply: string, workspace: string | null | undefined): { files: string[]; told: boolean } {
  const outputs = new Set(namedOutputFiles(requestText).map(baseOf));
  const lines = reply.toLowerCase().split('\n').filter((l) => SAYS_NOT_THERE.test(l));
  const files = fileNamesIn(requestText).filter((f) => {
    const name = baseOf(f);
    // "a ZIP file called trip.zip", "scan1.txt becomes page1.txt": a name for something new.
    if (requestText.match(new RegExp(`(?:called|named|becomes?|namens|genannt|als)\\s+["'\`]?(?:[^\\s"'\`]*[\\\\/])?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'))) return false;
    if (!name || outputs.has(name) || !lines.some((l) => l.includes(name) || /\bthe file\b|\bdie datei\b/.test(l))) return false;
    if (path.isAbsolute(f)) return !fs.existsSync(f);
    return Boolean(workspace) && nowhereIn(workspace!, name);
  });
  return { files, told: files.length > 0 && IF_NOT_THERE.test(requestText) };
}

/** True when a bounded look through the folder finds no file of that name. False when it is there, or the folder is too large to know. */
export function nowhereIn(folder: string, name: string, most = 5_000): boolean {
  const queue = [folder]; let seen = 0;
  while (queue.length) {
    const dir = queue.shift()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { if (dir === folder) return false; continue; }
    for (const e of entries) {
      if (++seen > most) return false;
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') queue.push(path.join(dir, e.name)); } else if (e.name.toLowerCase() === name) return false;
    }
  }
  return true;
}

/** The inputs the request names that are not there: by the tools' own answers, or because the agent says so and the disk agrees. */
export function missingInputs(q: MissingInputsQuery): string[] {
  const outputs = new Set(namedOutputFiles(q.requestText).map(baseOf));
  const found = new Set(requestedInputsNotFound(q.requestText, q.calls, q.resultText).filter((n) => !outputs.has(n)));
  if (!q.workspace || !(q.listItem || outputs.size) || ASKS_IF_THERE.test(q.requestText)) return [...found];
  const lines = q.reply.toLowerCase().split('\n').filter((l) => SAYS_NOT_THERE.test(l));
  for (const file of fileNamesIn(q.requestText)) {
    const name = baseOf(file);
    if (!name || outputs.has(name) || found.has(name)) continue;
    const said = lines.some((l) => l.includes(name));
    const searched = q.calls.some((c) => SEARCH.test(c.tool) && c.status === 'completed' && /^\s*(?:\[\s*\]\s*$|No files match\b)/.test(q.resultText(c.result))
      && Object.values((c.args ?? {}) as Record<string, unknown>).some((v) => typeof v === 'string' && baseOf(v) === name));
    if (!said && !searched) continue;
    const used = q.calls.some((c) => c.status === 'completed' && !SEARCH.test(c.tool) && !(c.result as { isError?: boolean } | undefined)?.isError
      && Object.entries((c.args ?? {}) as Record<string, unknown>).some(([k, v]) => PATH_ARG.test(k) && typeof v === 'string' && v.length < 500 && baseOf(v) === name));
    if (!used && nowhereIn(q.workspace, name) && !guideOnly(q.requestText, name, q.calls)) found.add(name);
  }
  return [...found];
}
