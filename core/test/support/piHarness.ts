/**
 * Production-path harness (directive Priority 1): ONE execution path for production and tests.
 *
 * It builds a temp data dir and database and the REAL RuntimeExecutor with NO injected backend, so a turn runs through
 * `selectEngine -> runPiAgentLoop -> PiAgentEngine.executeAssistantTurn`, the path production chat runs. The model is the
 * scripted Ollama server (support/scriptedOllama.ts, extended with errors, stalls and malformed calls); capabilities are
 * controllable fakes (`fakeCapability`). A request is submitted the way the desktop host does: `submitRequest` then
 * `executor.execute(attemptId)`; Stop goes through the real `/v1/attempts/:id/cancel` route.
 *
 * Usage (see README-piHarness.md):
 *   const h = await createPiHarness({ script, capabilities: [cap] });   // in beforeEach / at the top of a test
 *   const turn = await h.run('do the thing');                           // runs to a terminal state
 *   await h.close();                                                    // afterEach
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { openCoreDatabase } from '../../db/openCore';
import type { RunningApiServer } from '../../api/server';
import { EventBroadcaster } from '../../ws/broadcaster';
import { generateToken } from '../../auth/token';
import { appendMessage, createConversation, listMessages } from '../../domain/conversations';
import { submitRequest } from '../../domain/submission';
import { getAttempt } from '../../domain/attempts';
import { listPendingApprovals, resolveApproval } from '../../domain/approvals';
import { GovernedCapabilityRegistry, type CapabilityRisk, type GovernedCapabilityAdapter } from '../../runtime/governedCapability';
import type { ModelToolCall } from '../../runtime/modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from '../../runtime/toolRunner';
import type { RuntimeExecutor } from '../../runtime/executor';
import { startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './scriptedOllama';
import type { ScriptedQuestion } from './scriptedOllama';

export type { ScriptedModelCall, ScriptedReply } from './scriptedOllama';
export { afterToolResult, lastUserText } from './scriptedOllama';

// ---------------------------------------------------------------------------------------------------------------------
// Scripts
// ---------------------------------------------------------------------------------------------------------------------

/** One step of a multi-turn script: a reply, or a function of the call (to assert what the model was shown and answer). */
export type ScriptStep = ScriptedReply | ((call: ScriptedModelCall, index: number) => ScriptedReply);

/**
 * A multi-turn script: model call N gets step N. Past the end, `fallback` answers (default: a plain "done" text) so a loop
 * that runs longer than scripted ends instead of hanging. A step may be a function that asserts on the call it receives
 * (e.g. the tool result the model was shown) and returns the reply.
 */
export function sequence(steps: ScriptStep[], fallback: ScriptStep = { text: 'done' }): (call: ScriptedModelCall) => ScriptedReply {
  let i = 0;
  return (call) => {
    const index = i++;
    const step = index < steps.length ? steps[index] : fallback;
    return typeof step === 'function' ? step(call, index) : step;
  };
}

/** The same step forever (a model stuck repeating itself). */
export const always = (step: ScriptedReply): ((call: ScriptedModelCall) => ScriptedReply) => () => step;

// ---------------------------------------------------------------------------------------------------------------------
// Fake capabilities
// ---------------------------------------------------------------------------------------------------------------------

export interface FakeTool {
  name: string;
  risk: CapabilityRisk;
  description?: string;
  /** What the tool answers for its nth call (1-based). Default: succeeds with "ok". Throw to simulate a crash. */
  run?: (args: Record<string, unknown>, n: number, ctx: ToolExecutionContext) => ToolExecutionResult | Promise<ToolExecutionResult>;
}

export interface FakeCapability extends GovernedCapabilityAdapter {
  /** Every call that reached the tool (after approval), in order. */
  readonly calls: Array<{ tool: string; args: Record<string, unknown> }>;
  callsTo(tool: string): Array<{ tool: string; args: Record<string, unknown> }>;
}

export const ok = (output: string): ToolExecutionResult => ({ status: 'succeeded', exitCode: 0, output, resultCategory: 'fake_ok' });
export const failed = (output: string): ToolExecutionResult => ({ status: 'failed', exitCode: 1, output, resultCategory: 'fake_failed' });

/**
 * Fake tools are hidden until the model asks for their group (the production tool-selection rule). The fake capability uses the
 * id of a real one whose group is 'documents', so this first scripted step makes them available: use it as step 1 of a script.
 */
