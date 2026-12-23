/**
 * The ComfyUI side of picture edits: is it there, what does it have, and one small job at a time. Only what this ComfyUI already
 * has is used; a missing piece is named with where it comes from, and nothing is downloaded.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { comfyUiBaseUrl, fetchComfyImage, submitComfyWorkflow, waitForComfyJob } from '../comfyUiClient';
import { comfyObjectInfo, diagnoseComfyFailure, uploadComfyImage, type ObjectInfo, type Workflow } from '../comfyWorkflows';
import { ensureLocalService } from '../ensureLocalService';
import { gatewayModeEnabled } from '../inference/gatewayConfig';
import { wakeComfyUi } from '../narratedVideo';
import { decodePng, encodePng, type Pixels } from './png';
import { cropMask, maskOf, maskPixels, placeMask, tidy, type Box, type Mask } from './maskOps';

export interface ComfyDeps {
  comfyUrl?: string;
  services?: { find: (match: RegExp) => Promise<{ id: string; label: string } | null>; start: (id: string) => Promise<{ started: boolean; reason?: string }> };
  /** Test seam: starts the installed ComfyUI (default: the start the narrated video uses). */
  wake?: typeof wakeComfyUi;
  /** Frees the graphics card for a job of about this size (Pandesh's own idle models only); says what it freed. */
  room?: (needMiB: number) => Promise<string>;
  pollMs?: number;
}

export type Ready = { ok: true; info: ObjectInfo } | { ok: false; reason: string };

/** ComfyUI answers, or is started the way Pandesh already does it: the registered service first, then the installed copy. */
export async function comfyReady(deps: ComfyDeps, signal?: AbortSignal): Promise<Ready> {
  let info: ObjectInfo | null = null;
  const ask = async () => { try { info = await comfyObjectInfo(deps.comfyUrl); return true; } catch { return false; } };
  try { comfyUiBaseUrl(deps.comfyUrl); } catch { return { ok: false, reason: 'the address of ComfyUI in the settings is not on this PC' }; }
  if (!(await ask())) {
    if (gatewayModeEnabled()) return { ok: false, reason: 'ComfyUI (the picture program) did not answer through the gateway' };
    const services = deps.services; let why = '';
    const byService = services ? await ensureLocalService('comfyui', { healthy: ask, find: () => services.find(/comfy/i), start: (id) => services.start(id) }) : null;
    if (!byService?.ok) {
      if (byService && byService.step !== 'not_registered') why = byService.detail;
      const woken = await (deps.wake ?? wakeComfyUi)(signal);
      if (!woken.ready) return { ok: false, reason: /no local ComfyUI install/.test(woken.detail) ? 'ComfyUI, the program that works on pictures, is not installed on this PC (or not where Pandesh looks for it). Install it, or enter its start command once in Settings, Software & Services' : `ComfyUI, the program that works on pictures, is not running and could not be started${why ? ` (${why})` : ` (${woken.detail})`}` };
    }
    if (!info && !(await ask())) return { ok: false, reason: 'ComfyUI was started but does not answer yet' };
  }
  return { ok: true, info: info! };
}

/** The choices ComfyUI offers for one input: the models that are really installed. */
export function choices(info: ObjectInfo, node: string, input: string): string[] {
  const spec = info[node]?.input?.required?.[input] ?? info[node]?.input?.optional?.[input];
  if (Array.isArray(spec?.[0])) return (spec![0] as unknown[]).map(String);
  const options = (spec?.[1] as { options?: unknown[] } | undefined)?.options;
  return Array.isArray(options) ? options.map(String) : [];
}
export const backgroundModel = (info: ObjectInfo): string | null => (info.RemoveBackground ? choices(info, 'LoadBackgroundRemovalModel', 'bg_removal_name').sort((a, b) => Number(/birefnet/i.test(b)) - Number(/birefnet/i.test(a)))[0] ?? null : null);
/** SAM 3 finds a thing by its word. Used as soon as its file is there. */
export const wordModel = (info: ObjectInfo): string | null => (info.SAM3_Detect ? choices(info, 'CheckpointLoaderSimple', 'ckpt_name').find((c) => /sam[-_ ]?3/i.test(c)) ?? null : null);
/** The model that draws into a gap: one made for gaps when there is one, else a photo model of the SDXL family. */
export const gapModel = (info: ObjectInfo): string | null => { const l = choices(info, 'CheckpointLoaderSimple', 'ckpt_name').filter((c) => !/sam[-_ ]?3|hunyuan|3d|ltx|video|sdpose|anima|anime|hentai|nsfw|porn|pony|obsession/i.test(c)); return l.find((c) => /inpaint/i.test(c)) ?? l.find((c) => /realvis|juggernaut|photo|real/i.test(c) && /xl/i.test(c)) ?? l.find((c) => /xl/i.test(c)) ?? l[0] ?? null; };

export type Job = { ok: true; picture: Pixels } | { ok: false; reason: string };

