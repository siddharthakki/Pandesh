/**
 * First-run setup probe (Priority 6): can a stranger reach a first useful task on this PC?
 *
 * Reads the machine and the local engines, never changes anything, and never throws for a missing piece: no GPU, a
 * non-NVIDIA GPU, a CPU-only PC and "no engine installed" are ordinary answers, not errors.
 *
 * Bounded by construction: every probe (a GPU query, one engine endpoint, the disk read) is raced against its own 2 s
 * timer, so a hung engine or a stuck driver costs at most that long and leaves a "did not answer" fact. All probes run
 * in parallel. Nothing here uses spawnSync.
 *
 * The verdict and its items port the idea of the retired extension's readiness evaluator (src/onboarding/
 * OnboardingReadiness.ts): one list of problems, each with a plain-language fix action id the app turns into a button.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import { runPowerShellScript } from '../windowsShellExec';
import { detectGpuAsync, type GpuInfo } from '../hardwareCapacity';
import { getActiveEngineConfig, localModelRef, type EngineConfigEntry } from '../inference/engineRegistry';
import { listModelChoices, type ModelChoices } from '../modelChoices';
import { resolveCuaDriverBin } from '../operatorCapability';
import { cachedEngineListeners, engineListeners, type Listener } from './engineDiscovery';
import { cachedCreativeScan, type CreativeScan, type FoundTool } from './creativeTools';

export const PROBE_TIMEOUT_MS = 2_000;
/** Listing listening ports and reading installed programs are Windows queries that need longer than an HTTP probe. */
export const DISCOVERY_TIMEOUT_MS = 5_000;
/** Below this much free space on the data drive, a first model download would likely fail. */
export const LOW_DISK_BYTES = 10 * 1024 ** 3;

export type FixAction =
  | 'start_engine' | 'get_engine' | 'connect_engine' | 'choose_model' | 'pick_workspace'
  | 'free_disk' | 'set_up_computer_control' | 'set_up_voice';

export type Verdict = 'ready' | 'partially_ready' | 'not_ready';

export interface ReadinessItem {
  id: string;
  /** 'blocker' stops the first task; 'advice' leaves something unavailable but Pandesh still works. */
  severity: 'blocker' | 'advice';
  title: string;
  detail: string;
  fix: FixAction;
}

export interface HardwareFacts {
  gpu: { vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'other' | 'none' | 'unknown'; name: string | null; vramMb: number | null };
  ramTotalMb: number;
  ramFreeMb: number;
  /** Free bytes on the drive that holds Pandesh's data; null when it could not be read. */
  diskFreeBytes: number | null;
  cpuLogicalCores: number;
  /** True when no GPU memory is available for a model: models run on the CPU, which is slow. */
  cpuOnly: boolean;
}

export interface EngineFound {
  /** The registry id when Pandesh is already connected to this engine, else the well-known name. */
  id: string;
  label: string;
  baseUrl: string;
  reachable: boolean;
  /** The engine answered but took longer than the probe bound, or failed in a way that is not "not running". */
  timedOut: boolean;
  models: string[];
  /** Pandesh is configured to use this engine (it is in the engine registry), so its models can be picked now. */
  registered: boolean;
  /** What answered: llama-swap is recognised by its own /running endpoint, whatever port it is on. */
  kind?: 'ollama' | 'llama-swap' | 'openai';
}

export interface UsableModel { ref: string; engine: string; engineLabel: string; model: string; note?: string }

export interface SetupReadiness {
  at: string;
  verdict: Verdict;
  hardware: HardwareFacts;
  engines: EngineFound[];
  /** Models Core would accept right now (the same verdicts as the model menu), embedding-only models left out. */
  usableModels: UsableModel[];
  model: { selected: string | null; usable: boolean; auto: boolean };
  workspace: { folder: string | null; exists: boolean; suggested: string; /** The suggested folder is already there: it is used, not made. */ suggestedExists?: boolean };
  computerControl: { driverFound: boolean };
  voice: { state: 'ready' | 'missing' | 'unknown' };
  items: ReadinessItem[];
  /** Creative programs found on this PC (read only, never started). */
  tools: FoundTool[];
  /** Engine programs that are installed but did not answer. */
  installedEngines: Array<{ id: string; label: string }>;
}

