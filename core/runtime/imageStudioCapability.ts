import * as fs from 'node:fs';
import * as path from 'node:path';
import { believedNow, commitFile, commitUnderFreeName, diskState, numbered, undoOf } from './fileCommit';
import * as crypto from 'node:crypto';
import type { CoreDatabase } from '../db/connection';
import { getArtifact, registerArtifact } from '../domain/artifacts';
import { newId } from '../domain/ids';
import { getWorkshop, workshopFocus } from '../domain/workshops';
import { sanitizeWorkshopMeta, workshopMetaOf } from '../shared/workshop/model';
import type { ArtifactRecord } from '../shared/wireTypes';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import {
  ComfyUiError,
  buildTextToImageWorkflow,
  cancelComfyQueueItem,
  comfyUiBaseUrl,
  fetchComfyImage,
  listComfyCheckpoints,
  readComfyJob,
  submitComfyWorkflow,
  waitForComfyJob,
} from './comfyUiClient';
import { applyWorkflowSettings, buildImageToImageWorkflow, cannyControlNetFor, pngSize, checkImageOutputs, comfyObjectInfo, diagnoseComfyFailure, freeComfyMemory, modelsByKind, neededMiB, parseApiWorkflow, uploadComfyImage, validateWorkflow, type ObjectInfo } from './comfyWorkflows';

const DEFAULT_BASE_URL = 'http://127.0.0.1:8989';
const MAX_PROMPT_CHARS = 4_000;
const MAX_PROVIDER_MESSAGE_CHARS = 500;
const GENERATION_TIMEOUT_MS = 12 * 60_000;

import { ensureFailureText, ensureLocalService } from './ensureLocalService';
import { gatewayModeEnabled } from './inference/gatewayConfig';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { otherLiveAttemptExists } from './inference/engineHandover';
import { makeRoomForCreative } from './inference/creativeGpuRoom';
import type { EngineAdapter } from './inference/engineAdapters';
import { detectGpuFresh } from './hardwareCapacity';
import { pandeshModelRefs } from './modelAwareness';
import type { ImageInspector } from './localVisionInspector';
import { pickCheckpoint, wakeComfyUi } from './narratedVideo';
import { openFolder } from './pictures/newPicture';
import { pictureName } from '../shared/pictureWishes';
import { resolveSaveFolder, type UserFolderName } from '../platform/userFolders';
import { lastAsked, refuseRedraw, saveCopies, settleNewPicture } from './pictures/newPicture';

export interface ImageStudioCapabilityOptions {
  db: CoreDatabase;
  studioRoot: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Where Pandesh writes the images ComfyUI produced for it. */
  outputDir?: string;
  /** The ComfyUI endpoint, when it is not the default loopback one. */
  comfyUrl?: string;
  /** A local vision model's look at a generated picture (quality check against the request); optional. */
  inspectImage?: (input: { path: string; question: string; kind?: 'screenshot' | 'generated' | 'render' | 'document' | 'video_frame' | 'image' }) => Promise<{ ok: true; text: string; model?: string } | { ok: false; reason: string }>;
  /** Build 288: start a registered service (project-ports) whose label/folder matches, when it is down. */
  /** Test seams (DR-1): the async GPU probe, the engines Pandesh may unload from, the busy check and the settle sleep. */
  gpuProbe?: () => Promise<{ name: string; totalVramMb: number; freeVramMb: number } | null>;
  engines?: (id: string) => EngineAdapter | undefined;
  otherAttemptsRunning?: (attemptId: string | undefined) => boolean;
  sleep?: (ms: number) => Promise<void>;
  services?: { find: (match: RegExp) => Promise<{ id: string; label: string } | null>; start: (id: string) => Promise<{ started: boolean; reason?: string }> };
  /** The person's own folders. With no folder open, a picture goes to their Pictures (or where they said, inside these). */
  personFolders?: () => Partial<Record<UserFolderName, string>>;
  /** Test seam: starts the installed ComfyUI. */
  wakeComfy?: typeof wakeComfyUi;
}

interface StudioGenerateResponse {
  status?: string;
  message?: string;
  images?: Array<{ path?: string; seed?: number; prompt?: string; ts?: string }>;
  enhanced_prompt?: string;
  used_checkpoint?: string;
}

function failure(output: string, category: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output, resultCategory: category };
}

function boundedProviderMessage(value: unknown, fallback: string): string {
  const compact = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!compact) return fallback;
  return compact.length > MAX_PROVIDER_MESSAGE_CHARS
    ? `${compact.slice(0, MAX_PROVIDER_MESSAGE_CHARS)}…`
    : compact;
}

function numberArg(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' ? value : fallback;
  if (!Number.isFinite(number) || number < min || number > max) throw new Error(`value must be between ${min} and ${max}`);
  return number;
}

/** One serial, governed bridge to the existing local Studio. Core owns the
 * durable invocation/approval identity; serial execution makes Studio's
 * otherwise-global progress/interrupt endpoint attributable to that one job. */
/** One job Pandesh submitted to ComfyUI, as it is remembered on disk. */
interface ComfyJobRecord {
  promptId: string;
  prompt: string;
  checkpoint: string;
  seed: number;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  startedAt: string;
  conversationId: string | null;
  artifactId: string | null;
}

/**
 * The durable ledger of ComfyUI jobs.
 *
 * The prompt id is the job's identity, and it survives a Core restart: a new
 * Core can keep asking ComfyUI for the same job and still get the picture
 * that was already computed. Without this, a generation that finished while
 * the Core was down was simply lost.
 */
function readJobLedger(file: string): Record<string, ComfyJobRecord> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { jobs?: Record<string, ComfyJobRecord> };
    return parsed.jobs ?? {};
  } catch {
    return {};
  }
}

function writeJobLedger(file: string, jobs: Record<string, ComfyJobRecord>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, jobs }, null, 2), 'utf8');
    fs.renameSync(temp, file);
  } catch {
    // The generation still happened; only the resume record is lost.
  }
}

