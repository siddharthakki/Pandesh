/**
 * Media production: "create a promotional video from these pictures".
 *
 * One workflow across several real tools, each chosen from the live capability inventory:
 *   1. the inventory confirms FFmpeg/FFprobe work (and offers a vetted install when they do not),
 *   2. FFprobe inspects every input and drops anything that is not a readable picture,
 *   3. a local vision model (Ollama) writes a short caption per picture — locally; pictures never leave the PC,
 *   4. FFmpeg renders a title card and one captioned segment per picture, then joins them,
 *   5. FFprobe and a frame grab verify the result independently: codec, resolution, duration, a real frame, SHA-256.
 * The deliverable is reported with every tool that ran and what it proved.
 */
import { engineAwareChat } from './inference/engineChat';
import { execFile } from 'node:child_process';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commitFile, commitUnderFreeName, numbered, type UndoPlace } from './fileCommit';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import type { ImageInspector } from './localVisionInspector';
import { BrowserSessionManager } from './browserSession';
import { resolveHostBrowserBin } from './hostBrowserBin';
import { inspectMedia, produceNarratedVideo, renderNarratedVideoResult, slugify, type NarratedVideoDeps, type SceneInput } from './narratedVideo';
import { DEFAULT_OLLAMA_URL } from './modelBackend';
import { probeCapabilityInventory, workingExecutable, type InventoryProbeDeps } from './capabilityInventory';
import { nowIso } from '../domain/ids';
import { makeRoomForCreative } from './inference/creativeGpuRoom';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { otherLiveAttemptExists } from './inference/engineHandover';
import type { EngineAdapter } from './inference/engineAdapters';
import { detectGpuFresh, type GpuInfo } from './hardwareCapacity';
import { pandeshModelRefs } from './modelAwareness';
import { defaultOllamaUrl } from './inference/gatewayConfig';

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|tiff?)$/i;
const MAX_IMAGES = 40;

export interface ToolStep { tool: string; purpose: string; ok: boolean; detail: string; ms: number }

export interface VideoResult {
  output: string;
  durationSec: number;
  width: number;
  height: number;
  codec: string;
  bytes: number;
  sha256: string;
  thumbnail: string;
  captions: Array<{ image: string; caption: string; source: 'vision_model' | 'given' | 'file_name' }>;
  skipped: Array<{ image: string; why: string }>;
  steps: ToolStep[];
  verified: boolean;
  verification: string[];
}

function run(file: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 120_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: createSanitizedChildEnvironment() }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? Number((err as { code: number }).code) : null) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function timed<T>(steps: ToolStep[], tool: string, purpose: string, fn: () => Promise<{ ok: boolean; detail: string; value: T }>): Promise<T> {
  const t = Date.now();
  const r = await fn();
  steps.push({ tool, purpose, ok: r.ok, detail: r.detail, ms: Date.now() - t });
  return r.value;
}

function findFont(): string | null {
  for (const f of ['C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']) if (fs.existsSync(f)) return f;
  return null;
}

/** Wraps a caption to at most two lines that fit the frame. */
function wrapCaption(text: string, maxChars = 34): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [''];
  for (const w of words) {
    if ((lines[lines.length - 1] + ' ' + w).trim().length > maxChars && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = `${lines[lines.length - 1]} ${w}`.trim();
  }
  return lines.join('\n');
}

export function cleanCaption(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^["'“”\s*#-]+|["'“”\s*]+$/g, '').split(/\r?\n/)[0].replace(/^caption:\s*/i, '').replace(/[^\p{L}\p{N}\s&!,.'’€-]/gu, '').trim().slice(0, 70);
}