export interface ProbeDeps {
  fetch?: typeof fetch;
  gpu?: () => Promise<GpuInfo | null>;
  /** Names of display adapters when nvidia-smi found nothing (Windows). */
  displayAdapters?: () => Promise<string[]>;
  /** Adapter memory in MB by adapter name (registry qwMemorySize), for AMD/Intel where nvidia-smi has nothing. */
  adapterMemory?: () => Promise<Record<string, number>>;
  disk?: (dir: string) => Promise<number | null>;
  modelChoices?: () => Promise<ModelChoices>;
  registryEntries?: () => EngineConfigEntry[];
  driverFound?: () => boolean;
  ramTotalMb?: () => number;
  ramFreeMb?: () => number;
  cpuCores?: () => number;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  /** Listening ports of known engine programs (engineDiscovery.ts). */
  listeners?: () => Promise<Listener[]>;
  creative?: () => Promise<CreativeScan>;
}

export interface ProbeInput {
  dataDir?: string | null;
  /** The model the app has selected: a local ref, `__auto__`, or null for none. */
  selectedModel?: string | null;
  workspaceFolder?: string | null;
  /** The host's own speech detection; Core cannot see the host's runtime folder. */
  voice?: 'ready' | 'missing' | 'unknown';
}

/** Races a promise against a timer so a probe that never settles still ends. */
export function bounded<T>(work: Promise<T>, ms: number, onTimeout: T): Promise<{ value: T; timedOut: boolean }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ value: onTimeout, timedOut: true }), ms);
    timer.unref?.();
    work.then((value) => { clearTimeout(timer); resolve({ value, timedOut: false }); }, () => { clearTimeout(timer); resolve({ value: onTimeout, timedOut: false }); });
  });
}

/** Well-known local engines and where they listen by default. */
export const DEFAULT_ENGINE_CANDIDATES: ReadonlyArray<{ id: string; label: string; baseUrl: string; style: 'ollama' | 'openai' }> = [
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', style: 'ollama' },
  { id: 'lm-studio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', style: 'openai' },
  { id: 'llama-cpp', label: 'llama.cpp server', baseUrl: 'http://127.0.0.1:8080', style: 'openai' },
  { id: 'vllm', label: 'vLLM', baseUrl: 'http://127.0.0.1:8000', style: 'openai' },
  { id: 'jan', label: 'Jan', baseUrl: 'http://127.0.0.1:1337', style: 'openai' },
];

const originKey = (url: string): string => {
  try { const u = new URL(url); return `${u.hostname === 'localhost' ? '127.0.0.1' : u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`; } catch { return url; }
};

async function getJson(f: typeof fetch, url: string, ms: number): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  timer.unref?.();
  try {
    const res = await f(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function probeEngine(
  f: typeof fetch,
  c: { id: string; label: string; baseUrl: string; style: 'ollama' | 'openai'; registered: boolean },
  ms: number,
): Promise<EngineFound> {
  const base = c.baseUrl.replace(/\/+$/, '');
  const work = (async (): Promise<{ models: string[] } | null> => {
    if (c.style === 'ollama') {
      await getJson(f, `${base}/api/version`, ms);
      const tags = await getJson(f, `${base}/api/tags`, ms).catch(() => null) as { models?: Array<{ name?: string }> } | null;
      return { models: (tags?.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean) };
    }
    try {
      const body = await getJson(f, `${base}/v1/models`, ms) as { data?: Array<{ id?: string }> };
      return { models: (body.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean) };
    } catch {
      // llama.cpp servers that predate /v1/models answer /props when a model is loaded.
      const props = await getJson(f, `${base}/props`, ms) as { model_alias?: string; model_path?: string };
      const name = props.model_alias || (props.model_path ? String(props.model_path).split(/[\\/]/).pop() : '');
      return { models: name ? [String(name)] : [] };
    }
  })();
  // The 250 ms grace lets the fetch's own abort answer first; the race still ends a fetch that ignores its signal.
  const { value, timedOut } = await bounded(work, ms + 250, null);
  let kind: EngineFound['kind'] = c.style === 'ollama' ? 'ollama' : 'openai';
  // llama-swap speaks the same /v1 as llama.cpp; only /running tells them apart, so a swap on 8080 is not called llama.cpp.
  if (value !== null && c.style === 'openai' && !c.registered) {
    const running = await bounded(getJson(f, `${base}/running`, ms), ms + 250, null);
    if (Array.isArray((running.value as { running?: unknown } | null)?.running)) kind = 'llama-swap';
  }
  const named = kind === 'llama-swap' && !c.registered ? { id: `llama-swap-${originKey(base).split(':').pop()}`, label: 'llama-swap' } : { id: c.id, label: c.label };
  return { ...named, kind, baseUrl: base, reachable: value !== null, timedOut: timedOut && value === null, models: value?.models ?? [], registered: c.registered };
}

/** Windows display adapter names (bounded, async). Used only to name a non-NVIDIA GPU. */
export function queryDisplayAdapters(ms: number): Promise<string[]> {
  // Through Core's sanctioned PowerShell runner (kill switch, sanitized environment, bounded): no direct child_process here.
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string[]) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish([]), ms + 250);
    timer.unref?.();
    runPowerShellScript('(Get-CimInstance Win32_VideoController).Name', { timeoutMs: ms, maxOutputChars: 4_000 })
      .then((r) => finish(r.exitCode === 0 ? String(r.output).split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^\[timed out/.test(s)) : []))
      .catch(() => finish([]));
  });
}

