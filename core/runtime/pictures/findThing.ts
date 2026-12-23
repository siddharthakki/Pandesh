/**
 * Where in this photo is "the mug", and does it belong to a person? A vision model on this PC looks at the photo and gives a box; the
 * outline comes from ComfyUI: SAM 3 by the word when it is installed, otherwise the background model on that part of the photo,
 * where the thing is what stands in front. An outline that does not fit the box is not used: better no change than a wrong one.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ImageInspector } from '../localVisionInspector';
import { backgroundModel, frontMask, wordMask, wordModel, type ComfyDeps } from './comfyMask';
import type { ObjectInfo } from '../comfyWorkflows';
import { boxOf, crop, share, shrink, widen, type Box, type Mask } from './maskOps';
import { encodePng, type Pixels } from './png';

export interface Look { found: boolean; box: Box | null; /** It is a person, or a part of one, or something a person wears. */ ofPerson: boolean | null; person: boolean | null; english: string; /** What it is to become, in English. */ into: string; behind: string; more: number; /** The model that looked. */ by: string }

/** The first JSON object of an answer, or null. */
export function jsonIn(text: string): Record<string, unknown> | null {
  const from = text.indexOf('{'); if (from < 0) return null;
  for (let to = text.lastIndexOf('}'); to > from; to = text.lastIndexOf('}', to - 1)) { try { const v = JSON.parse(text.slice(from, to + 1)); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { /* a shorter piece */ } }
  return null;
}
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : /^(?:true|yes)$/i.test(String(v)) ? true : /^(?:false|no)$/i.test(String(v)) ? false : null);
const words = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\r\n"{}<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Asks the local vision model about a small copy of the picture. Null when nobody could look. */
export async function askAbout(inspect: ImageInspector | undefined, p: Pixels, question: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  return (await lookAt(inspect, p, question, signal))?.answer ?? null;
}

/** The same with the name of the model that answered; `not` names models that are not asked (again). */
async function lookAt(inspect: ImageInspector | undefined, p: Pixels, question: string, signal?: AbortSignal, not: readonly string[] = []): Promise<{ answer: Record<string, unknown>; by: string } | null> {
  if (!inspect) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-look-')); const file = path.join(dir, 'picture.png');
  try {
    fs.writeFileSync(file, encodePng({ ...shrink(p, 1280), colour: [] }, { alpha: false }));
    for (let n = 0; n < 2; n++) { const r = await inspect({ path: file, question, kind: 'image', signal, ...(not.length ? { not } : {}) }); if (!r.ok) return null; const j = jsonIn(r.text); if (j) return { answer: j, by: r.model }; }
    return null;
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Is a person in this picture? null when it could not be told. */
export async function personIn(inspect: ImageInspector | undefined, p: Pixels, signal?: AbortSignal): Promise<boolean | null> {
  const j = await askAbout(inspect, p, 'Does this picture show a real person, or a part of one (a face, a hand, a body)? Drawings, statues and dolls do not count. Reply with ONLY one JSON object: {"person": true or false}', signal);
  return j ? bool(j.person) : null;
}

export async function lookFor(inspect: ImageInspector | undefined, p: Pixels, thing: string, into = '', signal?: AbortSignal, not: readonly string[] = []): Promise<Look | null> {
  const what = thing ? `"${thing.replace(/["\r\n]+/g, ' ')}"` : 'the main object';
  const seen = await lookAt(inspect, p, `Find ${what} in this picture (the name may be English or German). Reply with ONLY one JSON object: {"found": true or false, "left": number, "top": number, "right": number, "bottom": number, "count": how many of them there are, "english": "its name in English, two or three words", "of_person": true or false, "person": true or false, "behind": "what would be seen in its place if it were gone, a few English words"${into ? `, "into": "in English: ${into.replace(/["\r\n]+/g, ' ')}"` : ''}}. left, right are thousandths of the picture's width (0 to 1000), top, bottom thousandths of its height; the box holds the whole thing, not more. of_person is true when it is a person, a part of a person (face, hair, skin, hand), or clothes, glasses or jewellery that a person wears. person is true when any real person is in the picture. found is false when it is not there; never point at something else.`, signal, not);
  if (!seen) return null;
  const j = seen.answer;
  const n = ['left', 'top', 'right', 'bottom'].map((k) => Number(j[k])); const sound = n.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000) && n[2] - n[0] >= 4 && n[3] - n[1] >= 4;
  const x = Math.floor((n[0] / 1000) * p.width); const y = Math.floor((n[1] / 1000) * p.height);
  return { found: bool(j.found) === true, box: sound ? { x, y, w: Math.min(p.width, Math.ceil((n[2] / 1000) * p.width)) - x, h: Math.min(p.height, Math.ceil((n[3] / 1000) * p.height)) - y } : null, ofPerson: bool(j.of_person), person: bool(j.person), english: words(j.english, 60), into: into ? words(j.into, 100).replace(/^in english:\s*/i, '') || into : '', behind: words(j.behind, 100), more: Math.max(0, (Number(j.count) || 1) - 1), by: seen.by };
}

