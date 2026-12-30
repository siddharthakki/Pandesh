/**
 * Build 249: the model menu and Core agree, because both use these rules. The desktop builds its menu from
 * listModelChoices(); a turn re-checks its local model with checkModelChoice() before anything loads. A rule added here
 * changes both at once.
 *
 * Rules (each from a place where Core refused or failed before):
 *  - the engine is configured and answers;
 *  - the model is installed on that engine;
 *  - not an embedding-only model (they cannot chat; Ollama answered /api/chat with an error);
 *  - Auto only when Ollama answers and an approved model is installed (modelRouting.routeModel refuses otherwise).
 * A model estimated too large for the GPU stays selectable (it runs, partly on the CPU), with that note as a hint.
 */
import { APPROVED_LOCAL_MODELS } from '../shared/approvedModels';
import { isManualOnlyModel, snapshotModels, type ModelFact, type ModelSnapshot } from './modelAwareness';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { classifyOpenAIModel, type EngineAdapter, type EngineModelInfo, type EngineModelKind } from './inference/engineAdapters';
import { getActiveEngineConfig, localModelRef, parseLocalModelRef, DEFAULT_LOCAL_ENGINE } from './inference/engineRegistry';

export type ModelChoiceCode = 'engine_not_configured' | 'engine_unreachable' | 'model_not_installed' | 'embedding_only' | 'not_servable' | 'auto_unavailable';

export interface ModelChoiceVerdict {
  selectable: boolean;
  code?: ModelChoiceCode;
  reason?: string;
}

export interface ModelChoiceEntry extends ModelChoiceVerdict {
  /** What the menu stores and a turn receives: a bare Ollama name or `<engine>#<model>`. */
  ref: string;
  engine: string;
  model: string;
  /** Absent when the engine cannot say what is loaded. */
  loaded?: boolean;
  /** Generic engines: chat, embedding or unqualified (the engine says nothing). */
  kind?: EngineModelKind;
  canSee?: boolean;
  canUseTools?: boolean;
  /** Shown beside a selectable model, e.g. that it runs partly on the CPU. */
  note?: string;
  /** Build 250: a modified (uncensored) variant: listed apart as advanced, picked by hand only, never by Auto. */
  advanced?: true;
}

export interface EngineView {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  reachable: boolean;
  modelCount: number;
  loaded: string[];
  /** 'unknown': the engine has no residency report, so `loaded` being empty means nothing. */
  residency?: 'known' | 'unknown';
}

export interface ModelChoices {
  at: string;
  auto: ModelChoiceVerdict;
  engines: EngineView[];
  choices: ModelChoiceEntry[];
  /** Engine configuration entries that were left out, with the reason. */
  problems: string[];
}

export interface ModelChoiceDeps {
  snapshot?: () => Promise<ModelSnapshot>;
  engine?: (id: string) => EngineAdapter | undefined;
  engineIds?: () => string[];
  labels?: () => Record<string, { label: string; kind: string; baseUrl: string }>;
  problems?: () => string[];
  approved?: readonly string[];
  /** The first pause before a silent engine is asked again (tests: 0). */
  pauseMs?: number;
}

const ENGINE_LIST_TIMEOUT_MS = 3_000;

function resolveDeps(deps: ModelChoiceDeps) {
  const coordinator = getActiveInferenceCoordinator();
  const config = getActiveEngineConfig();
  return {
    snapshot: deps.snapshot ?? (() => snapshotModels()),
    engine: deps.engine ?? ((id: string) => coordinator?.engine(id)),
    engineIds: deps.engineIds ?? (() => coordinator?.engineIds() ?? [DEFAULT_LOCAL_ENGINE]),
    labels: deps.labels ?? (() => Object.fromEntries(config.entries.map((e) => [e.id, { label: e.label ?? e.id, kind: e.kind, baseUrl: e.baseUrl }]))),
    problems: deps.problems ?? (() => config.problems),
    approved: deps.approved ?? APPROVED_LOCAL_MODELS,
    pauseMs: deps.pauseMs,
  };
}