/**
 * Adapter memory in MB by adapter name, from the 64-bit HardwareInformation.qwMemorySize in the display class key (read only).
 * Win32_VideoController.AdapterRAM is a 32-bit field that tops out at 4 GB, so it is only the fallback.
 */
export function queryAdapterMemory(ms: number): Promise<Record<string, number>> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Record<string, number>) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish({}), ms + 250);
    timer.unref?.();
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      '$o = @{}',
      'foreach ($k in Get-ChildItem "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}") { $p = Get-ItemProperty $k.PSPath; $n = [string]$p.DriverDesc; $m = $p."HardwareInformation.qwMemorySize"; if ($n -and $m) { $o[$n] = [math]::Round([double]$m / 1MB) } }',
      'foreach ($v in Get-CimInstance Win32_VideoController) { if ($v.Name -and $v.AdapterRAM -and -not $o.ContainsKey($v.Name)) { $o[$v.Name] = [math]::Round([double]$v.AdapterRAM / 1MB) } }',
      '$o | ConvertTo-Json -Compress',
    ].join('\n');
    runPowerShellScript(script, { timeoutMs: ms, maxOutputChars: 4_000 })
      .then((r) => { try { const j = JSON.parse(String(r.output)) as Record<string, number>; finish(r.exitCode === 0 ? j : {}); } catch { finish({}); } })
      .catch(() => finish({}));
  });
}

export function gpuVendorOf(name: string): HardwareFacts['gpu']['vendor'] {
  const n = name.toLowerCase();
  if (/nvidia|geforce|rtx|quadro/.test(n)) return 'nvidia';
  if (/amd|radeon/.test(n)) return 'amd';
  if (/intel|arc\b|iris|uhd/.test(n)) return 'intel';
  if (/apple/.test(n)) return 'apple';
  if (/basic display|remote|virtual|hyper-v|vmware|microsoft/.test(n)) return 'none';
  return 'other';
}

