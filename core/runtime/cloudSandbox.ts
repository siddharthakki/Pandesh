/**
 * Cloud workspace ("cloud sandbox"): the ONLY place a cloud turn may read or write files (C2, 2026-12-19).
 *
 * Owner rules: local is preferred for private data; a cloud model runs only when the owner chose it; a cloud agent never
 * inherits the PC access a local task had; nothing flows between the PC and the sandbox unless the owner approved it.
 *
 *  - Each cloud task (the conversation) gets <dataDir>/cloud-sandbox/<taskId>/. sandboxRead/sandboxWrite/sandboxList work
 *    only inside it (canonical containment: a junction or symlink cannot lead out).
 *  - Import (PC -> sandbox) copies NAMED files, after the owner approved that exact list. Credential files, system areas
 *    (wholePcRead.ts), binaries and big files are refused, and known secret shapes are redacted from the copy.
 *  - Export (sandbox -> PC) copies one file to a place the owner approved. It never overwrites and never targets
 *    protected areas.
 *  - Approval is a callback: the engine wires it to a card that always asks (never a standing authorization); a missing,
 *    rejected or unanswered approval means nothing is copied. Default deny.
 *  - Nothing here runs by itself: continuing locally with the outputs needs the owner's export.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { commitFile } from './fileCommit';
import { redactSecrets, isCredentialFilePath } from '../platform/credentialStore';
import { wholePcReadable, type WholePcEnv } from './wholePcRead';
import { insideChosenFolder, CLOUD_SANDBOX_TOOLS } from './cloudDataBoundary';

export { CLOUD_SANDBOX_TOOLS };

export const SANDBOX_MAX_FILE_BYTES = 512 * 1024;
export const SANDBOX_MAX_IMPORT_FILES = 10;
export const SANDBOX_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

export type SandboxApproval = (card: { kind: 'import' | 'export'; text: string; files: string[] }) => Promise<boolean>;

export interface SandboxRef { taskId: string; dir: string; label: string }

function safeSegment(taskId: string): string {
  const s = String(taskId ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return s && !/^_+$/.test(s) ? s : '';
}

/** The sandbox for one task, created on demand. Null when there is no data dir or task id (cloud then has no files at all). */
export function cloudSandbox(dataDir: string | undefined, taskId: string): SandboxRef | null {
  const seg = safeSegment(taskId);
  if (!dataDir || !seg) return null;
  const dir = path.join(path.resolve(dataDir), 'cloud-sandbox', seg);
  fs.mkdirSync(dir, { recursive: true });
  return { taskId: seg, dir, label: `cloud sandbox ${dir}` };
}

/** Path inside the sandbox (relative form), or null when it is absolute, escapes, or leads out through a link. */
export function sandboxPath(sb: SandboxRef, rel: string): { rel: string; full: string } | null {
  const raw = String(rel ?? '').trim();
  if (!raw || path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) return null;
  const inside = insideChosenFolder(sb.dir, raw);
  if (!inside) return null;
  return { rel: inside, full: path.resolve(sb.dir, inside) };
}

const ok = (text: string) => ({ ok: true as const, text });
const no = (text: string) => ({ ok: false as const, text });
type Result = { ok: true; text: string } | { ok: false; text: string };

export function sandboxList(sb: SandboxRef, sub = '.'): Result {
  const target = sub === '.' || sub === '' ? { rel: '', full: sb.dir } : sandboxPath(sb, sub);
  if (!target) return no('NOT DONE: that path is outside the cloud workspace.');
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= 200) return;
      if (e.isSymbolicLink()) continue;
      const r = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else out.push(r);
    }
  };
  try { if (fs.existsSync(target.full)) walk(target.full, target.rel); } catch { return no('NOT DONE: the cloud workspace could not be listed.'); }
  return ok(out.length ? out.join('\n') : '(the cloud workspace is empty)');
}

export function sandboxRead(sb: SandboxRef, rel: string): Result {
  const p = sandboxPath(sb, rel);
  if (!p) return no('NOT DONE: reads on a cloud model work only inside the cloud workspace, with a relative path.');
  try {
    const st = fs.statSync(p.full);
    if (!st.isFile() || st.size > SANDBOX_MAX_FILE_BYTES) return no('NOT DONE: that is not a readable file in the cloud workspace.');
    return ok(fs.readFileSync(p.full, 'utf8'));
  } catch { return no('NOT DONE: that file is not in the cloud workspace.'); }
}