/** One job: pictures up, the graph run, its one PNG back as pixels. */
export async function runJob(deps: ComfyDeps, pictures: Record<string, Pixels>, graph: (names: Record<string, string>) => Workflow, needMiB: number, signal?: AbortSignal): Promise<Job & { note?: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-edit-'));
  try {
    const note = (await deps.room?.(needMiB).catch(() => '')) || undefined;
    const names: Record<string, string> = {};
    for (const [k, p] of Object.entries(pictures)) { const f = path.join(dir, `${k}.png`); fs.writeFileSync(f, encodePng({ ...p, colour: [] }, { alpha: false })); names[k] = await uploadComfyImage(f, deps.comfyUrl); }
    const id = await submitComfyWorkflow(graph(names), { baseUrl: deps.comfyUrl, signal });
    const state = await waitForComfyJob(id, { baseUrl: deps.comfyUrl, signal, timeoutMs: 8 * 60_000, ...(deps.pollMs ? { pollMs: deps.pollMs } : {}) });
    if (state.state !== 'completed') { const d = diagnoseComfyFailure(state.raw); return { ok: false, reason: d.kind === 'out_of_memory' ? 'the graphics card has too little free memory for this right now' : `ComfyUI could not do it: ${state.error ?? d.message}`, note }; }
    if (!state.outputs.length) return { ok: false, reason: 'ComfyUI finished without a picture', note };
    const picture = decodePng(await fetchComfyImage(state.outputs[0], { baseUrl: deps.comfyUrl, signal }));
    return picture ? { ok: true, picture, note } : { ok: false, reason: 'ComfyUI returned a picture that cannot be read', note };
  } catch (e) { return { ok: false, reason: signal?.aborted ? 'it was stopped' : `ComfyUI: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
export type MaskResult = { ok: true; mask: Mask; note?: string } | { ok: false; reason: string };

/** What stands in front, as a mask of the whole picture. `part`: only this part is looked at (the thing fills it). */
export async function frontMask(deps: ComfyDeps, model: string, p: Pixels, signal?: AbortSignal, part?: { box: Box; pixels: Pixels; keep: Box }): Promise<MaskResult> {
  const src = part?.pixels ?? p;
  const r = await runJob(deps, { picture: src }, (n) => ({ '1': node('LoadImage', { image: n.picture }), '2': node('LoadBackgroundRemovalModel', { bg_removal_name: model }), '3': node('RemoveBackground', { bg_removal_model: ['2', 0], image: ['1', 0], resolution: 1024 }), '4': node('MaskToImage', { mask: ['3', 0] }), '5': node('SaveImage', { images: ['4', 0], filename_prefix: 'pandesh-mask' }) }), 2_500, signal);
  if (!r.ok) return r;
  if (r.picture.width !== src.width || r.picture.height !== src.height) return { ok: false, reason: 'the outline came back in another size than the picture' };
  const m = maskOf(r.picture);
  return { ok: true, note: r.note, mask: tidy(part ? placeMask(m, part.box, p.width, p.height) : m, p.width, p.height, part?.keep) };
}

/** The outline of the thing a word names (SAM 3). */
export async function wordMask(deps: ComfyDeps, model: string, p: Pixels, word: string, keep: Box | null, signal?: AbortSignal): Promise<MaskResult> {
  const r = await runJob(deps, { picture: p }, (n) => ({ '1': node('LoadImage', { image: n.picture }), '2': node('CheckpointLoaderSimple', { ckpt_name: model }), '3': node('CLIPTextEncode', { clip: ['2', 1], text: word }), '4': node('SAM3_Detect', { model: ['2', 0], image: ['1', 0], conditioning: ['3', 0], threshold: 0.4, refine_iterations: 2, individual_masks: false }), '5': node('MaskToImage', { mask: ['4', 0] }), '6': node('SaveImage', { images: ['5', 0], filename_prefix: 'pandesh-mask' }) }), 4_500, signal);
  if (!r.ok) return r;
  if (r.picture.width !== p.width || r.picture.height !== p.height) return { ok: false, reason: 'the outline came back in another size than the picture' };
  return { ok: true, note: r.note, mask: tidy(maskOf(r.picture), p.width, p.height, keep ?? undefined) };
}

export interface Gap { picture: Pixels; mask: Mask; prompt: string; negative: string; checkpoint: string; seed: number; denoise: number }
/** Draws into the gap of a part of the picture; the part comes back in the size it was sent. */
export async function drawIntoGap(deps: ComfyDeps, g: Gap, signal?: AbortSignal): Promise<Job & { note?: string }> {
  const { width, height } = g.picture; const k = Math.sqrt((1024 * 1024) / (width * height)); const W = Math.max(512, Math.min(1536, Math.round((width * k) / 8) * 8)); const H = Math.max(512, Math.min(1536, Math.round((height * k) / 8) * 8));
  return runJob(deps, { picture: g.picture, mask: maskPixels(cropMask(g.mask, width, { x: 0, y: 0, w: width, h: height }), width, height) }, (n) => ({
    '1': node('LoadImage', { image: n.picture }), '2': node('LoadImage', { image: n.mask }), '3': node('ImageScale', { image: ['1', 0], upscale_method: 'lanczos', width: W, height: H, crop: 'disabled' }), '4': node('ImageScale', { image: ['2', 0], upscale_method: 'bilinear', width: W, height: H, crop: 'disabled' }), '5': node('ImageToMask', { image: ['4', 0], channel: 'red' }),
    '6': node('CheckpointLoaderSimple', { ckpt_name: g.checkpoint }), '7': node('CLIPTextEncode', { clip: ['6', 1], text: g.prompt }), '8': node('CLIPTextEncode', { clip: ['6', 1], text: g.negative }), '9': node('VAEEncode', { pixels: ['3', 0], vae: ['6', 2] }), '10': node('SetLatentNoiseMask', { samples: ['9', 0], mask: ['5', 0] }),
    '11': node('KSampler', { model: ['6', 0], positive: ['7', 0], negative: ['8', 0], latent_image: ['10', 0], seed: g.seed, steps: 28, cfg: 5.5, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: g.denoise }), '12': node('VAEDecode', { samples: ['11', 0], vae: ['6', 2] }), '13': node('ImageScale', { image: ['12', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' }), '14': node('SaveImage', { images: ['13', 0], filename_prefix: 'pandesh-edit' }),
  }), 6_500, signal);
}