async function statfsFree(dir: string): Promise<number | null> {
  try {
    const s = await fs.promises.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}

export async function probeSetupReadiness(input: ProbeInput = {}, deps: ProbeDeps = {}): Promise<SetupReadiness> {
  const ms = deps.timeoutMs ?? PROBE_TIMEOUT_MS;
  const f = deps.fetch ?? fetch;
  const platform = deps.platform ?? process.platform;
  const registry = (deps.registryEntries ?? (() => getActiveEngineConfig().entries))();

  // Candidates: the registry's own engines first (they win on a shared address), then the well-known defaults.
  const seen = new Set<string>();
  const candidates: Array<{ id: string; label: string; baseUrl: string; style: 'ollama' | 'openai'; registered: boolean }> = [];
  for (const e of registry) {
    const key = originKey(e.baseUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ id: e.id, label: e.label ?? e.id, baseUrl: e.baseUrl, style: e.kind === 'ollama' ? 'ollama' : 'openai', registered: true });
  }
  for (const d of DEFAULT_ENGINE_CANDIDATES) {
    const key = originKey(d.baseUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ ...d, registered: false });
  }

  const dataDir = input.dataDir || os.homedir();
  const adapterMem = deps.adapterMemory ?? (deps.displayAdapters ? async () => ({} as Record<string, number>) : () => queryAdapterMemory(ms));
  // Engines on other ports: a known engine program's listening socket is one more address to ask, never a finding by itself.
  const listeners = deps.listeners ?? (deps.fetch || platform !== 'win32' ? async () => [] as Listener[] : () => cachedEngineListeners(DISCOVERY_TIMEOUT_MS));
  const probeAll = async (): Promise<EngineFound[]> => {
    const [first, found] = await Promise.all([
      Promise.all(candidates.map((c) => probeEngine(f, c, ms))),
      bounded(listeners(), DISCOVERY_TIMEOUT_MS + 250, [] as Listener[]),
    ]);
    const extra = engineListeners(found.value).filter((d) => !seen.has(originKey(d.baseUrl)));
    const more = await Promise.all(extra.map((d) => probeEngine(f, { ...d, registered: false }, ms)));
    // A program on a usual port is what its process says it is (LM Studio on 8080 is not "llama.cpp server").
    const named = new Map(engineListeners(found.value).map((d) => [originKey(d.baseUrl), d]));
    const usual = first.map((e) => {
      const d = named.get(originKey(e.baseUrl));
      if (!d || e.registered || !e.reachable || e.kind === 'llama-swap' || d.id.startsWith(`${e.id}-`)) return e;
      return { ...e, id: d.id, label: d.label };
    });
    return [...usual, ...more.filter((e) => e.reachable)];
  };
  const creative = deps.creative ?? (deps.fetch ? async (): Promise<CreativeScan> => ({ tools: [], installedEngines: [] }) : () => cachedCreativeScan());
  const [engines, gpuRes, adaptersRes, memRes, diskRes, choicesRes, creativeRes] = await Promise.all([
    probeAll(),
    bounded((deps.gpu ?? (() => detectGpuAsync()))(), ms, null),
    platform === 'win32' ? bounded((deps.displayAdapters ?? (() => queryDisplayAdapters(ms)))(), ms, [] as string[]) : Promise.resolve({ value: [] as string[], timedOut: false }),
    platform === 'win32' ? bounded(adapterMem(), ms, {} as Record<string, number>) : Promise.resolve({ value: {} as Record<string, number>, timedOut: false }),
    bounded((deps.disk ?? statfsFree)(dataDir), ms, null),
    bounded((deps.modelChoices ?? (() => listModelChoices()))(), ms * 2, null as ModelChoices | null),
    bounded(creative(), DISCOVERY_TIMEOUT_MS + 250, { tools: [], installedEngines: [] } as CreativeScan),
  ]);

  const gpuInfo = gpuRes.value;
  const adapters = adaptersRes.value;
  let gpu: HardwareFacts['gpu'];
  if (gpuInfo) gpu = { vendor: 'nvidia', name: gpuInfo.name, vramMb: gpuInfo.totalVramMb };
  else {
    const real = adapters.find((a) => gpuVendorOf(a) !== 'none');
    const mem = real ? memRes.value[real] : undefined;
    gpu = real ? { vendor: gpuVendorOf(real), name: real, vramMb: mem && mem > 0 ? mem : null }
      : { vendor: adapters.length || platform !== 'win32' ? 'none' : 'unknown', name: null, vramMb: null };
  }
  const hardware: HardwareFacts = {
    gpu,
    ramTotalMb: Math.round((deps.ramTotalMb ?? (() => os.totalmem() / 1048576))()),
    ramFreeMb: Math.round((deps.ramFreeMb ?? (() => os.freemem() / 1048576))()),
    diskFreeBytes: diskRes.value,
    cpuLogicalCores: (deps.cpuCores ?? (() => os.cpus().length))(),
    // A GPU counts when its memory is known: nvidia-smi, or the adapter's own memory size on AMD/Intel; otherwise the speed note stays honest.
    cpuOnly: gpu.vendor !== 'nvidia' && !(gpu.vramMb && gpu.vramMb >= 2048),
  };

  const choices = choicesRes.value;
  const labelOf = new Map((choices?.engines ?? []).map((e) => [e.id, e.label]));
  const usableModels: UsableModel[] = (choices?.choices ?? [])
    .filter((c) => c.selectable && c.kind !== 'embedding' && !c.advanced)
    .map((c, i) => ({ c, i, rank: setupRank(c) })).sort((a, b) => a.rank - b.rank || a.i - b.i).map(({ c }) => c)
    .map((c) => ({ ref: c.ref || localModelRef(c.engine, c.model), engine: c.engine, engineLabel: labelOf.get(c.engine) ?? c.engine, model: c.model, ...(c.note ? { note: c.note } : {}) }));

  const selected = input.selectedModel ?? null;
  const auto = selected === '__auto__';
  const selectedUsable = auto ? Boolean(choices?.auto.selectable)
    : selected ? usableModels.some((m) => m.ref === selected)
    : false;

  const folder = input.workspaceFolder?.trim() || null;
  const suggested = `${os.homedir()}\\Documents\\Pandesh`;
  const workspace = { folder, exists: Boolean(folder && fs.existsSync(folder)), suggested, suggestedExists: fs.existsSync(suggested) };
  const computerControl = { driverFound: platform === 'win32' && (deps.driverFound ?? (() => resolveCuaDriverBin() !== null))() };
  const voice = { state: input.voice ?? 'unknown' as const };

  const items = buildItems({ hardware, engines, usableModels, selectedUsable, selected, workspace, computerControl, voice });
  const verdict: Verdict = items.some((i) => i.severity === 'blocker') ? 'not_ready' : items.length ? 'partially_ready' : 'ready';
  return {
    at: new Date().toISOString(), verdict, hardware, engines, usableModels,
    model: { selected, usable: selectedUsable, auto }, workspace, computerControl, voice, items,
    tools: creativeRes.value.tools,
    installedEngines: creativeRes.value.installedEngines.filter((i) => !engines.some((e) => e.reachable && e.label === i.label)),
  };
}

