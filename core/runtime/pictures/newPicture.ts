/**
 * What is settled before a NEW picture is made: that one is really wanted (a photo that is named or attached is edited, not drawn
 * again), that it keeps the limits, which format fits the wish, and that it lands in the open folder. And before a picture is
 * redrawn from a photo: that no person is on it, because redrawing changes a face.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { frozenWorkspaceAccess } from '../../domain/permissionModes';
import { isSexual, refusalText, refusePicture } from '../../shared/pictureRules';
import { isGerman, namesAPicture, pictureEdit, pictureFormat, pictureName } from '../../shared/pictureWishes';
import type { ImageInspector } from '../localVisionInspector';
import { personIn } from './findThing';
import { loadPicture } from './loadPicture';

/** The folder the person opened, or null. Core's own places (its data, the program folder a chat without a folder runs in) are none. */
export function openFolder(cwd: string | undefined, dataDir: string): string | null {
  if (!cwd) return null;
  const c = path.resolve(cwd).toLowerCase(); const own = path.resolve(dataDir).toLowerCase();
  return c === own || c.startsWith(own + path.sep) || c === path.resolve(process.cwd()).toLowerCase() || !fs.existsSync(cwd) ? null : path.resolve(cwd);
}

export function lastAsked(db: CoreDatabase, conversationId?: string | null): string {
  if (!conversationId) return '';
  try { return String(db.get<{ content: string }>("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'user' ORDER BY seq DESC LIMIT 1", [conversationId])?.content ?? '').slice(0, 1200); } catch { return ''; }
}
function readOnlyFolder(db: CoreDatabase, conversationId?: string | null): boolean {
  if (!conversationId) return false;
  try { const a = db.get<{ id: string }>('SELECT t.id AS id FROM attempts t JOIN requests r ON r.id = t.requestId WHERE r.conversationId = ? ORDER BY t.createdAt DESC LIMIT 1', [conversationId]); return Boolean(a) && frozenWorkspaceAccess(db, [a!.id]) === 'read'; } catch { return true; }
}

const TEXT_ARG: Record<string, string> = { image_generate: 'prompt', comfyui_generate_image: 'prompt', video_generate: 'prompt' };
const DRAWS = new Set(['image_generate', 'comfyui_generate_image']);

/** The arguments of a picture tool with format and place filled in, or with `refused` when it must not run. */
export function settleNewPicture(db: CoreDatabase, toolName: string, args: Record<string, unknown>, context: { correlationId?: string; cwd?: string } | undefined, dataDir: string): Record<string, unknown> {
  const wish = String(args[TEXT_ARG[toolName] ?? 'prompt'] ?? ''); const set = toolName === 'comfyui_run_workflow' ? JSON.stringify(args.set ?? '') : '';
  const asked = lastAsked(db, context?.correlationId);
  if (isSexual(`${wish} ${set}`) || (DRAWS.has(toolName) && isSexual(asked))) return { ...args, refused: refusalText('sexual', asked || wish) };
  if (!DRAWS.has(toolName)) return args;
  const reference = Boolean(args.reference || args.referenceArtifactId);
  const edit = namesAPicture(asked) ? pictureEdit(asked) : null;
  if (edit && edit.op !== 'other' && edit.op !== 'new_background') {
    const no = refusePicture(asked, { photo: true, edit });
    return { ...args, refused: no ? refusalText(no, asked) : `The user wants a picture that exists CHANGED, not a new one. Call ${edit.op === 'cutout' ? 'picture_remove_background' : `picture_change with change "${edit.op}", thing "${edit.thing}"${'color' in edit ? ` and to "${edit.color}"` : 'by' in edit ? ` and to "${edit.by}"` : ''}`} for that picture instead.` };
  }
  if (reference) { const no = refusePicture(asked, { photo: true, edit: null }); return no ? { ...args, refused: refusalText(no, asked) } : args; }
  const out = { ...args };
  if (args.width === undefined && args.height === undefined) { const f = pictureFormat(`${asked} ${wish}`); out.width = f.width; out.height = f.height; }
  if (!args.saveTo && !args.name && openFolder(context?.cwd, dataDir) && !readOnlyFolder(db, context?.correlationId)) { out.saveTo = '.'; out.name = pictureName(wish); }
  return out;
}

/** Copies finished pictures into the folder under a free name; returns the new files. */
export function saveCopies(files: string[], folder: string, name: string): string[] {
  fs.mkdirSync(folder, { recursive: true });
  const base = path.basename(name.replace(/\\/g, '/')).replace(/\.(?:png|jpe?g|webp)$/i, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'picture';
  return files.map((f, i) => { const ext = path.extname(f).toLowerCase(); for (let n = 1; ; n++) { const to = path.join(folder, `${base}${files.length > 1 ? `-${i + 1}` : ''}${n > 1 ? `-v${n}` : ''}${ext}`); try { fs.copyFileSync(f, to, fs.constants.COPYFILE_EXCL); return to; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; } } });
}

/**
 * Why this photo is not drawn again, or null. Pictures Pandesh made itself may be; a photo of the person may be only when a look at
 * it says that nobody is on it.
 */
export async function refuseRedraw(inspect: ImageInspector | undefined, file: string, asked: string, signal?: AbortSignal): Promise<string | null> {
  const p = await loadPicture(file, signal);
  if (!p.ok) return isGerman(asked) ? `Nicht erledigt: ${p.reason}.` : `Not done: ${p.reason}.`;
  const person = await personIn(inspect, p.pixels, signal);
  return person === false ? null : refusalText(person ? 'person_changed' : 'cannot_tell', asked);
}