async function captionWithVision(model: string, thumbJpeg: Buffer, brief: string, ollamaUrl: string): Promise<string | null> {
  try {
    const res = await engineAwareChat(fetch, `${ollamaUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model, stream: false, think: false, options: { temperature: 0.4, num_predict: 40, num_ctx: 4096 },
        messages: [{ role: 'user', content: `You write captions for a short promotional video${brief ? ` about: ${brief}` : ''}. Look at this picture and reply with ONE appealing caption of at most 7 words describing what is shown. No quotes, no hashtags, no emojis.`, images: [thumbJpeg.toString('base64')] }],
      }),
    });
    if (!res.ok) return null;
    const body = await res.json() as { message?: { content?: string } };
    const c = cleanCaption(body.message?.content ?? '');
    return c.length >= 3 ? c : null;
  } catch { return null; }
}

export interface CreateVideoInput {
  images: string[];
  output: string;
  /** Where the new files are put on record for Undo; false for a video in Pandesh's own Workshop. */
  undo?: UndoPlace | false;
  title?: string;
  brief?: string;
  secondsPerImage?: number;
  captions?: 'auto' | 'none' | string[];
  width?: number;
  height?: number;
  visionModel?: string;
  /** 'contain' (default) letterboxes each picture; 'cover' fills the frame and crops the overflow (vertical reels). */
  fit?: 'contain' | 'cover';
  /** Called as each stage starts, for progress shown while it runs. */
  onStage?: (stage: string) => void;
  /** false: the first picture is visible from the very first frame (no fade in from black), so a paused player shows it. */
  fadeFromBlack?: boolean;
}

/** The pictures in a folder, or the given files, in name order. */
export function resolveImages(inputs: string[]): string[] {
  const out: string[] = [];
  for (const raw of inputs) {
    const p = path.resolve(raw.trim());
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) for (const f of fs.readdirSync(p).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) { if (IMAGE_EXT.test(f)) out.push(path.join(p, f)); }
      else if (st.isFile()) out.push(p);
    } catch { /* reported as skipped by the caller when nothing resolves */ }
  }
  return [...new Set(out)].slice(0, MAX_IMAGES);
}

export async function createPromoVideo(input: CreateVideoInput, deps: InventoryProbeDeps = {}): Promise<VideoResult> {
  const steps: ToolStep[] = [];
  const timedStage = <T>(list: ToolStep[], tool: string, purpose: string, fn: () => Promise<{ ok: boolean; detail: string; value: T }>): Promise<T> => {
    input.onStage?.(purpose.charAt(0).toUpperCase() + purpose.slice(1));
    return timed(list, tool, purpose, fn);
  };
  const inv = await timedStage(steps, 'capability inventory', 'find working video tools and a local vision model', async () => {
    const i = await probeCapabilityInventory(deps);
    const ffmpeg = workingExecutable(i, 'ffmpeg');
    const ffprobe = workingExecutable(i, 'ffprobe');
    const vision = i.items.filter((m) => m.id.startsWith('ollama:') && m.provides.includes('vision_model')).map((m) => m.label);
    return { ok: Boolean(ffmpeg && ffprobe), detail: `ffmpeg ${ffmpeg ? 'working' : 'missing'}, ffprobe ${ffprobe ? 'working' : 'missing'}, vision models: ${vision.join(', ') || 'none'}`, value: { ffmpeg, ffprobe, vision } };
  });
  if (!inv.ffmpeg || !inv.ffprobe) throw new Error('FFmpeg/FFprobe are not working on this PC. Pandesh can install FFmpeg (winget Gyan.FFmpeg) with your approval: pc_install_utility utility="ffmpeg".');
  const W = Math.min(3840, Math.max(320, Math.trunc(input.width ?? 1280))) & ~1;
  const H = Math.min(2160, Math.max(240, Math.trunc(input.height ?? 720))) & ~1;
  const seconds = Math.min(10, Math.max(1.5, Number(input.secondsPerImage ?? 3)));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-video-'));
  const font = findFont();
  if (font) fs.copyFileSync(font, path.join(work, 'font.ttf'));
  const skipped: VideoResult['skipped'] = [];

  const usable = await timedStage(steps, 'ffprobe', 'inspect each input and keep only readable pictures', async () => {
    const keep: Array<{ image: string; w: number; h: number }> = [];
    for (const img of input.images) {
      const r = await run(inv.ffprobe!, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', img], { timeoutMs: 20_000 });
      const s = (() => { try { return (JSON.parse(r.stdout) as { streams?: Array<{ width?: number; height?: number; codec_name?: string }> }).streams?.[0]; } catch { return undefined; } })();
      if (r.code === 0 && s?.width && s?.height) keep.push({ image: img, w: s.width, h: s.height });
      else skipped.push({ image: img, why: 'not a readable picture' });
    }
    return { ok: keep.length > 0, detail: `${keep.length} usable picture(s), ${skipped.length} skipped`, value: keep };
  });
  if (!usable.length) throw new Error('none of the inputs is a readable picture');

  const model = input.visionModel ?? inv.vision.find((m) => /qwen2\.5vl|llava|vision|gemma3/i.test(m)) ?? inv.vision[0] ?? null;
  const ollamaUrl = deps.ollamaUrl ?? defaultOllamaUrl();
  const captions = await timedStage(steps, model && input.captions === 'auto' ? `ollama:${model}` : 'captions', 'write one caption per picture locally', async () => {
    const out: VideoResult['captions'] = [];
    for (const [i, u] of usable.entries()) {
      const given = Array.isArray(input.captions) ? input.captions[i] : undefined;
      if (given) { out.push({ image: u.image, caption: cleanCaption(given), source: 'given' }); continue; }
      if (input.captions === 'none') { out.push({ image: u.image, caption: '', source: 'given' }); continue; }
      let caption: string | null = null;
      if (model && input.captions !== undefined && input.captions === 'auto') {
        const thumb = path.join(work, `thumb${i}.jpg`);
        const t = await run(inv.ffmpeg!, ['-y', '-v', 'error', '-i', u.image, '-vf', 'scale=512:-2', '-frames:v', '1', thumb], { timeoutMs: 30_000 });
        if (t.code === 0 && fs.existsSync(thumb)) caption = await captionWithVision(model, fs.readFileSync(thumb), input.brief ?? input.title ?? '', ollamaUrl);
      }
      out.push(caption ? { image: u.image, caption, source: 'vision_model' } : { image: u.image, caption: path.basename(u.image, path.extname(u.image)).replace(/[_-]+/g, ' ').replace(/\b\d+\b/g, '').trim().slice(0, 50), source: 'file_name' });
    }
    const byModel = out.filter((c) => c.source === 'vision_model').length;
    return { ok: true, detail: model && input.captions === 'auto' ? `${byModel}/${out.length} captions written by ${model} (locally); ${out.length - byModel} from file names` : 'captions given or disabled', value: out };
  });

  const segments: string[] = [];
  await timedStage(steps, 'ffmpeg', `render a title card and ${usable.length} captioned ${seconds}s segment(s) at ${W}x${H}`, async () => {
    const text = (file: string, value: string) => { fs.writeFileSync(path.join(work, file), value, 'utf8'); return file; };
    const draw = (file: string, size: number, y: string) => font ? `,drawtext=fontfile=font.ttf:textfile=${file}:fontcolor=white:fontsize=${size}:line_spacing=10:box=1:boxcolor=black@0.5:boxborderw=22:x=(w-text_w)/2:y=${y}` : '';
    const fade = (d: number, fadeIn = true) => `${fadeIn ? ',fade=t=in:st=0:d=0.4' : ''},fade=t=out:st=${(d - 0.4).toFixed(2)}:d=0.4`;
    const enc = ['-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-an'];
    const errors: string[] = [];
    if (input.title) {
      const t = await run(inv.ffmpeg!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x1d2b3a:s=${W}x${H}:d=2.5`, '-vf', `format=yuv420p${draw(text('title.txt', wrapCaption(input.title, 28)), Math.round(H / 9), '(h-text_h)/2')}${fade(2.5)}`, '-t', '2.5', ...enc, 'seg_title.mp4'], { cwd: work });
      if (t.code === 0) segments.push('seg_title.mp4'); else errors.push(`title card: ${t.stderr.trim().split('\n').pop()}`);
    }
    for (const [i, u] of usable.entries()) {
      const cap = captions[i]?.caption ? draw(text(`cap${i}.txt`, wrapCaption(captions[i].caption)), Math.round(H / 15), `h-text_h-${Math.round(H / 12)}`) : '';
      const frame = input.fit === 'cover'
        ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
        : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
      const vf = `${frame},setsar=1,format=yuv420p${cap}${fade(seconds, !(i === 0 && !input.title && input.fadeFromBlack === false))}`;
      const r = await run(inv.ffmpeg!, ['-y', '-v', 'error', '-loop', '1', '-t', String(seconds), '-i', u.image, '-vf', vf, '-t', String(seconds), ...enc, `seg${i}.mp4`], { cwd: work });
      if (r.code === 0) segments.push(`seg${i}.mp4`); else { errors.push(`${path.basename(u.image)}: ${r.stderr.trim().split('\n').pop()}`); skipped.push({ image: u.image, why: 'FFmpeg could not render it' }); }
    }
    fs.writeFileSync(path.join(work, 'list.txt'), segments.map((s) => `file '${s}'`).join('\n'), 'utf8');
    const tmpOut = path.join(work, 'out.mp4');
    const c = segments.length ? await run(inv.ffmpeg!, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', tmpOut], { cwd: work }) : { code: 1, stderr: 'no segments', stdout: '' };
    const saved = c.code === 0 ? commitFile({ path: input.output, content: { file: tmpOut, take: true }, believed: 'absent', intent: 'create', undo: input.undo }) : null;
    if (saved && !saved.ok) throw new Error(saved.message);
    return { ok: c.code === 0, detail: `${segments.length} segment(s) joined into ${path.basename(input.output)}${errors.length ? `; errors: ${errors.join('; ')}` : ''}`, value: null };
  });
  if (!fs.existsSync(input.output)) throw new Error(`FFmpeg did not produce the video: ${steps[steps.length - 1].detail}`);

  const expected = (input.title ? 2.5 : 0) + segments.filter((s) => s !== 'seg_title.mp4').length * seconds;
  let thumbnail = input.output.replace(/\.mp4$/i, '') + '.preview.png';
  const verify = await timedStage(steps, 'ffprobe + ffmpeg frame grab', 'verify codec, resolution, duration and a real frame independently', async () => {
    const r = await run(inv.ffprobe!, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,nb_frames', '-select_streams', 'v:0', '-of', 'json', input.output], { timeoutMs: 30_000 });
    const j = (() => { try { return JSON.parse(r.stdout) as { format?: { duration?: string }; streams?: Array<{ codec_name?: string; width?: number; height?: number; nb_frames?: string }> }; } catch { return {}; } })();
    const s = j.streams?.[0];
    const duration = Number(j.format?.duration ?? 0);
    const mid = Math.max(0.5, duration / 2);
    const g = await run(inv.ffmpeg!, ['-y', '-v', 'error', '-ss', mid.toFixed(2), '-i', input.output, '-frames:v', '1', path.join(work, 'preview.png')], { timeoutMs: 30_000 });
    const preview = g.code === 0 && fs.existsSync(path.join(work, 'preview.png')) ? commitUnderFreeName(numbered(thumbnail), { content: { file: path.join(work, 'preview.png'), take: true }, undo: input.undo }) : null;
    if (preview?.ok) thumbnail = preview.path;
    const checks = [
      { ok: s?.codec_name === 'h264', text: `codec ${s?.codec_name ?? 'unknown'} (expected h264)` },
      { ok: s?.width === W && s?.height === H, text: `resolution ${s?.width}x${s?.height} (expected ${W}x${H})` },
      { ok: Math.abs(duration - expected) <= 1.0, text: `duration ${duration.toFixed(1)} s (expected ${expected.toFixed(1)} s)` },
      { ok: preview?.ok === true && preview.bytes > 1000, text: `frame at ${mid.toFixed(1)} s extracted to ${path.basename(thumbnail)}` },
    ];
    return { ok: checks.every((c) => c.ok), detail: checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.text}`).join('; '), value: { checks, duration, s } };
  });
  const bytes = fs.statSync(input.output).size;
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(input.output)).digest('hex');
  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temp */ }
  return {
    output: input.output, durationSec: verify.duration, width: verify.s?.width ?? 0, height: verify.s?.height ?? 0, codec: verify.s?.codec_name ?? 'unknown', bytes, sha256,
    thumbnail, captions, skipped, steps, verified: verify.checks.every((c) => c.ok), verification: verify.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.text}`),
  };
}

