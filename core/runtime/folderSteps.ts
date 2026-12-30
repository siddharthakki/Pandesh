/**
 * Work on files that Windows can do directly is done directly: make a folder, rename, copy, move, pack and unpack. No menus, no
 * selection, no clipboard; Pandesh's File Explorer window only shows it. A step works out all its targets first and changes nothing
 * when one of them is not clear or taken, and is checked on disk afterwards. Nothing is ever replaced or deleted.
 *
 * Until 2026-12-23 these went through File Explorer's own controls: a rename changed every selected file, "New folder" took three
 * steps, a ZIP file nine model calls.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { commitFile, moveFile, type UndoPlace } from './fileCommit';
import { done, failed, type StepResult } from './operatorSteps';
import { recordReceipt, type ReceiptKind } from './undoReceipts';

export interface FolderStep { action: string; name?: string; text?: string }
/** `here`: the folder the window shows. `roots`: the folders Pandesh may work in. */
export interface FolderPlace { here?: string; roots: readonly string[]; /** Where a change is put on record, so that it can be undone. */ undo?: UndoPlace }

export const isFolderStep = (action: string): boolean => /^(?:new_folder|rename|copy_to|move_to|zip|unzip)$/.test(action);
/** Held in memory while it is packed or unpacked. */
const ZIP_LIMIT = { bytes: 500 * 1024 * 1024, files: 20_000 };

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const under = (p: string, folder: string) => (path.resolve(p).toLowerCase() + path.sep).startsWith(path.resolve(folder).toLowerCase().replace(/[\\/]+$/, '') + path.sep);
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const BAD_NAME = /[\\/:*?"<>|]|[. ]$|^\.+$/;
const clean = (v: unknown) => String(v ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
const list = (names: readonly string[]) => names.slice(0, 12).map((n) => `"${n}"`).join(', ') + (names.length > 12 ? ` and ${names.length - 12} more` : '');
/** Everything below a folder, a folder before what is in it; links are not followed. */
const below = (folder: string): string[] => fs.readdirSync(folder, { withFileTypes: true }).filter((e) => !e.isSymbolicLink())
  .flatMap((e) => { const f = path.join(folder, e.name); return e.isDirectory() ? [f, ...below(f)] : [f]; });
const sizes = (p: string) => (isDir(p) ? below(p).map((f) => `${path.relative(p, f)}:${isDir(f) ? 'd' : fs.statSync(f).size}`).sort().join('|') : String(fs.statSync(p).size));

/** The entries a name means: exactly that one, all that fit "*.jpg", or the one of that name whose type File Explorer hides. */
function namedIn(folder: string, name: string): string[] | string {
  let all: string[];
  try { all = fs.readdirSync(folder); } catch { return `the folder ${folder} cannot be read`; }
  if (/[*?]/.test(name)) {
    const like = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
    const hits = all.filter((n) => like.test(n));
    return hits.length ? hits : `nothing in ${folder} fits "${name}"; it holds: ${list(all) || 'nothing'}`;
  }
  const exact = all.filter((n) => n.toLowerCase() === name.toLowerCase());
  if (exact.length) return exact;
  const stem = all.filter((n) => path.parse(n).name.toLowerCase() === name.toLowerCase());
  if (stem.length === 1) return stem;
  return stem.length ? `"${name}" fits ${list(stem)}; give the whole name` : `no file or folder named "${name}" in ${folder}; it holds: ${list(all) || 'nothing'}`;
}

/** One step on files and folders. Throws nothing: what Windows refuses is said in the result. */
export async function folderStep(step: FolderStep, place: FolderPlace): Promise<StepResult> {
  try { return await doStep(step, place); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return failed(code === 'EBUSY' || code === 'EPERM' ? `Windows does not allow it now (${code}): the file is probably open in a program` : `Windows refused: ${(e as Error).message.slice(0, 200)}`);
  }
}

async function doStep(step: FolderStep, { here, roots, undo }: FolderPlace): Promise<StepResult> {
  const record = (kind: ReceiptKind, to: string, from?: string) => { if (undo?.dataDir) recordReceipt(undo.dataDir, { attemptId: undo.attemptId ?? '', conversationId: undo.conversationId ?? null, kind, from, to }); };
  const name = clean(step.name); const text = clean(step.text);
  const inside = (p: string) => roots.some((r) => under(p, r));
  const only = `Pandesh works on files only inside ${roots.join(' or ')}`;
  const full = (p: string) => (path.isAbsolute(p) ? path.resolve(p) : here ? path.resolve(here, p) : null);

  if (step.action === 'new_folder') {
    const target = full(text || name);
    if (!target || !(text || name)) return failed('give the name of the new folder in "text"');
    if (!inside(target)) return failed(only);
    if (BAD_NAME.test(path.basename(target)) || !isDir(path.dirname(target))) return failed(`"${text || name}" cannot be the name of a folder here`);
    if (isDir(target)) return done('that folder is already there; nothing had to be made');
    if (fs.existsSync(target)) return failed(`a file called "${path.basename(target)}" is already there; nothing was changed`);
    fs.mkdirSync(target);
    return done(`${target} is there (checked on disk)`);
  }

  // The others start from something that is there: by its name in the folder the window shows, or by its full path.
  if (!name) return failed('say which file or folder in "name"');
  const from = path.isAbsolute(name) ? path.dirname(path.resolve(name)) : here;
  if (!from) return failed('the window shows no folder; open one with {action: "open_folder", text: "<full path>"}');
  const wanted = path.isAbsolute(name) ? path.basename(name) : name;
  if (/[\\/]/.test(wanted)) return failed('give the name as the folder lists it, or its full path');
  if (!inside(from)) return failed(only);
  const found = namedIn(from, wanted);
  if (typeof found === 'string') return failed(`${found}. Nothing was changed`);
  const sources = found.map((n) => path.join(from, n));

  if (step.action === 'rename') {
    if (found.length > 1) return failed(`"${name}" fits ${list(found)}; a rename is for one. Nothing was renamed`);
    if (!text || BAD_NAME.test(text)) return failed('give a plain new name in "text", without a folder');
    // Explorer may hide the type: a new name without one keeps it, else Windows no longer knows what opens the file.
    const type = isDir(sources[0]) ? '' : path.extname(found[0]);
    const now = type && !path.extname(text) ? text + type : text;
    const target = path.join(from, now);
    if (fs.existsSync(target) && !same(target, sources[0])) return failed(`"${now}" is already in this folder; nothing was renamed`);
    const folder = isDir(sources[0]);
    if (folder) fs.renameSync(sources[0], target);
    else { const moved = moveFile({ from: sources[0], to: target, undo }); if (!moved.ok) return failed(moved.message); }
    if (!fs.readdirSync(from).includes(now)) return failed(`"${now}" is not in the folder afterwards`);
    if (folder) record('moved', target, sources[0]);
    return done(`"${found[0]}" is now "${now}" (checked on disk)`);
  }

  if (step.action === 'copy_to' || step.action === 'move_to') {
    const move = step.action === 'move_to'; const dest = text ? full(text) : null;
    if (!dest) return failed('say where to in "text": the full path of the folder, or the name of a folder that is here');
    if (!inside(dest)) return failed(only);
    if (!isDir(dest)) return failed(`"${dest}" is not a folder that exists. Make it first with {action: "new_folder", text: "${path.basename(dest)}"}`);
    if (same(dest, from)) return failed(`${list(found)} is already in ${dest}`);
    // "*" fits the destination itself too: it stays.
    const what = found.length > 1 ? sources.filter((s) => !same(s, dest)) : sources;
    if (what.some((s) => isDir(s) && under(dest, s))) return failed('a folder cannot go into itself; nothing was changed');
    const names = what.map((s) => path.basename(s));
    const taken = names.filter((n) => fs.existsSync(path.join(dest, n)));
    if (taken.length) return failed(`${list(taken)} already ${taken.length > 1 ? 'exist' : 'exists'} in ${dest}; nothing was replaced and nothing was ${move ? 'moved' : 'copied'}`);
    const folders: string[] = [];
    for (const s of what) {
      const target = path.join(dest, path.basename(s));
      if (!isDir(s)) {
        const put = move ? moveFile({ from: s, to: target, undo }) : commitFile({ path: target, content: { file: s, copyOf: true }, believed: 'absent', intent: 'create', undo });
        if (!put.ok) return failed(put.message);
        continue;
      }
      folders.push(s);
      if (move) { try { fs.renameSync(s, target); continue; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e; } }
      fs.cpSync(s, target, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
      // To another drive a move is a copy, and the original goes only when the copy is whole.
      if (move) { if (sizes(s) !== sizes(target)) return failed(`${path.basename(s)} did not arrive whole in ${dest}; the original is still in ${from}`); fs.rmSync(s, { recursive: true }); }
    }
    const missing = names.filter((n) => !fs.existsSync(path.join(dest, n)) || (move && fs.existsSync(path.join(from, n))));
    if (missing.length) return failed(`${list(missing)} did not arrive in ${dest}`);
    for (const s of folders) record(move ? 'moved' : 'copied', path.join(dest, path.basename(s)), s);
    return done(`${list(names)} ${move ? 'moved' : 'copied'} to ${dest} (checked on disk${move ? `; no longer in ${from}` : ''})`);
  }

  if (step.action === 'zip') {
    const target = full(/\.zip$/i.test(text) ? text : `${text || path.parse(found.length > 1 ? path.basename(from) : found[0]).name}.zip`)!;
    if (!target) return failed('the window shows no folder; open one with {action: "open_folder", text: "<full path>"}');
    if (!inside(target)) return failed(only);
    if (BAD_NAME.test(path.basename(target)) || !isDir(path.dirname(target))) return failed(`"${text}" cannot be the name of a ZIP file here`);
    if (fs.existsSync(target)) return failed(`${path.basename(target)} is already there; nothing was replaced`);
    const files = sources.flatMap((s) => (isDir(s) ? [s, ...below(s)] : [s]));
    const bytes = files.reduce((n, f) => n + (isDir(f) ? 0 : fs.statSync(f).size), 0);
    if (bytes > ZIP_LIMIT.bytes || files.length > ZIP_LIMIT.files) return failed(`that is too much for this step (${files.length} entries, ${Math.round(bytes / 1048576)} MB)`);
    const zip = new JSZip();
    for (const f of files) {
      const rel = path.relative(from, f).split(path.sep).join('/');
      if (isDir(f)) zip.file(rel, null, { dir: true }); else zip.file(rel, fs.readFileSync(f), { date: fs.statSync(f).mtime });
    }
    const made = commitFile({ path: target, content: { bytes: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) }, believed: 'absent', intent: 'create', undo });
    if (!made.ok) return failed(made.message);
    const held = Object.values((await JSZip.loadAsync(fs.readFileSync(target), { checkCRC32: true })).files).filter((e) => !e.dir);
    if (held.length !== files.filter((f) => !isDir(f)).length) return failed(`${target} was written, but it does not hold every file; do not use it`);
    return done(`${target} holds ${held.length} files (read back); the originals are where they were`);
  }

  // unzip: every file to a place where nothing is, so that nothing can be replaced.
  if (found.length > 1 || !/\.zip$/i.test(found[0])) return failed('unzip takes one .zip file in "name"');
  const dest = full(text || path.parse(found[0]).name)!;
  if (!dest) return failed('the window shows no folder; open one with {action: "open_folder", text: "<full path>"}');
  if (!inside(dest)) return failed(only);
  if (fs.statSync(sources[0]).size > ZIP_LIMIT.bytes) return failed('the ZIP file is too big for this step');
  const zip = await JSZip.loadAsync(fs.readFileSync(sources[0]), { checkCRC32: true }).catch(() => null);
  if (!zip) return failed(`${found[0]} is not a ZIP file that can be read, or it is locked with a password`);
  const entries = Object.values(zip.files) as Array<JSZip.JSZipObject & { unsafeOriginalName?: string; _data?: { uncompressedSize?: number } }>;
  const unpacked = entries.reduce((n, e) => n + Number(e._data?.uncompressedSize ?? 0), 0);
  if (unpacked > ZIP_LIMIT.bytes || entries.length > ZIP_LIMIT.files) return failed(`it holds too much for this step (${entries.length} entries, ${Math.round(unpacked / 1048576)} MB)`);
  const target = (e: (typeof entries)[number]) => path.resolve(dest, e.unsafeOriginalName ?? e.name);
  if (entries.some((e) => !under(target(e), dest))) return failed('a file in it would land outside the folder; nothing was unpacked');
  const taken = entries.filter((e) => !e.dir && fs.existsSync(target(e))).map((e) => e.name);
  if (taken.length) return failed(`${list(taken)} already in ${dest}; nothing was replaced and nothing was unpacked`);
  for (const e of entries) {
    fs.mkdirSync(e.dir ? target(e) : path.dirname(target(e)), { recursive: true });
    if (e.dir) continue;
    const put = commitFile({ path: target(e), content: { bytes: await e.async('nodebuffer') }, believed: 'absent', intent: 'create', within: dest, undo });
    if (!put.ok) return failed(`${put.message} What was unpacked before it is in ${dest}`);
  }
  return done(`${entries.filter((e) => !e.dir).length} files are in ${dest}`);
}