/**
 * Looks for the thing, and when the model does not see it asks one other model on this PC, once. The model of the chat goes first
 * because it is loaded, but it is not the one that sees best: it missed a lemon that a smaller one found three times of three
 * (2026-12-23). A person that either of them sees counts, so a second opinion never opens what the first one closed.
 */
export async function lookTwice(inspect: ImageInspector | undefined, p: Pixels, thing: string, into = '', signal?: AbortSignal): Promise<{ look: Look; asked: string[] } | null> {
  const first = await lookFor(inspect, p, thing, into, signal);
  if (!first) return null;
  if (first.found || signal?.aborted) return { look: first, asked: [first.by] };
  const second = await lookFor(inspect, p, thing, into, signal, [first.by]);
  if (!second || second.by === first.by) return { look: first, asked: [first.by] };
  const either = (a: boolean | null, b: boolean | null) => (a === true || b === true ? true : b);
  return { look: { ...second, ofPerson: either(first.ofPerson, second.ofPerson), person: either(first.person, second.person) }, asked: [first.by, second.by] };
}

/** Up to six things that can be seen, for a person whose word for the thing was not understood. The model that looked last is asked. */
export async function thingsIn(inspect: ImageInspector | undefined, p: Pixels, german: boolean, asked: readonly string[], signal?: AbortSignal): Promise<string[]> {
  const j = await lookAt(inspect, p, `Which things can be seen clearly in this picture? Reply with ONLY one JSON object: {"things": ["up to six things, each in one to three ${german ? 'German' : 'English'} words, the largest first"]}. Name only what is really there.`, signal, asked.slice(0, -1));
  const things = Array.isArray(j?.answer.things) ? j.answer.things : [];
  return [...new Set(things.map((t) => words(t, 40)).filter(Boolean))].slice(0, 6);
}

export type Outline = { ok: true; mask: Mask; by: string; note?: string } | { ok: false; reason: string; missing?: boolean };

/** Whether an outline is that of the thing in the box: it fills a fair part of it and reaches close to its sides. */
export function fits(m: Mask, box: Box, width: number, height: number): boolean {
  const b = boxOf(m, width, height, 128); if (!b) return false;
  let n = 0; for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) if (m[y * width + x] >= 128) n++;
  const filled = n / (box.w * box.h);
  return filled >= 0.12 && b.w >= box.w * 0.6 && b.h >= box.h * 0.6;
}

export async function outline(deps: ComfyDeps, info: ObjectInfo, p: Pixels, thing: string, look: Look, signal?: AbortSignal): Promise<Outline> {
  const { width, height } = p; const box = look.box; const sam = wordModel(info); const bg = backgroundModel(info); const slack = (b: Box, k: number) => widen(b, Math.max(b.w, b.h) * k, width, height);
  if (sam) {
    const r = await wordMask(deps, sam, p, look.english || thing, box ? slack(box, 0.08) : null, signal);
    if (r.ok && share(r.mask) > 0.0002 && (!box || fits(r.mask, box, width, height))) return { ok: true, mask: r.mask, by: 'SAM 3', note: r.note };
    if (!r.ok && !bg) return r;
  }
  if (!bg) return { ok: false, missing: true, reason: 'ComfyUI has no model that finds the outline of a thing (birefnet.safetensors in models/background_removal, 444 MB, from Comfy-Org/BiRefNet)' };
  if (!thing && !box) { const r = await frontMask(deps, bg, p, signal); return r.ok ? (share(r.mask) > 0.002 && share(r.mask) < 0.97 ? { ok: true, mask: r.mask, by: 'BiRefNet', note: r.note } : { ok: false, reason: 'no single main object stands out in this picture' }) : r; }
  if (!box) return { ok: false, reason: 'its place in the picture could not be told' };
  const around = slack(box, 0.15); const r = await frontMask(deps, bg, p, signal, { box: around, pixels: crop(p, around), keep: slack(box, 0.03) });
  if (!r.ok) return r;
  return fits(r.mask, box, width, height) ? { ok: true, mask: r.mask, by: 'BiRefNet', note: r.note } : { ok: false, missing: !sam, reason: `its outline could not be found cleanly${sam ? '' : '. SAM 3.1 finds things by their name (sam3.1_multiplex_fp16.safetensors, 1.75 GB, free, from Comfy-Org/sam3.1); it is not installed'}` };
}
