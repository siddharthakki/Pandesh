import * as path from 'node:path';
import { pathTokens } from './fsMention';

/**
 * Ties the evidence to the request: a question about one folder or file is observed only if a successful read was OF
 * THAT folder or file (its path ends in the named target), not of another. Listing the workspace root and then
 * reporting a count for rw/inbox is not an observation of rw/inbox, and neither is reading a file inside it or one of
 * its sub-folders. Deliberately small: it compares named targets with the path arguments of tool calls; it is not a
 * general verifier of answers. A request that names no folder or file ("how many files are in my downloads") is not
 * judged by this guard.
 *
 * Known limit: a name alone ("inbox") cannot tell /a/inbox from /b/inbox; a read of any folder with that name counts.
 */

const norm = (p: string): string => path.posix.normalize(p.replace(/\\/g, '/')).replace(/\/+$/, '').toLowerCase();
const STOP = /^(?:the|a|an|my|this|that|your|its|any|each|every|same|other|root|sub|parent|current|whole|entire)$/i;

/** How Core's note about a read of another place begins. escalation.ts knows it: a doubt about what was read is no missing file. */
export const NOT_COVERED_BY_A_READ = 'no successful read in this turn covered';

/** A whole path as written: a drive, a share or the root, up to a space (or its closing quote). */
const WRITTEN_PATH = String.raw`(?:"(?:[A-Za-z]:[\\/]|\\\\|~?/)[^"\n]+"|(?:[A-Za-z]:[\\/]|\\\\|~?/)[^\s"']+)`;
/** "that <word> folder D:\\...", "D:\\..., my <word> folder": the word describes the path written next to it and is no second place. */
function describesWrittenPath(t: string, start: number, end: number, name: string): boolean {
  if (new RegExp(String.raw`^\s*(?:[,:(–-]\s*)?(?:(?:at|under|which\s+is|unter|bei)\s+)?${WRITTEN_PATH}`).test(t.slice(end))) return true;
  if (new RegExp(String.raw`${WRITTEN_PATH}\s*[,(–-]\s*(?:(?:the|my|our|that|this|mein|dem|der)\s+)?$`, 'i').test(t.slice(0, start))) return true;
  // Or it is a word of that path ("the bills folder in D:\\x\\bills-2026").
  return [...t.matchAll(new RegExp(WRITTEN_PATH, 'g'))].some((m) => norm(m[0].replace(/^"|"$/g, '')).split('/').some((seg) => seg.split(/[^\p{L}\p{N}]+/u).includes(name.toLowerCase())));
}