/** The rule for one installed Ollama model. */
export function ollamaModelVerdict(fact: Pick<ModelFact, 'name' | 'isEmbedding'>): ModelChoiceVerdict {
  if (fact.isEmbedding) return { selectable: false, code: 'embedding_only', reason: `${fact.name} is an embedding model: it turns text into vectors and cannot chat` };
  return { selectable: true };
}

/** The rule for Auto. */
export function autoVerdict(snapshot: Pick<ModelSnapshot, 'available' | 'models'>, approved: readonly string[]): ModelChoiceVerdict {
  if (!snapshot.available) return { selectable: false, code: 'auto_unavailable', reason: 'Ollama is not answering, so Auto has no model to choose' };
  const installed = new Set(snapshot.models.map((m) => m.name));
  if (!approved.some((m) => installed.has(m))) return { selectable: false, code: 'auto_unavailable', reason: `none of the approved models is installed (${approved.join(', ')}); pick a model by hand` };
  return { selectable: true };
}

/**
 * The rule for one model on a generic engine (Build 249 review), from what the engine says about it: embedding-only is
 * refused like on Ollama; a model the engine says nothing about stays selectable, marked as not checked.
 */
export function engineModelVerdict(engineId: string, info: EngineModelInfo): ModelChoiceVerdict & { note?: string } {
  if (info.kind === 'embedding') return { selectable: false, code: 'embedding_only', reason: `${info.id} is an embedding model: it turns text into vectors and cannot chat` };
  if (info.kind === 'config_only') return { selectable: false, code: 'not_servable', reason: `${engineId} lists ${info.id} as a configuration entry with no capabilities: it cannot run this model itself` };
  if (info.kind === 'unqualified') return { selectable: true, note: `${engineId} does not say what this model can do: not yet checked for chat or tools` };
  return { selectable: true };
}

type EngineListing = { reachable: boolean; models: EngineModelInfo[]; loaded: string[]; residency: 'known' | 'unknown' };

async function engineModels(engine: EngineAdapter): Promise<EngineListing> {
  const deadline = () => new Promise<null>((resolve) => setTimeout(() => resolve(null), ENGINE_LIST_TIMEOUT_MS).unref?.());
  const listOnce = (): Promise<EngineModelInfo[] | null> => {
    const listing: Promise<EngineModelInfo[] | null> = engine.listModelInfoOrNull
      ? engine.listModelInfoOrNull()
      : (engine.listModelsOrNull ? engine.listModelsOrNull() : engine.listModels()).then((ids) => ids?.map((id) => classifyOpenAIModel({ id })) ?? null);
    return Promise.race([listing.catch(() => null), deadline()]);
  };
  // One more try before saying "not answering". 2026-12-08: llama-swap answered in 2 ms, but Core itself did not run for
  // 3.1 s right after the request went out, so the 3 s limit expired first and three of four turns on an engine model were
  // refused. An engine that really is down fails both tries (at once when nothing listens on its port).
  const listed = await listOnce() ?? await listOnce();
  if (!listed) return { reachable: false, models: [], loaded: [], residency: 'unknown' };
  const resident = await Promise.race([engine.resident().catch(() => undefined), deadline().then(() => undefined)]);
  // An engine that cannot report what is loaded says "unknown", never "nothing loaded".
  return { reachable: true, models: listed, loaded: (resident ?? []).map((r) => r.model), residency: resident ? 'known' : 'unknown' };
}

