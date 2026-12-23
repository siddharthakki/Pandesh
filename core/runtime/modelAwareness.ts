/**
 * Pandesh's live knowledge of the models on this PC: which are installed, which are loaded right now, which one is
 * active for this turn, what each can do, and whether it fits this PC's graphics memory.
 *
 * It adds no inventory of its own. Installed models and their capabilities come from `localInstalledModels` (Ollama's
 * own /api/tags + /api/show, the same data `capabilityInventory` and escalation already use); this module adds only
 * what those do not carry: what is loaded right now (/api/ps) and which model is selected.
 *
 * Six words are kept apart, because blurring them is how a model comes to promise what it cannot do:
 *   installed   the model is on this PC
 *   loaded      it is in memory right now (using it costs no load)
 *   selected    it is the model running this turn
 *   available   the model server answers
 *   usable      it reports the capability a task needs and fits this PC's graphics memory
 *   authorized  the user permits the action. NOT a property of a model: a model that can see is not permitted to read a
 *               private screen, and a model that can call tools is not permitted to call them. Authorization stays
 *               with the approval gates; nothing in this module grants, widens or replaces one.
 */
import { detectGpuAsync, type GpuInfo } from './hardwareCapacity';
import { gpuBudgetBytes } from './ollamaModelInfo';
import { localInstalledModels, type InstalledModel } from './escalation';
import { APPROVED_LOCAL_MODELS, isApprovedLocalModel } from '../shared/approvedModels';
import { defaultOllamaUrl } from './inference/gatewayConfig';
import { isNonOllamaLocalRef } from './inference/engineRegistry';

/** Models never chosen automatically: modified "uncensored" variants are the owner's to pick by hand. */
const NOT_AUTO = /abliterat|uncensor|heretic|jailbr/i;
/** Build 250: the same rule for the menu: such a model is listed apart, as an advanced, manual-only pick, on any engine. */
export function isManualOnlyModel(name: string): boolean {
  return NOT_AUTO.test(name);
}

export interface ModelFact {
  name: string;
  paramsB?: number;
  capabilities: string[];
  canSee: boolean;
  canUseTools: boolean;
  isEmbedding: boolean;
  /** GPU memory it needs at Pandesh's context size; undefined when unknown. */
  estimatedBytes?: number;
  loaded: boolean;
  /** Bytes of GPU memory it occupies right now (loaded models only). */
  vramBytes?: number;
  /** Ollama's measured total size and context for a loaded model (not an estimate). */
  loadedInfo?: { sizeBytes: number; vramBytes: number; contextLength?: number };
  /** Its memory need in parts, for the fit report. */
  memory?: InstalledModel['memory'];
  selected: boolean;
  /** True/false when its size and the GPU budget are known, null when not. */
  fitsGpu: boolean | null;
  /** False for models only the owner may pick by hand. */
  autoEligible: boolean;
}

export interface ModelSnapshot {
  at: string;
  /** The model server answered. When false, nothing else here is known. */
  available: boolean;
  gpu: GpuInfo | null;
  budgetBytes?: number;
  /** The model running this turn, when known. */
  selected: string | null;
  /** 'cloud' when the turn runs on a cloud model the user picked: its abilities are not listed here. */
  selectedKind: 'local' | 'cloud' | 'unknown';
  models: ModelFact[];
  /** DR-13: the context a loaded engine model really runs with (llama.cpp /props), by model reference. */
  effectiveContexts?: Record<string, EffectiveContext>;
}

export interface SnapshotOptions {
  baseUrl?: string;
  selectedModel?: string | null;
  /** 'ollama' (or undefined) is local; anything else is a cloud provider. */
  provider?: string | null;
  fetchFn?: typeof fetch;
  gpu?: GpuInfo | null;
  /** Test seam: replaces the installed-model lookup. */
  installed?: () => Promise<InstalledModel[] | undefined>;
  /** The owner-approved local models (C1); defaults to the production list. */
  approved?: readonly string[];
  now?: () => number;
}

const SNAPSHOT_TTL_MS = 8_000;
let cache: { key: string; at: number; value: ModelSnapshot } | null = null;
let lastActive: { name: string; kind: 'local' | 'cloud' } | null = null;

/** Records the model a turn runs on, so a tool that explains capabilities can say which one is active. */
export function noteActiveModel(name: string | null | undefined, provider?: string | null): void {
  if (!name) return;
  // A model on another local engine (llama-swap#..., Qwen4 on Strata) is local, whatever provider id it runs under.
  // Build 326: this only says which model is active. Selecting a model is not owning it; ownership is recorded by
  // noteLoadedByPandesh, only after Pandesh saw the model absent and loaded it.
  lastActive = { name, kind: provider && provider !== 'ollama' && !isNonOllamaLocalRef(name) ? 'cloud' : 'local' };
}

