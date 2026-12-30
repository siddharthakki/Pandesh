/**
 * The one way Pandesh changes a person's files.
 *
 * Until 2026-12-23 every tool wrote by itself, each with its own idea of "is something there", of replacing, reading back and undoing: one
 * tool protected an old file and the next one destroyed it. Here a caller says what it means (create, edit, replace), which state of the disk
 * it believes in, and what the file shall hold. The disk is compared with that belief at the moment of the write; when it differs nothing is
 * written and the caller gets a code and what can be done next. The old content is saved for Undo before anything changes, the new content
 * is put in place in one step and read back. The result is the proof other layers ask for (provenChange), not the words of a reply.
 *
 * Pandesh's own database, logs, caches and temporary files do not come here. core/test/fileCommit.architecture.test.ts holds the border.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractDocument } from '../attachments/documentExtraction';
import { detectContent } from '../attachments/mime';
import { keptFilesRule, ruleCovers } from './keptFiles';
import { dropLeftFolders, noteMadeFolders } from './madeFolders';
import { dropBeforeImage, getReceipt, isLockError, moveExclusive, receiptsWhere, recordReceipt, saveBeforeBytes, saveBeforeImage, sha256OfFile, stillAsLeft, strictIo, undoReceipt, writeFileWithUndo, type BeforeImage, type StrictIo, type UndoReceipt, type UndoResult } from './undoReceipts';

export { dropBeforeImage, moveExclusive, saveBeforeImage, type BeforeImage } from './undoReceipts';

/** What the caller believes is on the disk: nothing, or exactly the content with this digest. */
export type Believed = 'absent' | { sha256: string };
/** create: nothing may be there. edit: a change to the content the caller has read. replace: other content in place of the old one. */
export type CommitIntent = 'create' | 'edit' | 'replace';
export type CommitRefusal =
  | 'exists' | 'changed' | 'gone' | 'unreadable' | 'outside' | 'locked' | 'protected' | 'bad_name'
  | 'kept' /* the person said that the old file stays */ | 'no_order' /* nobody asked for a replacement */ | 'no_undo' /* the old content cannot be kept */
  | 'failed' | 'unverified';

export interface UndoPlace { /** Default: the folder configureFileCommits named. */ dataDir?: string | null; attemptId?: string | null; conversationId?: string | null }
/** The place of a governed call: the turn it belongs to, and its chat. */
export const undoOf = (ctx?: { attemptId?: string; turnAttemptId?: string; correlationId?: string }): UndoPlace => ({ attemptId: ctx?.turnAttemptId ?? ctx?.attemptId, conversationId: ctx?.correlationId });
export interface CommitInput {
  path: string;
  /** text: takes over line ends, byte-order mark and encoding of the file it changes. bytes: exactly these. file: a finished file (\`take\`: a temporary one, used up). */
  content: { text: string } | { bytes: Buffer } | { file: string; take?: boolean; copyOf?: boolean };
  believed: Believed;
  intent: CommitIntent;
  /** Needed to replace: the person's own words, or an approval. \`namedLoss\`: the card said that the old content goes, so it may go even where it cannot be kept. */
  order?: { by: 'person' | 'approval'; namedLoss?: boolean };
  /** The file has to lie in this folder, also behind links. */
  within?: string | null;
  /** The old version when the caller had to save it before asking (Full Access). */
  before?: BeforeImage;
  /** false: the caller keeps a journal of its own that can undo this (organizing a folder, a spell). */
  undo?: UndoPlace | false;
  /** Sets Windows' mark "came from the internet" (content given as bytes). */
  fromInternet?: boolean;
}
export interface CommitDone {
  ok: true; path: string; before: string | null; after: string; bytes: number;
  /** false: the file held this already and was not written. */
  changed: boolean;
  undoId: string | null;
  /** With text: what is in the file now, in its own line ends. */
  text?: string;
  /** Something the person should know (another program's version was kept beside it, the undo record is unfinished). */
  note?: string;
  internetMark?: boolean;
}
export interface CommitRefused { ok: false; path: string; code: CommitRefusal; /** For the model: what happened and what it can do next. */ message: string; next: string; /** The disk is not as it was before the call. */ changed: boolean }
export type CommitResult = CommitDone | CommitRefused;

// ------------------------------------------------------------------ the disk

export type DiskState = { kind: 'absent' } | { kind: 'file'; sha256: string; size: number; readOnly: boolean } | { kind: 'folder' } | { kind: 'link' } | { kind: 'other' } | { kind: 'unreadable'; code: string };
/** What is there now. Only a plain "no such file" is absent; everything unclear is unreadable, never free. */
export function diskState(file: string): DiskState {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return { kind: 'link' };
    if (st.isDirectory()) return { kind: 'folder' };
    if (!st.isFile()) return { kind: 'other' };
    return { kind: 'file', sha256: sha256OfFile(file), size: st.size, readOnly: !(st.mode & 0o200) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'EIO';
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'absent' } : { kind: 'unreadable', code };
  }
}
/** The state as something to believe in. A folder, a link or an unreadable file gives a digest nothing has, so a write is refused. */
export const believedNow = (state: DiskState): Believed => (state.kind === 'absent' ? 'absent' : { sha256: state.kind === 'file' ? state.sha256 : `not a file (${state.kind})` });

