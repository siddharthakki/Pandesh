/**
 * What the window does itself with a message about a picture (used by desktopSession.planMediaRequest). A change of a picture that
 * is attached, named by its file, or was the last one in the chat goes to Core's picture tools; a new picture gets the format that
 * fits the wish and lands in the open folder. The words are read by core/shared/pictureWishes.ts, the same way as in the chat.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { colorWord, germanNewPicture, isGerman, namesAPicture, pictureEdit, pictureFileIn, pictureFormat, pictureName, type PictureEdit } from '../../../../core/shared/pictureWishes';

export type MediaTool = 'image_generate' | 'video_generate' | 'picture_remove_background' | 'picture_change';
export const MEDIA_TOOLS: readonly string[] = ['image_generate', 'video_generate', 'picture_remove_background', 'picture_change'];
export const isPictureEdit = (tool: string | undefined): boolean => tool === 'picture_remove_background' || tool === 'picture_change';

export interface PictureEditPlan { toolName: MediaTool; label: string; prompt: string; arguments: Record<string, unknown>; usesAttachment: boolean }
export interface PictureContext { attachedName?: string; folder: string | null; canWrite: boolean; lastImageId?: string | null; lastImageName?: string | null; /** What the last picture shows, as far as it is known (its prompt). */ lastImagePrompt?: string }

/** Nothing to do with a photo that is there; or a change of one, with the plan for it; or a change of a photo nobody can point at yet. */
export function planPictureEdit(text: string, c: PictureContext): PictureEditPlan | 'ask_in_chat' | null {
  const named = c.attachedName ? null : pictureFileIn(text);
  let file: string | null = null;
  if (named) {
    file = path.isAbsolute(named) ? named : c.folder ? path.resolve(c.folder, named) : null;
    if (!file || !fs.existsSync(file)) file = null;
  }
  const edit = pictureEdit(text, Boolean(c.attachedName || c.lastImageId));
  if (!edit) return null;
  const exact = edit.op === 'cutout' || edit.op === 'recolor' || edit.op === 'remove' || edit.op === 'replace';
  // Anything freer ("make it look like winter") stays with the older way for an attached or shown picture; Core looks for people first.
  if (!exact) return c.attachedName || c.lastImageId ? null : 'ask_in_chat';
  // Without a word about a picture, an earlier picture in the chat is meant only when the thing is on it ("remove the note" is no picture work).
  if (!c.attachedName && !file && !namesAPicture(text) && !(edit.op === 'cutout' || ('thing' in edit && (!edit.thing || shows(c.lastImagePrompt ?? '', edit.thing))))) return null;
  const inFolder = file && c.folder && path.resolve(file).toLowerCase().startsWith(path.resolve(c.folder).toLowerCase() + path.sep);
  // A folder that may only be read: the chat says so, with the button that changes it.
  if (named && (!file || (inFolder && !c.canWrite))) return 'ask_in_chat';
  const picture = c.attachedName ? undefined : file ?? c.lastImageId ?? undefined;
  if (!picture && !c.attachedName) return 'ask_in_chat';
  const name = c.attachedName ?? (file ? path.basename(file) : c.lastImageName ?? (isGerman(text) ? 'dem letzten Bild' : 'the last picture'));
  return { ...toolFor(edit, name, isGerman(text)), usesAttachment: Boolean(c.attachedName), arguments: { ...toolFor(edit, name, false).arguments, asked: text.slice(0, 1200), ...(picture ? { picture } : {}) } };
}

/** Every longer word of the thing stands in what the picture shows. */
function shows(prompt: string, thing: string): boolean { const w = thing.toLowerCase().split(/[^\p{L}\d]+/u).filter((x) => x.length > 2); return w.length > 0 && w.every((x) => prompt.toLowerCase().includes(x)); }

function toolFor(edit: PictureEdit, name: string, de: boolean): { toolName: MediaTool; label: string; prompt: string; arguments: Record<string, unknown> } {
  const it = (t: string) => t || (de ? 'der Hauptgegenstand' : 'the main object'); const say = (en: string, g: string) => (de ? g : en);
  if (edit.op === 'recolor') return { toolName: 'picture_change', label: say('a change of your picture', 'eine Änderung deines Bildes'), prompt: say(`${name}: ${it(edit.thing)} in ${colorWord(edit.color, false)}`, `${name}: ${it(edit.thing)} in ${colorWord(edit.color, true)}`), arguments: { change: 'recolor', thing: edit.thing, to: edit.color } };
  if (edit.op === 'remove') return { toolName: 'picture_change', label: say('a change of your picture', 'eine Änderung deines Bildes'), prompt: say(`${name}: remove ${edit.thing}`, `${name}: ${edit.thing} entfernen`), arguments: { change: 'remove', thing: edit.thing } };
  if (edit.op === 'replace') return { toolName: 'picture_change', label: say('a change of your picture', 'eine Änderung deines Bildes'), prompt: say(`${name}: ${edit.by} instead of ${edit.thing}`, `${name}: ${edit.by} statt ${edit.thing}`), arguments: { change: 'replace', thing: edit.thing, to: edit.by } };
  const color = edit.op === 'cutout' ? edit.color : undefined;
  return { toolName: 'picture_remove_background', label: say('your picture without its background', 'dein Bild ohne Hintergrund'), prompt: say(`${name}: remove the background`, `${name}: Hintergrund entfernen`), arguments: color ? { color } : {} };
}

const NUMBER: Record<string, number> = { two: 2, three: 3, four: 4, '2': 2, '3': 3, '4': 4 };
/** A new picture asked for in German, which the window's English rule does not see. */
export function germanPicture(text: string): { prompt: string; count: number } | null { return germanNewPicture(text); }
/** Format, number and place of a new picture. */
export function newPictureArguments(text: string, prompt: string, c: { folder: string | null; canWrite: boolean; count?: number }): Record<string, unknown> {
  const { width, height } = pictureFormat(text); const n = c.count ?? NUMBER[/\b(two|three|four|[2-4])\s+(?:[\w-]+\s+){0,2}(?:images|pictures|photos|logos|icons|posters|illustrations|drawings|versions)\b/i.exec(text)?.[1]?.toLowerCase() ?? ''] ?? 1;
  return { outputCount: n, width, height, ...(c.folder && c.canWrite ? { saveTo: '.', name: pictureName(prompt) } : {}) };
}

/** What the window says while the card waits. */
export function editReadyText(label: string, prompt: string, text: string): string {
  return isGerman(text) ? `Ich habe ${label} vorbereitet: ${prompt}. Bestätige unten auf der Karte. Es entsteht eine neue Datei, das Original bleibt, wie es ist.` : `I've prepared ${label}: ${prompt}. Approve it in the card below. It makes a new file; the original stays as it is.`;
}
