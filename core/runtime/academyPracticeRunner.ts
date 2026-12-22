/**
 * Academy practice in the running app: off until the person turns it on, one family at a time, and gone the moment they need
 * Pandesh. Each turn runs through Core's ordinary submission and executor in a throwaway folder, under a scope of its own
 * (agents.ts assignPracticeRun): file tools in that folder only, no internet, no memory, nothing that sends, buys or deletes.
 * Writing without a card comes from the same per-folder Auto permission a person can set, given for the throwaway folder only
 * and taken back after every turn.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { CoreError } from '../domain/errors';
import { assignPracticeRun } from '../domain/agents';
import { archiveConversation, createConversation } from '../domain/conversations';
import { activeFolderAutoGrants, folderAutoRefusal, setFolderAuto } from '../domain/permissionModes';
import { getSkillLearningMode } from '../domain/skillLearningMode';
import { submitRequest } from '../domain/submission';
import { beginPracticeTurn, PRACTICE_ACTOR } from '../platform/skills/practiceTurns';
import { listLearned } from '../platform/skills/skillWorkflow';
import { EXERCISE_FAMILIES, exerciseFamily } from './academyExercises';
import { DEFAULT_PRACTICE_LIMITS, practiseFamily, PRACTICE_LIMIT_CAPS, PRACTICE_TOOLS, type PracticeDeps, type PracticeLimits, type PracticeReport, type TurnCall, type TurnRecord } from './academyPractice';
import { defaultGpuBusy } from './academyRoutine';
import { waitForCoolGpu, type GpuInfo } from './hardwareCapacity';
import { engineAwareChat } from './inference/engineChat';
import { defaultOllamaUrl } from './inference/gatewayConfig';

export { PRACTICE_ACTOR };
const SETTING_KEY = 'academy.practice';
const TURN_LIMIT_MS = 6 * 60_000;
/** How long after the person's last message practice may start. */
const QUIET_MS = 5 * 60_000;
/** The card may reach 70 degrees at most (owner, 2026-12-22): the next turn waits until it is at this or below. */
const COOL_BELOW = 64;

export interface PracticeSetting { enabled: boolean; changedBy: string | null; updatedAt: string }
export function getPracticeSetting(db: CoreDatabase): PracticeSetting {
  let s: Partial<PracticeSetting> | undefined;
  try { s = getMetadata<Partial<PracticeSetting>>(db, SETTING_KEY); } catch { s = undefined; }
  return { enabled: s?.enabled === true, changedBy: s?.changedBy ?? null, updatedAt: s?.updatedAt ?? '' };
}

interface Executor { execute(attemptId: string, options?: { workingDirectory?: string }): Promise<void>; cancel(attemptId: string): void; isExecuting(attemptId: string): boolean; activeCount(): number }
export interface PracticeRunnerOptions {
  db: CoreDatabase; dataDir: string; executor: Executor;
  /** The local model a turn runs on (the person's current choice), or null when none can be used. */
  model: () => string | null;
  gpuBusy?: () => string | null | Promise<string | null>;
  /** The graphics card's reading, for its temperature. */
  gpu?: () => Promise<GpuInfo | null>;
  askModel?: PracticeDeps['askModel'];
  home?: string;
  pollMs?: number;
}

const isLocal = (model: string): boolean => Boolean(model) && !model.includes('::') && !/(?:[:-]cloud)$/i.test(model);

/** Core data may lie under AppData, where Auto folders are refused: practice then works in a folder of its own in the user folder. */
function practiceRoot(dataDir: string, home?: string): string {
  // Asked of the data folder itself, so nothing is created just to find out.
  return folderAutoRefusal(dataDir, home) ? path.join(home ?? os.homedir(), 'Pandesh Practice') : path.join(dataDir, 'academy', 'practice');
}
const markerOf = (root: string): string => path.join(root, '.pandesh-practice');