const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
/** A file name Windows cannot keep as written: an illegal character, a trailing dot or space, or a reserved device name. */
export function isInvalidWindowsFileName(name: string): boolean {
  return /[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || RESERVED_WINDOWS_NAME.test(name);
}

/** Inside the folder, also after links and junctions are followed. */
function liesWithin(root: string, target: string): boolean {
  const under = (a: string, b: string) => { const rel = path.relative(a, b); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  try {
    // One folder has several spellings (a short name such as C:\Users\RUNNER~1, a junction): only the real places are compared.
    if (!fs.existsSync(root)) return under(path.resolve(root), target);
    let probe = target;
    while (!fs.existsSync(probe)) { const up = path.dirname(probe); if (up === probe) return false; probe = up; }
    return under(fs.realpathSync.native(root), fs.realpathSync.native(probe));
  } catch { return false; }
}

// ------------------------------------------------------------------ text as the file keeps it

export type TextEncoding = 'utf8' | 'utf16le' | 'cp1252';
/** Windows' old one-byte text: 0x80 to 0x9F; the rest is the same number as in Unicode. */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
/**
 * The text of a file in the encoding it has. Read as UTF-8, a file of an older Windows program shows a sign for "unknown" in place of
 * every umlaut, and a change of one line then wrote those signs back over all of them.
 */
export function decodeText(raw: Buffer): { text: string; encoding: TextEncoding } {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) return { text: raw.toString('utf16le'), encoding: 'utf16le' };
  const text = raw.toString('utf8');
  if (!text.includes('\ufffd') || raw.includes(0) || Buffer.from(text, 'utf8').equals(raw)) return { text, encoding: 'utf8' };
  return { text: raw.toString('latin1').replace(/[\u0080-\u009f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]), encoding: 'cp1252' };
}
export function encodeText(text: string, encoding: TextEncoding): Buffer {
  if (encoding === 'utf16le') return Buffer.from(text.startsWith('\ufeff') ? text : `\ufeff${text}`, 'utf16le');
  if (encoding === 'cp1252') {
    const bytes = Buffer.alloc(text.length); let fits = true;
    for (let i = 0; i < text.length && fits; i++) {
      const c = text.charCodeAt(i);
      if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) bytes[i] = c;
      else { const at = CP1252.indexOf(text[i]); if (at >= 0) bytes[i] = 0x80 + at; else fits = false; }
    }
    if (fits) return bytes;
  }
  return Buffer.from(text, 'utf8'); // a sign the old encoding does not have: the whole file becomes UTF-8, nothing is lost
}

/** New text the way the old file keeps its text: byte-order mark, and its line ends. A file that uses only one kind keeps only that kind. */
export function inStyleOf(old: string, text: string): string {
  const crlf = (old.match(/\r\n/g) ?? []).length; const lf = (old.match(/(?<!\r)\n/g) ?? []).length;
  let out = text;
  if (crlf && !lf) out = out.replace(/(?<!\r)\n/g, '\r\n');
  else if (lf && !crlf) out = out.replace(/\r\n/g, '\n');
  // The old file mixes both: only text that is of one kind itself goes over to the more frequent one.
  else if (crlf > lf && !/\r\n/.test(out)) out = out.replace(/\n/g, '\r\n');
  else if (lf > crlf && !/(?<!\r)\n/.test(out)) out = out.replace(/\r\n/g, '\n');
  return old.startsWith('\ufeff') && !out.startsWith('\ufeff') ? `\ufeff${out}` : out;
}
const flat = (text: string): string => text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');

// ------------------------------------------------------------------ what was changed, for everybody who needs proof

export interface FileChange { path: string; before: string | null; after: string | null; atMs: number; conversationId: string | null; attemptId: string | null; undoId: string | null; how: 'commit' | 'move' | 'app' | 'undo' }
const changes: FileChange[] = [];
const sameFile = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
/** Two chats are never mixed up; a helper that runs under another id (a mission step) still counts. */
const otherChat = (a: string | null | undefined, b: string | null | undefined) => Boolean(a?.startsWith('conv_') && b?.startsWith('conv_') && a !== b);
function note(change: Omit<FileChange, 'atMs' | 'conversationId' | 'attemptId'>, undo: UndoPlace | false | undefined): void {
  changes.push({ ...change, path: path.resolve(change.path), atMs: Date.now(), conversationId: (undo && undo.conversationId) || null, attemptId: (undo && undo.attemptId) || null });
  if (changes.length > 5000) changes.splice(0, 1000);
}
/** A command changed this file, and its old content is still known: it is kept, so that the change can be undone like any other. */
export function noteChangeByOther(file: string, old: Buffer, undo: UndoPlace): string | null {
  const dataDir = undoDir(undo); const now = diskState(file); const was = createHash('sha256').update(old).digest('hex');
  if (now.kind !== 'file' || now.sha256 === was) return null;
  const before = dataDir ? saveBeforeBytes(dataDir, old, was) : null;
  const undoId = dataDir && before ? recordReceipt(dataDir, { attemptId: undo.attemptId ?? '', conversationId: undo.conversationId ?? null, kind: 'replaced', to: path.resolve(file), before })?.id ?? null : null;
  note({ path: file, before: was, after: now.sha256, undoId, how: 'app' }, undo);
  return undoId;
}
/** The same for a file that is gone, by a command or into the Recycle Bin: its last version is kept, so that it can be brought back. */
export function noteRemoval(file: string, old: Buffer, undo: UndoPlace): string | null {
  const dataDir = undoDir(undo); if (diskState(file).kind !== 'absent') return null;
  const was = createHash('sha256').update(old).digest('hex'); const before = dataDir ? saveBeforeBytes(dataDir, old, was) : null;
  const undoId = dataDir && before ? recordReceipt(dataDir, { attemptId: undo.attemptId ?? '', conversationId: undo.conversationId ?? null, kind: 'removed', to: path.resolve(file), before })?.id ?? null : null;
  note({ path: file, before: was, after: null, undoId, how: 'app' }, undo);
  return undoId;
}
export const changesSince = (sinceMs: number, conversationId?: string | null): readonly FileChange[] => changes.filter((c) => c.atMs >= sinceMs && !otherChat(c.conversationId, conversationId));
/**
 * What Pandesh itself knows about this file since that moment: 'changed' (it holds what Pandesh put there, and that is not what was there
 * before), 'unchanged' (put back as it was), or null (Pandesh did not write it, or somebody wrote over it since: look at the disk).
 */