function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      total += e.isDirectory() ? dirSize(f) : fs.statSync(f).size;
    }
  } catch { /* unreadable: counts as nothing */ }
  return total;
}

export function sandboxWrite(sb: SandboxRef, rel: string, content: string): Result {
  const p = sandboxPath(sb, rel);
  if (!p) return no('NOT DONE: writes on a cloud model work only inside the cloud workspace, with a relative path.');
  const bytes = Buffer.byteLength(String(content ?? ''), 'utf8');
  if (bytes > SANDBOX_MAX_FILE_BYTES) return no(`NOT DONE: a cloud workspace file is at most ${SANDBOX_MAX_FILE_BYTES / 1024} KB.`);
  if (dirSize(sb.dir) + bytes > SANDBOX_MAX_TOTAL_BYTES) return no('NOT DONE: the cloud workspace is full.');
  try {
    fs.mkdirSync(path.dirname(p.full), { recursive: true });
    // The parent was created after the containment check: check again so a link made in between cannot lead out.
    if (!insideChosenFolder(sb.dir, p.rel)) return no('NOT DONE: that path is outside the cloud workspace.');
    fs.writeFileSync(p.full, content, 'utf8');
  } catch { return no('NOT DONE: the file could not be written in the cloud workspace.'); }
  return ok(`WRITTEN in the ${sb.label}: ${p.rel} (${bytes} bytes).`);
}

function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, 4096).includes(0);
}

export interface ImportDeps { approve: SandboxApproval; env?: WholePcEnv; resolveBase?: string }

/**
 * Copies named PC files into the sandbox after the owner approved that list. Refused (and never offered to the owner):
 * credential files, protected system/app-data areas, folders, binaries, files over the limit. Secret shapes are redacted
 * from the copy and the owner is told on the card how many files had any.
 */
export async function sandboxImport(sb: SandboxRef, requested: unknown, deps: ImportDeps): Promise<Result> {
  const list = Array.isArray(requested) ? requested.map((v) => String(v ?? '').trim()).filter(Boolean) : [];
  if (!list.length) return no('NOT DONE: name the files to import.');
  if (list.length > SANDBOX_MAX_IMPORT_FILES) return no(`NOT DONE: import at most ${SANDBOX_MAX_IMPORT_FILES} files at a time.`);
  const plan: Array<{ src: string; name: string; text: string; redacted: boolean }> = [];
  const refused: string[] = [];
  const env = deps.env ?? (process.env as WholePcEnv);
  for (const raw of list) {
    const src = path.isAbsolute(raw) ? path.resolve(raw) : deps.resolveBase ? path.resolve(deps.resolveBase, raw) : '';
    try {
      if (!src || !/^[A-Za-z]:[\\/]/.test(src)) throw new Error('not absolute');
      if (isCredentialFilePath(src) || !wholePcReadable(src, env, isCredentialFilePath)) throw new Error('protected');
      const real = fs.realpathSync.native(src);
      if (isCredentialFilePath(real) || !wholePcReadable(real, env, isCredentialFilePath)) throw new Error('protected');
      const st = fs.statSync(real);
      if (!st.isFile() || st.size > SANDBOX_MAX_FILE_BYTES) throw new Error('size');
      const buf = fs.readFileSync(real);
      if (looksBinary(buf)) throw new Error('binary');
      const original = buf.toString('utf8');
      const text = redactSecrets(original);
      plan.push({ src, name: path.basename(real).replace(/[^\w.\- ]/g, '_'), text, redacted: text !== original });
    } catch { refused.push(path.basename(raw)); }
  }
  if (!plan.length) return no(`NOT IMPORTED: none of the requested files can be shared with a cloud model (${refused.join(', ')}). Credentials, system areas, binaries and large files are never imported.`);
  const names = [...new Set(plan.map((p) => p.name))];
  const total = plan.reduce((n, p) => n + Buffer.byteLength(p.text, 'utf8'), 0);
  const approved = await deps.approve({
    kind: 'import',
    files: plan.map((p) => p.src),
    text: [
      `The cloud model would get COPIES of these files in its cloud workspace (${sb.dir}). It cannot see anything else on this PC.`,
      ...plan.map((p) => `- ${p.src}${p.redacted ? ' (secret-looking text removed from the copy)' : ''}`),
      'The copies are sent to the cloud provider as the task needs them. Approve only files that are fine to share.',
    ].join('\n'),
  });
  if (!approved) return no('NOT IMPORTED: the owner did not approve sharing these files. Nothing was copied.');
  const done: string[] = [];
  for (const p of plan) {
    const target = sandboxPath(sb, `imported/${p.name}`);
    if (!target) continue;
    const w = sandboxWrite(sb, target.rel, p.text);
    if (w.ok) done.push(target.rel);
  }
  return ok(`IMPORTED into the ${sb.label}: ${done.join(', ') || names.join(', ')} (${total} bytes).${refused.length ? ` Not importable: ${refused.join(', ')}.` : ''} The originals on this PC were not changed.`);
}

