/**
 * "I have successfully updated the file" stands only when the disk shows it.
 * Live 2026-12-23: the app had saved contacts.txt again with its OLD text, so a save tool had succeeded, the sentence was
 * accepted, and the reply even showed the new text the file did not hold. A tool that ran is not proof for a file: its content
 * (or, for "saved", its time) must have changed in this turn, or a write confirmed it.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileNamesIn } from './deliverableLedger';
import { provenChange } from './fileCommit';

export interface WatchedFile { path: string; /** null: it was not there. */ hash: string | null; /** What a small text file held. */ text?: string }
const MAX_BYTES = 8 * 1024 * 1024;
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const hashOf = (file: string): string | null | undefined => {
  try { const st = fs.statSync(file); if (!st.isFile() || st.size > MAX_BYTES) return undefined; return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
  catch (err) { return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : undefined; }
};

const textOf = (file: string): { text?: string } => { try { const b = fs.readFileSync(file); return b.length > 200_000 || b.subarray(0, 4096).includes(0) ? {} : { text: b.toString('utf8') }; } catch { return {}; } };
const squeeze = (s: string) => s.replace(/^\uFEFF/, '').split(/\r\n?|\n/).map((l) => l.trim()).filter(Boolean);
/** Lines the file held when the turn began and does not hold any more, for a request that only adds to it. */
export function lostLines(requestText: string, ctx: ProofContext): { file: string; lines: string[] } | null {
  // The names of files are no orders: "a mistake in add.mjs, please repair it" was taken for "add", and the model was told to put the mistake back.
  const said = fileNamesIn(requestText).reduce((t, name) => t.split(name).join(' '), requestText);
  if (!ADDS_ONLY.test(said.split(/(?<=[.!?])\s+|\n+/).filter((s) => !DENIED.test(s)).join(' '))) return null;
  for (const w of ctx.watched) {
    if (!w.text || !changesTheFile(requestText, [w])) continue;
    let now: string[]; try { now = squeeze(fs.readFileSync(w.path, 'utf8')); } catch { now = []; }
    // Text added directly behind a line leaves the line in place.
    const lines = squeeze(w.text).filter((l) => !now.some((n) => n.includes(l)));
    if (lines.length) return { file: w.path, lines };
  }
  return null;
}
const ADDS_ONLY = /^(?!.*\b(?:replace|change|correct|delete|remove|rewrite|repair|fix|bugs?|mistakes?|refactor)\b)(?!.*(?:ersetz|änder|lösch|entfern|korrigier|reparier|behebe|beheben|fehler)).*(?:\b(?:append|add)\b|(?<!\p{L})(?:anhäng|häng|ergänz|füg)\p{L}*)/isu;

/** What the files the request names hold when the turn begins. */
export function watchFiles(requestText: string, workspace: string | null | undefined): WatchedFile[] {
  const out: WatchedFile[] = [];
  for (const name of fileNamesIn(requestText).slice(0, 12)) {
    if (!workspace && !path.isAbsolute(name)) continue;
    const file = path.resolve(workspace ?? '.', name);
    if (out.some((w) => same(w.path, file))) continue;
    const hash = hashOf(file);
    if (hash !== undefined) out.push({ path: file, hash, ...(hash === null ? {} : textOf(file)) });
  }
  return out;
}

/** 'saved' = written again with the content it had before. */
export type FileProof = 'changed' | 'saved' | 'unchanged' | 'unknown';
export interface ProofContext {
  watched: readonly WatchedFile[];
  workspace: string | null | undefined;
  turnStartMs: number;
  /** The chat of the turn: what another chat wrote at the same time proves nothing here. */
  conversationId?: string | null;
  /** Files a tool of this turn wrote, moved, copied or found to hold the asked text already. */
  confirmed: readonly string[];
  /** Other paths the tools of this turn named: where a bare name in the reply may be. */
  touched?: readonly string[];
}

export function proofFor(file: string, ctx: ProofContext): FileProof {
  // Pandesh's own record of the write comes first: before and after, both read from the disk.
  const own = provenChange(file, ctx.turnStartMs, ctx.conversationId);
  if (own) return own;
  if (ctx.confirmed.some((f) => same(f, file))) return 'changed';
  const was = ctx.watched.find((w) => same(w.path, file));
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return was?.hash ? 'changed' : 'unknown'; }
  if (!st.isFile()) return 'unknown';
  // The time of the last change of any kind also moves when a file is copied, moved or renamed into place.
  const touchedNow = Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) >= ctx.turnStartMs - 2000;
  if (!was) return touchedNow ? 'changed' : 'unchanged';
  const now = hashOf(file);
  if (now === undefined) return touchedNow ? 'changed' : 'unknown';
  if (now !== was.hash) return 'changed';
  return st.mtimeMs >= ctx.turnStartMs - 2000 ? 'saved' : 'unchanged';
}