/** Setup takes the first model of the list by itself: the one that is in memory already (nothing is loaded or pushed out for it), and a small or
 *  code-only one last. By name, the first was a mini model, and loading it threw the big one out (31 December 2026). */
export function setupRank(c: { model: string; loaded?: boolean; canUseTools?: boolean }): number {
  const params = Number(/(?<![\d.])(\d+(?:\.\d+)?)b(?![a-z\d])/i.exec(c.model)?.[1] ?? NaN);
  const small = /(?<![a-z])(?:mini|tiny|nano)(?![a-z])/i.test(c.model) || params < 4;
  return c.loaded ? 0 : (c.canUseTools === false ? 4 : 0) + (small ? 2 : 0) + (/coder/i.test(c.model) ? 1 : 0) + 1;
}

/** The list of problems, in plain words. Exported for tests. */
export function buildItems(s: Pick<SetupReadiness, 'hardware' | 'engines' | 'usableModels' | 'workspace' | 'computerControl' | 'voice'> & { selectedUsable: boolean; selected: string | null }): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  const running = s.engines.filter((e) => e.reachable);
  const registeredRunning = running.filter((e) => e.registered);
  if (s.usableModels.length === 0) {
    if (running.length === 0) {
      items.push({ id: 'no_engine_running', severity: 'blocker', title: 'No model engine is running', detail: 'Pandesh thinks with an AI model that runs on this PC, through a small program called an engine. None answered on this PC. If you already have one, start it; if not, you will need to get one.', fix: s.engines.some((e) => e.registered && !e.reachable) ? 'start_engine' : 'get_engine' });
    } else if (registeredRunning.length === 0) {
      items.push({ id: 'engine_not_connected', severity: 'blocker', title: `${running[0].label} is running, but Pandesh is not connected to it`, detail: 'Pandesh found an engine on this PC that it has not been set up to use yet.', fix: 'connect_engine' });
    } else {
      items.push({ id: 'no_model', severity: 'blocker', title: 'The engine has no chat model yet', detail: `${registeredRunning[0].label} is running but has no model Pandesh can chat with. A model has to be added to it first.`, fix: 'choose_model' });
    }
  } else if (!s.selectedUsable) {
    items.push({ id: 'no_model_selected', severity: 'blocker', title: 'No model is chosen yet', detail: 'Models are available on this PC. Pick the one Pandesh should use.', fix: 'choose_model' });
  }
  if (!s.workspace.folder || !s.workspace.exists) {
    items.push({ id: 'no_workspace', severity: 'advice', title: 'No workspace folder yet', detail: 'Pandesh keeps the files it makes in one folder you choose. Documents\\Pandesh is a good place.', fix: 'pick_workspace' });
  }
  if (s.hardware.diskFreeBytes !== null && s.hardware.diskFreeBytes < LOW_DISK_BYTES) {
    items.push({ id: 'low_disk', severity: 'advice', title: 'Little free disk space', detail: 'Under 10 GB is free on the drive Pandesh uses. Models are several gigabytes each.', fix: 'free_disk' });
  }
  if (!s.computerControl.driverFound) {
    items.push({ id: 'no_computer_control', severity: 'advice', title: 'Computer control is not set up', detail: 'Without it Pandesh cannot click and type in other apps for you. Everything else works.', fix: 'set_up_computer_control' });
  }
  if (s.voice.state === 'missing') {
    items.push({ id: 'no_voice', severity: 'advice', title: 'Voice is not set up', detail: 'Pandesh cannot speak replies yet. Typing works as normal.', fix: 'set_up_voice' });
  }
  return items;
}
