import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ToolExecutionResult } from './toolRunner';
import { commitFile, INTERNET_MARK, isInvalidWindowsFileName, type UndoPlace } from './fileCommit';
import type { CallVerification } from './turnOutcome';

/**
 * "Save the invoice from the bank's last mail in my folder." Pandesh could read an attachment but not keep it, and the model made up web
 * addresses for it (2026-12-23). The bytes go from Gmail straight to the disk: never through the model, the journal or the database, never opened
 * or run. The model names only a handle it was given; name, sender and size come from the mail. One card, nothing is overwritten.
 */

/** Runs when opened: never saved from a mail. */
const PROGRAM = /\.(?:exe|com|scr|pif|cpl|msi|msix|msixbundle|appx|appxbundle|msp|mst|bat|cmd|ps1|psm1|psd1|ps1xml|vbs|vbe|vb|js|jse|mjs|cjs|ws|wsf|wsh|wsc|sct|hta|jar|jnlp|reg|inf|lnk|url|scf|library-ms|search-ms|settingcontent-ms|gadget|application|appref-ms|chm|hlp|dll|ocx|sys|drv|sh|bash|py|pyw|pyz|pl|rb|php|xll|wll|ppa|ppam|xla|xlam|iso|img|vhd|vhdx|diagcab|theme|themepack|desktop)$/i;
/** May carry a program inside: saved, and the card says so. */
const MAY_CARRY = /\.(?:docm|dotm|xlsm|xltm|xlsb|pptm|potm|ppsm|sldm|doc|xls|ppt|zip|rar|7z|gz|tar|tgz|cab|ace|arj|one|html?|svg|mht|mhtml|xml|rtf)$/i;

export interface MailAttachment { from: string; subject: string; received: string; filename: string; size: number | null; mimeType: string }

/** What Core saw in the results of this conversation: message and attachment, by the handle the model was given. Never the model's word. */
const seen = new WeakMap<object, Map<string, MailAttachment>>();
export function noteMailAttachments(registry: object, shownOutput: string): void {
  let data: Record<string, unknown>; try { data = JSON.parse(shownOutput) as Record<string, unknown>; } catch { return; }
  const map = seen.get(registry) ?? new Map<string, MailAttachment>(); seen.set(registry, map);
  for (const list of [data?.results, data?.messages]) if (Array.isArray(list)) for (const m of list as Array<Record<string, unknown>>) {
    if (!m || !Array.isArray(m.attachments)) continue;
    for (const a of m.attachments as Array<Record<string, unknown>>) map.set(`${String(m.id)}\u0000${String(a.attachmentId)}`, {
      from: oneLine(m.from), subject: oneLine(m.subject), received: oneLine(m.received ?? m.date), filename: String(a.filename ?? ''), size: typeof a.size === 'number' ? a.size : null, mimeType: String(a.mimeType ?? ''),
    });
  }
}
export function attachmentSeen(registry: object, messageId: string, handle: string): MailAttachment | null {
  return seen.get(registry)?.get(`${messageId}\u0000${handle}`) ?? null;
}

/** One line, without the signs that turn or hide text ("gpj.exe" shown as "exe.jpg"). */
const oneLine = (v: unknown, max = 160): string => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export type SavePlan = { ok: true; file: string; folder: string; name: string; createsFolder: boolean; warning: string | null } | { ok: false; text: string };