export function provenChange(file: string, sinceMs: number, conversationId?: string | null): 'changed' | 'unchanged' | null {
  const own = changesSince(sinceMs, conversationId).filter((c) => sameFile(c.path, file));
  if (!own.length) return null;
  const now = diskState(file); const last = own[own.length - 1];
  if ((now.kind === 'file' ? now.sha256 : now.kind === 'absent' ? null : undefined) !== last.after) return null;
  return own[0].before === last.after ? 'unchanged' : 'changed';
}

// ------------------------------------------------------------------ settings of the process and of a turn

let defaultDataDir: string | null = null;
/** Core's start names the data folder once: a tool that knows nothing about Undo still keeps the old version. */
export function configureFileCommits(options: { dataDir: string | null }): void { defaultDataDir = options.dataDir; }
const undoDir = (undo: UndoPlace | false | undefined): string | null => (undo === false ? null : undo?.dataDir ?? defaultDataDir);

const words = new Map<string, { requestText: string; sinceMs: number }>();
/** What the person said in this turn, for "do not replace the old file": it holds for every tool of the conversation. */
export function noteRequest(conversationId: string | null | undefined, requestText: string, sinceMs = Date.now()): void {
  if (!conversationId) return;
  words.delete(conversationId); words.set(conversationId, { requestText, sinceMs });
  if (words.size > 200) words.delete(words.keys().next().value!);
}

/** What the person said in the turn that runs in this conversation; '' when nobody noted it. */
export const requestSaid = (conversationId: string | null | undefined): string => (conversationId ? words.get(conversationId)?.requestText ?? '' : '');

// ------------------------------------------------------------------ the checks

const refused = (file: string, code: CommitRefusal, what: string, next: string, changed = false): CommitRefused =>
  ({ ok: false, path: file, code, next, changed, message: `NOT WRITTEN: ${what}${changed ? '' : ' Nothing was changed.'} ${next}`.trim() });
const PROTECTED_KIND = { folder: 'is a folder', link: 'is a link to another file', other: 'is not a regular file' } as const;

function refusalFor(input: Pick<CommitInput, 'path' | 'believed' | 'intent' | 'order' | 'within' | 'undo'>, file: string, state: DiskState, newText: string | null): CommitRefused | null {
  const name = path.basename(file);
  if (process.platform === 'win32' && isInvalidWindowsFileName(name)) return refused(file, 'bad_name', `"${name}" is not a valid file name on this PC.`, 'Choose another name.');
  if (input.within && !liesWithin(input.within, file)) return refused(file, 'outside', `${name} would lie outside the folder ${input.within}.`, 'Use a place inside that folder.');
  if (state.kind === 'unreadable') return refused(file, isLockError({ code: state.code }) ? 'locked' : 'unreadable', `${name} is there but cannot be read (${state.code}): another program may have it open.`, 'Ask the person to close it, then try again.');
  if (state.kind === 'folder' || state.kind === 'link' || state.kind === 'other') return refused(file, 'protected', `${name} ${PROTECTED_KIND[state.kind]}.`, 'Use another name.');
  if (input.intent === 'create' || input.believed === 'absent') {
    return state.kind === 'absent' ? null : refused(file, 'exists', `${name} already exists, and a new file never replaces one.`, 'It was left as it is. Use another name, or change it only if the person asked for that.');
  }
  if (state.kind === 'absent') return refused(file, 'gone', `${name} is no longer there.`, 'Look at the folder again before going on.');
  if (state.sha256 !== input.believed.sha256) return refused(file, 'changed', `${name} was changed since it was read, and that newer version is kept.`, 'Read it again and make the change anew.');
  if (state.readOnly) return refused(file, 'protected', `${name} is read-only.`, 'Tell the person; they can take the write protection off.');
  if (input.intent === 'edit') return null;
  const said = input.undo && input.undo.conversationId ? words.get(input.undo.conversationId) : undefined;
  const rule = said ? keptFilesRule(said.requestText) : null;
  // A file this turn made itself is its own work, and text that still holds all of the old text only adds to it.
  if (said && rule && ruleCovers(rule, file) && changesSince(said.sinceMs, input.undo ? input.undo.conversationId : null).find((c) => sameFile(c.path, file))?.before !== null) {
    let old = ''; try { old = flat(decodeText(fs.readFileSync(file)).text).trim(); } catch { /* compared as empty: refused below */ }
    if (state.size > 0 && !(old && newText !== null && flat(newText).includes(old))) {
      const other = rule.instead[0] ? `save it as ${rule.instead[0]}, as the person said` : 'use another name beside it and tell the person which';
      return refused(file, 'kept', `${name} is already there and the person said it must not be replaced. It was not touched.`, `If the content is not saved yet, ${other}; if it already is, say so and end the turn.`);
    }
  }
  if (!input.order) return refused(file, 'no_order', `${name} already exists and nobody asked to replace it.`, 'Use another name, or ask the person.');
  return null;
}

