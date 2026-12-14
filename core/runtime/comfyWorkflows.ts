/**
 * ComfyUI beyond the one text-to-image graph (owner brief 2026-12-14): image-to-image from a picture, saved workflows
 * with parameters, model discovery by type, output checks, VRAM and failure diagnosis. Pure helpers plus the few HTTP
 * calls ComfyUI's own API offers (/object_info, /upload/image, /free, /queue). Loopback only, never a cloud node.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { comfyUiBaseUrl, comfyUrl, type ImageWorkflowInput } from './comfyUiClient';

type Fetch = typeof fetch;
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;
export type ObjectInfo = Record<string, { input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> }; output_node?: boolean; category?: string; api_node?: boolean }>;

/** The standard image-to-image graph: the picture (already in ComfyUI's input folder) is encoded and re-sampled at `denoise`. */
export function buildImageToImageWorkflow(input: ImageWorkflowInput & { image: string; denoise: number; controlNet?: string; controlStrength?: number }): Workflow {
  const seed = input.seed ?? Math.floor(Math.random() * 2 ** 32);
  const wf: Workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: input.checkpoint } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: input.prompt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: input.negativePrompt ?? 'blurry, low quality, watermark, text' } },
    '10': { class_type: 'LoadImage', inputs: { image: input.image } },
    '11': { class_type: 'ImageScale', inputs: { image: ['10', 0], upscale_method: 'lanczos', width: input.width ?? 1024, height: input.height ?? 1024, crop: 'center' } },
    '12': { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['4', 2] } },
    '13': { class_type: 'RepeatLatentBatch', inputs: { samples: ['12', 0], amount: input.batchSize ?? 1 } },
    '3': { class_type: 'KSampler', inputs: { cfg: input.cfg ?? 7, denoise: input.denoise, latent_image: ['13', 0], model: ['4', 0], negative: ['6', 0], positive: ['5', 0], sampler_name: input.sampler ?? 'euler', scheduler: input.scheduler ?? 'normal', seed, steps: input.steps ?? 20 } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'pandesh' } },
  };
  // The picture's edges (canny) steer the sampler, so the composition holds even when much of the picture changes.
  if (input.controlNet) {
    wf['20'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: input.controlNet } };
    wf['21'] = { class_type: 'Canny', inputs: { image: ['11', 0], low_threshold: 0.4, high_threshold: 0.8 } };
    wf['22'] = { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['5', 0], negative: ['6', 0], control_net: ['20', 0], image: ['21', 0], strength: input.controlStrength ?? 0.6, start_percent: 0, end_percent: 0.8 } };
    wf['3'].inputs.positive = ['22', 0]; wf['3'].inputs.negative = ['22', 1];
  }
  return wf;
}

/** A canny ControlNet for the checkpoint's family (SDXL or SD 1.5), from the installed list; null when none fits. */
export function cannyControlNetFor(checkpoint: string, controlnets: string[]): string | null {
  const sd15 = /(?:^|[^a-z])(?:sd ?1\.?5|v1-5|1\.5)(?:[^a-z]|$)/i.test(checkpoint);
  if (/flux|sd3|z_image|hidream|qwen|ltx|hunyuan/i.test(checkpoint)) return null;
  return controlnets.find((c) => /canny/i.test(c) && (sd15 ? !/xl/i.test(c) : /xl/i.test(c))) ?? null;
}