/** A practice cut off by a crash leaves a folder and its permission behind: both go at Core's start and before the next practice. */
export function cleanPractice(db: CoreDatabase, dataDir: string, home?: string): void {
  try {
    for (const g of activeFolderAutoGrants(db)) if (g.createdBy === PRACTICE_ACTOR && g.folder) setFolderAuto(db, { folder: g.folder, on: false, actor: PRACTICE_ACTOR });
    const root = practiceRoot(dataDir, home);
    if (!fs.existsSync(markerOf(root))) return; // not a folder practice made
    for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && /^run-[a-z0-9-]+$/.test(e.name)) fs.rmSync(path.join(root, e.name), { recursive: true, force: true });
  } catch { /* tried again at the next start */ }
}

export class AcademyPractice {
  private readonly conversations = new Set<string>();
  private running: { family: string; startedAt: string; attemptId: string | null; stopReason: string | null; askAbort: AbortController } | null = null;
  private last: PracticeReport | null = null;
  constructor(private readonly o: PracticeRunnerOptions) { this.clean(); }

  private root(): string { return practiceRoot(this.o.dataDir, this.o.home); }
  private clean(): void { cleanPractice(this.o.db, this.o.dataDir, this.o.home); }

  status(): { setting: PracticeSetting; running: { family: string; startedAt: string } | null; last: PracticeReport | null; families: Array<{ id: string; title: string; source: string }> } {
    return { setting: getPracticeSetting(this.o.db), running: this.running ? { family: this.running.family, startedAt: this.running.startedAt } : null, last: this.last, families: EXERCISE_FAMILIES.map(({ id, title, source }) => ({ id, title, source })) };
  }

  setEnabled(enabled: boolean, who: string): PracticeSetting {
    const now = getPracticeSetting(this.o.db);
    if (now.enabled !== enabled) setMetadata(this.o.db, SETTING_KEY, { enabled, changedBy: who, updatedAt: new Date().toISOString() });
    if (!enabled) this.stop('practice was turned off');
    return getPracticeSetting(this.o.db);
  }

  stop(reason: string): boolean {
    if (!this.running) return false;
    this.running.stopReason ??= reason;
    this.running.askAbort.abort();
    if (this.running.attemptId) this.o.executor.cancel(this.running.attemptId);
    return true;
  }

  /** The person's newest message that practice did not write. */
  private lastPersonMessage(): number {
    const mine = [...this.conversations];
    const row = this.o.db.get<{ t: string | null }>(`SELECT MAX(createdAt) AS t FROM conversation_messages WHERE role = 'user'${mine.length ? ` AND conversationId NOT IN (${mine.map(() => '?').join(',')})` : ''}`, mine);
    return row?.t ? Date.parse(row.t) : 0;
  }
  private inTheWay(since: number): string | null {
    const r = this.running;
    if (r?.stopReason) return r.stopReason;
    if (!getPracticeSetting(this.o.db).enabled) return 'practice is off';
    if (this.lastPersonMessage() > since) return 'you are using Pandesh';
    const mine = r?.attemptId && this.o.executor.isExecuting(r.attemptId) ? 1 : 0;
    if (this.o.executor.activeCount() > mine) return 'Pandesh has other work';
    return null;
  }

