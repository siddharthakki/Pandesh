/**
 * The creative programs already on this PC, for the first-run scan ("I can work with these"). Read-only: a running
 * ComfyUI is asked for its stats, installs are looked for in common places. Nothing is ever started or changed.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectTools, TOOL_SPECS, type DetectDeps, type ToolSpec } from './toolDetect';

export interface FoundTool { id: string; label: string; state: 'running' | 'installed' }
export interface CreativeScan {
  tools: FoundTool[];
  /** Engine programs that are on the PC (running or not); the probe shows the ones that are not running. */
  installedEngines: Array<{ id: string; label: string }>;
}

export const COMFYUI_URL = 'http://127.0.0.1:8188';

const local = (sub: string) => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), sub);
const PINOKIO: ToolSpec = { id: 'pinokio', label: 'Pinokio', exes: ['Pinokio.exe'], dirs: [local('Programs\\Pinokio')], displayName: /^pinokio\b/i, why: 'Runs other AI tools.', url: 'https://pinokio.co' };
const LM_STUDIO: ToolSpec = { id: 'lm-studio', label: 'LM Studio', exes: ['LM Studio.exe'], dirs: [local('Programs\\LM Studio'), local('LM-Studio'), 'C:\\Program Files\\LM Studio'], displayName: /^lm studio\b/i, why: 'Runs models on this PC.', url: 'https://lmstudio.ai' };
const spec = (id: string) => TOOL_SPECS.find((s) => s.id === id) as ToolSpec;
export const SCAN_SPECS: readonly ToolSpec[] = [spec('blender'), spec('comfyui'), spec('ffmpeg'), PINOKIO, LM_STUDIO];

export interface CreativeDeps {
  detect?: DetectDeps;
  fetch?: typeof fetch;
  /** Folders to look under for a ComfyUI checkout; default: the user's folders and every drive root. */
  roots?: string[];
  exists?: (p: string) => Promise<boolean>;
  readdir?: (p: string) => Promise<string[]>;
  timeoutMs?: number;
}

export function comfyRoots(home: string = os.homedir()): string[] {
  const drives = Array.from({ length: 24 }, (_, i) => `${String.fromCharCode(67 + i)}:\\`);
  return [home, path.win32.join(home, 'Documents'), path.win32.join(home, 'Desktop'), ...drives];
}

const COMFY_FOLDERS = ['ComfyUI', 'ComfyUI_windows_portable'];
const COMFY_MANY = 'ComfyUI-Installs';

/** True when a common ComfyUI checkout or portable build is under one of the roots. */
export async function hasComfyInstall(d: CreativeDeps = {}): Promise<boolean> {
  const exists = d.exists ?? ((p: string) => fs.promises.access(p).then(() => true, () => false));
  const readdir = d.readdir ?? ((p: string) => fs.promises.readdir(p).catch(() => [] as string[]));
  const join = path.win32.join;
  const isComfy = async (dir: string) => {
    for (const base of [dir, join(dir, 'ComfyUI')]) if (await exists(join(base, 'main.py')) && await exists(join(base, 'comfy'))) return true;
    return false;
  };
  const hits = await Promise.all((d.roots ?? comfyRoots()).map(async (root) => {
    for (const name of COMFY_FOLDERS) if (await isComfy(join(root, name))) return true;
    const many = join(root, COMFY_MANY);
    for (const child of (await readdir(many)).slice(0, 20)) if (await isComfy(join(many, child))) return true;
    return false;
  }));
  return hits.some(Boolean);
}

async function comfyRunning(f: typeof fetch, ms: number): Promise<boolean> {
  try {
    const res = await f(`${COMFYUI_URL}/system_stats`, { signal: AbortSignal.timeout(ms) });
    if (!res.ok) return false;
    const body = await res.json() as { system?: unknown };
    return Boolean(body && typeof body.system === 'object' && body.system);
  } catch { return false; }
}

const within = <T>(work: Promise<T>, ms: number, fallback: T): Promise<T> => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(fallback), ms);
  timer.unref?.();
  work.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(fallback); });
});

/** Each part is bounded on its own, so a slow drive or registry read never hides what the other parts found. */
export async function scanCreativeTools(d: CreativeDeps = {}): Promise<CreativeScan> {
  const ms = d.timeoutMs ?? 5_000;
  const [programs, running, checkout] = await Promise.all([
    within(detectTools(d.detect, SCAN_SPECS), ms, []),
    within(comfyRunning(d.fetch ?? fetch, Math.min(ms, 1_500)), ms, false),
    within(hasComfyInstall(d), ms, false),
  ]);
  const has = (id: string) => programs.some((p) => p.id === id && p.found);
  const tools: FoundTool[] = [];
  for (const s of SCAN_SPECS) {
    if (s.id === LM_STUDIO.id) continue;
    if (s.id === 'comfyui' && running) tools.push({ id: s.id, label: s.label, state: 'running' });
    else if (has(s.id) || (s.id === 'comfyui' && checkout)) tools.push({ id: s.id, label: s.label, state: 'installed' });
  }
  return { tools, installedEngines: has(LM_STUDIO.id) ? [{ id: LM_STUDIO.id, label: LM_STUDIO.label }] : [] };
}

/** The real scan, kept for a minute: readiness is read again every few seconds while setup waits for something. */
let cached: { at: number; scan: Promise<CreativeScan> } | null = null;
export function cachedCreativeScan(now: number = Date.now()): Promise<CreativeScan> {
  if (!cached || now - cached.at > 60_000) cached = { at: now, scan: scanCreativeTools() };
  return cached.scan;
}