/**
 * DR-2 (Build 326 rule): the local models Pandesh itself LOADED in this process (engine references: `llama-swap#key`, or a
 * bare Ollama id): it saw the model not resident on its engine, then loaded it. A hand-over, an escalation release, the
 * creative room and a parked-turn release may unload only these. A model that was already resident when Pandesh went to
 * load it belongs to whoever loaded it, even when a turn selects it. A restart empties the record, which fails safe.
 * Bounded; the oldest entries drop out.
 */
const PANDESH_REF_LIMIT = 16;
const pandeshRefs = new Map<string, number>();
export function notePandeshModel(ref: string | null | undefined, now: number = Date.now()): void {
  if (!ref) return;
  pandeshRefs.delete(ref);
  pandeshRefs.set(ref, now);
  while (pandeshRefs.size > PANDESH_REF_LIMIT) pandeshRefs.delete(pandeshRefs.keys().next().value as string);
}
export function pandeshModelRefs(): string[] { return [...pandeshRefs.keys()]; }
/** Pandesh unloaded this model: it is no longer Pandesh's to unload again (the next load decides afresh). */
export function forgetPandeshModel(ref: string | null | undefined): void { if (ref) pandeshRefs.delete(ref); }

const sameModelName = (a: string, b: string) => a === b || a === `${b}:latest` || b === `${a}:latest`;
/**
 * Build 326: records `ref` as Pandesh's own only when the engine's resident list, read BEFORE the load, was known and did
 * not hold `model`. An unreadable list (undefined) or a model already resident records nothing; an existing record from an
 * earlier Pandesh load stays. Call it after the load succeeded. Returns whether it recorded.
 */
export function noteLoadedByPandesh(ref: string, model: string, residentBefore: readonly string[] | undefined): boolean {
  if (!residentBefore || residentBefore.some((r) => sameModelName(r, model))) return false;
  notePandeshModel(ref);
  return true;
}

/**
 * DR-13: the context a loaded llama.cpp-style model REALLY runs with (its /props n_ctx), by model reference. The
 * configured value is only what Pandesh asked for; a note says when the two differ. Never a refusal.
 */
export interface EffectiveContext { effective: number; configured?: number; note?: string; at: number }
const contextNotes = new Map<string, EffectiveContext>();
export function recordEffectiveContext(ref: string, effective: number, configured?: number, now: number = Date.now()): EffectiveContext {
  const differs = configured != null && configured > 0 && configured !== effective;
  const entry: EffectiveContext = {
    effective, ...(configured != null ? { configured } : {}), at: now,
    ...(differs ? { note: `${ref} runs with a ${effective}-token context, not the configured ${configured}` } : {}),
  };
  contextNotes.set(ref, entry);
  return entry;
}
export function effectiveContextOf(ref: string): EffectiveContext | undefined { return contextNotes.get(ref); }
export function effectiveContexts(): Record<string, EffectiveContext> { return Object.fromEntries(contextNotes); }
/** The model the current turn runs on, as the chat engine noted it (null before any turn). */
export function activeModel(): { name: string; kind: 'local' | 'cloud' } | null { return lastActive; }
export function clearModelAwarenessCache(): void { cache = null; lastActive = null; pandeshRefs.clear(); contextNotes.clear(); }

interface LoadedEntry { sizeBytes: number; vramBytes: number; contextLength?: number }

function factOf(m: InstalledModel, loaded: Map<string, LoadedEntry>, selected: string | null, budget: number | undefined, approved: readonly string[]): ModelFact {
  const caps = m.capabilities;
  const isEmbedding = caps.includes('embedding') || /embed|rerank/i.test(m.name);
  return {
    name: m.name,
    ...(m.paramsB !== undefined ? { paramsB: m.paramsB } : {}),
    capabilities: caps,
    canSee: caps.includes('vision'),
    canUseTools: caps.includes('tools'),
    isEmbedding,
    ...(m.estimatedBytes !== undefined ? { estimatedBytes: m.estimatedBytes } : {}),
    loaded: loaded.has(m.name),
    ...(loaded.has(m.name) ? { vramBytes: loaded.get(m.name)!.vramBytes, loadedInfo: loaded.get(m.name)! } : {}),
    ...(m.memory ? { memory: m.memory } : {}),
    selected: selected !== null && m.name === selected,
    fitsGpu: fitsFor(m, loaded.get(m.name), budget),
    // C1 (Build 236): an approved model, or the one the user picked by hand (a modified variant only ever by hand).
    autoEligible: !isEmbedding && ((isApprovedLocalModel(m.name, approved) && !NOT_AUTO.test(m.name)) || (selected !== null && m.name === selected && !NOT_AUTO.test(m.name))),
  };
}

