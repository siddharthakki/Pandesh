/**
 * "Photograph this bill": a picture or PDF the person attached in the chat becomes a paper of the household, the same way as one that JUGAAD sends
 * (read, indexed, shown on the phone as a short reference), and a day to pay by becomes a task in JUGAAD. Nothing is paid.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { finalPath } from '../../attachments/storage';
import { listAttachmentsByMessageForConversation } from '../../domain/attachments';
import { addToPhone } from '../../domain/phoneRecords';
import { householdDirs } from './households';
import { ingestDocument, type IntakeOptions } from './documentIntake';

export interface KeptPaper { name: string; created: boolean; merchant: string | null; date: string | null; totalCents: number | null; currency: string | null; task: string | null; taskThere: boolean }

const euros = (cents: number, currency: string | null) => `${(cents / 100).toFixed(2)} ${currency ?? 'EUR'}`;

export async function keepPaper(db: CoreDatabase, dataDir: string, householdId: string, conversationId: string, want: { name?: string; file?: string; payBy?: string; shop?: string; totalCents?: number }, opts: IntakeOptions = {}): Promise<KeptPaper | { missing: string }> {
  const all = Object.values(listAttachmentsByMessageForConversation(db, conversationId)).flat().filter((a) => a.status === 'ready' && !a.deletedAt && (a.kind === 'image' || a.kind === 'document')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const word = want.file?.toLowerCase(); const chosen = word ? all.find((a) => a.originalName.toLowerCase().includes(word)) : all[0];
  if (!chosen) return { missing: all.length ? `no attached picture or document here has a file name with "${want.file}" (there are: ${all.slice(0, 5).map((a) => a.originalName).join(', ')})` : 'no picture or document is attached in this chat; the person attaches or photographs it first' };
  // The name it gets in the inbox is ours; the person's own name for it is only shown.
  const ext = path.extname(chosen.originalName).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6); const copy = path.join(householdDirs(dataDir, householdId).inbox, `${crypto.randomBytes(8).toString('hex')}${ext}`);
  // "photo.jpg" says nothing a month later: what the paper is, as read in the picture, is its name.
  const title = want.name?.replace(/[^\p{L}\p{N} ._()-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100); const displayName = title ? (title.toLowerCase().endsWith(ext) ? title : `${title}${ext}`) : chosen.originalName;
  fs.copyFileSync(finalPath(dataDir, conversationId, chosen.id), copy, fs.constants.COPYFILE_EXCL);
  let r; try { r = await ingestDocument(db, dataDir, householdId, copy, { ...opts, source: 'host', displayName }); } catch (err) { fs.rmSync(copy, { force: true }); throw err; }
  if (!r.created) fs.rmSync(copy, { force: true }); // it lies in the household already
  const f = (r.receipt ?? r.document.fields) as { merchant?: string; date?: string; totalCents?: number; currency?: string };
  const merchant = want.shop || f.merchant || null; const totalCents = want.totalCents ?? f.totalCents ?? null;
  let task: string | null = null; let taskThere = false;
  if (want.payBy) { const t = addToPhone(db, householdId, 'task', { title: `Pay ${merchant ?? chosen.originalName}${totalCents !== null ? `, ${euros(totalCents, f.currency ?? null)}` : ''}`, due: want.payBy }); task = t.name; taskThere = !t.added; }
  return { name: r.document.name, created: r.created, merchant: f.merchant ?? null, date: f.date ?? null, totalCents: f.totalCents ?? null, currency: f.currency ?? null, task, taskThere };
}

export function keptPaperText(k: KeptPaper): string {
  const read = [k.merchant && `shop ${k.merchant}`, k.date && `date ${k.date}`, k.totalCents !== null && `total ${euros(k.totalCents, k.currency)}`].filter(Boolean).join(', ');
  return [k.created ? `Kept "${k.name}" with the household's papers; JUGAAD shows it at the phone's next contact.` : `"${k.name}" was already among the household's papers; it is there once.`,
    read ? `The text recognition read: ${read}. Compare it with what you see in the picture, and say so if they differ.` : 'The text recognition found no shop, date or total in it.',
    k.task ? (k.taskThere ? `The task "${k.task}" was there already.` : `Task for JUGAAD: "${k.task}". Nothing was paid.`) : ''].filter(Boolean).join('\n');
}
