/**
 * The ONE model selection service (owner amendment, Priority 5/voice-first): which local model answers, whoever asks —
 * voice, the header, the tray, the chat selector, Settings, the palette, the phone. Core owns it because Core already holds
 * the multi-engine truth (engine registry, modelChoices verdicts, residency, per-attempt models) and can verify a load.
 *
 *   list()                       every model on every engine (modelChoices) + the selected one
 *   resolve(spoken)              exact | ambiguous(candidates) | none, across ALL engines; never "shortest name wins"
 *   select({ref, scope, ...})    verify first (verdict + a bounded 1-token warm-up), then write; a failure keeps the old model
 *   status({conversationId?})    selected, loading, loaded, available, executing, previous, scope, context, vision
 *   restorePrevious()            pop the previous-model stack, same verify path
 *
 * Precedence: task > conversation > default > Auto. A RUNNING attempt is never changed: a default/conversation select
 * during a run is stored (appliesTo 'next_turn', warm-up deferred so nothing is unloaded under it); a task-scope select on
 * a running task is refused with a reason. Every state write is idempotent (same ref again = no row, no history, no event);
 * reading status writes nothing.
 */
import type { CoreDatabase } from '../db/connection';
import { ENGINE_ALIASES, FILLER, modelQueryTokens, nameParts, tokenMatches } from '../shared/modelQueryTokens';
export { pickCandidateFromAnswer } from '../shared/modelQueryTokens';
import { checkModelChoice, listModelChoices, type ModelChoiceEntry, type ModelChoices, type ModelChoiceVerdict } from './modelChoices';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { parseLocalModelRef } from './inference/engineRegistry';
import { freePandeshModelsOnOtherEngines } from './inference/engineHandover';
import { notePickLoading } from './inference/pickLoading';
import { noteLoadedByPandesh, notePandeshModel, pandeshModelRefs } from './modelAwareness';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import type { RuntimeEventRecord } from '../shared/wireTypes';
import * as os from 'node:os';
import { detectGpuAsync } from './hardwareCapacity';

export type SelectionScope = 'default' | 'conversation' | 'task';
export type SelectionSource = 'voice' | 'header' | 'tray' | 'chat' | 'settings' | 'palette' | 'mobile' | 'api';
export const AUTO_REF = 'auto';
/** The host stores Auto as '__auto__' in selected-model.json; it means the same. */
const normRef = (ref: string): string => (ref === '__auto__' ? AUTO_REF : ref);
export type SelectionEventType = 'model.selection.changed' | 'model.loading' | 'model.ready' | 'model.failed';

export interface ResolveCandidate { ref: string; engine: string; model: string; label: string; loaded?: boolean; /** How long its last measured load took (ms), when one was recorded. */ loadEstimateMs?: number }
const norm = (x: string): string => x.toLowerCase();
/** Mirror of the chat engine's PI_CONTEXT_WINDOW: what Pandesh asks local engines for. */
const DEFAULT_CONFIGURED_CONTEXT = 32_768;
async function defaultHardware(): Promise<{ gpu: { name: string; totalVramMb: number; freeVramMb: number } | null; ramTotalMiB: number; ramFreeMiB: number }> {
  const gpu = await detectGpuAsync().catch(() => null);
  return { gpu, ramTotalMiB: Math.round(os.totalmem() / 1048576), ramFreeMiB: Math.round(os.freemem() / 1048576) };
}
export type ResolveResult =
  | { kind: 'exact'; spoken: string; pick: ResolveCandidate; matches: ResolveCandidate[] }
  | { kind: 'ambiguous'; spoken: string; matches: ResolveCandidate[] }
  | { kind: 'none'; spoken: string; matches: []; unavailable?: Array<ResolveCandidate & { reason?: string }> };

export interface SelectInput {
  ref: string;
  scope?: SelectionScope;
  conversationId?: string;
  taskId?: string;
  source: SelectionSource;
  restoreAfterTask?: boolean;
}

export type WarmUpResult = { ok: true; ms: number } | { ok: false; code: string; reason: string; ms: number };