/** The same checks without writing: before a card is shown, so nobody is asked about something that cannot happen. */
export function checkCommit(input: Pick<CommitInput, 'path' | 'believed' | 'intent' | 'order' | 'within' | 'undo'> & { text?: string }): CommitRefused | null {
  const file = path.resolve(input.path);
  return refusalFor(input, file, diskState(file), input.text ?? null);
}

/** Folders made for the file, innermost last; taken away again when the file did not come about. */
function makeFolders(dir: string): string[] {
  const missing: string[] = [];
  for (let d = dir; !fs.existsSync(d); d = path.dirname(d)) { missing.unshift(d); if (path.dirname(d) === d) break; }
  const made: string[] = [];
  try { for (const d of missing) { fs.mkdirSync(d); made.push(d); } } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') { dropFolders(made); throw err; } fs.mkdirSync(dir, { recursive: true }); }
  return made;
}
function dropFolders(made: string[]): void { for (const d of [...made].reverse()) try { fs.rmdirSync(d); } catch { return; /* somebody uses it */ } }

const LOCKED_NEXT = 'Ask the person to save and close it there, then try again.';
export const INTERNET_MARK = '[ZoneTransfer]\r\nZoneId=3\r\n';

// ------------------------------------------------------------------ the write

export function commitFile(input: CommitInput, io: StrictIo = strictIo): CommitResult {
  const file = path.resolve(input.path); const name = path.basename(file);
  const state = diskState(file);
  const given = 'text' in input.content ? input.content.text : null;
  const no = refusalFor(input, file, state, given);
  if (no) return no;

  // What the file shall hold.
  let bytes: Buffer | undefined; let text: string | undefined; let source: { path: string; sha256: string; size: number; take?: boolean; copyOf?: boolean } | undefined;
  try {
    if ('text' in input.content) {
      const old = state.kind === 'file' && state.size > 0 ? decodeText(fs.readFileSync(file)) : null;
      text = old ? inStyleOf(old.text, input.content.text) : input.content.text;
      bytes = encodeText(text, old?.encoding ?? 'utf8');
    } else if ('bytes' in input.content) bytes = input.content.bytes;
    else source = { path: input.content.file, sha256: sha256OfFile(input.content.file), size: fs.statSync(input.content.file).size, take: input.content.take, copyOf: input.content.copyOf };
  } catch (err) { return refused(file, 'failed', `the new content of ${name} could not be read (${String((err as Error)?.message ?? err)}).`, 'Try again.'); }

  // The old content, kept before anything happens.
  const dataDir = undoDir(input.undo);
  const undo = input.undo || {};
  const old = state.kind === 'file' ? state.sha256 : null;
  const meant = source?.sha256 ?? createHash('sha256').update(bytes!).digest('hex');
  if (old === meant) {
    if (source?.take) try { fs.rmSync(source.path, { force: true }); } catch { /* a temporary file, removed by its maker */ }
    if (input.before) dropBeforeImage(input.before);
    return { ok: true, path: file, before: old, after: old, bytes: source?.size ?? bytes!.length, changed: false, undoId: null, ...(text !== undefined ? { text } : {}) };
  }
  let before = input.before;
  if (old !== null && !before && dataDir) before = saveBeforeImage(dataDir, file) ?? undefined;
  if (old !== null && !before && input.undo !== false && !(input.order?.namedLoss)) return refused(file, 'no_undo', `the old version of ${name} cannot be kept for Undo (over 64 MB, or no place for it).`, 'Save the result under another name.');
  if (before && before.sha256 !== old) { if (!input.before) dropBeforeImage(before); return refused(file, 'changed', `${name} was changed just now, and that newer version is kept.`, 'Read it again and make the change anew.'); }

  let made: string[] = [];
  try { made = makeFolders(path.dirname(file)); } catch (err) { if (!input.before) dropBeforeImage(before); return refused(file, 'failed', `the folder ${path.dirname(file)} could not be made (${(err as NodeJS.ErrnoException).code ?? 'error'}).`, 'Choose another place.'); }
  // A link made in the meantime must not lead out of the folder.
  if (made.length && input.within && !liesWithin(input.within, file)) { dropFolders(made); return refused(file, 'outside', `${name} would lie outside the folder ${input.within}.`, 'Use a place inside that folder.'); }

  let internetMark: boolean | undefined;
  const marking: StrictIo = !input.fromInternet ? io : { ...io, writeNew: (f, b, like) => { io.writeNew(f, b, like); internetMark = markFromInternet(f); } };
  const placed = writeFileWithUndo(before || old === null ? dataDir : null, { attemptId: undo.attemptId ?? '', conversationId: undo.conversationId ?? null, to: file, ...(source ? { file: source } : { bytes }), ...(before ? { before } : old !== null ? { replaces: old } : {}) }, marking);
  if (!placed.ok) {
    if (!placed.changed) dropFolders(made);
    if (!placed.keepBefore && !input.before) dropBeforeImage(before);
    const next = placed.code === 'locked' ? LOCKED_NEXT : placed.code === 'changed' ? 'Read it again and make the change anew.' : placed.code === 'exists' ? 'It was left as it is. Use another name.' : placed.changed ? 'Tell the person exactly this.' : 'Tell the person; do not report it as done.';
    return { ok: false, path: file, code: placed.code, changed: placed.changed, next, message: `${placed.message} ${next}` };
  }
  const undoId = dataDir && (before || old === null) ? placed.receipt.id : null;
  if (source?.take) try { fs.rmSync(source.path, { force: true }); } catch { /* a temporary file, removed by its maker */ }
  note({ path: file, before: old, after: placed.receipt.sha256, undoId, how: 'commit' }, input.undo);
  const notes = [placed.note, undoId && !placed.finalized ? `The file was written, but Pandesh could not finish its undo record ${undoId}${before ? ` (the previous version is saved at ${before.file})` : ''}. Tell the user this; Undo completes the record when it next can.` : null, old !== null && !undoId && input.undo !== false ? 'The old version could not be kept, so this cannot be undone.' : null].filter(Boolean).join(' ');
  return { ok: true, path: file, before: old, after: placed.receipt.sha256, bytes: placed.receipt.size, changed: old !== placed.receipt.sha256, undoId, ...(text !== undefined ? { text } : {}), ...(notes ? { note: notes } : {}), ...(internetMark !== undefined ? { internetMark } : {}) };
}