  /** Starts one family in the background. Throws when it may not start; the result is in status() and in the report file. */
  start(input: { family: string; /** The learned draft to examine; without one Pandesh practises and writes its own (or goes on with an unfinished exam). */ draft?: string; /** Only measure this many throwaway draws. */ measure?: number; measureSkip?: number; limits?: Partial<PracticeLimits>; /** Start although the person wrote less than five minutes ago (they asked for it just now). */ now?: boolean }): { family: string; done: Promise<PracticeReport> } {
    const refuse = (message: string): never => { throw new CoreError('conflict', message); };
    const family = exerciseFamily(input.family);
    if (!family) throw new CoreError('invalid_request', `practice must be one of ${EXERCISE_FAMILIES.map((f) => f.id).join(', ')}`);
    const draft = input.draft ? listLearned(this.o.dataDir).find((l) => l.id === input.draft && l.location === 'draft') : undefined;
    if (input.draft && !draft) throw new CoreError('invalid_request', 'there is no learned draft with that id');
    if (!getPracticeSetting(this.o.db).enabled) refuse('practice is off');
    if (this.running) refuse('practice is already running');
    const mode = getSkillLearningMode(this.o.db);
    if (mode === 'off') refuse('learning skills is off');
    const model = this.o.model();
    if (!model || !isLocal(model)) refuse('practice runs only on a model on this PC');
    const startedMs = Date.now();
    const busy = this.inTheWay(input.now ? startedMs : startedMs - QUIET_MS);
    if (busy) refuse(busy);
    const limit = (k: keyof PracticeLimits) => Math.min(PRACTICE_LIMIT_CAPS[k], Math.max(1, Math.floor(Number(input.limits?.[k]) || DEFAULT_PRACTICE_LIMITS[k])));
    this.clean();
    this.running = { family: family.id, startedAt: new Date(startedMs).toISOString(), attemptId: null, stopReason: null, askAbort: new AbortController() };
    const deps: PracticeDeps = {
      folder: (name) => this.folder(name),
      runTurn: (t) => this.turn(t, model!, startedMs),
      askModel: this.o.askModel ?? ((q) => this.ask(q, model!)),
      // Asked between turns, when Pandesh's own model is idle: other work on the card then shows.
      gate: async () => this.inTheWay(startedMs) ?? (await (this.o.gpuBusy ?? defaultGpuBusy)()) ?? this.inTheWay(startedMs),
      cool: () => waitForCoolGpu({ below: COOL_BELOW, stop: () => Boolean(this.running?.stopReason), ...(this.o.gpu ? { probe: this.o.gpu } : {}) }),
      now: () => new Date(), model: model!,
    };
    const done = practiseFamily({ dataDir: this.o.dataDir, family, deps, limits: { maxTurns: limit('maxTurns'), maxMinutes: limit('maxMinutes') }, mayPromote: mode !== 'review', ...(draft ? { candidate: { dir: draft.dir, skill: { id: draft.id, version: draft.workflow.version, replaces: draft.workflow.supersedes ?? null } } } : {}), ...(input.measure ? { measure: Math.min(10, Math.max(1, Math.floor(input.measure))), measureSkip: Math.max(0, Math.floor(input.measureSkip ?? 0)) } : {}) })
      .then((report) => { this.last = report; this.writeReport(report); return report; })
      .finally(() => { this.running = null; });
    done.catch((err) => console.error(`[karkedikha-core ${new Date().toISOString()}] academy practice ${family.id} failed:`, err instanceof Error ? err.message : err));
    return { family: family.id, done };
  }