/**
 * G (Build 236): a loaded model is measured, not estimated. Fully in graphics memory at Pandesh's context size, it fits;
 * already partly on the CPU, it is a partial offload (false, with that wording), never "larger than the budget" by estimate.
 */
function fitsFor(m: InstalledModel, loaded: LoadedEntry | undefined, budget: number | undefined): boolean | null {
  if (loaded && loaded.sizeBytes > 0) {
    if (loaded.vramBytes < loaded.sizeBytes) return false;
    if ((loaded.contextLength ?? 0) >= 32_768) return true;
    if (budget === undefined) return null;
    const kv32 = m.memory?.kvByCtx.find((k) => k.ctx === 32_768)?.bytes;
    const growth = kv32 === undefined ? 0 : Math.max(0, kv32 * (1 - (loaded.contextLength ?? 0) / 32_768));
    return loaded.sizeBytes + growth <= budget;
  }
  return m.estimatedBytes !== undefined && budget !== undefined ? m.estimatedBytes <= budget : null;
}

/** What is true about the models on this PC right now. Cached for a few seconds so one turn asks Ollama once. */
export async function snapshotModels(options: SnapshotOptions = {}): Promise<ModelSnapshot> {
  const now = (options.now ?? Date.now)();
  const root = (options.baseUrl ?? defaultOllamaUrl()).replace(/\/v1\/?$/, '').replace(/\/$/, '');
  const selectedName = options.selectedModel ?? lastActive?.name ?? null;
  const kind: ModelSnapshot['selectedKind'] = options.provider !== undefined && options.provider !== null
    ? (options.provider === 'ollama' ? 'local' : 'cloud')
    : (lastActive && selectedName === lastActive.name ? lastActive.kind : 'unknown');
  const key = `${root}|${selectedName}|${kind}`;
  if (!options.installed && !options.fetchFn && cache && cache.key === key && now - cache.at < SNAPSHOT_TTL_MS) return cache.value;
  const gpu = options.gpu !== undefined ? options.gpu : await detectGpuAsync();
  const budget = gpuBudgetBytes(gpu?.totalVramMb);
  const installed = await (options.installed ? options.installed() : localInstalledModels(root));
  let snapshot: ModelSnapshot;
  if (!installed) {
    snapshot = { at: new Date(now).toISOString(), available: false, gpu, ...(budget !== undefined ? { budgetBytes: budget } : {}), selected: selectedName, selectedKind: kind, models: [] };
  } else {
    const loaded = new Map<string, LoadedEntry>();
    try {
      const res = await (options.fetchFn ?? fetch)(`${root}/api/ps`, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) for (const m of ((await res.json()) as { models?: Array<{ name?: string; size?: number; size_vram?: number; context_length?: number }> }).models ?? []) {
        if (m.name) loaded.set(m.name, { sizeBytes: Number(m.size ?? 0), vramBytes: Number(m.size_vram ?? 0), ...(Number(m.context_length) > 0 ? { contextLength: Number(m.context_length) } : {}) });
      }
    } catch { /* unknown what is loaded: every model reads as not loaded */ }
    const localSelected = kind === 'cloud' ? null : selectedName;
    snapshot = {
      at: new Date(now).toISOString(), available: true, gpu, ...(budget !== undefined ? { budgetBytes: budget } : {}),
      selected: selectedName, selectedKind: kind,
      models: installed.map((m) => factOf(m, loaded, localSelected, budget, options.approved ?? APPROVED_LOCAL_MODELS)),
    };
  }
  const effective = effectiveContexts();
  if (Object.keys(effective).length) snapshot = { ...snapshot, effectiveContexts: effective };
  if (!options.installed && !options.fetchFn) cache = { key, at: now, value: snapshot };
  return snapshot;
}

export interface ModelNeed { vision?: boolean; tools?: boolean; /** Models that have been asked already: another opinion is wanted. */ not?: readonly string[] }
export type ModelChoice =
  | { model: string; why: string; willLoad: boolean; alternatives: Array<{ name: string; whyNot: string }> }
  | { model: null; why: string; alternatives: Array<{ name: string; whyNot: string }> };