function markFromInternet(file: string): boolean {
  try { fs.writeFileSync(`${file}:Zone.Identifier`, INTERNET_MARK); return fs.readFileSync(`${file}:Zone.Identifier`, 'utf8') === INTERNET_MARK; } catch { return false; /* a drive without marks (exFAT, some network drives) */ }
}

/** A new file under the first free name: nameFor(1), nameFor(2), ... */
export function commitUnderFreeName(nameFor: (n: number) => string, input: Omit<CommitInput, 'path' | 'believed' | 'intent' | 'order'>): CommitResult {
  for (let n = 1; ; n++) {
    const r = commitFile({ ...input, path: nameFor(n), believed: 'absent', intent: 'create' });
    if (r.ok || r.code !== 'exists' || n >= 10_000) return r;
  }
}
/** "plan (2).txt" beside plan.txt. */
export const numbered = (file: string) => (n: number): string => { if (n === 1) return file; const ext = path.extname(file); return path.join(path.dirname(file), `${path.basename(file, ext)} (${n})${ext}`); };

/** A move or a rename. Never over another file; the file is where it was when it cannot be done. */
export function moveFile(input: { from: string; to: string; believed?: { sha256: string }; within?: string | null; undo?: UndoPlace | false }): CommitResult {
  const from = path.resolve(input.from); const to = path.resolve(input.to); const name = path.basename(from);
  const caseOnly = from !== to && process.platform === 'win32' && from.toLowerCase() === to.toLowerCase();
  const state = diskState(from);
  if (state.kind === 'absent') return refused(from, 'gone', `${name} is no longer there.`, 'Look at the folder again.');
  if (state.kind !== 'file') return refused(from, state.kind === 'unreadable' ? 'locked' : 'protected', `${name} ${state.kind === 'unreadable' ? `cannot be read (${state.code}): another program may have it open` : PROTECTED_KIND[state.kind]}.`, state.kind === 'unreadable' ? LOCKED_NEXT : 'Only a single file is moved.');
  if (input.believed && input.believed.sha256 !== state.sha256) return refused(from, 'changed', `${name} was changed in the meantime.`, 'Look at it again.');
  const no = caseOnly ? null : refusalFor({ path: to, believed: 'absent', intent: 'create', within: input.within }, to, diskState(to), null);
  if (no) return no;
  let made: string[] = [];
  try {
    made = makeFolders(path.dirname(to));
    if (caseOnly) fs.renameSync(from, to); else moveExclusive(from, to);
  } catch (err) {
    dropFolders(made);
    const code: CommitRefusal = (err as NodeJS.ErrnoException).code === 'EEXIST' ? 'exists' : isLockError(err) ? 'locked' : 'failed';
    return refused(from, code, code === 'exists' ? `${path.basename(to)} appeared in the meantime; nothing was overwritten.` : code === 'locked' ? `${name} is open in another program or write-protected.` : `${name} could not be moved (${String((err as Error)?.message ?? err)}).`, code === 'locked' ? LOCKED_NEXT : 'Look at the folder again.');
  }
  const now = diskState(to);
  const there = now.kind === 'file' && now.sha256 === state.sha256 && (caseOnly ? fs.readdirSync(path.dirname(to)).includes(path.basename(to)) : !fs.existsSync(from));
  if (!there) return refused(to, 'unverified', `${path.basename(to)} is not the same file after the move, or the old one is still there.`, 'Look at the folder and tell the person what is there.', true);
  noteMadeFolders(made);
  const left = dropLeftFolders(path.dirname(from));
  const dataDir = undoDir(input.undo);
  const undoId = dataDir ? recordReceipt(dataDir, { attemptId: (input.undo && input.undo.attemptId) || '', conversationId: input.undo ? input.undo.conversationId : null, kind: 'moved', from, to })?.id ?? null : null;
  if (!caseOnly) note({ path: from, before: state.sha256, after: null, undoId, how: 'move' }, input.undo);
  note({ path: to, before: null, after: state.sha256, undoId, how: 'move' }, input.undo);
  return { ok: true, path: to, before: null, after: state.sha256, bytes: state.size, changed: true, undoId, ...(left.length ? { note: `The folder ${left.map((d) => path.basename(d)).join(', ')} that had been made for it is empty now and was removed.` } : {}) };
}

/** Undo of one change, on the same record: what was put back does not count as changed any more. */
function undoOne(dataDir: string, conversationId: string | null, receiptId?: string | null): UndoResult {
  const r = undoReceipt(dataDir, conversationId, receiptId);
  if (r.ok && r.receipt) for (const p of [r.receipt.to, r.receipt.from]) {
    if (!p) continue;
    const now = diskState(p);
    note({ path: p, before: r.receipt.kind === 'removed' ? null : r.receipt.sha256, after: now.kind === 'file' ? now.sha256 : null, undoId: null, how: 'undo' }, { conversationId });
  }
  return r;
}

// ------------------------------------------------------------------ undo, file by file