export function renderVideoResult(r: VideoResult): string {
  return [
    `${r.verified ? 'Video created and verified' : 'Video created but NOT fully verified'}: ${r.output}`,
    `${r.width}x${r.height} ${r.codec}, ${r.durationSec.toFixed(1)} s, ${(r.bytes / 1e6).toFixed(1)} MB, SHA-256 ${r.sha256.slice(0, 16)}…; preview frame ${r.thumbnail}`,
    'Tools that ran:',
    ...r.steps.map((s) => `- ${s.tool} — ${s.purpose}: ${s.ok ? 'ok' : 'FAILED'} (${(s.ms / 1000).toFixed(1)} s) — ${s.detail}`),
    'Captions:', ...r.captions.map((c) => `- ${path.basename(c.image)}: "${c.caption}" (${c.source.replace('_', ' ')})`),
    ...(r.skipped.length ? ['Skipped:', ...r.skipped.map((s) => `- ${path.basename(s.image)}: ${s.why}`)] : []),
    'Verification:', ...r.verification.map((v) => `- ${v}`),
  ].join('\n');
}

export function defaultVideoOutput(images: string[]): string {
  const dir = images.length ? path.dirname(images[0]) : path.join(os.homedir(), 'Videos');
  return path.join(dir, `promo-${nowIso().slice(0, 19).replace(/[:T]/g, '-')}.mp4`);
}