const CHANGED = 'updated|changed|modified|edited|corrected|replaced|added|appended|inserted|amended|rewritten|rewrote|fixed';
const SAVED = 'saved|written|wrote|stored';
const GEAENDERT = 'aktualisiert|geändert|verändert|bearbeitet|korrigiert|ersetzt|ergänzt|hinzugefügt|eingefügt|angehängt|angepasst|überschrieben';
const GESPEICHERT = 'gespeichert|abgespeichert|geschrieben|gesichert';
const ADV = String.raw`(?:(?:now|just|also|then|already|successfully|directly|manually|finally|correctly)\s+)*`;
const claim = (verbs: string) => new RegExp(String.raw`\bi(?:['’]ve|\s+have)?\s+${ADV}(?:${verbs})\b|\b(?:has|have|was|were)\s+${ADV}(?:been\s+)?${ADV}(?:${verbs})\b|\b(?:is|are)\s+now\s+${ADV}(?:${verbs})\b|\bsuccessfully\s+(?:${verbs})\b|\band\s+${ADV}(?:${verbs})\b|^[\s\-*•\d.)]*(?:\*\*[^*]{1,40}\*\*:?\s*)?(?:${verbs})\b`, 'i');
const behauptet = (verbs: string) => new RegExp(String.raw`(?<!\p{L})(?:habe|haben|wurden?|ist|sind)(?!\p{L}).*(?<!\p{L})(?:${verbs})(?!\p{L})|^[\s\-*•\d.)]*(?:\*\*[^*]{1,40}\*\*:?\s*)?[^:]{0,80}(?<!\p{L})(?:${verbs})[.!]?\s*$`, 'iu');
const SAYS_CHANGED = [claim(CHANGED), behauptet(GEAENDERT)];
const SAYS_SAVED = [claim(SAVED), behauptet(GESPEICHERT)];
/** "The file now contains", "Here is the updated content of": what follows is presented as what the file holds. */
const SAYS_HOLDS = /\bnow\s+(?:contains?|holds?|reads?|has|says|shows|looks)\b|\b(?:updated|new|changed|modified|current)\s+(?:content|contents|text|version)\b|(?<!\p{L})(?:enthält|hat|steht|lautet|zeigt)\s+(?:jetzt|nun)(?!\p{L})|(?<!\p{L})(?:neue|aktualisierte|geänderte)[nrs]?\s+(?:Inhalt|Text|Fassung)(?!\p{L})/iu;
/** "Final file content:", "Inhalt der Datei:" above a block: the block is shown as what the file holds. */
const SHOWS_CONTENT = /\b(?:file(?:'s)?\s+contents?|contents?\s+(?:of|is|are|in)\b.*|contents?\s+now|now\s+(?:contains?|holds?|reads?))\b[^.!?]{0,120}:?\s*\**\s*$|(?<!\p{L})(?:Inhalt|Dateiinhalt|enthält)(?!\p{L})[^.!?]{0,120}:\s*\**\s*$/iu;
const DENIED = /\b(?:not|never|unable|failed|cannot|couldn|nothing|no longer|without|unchanged|untouched|left|kept|as it was)\b|n['’]t\b|(?<!\p{L})(?:nicht|nichts|nie|kein\p{L}*|konnte|ohne|unverändert|gelassen|unangetastet)(?!\p{L})/iu;
const NOT_NOW = /\b(?:if|once|until|unless|yesterday|previously|earlier|last\s+(?:week|month|year|time|night)|ago|before\s+(?:this|today))\b|\b(?:19|20)\d\d-\d\d-\d\d\b|(?<!\p{L})(?:falls|sobald|bevor|gestern|früher|vorhin|zuletzt|damals)(?!\p{L})/iu;
/** A name behind these words is where something came from. */
const SOURCE = /(?:\b(?:from|using|based on|according to|found in|read|opened|open|instead of|beside|besides|next to|than|unlike)|(?<!\p{L})(?:aus|laut|anhand|geöffnet|statt|anstatt|neben|anstelle von))\s+(?:the\s+|der\s+|die\s+)?(?:file\s+|Datei\s+)?[`"'“„*]*$/iu;
/** The same with words between: "aus den Protokollen in minutes.md". It counts only beside a file that did change in the same sentence. */
const SOURCE_BEFORE = /(?:\b(?:from|using|based on|according to|out of)\b|(?<!\p{L})(?:aus|laut|anhand|basierend auf|auf (?:der )?(?:Basis|Grundlage)|nach)(?!\p{L}))[^,;]*$/iu;
const ABOUT_A_FILE = /\b(?:files?|documents?|notes?|it|changes?|content|text)\b|(?<!\p{L})(?:Datei|Dokument|Notiz|Änderung(?:en)?|Inhalt|Text|sie|es)(?!\p{L})/iu;
const FROM_TO = /\bfrom\b.+\bto\b|\bwith\b|→|->|(?<!\p{L})von(?!\p{L}).+(?<!\p{L})(?:auf|zu|in)(?!\p{L})|(?<!\p{L})durch(?!\p{L})/iu;

export interface FileClaimResult { text: string; withheld: Array<{ kind: 'file_unchanged'; claim: string }>; /** Files a sentence was wrong about. */ files: string[]; /** Files that did change, but hold something else than the reply shows. */ misshown: string[] }

export function withholdUnprovenFileChanges(reply: string, ctx: ProofContext, opts: { /** Only file and app tools ran, so "it" can only be the file. */ onlyFiles: boolean; /** The request orders its one named file to be changed: "the file" is that one, and "saved" means with the change. */ changeAsked: boolean; /** Sentences a second look gave back, and where the doubted ones go (secondLook.ts). */ stands?: ReadonlySet<string>; doubted?: string[] }): FileClaimResult {
  const withheld: FileClaimResult['withheld'] = []; const files = new Set<string>(); const misshown = new Set<string>();
  const existing = ctx.watched.filter((w) => w.hash !== null);
  const single = ctx.watched.length === 1 && existing.length === 1 && opts.onlyFiles && opts.changeAsked
    && !ctx.confirmed.some((f) => !same(f, existing[0].path)) ? existing[0].path : null;
  const known = [...ctx.watched.map((w) => w.path), ...ctx.confirmed, ...(ctx.touched ?? [])];
  const resolve = (name: string): string | null => {
    if (path.isAbsolute(name)) return path.resolve(name);
    const base = path.basename(name).toLowerCase();
    const hit = known.filter((f) => path.basename(f).toLowerCase() === base);
    if (hit.length) return new Set(hit.map((f) => path.resolve(f).toLowerCase())).size === 1 ? hit[0] : null;
    const here = ctx.workspace ? path.resolve(ctx.workspace, name) : null;
    return here && fs.existsSync(here) ? here : null;
  };
  /** The file this sentence is wrong about, or null. */
  const wrongAbout = (sentence: string): { file: string; proof: FileProof } | null => {
    if (NOT_NOW.test(sentence) || /\?\s*$/.test(sentence)) return null;
    let kind: 'changed' | 'saved' | null = null;
    let wrong: { file: string; proof: FileProof } | null = null; let named = false;
    // Clause by clause, so "I read a.txt and updated b.txt" is judged by b.txt. A comma or "and" inside a file name does not cut.
    for (const clause of sentence.split(/\s*[,;](?=\s)\s*|\s+(?=(?:and|but|because|since|while|although|whereas|und|aber|sondern|weil|da|während|obwohl|denn)\s)/i)) {
      if (DENIED.test(clause)) { kind = null; if (fileNamesIn(clause).length) named = true; continue; }
      const says = SAYS_CHANGED.some((r) => r.test(clause)) || SAYS_HOLDS.test(clause) ? 'changed' as const : SAYS_SAVED.some((r) => r.test(clause)) ? 'saved' as const : null;
      if (says) kind = says; else if (/\b(?:read|opened|looked|checked|found)\b|(?<!\p{L})(?:gelesen|geöffnet|gefunden|geprüft)(?!\p{L})/iu.test(clause)) kind = null;
      const names = fileNamesIn(clause);
      for (const name of names) {
        named = true;
        if (!kind || wrong) continue;
        const at = clause.replace(/\\/g, '/').indexOf(name);
        if (at > 0 && SOURCE.test(clause.slice(0, at))) continue;
        if (at > 0 && SOURCE_BEFORE.test(clause.slice(0, at)) && fileNamesIn(sentence).some((o) => { const f = o === name ? null : resolve(o); return f !== null && proofFor(f, ctx) === 'changed'; })) continue;
        if (/^[`"'”“*]*\s+(?:(?:is|was|had|has|already|still|ist|war|gab|existiert\p{L}*|bereits|schon|noch)\s+)*(?:already|still|exist\p{L}*|there|taken|as before|bereits|schon|vorhanden|da|vergeben)(?!\p{L})/iu.test(clause.replace(/\\/g, '/').slice(at + name.length))) continue;
        const file = resolve(name); if (!file) continue;
        const proof = proofFor(file, ctx);
        if (proof === 'unchanged' || (proof === 'saved' && (kind === 'changed' || (opts.changeAsked && file === single)))) wrong = { file, proof };
      }
      if (!names.length && !named && says && single && !wrong && (ABOUT_A_FILE.test(sentence) || FROM_TO.test(clause))) {
        const proof = proofFor(single, ctx);
        if (proof === 'unchanged' || (proof === 'saved' && (says === 'changed' || opts.changeAsked))) wrong = { file: single, proof };
      }
    }
    return wrong;
  };
  const out: string[] = []; const lines = reply.split('\n'); let inFence = false; let shows: string | null = null;
  const said = new Set<string>();
  /** The file a block below this line is presented as the content of. */
  let presents: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      if (!inFence && !shows && presents) {
        const end = lines.findIndex((l, k) => k > i && /^\s*```/.test(l)); const body = lines.slice(i + 1, end < 0 ? lines.length : end);
        let held: string[] | null = null; try { held = squeeze(fs.readFileSync(presents, 'utf8')); } catch { /* unreadable: not judged */ }
        const shown = squeeze(body.join('\n'));
        // A part of the file, or one with "..." for the rest, is a fair picture of it.
        const part = held !== null && (shown.some((l) => /^(?:\.{3}|…)/.test(l)) || (shown.length > 0 && held.join('\n').includes(shown.join('\n'))));
        if (held !== null && !part) {
          misshown.add(presents); withheld.push({ kind: 'file_unchanged', claim: `shown as the content of ${path.basename(presents)}: ${shown.join(' / ').slice(0, 120)}` });
          out.push(`[Not right: ${path.basename(presents)} does not hold the text that was shown here. It holds:]`, '```text', ...held.slice(0, 30), ...(held.length > 30 ? ['…'] : []), '```');
          presents = null; i = end < 0 ? lines.length : end; continue;
        }
      }
      presents = null;
      if (!inFence && shows) {
        // The text shown as "what the file holds now" is not what it holds: it goes with the sentence that announced it.
        const end = lines.findIndex((l, k) => k > i && /^\s*```/.test(l));
        const body = lines.slice(i + 1, end < 0 ? lines.length : end).join('\n').replace(/\s+/g, ' ').trim();
        let held = ''; try { held = fs.readFileSync(shows, 'utf8').replace(/\s+/g, ' ').trim(); } catch { /* unreadable: counts as different */ }
        shows = null;
        if (body !== held) { i = end < 0 ? lines.length : end; continue; }
      }
      inFence = !inFence; out.push(line); continue;
    }
    if (inFence || !line.trim()) { out.push(line); continue; }
    shows = null;
    { const named = fileNamesIn(line).map(resolve).filter((f): f is string => f !== null); presents = SHOWS_CONTENT.test(line) && !DENIED.test(line) ? (new Set(named.map((f) => f.toLowerCase())).size === 1 ? named[0] : named.length ? null : single) : null; }
    let changed = false;
    const kept = line.split(/(?<=[.!?])\s+/).map((sentence) => {
      const wrong = wrongAbout(sentence);
      if (!wrong || opts.stands?.has(sentence)) return sentence;
      opts.doubted?.push(sentence);
      changed = true; shows = wrong.file; files.add(wrong.file);
      withheld.push({ kind: 'file_unchanged', claim: sentence.replace(/\s+/g, ' ').trim().slice(0, 160) });
      const key = wrong.file.toLowerCase(); if (said.has(key)) return ''; said.add(key);
      const name = path.basename(wrong.file);
      return wrong.proof === 'saved' ? `[Not done: ${name} was saved, but with the same content as before.]` : `[Not done: ${name} is unchanged on disk.]`;
    });
    const text = changed ? kept.filter(Boolean).join(' ') : line;
    if (text || !changed) out.push(text);
  }
  return withheld.length ? { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), withheld, files: [...files], misshown: [...misshown] } : { text: reply, withheld, files: [], misshown: [] };
}