export function createImageStudioCapabilityAdapter(options: ImageStudioCapabilityOptions): GovernedCapabilityAdapter {
  const baseUrl = new URL(options.baseUrl ?? DEFAULT_BASE_URL);
  if (baseUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(baseUrl.hostname)) {
    throw new Error('Image Studio endpoint must be loopback HTTP');
  }
  const studioRoot = path.resolve(options.studioRoot);
  const outputRoot = path.resolve(studioRoot, 'output');
  const fetcher = options.fetchImpl ?? fetch;
  let running = false;

  // ---- Direct ComfyUI ----------------------------------------------------
  // Pandesh drives ComfyUI itself, so the prompt id belongs to Pandesh and a
  // finished generation survives a Core restart. The Studio app stays the
  // path for video (LTX) and for the Studio's own gallery.
  const comfyOutputDir = path.resolve(options.outputDir ?? path.join(studioRoot, 'output', 'pandesh'));
  const jobLedgerFile = path.join(comfyOutputDir, 'jobs.json');
  const comfyBase = (() => {
    try { return comfyUiBaseUrl(options.comfyUrl); } catch { return null; }
  })();

  async function comfyCheckpoints(): Promise<string[]> {
    if (!comfyBase) return [];
    return listComfyCheckpoints({ baseUrl: comfyBase });
  }

  /** Registers the rendered image as a durable Core artifact. */
  function registerComfyArtifact(params: {
    bytes: Buffer;
    promptId: string;
    index: number;
    title: string;
    prompt: string;
    checkpoint: string;
    seed: number;
    width: number;
    height: number;
    steps: number;
    cfg: number;
    conversationId: string | null;
    attemptId: string | null;
  }): string {
    // The prompt id comes from ComfyUI's HTTP response. Keep it a file-name
    // component so even a compromised local service cannot escape this folder.
    const safePromptId = String(params.promptId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'job';
    const fileName = `pandesh-${safePromptId}-${params.index}.png`;
    const absolutePath = path.join(comfyOutputDir, fileName);
    fs.mkdirSync(comfyOutputDir, { recursive: true });
    fs.writeFileSync(absolutePath, params.bytes);
    const artifact = registerArtifact(options.db, {
      conversationId: params.conversationId,
      attemptId: params.attemptId,
      kind: 'image',
      title: params.title.slice(0, 120),
      mimeType: 'image/png',
      absolutePath,
      source: 'comfyui-direct',
      metadata: {
        prompt: params.prompt,
        checkpoint: params.checkpoint,
        seed: params.seed,
        width: params.width,
        height: params.height,
        steps: params.steps,
        cfg: params.cfg,
        promptId: params.promptId,
      },
      actor: 'core:comfyui',
      clientId: null,
    });
    return artifact.id;
  }

  /** Collects a finished job's images into artifacts. */
  async function collectComfyJob(job: ComfyJobRecord, outputs: Array<{ filename: string; subfolder: string; type: string }>, attemptId: string | null): Promise<string[]> {
    const artifactIds: string[] = [];
    let index = 0;
    for (const output of outputs) {
      const bytes = await fetchComfyImage(output, { baseUrl: comfyBase ?? undefined });
      artifactIds.push(registerComfyArtifact({
        bytes,
        promptId: job.promptId,
        index: index += 1,
        title: job.prompt,
        prompt: job.prompt,
        checkpoint: job.checkpoint,
        seed: job.seed,
        width: job.width,
        height: job.height,
        steps: job.steps,
        cfg: job.cfg,
        conversationId: job.conversationId,
        attemptId,
      }));
    }
    return artifactIds;
  }

  /** ComfyUI is answering, or Pandesh started the service the owner registered and waited for it (Build 288). */
  async function comfyReady(): Promise<string | null> {
    if (!comfyBase) return 'the ComfyUI endpoint is not configured as loopback HTTP';
    if (options.services) {
      const svc = options.services;
      const r = await ensureLocalService('comfyui', { healthy: async () => { try { await comfyCheckpoints(); return true; } catch { return false; } }, find: () => svc.find(/comfy|image ?studio/i), start: (id) => svc.start(id) });
      // Not registered, or its start command did not work: the copy installed here is started, as an edit of a picture and a narrated video do.
      if (!r.ok) {
        if (gatewayModeEnabled()) return ensureFailureText('ComfyUI', r);
        const woken = await (options.wakeComfy ?? wakeComfyUi)();
        if (!woken.ready) return r.step === 'not_registered' && woken.started ? `${woken.detail}. Nothing was generated.` : ensureFailureText('ComfyUI', r);
        if (woken.started) comfyStartedNote = 'ComfyUI was not running; Pandesh started the copy installed on this PC and waited until it answered.';
      } else if (r.started) comfyStartedNote = 'ComfyUI was not running; Pandesh started it (the service registered in Software & Services) and waited until it answered.';
    }
    try { await comfyCheckpoints(); return null; } catch (error) { return boundedProviderMessage(error instanceof Error ? error.message : String(error), 'ComfyUI is not reachable'); }
  }
  let comfyStartedNote = '';
  let lastStartedNote = '';
  /** The "Pandesh started ComfyUI" note goes into the next result that reports, once. */
  const takeStartedNote = () => { lastStartedNote = comfyStartedNote; comfyStartedNote = ''; return Boolean(lastStartedNote); };

  /** A folder inside the selected folder for this job's files ("saveTo"), or null when none was asked for. */
  function targetFolder(args: Record<string, unknown>, ctx: ToolExecutionContext): string | { error: string } | null {
    // A file name without saveTo is a file in the selected folder ("comfy-s1/cabin-summer.png" carries its subfolder): creative
    // run cs2d 2026-12-14 named the picture but gave no saveTo, so it stayed in Pandesh's profile and the copy was refused.
    const named = typeof args.name === 'string' ? args.name.trim() : '';
    const sub = named ? path.dirname(named.replace(/\\/g, '/')) : '.';
    const raw = typeof args.saveTo === 'string' && args.saveTo.trim() ? args.saveTo.trim() : named && ctx.cwd ? sub : '';
    const open = openFolder(ctx.cwd, path.dirname(comfyOutputDir)); const own = options.personFolders?.() ?? {};
    const inOwn = (p: string) => Object.values(own).some((f) => Boolean(f) && (p.toLowerCase() === path.resolve(f!).toLowerCase() || p.toLowerCase().startsWith(path.resolve(f!).toLowerCase() + path.sep)));
    // A chat without a folder runs in Core's own place, which was C:\Windows\System32: two finished pictures could not be saved there (2 January 2027).
    if (!open && own.Pictures) {
      const said = raw && raw !== '.' ? resolveSaveFolder(raw, own) : own.Pictures; const full = path.resolve(own.Pictures, said);
      return inOwn(full) ? full : { error: `saveTo ${full} is not one of the user's own folders. With no folder open, use Pictures, Downloads, Documents or Desktop, or a folder inside one of them` };
    }
    if (!raw) return null;
    if (!ctx.cwd) return { error: 'saveTo needs a selected folder; select one first' };
    const named2 = resolveSaveFolder(raw, own, undefined, open);
    if (path.isAbsolute(named2) && inOwn(path.resolve(named2))) return path.resolve(named2);
    const root = path.resolve(ctx.cwd); const full = path.resolve(root, raw);
    if (full !== root && !full.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return { error: `saveTo ${full} is outside the selected folder ${root}` };
    return full;
  }

  /** A picture to start from: an image artifact id, or a picture file in the selected folder or among Pandesh's generated images. */
  function referencePicture(value: unknown, ctx: ToolExecutionContext): string | { error: string } | null {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) { const shown = imageOnScreen(ctx.correlationId ?? null); return shown ? getArtifact(options.db, shown.artifactId).absolutePath : null; }
    if (/^(?:art|artifact)_|^[0-9a-f-]{20,}$/i.test(raw) && !/[\\/]/.test(raw)) {
      try { const row = getArtifact(options.db, raw); if (row.kind !== 'image') return { error: `${raw} is not an image` }; return row.absolutePath; } catch { return { error: `no image artifact ${raw}` }; }
    }
    const full = path.resolve(ctx.cwd ?? comfyOutputDir, raw);
    const roots = [ctx.cwd, comfyOutputDir].filter((r): r is string => Boolean(r)).map((r) => path.resolve(r).toLowerCase());
    if (!roots.some((r) => full.toLowerCase() === r || full.toLowerCase().startsWith(r + path.sep))) return { error: `${full} is outside the selected folder and Pandesh's generated images` };
    if (!fs.existsSync(full)) return { error: `${full} does not exist` };
    return full;
  }

  interface ComfyRun { workflow: Record<string, unknown>; job: ComfyJobRecord; want: { width?: number; height?: number; count?: number }; folder: string | null; baseName: string }

  /**
   * One ComfyUI job, start to checked files: VRAM looked at first, the prompt id kept on disk, a failure diagnosed from
   * ComfyUI's own record, outputs recorded as artifacts and copied into the folder asked for, each file checked, and
   * ComfyUI's models unloaded afterwards when nothing else is queued (the GPU goes back to the chat model).
   */
  /** The exact graph of the last ComfyUI job in each conversation, for comfyui_save_workflow. */
  const lastWorkflow = new Map<string, { workflow: Record<string, unknown>; title: string }>();

  /**
   * Writes the graph that really ran (creative run cs12 2026-12-14: asked to "save the workflow you used", the model wrote
   * an invented editor-format file by hand, which comfyui_run_workflow then refused, so the replay never used it).
   */
  async function runComfySaveWorkflow(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const last = lastWorkflow.get(ctx.correlationId ?? 'default');
    if (!last) return failure('no ComfyUI picture was made in this conversation yet: make one first (comfyui_generate_image), then save its workflow', 'comfyui_no_workflow');
    const raw = typeof call.arguments?.path === 'string' ? call.arguments.path.trim() : '';
    if (!raw || !ctx.cwd) return failure('give the .json file to write, in the selected folder (path)', 'invalid_arguments');
    const file = path.resolve(ctx.cwd, raw.replace(/(?:\.json)?$/i, '.json'));
    if (!file.toLowerCase().startsWith(path.resolve(ctx.cwd).toLowerCase() + path.sep)) return failure(`${file} is outside the selected folder`, 'invalid_arguments');
    // What is there is replaced only when the person asked for that; its old version is kept for Undo.
    const undo = undoOf(ctx); const there = diskState(file);
    const replace = there.kind !== 'absent' && call.arguments?.overwrite === true;
    const saved = commitFile({ path: file, content: { text: JSON.stringify(last.workflow, null, 2) }, within: ctx.cwd, undo, ...(replace ? { believed: believedNow(there), intent: 'replace' as const, order: { by: 'approval' as const } } : { believed: 'absent' as const, intent: 'create' as const }) });
    if (!saved.ok) return failure(saved.code === 'exists' ? `${path.basename(file)} is already there and was left as it is; choose another name, or pass overwrite: true if the user asked to replace it` : saved.message, saved.code === 'exists' ? 'comfyui_workflow_exists' : 'comfyui_workflow_failed');
    const nodes = Object.entries(last.workflow as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>);
    const keys = nodes.flatMap(([id, n]) => Object.entries(n.inputs ?? {}).filter(([k, v]) => !Array.isArray(v) && /^(?:text|seed|steps|cfg|width|height|denoise|ckpt_name|batch_size|image)$/.test(k)).map(([k]) => `${id}.${k} (${n.class_type})`));
    return { status: 'succeeded', exitCode: 0, resultCategory: 'comfyui_workflow_saved', output: `Saved the exact ComfyUI workflow of the last picture ("${last.title.slice(0, 80)}") as ${file} (API format, ${nodes.length} nodes).\nFile: ${file}\nReplay it with comfyui_run_workflow {workflow: "${path.relative(ctx.cwd, file).replace(/\\\\/g, '/')}", set: {...}}; values you can set: ${keys.join(', ')}.` };
  }

  async function executeComfy(r: ComfyRun, ctx: ToolExecutionContext): Promise<{ ok: true; artifactIds: string[]; files: string[]; checks: Array<{ name: string; ok: boolean; detail?: string }>; vram: string } | { ok: false; message: string; category: string; kind?: string }> {
    const mem = await readGpuMemory();
    const need = neededMiB(r.job.checkpoint, r.job.width, r.job.height);
    const room = await makeRoomForComfy(need, mem, ctx);
    const vram = `${mem ? `GPU memory before: ${mem.freeMiB} MiB free of ${mem.totalMiB} (this job needs about ${need})` : 'GPU memory not measured'}${room ? `. ${room}` : ''}`;
    let promptId: string;
    try { promptId = await submitComfyWorkflow(r.workflow, { baseUrl: comfyBase! }); } catch (error) {
      if (error instanceof ComfyUiError) return { ok: false, message: error.message, category: `comfyui_${error.reason}` };
      return { ok: false, message: error instanceof Error ? error.message : String(error), category: 'comfyui_submit_failed' };
    }
    const job = { ...r.job, promptId };
    const ledger = readJobLedger(jobLedgerFile); ledger[promptId] = job; writeJobLedger(jobLedgerFile, ledger);
    let state;
    try { state = await waitForComfyJob(promptId, { baseUrl: comfyBase!, signal: ctx.signal, timeoutMs: GENERATION_TIMEOUT_MS }); } catch (error) {
      if (error instanceof ComfyUiError) return { ok: false, message: `${error.message} (ComfyUI prompt id ${promptId}; comfyui_resume_jobs collects it if it finishes later)`, category: `comfyui_${error.reason}` };
      return { ok: false, message: error instanceof Error ? error.message : String(error), category: 'comfyui_failed' };
    }
    if (state.state === 'failed') {
      const d = diagnoseComfyFailure(state.raw);
      const l = readJobLedger(jobLedgerFile); delete l[promptId]; writeJobLedger(jobLedgerFile, l);
      return { ok: false, message: `${d.message}. ${vram}.`, category: `comfyui_${d.kind}`, kind: d.kind };
    }
    if (state.outputs.length === 0) return { ok: false, message: `ComfyUI job ${promptId} finished without an output`, category: 'comfyui_no_output' };
    const artifactIds: string[] = []; const files: string[] = [];
    let index = 0;
    for (const output of state.outputs) {
      index += 1;
      const bytes = await fetchComfyImage(output, { baseUrl: comfyBase! });
      const ext = (path.extname(output.filename) || '.png').toLowerCase();
      let saved: string;
      if (ext === '.png') {
        const id = registerComfyArtifact({ bytes, promptId, index, title: job.prompt, prompt: job.prompt, checkpoint: job.checkpoint, seed: job.seed, width: job.width, height: job.height, steps: job.steps, cfg: job.cfg, conversationId: job.conversationId, attemptId: ctx.attemptId ?? null });
        artifactIds.push(id); saved = getArtifact(options.db, id).absolutePath;
      } else {
        fs.mkdirSync(comfyOutputDir, { recursive: true });
        saved = path.join(comfyOutputDir, `pandesh-${promptId.replace(/[^\w-]/g, '_').slice(0, 60)}-${index}${ext}`);
        fs.writeFileSync(saved, bytes);
        const mime = ext === '.mp4' ? 'video/mp4' : ext === '.webm' ? 'video/webm' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : 'application/octet-stream';
        try { artifactIds.push(registerArtifact(options.db, { conversationId: job.conversationId, attemptId: ctx.attemptId ?? null, kind: mime.startsWith('video/') ? 'video' : 'image', title: job.prompt.slice(0, 120), mimeType: mime, absolutePath: saved, source: 'comfyui-direct', metadata: { promptId } } as never).id); } catch { /* the file stays */ }
      }
      if (r.folder) {
        const copy = commitUnderFreeName(numbered(path.join(r.folder, `${r.baseName}${state.outputs.length > 1 ? `-${index}` : ''}${ext}`)), { content: { file: saved }, undo: undoOf(ctx) });
        if (!copy.ok) return { ok: false, message: `the picture was made (${saved}) but not saved in ${r.folder}: ${copy.message}`, category: 'comfyui_save_failed' };
        files.push(copy.path);
      } else files.push(saved);
    }
    const l2 = readJobLedger(jobLedgerFile); if (l2[promptId]) { l2[promptId].artifactId = artifactIds[0] ?? 'collected'; writeJobLedger(jobLedgerFile, l2); }
    lastWorkflow.set(ctx.correlationId ?? 'default', { workflow: JSON.parse(JSON.stringify(r.workflow)) as Record<string, unknown>, title: job.prompt });
    const checks = checkImageOutputs(files.filter((f) => f.toLowerCase().endsWith('.png')), r.want);
    for (const f of files.filter((x) => !x.toLowerCase().endsWith('.png'))) checks.push({ name: `${path.basename(f)} is on disk`, ok: fs.existsSync(f) && fs.statSync(f).size > 1000, detail: fs.existsSync(f) ? `${fs.statSync(f).size} bytes` : 'missing' });
    const freed = await freeComfyMemory(comfyBase!);
    return { ok: true, artifactIds, files, checks, vram: `${vram}${freed ? '; ComfyUI unloaded its models afterwards' : ''}` };
  }

  function comfyResult(category: string, lines: string[], r: { artifactIds: string[]; files: string[]; checks: Array<{ name: string; ok: boolean; detail?: string }>; vram: string }, normalized: Record<string, unknown>, title: string): ToolExecutionResult {
    const bad = r.checks.filter((c) => !c.ok);
    return {
      status: 'succeeded', exitCode: 0, resultCategory: category,
      output: [...(takeStartedNote() ? [lastStartedNote] : []), ...lines, ...r.files.map((f) => `File: ${f}`), ...r.checks.map((c) => `${c.ok ? 'OK' : 'NOT AS ASKED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`), r.vram, `artifactIds: ${r.artifactIds.join(', ')}`,
        ...(r.checks.some((c) => /local vision model/.test(c.name)) ? [] : ['NOT VERIFIED: what the pictures show (technical check only: size and not blank); look at them with media_inspect before saying they match the request.']), ...(bad.length ? [`${bad.length} check(s) did not pass: say so plainly.`] : [])].join('\n'),
      normalizedArguments: normalized,
      activity: { kind: 'image', title: title.slice(0, 120), artifactIds: r.artifactIds },
      verification: { ok: true, coversObjective: bad.length ? false : r.checks.some((c) => /local vision model/.test(c.name)) ? true : undefined, checks: r.checks, ...(bad.length ? { detail: `COMFYUI, NOT AS ASKED: ${bad.map((c) => c.name).join('; ')}` } : {}) } as never,
    };
  }

  /** The local vision model's YES/NO on whether the picture shows the request, with its one-sentence reason; null when it cannot look. */
  async function lookAt(file: string | undefined, prompt: string): Promise<{ matches: boolean; text: string } | null> {
    if (!options.inspectImage || !file || !fs.existsSync(file) || !/\.(?:png|jpe?g|webp)$/i.test(file)) return null;
    try {
      const r = await options.inspectImage({ kind: 'generated', path: file, question: `This is a generated picture, not a screenshot. Does it clearly show this: "${prompt.slice(0, 400)}"? Answer YES or NO first, then one short sentence describing what the picture actually shows (season, light, main objects).` });
      if (!r.ok) return null;
      const t = r.text.replace(/\s+/g, ' ').trim();
      return { matches: /^\W*yes\b/i.test(t), text: `${r.model ? `[${r.model}] ` : ""}${t}` };
    } catch { return null; }
  }

  async function runComfyGenerate(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const prompt = typeof args.prompt === 'string' ? args.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!prompt || prompt.length > MAX_PROMPT_CHARS) return failure('prompt must be 1-4000 characters', 'invalid_arguments');
    const notReady = await comfyReady();
    if (notReady) return failure(notReady, 'comfyui_unavailable');
    const checkpoints = await comfyCheckpoints();
    if (checkpoints.length === 0) return failure('ComfyUI reports no checkpoints; install one before generating', 'comfyui_no_checkpoints');
    const requested = typeof args.checkpoint === 'string' ? args.checkpoint.trim() : '';
    // The checkpoint must be one ComfyUI actually has. A model-invented name would fail deep inside the graph.
    const plain = (n: string) => n.toLowerCase().replace(/\.(?:safetensors|ckpt|gguf)$/, ''); const named = checkpoints.find((c) => plain(c) === plain(requested));
    // Only a name that the person gave has to be that one; the model writes one from memory and the picture failed for it (2 January 2027).
    const byPerson = Boolean(requested) && lastAsked(options.db, ctx.correlationId).toLowerCase().includes(plain(requested));
    if (requested && !named && byPerson) return failure(`${takeStartedNote() ? `${lastStartedNote} ` : ''}ComfyUI has no checkpoint named "${requested}". Installed: ${checkpoints.join(', ')}. Pick one of those (nothing is downloaded).`, 'comfyui_unknown_checkpoint');
    const checkpoint = (requested && named) || (pickCheckpoint(checkpoints) ?? checkpoints[0]);
    let width: number; let height: number; let steps: number; let cfg: number; let seed: number; let count: number; let denoise: number;
    try {
      width = Math.round(numberArg(args.width, 1024, 256, 2048) / 8) * 8;
      height = Math.round(numberArg(args.height, 1024, 256, 2048) / 8) * 8;
      steps = numberArg(args.steps, 20, 1, 100);
      cfg = numberArg(args.cfg, 7, 1, 30);
      seed = numberArg(args.seed, Math.floor(Math.random() * 2 ** 32), 0, 2 ** 32 - 1);
      count = Math.round(numberArg(args.count, 1, 1, 4));
      denoise = numberArg(args.denoise, 0.55, 0.05, 1);
    } catch (error) { return failure(error instanceof Error ? error.message : String(error), 'invalid_arguments'); }
    const negativePrompt = typeof args.negativePrompt === 'string' && args.negativePrompt.trim() ? args.negativePrompt.replace(/\s+/g, ' ').trim().slice(0, 1500) : undefined;
    const folder = targetFolder(args, ctx);
    if (folder && typeof folder === 'object') return failure(folder.error, 'invalid_arguments');
    const ref = args.reference !== undefined || args.referenceArtifactId !== undefined ? referencePicture(args.reference ?? args.referenceArtifactId, ctx) : null;
    if (ref && typeof ref === 'object') return failure(ref.error, 'invalid_arguments');
    const redraw = await redrawRefusal(ref as string | null, ctx);
    if (redraw) return failure(redraw, 'picture_refused');
    let workflow: Record<string, unknown>;
    let controlNote = '';
    if (ref) {
      let uploaded: string;
      try { uploaded = await uploadComfyImage(ref, comfyBase!); } catch (error) { return failure(error instanceof Error ? error.message : String(error), 'comfyui_upload_failed'); }
      // A change keeps the picture's size unless another was asked for (creative run cs2c 2026-12-14: 768x768 came back 1024x1024).
      if (args.width === undefined && args.height === undefined) { try { const sz = pngSize(fs.readFileSync(ref)); if (sz) { width = Math.round(Math.min(2048, sz.width) / 8) * 8; height = Math.round(Math.min(2048, sz.height) / 8) * 8; } } catch { /* default size */ } }
      // "Keep the composition": the picture's edges hold it through a canny ControlNet when one fits the checkpoint.
      let controlNet: string | null = null;
      if (args.keepComposition !== false) { try { controlNet = cannyControlNetFor(checkpoint, modelsByKind(await comfyObjectInfo(comfyBase!)).controlnets); } catch { controlNet = null; } }
      if (controlNet) controlNote = `The composition is held by the ControlNet ${controlNet} (the picture's edges).`;
      workflow = buildImageToImageWorkflow({ prompt, negativePrompt, checkpoint, width, height, steps, cfg, seed, batchSize: count, image: uploaded, denoise, ...(controlNet ? { controlNet } : {}) });
    } else {
      workflow = buildTextToImageWorkflow({ prompt, negativePrompt, checkpoint, width, height, steps, cfg, seed, batchSize: count });
    }
    const conversationExists = ctx.correlationId ? options.db.get('SELECT id FROM conversations WHERE id = ?', [ctx.correlationId]) : undefined;
    const job: ComfyJobRecord = { promptId: '', prompt, checkpoint, seed, width, height, steps, cfg, startedAt: new Date().toISOString(), conversationId: conversationExists ? (ctx.correlationId ?? null) : null, artifactId: null };
    const baseName = typeof args.name === 'string' && args.name.trim() ? path.basename(args.name.trim().replace(/\\/g, '/')).replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) : folder && !openFolder(ctx.cwd, path.dirname(comfyOutputDir)) ? pictureName(prompt).replace(/\.[a-z]+$/i, '') : 'image';
    let r = await executeComfy({ workflow, job, want: { width, height, count }, folder: folder as string | null, baseName }, ctx);
    let retried = '';
    let look: { matches: boolean; text: string } | null = r.ok ? await lookAt(r.files[0], prompt) : null;
    // An image-to-image change the picture does not show (creative run cs2 2026-12-14: "make it summer" at denoise 0.5 came
    // back still snowy and the turn read DONE): one more try with more of the picture allowed to change.
    if (r.ok && ref && look && !look.matches && denoise < 0.85) {
      const d2 = Math.min(0.85, Math.round((denoise + 0.25) * 100) / 100);
      for (const f of r.files) { try { fs.rmSync(f); } catch { /* replaced below */ } }
      const wf2 = JSON.parse(JSON.stringify(workflow)) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
      for (const n of Object.values(wf2)) if (n.class_type === 'KSampler') n.inputs.denoise = d2;
      retried = `The local vision model said the first result did not show the change (${look.text.slice(0, 160)}); made again at denoise ${d2} instead of ${denoise}.`;
      workflow = wf2 as unknown as Record<string, unknown>; denoise = d2;
      r = await executeComfy({ workflow, job, want: { width, height, count }, folder: folder as string | null, baseName }, ctx);
      look = r.ok ? await lookAt(r.files[0], prompt) : null;
    }
    // Out of GPU memory: one retry at three quarters of the size (the chat model and other programs share the GPU).
    if (!r.ok && r.kind === 'out_of_memory' && width * height > 512 * 512) {
      const w2 = Math.round((width * 0.75) / 8) * 8; const h2 = Math.round((height * 0.75) / 8) * 8;
      await freeComfyMemory(comfyBase!);
      const wf2 = JSON.parse(JSON.stringify(workflow)) as Record<string, { inputs: Record<string, unknown> }>;
      for (const n of Object.values(wf2)) { if ('width' in n.inputs && 'height' in n.inputs && !Array.isArray(n.inputs.width)) { n.inputs.width = w2; n.inputs.height = h2; } }
      retried = `The first try ran out of GPU memory (${r.message}); Pandesh freed ComfyUI's memory and made it again at ${w2}x${h2} instead of ${width}x${height}.`;
      r = await executeComfy({ workflow: wf2, job: { ...job, width: w2, height: h2 }, want: { width: w2, height: h2, count }, folder: folder as string | null, baseName }, ctx);
      width = w2; height = h2;
    }
    if (!r.ok) return failure(`NOT DONE: ${r.message}${r.kind === 'out_of_memory' ? ' Close other GPU programs or ask for a smaller picture.' : ''}`, r.category);
    let savedWorkflow = '';
    if (typeof args.saveWorkflow === 'string' && args.saveWorkflow.trim() && ctx.cwd) {
      const wfPath = path.resolve(ctx.cwd, args.saveWorkflow.trim().replace(/(?:\.json)?$/i, '.json'));
      if (wfPath.toLowerCase().startsWith(path.resolve(ctx.cwd).toLowerCase() + path.sep)) { const kept = commitUnderFreeName(numbered(wfPath), { content: { text: JSON.stringify(workflow, null, 2) }, within: ctx.cwd, undo: undoOf(ctx) }); savedWorkflow = !kept.ok ? `The workflow was NOT saved: ${kept.message}` : `Workflow saved for reuse: ${kept.path} (replay it with comfyui_run_workflow and set, e.g. {"5.text": "a new prompt", "3.seed": 7}).`; }
    }
    if (look) r.checks.push({ name: `the local vision model sees what was asked in ${path.basename(r.files[0])}`, ok: look.matches, detail: look.text.slice(0, 240) });
    // Every picture of a batch is looked at, not only the first (creative run cs4 2026-12-14: "check each picture").
    if (r.ok && look) for (const f of r.files.slice(1, 4)) { const l = await lookAt(f, prompt); if (l) r.checks.push({ name: `the local vision model sees what was asked in ${path.basename(f)}`, ok: l.matches, detail: l.text.slice(0, 240) }); }
    return comfyResult('comfyui_image_artifact_created', [
      `Generated ${r.files.length} image(s) with ComfyUI (${checkpoint}, ${width}x${height}, seed ${seed}${ref ? `, from ${path.basename(ref)} at denoise ${denoise}` : ''}).`, ...(retried ? [retried] : []),
      `To make variations of the same picture, reuse seed ${seed}; to change it, pass reference with that file.`, ...(controlNote ? [controlNote] : []), ...(savedWorkflow ? [savedWorkflow] : []),
    ], r, { prompt, checkpoint, width, height, steps, cfg, seed, count, ...(ref ? { reference: ref, denoise } : {}) }, prompt);
  }

  /** A saved ComfyUI workflow (API format) from the selected folder or ComfyUI's own workflows, with values set, checked, run. */
  async function runComfyWorkflow(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const raw = typeof args.workflow === 'string' ? args.workflow.trim() : '';
    if (!raw) return failure('give the workflow file (an API-format .json in the selected folder)', 'invalid_arguments');
    if (/^[{[]/.test(raw)) return failure('workflow is the PATH of a saved .json file, not the JSON itself. Save the graph of a picture made in this chat with comfyui_save_workflow, then run that file', 'invalid_arguments');
    const notReady = await comfyReady();
    if (notReady) return failure(notReady, 'comfyui_unavailable');
    const file = path.resolve(ctx.cwd ?? comfyOutputDir, raw);
    if (!fs.existsSync(file)) return failure(`${file} does not exist`, 'invalid_arguments');
    const wf = parseApiWorkflow(fs.readFileSync(file, 'utf8'));
    if (typeof wf === 'string') return failure(`${path.basename(file)}: ${wf}`, 'comfyui_workflow_invalid');
    const set = (args.set && typeof args.set === 'object' && !Array.isArray(args.set) ? args.set : {}) as Record<string, unknown>;
    // Pictures the workflow loads: {"10.image": "photo.png"} for a file in the folder is uploaded first.
    for (const [k, v] of Object.entries(set)) {
      if (typeof v === 'string' && /\.(?:png|jpe?g|webp)$/i.test(v) && /\.image$/i.test(k)) {
        const pic = referencePicture(v, ctx);
        if (!pic || typeof pic === 'object') return failure(pic && typeof pic === 'object' ? pic.error : `${v} not found`, 'invalid_arguments');
        try { set[k] = await uploadComfyImage(pic, comfyBase!); } catch (error) { return failure(error instanceof Error ? error.message : String(error), 'comfyui_upload_failed'); }
      }
    }
    const changes = applyWorkflowSettings(wf, set);
    if (typeof changes === 'string') return failure(changes, 'invalid_arguments');
    let info: ObjectInfo;
    try { info = await comfyObjectInfo(comfyBase!); } catch (error) { return failure(`could not read ComfyUI's installed nodes: ${error instanceof Error ? error.message : String(error)}`, 'comfyui_unavailable'); }
    const problems = validateWorkflow(wf, info);
    if (problems.length) return failure(`NOT RUN: ${path.basename(file)} cannot run on this ComfyUI as it is:\n- ${problems.slice(0, 8).join('\n- ')}\nNothing was submitted or downloaded.`, 'comfyui_workflow_invalid');
    const folder = targetFolder(args, ctx);
    if (folder && typeof folder === 'object') return failure(folder.error, 'invalid_arguments');
    const text = Object.values(wf).filter((n) => n.class_type === 'CLIPTextEncode').map((n) => String(n.inputs.text ?? '')).find(Boolean) ?? path.basename(file);
    const ckpt = String(Object.values(wf).map((n) => n.inputs.ckpt_name ?? n.inputs.unet_name).find((x) => typeof x === 'string') ?? '');
    const latent = Object.values(wf).find((n) => typeof n.inputs.width === 'number' && typeof n.inputs.height === 'number');
    const width = latent ? Number(latent.inputs.width) : 0; const height = latent ? Number(latent.inputs.height) : 0;
    const seedNode = Object.values(wf).find((n) => typeof n.inputs.seed === 'number' || typeof n.inputs.noise_seed === 'number');
    const conversationExists = ctx.correlationId ? options.db.get('SELECT id FROM conversations WHERE id = ?', [ctx.correlationId]) : undefined;
    const job: ComfyJobRecord = { promptId: '', prompt: text.slice(0, 500), checkpoint: ckpt, seed: Number(seedNode?.inputs.seed ?? seedNode?.inputs.noise_seed ?? 0), width, height, steps: 0, cfg: 0, startedAt: new Date().toISOString(), conversationId: conversationExists ? (ctx.correlationId ?? null) : null, artifactId: null };
    const baseName = typeof args.name === 'string' && args.name.trim() ? path.basename(args.name.trim().replace(/\\/g, '/')).replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) : path.basename(file, '.json');
    const r = await executeComfy({ workflow: wf, job, want: width && height && !Object.values(wf).some((n) => /upscale|ImageScale/i.test(n.class_type)) ? { width, height } : {}, folder: folder as string | null, baseName }, ctx);
    if (!r.ok) return failure(`NOT DONE: ${r.message}`, r.category);
    const seen = await lookAt(r.files.find((x) => /\.(?:png|jpe?g|webp)$/i.test(x)), text);
    if (seen) r.checks.push({ name: `the local vision model sees what was asked in ${path.basename(r.files[0])}`, ok: seen.matches, detail: seen.text.slice(0, 240) });
    return comfyResult('comfyui_workflow_ran', [`Ran ${path.basename(file)} on ComfyUI (${Object.keys(wf).length} nodes).`, ...(changes.length ? [`Set: ${changes.join('; ')}`] : ['No values changed.'])], r, { workflow: file, set }, text);
  }

  /** Picks up a job that finished while nobody was watching. */
  async function runComfyResume(_call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    if (!comfyBase) return failure('the ComfyUI endpoint is not configured as loopback HTTP', 'comfyui_not_configured');
    const ledger = readJobLedger(jobLedgerFile);
    const pending = Object.values(ledger).filter((job) => !job.artifactId);
    if (pending.length === 0) return { status: 'succeeded', exitCode: 0, output: 'No unfinished ComfyUI job is on record.', resultCategory: 'comfyui_nothing_to_resume' };
    const recovered: Array<{ promptId: string; artifactIds: string[] }> = [];
    const stillRunning: string[] = [];
    const failed: string[] = [];
    for (const job of pending) {
      try {
        const state = await readComfyJob(job.promptId, { baseUrl: comfyBase });
        if (state.state === 'running') { stillRunning.push(job.promptId); continue; }
        if (state.state === 'failed') { failed.push(job.promptId); continue; }
        const artifactIds = await collectComfyJob(job, state.outputs, ctx.attemptId ?? null);
        ledger[job.promptId].artifactId = artifactIds[0] ?? null;
        recovered.push({ promptId: job.promptId, artifactIds });
      } catch (error) {
        failed.push(`${job.promptId} (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    writeJobLedger(jobLedgerFile, ledger);
    const lines = [
      `ComfyUI jobs on record: ${pending.length}; recovered: ${recovered.length}; still running: ${stillRunning.length}; failed: ${failed.length}`,
      ...recovered.map((entry) => `recovered ${entry.promptId} -> ${entry.artifactIds.join(', ')}`),
      ...(stillRunning.length ? [`still running: ${stillRunning.join(', ')}`] : []),
      ...(failed.length ? [`failed: ${failed.join('; ')}`] : []),
    ];
    return {
      status: recovered.length > 0 ? 'succeeded' : 'failed',
      exitCode: recovered.length > 0 ? 0 : 1,
      output: lines.join('\n'),
      resultCategory: 'comfyui_jobs_resumed',
    };
  }

  async function runComfyStatus(): Promise<ToolExecutionResult> {
    if (!comfyBase) return failure('the ComfyUI endpoint is not configured as loopback HTTP', 'comfyui_not_configured');
    // Down but registered: start it and report on the running service (creative run cs10 2026-12-14: a failed status read as
    // "ComfyUI cannot be started" and the model never tried the generation that would have started it).
    const notReady = await comfyReady();
    if (notReady) return failure(`${notReady}`, 'comfyui_unavailable');
    try {
      const checkpoints = await comfyCheckpoints();
      const ledger = readJobLedger(jobLedgerFile);
      const pending = Object.values(ledger).filter((job) => !job.artifactId).map((job) => job.promptId);
      let models: Record<string, string[]> = { checkpoints }; let nodes = 0;
      try { const info = await comfyObjectInfo(comfyBase); models = modelsByKind(info); nodes = Object.keys(info).length; } catch { /* checkpoints only */ }
      const mem = await readGpuMemory();
      return {
        status: 'succeeded',
        exitCode: 0,
        output: `${takeStartedNote() ? `${lastStartedNote}\n` : ''}${JSON.stringify({ endpoint: comfyBase, running: true, models, installedNodeTypes: nodes, gpu: mem ? { freeMiB: mem.freeMiB, totalMiB: mem.totalMiB } : null, unfinishedJobs: pending })}`,
        resultCategory: 'comfyui_status',
      };
    } catch (error) {
      return failure(`${boundedProviderMessage(error instanceof Error ? error.message : String(error), 'ComfyUI is not reachable')}. ComfyUI is not running; comfyui_generate_image and comfyui_run_workflow start it when it is registered in Software & Services.`, 'comfyui_unavailable');
    }
  }

  async function json(urlPath: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetcher(new URL(urlPath, baseUrl), init);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Image Studio ${urlPath} failed (${response.status})`);
    return body;
  }

  async function listCheckpoints(): Promise<ToolExecutionResult> {
    try {
      const body = await json('/api/models') as { checkpoints?: Array<{ name?: unknown; category?: unknown }> };
      const checkpoints = (body.checkpoints ?? []).flatMap((item) => typeof item.name === 'string'
        ? [{ name: item.name, category: typeof item.category === 'string' ? item.category : 'other' }]
        : []);
      return {
        status: 'succeeded', exitCode: 0,
        output: JSON.stringify({ checkpoints }),
        resultCategory: 'image_checkpoints_listed',
      };
    } catch (error) {
      return failure(
        `${boundedProviderMessage(error instanceof Error ? error.message : String(error), 'Image Studio checkpoint list is unavailable')}. The Image Studio app is not answering; if ComfyUI is running, comfyui_status lists its checkpoints and comfyui_generate_image makes the picture directly: use those instead of giving up.`,
        'image_studio_error',
      );
    }
  }

  /** The image open in this conversation's Workshop (what "it" means on screen), or null. */
  function imageOnScreen(conversationId: string | null): { artifactId: string; title: string; version: number } | null {
    if (!conversationId) return null;
    try {
      const focus = workshopFocus(options.db, conversationId);
      if (!focus?.open || !focus.workshopId) return null;
      const shown = getWorkshop(options.db, focus.workshopId);
      const id = focus.artifactId ?? shown.latestArtifactId;
      const v = shown.versions.find((x) => x.artifactId === id);
      return shown.type === 'image' && v ? { artifactId: id, title: shown.title, version: v.number } : null;
    } catch { return null; }
  }

  /**
   * The picture a change starts from (Studio resolves references by file name inside its output folder): the one
   * named, else the image open in this conversation's Workshop, else none. Never an image from another conversation
   * or one the person is not looking at. (prepare() freezes the choice into the approval card.)
   */
  function resolveReference(artifactId: unknown, conversationId: string | null): { fileName: string; artifact: ArtifactRecord } | null {
    const targetId = typeof artifactId === 'string' && artifactId.trim() ? artifactId.trim() : imageOnScreen(conversationId)?.artifactId ?? null;
    if (!targetId) return null;
    let row: ArtifactRecord;
    try { row = getArtifact(options.db, targetId); } catch { throw new Error('reference must be an existing image artifact'); }
    if (row.kind !== 'image') throw new Error('reference must be an existing image artifact');
    const resolved = path.resolve(row.absolutePath);
    if (!fs.existsSync(resolved)) throw new Error('reference image file does not exist');
    return { fileName: path.basename(resolved), artifact: row };
  }

  /** Width and height from a PNG or JPEG header, or null when the bytes are neither. */
  function pictureSize(file: string): { format: 'PNG' | 'JPEG'; width: number; height: number } | null {
    try {
      const b = fs.readFileSync(file);
      if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') return { format: 'PNG', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
      if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
        for (let i = 2; i + 9 < b.length;) {
          if (b[i] !== 0xff) { i += 1; continue; }
          const marker = b[i + 1];
          const length = b.readUInt16BE(i + 2);
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { format: 'JPEG', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
          i += 2 + length;
        }
      }
    } catch { /* unreadable */ }
    return null;
  }

  /**
   * The Workshop entry for a generated picture: a change of a Workshop image is that image's next version; anything
   * else starts a workshop of its own. Said honestly: img2img redraws the whole picture.
   */
  function imageWorkshopMeta(input: { reference: { artifact: ArtifactRecord } | null; workshopId: string; prompt: string; checkpoint: string; file: string; width: number; height: number; recipe: Record<string, unknown>; denoise: number }) {
    const refMeta = input.reference ? workshopMetaOf(input.reference.artifact) : null;
    const size = pictureSize(input.file);
    const sizeOk = Boolean(size && size.width === input.width && size.height === input.height);
    return sanitizeWorkshopMeta({
      v: 1, type: 'image',
      workshopId: refMeta?.type === 'image' ? refMeta.workshopId : input.workshopId,
      parentArtifactId: refMeta?.type === 'image' ? input.reference!.artifact.id : null,
      op: { kind: input.reference ? 'refine' : 'generate', summary: input.prompt.slice(0, 380) },
      engine: { tool: 'image_generate', engine: `ComfyUI · ${input.checkpoint}`.slice(0, 120), model: null, provider: 'local', costUsd: 0 },
      verification: {
        ok: sizeOk,
        checks: [size ? `${sizeOk ? 'PASS' : 'FAIL'} a ${size.width}×${size.height} ${size.format} (asked for ${input.width}×${input.height}), read from the file's own header` : 'FAIL the file is not a PNG or JPEG Pandesh can read'],
      },
      notes: input.reference
        ? [`Drawn again from ${refMeta?.type === 'image' ? 'the previous version' : `the picture "${input.reference.artifact.title.slice(0, 60)}"`} with the new prompt (img2img, strength ${input.denoise}). The whole picture was regenerated, so details beyond the change can differ.`]
        : [],
      recipe: input.recipe,
    });
  }

  /** Reads the GPU asynchronously (never spawnSync on the turn path). Null where there is no readable NVIDIA GPU. */
  async function readGpuMemory(): Promise<{ freeMiB: number; totalMiB: number } | null> {
    try {
      const g = await (options.gpuProbe ?? detectGpuFresh)();
      return g ? { freeMiB: g.freeVramMb, totalMiB: g.totalVramMb } : null;
    } catch { return null; }
  }

  /**
   * Free the GPU for a ComfyUI job that does not fit. DR-1: only models Pandesh itself selected or loaded are unloaded
   * (engineHandover's rule: the approved Ollama chain, Pandesh's own picks on llama-swap and other engines), one per key
   * through each engine's own unload (never llama-swap's unload-everything, never another client's Ollama model), and
   * nothing at all while another Pandesh task is running. Then free VRAM is read until it settles. The note says what
   * Pandesh freed and what is still held by other programs. Returns '' when nothing had to move.
   */
  async function makeRoomForComfy(need: number, mem: { freeMiB: number; totalMiB: number } | null, ctx: ToolExecutionContext): Promise<string> {
    const coordinator = getActiveInferenceCoordinator();
    const room = await makeRoomForCreative({
      needMiB: need, mem,
      engine: options.engines ?? ((id: string) => coordinator?.engine(id)),
      otherAttemptsRunning: options.otherAttemptsRunning ? options.otherAttemptsRunning(ctx.attemptId) : otherLiveAttemptExists(options.db, ctx.attemptId ?? ''),
      ownRefs: pandeshModelRefs(), probe: options.gpuProbe, sleep: options.sleep,
    });
    return room.note;
  }

  async function runVideo(args: Record<string, unknown>, prompt: string, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    let seconds: number; let width: number; let height: number; let startImage: string | null;
    try {
      seconds = numberArg(args.seconds, 4, 1, 8);
      width = Math.round(numberArg(args.width, 768, 256, 1280) / 32) * 32;
      height = Math.round(numberArg(args.height, 512, 256, 1280) / 32) * 32;
      startImage = resolveReference(args.startArtifactId, ctx.correlationId ?? null)?.fileName ?? null;
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error), 'invalid_arguments');
    }
    const fps = 24;
    const length = Math.min(257, Math.max(9, Math.round((seconds * fps) / 8) * 8 + 1));
    running = true;
    const abort = new AbortController();
    const timeout = setTimeout(() => { abort.abort(new Error('Video generation timed out')); void json('/api/interrupt', { method: 'POST' }).catch(() => undefined); }, GENERATION_TIMEOUT_MS);
    timeout.unref?.();
    const onAbort = () => { abort.abort(ctx.signal?.reason); void json('/api/interrupt', { method: 'POST' }).catch(() => undefined); };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const health = await json('/api/status') as { comfyui?: boolean };
      if (!health.comfyui) return failure('ComfyUI is not ready; video generation was not started', 'image_studio_comfyui_unavailable');
      // Video needs about 16 GB; only Pandesh's own idle models make room (same rule as a picture).
      const roomNote = await makeRoomForComfy(16_000, await readGpuMemory(), ctx);
      const released = roomNote ? [roomNote] : [];
      const response = await json('/api/generate-video', {
        method: 'POST', signal: abort.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, width, height, length, fps, frame_rate: fps, ...(startImage ? { start_image: startImage } : {}) }),
      }) as { status?: string; message?: string; video?: { path?: string; seed?: number } };
      if (response.status !== 'completed' || !response.video?.path) {
        return failure(boundedProviderMessage(response.message, 'Image Studio did not return a completed video'), 'video_generation_failed');
      }
      const fileName = path.basename(String(response.video.path));
      const absolutePath = path.resolve(outputRoot, 'videos', fileName);
      if (!fileName || !absolutePath.startsWith(`${path.join(outputRoot, 'videos')}${path.sep}`) || !fs.existsSync(absolutePath)) {
        return failure('Image Studio returned an invalid video path', 'image_studio_invalid_output');
      }
      const extension = path.extname(fileName).toLowerCase();
      const mimeType = extension === '.mp4' ? 'video/mp4' : extension === '.webm' ? 'video/webm' : '';
      if (!mimeType) return failure('Image Studio returned an unsupported video format', 'image_studio_invalid_output');
      const conversationExists = ctx.correlationId ? options.db.get('SELECT id FROM conversations WHERE id = ?', [ctx.correlationId]) : undefined;
      const artifact = registerArtifact(options.db, {
        conversationId: conversationExists ? ctx.correlationId : null,
        attemptId: ctx.attemptId ?? null,
        kind: 'video', title: prompt.slice(0, 120), mimeType, absolutePath, source: 'image-generation-studio',
        metadata: { prompt, seed: response.video.seed ?? null, seconds: Math.round(((length - 1) / fps) * 10) / 10, width, height, frames: length, startImage, releasedChatModels: released },
        actor: 'core:image-studio', clientId: null,
      });
      return {
        status: 'succeeded', exitCode: 0,
        output: JSON.stringify({ artifactIds: [artifact.id], message: `Generated a ${Math.round(((length - 1) / fps) * 10) / 10}s ${width}×${height} video` }),
        resultCategory: 'video_artifact_created',
        normalizedArguments: { prompt, seconds, width, height, startArtifactId: args.startArtifactId ?? null },
        activity: { kind: 'video', title: prompt.slice(0, 120), artifactIds: [artifact.id] },
      };
    } catch (error) {
      const cancelled = ctx.signal?.aborted === true;
      return failure(cancelled ? 'Video generation cancelled' : boundedProviderMessage(error instanceof Error ? error.message : String(error), 'Video generation failed'), cancelled ? 'cancelled' : 'video_generation_failed');
    } finally {
      clearTimeout(timeout);
      ctx.signal?.removeEventListener('abort', onAbort);
      running = false;
    }
  }

  /** A picture Pandesh drew itself, by its bytes: it may be drawn again without a look at who is on it. */
  function drawnHere(file: string): boolean {
    try { const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); return Boolean(options.db.get("SELECT id FROM artifacts WHERE sha256 = ? AND source IN ('image-generation-studio', 'comfyui-direct')", [sha])); } catch { return false; }
  }
  const redrawRefusal = async (file: string | null, ctx: ToolExecutionContext) => (file && !drawnHere(file) ? refuseRedraw(options.inspectImage as ImageInspector | undefined, file, lastAsked(options.db, ctx.correlationId), ctx.signal) : null);

  async function run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    if (call.name === 'image_list_checkpoints') return listCheckpoints();
    if (call.name === 'comfyui_status') return runComfyStatus();
    if (call.name === 'comfyui_generate_image') return runComfyGenerate(call, ctx);
    if (call.name === 'comfyui_resume_jobs') return runComfyResume(call, ctx);
    if (call.name === 'comfyui_run_workflow') return runComfyWorkflow(call, ctx);
    if (call.name === 'comfyui_save_workflow') return runComfySaveWorkflow(call, ctx);
    // image_generate needs the Image Studio app. Without it (not running and none registered to start), the same request runs
    // directly on ComfyUI (creative run cs1b 2026-12-14: Studio's start-up matched the ComfyUI service, started it, and waited
    // 180 s for a Studio that never came).
    if (call.name === 'image_generate' && comfyBase) {
      const studioUp = await fetcher(new URL('/api/status', baseUrl), { signal: AbortSignal.timeout(3_000) }).then((r) => r.ok, () => false);
      const studioRegistered = options.services ? Boolean(await options.services.find(/image ?studio/i).catch(() => null)) : false;
      if (!studioUp && !studioRegistered) {
        const a = (call.arguments ?? {}) as Record<string, unknown>;
        const r = await runComfyGenerate({ ...call, name: 'comfyui_generate_image', arguments: { ...a, ...(a.outputCount !== undefined && a.count === undefined ? { count: a.outputCount } : {}), ...(a.referenceArtifactId !== undefined && a.reference === undefined ? { reference: a.referenceArtifactId } : {}) } }, ctx);
        return { ...r, output: `(The Image Studio app is not running, so this ran directly on ComfyUI.)\n${r.output}` };
      }
    }
    if (running) return failure('Image Studio is already generating; wait for that governed job to finish', 'image_studio_busy');
    const args = call.arguments;
    const prompt = typeof args.prompt === 'string' ? args.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!prompt || prompt.length > MAX_PROMPT_CHARS) return failure('prompt must be 1-4000 characters', 'invalid_arguments');
    if (call.name === 'video_generate') return runVideo(args, prompt, ctx);
    // What the picture must not show (shown on the approval card with the prompt); bounded, plain text only.
    const negativePrompt = typeof args.negativePrompt === 'string' ? args.negativePrompt.replace(/\s+/g, ' ').trim().slice(0, 1_500) : '';
    let width: number; let height: number; let steps: number; let cfg: number; let seed: number;
    let outputCount: number; let denoise: number; let reference: string | null;
    let referenceRecord: { fileName: string; artifact: ArtifactRecord } | null;
    try {
      outputCount = Math.round(numberArg(args.outputCount, 1, 1, 4));
      denoise = numberArg(args.denoise, 0.6, 0.05, 1);
      referenceRecord = resolveReference(args.referenceArtifactId, ctx.correlationId ?? null);
      reference = referenceRecord?.fileName ?? null;
      width = numberArg(args.width, 1024, 64, 4096);
      height = numberArg(args.height, 1024, 64, 4096);
      steps = numberArg(args.steps, 20, 1, 150);
      cfg = numberArg(args.cfg, 7, 1, 30);
      seed = numberArg(args.seed, -1, -1, 2 ** 32 - 1);
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error), 'invalid_arguments');
    }
    let checkpoint = typeof args.checkpoint === 'string' ? args.checkpoint.trim() : '';
    if (!checkpoint) { try { const there = ((await json('/api/models') as { checkpoints?: Array<{ name?: unknown }> }).checkpoints ?? []).flatMap((c) => (typeof c.name === 'string' ? [c.name] : [])); checkpoint = pickCheckpoint(there) ?? ''; } catch { /* said below */ } }
    if (!checkpoint || checkpoint.length > 255) return failure('a live checkpoint selection is required', 'invalid_arguments');
    const folder = targetFolder(args, ctx);
    if (folder && typeof folder === 'object') return failure(folder.error, 'invalid_arguments');
    const redraw = await redrawRefusal(referenceRecord?.artifact.absolutePath ?? null, ctx);
    if (redraw) return failure(redraw, 'picture_refused');
    running = true;
    const generationAbort = new AbortController();
    const timeout = setTimeout(() => {
      generationAbort.abort(new Error('Image generation timed out'));
      void json('/api/interrupt', { method: 'POST' }).catch(() => undefined);
    }, GENERATION_TIMEOUT_MS);
    timeout.unref?.();
    const onAbort = () => {
      generationAbort.abort(ctx.signal?.reason);
      void json('/api/interrupt', { method: 'POST' }).catch(() => undefined);
    };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (options.services) {
        const svc = options.services;
        const r = await ensureLocalService('image-studio', { healthy: async () => { try { return Boolean((await json('/api/status') as { comfyui?: boolean }).comfyui); } catch { return false; } }, find: () => svc.find(/image ?studio/i), start: (id) => svc.start(id) });
        if (!r.ok) return failure(ensureFailureText('Image Studio', r), 'image_studio_comfyui_unavailable');
      }
      const health = await json('/api/status') as { comfyui?: boolean; ollama?: boolean };
      if (!health.comfyui) return failure('ComfyUI is not ready; image generation was not started', 'image_studio_comfyui_unavailable');
      const response = await json('/api/generate', {
        method: 'POST', signal: generationAbort.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, width, height, steps, cfg, seed, checkpoint, batch_size: outputCount, enhance: false, ...(negativePrompt ? { negative_prompt: negativePrompt } : {}), ...(reference ? { image_ref: reference, denoise } : {}) }),
      }) as StudioGenerateResponse;
      if (response.status !== 'completed' || !Array.isArray(response.images) || response.images.length < 1) {
        return failure(
          boundedProviderMessage(response.message, 'Image Studio did not return a completed image'),
          'image_studio_generation_failed',
        );
      }
      const conversationExists = ctx.correlationId
        ? options.db.get('SELECT id FROM conversations WHERE id = ?', [ctx.correlationId])
        : undefined;
      const artifactIds: string[] = []; const finished: string[] = [];
      // One Workshop line for this generation: the next version(s) of the reference's workshop, or a new one.
      const newWorkshopId = newId('ws');
      for (const image of response.images.slice(0, outputCount)) {
        const fileName = path.basename(String(image.path ?? ''));
        const absolutePath = path.resolve(outputRoot, fileName);
        if (!fileName || !absolutePath.startsWith(`${outputRoot}${path.sep}`)) {
          return failure('Image Studio returned an invalid output path', 'image_studio_invalid_output');
        }
        const extension = path.extname(fileName).toLowerCase();
        if (!['.png', '.jpg', '.jpeg'].includes(extension)) {
          return failure('Image Studio returned an unsupported image format', 'image_studio_invalid_output');
        }
        const usedCheckpoint = response.used_checkpoint || checkpoint || null;
        const recipe = { prompt, negativePrompt: negativePrompt || null, seed: image.seed ?? seed, checkpoint: usedCheckpoint, width, height, steps, cfg, referenceArtifactId: referenceRecord?.artifact.id ?? null, denoise: reference ? denoise : null };
        const workshop = imageWorkshopMeta({ reference: referenceRecord, workshopId: newWorkshopId, prompt, checkpoint: usedCheckpoint ?? 'unknown checkpoint', file: absolutePath, width, height, recipe, denoise });
        const artifact = registerArtifact(options.db, {
          conversationId: conversationExists ? ctx.correlationId : null,
          attemptId: ctx.attemptId ?? null,
          kind: 'image', title: prompt.slice(0, 120), mimeType: extension === '.png' ? 'image/png' : 'image/jpeg',
          absolutePath, source: 'image-generation-studio',
          metadata: { prompt, seed: image.seed ?? seed, checkpoint: usedCheckpoint, width, height, steps, cfg, reference, denoise: reference ? denoise : null, ...(workshop ? { workshop } : {}) },
          actor: 'core:image-studio', clientId: null,
        });
        artifactIds.push(artifact.id); finished.push(absolutePath);
      }
      let saved = '';
      if (typeof folder === 'string') { try { saved = saveCopies(finished, folder, typeof args.name === 'string' && args.name.trim() ? args.name : pictureName(prompt), undoOf(ctx)).map((f) => `\nFile: ${f}`).join(''); } catch (error) { saved = `\nNOT SAVED in ${folder}: ${error instanceof Error ? error.message : String(error)}`; } }
      return {
        status: 'succeeded', exitCode: 0,
        output: JSON.stringify({ artifactIds, message: `Generated ${artifactIds.length} verified image${artifactIds.length === 1 ? '' : 's'}${reference ? ' from your reference image' : ''}${saved}` }),
        resultCategory: 'image_artifact_created',
        normalizedArguments: { prompt, width, height, steps, cfg, seed, checkpoint, outputCount, ...(reference ? { referenceArtifactId: args.referenceArtifactId, denoise } : {}) },
        activity: { kind: 'image', title: prompt.slice(0, 120), artifactIds },
      };
    } catch (error) {
      const cancelled = ctx.signal?.aborted === true;
      const timedOut = generationAbort.signal.aborted && !cancelled;
      return failure(
        cancelled
          ? 'Image generation cancelled'
          : timedOut
            ? 'Image generation timed out after 12 minutes'
            : `${boundedProviderMessage(error instanceof Error ? error.message : String(error), 'Image Studio failed')}${/fetch failed|ECONNREFUSED|unreachable/i.test(String(error instanceof Error ? error.message : error)) ? '. The Image Studio app is not answering; if ComfyUI is running, call comfyui_generate_image for the same picture.' : ''}`,
        cancelled ? 'cancelled' : timedOut ? 'image_studio_timeout' : 'image_studio_error',
      );
    } finally {
      clearTimeout(timeout);
      ctx.signal?.removeEventListener('abort', onAbort);
      running = false;
    }
  }

  return {
    id: 'image-studio',
    definitions: () => [
      {
        name: 'image_list_checkpoints',
        description: 'List the image checkpoints actually installed and available right now in the local Image Generation Studio, each with its category (e.g. general, anime). Read-only, no approval needed. Call this before recommending a checkpoint to the user, or before calling image_generate, since only a checkpoint name from this live list is valid — never guess or invent one.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      {
        name: 'comfyui_status',
        description: 'Report the local ComfyUI service (starting it first when it is down and registered in Software & Services): whether it answers, the models installed by kind (checkpoints, diffusion models, LoRAs, VAEs, ControlNets, upscale models), how many node types it has, free GPU memory, and any unfinished Pandesh job. Read-only, no approval needed.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      {
        name: 'comfyui_generate_image',
        description: 'Generate pictures by driving the local ComfyUI directly (started first when it is registered in Software & Services and not running). Text to image, or image to image from a reference picture (an image artifact id or a picture file in the selected folder; denoise 0.3-0.7 keeps more or less of it). count makes 1-4 variations in one job; saveTo puts the files into a folder inside the selected folder, named after name. Pandesh keeps the prompt id (a restart never loses a finished render), checks each file (size and not blank), unloads ComfyUI\'s models afterwards so the GPU is free again, and on running out of GPU memory tries once more at a smaller size. saveWorkflow writes the exact graph as an API-format .json for comfyui_run_workflow to replay with other values. Use comfyui_status first for a checkpoint that really exists. Asks the user first: it uses this PC\'s GPU.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string' },
            negativePrompt: { type: 'string', description: 'What the picture must not show.' },
            checkpoint: { type: 'string', description: 'A checkpoint file name from comfyui_status.' },
            width: { type: 'number' },
            height: { type: 'number' },
            steps: { type: 'number' },
            cfg: { type: 'number' },
            seed: { type: 'number', description: 'Reuse a seed for consistent variations.' },
            count: { type: 'number', description: '1-4 pictures in one job.' },
            reference: { type: 'string', description: 'Picture to start from: an image artifact id or a file in the selected folder. The picture open in the Workshop is used when the request says "it" and none is named.' },
            denoise: { type: 'number', description: 'With reference: 0.05-1, how much may change (default 0.55).' },
            keepComposition: { type: 'boolean', description: 'With reference: hold the picture\'s layout with an installed canny ControlNet (default true).' },
            saveTo: { type: 'string', description: 'Folder inside the selected folder for the files, e.g. "biryani-promo/instagram", or one of the user\'s own: Pictures, Downloads, Documents, Desktop. Leave it out when the user named none: with no folder open the picture goes to their Pictures.' },
            name: { type: 'string', description: 'Base file name for the files in saveTo.' },
            saveWorkflow: { type: 'string', description: 'File name (.json, in the selected folder) to keep the graph for replay.' },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'comfyui_save_workflow',
        description: 'Save the exact ComfyUI workflow (API format) of the last picture made in this conversation as a .json in the selected folder, for comfyui_run_workflow to replay with other values. Use this when the person asks to keep or reuse "the workflow"; never write a workflow file by hand. Asks the user first.',
        parameters: { type: 'object', properties: { path: { type: 'string', description: 'The .json file to write, in the selected folder.' }, overwrite: { type: 'boolean' } }, required: ['path'] },
      },
      {
        name: 'comfyui_run_workflow',
        description: 'Run a saved ComfyUI workflow in API format (a .json in the selected folder, e.g. one saved with saveWorkflow or exported from ComfyUI with Export (API)), with values set by node: set {"3.seed": 7, "6.text": "a red car", "KSampler.steps": 30, "10.image": "photo.png"} (a picture file named for an .image input is uploaded first). Before submitting, Pandesh checks the workflow against this ComfyUI: every node type installed, no cloud API node, required inputs present, each model file installed (a missing one is named with the installed alternatives; nothing is downloaded). Outputs (pictures or video) are recorded, copied into saveTo, and checked. Asks the user first.',
        parameters: { type: 'object', properties: { workflow: { type: 'string', description: 'The API-format workflow .json in the selected folder.' }, set: { type: 'object', description: 'node.input values to set.' }, saveTo: { type: 'string', description: 'Folder (in the selected folder) the result is copied into.' }, name: { type: 'string', description: 'File name for the result, e.g. "mutton.png" (several results get -1, -2 …). Without it the result is named after the workflow file.' } }, required: ['workflow'] },
      },
      {
        name: 'comfyui_resume_jobs',
        description: 'Pick up ComfyUI jobs Pandesh submitted but never collected — for example a render that finished while Pandesh was restarting. Every finished job is fetched and recorded as an artifact; jobs that are still running are reported as such. Consequential (it writes artifacts).',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      {
        name: 'image_generate',
        description: 'Generate 1-4 still images through the configured local Image Generation Studio, optionally from a reference image artifact (edit / variations, strength via denoise). To change a picture ("make the background darker"), pass the full new prompt and referenceArtifactId of that picture (the one open in the Workshop is used when none is named; never one from another conversation), denoise 0.35-0.6: the result is the next version of that picture in the Workshop, and the whole picture is redrawn. A square image is width = height (1024). Consequential and approval-gated. "Draw me ..." is an order: call this at once, do not ask first and do not list models. Leave checkpoint out unless the user named one; Pandesh picks a fitting one.',
        parameters: { type: 'object', properties: { prompt: { type: 'string' }, negativePrompt: { type: 'string' }, checkpoint: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, steps: { type: 'number' }, cfg: { type: 'number' }, seed: { type: 'number' }, outputCount: { type: 'number' }, referenceArtifactId: { type: 'string' }, denoise: { type: 'number' }, saveTo: { type: 'string', description: 'Only when the user said where: a folder inside the selected folder, or Pictures, Downloads, Documents, Desktop. With no folder open the picture goes to their Pictures.' }, name: { type: 'string', description: 'Base file name for the files in saveTo.' } }, required: ['prompt'] },
      },
      {
        name: 'video_generate',
        description: 'Generate a short (1-8 s) local video with LTX-Video through Image Studio, from text or animating an existing image artifact (startArtifactId). Consequential and approval-gated.',
        parameters: { type: 'object', properties: { prompt: { type: 'string' }, seconds: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, startArtifactId: { type: 'string' } }, required: ['prompt'] },
      },
    ],
    classify: (toolName) => (toolName === 'image_list_checkpoints' || toolName === 'comfyui_status' ? 'read_only' : 'consequential'),
    health: () => fs.existsSync(path.join(studioRoot, 'app.py')) && fs.existsSync(outputRoot)
      ? { state: running ? 'degraded' : 'available', reason: running ? 'one image generation is already running' : undefined, checkedAt: new Date().toISOString() }
      : { state: 'degraded', reason: `the Image Studio app is not installed at ${studioRoot}; the direct ComfyUI tools still work when ComfyUI is running`, checkedAt: new Date().toISOString() },
    redactArguments: (_toolName, args) => ({ ...args, prompt: typeof args.prompt === 'string' ? args.prompt.slice(0, MAX_PROMPT_CHARS) : '' }),
    /** A change of "it" names the picture on screen on the approval card, so the person sees which one changes. */
    async prepare(toolName, args, context) {
      const settled = (a: Record<string, unknown>) => settleNewPicture(options.db, toolName, a, context, path.dirname(comfyOutputDir));
      if (toolName !== 'image_generate' || (typeof args.referenceArtifactId === 'string' && args.referenceArtifactId.trim())) return settled(args);
      const shown = imageOnScreen(context?.correlationId ?? null);
      return shown ? settled({ ...args, referenceArtifactId: shown.artifactId, changes: `the picture open in the Workshop: "${shown.title.slice(0, 80)}", version ${shown.version}` }) : settled(args);
    },
    precheck: (_tool, args) => (typeof args.refused === 'string' ? args.refused : null),
    run,
  };
}