export interface MediaProductionDeps extends NarratedVideoDeps {
  /** A vision model on this PC that can look at a frame (localVisionInspector). Absent: frames are decoded, not read. */
  inspectImage?: ImageInspector;
  /** Where video packages go when the turn has no folder of its own. */
  outputRoot?: string;
  /** Core's data folder, where browser launches are recorded so a crash cannot leave a captured-page browser behind. */
  dataDir?: string;
  /** Test seam: the browser a website scene is captured with. */
  browserBin?: () => string | null;
  /** (db, inherited, is read for the GPU room: whether another Pandesh task is using a model right now. Absent: assume yes, so nothing is unloaded.) */
  /** Test seams for the GPU room (the engines Pandesh may unload from, the VRAM probe, the settle sleep). */
  engines?: (id: string) => EngineAdapter | undefined;
  gpuProbe?: () => Promise<GpuInfo | null>;
  sleep?: (ms: number) => Promise<void>;
}

/** The folder a narrated video package is created in: the task's own folder when it has one, else Videos/Pandesh. */
export function narratedOutputDir(title: string, cwd: string | undefined, outputRoot?: string): string {
  const base = cwd && path.resolve(cwd) !== path.resolve(process.cwd()) ? path.resolve(cwd) : (outputRoot ?? path.join(os.homedir(), 'Videos', 'Pandesh'));
  const stamp = nowIso().slice(0, 16).replace(/[:T]/g, '-');
  let dir = path.join(base, `${slugify(title)}-${stamp}`);
  for (let i = 2; fs.existsSync(dir) && i < 50; i += 1) dir = path.join(base, `${slugify(title)}-${stamp}-${i}`);
  return dir;
}