export function planAttachmentSave(attachment: MailAttachment, folder: string): SavePlan {
  const no = (why: string): SavePlan => ({ ok: false, text: `NOT SAVED: ${why}. Nothing was saved and no approval was asked. Tell the user plainly.` });
  const raw = attachment.filename; const name = raw.trim();
  if (!name) return no('this attachment has no file name');
  if (/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(raw)) return no('the file name holds hidden characters that disguise what kind of file it is');
  if (/[\\/]/.test(name) || isInvalidWindowsFileName(name) || name.includes(':')) return no(`"${oneLine(name)}" is not a valid file name on this PC`);
  if (PROGRAM.test(name)) return no(`"${name}" is a program or script (it runs when it is opened), and Pandesh does not save those from a mail. If the user trusts the sender, they can save it from the mail themselves`);
  if (!folder || !path.isAbsolute(folder)) return no('no folder was named; ask the user where to save it');
  const file = path.join(path.resolve(folder), name);
  let there = true; try { fs.lstatSync(file); } catch (e) { there = (e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as NodeJS.ErrnoException).code !== 'ENOTDIR'; }
  if (there) return no(`"${name}" is already in ${path.dirname(file)} and was left as it is`);
  let createsFolder = false; try { if (!fs.statSync(path.dirname(file)).isDirectory()) return no(`${path.dirname(file)} is not a folder`); } catch {
    // "does not exist" also covers "a part of the path is a file" (ENOTDIR shows as ENOENT on Windows), so walk up to the first part that exists and check that it is a folder.
    let probe = path.dirname(file); let isFolder = false;
    while (!fs.existsSync(probe)) { const parent = path.dirname(probe); if (parent === probe) break; probe = parent; }
    try { isFolder = fs.statSync(probe).isDirectory(); } catch { isFolder = false; }
    if (!isFolder) return no(`${path.dirname(file)} cannot be made into a folder`); createsFolder = true;
  }
  return { ok: true, file, folder: path.dirname(file), name, createsFolder, warning: MAY_CARRY.test(name) ? 'CAREFUL: this kind of file can carry a program (a macro, a script or packed files). It is only saved, not opened.' : null };
}