/** One file of a turn that can be put back to what it was before the turn. */
export interface UndoOffer { id: string; path: string }
const canBePutBack = (r: UndoReceipt): boolean => r.kind === 'removed' ? r.status === 'active' && !fs.existsSync(r.to) && Boolean(r.before && fs.existsSync(r.before.file)) : r.status === 'active' && stillAsLeft(r) && (r.kind !== 'replaced' || Boolean(r.before && fs.existsSync(r.before.file))) && (r.kind !== 'moved' || Boolean(r.from && (sameFile(r.from, r.to) || !fs.existsSync(r.from))));
/** The files of a turn that can still be undone, the latest change first: one offer per file, named after its last change. */
export function undoOffers(attemptId: string, dataDir: string | null = defaultDataDir): UndoOffer[] {
  if (!dataDir || !attemptId) return [];
  const out: UndoOffer[] = []; const seen = new Set<string>();
  for (const r of receiptsWhere(dataDir, (o) => o.attemptId === attemptId)) {
    const key = path.resolve(r.to).toLowerCase();
    if (seen.has(key) || r.status !== 'active') continue;
    seen.add(key); // an older change of the same file is never offered over a newer one
    if (canBePutBack(r)) out.push({ id: r.id, path: r.to });
  }
  return out;
}

export interface TurnUndo { ok: boolean; /** nothing changed on the disk by this call */ already?: boolean; path: string | null; how?: 'removed' | 'put_back' | 'moved_back'; message: string }
/**
 * Puts one file of a turn back to what it was before that turn. A file the turn wrote several times goes back through all of those versions,
 * as long as each one is what the next one replaced; an edit of the person in between ends it there. Nothing is done when the file is not as
 * the turn left it, and nothing the second time.
 */
export function undoTurnFile(attemptId: string, undoId: string, dataDir: string | null = defaultDataDir): TurnUndo {
  let r = dataDir ? getReceipt(dataDir, undoId) : null;
  if (!dataDir || !r || r.attemptId !== attemptId) return { ok: false, path: null, message: 'NOT UNDONE: there is no such change in that turn. Nothing was changed.' };
  if (r.status === 'undone') return { ok: true, already: true, path: r.to, message: `Already undone (receipt ${r.id}); nothing changed this time.` };
  const of = receiptsWhere(dataDir, (o) => o.attemptId === attemptId).filter((x) => sameFile(x.to, r!.to));
  let done: UndoResult | null = null; let last = r;
  while (r) {
    const step = undoOne(dataDir, r.conversationId, r.id);
    if (!step.ok) return done ? { ok: true, path: last.to, how: 'put_back', message: `${done.message} It could not go back further: ${step.message}` } : { ok: false, path: r.to, message: step.message };
    done = step; last = r;
    const was: string | undefined = r.kind === 'replaced' || r.kind === 'removed' ? r.before?.sha256 : undefined; const at: string = r.createdAt; const id: string = r.id;
    r = was ? of.find((x) => x.id !== id && x.createdAt <= at && x.sha256 === was && (x.kind === 'replaced' || x.kind === 'created') && getReceipt(dataDir, x.id)?.status === 'active') ?? null : null;
  }
  return { ok: true, path: last.to, how: last.kind === 'moved' ? 'moved_back' : last.kind === 'replaced' || last.kind === 'removed' ? 'put_back' : 'removed', message: done!.message };
}

/** The receipt as it is shown: with what can be undone at this moment. */
export function withUndoOffers<T extends { attemptId: string; evidence: object }>(receipt: T): T {
  const undo = undoOffers(receipt.attemptId);
  return undo.length ? { ...receipt, evidence: { ...receipt.evidence, undo } } : receipt;
}
/** What happened to the file, for the person who clicked Undo. */
export function undoInWords(r: TurnUndo, lang: 'en' | 'de' = 'en'): string {
  const de = lang === 'de'; const name = r.path ? path.basename(r.path) : '';
  if (!r.path) return de ? 'Diese Änderung gibt es nicht mehr. Es wurde nichts geändert.' : 'There is no such change any more. Nothing was changed.';
  if (r.already) return de ? `${name}: Das ist schon rückgängig gemacht. Es wurde nichts geändert.` : `${name}: this was undone already. Nothing was changed.`;
  if (!r.ok) {
    const now = diskState(r.path);
    if (now.kind === 'absent') return de ? `${name} ist nicht mehr da. Es wurde nichts geändert.` : `${name} is no longer there. Nothing was changed.`;
    if (/open in another program/.test(r.message)) return de ? `${name} ist in einem anderen Programm offen. Schließ es dort und versuch es noch einmal.` : `${name} is open in another program. Close it there, then try again.`;
    if (/changed since/.test(r.message)) return de ? `${name} wurde seitdem geändert und bleibt deshalb, wie es ist.` : `${name} was changed since then, so it stays as it is.`;
    return de ? `${name} ließ sich nicht zurücksetzen. Es wurde nichts geändert.` : `${name} could not be put back. Nothing was changed.`;
  }
  const what = r.how === 'removed' ? (de ? `${name} ist wieder entfernt.` : `${name} was removed again.`) : r.how === 'moved_back' ? (de ? `${name} ist wieder an seinem alten Platz.` : `${name} is back in its old place.`) : de ? `${name} ist wieder wie vorher.` : `${name} is as it was before.`;
  return r.message.includes('could not go back further') ? (de ? `${name} ist eine Fassung zurückgesetzt; weiter zurück ging es nicht.` : `${name} went back one version; it could not go back further.`) : what;
}