export interface ExportDeps { approve: SandboxApproval; env?: WholePcEnv; resolveBase?: string }

/** Copies one sandbox file to a place on this PC the owner approved. Never overwrites; never into protected areas. */
export async function sandboxExport(sb: SandboxRef, rel: string, destination: string, deps: ExportDeps): Promise<Result> {
  const p = sandboxPath(sb, rel);
  if (!p || !fs.existsSync(p.full) || !fs.statSync(p.full).isFile()) return no('NOT EXPORTED: that file is not in the cloud workspace.');
  const raw = String(destination ?? '').trim();
  const dest = raw ? (path.isAbsolute(raw) ? path.resolve(raw) : deps.resolveBase ? path.resolve(deps.resolveBase, raw) : '') : '';
  const env = deps.env ?? (process.env as WholePcEnv);
  if (!dest || !/^[A-Za-z]:[\\/]/.test(dest)) return no('NOT EXPORTED: give the full place on this PC to copy it to.');
  // The destination must be an ordinary place the owner could read from: not app data, system, credentials or Pandesh's own data.
  if (isCredentialFilePath(dest) || !wholePcReadable(dest, env, isCredentialFilePath)) return no('NOT EXPORTED: that destination is a protected area of this PC.');
  if (/[\\/]cloud-sandbox[\\/]/i.test(dest)) return no('NOT EXPORTED: choose a place outside the cloud workspace.');
  if (/\.(?:exe|com|bat|cmd|ps1|vbs|js|msi|scr|lnk|reg|dll|hta|jar)$/i.test(dest)) return no('NOT EXPORTED: programs and scripts are never copied out of a cloud workspace by a cloud task.');
  if (fs.existsSync(dest)) return no('NOT EXPORTED: that file already exists on this PC and is never overwritten.');
  const approved = await deps.approve({
    kind: 'export',
    files: [dest],
    text: `Copy ${p.rel} from the ${sb.label} to ${dest}. Nothing existing is overwritten. Check the file before you use it; a cloud model wrote it.`,
  });
  if (!approved) return no('NOT EXPORTED: the owner did not approve this copy. Nothing was copied.');
  const saved = commitFile({ path: dest, content: { file: p.full, copyOf: true }, believed: 'absent', intent: 'create' });
  if (!saved.ok) return no(`NOT EXPORTED: ${saved.message}`);
  return ok(`EXPORTED ${p.rel} to ${dest}. The local copy is the owner's now; a local model can continue from it.`);
}

/** What the reply and receipt say about where a cloud turn ran, so provenance is exact. */
export function cloudRunProvenance(input: { provider: string; model: string; label?: string; sandbox: SandboxRef | null }): string {
  return `Ran on ${input.label ?? input.provider} (${input.model}), a cloud model, in ${input.sandbox ? input.sandbox.label : 'no workspace (no files)'}. It had no access to the rest of this PC.`;
}

/** Turn fact for the cloud model: where its files are. */
export function cloudSandboxFact(sb: SandboxRef | null): string {
  if (!sb) return 'FILES: this chat has no cloud workspace, so no file tools are available.';
  return 'FILES: you have a private cloud workspace (sandbox_list, sandbox_read, sandbox_write; relative paths only). It is the only place you can read or write files. sandbox_import copies named files from this PC after the user approves; sandbox_export copies one of your files out after the user approves. You cannot see or change anything else.';
}