const ASKS_CHANGE = /\b(?:change|update|edit|modify|replace|correct|fix|add|append|insert|remove|delete|set|rewrite|save|pack|zip)\b|(?<!\p{L})(?:änder\p{L}*|aktualisier\p{L}*|bearbeit\p{L}*|ersetz\p{L}*|korrigier\p{L}*|füg\p{L}*|ergänz\p{L}*|häng\p{L}*|lösch\p{L}*|entfern\p{L}*|speicher\p{L}*|trag\p{L}*|schreib\p{L}*|pack\p{L}*|zippe\p{L}*)(?!\p{L})/iu;
const DEPENDS = /\b(?:if|unless|in case|where needed|when needed)\b|(?<!\p{L})(?:falls|wenn|sofern|ob)(?!\p{L})/iu;
/** "Did you save it?", "Wann wurde die Datei geändert?": asks about a change, orders none. "Can you change ...?" orders one. */
const ASKS_ABOUT = /^\s*(?:and\s+|und\s+)?(?:did|have|has|had|was|were|is|are|does|do|when|what|which|who|why|how|where|hast|habe|hat|wurden?|ist|sind|wann|was|welche\p{L}*|wer|warum|wieso|wie|wo)(?!\p{L})/iu;
export const asksToChangeAFile = (requestText: string): boolean => requestText.split(/(?<=[.!?])\s+|\n+/).some((c) => ASKS_CHANGE.test(c) && !ASKS_ABOUT.test(c));