const ASKS_UNDO = /\b(?:undo|revert|roll(?:ed|ing)?\s?back|restore|undelete|recover|(?:put|bring|get|give)\s+(?:\S+\s+){1,4}back|(?:want|need)\s+(?:it|that|them|both|the\s+\S+|my\s+\S+)\s+back|change\s+(?:\S+\s+){0,3}back|take\s+(?:it|that|this)\s+back)\b|(?<!\p{L})(?:rückgängig|zurücknehmen|zurücksetzen|zurückholen|wiederherstell\p{L}*|nimm\s.{0,40}zurück|(?:hol|bring|gib)\p{L}*\s.{0,40}(?:zurück|wieder)|mach\p{L}*\s.{0,40}zurück|stell\p{L}*\s.{0,40}wieder\s+her)(?!\p{L})/iu;
export const asksToUndo = (requestText: string): boolean => ASKS_UNDO.test(requestText);
/**
 * The model's undo. With an id: that change, when it is of this chat. Without one: the latest change of this turn; a change of an earlier
 * turn only when the person asks for an undo, and then only of the latest turn that changed something. `reached` is what an earlier call of
 * this turn already went back to: a second call without an id never goes on to the turn before that.
 */
const BARE_UNDO = /^(?:(?:no|nein|oh|ok(?:ay)?|please|bitte|bro|sorry|hey|(?:that|this|it)\s+was\s+(?:a\s+mistake|wrong)|das\s+war\s+(?:ein\s+fehler|falsch))[\s,!.:;-]+)*(?:(?:undo|revert|roll\s*back|reverse)(?:\s+(?:that|this|it|them|all|everything|all\s+of\s+(?:it|that|them)|the\s+last\s+(?:step|change|changes|thing)|please))*|(?:take|put|bring|get)\s+(?:that|it|them|both|everything|all\s+of\s+them)\s+back|(?:hol|bring)\w*\s+(?:sie|es|das|alles)\s+(?:bitte\s+)?(?:wieder\s+)?zurück|(?:mach\w*\s+)?(?:das|es|alles)\s+(?:bitte\s+)?(?:wieder\s+)?rückgängig(?:\s+machen)?|rückgängig(?:\s+machen)?)(?:\s*,?\s*please|\s+bitte)?[\s.!]*$/i;
/** "Undo that" with nothing named: the whole last step is meant, not one file of it. */
export const undoesTheWholeStep = (text: string): boolean => BARE_UNDO.test(String(text ?? '').trim());

/** Every file of the turn that is undone, newest first; what could not be put back is said beside it. */
export function undoWholeTurn(input: Parameters<typeof undoForModel>[0]): ReturnType<typeof undoForModel> {
  const first = undoForModel(input); if (!first.turn) return first;
  const done = first.ok ? [first] : []; const kept = first.ok ? [] : [first]; const turn = first.turn;
  // Every file of the turn, also one that cannot be put back (changed since): it is refused with its reason, not passed over in silence.
  const seen = new Set([first.path ? path.resolve(first.path).toLowerCase() : '']);
  for (const r of receiptsWhere(input.dataDir, (o) => o.attemptId === turn)) {
    const file = path.resolve(r.to).toLowerCase(); if (seen.has(file) || r.status !== 'active') continue;
    seen.add(file); const u = undoTurnFile(turn, r.id, input.dataDir); (u.ok ? done : kept).push({ ...u, turn });
  }
  if (done.length + kept.length === 1) return first;
  const words = (r: { message: string }) => r.message.replace(/ Of the same turn can also be undone:.*$/, '');
  return { ...(done[0] ?? first), ok: done.length > 0, turn: first.turn, message: [`${done.length} of ${done.length + kept.length} changes of that turn were undone.`, ...done.map((r) => `- ${words(r)}`), ...kept.map((r) => `- NOT UNDONE ${r.path ?? ''}: ${words(r)}`)].join('\n') };
}

export function undoForModel(input: { dataDir: string; attemptId: string; conversationId: string | null; requestText: string; undoId?: string | null; reached?: string | null }): TurnUndo & { turn?: string } {
  const { dataDir, conversationId } = input; const chat = (id: string | null) => (id || null) === (conversationId || null);
  const run = (turn: string, id: string) => {
    const r = undoTurnFile(turn, id, dataDir); const more = r.ok ? undoOffers(turn, dataDir) : [];
    return { ...r, turn, message: `${r.message}${more.length ? ` Of the same turn can also be undone: ${more.slice(0, 5).map((o) => `${path.basename(o.path)} (receipt ${o.id})`).join(', ')}.` : ''}` };
  };
  if (input.undoId) {
    const r = getReceipt(dataDir, input.undoId);
    if (!r || !chat(r.conversationId)) return { ok: false, path: null, message: r ? `NOT UNDONE: receipt ${input.undoId} belongs to another conversation.` : `NOT UNDONE: there is no receipt ${input.undoId}.` };
    return run(r.attemptId, r.id);
  }
  const own = undoOffers(input.attemptId, dataDir)[0];
  if (own && !input.reached) return run(input.attemptId, own.id);
  if (!asksToUndo(input.requestText)) return { ok: false, path: null, message: 'Nothing to undo: this turn changed no file that can be put back. A change of an earlier turn is undone only when the person asks for that. Nothing was changed.' };
  const active = receiptsWhere(dataDir, (o) => chat(o.conversationId) && (!input.reached || o.attemptId === input.reached)).filter((r) => r.status === 'active');
  if (!active.length) return { ok: false, path: null, message: input.reached ? 'Nothing more to undo from that turn. Nothing was changed this time.' : 'Nothing to undo: no undoable change is recorded in this conversation.' };
  const turn = active[0].attemptId;
  return run(turn, (undoOffers(turn, dataDir)[0] ?? active[0]).id);
}