const needText = (n: ModelNeed) => [n.vision ? 'read images' : '', n.tools ? 'call tools' : ''].filter(Boolean).join(' and ') || 'chat';

/**
 * The local model that should do a job: the selected one if it already can (nothing is loaded), then one that is
 * already loaded, then the smallest that fits graphics memory. Only local models are ever returned: a private image or
 * text is never routed to a cloud model by this function.
 */
export function chooseModel(snap: ModelSnapshot, need: ModelNeed): ModelChoice {
  const alternatives: Array<{ name: string; whyNot: string }> = [];
  if (!snap.available) return { model: null, why: 'the local model server (Ollama) did not answer, so no installed model is known', alternatives };
  const ok: ModelFact[] = [];
  for (const m of snap.models) {
    if (m.isEmbedding) { alternatives.push({ name: m.name, whyNot: 'an embedding model, not a chat model' }); continue; }
    if (need.not?.includes(m.name)) { alternatives.push({ name: m.name, whyNot: 'was asked already' }); continue; }
    if (!m.autoEligible) { alternatives.push({ name: m.name, whyNot: NOT_AUTO.test(m.name) ? 'a modified variant that only the owner picks by hand' : 'not on the approved model list (the owner can pick it by hand)' }); continue; }
    if (need.vision && !m.canSee) { alternatives.push({ name: m.name, whyNot: 'does not report the vision capability' }); continue; }
    if (need.tools && !m.canUseTools) { alternatives.push({ name: m.name, whyNot: 'does not report tool use' }); continue; }
    ok.push(m);
  }
  if (ok.length === 0) {
    const have = snap.models.filter((m) => !m.isEmbedding).map((m) => m.name);
    return { model: null, why: `no ${need.not?.length ? 'other ' : ''}installed local model can ${needText(need)}${have.length ? ` (installed: ${have.join(', ')})` : ''}`, alternatives };
  }
  const size = (m: ModelFact) => m.estimatedBytes ?? Number.POSITIVE_INFINITY;
  // Selected first (the user's own pick), then a loaded model that fits (free to use and fast). A loaded model that is
  // larger than graphics memory runs partly on the CPU (measured: 237 s for one screenshot), so it ranks below a fitting
  // model that would have to be loaded.
  const rank = (m: ModelFact) => [m.selected ? 0 : 1, m.loaded && m.fitsGpu !== false ? 0 : 1, m.fitsGpu === false ? 1 : 0, m.loaded ? 0 : 1, size(m)];
  ok.sort((a, b) => { const ra = rank(a), rb = rank(b); for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]; return 0; });
  const best = ok[0];
  for (const m of ok.slice(1)) alternatives.push({ name: m.name, whyNot: m.loaded ? 'also able, but the chosen model ranks higher' : 'also able, but not loaded or larger than the chosen one' });
  const why = best.selected ? `${best.name} is the active model and can ${needText(need)}: nothing needs to be loaded`
    : best.loaded ? `${best.name} is already loaded and can ${needText(need)}: nothing new is loaded`
      : best.fitsGpu === false ? `${best.name} can ${needText(need)} but is larger than this PC's graphics-memory budget, so it will run partly on the CPU and load slowly`
        : `${best.name} can ${needText(need)}${best.fitsGpu ? ' and fits this PC\'s graphics memory' : ''}; it is not loaded yet, so using it loads it`;
  return { model: best.name, why, willLoad: !best.loaded && !best.selected, alternatives };
}

const gb = (b?: number) => (b === undefined ? '?' : `${(b / 1e9).toFixed(1)} GB`);
const abilities = (m: ModelFact) => [m.canSee ? 'sees images' : '', m.canUseTools ? 'uses tools' : '', m.capabilities.includes('thinking') ? 'reasons' : '', m.capabilities.includes('audio') ? 'hears audio' : ''].filter(Boolean).join(', ') || 'chat only';