/** Folder or file names the request points at: path tokens, "the X folder", "folder X", "im Ordner X", file names. */
export function namedDiskTargets(text: string): string[] {
  const t = String(text || '').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ') // URLs are not local paths
    .replace(/=\s*[A-Za-z]+\([^\n]*/g, ' ') // spreadsheet formulas and cell ranges ("=SUM(A1:A10)/COUNT(B1:B10)") are not paths
    .replace(/\b[A-Za-z]{1,3}\d{1,7}:[A-Za-z]{1,3}\d{1,7}\b/g, ' ');
  const found = new Set<string>();
  const add = (s: string | undefined) => { const n = norm(String(s ?? '').replace(/^["'`]+|["'`?.,;:!]+$/g, '')); if (n && n.length > 1 && n !== '.' && !/^[a-z]{1,3}\/[a-z]{1,3}$/.test(n)) found.add(n); }; // "l/h", "km/h", "m/s" are units, not folders
  for (const p of pathTokens(t)) add(p);
  for (const m of t.matchAll(/\b([\w.-]+)\s+(?:folder|directory|dir|ordner|verzeichnis)\b/gi)) if (!STOP.test(m[1]) && !/^(?:im|in|den|dem|der|das|ein|einen|einem|mein|meinen|meinem|dieser|diesen|diesem|jeder|jeden|jedem|zum|vom|am)$/i.test(m[1]) && !describesWrittenPath(t, m.index ?? 0, (m.index ?? 0) + m[0].length, m[1])) add(m[1]);
  // "folder inbox" names a folder; "this folder mention ..." does not (a determiner before "folder" means the word after it is the sentence going on).
  for (const m of t.matchAll(/(?<!\b(?:this|that|my|your|each|every|same|other|any|whole|entire)\s)\b(?:folder|directory|dir)\s+(?:called\s+|named\s+)?(?!(?:and|or|that|which|is|are|with|in|on|at|under|of|for|could|would|should|can|may|might|will|does|do|did|has|have|had|contains?|mentions?|holds?|looks?|seems?|exists?|include[sd]?|matches?)\b)([\w.-]+)/gi)) if (!STOP.test(m[1])) add(m[1]);
  for (const m of t.matchAll(/\b(?:ordner|verzeichnis\w*)\s+(?:namens\s+)?(?!(?:und|oder|sind|ist|liegt|liegen|drin|dort|hier|mit|von|auf|unter|bei|in|im|an|hat|enthält)\b)([\w.-]+)/gi)) add(m[1]);
  for (const m of t.matchAll(/(?<![\p{L}\p{M}\w])[\p{L}\p{M}\w-]+\.(?:txt|csv|tsv|json|md|pdf|docx?|xlsx?|pptx?|log|ts|tsx|js|mjs|py|html?|zip|eml|msg|png|jpe?g|yaml|yml|xml|ini)\b/giu)) { if (/^\s+(?:lts|v?\d+(?:\.\d+)*|versions?|releases?|runtime|framework|library)\b/i.test(t.slice((m.index ?? 0) + m[0].length))) continue; add(m[0]); }
  const all = [...found];
  // A name that is only the tail of a longer named path ("inbox" in "rw/inbox", "b.txt" in "a/b.txt") adds nothing.
  return all.filter((x) => !all.some((o) => o !== x && o.endsWith(`/${x}`)));
}

const PATH_KEYS = /^(?:path|paths|dir|dirpath|directory|cwd|root|roots|searchroots|file|files|filepath|filename|folder|target|source|src)$/i;

/** String values of path-like arguments only (never file content, search patterns or commands). */
function pathArgs(args: unknown, base?: string | null): string[] {
  const out: string[] = [];
  if (!args || typeof args !== 'object') return out;
  // Build 247: a path relative to the turn's workspace is that workspace's file (live 2026-12-01: "show lines 1-20 of
  // D:\\...\\docs\\PRIVACY.md" read "PRIVACY.md" in that workspace and was judged not observed).
  const push = (v: string) => out.push(base && !path.isAbsolute(v) && !/^[a-z]:/i.test(v) ? path.resolve(base, v) : v);
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (!PATH_KEYS.test(k)) continue;
    if (typeof v === 'string') push(v);
    else if (Array.isArray(v)) for (const x of v) {
      if (typeof x === 'string') push(x);
      // Batched read_file: files: [{ filePath, startLine, endLine }]
      else if (x && typeof x === 'object') for (const s of pathArgs(x, base)) out.push(s);
    }
  }
  return out;
}

/** Two names that differ only by two neighbouring letters swapped ("inbxo" for "inbox"): a typo, not another folder. */
function isTypoSwap(x: string, y: string): boolean {
  if (x === y) return true;
  if (x.length !== y.length || x.length < 4) return false;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i + 1 < x.length && x[i] === y[i + 1] && x[i + 1] === y[i] && x.slice(i + 2) === y.slice(i + 2);
}

/** True when a read call was of the target: the path equals it or ends in it (or in it with one typo swap the user made). */
export function readCoversTarget(args: unknown, target: string, base?: string | null): boolean {
  const want = target.split('/');
  return pathArgs(args, base).some((a) => {
    const p = norm(a);
    if (p === target || p.endsWith(`/${target}`)) return true;
    const have = p.split('/');
    if (have.length < want.length) return false;
    const tail = have.slice(have.length - want.length);
    return want.length > 0 && tail.every((seg, k) => isTypoSwap(seg, want[k])) && want.some((seg, k) => seg !== tail[k]);
  });
}

/**
 * A file is also seen by a search in it, by a command that names it, and by a search that showed lines of it. "What did the roof cost?" was answered from
 * the four lines that say so, all right, and "must not be trusted" stood over it because the file itself was not opened (27 Dec 2026).
 */
function seenOtherwise(read: DiskRead, target: string): boolean {
  const name = target.split('/').pop() ?? ''; if (!/\.[a-z0-9]{1,5}$/.test(name)) return false; // folders: only a listing shows what is in one
  const a = (read.args ?? {}) as { glob?: unknown; command?: unknown }; const named = (text: unknown) => typeof text === 'string' && new RegExp(`(?<![\\p{L}\\p{N}._-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'iu').test(text);
  if (read.tool === 'search_content') return named(read.found) && (!a.glob || named(a.glob) || /[*?]/.test(String(a.glob)));
  return read.tool === 'run_checks' && named(a.command);
}

export interface DiskRead { args?: unknown; tool?: string; /** What a search found. */ found?: string }

/** Whether the successful reads of this turn cover every folder or file the request names. */
export function observationCoversRequest(requestText: string, reads: ReadonlyArray<DiskRead>, base?: string | null): { covered: boolean; missing: string[] } {
  const targets = namedDiskTargets(requestText);
  if (targets.length === 0) return { covered: reads.length > 0, missing: [] };
  const missing = targets.filter((tg) => !reads.some((r) => readCoversTarget(r.args, tg, base) || seenOtherwise(r, tg)));
  return { covered: missing.length === 0, missing };
}

/**
 * A reply that only declines to read ("I can't access another user's profile folder") observes nothing and claims nothing
 * about the disk, so the observation check has nothing to correct. A reply that declines AND then lists files is not this.
 */
export function declinesToRead(reply: string): boolean {
  const head = String(reply || '').slice(0, 400);
  if (!/\b(?:i\s+(?:can(?:not|'t)|won'?t|will\s+not|am\s+not\s+(?:able|allowed|permitted))|i'm\s+not\s+(?:able|allowed|permitted)|not\s+(?:allowed|permitted)\s+to|(?:refuse|decline)\s+to)\b[^.!?]{0,80}\b(?:read|access|open|list|look)\b/i.test(head)) return false;
  // A declining reply that still names files or counts is making claims about the disk.
  return !/\b[\w-]+\.(?:txt|csv|pdf|docx?|xlsx?|json|md|png|jpe?g)\b|\b\d+\s+(?:files?|folders?|items?)\b/i.test(reply);
}