const sizeText = (n: number | null): string => (n === null ? 'size not given' : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
export function attachmentCard(a: MailAttachment, plan: Extract<SavePlan, { ok: true }>): string {
  return [`Pandesh wants to save an attachment from your mail.`, `File: ${plan.name} (${sizeText(a.size)})`, `From: ${a.from || 'sender not given'}`, `Mail: "${a.subject}"${a.received ? `, ${a.received}` : ''}`, `Into: ${plan.folder}${plan.createsFolder ? ' (the folder is created)' : ''}`, ...(plan.warning ? [plan.warning] : []), 'It is not opened or run, and nothing is overwritten.'].join('\n');
}

/** One approved save. The connector finds it by a random key that lives in memory only; without one it writes nothing. */
const approved = new Map<string, { file: string; undo: UndoPlace; until: number }>();
export function allowOneSave(file: string, undo: UndoPlace = {}): string {
  const key = crypto.randomUUID(); const now = Date.now();
  for (const [k, v] of approved) if (v.until < now) approved.delete(k);
  approved.set(key, { file, undo, until: now + 5 * 60_000 });
  return key;
}
export const dropSave = (key: string): void => { approved.delete(key); };

const failed = (output: string): ToolExecutionResult => ({ status: 'failed', exitCode: null, output, resultCategory: 'gmail_save_attachment_failed' } as ToolExecutionResult);
const sha256 = (b: Uint8Array): string => crypto.createHash('sha256').update(b).digest('hex');
/** A program is a program, whatever its name says. */
const startsLikeAProgram = (b: Buffer): boolean => (b.length > 64 && b[0] === 0x4d && b[1] === 0x5a && b.readUInt32LE(0x3c) + 4 <= b.length && b.toString('latin1', b.readUInt32LE(0x3c), b.readUInt32LE(0x3c) + 2) === 'PE') || (b.length > 4 && b.readUInt32BE(0) === 0x7f454c46);
export const ZONE_MARK = INTERNET_MARK;

/** Called by the connector with the bytes Gmail delivered: written to a new file, read back, compared. `said` is the size Gmail names. */
export function deliverAttachment(key: string, bytes: Buffer, said: number | null): ToolExecutionResult {
  const target = approved.get(key); approved.delete(key);
  if (!target || target.until < Date.now()) return failed('no approval for this save: nothing was written');
  if (said !== null && said !== bytes.length) return failed(`Gmail names ${said} bytes but delivered ${bytes.length}; nothing was saved`);
  if (startsLikeAProgram(bytes)) return failed('the attachment is a program although its name says otherwise; nothing was saved');
  const saved = commitFile({ path: target.file, content: { bytes }, believed: 'absent', intent: 'create', undo: target.undo, fromInternet: true });
  if (!saved.ok) return failed(saved.code === 'exists' ? 'a file with that name was made in the meantime and was left as it is' : saved.message);
  return { status: 'succeeded', exitCode: 0, resultCategory: 'gmail_save_attachment_succeeded', output: JSON.stringify({ file: saved.path, bytes: saved.bytes, sha256: saved.after, internetMark: saved.internetMark === true, undoId: saved.undoId }) } as ToolExecutionResult;
}

// ── Shown in the chat ───────────────────────────────────────────────────────────────────────────────────────────────

/** What a chat can show: a ticket, a bill, a photo. Told by the first bytes, never by the name. */
export function shownAs(bytes: Buffer): { mimeType: string; kind: 'file' | 'image' } | null {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { mimeType: 'application/pdf', kind: 'file' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { mimeType: 'image/jpeg', kind: 'image' };
  if (bytes.subarray(1, 4).toString('latin1') === 'PNG') return { mimeType: 'image/png', kind: 'image' };
  return null;
}
/** Each file made ready stands on a line of its own: the phone makes a card only of such a line. Inside a sentence or a list its name stays. */
export function withShownFiles(reply: string, lines: readonly string[]): string {
  let out = reply;
  for (const line of lines) {
    const link = line.slice(line.indexOf('(artifact:')); if (out.split('\n').some((l) => l.trim().endsWith(link) && /^!?\[[^\]]*\]\([^)]*\)$/.test(l.trim()))) continue;
    for (let at = out.indexOf(link); at >= 0; at = out.indexOf(link)) { const open = out.lastIndexOf('[', at); const from = open > 0 && out[open - 1] === '!' ? open - 1 : open; out = open < 0 ? out.replace(link, '') : out.slice(0, from) + out.slice(open + 1, at - 1) + out.slice(at + link.length); }
    out = `${out.trimEnd()}\n\n${line}`;
  }
  return out;
}
const SHOWN_DAYS = 14;
/** The private place of a copy that is shown. Copies older than two weeks go: the mail still has the original. */
export function shownCopyFile(dataDir: string, filename: string, now = Date.now()): string {
  const root = path.join(dataDir, 'mail-shown'); fs.mkdirSync(root, { recursive: true });
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const dir = path.join(root, e.name);
    try { if (e.isDirectory() && /^[0-9a-f-]{36}$/.test(e.name) && now - fs.statSync(dir).mtimeMs > SHOWN_DAYS * 86_400_000) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use: next time */ }
  }
  const dir = path.join(root, crypto.randomUUID()); fs.mkdirSync(dir);
  // A long name must keep its ending: the display cap of oneLine would eat it before the tail slice below, so the name gets a cap that does not cut.
  const name = oneLine(path.win32.basename(filename), 100_000).replace(/[<>:"/\\|?*]/g, '_').slice(-120) || 'attachment.pdf';
  return path.join(dir, name);
}

/** The engine's own look at the result, for the turn's judgement. */
export function verifySavedAttachment(file: string, output: string): CallVerification {
  let r: { bytes?: number; sha256?: string } = {}; try { r = JSON.parse(output) as typeof r; } catch { /* nothing to compare */ }
  let back: Buffer | null = null; try { back = fs.readFileSync(file); } catch { back = null; }
  const checks = [{ name: 'file_exists', ok: Boolean(back), detail: file }, { name: 'size_as_delivered', ok: back?.length === r.bytes }, { name: 'content_as_delivered', ok: Boolean(back) && sha256(back!) === r.sha256 }];
  const ok = checks.every((c) => c.ok);
  return ok ? { ok, checks } : { ok, checks, detail: `${path.basename(file)} is not on the disk as Gmail delivered it` };
}