export interface SelectionStatus {
  /** The model that answers the next turn for this scope (Auto when nothing is selected). */
  selected: string;
  scope: SelectionScope | 'auto';
  /** The model being verified/loaded right now, if any. */
  loading: string | null;
  /** Everything the engines report loaded now (refs). */
  loaded: string[];
  /** The selected model passes Core's verdict right now (engine up, model listed). */
  available: boolean;
  unavailableReason?: string;
  /** Models running attempts are using right now: never changed under them. */
  executing: string[];
  /** What switch-back would restore. */
  previous: string | null;
  /** The context the model really runs with when known (loaded llama.cpp /props), else the configured one. */
  effectiveContext?: number;
  /** True when effectiveContext is only what Pandesh asks for (not read from the engine). */
  contextIsConfigured?: boolean;
  contextNote?: string;
  vision?: boolean;
  engine?: string;
  engineLabel?: string;
  /** The last measured load time of the selected model (ms), when recorded. */
  loadEstimateMs?: number;
  /** NVIDIA GPU memory now; null = this PC has no NVIDIA GPU (not an error); absent = not read. */
  gpu?: { name: string; totalMiB: number; usedMiB: number; freeMiB: number } | null;
  ram?: { totalMiB: number; freeMiB: number };
}

export type SelectResult =
  | { ok: true; phase: 'ready' | 'stored'; verified: 'warmed' | 'listed' | 'deferred'; appliesTo: 'now' | 'next_turn'; changed: boolean; status: SelectionStatus; warmUpMs?: number }
  | { ok: false; phase: 'failed'; code: string; reason: string; status: SelectionStatus };

export interface ModelSelectionDeps {
  db: CoreDatabase;
  listChoices?: () => Promise<ModelChoices>;
  check?: (ref: string) => Promise<ModelChoiceVerdict>;
  /** Loads the model with one token through the engine adapter (the coordinator: admission, never under a run). */
  warmUp?: (ref: string) => Promise<WarmUpResult | undefined>;
  /** One-time import of the host's selected-model.json as the default (returns the stored ref or null). */
  legacyDefault?: () => string | null;
  publish?: (event: RuntimeEventRecord) => void;
  /** The context a loaded model really runs with (DR-13, lands with the GPU authority PR); absent until then. */
  contextOf?: (ref: string) => { effective: number; note?: string } | undefined;
  /** Hardware reading for status (async GPU probe, cached; no spawnSync). Tests inject a fake. */
  hardware?: () => Promise<{ gpu: { name: string; totalVramMb: number; freeVramMb: number } | null; ramTotalMiB: number; ramFreeMiB: number }>;
  /** What Pandesh asks local engines for (mirror of PI_CONTEXT_WINDOW). */
  configuredContext?: number;
  now?: () => number;
  choicesCacheMs?: number;
  warmUpTimeoutMs?: number;
}