/** A workflow file in ComfyUI's API format ({id: {class_type, inputs}}); the editor's own format (nodes + links) is refused. */
export function parseApiWorkflow(text: string): Workflow | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return 'the workflow is not valid JSON'; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'the workflow must be a JSON object';
  const o = raw as Record<string, unknown>;
  if (Array.isArray(o.nodes) && Array.isArray(o.links)) return 'this is ComfyUI\'s editor format (nodes and links); open it in ComfyUI and use Workflow > Export (API), then give that file';
  const prompt = (o.prompt && typeof o.prompt === 'object' && !Array.isArray(o.prompt) ? o.prompt : o) as Record<string, unknown>;
  const out: Workflow = {};
  for (const [id, node] of Object.entries(prompt)) {
    if (!node || typeof node !== 'object' || typeof (node as { class_type?: unknown }).class_type !== 'string') return `node ${id} has no class_type: not an API-format workflow`;
    const n = node as { class_type: string; inputs?: unknown; _meta?: unknown };
    out[id] = { class_type: n.class_type, inputs: n.inputs && typeof n.inputs === 'object' ? { ...(n.inputs as Record<string, unknown>) } : {}, ...(n._meta ? { _meta: n._meta } : {}) };
  }
  return Object.keys(out).length ? out : 'the workflow has no nodes';
}

/**
 * Sets "node.input" values ("3.steps": 30, "6.text": "a cat"). A node may also be named by its title ("Positive.text")
 * or class ("KSampler.seed", only when one node has that class). Returns the changes made, or an error.
 */
export function applyWorkflowSettings(wf: Workflow, set: Record<string, unknown>): string[] | string {
  const done: string[] = [];
  // {"3": {"seed": 7}} is "3.seed": 7 (creative run cs3b, 2026-12-14).
  const flat: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(set)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !k.includes('.')) for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) flat[`${k}.${k2}`] = v2;
    else flat[k] = v;
  }
  for (const [key, value] of Object.entries(flat)) {
    const dot = key.lastIndexOf('.');
    if (dot <= 0) return `"${key}": use node.input, e.g. "3.steps" or "KSampler.seed"`;
    const who = key.slice(0, dot); const input = key.slice(dot + 1);
    let ids = wf[who] ? [who] : Object.keys(wf).filter((id) => String(((wf[id]._meta ?? {}) as { title?: unknown }).title ?? '').toLowerCase() === who.toLowerCase());
    if (!ids.length) ids = Object.keys(wf).filter((id) => wf[id].class_type.toLowerCase() === who.toLowerCase());
    if (ids.length !== 1) return ids.length ? `"${who}" matches ${ids.length} nodes (${ids.join(', ')}); use the node id` : `no node "${who}" in the workflow (nodes: ${Object.entries(wf).map(([id, n]) => `${id} ${n.class_type}`).join(', ').slice(0, 400)})`;
    const node = wf[ids[0]];
    if (Array.isArray(node.inputs[input])) return `${ids[0]}.${input} is connected to another node; it cannot be set to a value`;
    if (!(input in node.inputs)) return `${ids[0]} (${node.class_type}) has no input "${input}" (inputs: ${Object.keys(node.inputs).join(', ')})`;
    node.inputs[input] = value;
    done.push(`${ids[0]} ${node.class_type}.${input} = ${JSON.stringify(value).slice(0, 80)}`);
  }
  return done;
}

const CLOUD_NODE = /(?:^|_)api(?:_|$)|\b(?:openai|gemini|kling|runway|luma|stability ?ai|ideogram|recraft|pika|minimax|veo|bfl|flux ?pro|moonvalley|tripo|rodin)\b/i;

/**
 * Checks a workflow against what this ComfyUI really has: every node class installed, no cloud API node, required inputs
 * present, and each choice input (a model file, a sampler) one of the installed options. Exported for tests.
 */