/** The compact, model-facing summary. Detail is on demand (capability_explain). */
export function renderModelSummary(snap: ModelSnapshot): string {
  if (!snap.available) return 'MODELS ON THIS PC: the local model server did not answer just now, so which models are installed or loaded is not known. Do not promise one.';
  const lines: string[] = ['MODELS ON THIS PC (live):'];
  const active = snap.models.find((m) => m.selected);
  if (snap.selectedKind === 'cloud' && snap.selected) lines.push(`- Active: ${snap.selected} (a cloud model the user picked; its abilities are not listed here; private files, screens and messages are never given to it).`);
  else if (active) lines.push(`- Active: ${active.name}${active.loaded ? ' (loaded)' : ''} — ${abilities(active)}.`);
  // Build 250: `<engine>#<model>` runs on another local engine; it is never in Ollama's list, and that is not a fault.
  else if (snap.selected && snap.selected.indexOf('#') > 0) lines.push(`- Active: ${snap.selected.slice(snap.selected.indexOf('#') + 1)} on the local engine ${snap.selected.slice(0, snap.selected.indexOf('#'))} (not an Ollama model; the list below is Ollama's).`);
  else if (snap.selected) lines.push(`- Active: ${snap.selected} (not found among the installed models).`);
  const others = snap.models.filter((m) => !m.selected && m.autoEligible);
  const seers = others.filter((m) => m.canSee);
  if (seers.length) lines.push(`- Also able to read images: ${seers.map((m) => `${m.name} (${gb(m.estimatedBytes)}${m.loaded ? ', loaded' : ', not loaded'})`).join(', ')}.`);
  const loadedOthers = others.filter((m) => m.loaded && !m.canSee);
  if (loadedOthers.length) lines.push(`- Also loaded: ${loadedOthers.map((m) => m.name).join(', ')}.`);
  lines.push(`- ${others.length} other installed model(s); ask capability_explain for the full list, what fits, and why one would or would not be chosen.`);
  if (snap.gpu) lines.push(`- Graphics memory: ${snap.gpu.name}, ${(snap.gpu.totalVramMb / 1024).toFixed(0)} GB total, ${(snap.gpu.freeVramMb / 1024).toFixed(1)} GB free now.`);
  lines.push('A model being able to do something is not permission to: every tool still follows the user\'s approvals, and a private screenshot is read only by a local model.');
  return lines.join('\n');
}

/** The full account, for "what can you do / why can't you": per-model abilities, state, fit, and the reasoning of a choice. */
export function renderModelDetail(snap: ModelSnapshot, need?: ModelNeed): string {
  if (!snap.available) return 'The local model server (Ollama) did not answer, so installed and loaded models are unknown right now. Nothing here is promised.';
  const lines = [`Models (${snap.at})${snap.gpu ? ` — GPU ${snap.gpu.name}: ${(snap.gpu.totalVramMb / 1024).toFixed(0)} GB total, ${(snap.gpu.freeVramMb / 1024).toFixed(1)} GB free` : ' — no GPU detected'}`];
  for (const m of snap.models) {
    const states = [m.selected ? 'ACTIVE' : '', m.loaded ? `loaded (${gb(m.vramBytes)} in GPU memory)` : 'not loaded', m.fitsGpu === null ? 'fit unknown' : m.fitsGpu ? 'fits GPU' : 'larger than the GPU budget', m.autoEligible ? '' : 'owner-picked only'].filter(Boolean).join(', ');
    lines.push(`- ${m.name}: ${m.isEmbedding ? 'embedding model' : abilities(m)}; ${gb(m.estimatedBytes)}${m.paramsB ? `, ${m.paramsB}B` : ''}; ${states}`);
  }
  if (snap.selectedKind === 'cloud') lines.push(`The active model ${snap.selected} is a cloud model: it never receives private files, screens, messages or screenshots.`);
  for (const n of need ? [need] : [{ vision: true }, { tools: true }]) {
    const c = chooseModel(snap, n);
    lines.push(`To ${needText(n)}: ${c.model ? `use ${c.model} — ${c.why}` : c.why}.`);
  }
  lines.push('Abilities are not permissions: whether a tool may run, a screen may be captured or a message may be sent is decided by the user\'s approvals, never by what a model can do.');
  return lines.join('\n');
}

/** The model facts skill resolution needs, from the same snapshot: the active local model's abilities, or undefined when unknown or cloud. */
export function skillModelContext(snap: ModelSnapshot): { vision: boolean; tools: boolean } | undefined {
  if (snap.selectedKind === 'cloud') return undefined;
  const active = snap.models.find((m) => m.selected);
  return active ? { vision: active.canSee, tools: active.canUseTools } : undefined;
}

/** When the active model cannot do what a skill or task needs: which installed local model could, and why. Null when no switch is needed or possible. */
export function modelSwitchHint(snap: ModelSnapshot, need: ModelNeed): string | null {
  const choice = chooseModel(snap, need);
  if (choice.model === null) return `no installed local model can ${needText(need)}`;
  const active = snap.models.find((m) => m.selected);
  return active && active.name === choice.model ? null : `switch to ${choice.model}: ${choice.why}`;
}