const LIVE = "('created', 'running', 'waiting_for_approval')";
/** An attempt row left live without an update for this long is a leftover (same rule as the engine hand-over). */
const STALE_ATTEMPT_MS = 30 * 60_000;
/** A model the person switched away from this recently may still fill the card after a restart of Pandesh. */
const LEFT_BEHIND_MS = 24 * 60 * 60_000;
export class ModelSelectionService {
  private loadingRef: string | null = null;
  /** The newest pick per scope: an older one that finishes later must not win over it. */
  private readonly newestPick = new Map<string, number>();
  private pickCount = 0;
  private choicesCache: { at: number; value: ModelChoices } | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ModelSelectionDeps) {
    this.now = deps.now ?? Date.now;
    this.importLegacyDefault();
    this.rememberModelLeftBehind();
  }

  /**
   * Which models Pandesh loaded is known only to the running process, so after a restart the model the person had switched
   * away from stayed on the card for good (2027-01-01: Qwen4 and the 26B side by side, 23.9 of 24 GB). The last model that
   * was replaced stays Pandesh's to clear away, and so does the one it is set to now: a job on another model (the question an
   * installation asks, 2027-01-01) loaded that one beside it.
   */
  private rememberModelLeftBehind(): void {
    const set = this.row('default', '')?.ref;
    if (set && set !== AUTO_REF && !set.includes('::')) notePandeshModel(set);
    const last = this.deps.db.get<{ ref: string; createdAt: string }>("SELECT ref, createdAt FROM model_selection_history WHERE scope = 'default' ORDER BY seq DESC LIMIT 1");
    if (!last || last.ref === AUTO_REF || last.ref.includes('::') || last.ref === set) return;
    if (this.now() - Date.parse(last.createdAt) < LEFT_BEHIND_MS) notePandeshModel(last.ref);
  }

  // ---- state (SQLite) ---------------------------------------------------------------------------------------------

  private row(scope: SelectionScope, scopeId: string): { ref: string; restoreAfterTask: number } | undefined {
    return this.deps.db.get<{ ref: string; restoreAfterTask: number }>('SELECT ref, restoreAfterTask FROM model_selection WHERE scope = ? AND scopeId = ?', [scope, scopeId]);
  }

  /** One time: the host's selected-model.json becomes the default when Core has none (then never read again). */
  private importLegacyDefault(): void {
    const { db } = this.deps;
    if (db.get('SELECT 1 FROM model_selection_meta WHERE key = ?', ['legacy_import'])) return;
    const legacyRaw = this.deps.legacyDefault?.() ?? null;
    const legacy = legacyRaw ? normRef(legacyRaw) : null;
    db.transaction(() => {
      if (legacy && !legacy.includes('::') && !this.row('default', '')) {
        db.run("INSERT INTO model_selection (scope, scopeId, ref, source, restoreAfterTask, updatedAt) VALUES ('default', '', ?, 'import', 0, ?)", [legacy, new Date(this.now()).toISOString()]);
      }
      db.run("INSERT OR IGNORE INTO model_selection_meta (key, value) VALUES ('legacy_import', ?)", [legacy ? 'imported' : 'nothing']);
    });
  }

  /** The ref that answers a turn: task, then conversation, then default; null = Auto / nothing stored. */
  effective(ctx: { conversationId?: string | null; taskId?: string | null } = {}): { ref: string; scope: SelectionScope } | null {
    if (ctx.taskId) { const r = this.row('task', ctx.taskId); if (r) return { ref: r.ref, scope: 'task' }; }
    if (ctx.conversationId) { const r = this.row('conversation', ctx.conversationId); if (r) return { ref: r.ref, scope: 'conversation' }; }
    const d = this.row('default', '');
    return d ? { ref: d.ref, scope: 'default' } : null;
  }

  /** What a task start should use when the request names no model: a concrete ref, or null for Auto/none. */
  effectiveRef(ctx: { conversationId?: string | null; taskId?: string | null } = {}): string | null {
    const e = this.effective(ctx);
    return e && e.ref !== AUTO_REF ? e.ref : null;
  }

  private previousOf(scope: SelectionScope, scopeId: string): string | null {
    return this.deps.db.get<{ ref: string }>('SELECT ref FROM model_selection_history WHERE scope = ? AND scopeId = ? ORDER BY seq DESC LIMIT 1', [scope, scopeId])?.ref ?? null;
  }

  // ---- running attempts -------------------------------------------------------------------------------------------

  private liveWhere(): { sql: string; params: unknown[] } {
    return { sql: `a.status IN ${LIVE} AND a.updatedAt > ?`, params: [new Date(this.now() - STALE_ATTEMPT_MS).toISOString()] };
  }

  private anyAttemptLive(conversationId?: string): boolean {
    const w = this.liveWhere();
    const sql = conversationId
      ? `SELECT COUNT(*) AS n FROM attempts a JOIN requests r ON r.id = a.requestId WHERE ${w.sql} AND r.conversationId = ?`
      : `SELECT COUNT(*) AS n FROM attempts a WHERE ${w.sql}`;
    return (this.deps.db.get<{ n: number }>(sql, conversationId ? [...w.params, conversationId] : w.params)?.n ?? 0) > 0;
  }

  private taskLive(taskId: string): boolean {
    const w = this.liveWhere();
    return (this.deps.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM attempts a WHERE ${w.sql} AND (a.id = ? OR a.requestId = ?)`, [...w.params, taskId, taskId])?.n ?? 0) > 0;
  }

  private executingRefs(): string[] {
    const w = this.liveWhere();
    try {
      return this.deps.db.all<{ selectedModel: string | null }>(`SELECT DISTINCT ac.selectedModel AS selectedModel FROM attempts a JOIN attempt_contexts ac ON ac.attemptId = a.id WHERE ${w.sql}`, w.params)
        .map((r) => r.selectedModel).filter((m): m is string => Boolean(m));
    } catch { return []; }
  }

  // ---- list / resolve ---------------------------------------------------------------------------------------------

  private async choices(fresh = false): Promise<ModelChoices> {
    const ttl = this.deps.choicesCacheMs ?? 3_000;
    if (!fresh && this.choicesCache && this.now() - this.choicesCache.at < ttl) return this.choicesCache.value;
    const value = await (this.deps.listChoices ?? (() => listModelChoices()))();
    this.choicesCache = { at: this.now(), value };
    return value;
  }

  async list(ctx: { conversationId?: string; taskId?: string } = {}): Promise<ModelChoices & { selected: string; scope: SelectionScope | 'auto'; loading: string | null }> {
    const [c, e] = [await this.choices(true), this.effective(ctx)];
    return { ...c, selected: e?.ref ?? AUTO_REF, scope: e?.scope ?? 'auto', loading: this.loadingRef };
  }

  async resolve(spoken: string): Promise<ResolveResult> {
    const c = await this.choices();
    const label = (m: ModelChoiceEntry) => `${m.model} on ${c.engines.find((e) => e.id === m.engine)?.label ?? m.engine}`;
    const cand = (m: ModelChoiceEntry): ResolveCandidate => ({ ref: m.ref, engine: m.engine, model: m.model, label: label(m), ...(m.loaded !== undefined ? { loaded: m.loaded } : {}), ...(this.loadEstimate(m.ref) ? { loadEstimateMs: this.loadEstimate(m.ref) } : {}) });
    const raw = norm(spoken).replace(/llama[\s-]?swap/g, 'llamaswap');
    let tokens = modelQueryTokens(raw);
    // "gemma on ollama", "strata qwen four": an engine name (or its natural alias) narrows the engine and is not a model word.
    const engineIds = new Set(c.engines.map((e) => e.id));
    const hints = new Set<string>();
    tokens = tokens.filter((t) => {
      const id = ENGINE_ALIASES[t] ?? (engineIds.has(t) ? t : [...c.engines].find((e) => norm(e.label).replace(/[^a-z0-9]/g, '') === t)?.id);
      if (id && engineIds.has(id)) { hints.add(id); return false; }
      return !FILLER.has(t);
    });
    if (!tokens.length && !hints.size) return { kind: 'none', spoken, matches: [] };
    const wantsAdvanced = /abliterat|uncensor|heretic|jailbr/.test(raw);
    const all = c.choices.filter((m) => (!hints.size || hints.has(m.engine)) && (wantsAdvanced || !m.advanced));
    const hit = (m: ModelChoiceEntry) => {
      const parts = nameParts(`${m.ref} ${m.model}`);
      return tokens.every((t) => tokenMatches(t, parts));
    };
    const exactName = all.filter((m) => { const w = raw.trim(); return norm(m.ref) === w || norm(m.model) === w; });
    const matched = tokens.length ? (exactName.length ? exactName : all.filter(hit)) : all;
    const usable = matched.filter((m) => m.selectable);
    if (usable.length === 1) return { kind: 'exact', spoken, pick: cand(usable[0]), matches: [cand(usable[0])] };
    if (usable.length > 1) {
      // Loaded models first, then by name: an order for the question, never a silent pick.
      const sorted = [...usable].sort((a, b) => Number(b.loaded === true) - Number(a.loaded === true) || a.ref.localeCompare(b.ref)).slice(0, 5);
      return { kind: 'ambiguous', spoken, matches: sorted.map(cand) };
    }
    return { kind: 'none', spoken, matches: [], ...(matched.length ? { unavailable: matched.slice(0, 5).map((m) => ({ ...cand(m), reason: m.reason })) } : {}) };
  }

  /** The last measured warm-up time of a model (ms), kept in the one-time-facts table; undefined when never measured. */
  loadEstimate(ref: string): number | undefined {
    const v = Number(this.deps.db.get<{ value: string }>('SELECT value FROM model_selection_meta WHERE key = ?', [`loadms:${ref}`])?.value);
    return Number.isFinite(v) && v > 0 ? v : undefined;
  }

  private recordLoadTime(ref: string, ms: number): void {
    // Only a real load (not a model that was already resident) says how long loading takes.
    if (ms < 1_000) return;
    this.deps.db.run('INSERT INTO model_selection_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [`loadms:${ref}`, String(Math.round(ms))]);
  }

  // ---- status -----------------------------------------------------------------------------------------------------

  async status(ctx: { conversationId?: string; taskId?: string } = {}): Promise<SelectionStatus> {
    const c = await this.choices();
    const e = this.effective(ctx);
    const ref = e?.ref ?? AUTO_REF;
    const entry = c.choices.find((m) => m.ref === ref);
    const verdict = ref === AUTO_REF ? c.auto : entry ?? { selectable: false, reason: `${ref} is not listed by any engine` };
    const loaded = c.choices.filter((m) => m.loaded).map((m) => m.ref);
    const ctxInfo = this.deps.contextOf?.(ref);
    const hw = await (this.deps.hardware ?? defaultHardware)().catch(() => undefined);
    const engineId = entry?.engine;
    const configured = this.deps.configuredContext ?? DEFAULT_CONFIGURED_CONTEXT;
    const prevScope: [SelectionScope, string] = e ? [e.scope, e.scope === 'task' ? ctx.taskId! : e.scope === 'conversation' ? ctx.conversationId! : ''] : ['default', ''];
    return {
      selected: ref, scope: e?.scope ?? 'auto', loading: this.loadingRef, loaded,
      available: verdict.selectable, ...(verdict.selectable ? {} : { unavailableReason: verdict.reason }),
      executing: this.executingRefs(), previous: this.previousOf(...prevScope),
      ...(ctxInfo ? { effectiveContext: ctxInfo.effective, ...(ctxInfo.note ? { contextNote: ctxInfo.note } : {}) } : ref !== AUTO_REF ? { effectiveContext: configured, contextIsConfigured: true } : {}),
      ...(entry?.canSee !== undefined ? { vision: entry.canSee } : {}),
      ...(engineId ? { engine: engineId, engineLabel: c.engines.find((x) => x.id === engineId)?.label ?? engineId } : {}),
      ...(this.loadEstimate(ref) ? { loadEstimateMs: this.loadEstimate(ref) } : {}),
      ...(hw ? {
        gpu: hw.gpu ? { name: hw.gpu.name, totalMiB: hw.gpu.totalVramMb, usedMiB: hw.gpu.totalVramMb - hw.gpu.freeVramMb, freeMiB: hw.gpu.freeVramMb } : null,
        ram: { totalMiB: hw.ramTotalMiB, freeMiB: hw.ramFreeMiB },
      } : {}),
    };
  }

  // ---- select / verify / restore ----------------------------------------------------------------------------------

  private emit(type: SelectionEventType, entityId: string, metadata: Record<string, unknown>): void {
    const event = recordRuntimeEvent(this.deps.db, { domain: 'model', entityId, eventType: type, actor: 'core:model-selection', metadata });
    try { this.deps.publish?.(event); } catch { /* a listener must not break a selection */ }
  }

  /** The verdict plus, when safe, a bounded 1-token warm-up through the engine adapter. Never writes state. */
  async verify(ref: string, opts: { deferWarmUp?: boolean } = {}): Promise<{ ok: true; verified: 'warmed' | 'listed' | 'deferred'; ms?: number } | { ok: false; code: string; reason: string }> {
    if (ref === AUTO_REF) {
      const c = await this.choices(true);
      return c.auto.selectable ? { ok: true, verified: 'listed' } : { ok: false, code: c.auto.code ?? 'auto_unavailable', reason: c.auto.reason ?? 'Auto has no model to choose' };
    }
    const verdict = await (this.deps.check ?? ((r) => checkModelChoice(r)))(ref);
    if (!verdict.selectable) return { ok: false, code: verdict.code ?? 'not_selectable', reason: verdict.reason ?? `${ref} cannot be used` };
    if (opts.deferWarmUp) return { ok: true, verified: 'deferred' };
    const warm = this.deps.warmUp ? this.deps.warmUp : (r: string) => this.coordinatorWarmUp(r);
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<WarmUpResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, code: 'load_timeout', reason: `${ref} did not answer within ${Math.round((this.deps.warmUpTimeoutMs ?? 180_000) / 1000)} s`, ms: this.deps.warmUpTimeoutMs ?? 180_000 }), this.deps.warmUpTimeoutMs ?? 180_000); timer.unref?.(); });
    try {
      const r = await Promise.race([warm(ref).catch((err): WarmUpResult => ({ ok: false, code: 'engine_down', reason: err instanceof Error ? err.message : String(err), ms: 0 })), bound]);
      if (!r) return { ok: true, verified: 'listed' };
      return r.ok ? { ok: true, verified: 'warmed', ms: r.ms } : { ok: false, code: r.code, reason: r.reason };
    } finally { if (timer) clearTimeout(timer); }
  }

  private async coordinatorWarmUp(ref: string): Promise<WarmUpResult | undefined> {
    const coordinator = getActiveInferenceCoordinator();
    if (!coordinator) return undefined;
    const { engine, model } = parseLocalModelRef(ref);
    if (!coordinator.engine(engine)) return undefined;
    const started = this.now();
    // One big model on the card at a time, as in a chat turn (piAgentEngine.ts): the model this pick replaces goes first.
    // Without it the new one loaded beside the old one, and neither got anywhere.
    const residentBefore = await coordinator.engine(engine)!.resident().then((list) => list?.map((m) => m.model), () => undefined);
    await freePandeshModelsOnOtherEngines({ targetEngine: engine, targetModel: engine === 'ollama' ? model : undefined, engine: (id) => coordinator.engine(id), otherAttemptsRunning: this.anyAttemptLive(), ownRefs: pandeshModelRefs() }).catch(() => undefined);
    // The same context a chat turn asks for: with another one Ollama loads the model a second time at the first message.
    const r = await coordinator.load(engine, model, engine === 'ollama' ? { numCtx: this.deps.configuredContext ?? DEFAULT_CONFIGURED_CONTEXT } : {});
    if (r.outcome === 'ok' || r.outcome === 'partial_offload') noteLoadedByPandesh(ref, model, residentBefore);
    return r.outcome === 'ok' || r.outcome === 'partial_offload'
      ? { ok: true, ms: this.now() - started }
      : { ok: false, code: r.outcome, reason: `${model} could not be loaded on ${engine} (${r.outcome}${r.detail ? `: ${r.detail.slice(0, 160)}` : ''})`, ms: this.now() - started };
  }

  async select(input: SelectInput): Promise<SelectResult> {
    const scope = input.scope ?? 'default';
    const scopeId = scope === 'task' ? input.taskId ?? '' : scope === 'conversation' ? input.conversationId ?? '' : '';
    const ctx = { conversationId: input.conversationId, taskId: input.taskId };
    const fail = async (code: string, reason: string): Promise<SelectResult> => ({ ok: false, phase: 'failed', code, reason, status: await this.status(ctx) });
    if (scope !== 'default' && !scopeId) return fail('invalid_request', `a ${scope}-scope selection needs a ${scope === 'task' ? 'taskId' : 'conversationId'}`);
    if (!input.ref?.trim()) return fail('invalid_request', 'no model was named');
    const ref = normRef(input.ref.trim());
    if (scope === 'task' && this.taskLive(scopeId)) return fail('task_running', `that task is running on its current model; a running task is never switched. Pick the model for its next step or start a new task.`);
    const running = scope === 'conversation' ? this.anyAttemptLive(scopeId) : scope === 'default' ? this.anyAttemptLive() : false;
    const existing = this.row(scope, scopeId);
    // Same selection again: nothing to verify, write or announce (a retried command is a no-op).
    if (existing?.ref === ref && !running) return { ok: true, phase: 'stored', verified: 'listed', appliesTo: 'now', changed: false, status: await this.status(ctx) };
    const pickKey = `${scope}:${scopeId}`;
    const pick = ++this.pickCount;
    this.newestPick.set(pickKey, pick);
    // The person moves Pandesh off this model, so Pandesh may clear it from the card, also when an earlier run loaded it.
    if (existing && existing.ref !== ref && existing.ref !== AUTO_REF && !existing.ref.includes('::')) notePandeshModel(existing.ref);
    const loadingDone = !running && ref !== AUTO_REF ? notePickLoading(ref) : undefined;
    this.loadingRef = ref;
    this.emit('model.loading', ref, { ref, scope, scopeId, source: input.source });
    let verified: Awaited<ReturnType<ModelSelectionService['verify']>>;
    try { verified = await this.verify(ref, { deferWarmUp: running }); } finally { loadingDone?.(); if (this.newestPick.get(pickKey) === pick) this.loadingRef = null; }
    if (this.newestPick.get(pickKey) !== pick && (this.row(scope, scopeId)?.ref ?? null) !== ref) return fail('superseded', 'another model was picked after this one');
    if (verified.ok && verified.verified === 'warmed' && verified.ms !== undefined) this.recordLoadTime(ref, verified.ms);
    if (!verified.ok) {
      this.emit('model.failed', ref, { ref, scope, code: verified.code, reason: verified.reason, source: input.source });
      return { ...(await fail(verified.code, verified.reason)) };
    }
    const changed = this.deps.db.transaction(() => {
      const cur = this.row(scope, scopeId);
      if (cur?.ref === ref) return false;
      const at = new Date(this.now()).toISOString();
      if (cur) this.deps.db.run('INSERT INTO model_selection_history (scope, scopeId, ref, replacedBy, source, createdAt) VALUES (?, ?, ?, ?, ?, ?)', [scope, scopeId, cur.ref, ref, input.source, at]);
      this.deps.db.run(
        `INSERT INTO model_selection (scope, scopeId, ref, source, restoreAfterTask, updatedAt) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, scopeId) DO UPDATE SET ref = excluded.ref, source = excluded.source, restoreAfterTask = excluded.restoreAfterTask, updatedAt = excluded.updatedAt`,
        [scope, scopeId, ref, input.source, input.restoreAfterTask ? 1 : 0, at],
      );
      return true;
    });
    if (changed) this.emit('model.selection.changed', ref, { ref, scope, scopeId, source: input.source, appliesTo: running ? 'next_turn' : 'now' });
    // "ready" means loaded: only a warm-up that answered proves it (Build 324, independent review). A model that is only
    // listed by its engine is selected, not loaded; the status reports loading/loaded from the engines themselves.
    if (verified.verified === 'warmed') this.emit('model.ready', ref, { ref, scope, verified: verified.verified, ms: 'ms' in verified ? verified.ms : undefined });
    return {
      // 'ready' means an inference probe answered (review 2, finding C); a stored or only-listed selection is 'stored'.
      ok: true, phase: !running && verified.verified === 'warmed' ? 'ready' : 'stored', verified: verified.verified, appliesTo: running ? 'next_turn' : 'now', changed,
      ...('ms' in verified && verified.ms !== undefined ? { warmUpMs: verified.ms } : {}), status: await this.status(ctx),
    };
  }

  /** Back to what the scope had before its last change; the same verification, and a failure keeps the current model. */
  async restorePrevious(input: { scope?: SelectionScope; conversationId?: string; taskId?: string; source: SelectionSource }): Promise<SelectResult> {
    const scope = input.scope ?? 'default';
    const scopeId = scope === 'task' ? input.taskId ?? '' : scope === 'conversation' ? input.conversationId ?? '' : '';
    const prev = this.deps.db.get<{ seq: number; ref: string }>('SELECT seq, ref FROM model_selection_history WHERE scope = ? AND scopeId = ? ORDER BY seq DESC LIMIT 1', [scope, scopeId]);
    if (!prev) return { ok: false, phase: 'failed', code: 'no_previous', reason: 'there is no earlier model to go back to', status: await this.status({ conversationId: input.conversationId, taskId: input.taskId }) };
    const r = await this.select({ ref: prev.ref, scope, conversationId: input.conversationId, taskId: input.taskId, source: input.source });
    // The restored entry leaves the stack (select pushed the replaced one; going back twice alternates between two models).
    if (r.ok && r.changed) this.deps.db.run('DELETE FROM model_selection_history WHERE seq = ?', [prev.seq]);
    return r;
  }
}