const OPENS = /\bopen\b|(?<!\p{L})öffne\p{L}*(?!\p{L})/iu;
/** The last word before the name that says how the file is meant is one of these, not "in" or "to". */
const FROM_IT = /(?<!\p{L})(?:from|using|with|up|read|based on|see|check|aus|von|laut|lies|lese|nimm|anhand)(?!\p{L})(?!.*(?<!\p{L})(?:in|into|to|im)(?!\p{L}))/iu;
const SOMEWHERE_ELSE = /\b(?:to|into|in|on)\s+(?:my|the|our|a|an)\s+(?:\w+\s+)?(?:calendar|form|page|site|website|chat|e-?mail|mail|message|notes?|tasks?|list|reminders?|spreadsheet|app)\b|(?<!\p{L})(?:in|zu|zum|zur|auf)\s+(?:meine\p{L}*|den|die|das|dem|der)\s+(?:Kalender|Formular|Seite|Chat|E-?Mail|Notiz\p{L}*|Aufgabe\p{L}*|Liste|Tabelle)(?!\p{L})/iu;
/** The file is what is to be changed, not where something is looked up: "change X in a.txt", "open a.txt and replace ...". */
export function changesTheFile(requestText: string, watched: readonly WatchedFile[]): boolean {
  return watched.length === 1 && isChanged(requestText, path.basename(watched[0].path));
}
function isChanged(requestText: string, name: string): boolean {
  let opened = false;
  for (const clause of requestText.replace(/"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]/g, (q) => (q.includes(name) ? q : '""')).split(/(?<=[.!?;])\s+|\n+|,\s+|\s+(?:and|then|und|dann)\s+/i)) {
    const at = clause.toLowerCase().indexOf(name.toLowerCase());
    const change = ASKS_CHANGE.test(clause) && !DENIED.test(clause);
    if (at >= 0 && change) return !FROM_IT.test(clause.slice(0, at));
    if (at >= 0) opened = OPENS.test(clause) || /^\s*(?:in|im)(?!\p{L})/iu.test(clause); else if (opened && change) return !SOMEWHERE_ELSE.test(clause);
  }
  return false;
}

/**
 * The one existing file the request orders to be changed, when it still holds exactly what it held before: nothing was achieved,
 * whatever ran. Null when the request leaves it open ("if needed") or the reply says that it was right already.
 */
export function targetStillUnchanged(requestText: string, reply: string, ctx: ProofContext): string | null {
  if (ctx.watched.length !== 1 || ctx.watched[0].hash === null || !asksToChangeAFile(requestText) || DEPENDS.test(requestText)) return null;
  if (/\balready\b|\bno changes? (?:was|were|is|are)?\s*(?:needed|necessary)\b|(?<!\p{L})(?:bereits|schon|keine Änderung)(?!\p{L})/iu.test(reply)) return null;
  const file = ctx.watched[0].path;
  if (!isChanged(requestText, path.basename(file))) return null;
  if (ctx.confirmed.length || !['unchanged', 'saved'].includes(proofFor(file, ctx))) return null;
  return file;
}