export function validateWorkflow(wf: Workflow, info: ObjectInfo): string[] {
  const problems: string[] = [];
  for (const [id, node] of Object.entries(wf)) {
    const spec = info[node.class_type];
    if (!spec) { problems.push(`node ${id}: ${node.class_type} is not installed in this ComfyUI (a custom node is missing)`); continue; }
    if (spec.api_node || CLOUD_NODE.test(node.class_type) || /api node|partner/i.test(spec.category ?? '')) { problems.push(`node ${id}: ${node.class_type} is a cloud API node; Pandesh keeps generation on this PC`); continue; }
    for (const [name, def] of Object.entries(spec.input?.required ?? {})) {
      if (!(name in node.inputs)) { problems.push(`node ${id} (${node.class_type}) is missing its required input "${name}"`); continue; }
      const v = node.inputs[name];
      if (Array.isArray(v)) { if (!wf[String(v[0])]) problems.push(`node ${id}.${name} links to node ${String(v[0])}, which is not in the workflow`); continue; }
      const options = Array.isArray(def) && Array.isArray(def[0]) ? (def[0] as unknown[]) : null;
      if (options && options.length && typeof v === 'string' && !options.includes(v)) {
        const isModel = /(?:ckpt|lora|vae|unet|clip|control_net|model)_?name|^model$/i.test(name);
        problems.push(isModel ? `node ${id} (${node.class_type}): the model "${v}" is not installed. Installed: ${options.slice(0, 12).join(', ')}${options.length > 12 ? ', …' : ''}` : `node ${id} (${node.class_type}).${name} = "${v}" is not one of ${options.slice(0, 10).join(', ')}`);
      }
    }
  }
  return problems;
}