// ------------------------------------------------------------------ a save that a real app makes

/** The file before an app saves over it. Plain data: it can be kept between two steps. */
export interface FileSnapshot { path: string; believed: Believed; before: BeforeImage | null; atMs: number; undo: UndoPlace }
/**
 * Before Word, Notepad or another real app saves to this file. The old version is kept, so the save can be undone like any other change.
 * Give the token to verify, also when the save did not come about: it lets go of the kept version.
 */
export function snapshot(file: string, undo: UndoPlace = {}): FileSnapshot {
  const full = path.resolve(file); const state = diskState(full); const dataDir = undoDir(undo);
  return { path: full, believed: believedNow(state), before: state.kind === 'file' && dataDir ? saveBeforeImage(dataDir, full) : null, atMs: Date.now(), undo };
}

export interface SaveExpectation {
  /** new: nothing was there and now it is. changed (default): it holds something else than before. same: it was not touched. */
  file?: 'new' | 'changed' | 'same';
  /** The whole text. Line breaks count; their kind (Windows or not) does not. */
  text?: string;
  /** Pieces that are in it, line breaks included. */
  contains?: readonly string[];
  /** Every line of the old text is still there: for "add a line", and for a save that must not cost anything. */
  keepsOldLines?: boolean;
}
export interface SaveCheck { ok: boolean; path: string; before: string | null; after: string | null; changed: boolean; undoId: string | null; /** Empty when all of it holds. */ problems: string[]; /** Lines of the old text that are gone, when keepsOldLines was asked. */ lostLines: string[] }

async function wordsOf(file: string, ext: string): Promise<string> {
  const raw = fs.readFileSync(file); const kind = detectContent(raw.subarray(0, 64), ext);
  if (kind?.kind !== 'document') return flat(decodeText(raw).text);
  const got = await extractDocument(file, kind.mimeType);
  if (!got) throw new Error(`the text of ${ext} files cannot be read`);
  return flat(got.sections.map((s) => s.text).join('\n'));
}

/** After the app saved: what the disk says. A change is put on record with its undo, also one that is not what was expected. */
export async function verify(token: FileSnapshot, expect: SaveExpectation = {}): Promise<SaveCheck> {
  const { path: file, before } = token; const name = path.basename(file); const ext = path.extname(file);
  const was = token.believed === 'absent' ? null : token.believed.sha256;
  const state = diskState(file); const problems: string[] = []; let lostLines: string[] = [];
  const after = state.kind === 'file' ? state.sha256 : null;
  const changed = after !== was;
  if (state.kind !== 'file' && state.kind !== 'absent') problems.push(`${name} cannot be read now${state.kind === 'unreadable' ? ` (${state.code})` : ''}`);
  const want = expect.file ?? 'changed';
  if (want === 'new' && was !== null) problems.push(changed ? `${name} was there before, and its old content was replaced` : `${name} was there before and is unchanged`);
  else if (want !== 'same' && after === null) problems.push(`${name} is not there`);
  else if (want === 'changed' && !changed) problems.push(`${name} is unchanged on disk`);
  else if (want === 'same' && changed) problems.push(`${name} was changed`);
  if (after !== null && (expect.text !== undefined || expect.contains?.length || expect.keepsOldLines)) {
    try {
      const now = await wordsOf(file, ext);
      if (expect.text !== undefined && now.replace(/\n$/, '') !== flat(expect.text).replace(/\n$/, '')) problems.push(`${name} does not hold the text that was meant${now.replace(/\s+/g, '') === flat(expect.text).replace(/\s+/g, '') ? ' (its line breaks or spaces are different)' : ''}`);
      for (const piece of expect.contains ?? []) if (!now.includes(flat(piece))) problems.push(`${name} does not hold "${piece.replace(/\s+/g, ' ').trim().slice(0, 80)}"${now.replace(/\s+/g, '').includes(flat(piece).replace(/\s+/g, '')) ? ' with its line breaks' : ''}`);
      if (expect.keepsOldLines && was !== null && changed) {
        if (!before) problems.push(`the old version of ${name} was not kept, so nobody can say whether something is lost`);
        else {
          const left = new Map<string, number>(); for (const l of now.split('\n')) left.set(l.trim(), (left.get(l.trim()) ?? 0) + 1);
          for (const l of (await wordsOf(before.file, ext)).split('\n').map((x) => x.trim()).filter(Boolean)) { const n = left.get(l) ?? 0; if (n) left.set(l, n - 1); else lostLines.push(l); }
          if (lostLines.length) problems.push(`${lostLines.length} line(s) of the old ${name} are gone, for example "${lostLines[0].slice(0, 80)}"`);
          lostLines = lostLines.slice(0, 50);
        }
      }
    } catch (err) { problems.push(`${name} could not be read back (${String((err as Error)?.message ?? err)})`); }
  }
  let undoId: string | null = null;
  const dataDir = undoDir(token.undo);
  if (!changed) dropBeforeImage(before);
  else {
    if (dataDir && after !== null && (before || was === null)) undoId = recordReceipt(dataDir, { attemptId: token.undo.attemptId ?? '', conversationId: token.undo.conversationId ?? null, kind: before ? 'replaced' : 'created', to: file, ...(before ? { before } : {}) })?.id ?? null;
    note({ path: file, before: was, after, undoId, how: 'app' }, token.undo);
  }
  return { ok: problems.length === 0, path: file, before: was, after, changed, undoId, problems, lostLines };
}