function scenesFrom(value: unknown): SceneInput[] {
  if (!Array.isArray(value)) return [];
  const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
  return value.map((v) => {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const kind = text(o.kind);
    return {
      narration: String(o.narration ?? o.text ?? ''), visual: String(o.visual ?? o.image ?? o.picture ?? ''),
      url: text(o.url ?? o.website), file: text(o.file ?? o.path),
      focus: Array.isArray(o.focus) ? o.focus.map(String) : typeof o.focus === 'string' && o.focus.trim() ? [o.focus] : undefined,
      onScreenText: text(o.onScreenText ?? o.headline), from: Number.isFinite(Number(o.from ?? o.start)) ? Number(o.from ?? o.start) : undefined,
      ...(kind && ['auto', 'website', 'screenshot', 'clip', 'text', 'illustration', 'generated_video'].includes(kind) ? { kind: kind as SceneInput['kind'] } : {}),
    };
  }).filter((s) => s.narration.trim().length > 0);
}

/** The sites a production will open, shown on the approval card (only public http(s) pages are ever captured). */
export function sitesOf(scenes: SceneInput[]): string[] {
  const hosts = new Set<string>();
  for (const sc of scenes) { try { if (sc.url) hosts.add(new URL(sc.url).host); } catch { hosts.add(String(sc.url).slice(0, 80)); } }
  return [...hosts];
}

function targetFrom(a: Record<string, unknown>): [number, number] | undefined {
  const min = Number(a.minSeconds);
  const max = Number(a.maxSeconds);
  return Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min ? [min, max] : undefined;
}