export const OFFER_FAKE_TOOLS: ScriptedReply = { tool: { name: 'request_tools', args: { groups: ['documents'] } } };
/** The capability id that maps to the 'documents' tool group (chatToolSelection CAPABILITY_GROUP). */
export const FAKE_CAPABILITY_ID = 'document-tools';

/** A controllable capability: its tools, their risk class, what they answer, and a log of the calls that reached them. */
export function fakeCapability(tools: FakeTool[], id: string = FAKE_CAPABILITY_ID): FakeCapability {
  const calls: FakeCapability['calls'] = [];
  const counts = new Map<string, number>();
  const byName = new Map(tools.map((t) => [t.name, t]));
  return {
    id,
    calls,
    callsTo: (tool) => calls.filter((c) => c.tool === tool),
    definitions: () => tools.map((t) => ({ name: t.name, description: t.description ?? `Fake tool ${t.name}`, parameters: { type: 'object', additionalProperties: true, properties: { value: { type: 'string' }, path: { type: 'string' }, command: { type: 'string' } }, required: [] } })),
    classify: (name) => byName.get(name)?.risk ?? 'consequential',
    health: () => ({ state: 'available', checkedAt: new Date().toISOString() }),
    run: async (call: ModelToolCall, ctx: ToolExecutionContext) => {
      const args = (call.arguments ?? {}) as Record<string, unknown>;
      calls.push({ tool: call.name, args });
      const n = (counts.get(call.name) ?? 0) + 1;
      counts.set(call.name, n);
      const tool = byName.get(call.name);
      return tool?.run ? tool.run(args, n, ctx) : ok('ok');
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The harness
// ---------------------------------------------------------------------------------------------------------------------

export type ApprovalAnswer = 'approve' | 'reject' | 'none';

export interface PiHarnessOptions {
  /** Answers a single question outside the chat (/api/generate), e.g. the care step. Default: no answer. */
  generate?: (q: ScriptedQuestion) => string | undefined;
  /** The scripted model. Default: always answers "ok". */
  script?: (call: ScriptedModelCall) => ScriptedReply;
  capabilities?: GovernedCapabilityAdapter[];
  /** A whole registry in their place, e.g. every tool of the app (allTools.ts). */
  adapters?: (db: CoreDatabase, dataDir: string) => Promise<GovernedCapabilityRegistry>;
  /** How the (simulated) user answers approval cards. Default 'approve'; 'none' leaves them pending. Changeable: `h.answer`. */
  answer?: ApprovalAnswer;
  /** Files to create in the workspace (relative path -> content). */
  files?: Record<string, string>;
  /** Conversation mode and tool policy; production's desktop default is baat_kar + confirm-mutations. */
  mode?: 'baat_kar' | 'saath_kar';
  /** A real model server instead of the scripted one (scripts/isolated-desktop, inside the sandbox). No test in the suite sets it. */
  realModel?: { url: string; model: string };
  /** Wait this long (ms) for a turn before the test fails (default 60 s). */
  turnTimeoutMs?: number;
}

export interface TurnRecord {
  attemptId: string;
  /** The attempt's terminal lifecycle status (completed / failed / cancelled / waiting_for_approval ...). */
  status: string;
  /** The last assistant message of the turn ('' if none). */
  reply: string;
  /** Core's judged outcome (`final_verification_recorded` metadata: state, cause, verdict, passed ...), {} if none was recorded. */
  outcome: Record<string, unknown>;
  /** Every runtime event of the attempt, oldest first. */
  events: Array<{ domain: string; eventType: string; metadata: Record<string, unknown> }>;
  /** The tool journal: one row per tool invocation. */
  toolRows: Array<{ toolName: string; status: string; argsSummary: string; exitCode: number | null }>;
  /** Approval cards raised for the attempt. */
  /** Approval cards of the turn (a capability's card belongs to its own capability attempt; it names this turn in its scope). */
  approvals: Array<{ id: string; kind: string; status: string; resolution: string | null; toolName: string }>;
  /** The model calls made for this turn (system prompt, messages, offered tools). */
  modelCalls: ScriptedModelCall[];
}

export interface PiHarness {
  readonly dir: string;
  readonly workspace: string;
  readonly db: CoreDatabase;
  readonly executor: RuntimeExecutor;
  readonly model: ScriptedOllama;
  /** Set before or during a turn: how the simulated user answers approval cards. */
  answer: ApprovalAnswer;
  /** Submits a request the way the desktop host does and starts it; `running` settles when the attempt is terminal. */
  start(text: string, opts?: { conversationId?: string; noFolder?: true }): { attemptId: string; conversationId: string; running: Promise<unknown> };
  /** start + wait + collect. */
  run(text: string, opts?: { conversationId?: string; noFolder?: true }): Promise<TurnRecord>;
  /** Stop: POST /v1/attempts/:id/cancel (the route the chat Stop button reaches). */
  stop(attemptId: string): Promise<number>;
  /** POST to a Core route the way the desktop does; the answer's body. */
  post(route: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
  get(route: string): Promise<Record<string, unknown>>;
  /** Collects the record of an attempt (also while it still runs). */
  collect(attemptId: string, conversationId: string, callsBefore?: number): TurnRecord;
  /** The files in the workspace (relative, sorted): to assert that nothing was written. */
  workspaceFiles(): string[];
  /** Polls until `check()` is true (default 30 s). */
  waitFor(check: () => boolean, what: string, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

const TOKEN = generateToken();

// The engine reads the model server's address once, when its module loads, so one scripted server serves every harness of
// a test file; each harness swaps in its own script and clears the recorded calls. It is unref'd: it never keeps a worker alive.
let sharedServer: { server: ScriptedOllama; script: (call: ScriptedModelCall) => ScriptedReply; generate?: (q: ScriptedQuestion) => string | undefined } | undefined;
let active = 0;
async function sharedModel(): Promise<NonNullable<typeof sharedServer>> {
  if (!sharedServer) {
    const holder = { server: undefined as unknown as ScriptedOllama, script: (() => ({ text: 'ok' })) as (call: ScriptedModelCall) => ScriptedReply, generate: undefined as ((q: ScriptedQuestion) => string | undefined) | undefined };
    holder.server = await startScriptedOllama((call) => holder.script(call), { generate: (q) => holder.generate?.(q) });
    sharedServer = holder;
    process.env.KARKEDIKHA_OLLAMA_URL = holder.server.url;
  }
  return sharedServer;
}

/** Builds the harness. Call `close()` when done (afterEach). The model URL is set in the environment BEFORE the executor module loads. */
export async function createPiHarness(options: PiHarnessOptions = {}): Promise<PiHarness> {
  const shared = await sharedModel();
  const model = shared.server;
  model.reset();
  shared.script = options.script ?? (() => ({ text: 'ok' }));
  shared.generate = options.generate;
  active += 1;
  if (options.realModel) process.env.KARKEDIKHA_OLLAMA_URL = options.realModel.url;
  const modelName = options.realModel?.model ?? 'fake-model';
  // Imported only now: the engine reads the model server's address when its module loads.
  const { RuntimeExecutor: Executor } = await import('../../runtime/executor');
  const { startApiServer } = await import('../../api/server');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-harness-'));
  const workspace = path.join(dir, 'project');
  fs.mkdirSync(workspace);
  for (const [rel, content] of Object.entries(options.files ?? {})) {
    const full = path.join(workspace, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const db = openCoreDatabase(path.join(dir, 'core.db')).db;
  const broadcaster = new EventBroadcaster();
  let governed: GovernedCapabilityRegistry | undefined;
  if (options.capabilities?.length) { governed = new GovernedCapabilityRegistry(); for (const c of options.capabilities) governed.register(c); }
  if (options.adapters) governed = await options.adapters(db, dir);
  // No `backend`: the production fork (executor.ts selectEngine -> runPiAgentLoop) is taken, not the legacy loops.
  const executor = new Executor(db, broadcaster, { defaultModel: modelName, dataDir: dir, defaultWorkingDirectory: workspace, ...(governed ? { governedCapabilities: governed } : {}) });
  const api: RunningApiServer = await startApiServer({
    db, token: TOKEN, broadcaster, dataDir: dir, executor, onShutdown: () => {},
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 'pi-harness', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
  });

  const h: PiHarness = {
    dir, workspace, db, executor, model,
    answer: options.answer ?? 'approve',
    start(text, opts = {}) {
      const conv = opts.conversationId ? { id: opts.conversationId } : createConversation(db, { mode: options.mode ?? 'baat_kar', actor: 'user' });
      appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
      const { attempt } = submitRequest(db, {
        clientId: 'desktop', currentMessage: text, requestedMode: options.mode ?? 'baat_kar', conversationId: conv.id, ...(opts.noFolder ? {} : { workspaceRoot: workspace }),
        requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: modelName, toolPermissionPolicy: { profile: 'confirm-mutations' },
        capability: { hasWorkspace: !opts.noFolder, gitCapable: false }, correlationId: `c-${Math.random()}`,
      } as Parameters<typeof submitRequest>[1]);
      return { attemptId: attempt.id, conversationId: conv.id, running: executor.execute(attempt.id) };
    },
    async run(text, opts) {
      const callsBefore = model.calls.length;
      const t = h.start(text, opts);
      const timeoutMs = options.turnTimeoutMs ?? 60_000;
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`the turn did not finish within ${timeoutMs} ms (attempt ${getAttempt(db, t.attemptId).status})`)), timeoutMs); });
      try { await Promise.race([t.running, timeout]); } finally { clearTimeout(timer); }
      return h.collect(t.attemptId, t.conversationId, callsBefore);
    },
    async stop(attemptId) {
      const res = await fetch(`http://127.0.0.1:${api.port}/v1/attempts/${attemptId}/cancel`, {
        method: 'POST', body: '{}',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'desktop', 'Idempotency-Key': `stop-${attemptId}-${Math.random()}` },
      });
      return res.status;
    },
    async get(route) { return await (await fetch(`http://127.0.0.1:${api.port}${route}`, { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Client-Id': 'desktop' } })).json() as Record<string, unknown>; },
    async post(route, body) {
      const res = await fetch(`http://127.0.0.1:${api.port}${route}`, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'desktop', 'Idempotency-Key': `post-${Math.random()}` } });
      return await res.json() as Record<string, unknown>;
    },
    collect(attemptId, conversationId, callsBefore = 0) {
      const events = db.all<{ domain: string; eventType: string; metadata: string }>('SELECT domain, eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY rowid', [attemptId])
        .map((e) => ({ domain: e.domain, eventType: e.eventType, metadata: safeJson(e.metadata) }));
      const assistant = listMessages(db, conversationId).filter((m) => m.role === 'assistant');
      return {
        attemptId,
        status: getAttempt(db, attemptId).status,
        reply: assistant.length ? String(assistant[assistant.length - 1].content ?? '') : '',
        outcome: events.filter((e) => e.eventType === 'final_verification_recorded').pop()?.metadata ?? {},
        events,
        toolRows: db.all<TurnRecord['toolRows'][number]>('SELECT toolName, status, argsSummary, exitCode FROM tool_invocations WHERE attemptId = ? ORDER BY rowid', [attemptId]),
        approvals: db.all<{ id: string; kind: string; status: string; resolution: string | null; summary: string }>('SELECT id, kind, status, resolution, summary FROM approvals WHERE attemptId = ? OR summary LIKE ? ORDER BY rowid', [attemptId, `%"scopeIdentity":"${attemptId}"%`])
          .map(({ summary, ...a }) => ({ ...a, toolName: String(safeJson(summary).toolName ?? '') })),
        modelCalls: model.calls.slice(callsBefore),
      };
    },
    workspaceFiles() {
      const out: string[] = [];
      const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(path.relative(workspace, f).replace(/\\/g, '/')); } };
      walk(workspace);
      return out.sort();
    },
    async waitFor(check, what, timeoutMs = 30_000) {
      const deadline = Date.now() + timeoutMs;
      while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    async close() {
      clearInterval(decider);
      await api.close();
      db.close();
      active -= 1;
      shared.script = () => ({ text: 'ok' });
      for (let i = 0; i < 20; i += 1) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
      }
    },
  };

  // The simulated user: answers the cards that are pending, as the desktop's approval buttons would.
  const decider = setInterval(() => {
    if (h.answer === 'none') return;
    for (const a of listPendingApprovals(db)) {
      try {
        resolveApproval(db, a.id, { hostVerified: true, resolution: h.answer === 'approve' ? 'approved' : 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' });
      } catch { /* resolved meanwhile */ }
    }
  }, 30);
  return h;
}

function safeJson(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return {}; }
}