/** Every model a person could pick, on every configured engine, each with Core's verdict. */
export async function listModelChoices(deps: ModelChoiceDeps = {}): Promise<ModelChoices> {
  const d = resolveDeps(deps);
  const labels = d.labels();
  const engines: EngineView[] = [];
  const choices: ModelChoiceEntry[] = [];
  const snapshot = await d.snapshot();
  const ollamaInfo = labels[DEFAULT_LOCAL_ENGINE] ?? { label: 'Ollama', kind: 'ollama', baseUrl: '' };
  engines.push({ id: DEFAULT_LOCAL_ENGINE, label: ollamaInfo.label, kind: 'ollama', baseUrl: ollamaInfo.baseUrl, reachable: snapshot.available, modelCount: snapshot.models.length, loaded: snapshot.models.filter((m) => m.loaded).map((m) => m.name), residency: snapshot.available ? 'known' : 'unknown' });
  for (const m of snapshot.models) {
    choices.push({
      ref: m.name, engine: DEFAULT_LOCAL_ENGINE, model: m.name, loaded: m.loaded, canSee: m.canSee, canUseTools: m.canUseTools,
      ...ollamaModelVerdict(m),
      ...(m.fitsGpu === false && !m.isEmbedding ? { note: 'estimated larger than the GPU memory Pandesh uses: it may run partly on the CPU, slower' } : {}),
      ...(isManualOnlyModel(m.name) ? { advanced: true as const } : {}),
    });
  }
  const others = d.engineIds().filter((id) => id !== DEFAULT_LOCAL_ENGINE);
  const listed = await Promise.all(others.map(async (id) => {
    const engine = d.engine(id);
    const none: EngineListing = { reachable: false, models: [], loaded: [], residency: 'unknown' };
    return { id, result: engine ? await engineModels(engine) : none };
  }));
  for (const { id, result } of listed) {
    const info = labels[id] ?? { label: id, kind: 'openai', baseUrl: '' };
    engines.push({ id, label: info.label, kind: info.kind, baseUrl: info.baseUrl, reachable: result.reachable, modelCount: result.models.length, loaded: result.loaded, residency: result.residency });
    for (const m of result.models) {
      const verdict = engineModelVerdict(id, m);
      choices.push({
        ref: localModelRef(id, m.id), engine: id, model: m.id, kind: m.kind,
        ...(result.residency === 'known' ? { loaded: result.loaded.includes(m.id) } : {}),
        ...(m.tools ? { canUseTools: true } : {}),
        ...verdict,
        ...(isManualOnlyModel(m.id) ? { advanced: true as const } : {}),
      });
    }
  }
  return { at: new Date().toISOString(), auto: autoVerdict(snapshot, d.approved), engines, choices, problems: d.problems() };
}

/**
 * Core's verdict on one local model reference, with the same rules as the menu, reading only the engine it names.
 * Used by a turn before it loads anything, so a pick the menu would grey out is refused with the same code.
 */
export async function checkModelChoice(ref: string, deps: ModelChoiceDeps = {}): Promise<ModelChoiceVerdict> {
  const d = resolveDeps(deps);
  const { engine: engineId, model } = parseLocalModelRef(ref);
  if (engineId === DEFAULT_LOCAL_ENGINE) {
    // Ollama's list is cached and can lag a fresh pull, and it may not answer for a moment: a turn is refused only on
    // positive evidence (listed, and embedding-only). Otherwise the load itself reports Ollama's own precise reason.
    const snapshot = await d.snapshot();
    const fact = snapshot.available ? snapshot.models.find((m) => m.name === model) : undefined;
    return fact ? ollamaModelVerdict(fact) : { selectable: true };
  }
  const engine = d.engine(engineId);
  if (!engine) return { selectable: false, code: 'engine_not_configured', reason: `the local engine "${engineId}" is not configured on this PC` };
  let listed = await engineModels(engine);
  // Work that was already going lost its next turn to a silence of a few seconds (30 December 2026). An engine that is off refuses at once, so this costs four seconds then.
  for (let again = 1; !listed.reachable && again <= 2; again += 1) { await new Promise((r) => setTimeout(r, (d.pauseMs ?? 1_300) * again)); listed = await engineModels(engine); }
  if (!listed.reachable) return { selectable: false, code: 'engine_unreachable', reason: `the local engine "${engineId}" is not answering` };
  const info = listed.models.find((m) => m.id === model);
  if (!info) return { selectable: false, code: 'model_not_installed', reason: `${model} is not available on ${engineId}` };
  const { selectable, code, reason } = engineModelVerdict(engineId, info);
  return { selectable, ...(code ? { code } : {}), ...(reason ? { reason } : {}) };
}