  private writeReport(report: PracticeReport): void {
    const dir = path.join(this.o.dataDir, 'academy');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `practice-${report.family}-${report.finishedAt.replace(/[:.]/g, '-')}.json`), JSON.stringify(report, null, 2), 'utf8');
  }

  private folder(name: string): { path: string; remove(): void } {
    const root = this.root();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(markerOf(root), 'Pandesh Academy practises here. Folders named run-... are removed after each task.\n', 'utf8');
    const dir = path.join(root, `run-${name}-${Date.now().toString(36)}`);
    fs.mkdirSync(dir);
    return {
      path: dir,
      remove: () => {
        // The folder itself is taken away, never what a link in it points to.
        try { if (fs.lstatSync(dir).isDirectory() && fs.realpathSync.native(dir).toLowerCase().startsWith(fs.realpathSync.native(root).toLowerCase() + path.sep)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the next start cleans */ }
      },
    };
  }

  private async turn(input: Parameters<PracticeDeps['runTurn']>[0], model: string, since: number): Promise<TurnRecord> {
    const { db, executor } = this.o;
    const conversation = createConversation(db, { mode: 'saath_kar', title: 'Academy practice', actor: PRACTICE_ACTOR });
    this.conversations.add(conversation.id);
    const began = Date.now(); let end = () => {}; let timer: ReturnType<typeof setInterval> | undefined; let attemptId = ''; let stopped: string | null = null;
    try {
      // Turning practice on was the person's decision; it covers this one throwaway folder, for this one turn.
      setFolderAuto(db, { folder: input.folder, on: true, actor: PRACTICE_ACTOR, hostVerified: true, home: this.o.home });
      const key = `practice:${conversation.id}`;
      const submitted = db.transaction(() => {
        const s = submitRequest(db, {
          clientId: PRACTICE_ACTOR, currentMessage: input.prompt, requestedMode: 'saath_kar', conversationId: conversation.id,
          requestedProvider: 'ollama', requestedModel: model, selectedProvider: 'ollama', selectedModel: model, workspaceRoot: input.folder,
          effectiveAllowedTools: [], toolPermissionPolicy: { profile: 'local-core-question', worker: 'local-core', workspaceAccess: 'read_write' },
          capability: { hasWorkspace: true, gitCapable: false }, correlationId: key, idempotencyKey: key,
        });
        assignPracticeRun(db, { requestId: s.request.id, folder: input.folder, tools: [...PRACTICE_TOOLS] });
        return s;
      });
      attemptId = submitted.attempt.id;
      end = beginPracticeTurn(attemptId, { candidateDir: input.candidate?.dir ?? null, supersedes: input.candidate?.supersedes ?? null, onlyModel: model });
      if (this.running) this.running.attemptId = attemptId;
      timer = setInterval(() => {
        stopped ??= this.inTheWay(since);
        const late = Date.now() - began > TURN_LIMIT_MS;
        if (stopped || late) executor.cancel(attemptId);
      }, this.o.pollMs ?? 500);
      await executor.execute(attemptId, { workingDirectory: input.folder }).catch(() => { /* recorded on the attempt; the files decide */ });
      stopped ??= this.running?.stopReason ?? this.otherModel(attemptId, model);
    } finally {
      clearInterval(timer); end();
      if (this.running) this.running.attemptId = null;
      try { setFolderAuto(db, { folder: input.folder, on: false, actor: PRACTICE_ACTOR }); } catch { /* clean() takes it back */ }
      try { archiveConversation(db, conversation.id, { actor: PRACTICE_ACTOR }); } catch { /* it stays in the list */ }
    }
    return { attemptId, model, calls: this.calls(attemptId), seconds: Math.round((Date.now() - began) / 100) / 10, stopped, skills: this.skills(attemptId) };
  }

  /** A run that another model did, or did part of, measures nothing: it is not counted. */
  private otherModel(attemptId: string, model: string): string | null {
    const other = this.o.db.get<{ m: string }>("SELECT COALESCE(actualModel, requestedModel) AS m FROM model_invocations WHERE attemptId = ? AND status = 'succeeded' AND COALESCE(actualModel, requestedModel) <> ? LIMIT 1", [attemptId, model]);
    return other ? `another model answered (${other.m})` : null;
  }

  private calls(attemptId: string): TurnCall[] {
    return this.o.db.all<{ toolName: string; status: string; effect: string; argsJson: string; resultText: string | null }>('SELECT toolName, status, effect, argsJson, resultText FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]).map((r) => {
      let args: Record<string, unknown> = {};
      try { const a = JSON.parse(r.argsJson); if (a && typeof a === 'object' && !Array.isArray(a)) args = a as Record<string, unknown>; } catch { /* unreadable arguments are left out */ }
      return { tool: r.toolName, status: r.status, effect: r.effect, args, error: r.status === 'succeeded' ? null : String(r.resultText ?? '').slice(0, 400) };
    });
  }
  private skills(attemptId: string): string[] {
    try {
      const row = this.o.db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType = 'skills_selected' AND entityId = ? LIMIT 1", [attemptId]);
      return row ? ((JSON.parse(row.metadata) as { ids?: string[] }).ids ?? []) : [];
    } catch { return []; }
  }

  private async ask(q: { system: string; user: string; schema: unknown }, model: string): Promise<unknown> {
    const signal = AbortSignal.any([this.running?.askAbort.signal ?? new AbortController().signal, AbortSignal.timeout(240_000)]);
    const res = await engineAwareChat(fetch, `${defaultOllamaUrl().replace(/\/$/, '')}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model, stream: false, think: false, format: q.schema, options: { temperature: 0.3, num_ctx: 32_768 }, messages: [{ role: 'system', content: q.system }, { role: 'user', content: q.user.slice(0, 60_000) }] }),
    });
    if (!res.ok) throw new Error(`the local model answered ${res.status}`);
    const text = ((await res.json()) as { message?: { content?: string } }).message?.content ?? '';
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  }
}