export function createMediaProductionAdapter(deps: MediaProductionDeps = {}): GovernedCapabilityAdapter {
  const list = (v: unknown): string[] => Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v] : [];
  return {
    id: 'media-production',
    definitions: () => [{
      name: 'media_produce_video',
      description: 'Produce a finished narrated video package from a script you wrote: for each scene, a local voice (Piper) speaks the narration one sentence at a time, and what is shown is chosen from what you give the scene: a live public website (url + focus texts: the page is captured for real and the camera zooms into each text under a spotlight), a picture or video file on this PC (file: a screenshot or product demonstration), animated words (onScreenText), or otherwise a picture made from the visual prompt (the ComfyUI installed on this PC with models already there, started if needed; otherwise a plain drawn backdrop). FFmpeg adds camera moves and transitions and assembles it with subtitles timed to each spoken sentence, a quiet synthesized music bed and normalised sound. Prefer real material (url, file) over generated pictures for anything about a real product or site. Writes ONE new folder holding the MP4, the .srt, a thumbnail, the script, a YouTube upload sheet and every source asset, then checks the finished file (streams, length, audible sound, a frame, subtitle timing) and reports each tool that ran. Works for any subject: stories, explainers, promos. Speech runs at about 2.3 words per second: 150-190 words of narration give 60-90 seconds. Nothing is uploaded or published. Needs approval (it uses this PC\'s CPU/GPU and creates files).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          scenes: {
            type: 'array', minItems: 1, maxItems: 16,
            items: { type: 'object', properties: {
              narration: { type: 'string', description: 'What the voice says in this scene: one to three plain sentences.' },
              visual: { type: 'string', description: 'What the picture shows, as an image prompt: subject, setting, light, mood. Used for a generated picture when the scene has no real material.' },
              url: { type: 'string', description: 'OPTIONAL, preferred when the scene is about a real site: a public web page. It is captured for real and the camera zooms into each "focus" text.' },
              focus: { type: 'array', items: { type: 'string' }, description: 'OPTIONAL with url: exact words visible on that page to spotlight, in the order the narration mentions them (3 or fewer per scene). Append " => short label" to choose the label shown on screen (default: the first words of the text).' },
              file: { type: 'string', description: 'OPTIONAL: a picture (screenshot) or video (a product demonstration) already on this PC, used as the scene.' },
              from: { type: 'number', description: 'OPTIONAL with a video file: the second to start from, so the scene shows the moment that matters.' },
              onScreenText: { type: 'string', description: 'OPTIONAL: a few big words shown on screen (a headline, a number, the call to action), animated in.' },
              kind: { type: 'string', enum: ['auto', 'website', 'screenshot', 'clip', 'text', 'illustration', 'generated_video'], description: 'Leave out: the scene type is chosen from the fields above (url -> website, file -> screenshot or clip, onScreenText -> animated text, a visual that asks for movement -> a short generated clip on the GPU, otherwise a generated picture). generated_video takes minutes per scene and needs about 20 GB of free GPU memory; it falls back to a picture, and says so, when the GPU is busy.' },
            }, required: ['narration', 'visual'] },
          },
          style: { type: 'string', description: 'One visual style for every picture, for example "soft watercolour children\'s book illustration, warm colours".' },
          music: { type: 'boolean', description: 'A quiet ambient bed under the voice (default true).' },
          subtitles: { type: 'boolean', description: 'Burned-in subtitles plus an .srt (default true).' },
          orientation: { type: 'string', enum: ['landscape', 'portrait'] },
          minSeconds: { type: 'number', description: 'Shortest acceptable length, when the user gave a range.' },
          maxSeconds: { type: 'number', description: 'Longest acceptable length, when the user gave a range.' },
          youtubeTitle: { type: 'string' }, youtubeDescription: { type: 'string' }, youtubeTags: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'scenes'],
      },
    }, {
      name: 'media_inspect',
      description: 'Check a finished video, audio or image file on this PC without changing it: FFprobe reports the real streams, size and length; FFmpeg measures loudness, long silences and black stretches and decodes frames at even intervals. With a "question", a vision model on this PC looks at up to three of those frames (or at the one image) and its reading is returned (nothing leaves the PC). That is a sample: a few frames of a video do not show that every scene is right; to check each picture of a package, inspect each picture file. Use it to review media instead of trusting the maker\'s report.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'The media file.' }, question: { type: 'string', description: 'What to look for in the frames, for example "is this suitable for small children and is the subtitle text readable?"' } }, required: ['path'] },
    }, {
      name: 'media_create_video',
      description: 'Create a promotional video from pictures: checks the installed tools, inspects the pictures (FFprobe), captions each one with a local vision model (pictures never leave the PC), renders a title card and captioned segments (FFmpeg), and verifies the result (codec, resolution, duration, a real frame, SHA-256). Writes one new .mp4 (never overwrites); needs approval showing the output path.',
      parameters: {
        type: 'object',
        properties: {
          images: { type: 'array', items: { type: 'string' }, description: 'A folder of pictures or picture files.' },
          output: { type: 'string', description: 'Where to write the .mp4 (default: next to the pictures).' },
          title: { type: 'string' }, brief: { type: 'string', description: 'What the video promotes, for the captions.' },
          secondsPerImage: { type: 'number' }, captions: { description: '"auto" (local vision model), "none", or a list of captions.' },
          width: { type: 'number' }, height: { type: 'number' },
        },
        required: ['images'],
      },
    }],
    classify: (toolName) => toolName === 'media_inspect' ? 'read_only' : 'consequential',
    health: () => ({ state: 'available', checkedAt: nowIso() }),
    async prepare(toolName, args) {
      if (toolName === 'media_inspect') return args;
      if (toolName === 'media_produce_video') {
        const scenes = scenesFrom(args.scenes);
        const words = scenes.reduce((n, s) => n + s.narration.split(/\s+/).filter(Boolean).length, 0);
        return {
          ...args,
          sceneCount: scenes.length, narrationWords: words, estimatedSeconds: Math.round(words / 2.3 + scenes.length * 1.2),
          writes: 'one new folder (video, subtitles, thumbnail, script, YouTube sheet, assets)', published: 'nothing is uploaded or published',
          ...(sitesOf(scenes).length ? { opensSites: sitesOf(scenes), siteCapture: 'public pages are opened read-only in the guarded browser (nothing is clicked, typed or submitted)' } : {}),
          voice: 'Piper, on this PC', pictures: 'ComfyUI on this PC with models already installed (started if it is not running; it then stays running), otherwise drawn backdrops',
        };
      }
      const images = resolveImages(list(args.images));
      const output = typeof args.output === 'string' && args.output.trim() ? path.resolve(args.output) : defaultVideoOutput(images);
      return { ...args, output, pictures: images.length, firstPictures: images.slice(0, 4).map((i) => path.basename(i)), captions: args.captions ?? 'auto', localOnly: 'pictures are processed on this PC only' };
    },
    async run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
      const a = call.arguments ?? {};
      if (call.name === 'media_inspect') {
        const file = typeof a.path === 'string' ? path.resolve(ctx?.cwd ?? process.cwd(), a.path) : '';
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return { status: 'failed', exitCode: null, output: `There is no file at ${file || '(no path given)'}.`, resultCategory: 'media_no_inputs' };
        try {
          const question = typeof a.question === 'string' ? a.question.trim() : '';
          const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-inspect-'));
          const r = await inspectMedia(file, deps, { frames: 3, framesDir });
          const readings: string[] = [];
          const targets = r.kind === 'image' ? [file] : r.frames;
          if (question && deps.inspectImage) {
            for (const [i, frame] of targets.slice(0, 3).entries()) {
              const label = r.kind === 'image' ? 'the image' : `frame ${i + 1}`;
              try {
                const seen = await deps.inspectImage({ kind: r.kind === 'image' ? 'image' : 'video_frame', path: frame, question });
                readings.push(seen.ok ? `- ${label} (read by ${seen.model}, on this PC): ${seen.text.replace(/\s+/g, ' ').slice(0, 500)}` : `- ${label}: not read (${seen.reason})`);
              } catch (err) {
                readings.push(`- ${label}: not read (${err instanceof Error ? err.message : String(err)})`);
              }
            }
          }
          try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch { /* temp */ }
          const read = readings.filter((line) => line.includes('(read by ')).length;
          const hasPicture = r.kind === 'video' || r.kind === 'image';
          const whyNot = !question ? 'no question was given, so no frame was looked at' : (/not read \(([^)]{0,90})/.exec(readings[0] ?? '')?.[1] ?? 'no local vision model read the frames');
          // The two lines Core reads back come first and stay short: only the start of a tool result is kept as evidence.
          const out = [
            // A reading is a SAMPLE of what was actually looked at: this one picture, or a few frames of a video. It never
            // says "the pictures are fine"; Core decides whether everything that needed looking at was covered.
            ...(hasPicture ? [read
              ? `SAMPLED: what the pictures show (${r.kind === 'image' ? path.basename(file) : `${read} frames of ${path.basename(file)}`})`
              : `NOT VERIFIED: what the pictures show (technical check only: ${whyNot}).`] : []),
            `Inspected ${file} (read-only).`, 'Measured by FFprobe/FFmpeg:', ...r.facts.map((f) => `- ${f}`),
            r.problems.length ? 'Problems found:' : 'No technical problem found by these checks.', ...r.problems.map((p) => `- ${p}`),
            ...(read ? ['What the vision model saw (its reading, not a measurement):', ...readings] : hasPicture ? ['Do not report the visual content, its consistency or its suitability as checked.', ...readings] : []),
          ].join('\n');
          return { status: 'succeeded', exitCode: 0, output: out, resultCategory: r.problems.length ? 'media_inspected_with_problems' : 'media_inspected' };
        } catch (err) {
          return { status: 'failed', exitCode: null, output: err instanceof Error ? err.message : String(err), resultCategory: 'media_failed' };
        }
      }
      if (call.name === 'media_produce_video') {
        const scenes = scenesFrom(a.scenes);
        if (!scenes.length) return { status: 'failed', exitCode: null, output: 'No scene with narration was given. Pass scenes as [{ narration, visual }, …].', resultCategory: 'media_no_inputs' };
        const title = String(a.title ?? '').trim() || 'Untitled';
        const target = targetFrom(a);
        const outputDir = narratedOutputDir(title, ctx?.cwd, deps.outputRoot);
        // Website scenes are captured by the same guarded open-web browser the chat uses; it is closed when the video is done, failed or stopped.
        const sessions = new BrowserSessionManager({ browserBin: deps.browserBin ?? (() => resolveHostBrowserBin()), dataDir: deps.dataDir, maxActions: 40 });
        const captureWebPage = deps.captureWebPage ?? (sitesOf(scenes).length ? (url: string, texts: string[], signal?: AbortSignal) => sessions.captureStill('narrated-video', url, { width: 1280, scale: 2, maxHeight: 3600, texts }, signal) : undefined);
        try {
          const r = await produceNarratedVideo({
            title, scenes, style: typeof a.style === 'string' ? a.style : undefined, music: a.music !== false, subtitles: a.subtitles !== false,
            orientation: a.orientation === 'portrait' ? 'portrait' : 'landscape', outputDir, targetSeconds: target, signal: ctx?.signal,
            youtube: { title: typeof a.youtubeTitle === 'string' ? a.youtubeTitle : undefined, description: typeof a.youtubeDescription === 'string' ? a.youtubeDescription : undefined, tags: Array.isArray(a.youtubeTags) ? a.youtubeTags.map(String) : undefined },
          }, { ...deps, captureWebPage, makeGpuRoom: deps.makeGpuRoom ?? (async (needMiB: number) => {
            // The same rule as the image studio: free only models Pandesh itself loaded, never another program's, and nothing
            // while another Pandesh task is using one. The caller decides what to do when the room is still too small.
            const gpu = await (deps.gpuProbe ?? detectGpuFresh)().catch(() => null);
            const mem = gpu ? { freeMiB: gpu.freeVramMb, totalMiB: gpu.totalVramMb } : null;
            const coordinator = getActiveInferenceCoordinator();
            const room = await makeRoomForCreative({
              needMiB, mem, engine: deps.engines ?? ((id: string) => coordinator?.engine(id)),
              otherAttemptsRunning: deps.db ? otherLiveAttemptExists(deps.db, ctx?.attemptId ?? '') : true,
              ownRefs: pandeshModelRefs(), probe: deps.gpuProbe, sleep: deps.sleep,
            });
            return { note: room.note, freeMiB: room.freeMiB };
          }) });
          const ok = r.verified && r.withinTarget !== false;
          return {
            status: r.verified ? 'succeeded' : 'failed', exitCode: r.verified ? 0 : 1, output: renderNarratedVideoResult(r, target),
            resultCategory: ok ? 'media_video_verified' : r.verified ? 'media_video_outside_target' : 'media_video_unverified',
            activity: { kind: 'video', title: `${title} (${r.durationSec.toFixed(0)} s)`, excerpt: r.video },
          };
        } catch (err) {
          return { status: 'failed', exitCode: null, output: err instanceof Error ? err.message : String(err), resultCategory: ctx?.signal?.aborted ? 'cancelled' : 'media_failed' };
        } finally {
          await sessions.stopAll().catch(() => undefined);
        }
      }
      const images = resolveImages(list(a.images));
      if (!images.length) return { status: 'failed', exitCode: null, output: 'No pictures found at the given paths.', resultCategory: 'media_no_inputs' };
      const output = typeof a.output === 'string' && a.output.trim() ? path.resolve(a.output) : defaultVideoOutput(images);
      if (fs.existsSync(output)) return { status: 'failed', exitCode: null, output: `${output} already exists; Pandesh never overwrites a file. Choose another output name.`, resultCategory: 'media_output_exists' };
      try {
        const r = await createPromoVideo({
          undo: { attemptId: ctx?.attemptId, conversationId: ctx?.correlationId },
          images, output, title: typeof a.title === 'string' ? a.title : undefined, brief: typeof a.brief === 'string' ? a.brief : undefined,
          secondsPerImage: Number(a.secondsPerImage) || undefined, captions: Array.isArray(a.captions) ? a.captions.map(String) : a.captions === 'none' ? 'none' : 'auto',
          width: Number(a.width) || undefined, height: Number(a.height) || undefined,
        }, deps);
        return { status: r.verified ? 'succeeded' : 'failed', exitCode: r.verified ? 0 : 1, output: renderVideoResult(r), resultCategory: r.verified ? 'media_video_verified' : 'media_video_unverified' };
      } catch (err) {
        return { status: 'failed', exitCode: null, output: err instanceof Error ? err.message : String(err), resultCategory: 'media_failed' };
      }
    },
  };
}