/** Installed models by kind, as ComfyUI's own loaders list them. */
export function modelsByKind(info: ObjectInfo): Record<string, string[]> {
  const pick = (cls: string, input: string): string[] => {
    const def = info[cls]?.input?.required?.[input];
    return Array.isArray(def) && Array.isArray(def[0]) ? (def[0] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  };
  return {
    checkpoints: pick('CheckpointLoaderSimple', 'ckpt_name'),
    diffusion_models: pick('UNETLoader', 'unet_name'),
    loras: pick('LoraLoader', 'lora_name'),
    vaes: pick('VAELoader', 'vae_name'),
    controlnets: pick('ControlNetLoader', 'control_net_name'),
    upscale_models: pick('UpscaleModelLoader', 'model_name'),
    clip_vision: pick('CLIPVisionLoader', 'clip_name'),
  };
}

async function getJson(base: string, p: string, fetchFn: Fetch, timeoutMs = 20_000): Promise<unknown> {
  const r = await fetchFn(comfyUrl(p, base), { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`ComfyUI ${p} answered ${r.status}`);
  return r.json();
}

export async function comfyObjectInfo(baseUrl?: string, fetchFn: Fetch = fetch): Promise<ObjectInfo> {
  return await getJson(comfyUiBaseUrl(baseUrl), '/object_info', fetchFn, 60_000) as ObjectInfo;
}

/** Puts a local picture into ComfyUI's input folder; returns the name LoadImage uses. */
export async function uploadComfyImage(file: string, baseUrl?: string, fetchFn: Fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append('image', new Blob([fs.readFileSync(file)]), `pandesh-${Date.now().toString(36)}-${path.basename(file).replace(/[^\w.-]+/g, '_')}`);
  form.append('overwrite', 'true');
  const r = await fetchFn(comfyUrl('/upload/image', comfyUiBaseUrl(baseUrl)), { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`ComfyUI did not take the picture (${r.status})`);
  const body = await r.json() as { name?: string; subfolder?: string };
  if (!body.name) throw new Error('ComfyUI did not name the uploaded picture');
  return body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
}

/** Whether ComfyUI has nothing running or waiting. */
export async function comfyQueueEmpty(baseUrl?: string, fetchFn: Fetch = fetch): Promise<boolean> {
  const q = await getJson(comfyUiBaseUrl(baseUrl), '/queue', fetchFn) as { queue_running?: unknown[]; queue_pending?: unknown[] };
  return !(q.queue_running?.length) && !(q.queue_pending?.length);
}

/** After Pandesh's own job, with the queue empty: ComfyUI unloads its models so the GPU is free for the chat model again. */
export async function freeComfyMemory(baseUrl?: string, fetchFn: Fetch = fetch): Promise<boolean> {
  try {
    if (!(await comfyQueueEmpty(baseUrl, fetchFn))) return false;
    const r = await fetchFn(comfyUrl('/free', comfyUiBaseUrl(baseUrl)), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(15_000) });
    return r.ok;
  } catch { return false; }
}

/** Free and total GPU memory (MiB) from nvidia-smi, or null where there is none. */
export function gpuMemory(run: typeof spawnSync = spawnSync): { freeMiB: number; totalMiB: number } | null {
  try {
    const r = run('nvidia-smi', ['--query-gpu=memory.free,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
    const [free, total] = String(r.stdout ?? '').split('\n')[0].split(',').map((x) => Number(x.trim()));
    return Number.isFinite(free) && Number.isFinite(total) && total > 0 ? { freeMiB: free, totalMiB: total } : null;
  } catch { return null; }
}

/** Rough VRAM a checkpoint family needs at a size (SDXL-class ~7 GB at 1024², SD1.5-class ~4 GB). */
export function neededMiB(checkpoint: string, width: number, height: number): number {
  const base = /(?:^|[^a-z])(?:sd ?1\.?5|v1-5|1\.5)(?:[^a-z]|$)|realistic ?vision|dreamshaper_8|deliberate/i.test(checkpoint) ? 3500 : /flux|sd3|z_image|hidream|qwen/i.test(checkpoint) ? 12000 : 6500;
  return Math.round(base * Math.max(0.6, (width * height) / (1024 * 1024)));
}

/** ComfyUI's own failure text for a job, read from its history record, with a plain diagnosis. Exported for tests. */
export function diagnoseComfyFailure(record: { status?: { messages?: unknown[][] } } | undefined): { message: string; kind: 'out_of_memory' | 'missing_model' | 'missing_node' | 'other' } {
  const err = (record?.status?.messages ?? []).find((m) => Array.isArray(m) && m[0] === 'execution_error')?.[1] as { exception_message?: string; exception_type?: string; node_type?: string } | undefined;
  const text = `${err?.exception_type ?? ''} ${err?.exception_message ?? ''}`.trim();
  if (/out of memory|OutOfMemory|CUDA error: out of memory|allocat/i.test(text)) return { kind: 'out_of_memory', message: `the GPU ran out of memory in ${err?.node_type ?? 'a node'}` };
  if (/not found|No such file|does not exist|value not in list/i.test(text) && /ckpt|lora|vae|model|safetensors/i.test(text)) return { kind: 'missing_model', message: `a model file is missing: ${text.slice(0, 300)}` };
  if (/not found|unknown node|class_type/i.test(text)) return { kind: 'missing_node', message: text.slice(0, 300) };
  return { kind: 'other', message: text ? `${err?.node_type ?? 'a node'} failed: ${text.slice(0, 300)}` : 'ComfyUI reported an error for this job' };
}

/** Width and height from a PNG header, or null when the bytes are not a PNG. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** What a set of outputs shows on a plain technical check: each file exists, is the size asked for, and is not tiny (blank). */
export function checkImageOutputs(files: string[], want: { width?: number; height?: number; count?: number }): Array<{ name: string; ok: boolean; detail?: string }> {
  const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
  if (want.count !== undefined) checks.push({ name: `${want.count} picture(s) made`, ok: files.length === want.count, detail: `${files.length} made` });
  for (const f of files) {
    if (!fs.existsSync(f)) { checks.push({ name: `${path.basename(f)} is on disk`, ok: false }); continue; }
    const bytes = fs.readFileSync(f);
    const size = pngSize(bytes);
    const sizeOk = !size || want.width === undefined || (size.width === want.width && size.height === want.height);
    // A flat picture compresses to almost nothing: a 1024x1024 PNG under ~12 KB is blank or nearly so.
    const px = size ? size.width * size.height : 0;
    const notBlank = !size || bytes.length > Math.max(6_000, px / 90);
    checks.push({ name: `${path.basename(f)} is ${want.width ? `${want.width}x${want.height} and ` : ''}not blank`, ok: sizeOk && notBlank, detail: `${size ? `${size.width}x${size.height}, ` : ''}${bytes.length} bytes` });
  }
  return checks;
}
