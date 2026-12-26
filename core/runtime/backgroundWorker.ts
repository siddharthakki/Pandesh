/**
 * Background worker runtime for nonblocking task delegation.
 *
 * Runs long-running background tasks (e.g. Gmail contract extraction) independently
 * of interactive chat turns. Yields cooperatively to interactive priority lanes at
 * every tool and inference boundary so GPU budget and conversation responsiveness
 * are fully preserved.
 */
import { unwrapGoogleAccountText } from './connectors/googleAccountScope';
import type { CoreDatabase } from '../db/connection';
import { isEverythingStopped } from '../security/kernel';
import type { EventBroadcaster } from '../ws/broadcaster';
import {
  getBackgroundTask,
  getLatestBackgroundTask,
  updateBackgroundTask,
  recordBackgroundTaskCheckpoint,
  getActiveBackgroundTask,
  listBackgroundTasks,
  createBackgroundTask,
  cancelBackgroundTask,
  type BackgroundTaskRecord,
} from '../domain/backgroundTasks';
import { createCheckpoint } from '../domain/checkpoints';
import { ensureTaskOutcome, finalizeTaskOutcome, updateTaskOutcome } from '../domain/taskOutcomes';
import { createAttempt, getAttempt, transitionAttempt, failAttempt } from '../domain/attempts';
import { createRequest } from '../domain/requests';
import { appendMessage } from '../domain/conversations';
import { startToolInvocation, completeToolInvocation } from '../domain/toolInvocations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { interactiveLane, DEFAULT_MAX_TOOL_YIELD_MS } from './interactiveLane';
import { synthesizeContractInventory } from '../domain/contractInventory';
import { subjectWords } from '../domain/conversationRelevance';

/** Control verbs the routing below already matched; they are not a subject of their own. */
const CONTROL_WORDS = ['cancel', 'stop', 'abort', 'show', 'view', 'see', 'display', 'check', 'status', 'going'];
/** Words that name the extraction task itself. */
const EXTRACTION_TASK_WORDS = ['contract', 'contracts', 'agreement', 'agreements', 'extraction', 'extract', 'gmail', 'inventory'];
const NAMES_EXTRACTION_TASK = /\b(?:contracts?|agreements?|extract(?:ion)?|gmail|inventory)\b/i;

/**
 * What a control request ("cancel", "status?", "continue", "show results") is about: nothing but the control verb
 * ('none'), the extraction task itself ('task'), or some other subject ('other' — "stop the music", "cancel the
 * reminder"), which must never be routed to the extraction task.
 */
function controlRequestSubject(text: string): 'none' | 'task' | 'other' {
  if (subjectWords(text, [...CONTROL_WORDS, ...EXTRACTION_TASK_WORDS]).length > 0) return 'other';
  return NAMES_EXTRACTION_TASK.test(text) ? 'task' : 'none';
}
import { readConnector } from './assistantBrief';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import type { ConnectorId } from '../shared/wireTypes';
import { CoreError } from '../domain/errors';
import { nowIso } from '../domain/ids';
import { enqueueNotification } from '../domain/notificationOutbox';
import { hasConnectorPermission } from '../domain/connectors';
import { decideAutoResume, ledgerFacts, type AutoResumeDecision, type AutoResumeFacts } from './replayPolicy';

export const BACKGROUND_WORKER_ACTOR = 'core:background_worker';
export const BACKGROUND_WORKER_CLIENT_ID = 'core:background_worker';

export interface BackgroundWorkerConnectorsBridge {
  dispatch(toolName: string, args: Record<string, unknown>): Promise<any>;
}

export interface BackgroundWorkerOptions {
  connectorRegistry?: Map<ConnectorId, ConnectorAdapter>;
  connectors?: BackgroundWorkerConnectorsBridge;
  cwd?: string;
  toolExecutor?: (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ status: string; output: string }>;
  signal?: AbortSignal;
  autoStart?: boolean;
}

const activeWorkerControllers = new Map<string, AbortController>();

/** True while a background worker in this process runs the task this attempt belongs to (Build 236 liveness rule). */
/** Build 237: the background tasks a worker in this process is running now (the update-readiness signal). */
export function activeBackgroundTaskIds(): string[] {
  return [...activeWorkerControllers.keys()];
}

export function isBackgroundAttemptActive(db: CoreDatabase, attemptId: string): boolean {
  if (activeWorkerControllers.size === 0) return false;
  try {
    const task = db.get<{ id: string }>('SELECT id FROM background_tasks WHERE attemptId = ? LIMIT 1', [attemptId]);
    return Boolean(task && activeWorkerControllers.has(task.id));
  } catch {
    return false;
  }
}

/**
 * Checks if a user message is a request to extract Gmail contracts.
 */
export function isGmailContractExtractionRequest(text: string): boolean {
  const norm = text.trim().toLowerCase();
  return (
    /\b(?:extract|find|inventory|gather|scan|audit|get)\s+(?:all\s+)?(?:the\s+)?(?:my\s+)?(?:contracts?|agreements?|leases?|ndas?)\s+(?:from|in)\s+(?:my\s+)?(?:gmail|email|mailbox)\b/i.test(norm)
    || /\b(?:gmail|email)\s+contract\s+extraction\b/i.test(norm)
    || /^(?:extract\s+(?:all\s+)?contracts?|find\s+(?:all\s+)?contracts?|inventory\s+(?:all\s+)?contracts?)$/i.test(norm)
  );
}

/**
 * Checks if a message is asking for task status.
 */
export function isTaskStatusRequest(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (/\b(?:pr|pull request|git|branch|server|deploy|deployment|flight|order|build)\b/i.test(norm)) {
    return false;
  }
  return /\b(?:what(?:'s| is) (?:the )?status|task status|status\??|check status|how(?:'s| is) (?:the )?(?:task|extraction|it) going)\b/i.test(norm);
}

/**
 * Checks if a message is asking to show results.
 */
export function isShowResultsRequest(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (/\b(?:test|tests|benchmark|benchmarks|sql|query|build)\b/i.test(norm)) {
    return false;
  }
  return /\b(?:show (?:my |the )?results?|view results?|see results?|display results?|contract inventory|show contracts?)\b/i.test(norm);
}

/**
 * Checks if a message is asking to cancel background work.
 */
export function isCancelTaskRequest(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (/\b(?:flight|ticket|subscription|order|booking|reservation|event|meeting)\b/i.test(norm)) {
    return false;
  }
  return /\b(?:cancel(?: the task| extraction| my extraction)?|stop(?: the task| extraction)?|abort(?: the task| extraction)?)\b/i.test(norm);
}

/**
 * Checks if a message is asking to continue or resume background work.
 */
export function isContinueTaskRequest(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (/\b(?:story|writing|essay|code|script|chapter|poem)\b/i.test(norm)) {
    return false;
  }
  return /\b(?:continue(?: the task| extraction)?|resume(?: the task| extraction)?)\b/i.test(norm);
}

export interface BackgroundTaskRoutingDecision {
  shouldRoute: boolean;
  intent: 'start' | 'status' | 'cancel' | 'continue' | 'results' | null;
  activeTask?: BackgroundTaskRecord;
  latestTask?: BackgroundTaskRecord;
}

/**
 * Context-aware routing for background tasks.
 * Prevents generic prompts ("Continue", "Cancel", "What's the status?", "Show my results")
 * from hijacking unrelated conversations where no active task or matching context exists.
 */
export function routeBackgroundTaskIntent(
  db: CoreDatabase,
  conversationId: string | undefined,
  requestText: string,
): BackgroundTaskRoutingDecision {
  if (isGmailContractExtractionRequest(requestText)) {
    return { shouldRoute: true, intent: 'start' };
  }

  const activeTask = conversationId
    ? getActiveBackgroundTask(db, { conversationId, taskType: 'gmail_contract_extraction' })
    : undefined;
  const latestTask = activeTask ?? (conversationId
    ? getLatestBackgroundTask(db, { conversationId, taskType: 'gmail_contract_extraction' })
    : undefined);

  // The latest request is authoritative: a control word routes here only when the request is about this task
  // (it names it, or says nothing but the control word while such a task exists). "Stop the music" is not.
  const subject = controlRequestSubject(requestText);
  if (subject === 'other') return { shouldRoute: false, intent: null, activeTask, latestTask };
  const mentionsExtraction = subject === 'task';

  if (isTaskStatusRequest(requestText)) {
    if (activeTask || mentionsExtraction) {
      return { shouldRoute: true, intent: 'status', activeTask, latestTask };
    }
  }

  if (isCancelTaskRequest(requestText)) {
    if (activeTask || mentionsExtraction) {
      return { shouldRoute: true, intent: 'cancel', activeTask, latestTask };
    }
  }

  if (isContinueTaskRequest(requestText)) {
    if ((latestTask && (latestTask.status === 'cancelled' || latestTask.status === 'failed')) || mentionsExtraction) {
      return { shouldRoute: true, intent: 'continue', activeTask, latestTask };
    }
  }

  if (isShowResultsRequest(requestText)) {
    if (mentionsExtraction || Boolean(latestTask?.resultData) || Boolean(activeTask)) {
      return { shouldRoute: true, intent: 'results', activeTask, latestTask };
    }
  }

  return { shouldRoute: false, intent: null, activeTask, latestTask };
}

/**
 * Starts a background task for Gmail contract extraction.
 * Prevents duplicate execution if an active task already exists in the conversation.
 */
export function startGmailContractExtractionTask(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  input: {
    conversationId: string;
    objective?: string;
  },
  options: BackgroundWorkerOptions = {},
): { alreadyRunning: boolean; task: BackgroundTaskRecord } {
  const existing = getActiveBackgroundTask(db, {
    conversationId: input.conversationId,
    taskType: 'gmail_contract_extraction',
  });
  if (existing) {
    return { alreadyRunning: true, task: existing };
  }

  const objective = input.objective ?? 'Extract all contracts from my Gmail.';
  const req = createRequest(db, {
    clientId: BACKGROUND_WORKER_CLIENT_ID,
    conversationId: input.conversationId,
    currentMessage: objective,
    requestedMode: 'saath_kar',
    resolvedMode: 'saath_kar',
    routeReason: 'background_task_delegation',
    contextPolicy: {
      includeConversationHistory: true,
      includeProjectContext: false,
      includeRepositoryContext: false,
      includeGlobalStoryContext: false,
    },
    correlationId: `corr_bg_${Date.now()}`,
  });

  const attempt = createAttempt(db, {
    requestId: req.id,
    kind: 'saath_kar',
    actor: BACKGROUND_WORKER_ACTOR,
    clientId: BACKGROUND_WORKER_CLIENT_ID,
    context: {
      workspaceRoot: options.cwd ?? null,
      allowedTools: ['gmail_search', 'gmail_read_thread', 'gmail_read_attachment'],
    },
  });

  // Stamp durable task outcome record
  ensureTaskOutcome(db, {
    attemptId: attempt.id,
    conversationId: input.conversationId,
    requestId: req.id,
    objective,
  });

  updateTaskOutcome(db, {
    attemptId: attempt.id,
    successCriteria: [
      'Search Gmail for contract and agreement candidates',
      'Inspect candidate threads and attachments',
      'Extract and parse attachment text from documents/PDFs',
      'Classify confirmed contracts vs candidates/marketing notices',
      'Synthesize verified contract inventory table and coverage summary',
    ],
    capabilities: ['gmail'],
    status: 'in_progress',
    nextAction: 'Search Gmail for candidate contracts',
  });

  // Stamp initial checkpoint
  createCheckpoint(db, {
    attemptId: attempt.id,
    kind: 'task_started',
    metadata: { objective, taskType: 'gmail_contract_extraction' },
    actor: BACKGROUND_WORKER_ACTOR,
  });

  const task = createBackgroundTask(db, {
    attemptId: attempt.id,
    conversationId: input.conversationId,
    taskType: 'gmail_contract_extraction',
    objective,
    status: 'in_progress',
    completionCriteria: [
      'Search Gmail for contract and agreement candidates',
      'Inspect candidate threads and attachments',
      'Extract and parse attachment text from documents/PDFs',
      'Classify confirmed contracts vs candidates/marketing notices',
      'Synthesize verified contract inventory table and coverage summary',
    ],
    payload: {
      stage: 'search',
      candidateThreadIds: null,
      processedThreadIds: [],
      toolCallsRecorded: [],
    },
  });

  recordBackgroundTaskCheckpoint(db, task.id, {
    kind: 'task_started',
    summary: 'Gmail contract extraction started in background',
    timestamp: nowIso(),
    metadata: { attemptId: attempt.id },
  });

  // Start background worker execution (independent of caller) if autoStart is not false
  if (options.autoStart !== false) {
    void runBackgroundTask(db, broadcaster, task.id, options).catch((err) => {
      console.error(`[backgroundWorker] Task ${task.id} execution failed:`, err);
    });
  }

  return { alreadyRunning: false, task };
}

export function resetActiveWorkersForTesting(): void {
  for (const controller of activeWorkerControllers.values()) {
    try {
      controller.abort();
    } catch {}
  }
  activeWorkerControllers.clear();
}

/**
 * Runs execution of a background task to completion or cancellation.
 */
export async function runBackgroundTask(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  taskId: string,
  options: BackgroundWorkerOptions = {},
): Promise<void> {
  const task = getBackgroundTask(db, taskId);
  if (!task) return;
  if (task.status === 'completed' || task.status === 'cancelled') return;

  const controller = new AbortController();
  activeWorkerControllers.set(taskId, controller);
  const signal = options.signal ?? controller.signal;

  try {
    if (task.taskType === 'gmail_contract_extraction') {
      await executeGmailContractExtraction(db, broadcaster, task, options, signal);
    }
  } catch (err: any) {
    if (signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_INVALID_STATE') {
      return;
    }
    const latest = getBackgroundTask(db, taskId);
    if (latest?.status === 'cancelled') {
      return;
    }
    console.error(`[backgroundWorker] Task ${taskId} failed:`, err);
    try {
      updateBackgroundTask(db, taskId, {
        status: 'failed',
        error: err?.message || String(err),
        completedAt: nowIso(),
      });
      try {
        enqueueNotification(db, { kind: 'task_failed', sourceId: taskId, title: 'A background task failed', body: String(err?.message || err).slice(0, 300) });
      } catch { /* advisory */ }
      failAttempt(db, task.attemptId, {
        actor: BACKGROUND_WORKER_ACTOR,
        failureReason: err?.message || 'Background worker encountered an unhandled error',
      });
    } catch {}
  } finally {
    if (activeWorkerControllers.get(taskId) === controller) {
      activeWorkerControllers.delete(taskId);
    }
  }
}

export function cancelBackgroundTaskWorker(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  taskId: string,
  reason = 'Cancelled by user',
): BackgroundTaskRecord {
  const controller = activeWorkerControllers.get(taskId);
  if (controller) {
    controller.abort();
    activeWorkerControllers.delete(taskId);
  }
  const cancelled = cancelBackgroundTask(db, taskId, reason);
  settleCancelledTask(db, broadcaster, taskId);
  return cancelled;
}

function settleCancelledTask(db: CoreDatabase, broadcaster: EventBroadcaster | undefined, taskId: string): void {
  const current = getBackgroundTask(db, taskId);
  if (!current) return;
  updateBackgroundTask(db, taskId, {
    status: 'cancelled',
    error: 'Cancelled by user',
    completedAt: nowIso(),
  });
  try {
    const attempt = getAttempt(db, current.attemptId);
    if (attempt.status === 'running') {
      transitionAttempt(db, current.attemptId, {
        toStatus: 'cancelling',
        actor: BACKGROUND_WORKER_ACTOR,
        reason: 'Background task was cancelled by user',
      });
    }
    const refreshed = getAttempt(db, current.attemptId);
    if (refreshed.status !== 'cancelled' && refreshed.status !== 'completed' && refreshed.status !== 'failed') {
      transitionAttempt(db, current.attemptId, {
        toStatus: 'cancelled',
        actor: BACKGROUND_WORKER_ACTOR,
        reason: 'Background task was cancelled by user',
      });
    }
  } catch {}
  updateTaskOutcome(db, {
    attemptId: current.attemptId,
    status: 'blocked',
    blocker: 'Task cancelled by user',
    nextAction: 'Restart task when ready',
  });
}

/**
 * Resumes a background task from a paused, cancelled, or failed state.
 * Allocates a valid new execution attempt so the attempt ledger and task state agree.
 */
export function resumeBackgroundTask(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  taskId: string,
  options: BackgroundWorkerOptions = {},
): { resumed: boolean; task: BackgroundTaskRecord } {
  let task = getBackgroundTask(db, taskId);
  if (!task) {
    throw new CoreError('not_found', `Background task ${taskId} not found`);
  }

  if (task.status === 'completed') {
    return { resumed: false, task };
  }

  const prevAttempt = getAttempt(db, task.attemptId);
  const isTerminalAttempt = !prevAttempt || ['completed', 'failed', 'cancelled'].includes(prevAttempt.status);

  // If already active or queued and the attempt is NOT terminal, ensure worker process is active
  if ((task.status === 'in_progress' || task.status === 'queued') && !isTerminalAttempt) {
    if (!activeWorkerControllers.has(taskId)) {
      void runBackgroundTask(db, broadcaster, taskId, options).catch((err) => {
        console.error(`[backgroundWorker] Task ${taskId} resumption failed:`, err);
      });
    }
    return { resumed: false, task };
  }

  // Previous attempt is in a terminal state (cancelled, failed, or completed) or task was paused/cancelled/failed.
  // Create a brand new execution attempt to maintain ledger integrity and ensure task & ledger agree.
  const resumeReq = createRequest(db, {
    clientId: BACKGROUND_WORKER_CLIENT_ID,
    conversationId: task.conversationId,
    currentMessage: `Resume: ${task.objective}`,
    requestedMode: 'saath_kar',
    resolvedMode: 'saath_kar',
    routeReason: 'background_task_resumption',
    contextPolicy: {
      includeConversationHistory: true,
      includeProjectContext: false,
      includeRepositoryContext: false,
      includeGlobalStoryContext: false,
    },
    correlationId: `corr_bg_resume_${Date.now()}`,
  });
  const newAttempt = createAttempt(db, {
    requestId: resumeReq.id,
    kind: 'saath_kar',
    actor: BACKGROUND_WORKER_ACTOR,
    clientId: BACKGROUND_WORKER_CLIENT_ID,
    context: {
      workspaceRoot: options.cwd ?? null,
      allowedTools: ['gmail_search', 'gmail_read_thread', 'gmail_read_attachment'],
    },
  });

  ensureTaskOutcome(db, {
    attemptId: newAttempt.id,
    conversationId: task.conversationId,
    requestId: resumeReq.id,
    objective: task.objective,
  });

  updateTaskOutcome(db, {
    attemptId: newAttempt.id,
    successCriteria: task.completionCriteria,
    capabilities: ['gmail'],
    status: 'in_progress',
    nextAction: 'Resume Gmail contract extraction from last checkpoint',
  });

  createCheckpoint(db, {
    attemptId: newAttempt.id,
    kind: 'task_resumed',
    metadata: {
      taskId: task.id,
      previousAttemptId: prevAttempt?.id ?? task.attemptId,
      stage: task.payload?.stage,
    },
    actor: BACKGROUND_WORKER_ACTOR,
  });

  task = updateBackgroundTask(db, task.id, {
    attemptId: newAttempt.id,
    status: 'in_progress',
    error: null,
    completedAt: null,
  });

  recordBackgroundTaskCheckpoint(db, task.id, {
    kind: 'task_resumed',
    summary: `Gmail contract extraction resumed under new attempt ${newAttempt.id}`,
    timestamp: nowIso(),
    metadata: { attemptId: newAttempt.id, previousAttemptId: prevAttempt?.id ?? task.attemptId },
  });

  void runBackgroundTask(db, broadcaster, task.id, options).catch((err) => {
    console.error(`[backgroundWorker] Task ${task.id} execution failed:`, err);
  });

  return { resumed: true, task };
}

/**
 * Invokes a tool either via caller-injected toolExecutor, connectors bridge, or Core connector registry.
 */
async function invokeTool(
  db: CoreDatabase,
  attemptId: string,
  toolName: string,
  args: Record<string, unknown>,
  options: BackgroundWorkerOptions,
  signal: AbortSignal,
): Promise<{ status: string; output: string }> {
  const inv = startToolInvocation(db, {
    attemptId,
    toolName,
    argsSummary: args,
    actor: BACKGROUND_WORKER_ACTOR,
    clientId: BACKGROUND_WORKER_CLIENT_ID,
  });

  let result: { status: string; output: string };
  try {
    if (options.toolExecutor) {
      result = await options.toolExecutor(toolName, args, signal);
    } else if (options.connectors) {
      const outcome = await options.connectors.dispatch(toolName, args);
      if (outcome.outcome === 'executed') {
        const evidence = outcome.toolInvocation?.evidence as Record<string, unknown> | undefined;
        const output = typeof evidence?.output === 'string' ? evidence.output : JSON.stringify(evidence ?? outcome);
        result = { status: outcome.toolInvocation?.status === 'succeeded' ? 'succeeded' : 'failed', output };
      } else {
        result = { status: 'failed', output: JSON.stringify({ error: outcome.reason ?? 'tool not executed' }) };
      }
    } else {
      const adapters = options.connectorRegistry ?? new Map();
      const cwd = options.cwd ?? process.cwd();
      const readRes = await readConnector(db, adapters, 'gmail', toolName, args, cwd, signal);
      if (readRes.ok) {
        result = { status: 'succeeded', output: JSON.stringify(readRes.data) };
      } else {
        result = { status: 'failed', output: JSON.stringify({ error: readRes.reason ?? 'failed' }) };
      }
    }
  } catch (err: any) {
    result = { status: 'failed', output: JSON.stringify({ error: err?.message || String(err) }) };
  }

  if (!signal.aborted) {
    try {
      completeToolInvocation(db, inv.id, {
        status: result.status === 'succeeded' ? 'succeeded' : 'failed',
        exitCode: result.status === 'succeeded' ? 0 : 1,
        evidence: { output: result.output.slice(0, 10_000) },
        actor: BACKGROUND_WORKER_ACTOR,
        clientId: BACKGROUND_WORKER_CLIENT_ID,
      });
    } catch {}
  }

  return result;
}

/**
 * Executes Gmail contract extraction with incremental checkpoints and cooperative yielding.
 */
async function executeGmailContractExtraction(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  initialTask: BackgroundTaskRecord,
  options: BackgroundWorkerOptions,
  signal: AbortSignal,
): Promise<void> {
  let task = initialTask;
  let attemptId = task.attemptId;

  // Mark attempt running with claim owner if not already
  try {
    let attempt = getAttempt(db, attemptId);
    if (attempt.status === 'cancelled' || attempt.status === 'failed') {
      const resumeReq = createRequest(db, {
        clientId: BACKGROUND_WORKER_CLIENT_ID,
        conversationId: task.conversationId,
        currentMessage: `Resume: ${task.objective}`,
        requestedMode: 'saath_kar',
        resolvedMode: 'saath_kar',
        routeReason: 'background_task_resumption',
        contextPolicy: {
          includeConversationHistory: true,
          includeProjectContext: false,
          includeRepositoryContext: false,
          includeGlobalStoryContext: false,
        },
        correlationId: `corr_bg_resume_${Date.now()}`,
      });
      const newAttempt = createAttempt(db, {
        requestId: resumeReq.id,
        kind: 'saath_kar',
        actor: BACKGROUND_WORKER_ACTOR,
        clientId: BACKGROUND_WORKER_CLIENT_ID,
        context: {
          workspaceRoot: options.cwd ?? null,
          allowedTools: ['gmail_search', 'gmail_read_thread', 'gmail_read_attachment'],
        },
      });
      task = updateBackgroundTask(db, task.id, { attemptId: newAttempt.id });
      attemptId = newAttempt.id;
      ensureTaskOutcome(db, {
        attemptId: newAttempt.id,
        conversationId: task.conversationId,
        requestId: resumeReq.id,
        objective: task.objective,
      });
      attempt = newAttempt;
    }
    if (attempt.status === 'created' || attempt.status === 'queued') {
      transitionAttempt(db, attemptId, {
        toStatus: 'running',
        actor: BACKGROUND_WORKER_ACTOR,
        reason: 'Background extraction worker started',
      });
    }
    db.run(
      "UPDATE attempts SET claimOwner = ?, claimExpiresAt = ? WHERE id = ?",
      [BACKGROUND_WORKER_ACTOR, new Date(Date.now() + 3600_000).toISOString(), attemptId],
    );
  } catch {}

  const payload = { ...task.payload };
  const toolCallsRecorded: Array<{ tool: string; args?: any; result: any; status: string }> = Array.isArray(payload.toolCallsRecorded)
    ? [...payload.toolCallsRecorded]
    : [];
  let candidateThreadIds: string[] = Array.isArray(payload.candidateThreadIds) ? [...payload.candidateThreadIds] : [];
  const processedThreadIds: string[] = Array.isArray(payload.processedThreadIds) ? [...payload.processedThreadIds] : [];

  let parsedSearch: any = {};

  // Stage 1: Search Gmail for contracts if not already done
  if (payload.stage === 'search' || !payload.candidateThreadIds) {
    if (signal.aborted || getBackgroundTask(db, task.id)?.status === 'cancelled') {
      return;
    }

    // Yield to interactive priority lane before tool boundary
    await interactiveLane.yieldToInteractive(attemptId, signal);

    const searchArgs = { query: 'contract OR agreement OR lease OR rental OR "terms of service" OR NDA' };
    const searchRes = await invokeTool(db, attemptId, 'gmail_search', searchArgs, options, signal);

    try { parsedSearch = unwrapGoogleAccountText(searchRes.output) as typeof parsedSearch; } catch {}

    const isSearchFailed =
      searchRes.status !== 'succeeded' ||
      Boolean(parsedSearch?.error) ||
      Boolean(parsedSearch?.status === 'failed') ||
      Boolean(parsedSearch?.ok === false);

    if (isSearchFailed) {
      const failureReason =
        parsedSearch?.error ||
        parsedSearch?.reason ||
        (parsedSearch?.status === 'failed' ? (parsedSearch?.output || 'Gmail search failed') : null) ||
        (searchRes.status !== 'succeeded' ? searchRes.output : null) ||
        'Gmail search failed or was unauthorized';

      toolCallsRecorded.push({
        tool: 'gmail_search',
        args: searchArgs,
        status: 'failed',
        result: { content: [{ type: 'text', text: searchRes.output }] },
      });

      recordBackgroundTaskCheckpoint(db, task.id, {
        kind: 'search_failed',
        summary: `Gmail search failed: ${failureReason}`,
        timestamp: nowIso(),
        metadata: { error: failureReason },
      });

      updateTaskOutcome(db, {
        attemptId,
        status: 'blocked',
        blocker: failureReason,
        nextAction: 'Ensure Gmail is connected and authorized, then say "Continue" to retry.',
        summary: `Gmail search failed: ${failureReason}`,
      });

      finalizeTaskOutcome(db, attemptId, {
        verdict: 'unverified',
        reason: `Gmail search failed: ${failureReason}`,
        performed: [],
        refused: [],
        failed: ['gmail_search'],
      });

      try {
        failAttempt(db, attemptId, {
          failureReason,
          actor: BACKGROUND_WORKER_ACTOR,
        });
      } catch {}

      updateBackgroundTask(db, task.id, {
        status: 'failed',
        error: failureReason,
        resultSummary: `Gmail search failed: ${failureReason}`,
        completedAt: nowIso(),
      });

      appendMessage(db, task.conversationId, {
        role: 'assistant',
        content: `I could not complete your Gmail contract extraction because the search failed or was unauthorized: ${failureReason}.\n\nPlease ensure your Gmail account is connected and authorized, then say "Continue" to retry.`,
        actor: BACKGROUND_WORKER_ACTOR,
        clientId: BACKGROUND_WORKER_CLIENT_ID,
      });

      const failEvent = recordRuntimeEvent(db, {
        domain: 'background_task',
        entityId: task.id,
        eventType: 'background_task_failed',
        actor: BACKGROUND_WORKER_ACTOR,
        clientId: BACKGROUND_WORKER_CLIENT_ID,
        idempotencyKey: `bg_failed:${task.id}`,
        metadata: {
          taskId: task.id,
          attemptId,
          conversationId: task.conversationId,
          taskType: task.taskType,
          title: 'Gmail Contract Extraction Blocked',
          summary: `Gmail search failed: ${failureReason}`,
          error: failureReason,
        },
      });
      if (broadcaster && typeof broadcaster.publishRuntime === 'function') {
        broadcaster.publishRuntime(failEvent);
      }

      return;
    }

    const results: any[] = Array.isArray(parsedSearch.results)
      ? parsedSearch.results
      : (Array.isArray(parsedSearch.messages) ? parsedSearch.messages : []);

    toolCallsRecorded.push({
      tool: 'gmail_search',
      args: searchArgs,
      status: 'completed',
      result: { content: [{ type: 'text', text: searchRes.output }] },
    });

    candidateThreadIds = Array.from(new Set(results.map((r) => r.threadId || r.id).filter(Boolean)));

    createCheckpoint(db, {
      attemptId,
      kind: 'search_completed',
      metadata: { matched: parsedSearch.counts?.matched ?? results.length, found: results.length },
      actor: BACKGROUND_WORKER_ACTOR,
    });

    recordBackgroundTaskCheckpoint(db, task.id, {
      kind: 'search_completed',
      summary: `Search completed: found ${results.length} candidate messages across ${candidateThreadIds.length} threads`,
      timestamp: nowIso(),
      metadata: { count: results.length, threads: candidateThreadIds.length },
    });

    updateTaskOutcome(db, {
      attemptId,
      nextAction: 'Inspect candidate threads and attachment text',
      summary: `Found ${results.length} candidates in Gmail`,
    });

    payload.stage = 'inspect_threads';
    payload.candidateThreadIds = candidateThreadIds;
    payload.toolCallsRecorded = toolCallsRecorded;
    task = updateBackgroundTask(db, task.id, { payload });
  }

  // Stage 2: Inspect threads and attachment contents
  for (const threadId of candidateThreadIds) {
    if (signal.aborted || getBackgroundTask(db, task.id)?.status === 'cancelled') {
      return;
    }

    if (processedThreadIds.includes(threadId)) {
      continue;
    }

    // Yield to interactive lane before thread inspection
    await interactiveLane.yieldToInteractiveAtTool(attemptId, signal, DEFAULT_MAX_TOOL_YIELD_MS);

    const threadArgs = { threadId };
    const threadRes = await invokeTool(db, attemptId, 'gmail_read_thread', threadArgs, options, signal);

    let parsedThread: any = {};
    try { parsedThread = unwrapGoogleAccountText(threadRes.output) as typeof parsedThread; } catch {}

    toolCallsRecorded.push({
      tool: 'gmail_read_thread',
      args: threadArgs,
      status: threadRes.status === 'succeeded' ? 'completed' : 'failed',
      result: { content: [{ type: 'text', text: threadRes.output }] },
    });

    const messages: any[] = Array.isArray(parsedThread.messages) ? parsedThread.messages : [];
    const firstMsg = messages[0];
    const subject = firstMsg?.subject || threadId;

    createCheckpoint(db, {
      attemptId,
      kind: 'thread_inspected',
      metadata: { threadId, subject, messageCount: messages.length },
      actor: BACKGROUND_WORKER_ACTOR,
    });

    recordBackgroundTaskCheckpoint(db, task.id, {
      kind: 'thread_inspected',
      summary: `Inspected thread: ${subject}`,
      timestamp: nowIso(),
      metadata: { threadId, subject },
    });

    // Inspect any attachments in this thread
    for (const msg of messages) {
      const attachments: any[] = Array.isArray(msg.attachments) ? msg.attachments : [];
      for (const att of attachments) {
        if (signal.aborted || getBackgroundTask(db, task.id)?.status === 'cancelled') {
          return;
        }

        await interactiveLane.yieldToInteractiveAtTool(attemptId, signal, DEFAULT_MAX_TOOL_YIELD_MS);

        const attArgs = { messageId: msg.id, attachmentId: att.id, filename: att.filename, mimeType: att.mimeType };
        const attRes = await invokeTool(db, attemptId, 'gmail_read_attachment', attArgs, options, signal);

        toolCallsRecorded.push({
          tool: 'gmail_read_attachment',
          args: attArgs,
          status: attRes.status === 'succeeded' ? 'completed' : 'failed',
          result: { content: [{ type: 'text', text: attRes.output }] },
        });

        createCheckpoint(db, {
          attemptId,
          kind: 'attachment_read',
          metadata: { attachmentId: att.id, filename: att.filename, size: att.size },
          actor: BACKGROUND_WORKER_ACTOR,
        });

        recordBackgroundTaskCheckpoint(db, task.id, {
          kind: 'attachment_read',
          summary: `Extracted attachment: ${att.filename}`,
          timestamp: nowIso(),
          metadata: { attachmentId: att.id, filename: att.filename },
        });
      }
    }

    processedThreadIds.push(threadId);
    payload.processedThreadIds = processedThreadIds;
    payload.toolCallsRecorded = toolCallsRecorded;
    task = updateBackgroundTask(db, task.id, { payload });
  }

  // Stage 3: Synthesis & Verified Delivery
  if (signal.aborted || getBackgroundTask(db, task.id)?.status === 'cancelled') {
    return;
  }

  const inventoryMarkdown = synthesizeContractInventory(toolCallsRecorded) ||
    '### Contract Extraction Summary\nNo contract documents were found in the examined messages.';

  const isPartial =
    inventoryMarkdown.includes('Remaining unsearched coverage: UNKNOWN') ||
    inventoryMarkdown.includes('partial contract inventory') ||
    inventoryMarkdown.includes('[truncated]') ||
    toolCallsRecorded.some((t) => t.status === 'failed') ||
    Boolean(parsedSearch?.counts?.moreAvailable) ||
    Boolean(parsedSearch?.truncated) ||
    (typeof parsedSearch?.counts?.matched === 'number' && parsedSearch.counts.matched > candidateThreadIds.length);

  const deliveryHeader = isPartial
    ? "I've completed extraction for the examined Gmail messages (partial inventory — additional matching messages or candidates exist in your mailbox).\n\n"
    : "I've finished your Gmail contract extraction.\n\n";

  const resultSummary = isPartial
    ? 'Gmail contract extraction completed with partial coverage (additional candidate messages exist in Gmail).'
    : 'Gmail contract extraction completed with verified inventory table.';

  try {
    finalizeTaskOutcome(db, attemptId, {
      verdict: 'verified',
      reason: isPartial
        ? 'Gmail contract extraction completed with partial coverage verified from inspected messages'
        : 'Gmail contract extraction completed with verified evidence',
      performed: Array.from(new Set(toolCallsRecorded.map((t) => t.tool))),
      refused: [],
      failed: Array.from(new Set(toolCallsRecorded.filter((t) => t.status === 'failed').map((t) => t.tool))),
    });
  } catch (err) {
    console.warn('[backgroundWorker] task outcome finalize error:', err);
  }

  createCheckpoint(db, {
    attemptId,
    kind: 'task_completed',
    metadata: {
      candidatesInspected: candidateThreadIds.length,
      toolCalls: toolCallsRecorded.length,
      partialCoverage: isPartial,
    },
    actor: BACKGROUND_WORKER_ACTOR,
  });

  recordBackgroundTaskCheckpoint(db, task.id, {
    kind: 'task_completed',
    summary: isPartial
      ? 'Gmail contract extraction completed with partial coverage'
      : 'Gmail contract extraction successfully completed',
    timestamp: nowIso(),
    metadata: { threadsExamined: candidateThreadIds.length, partial: isPartial },
  });

  try {
    transitionAttempt(db, attemptId, {
      toStatus: 'completed',
      actor: BACKGROUND_WORKER_ACTOR,
      reason: 'Gmail contract extraction completed successfully',
    });
  } catch {}

  updateBackgroundTask(db, task.id, {
    status: 'completed',
    resultSummary,
    resultData: inventoryMarkdown,
    completedAt: nowIso(),
  });

  // Deliver the final evidence-backed result automatically into Pandesh conversation
  appendMessage(db, task.conversationId, {
    role: 'assistant',
    content: `${deliveryHeader}${inventoryMarkdown}`,
    actor: BACKGROUND_WORKER_ACTOR,
    clientId: BACKGROUND_WORKER_CLIENT_ID,
  });

  // Deliver in-app notification via runtime event stream
  const notificationEvent = recordRuntimeEvent(db, {
    domain: 'background_task',
    entityId: task.id,
    eventType: 'background_task_completed',
    actor: BACKGROUND_WORKER_ACTOR,
    clientId: BACKGROUND_WORKER_CLIENT_ID,
    idempotencyKey: `bg_completed:${task.id}`,
    metadata: {
      taskId: task.id,
      attemptId,
      conversationId: task.conversationId,
      taskType: task.taskType,
      title: isPartial ? 'Partial Gmail Contract Inventory Ready' : 'Gmail Contract Extraction Completed',
      summary: isPartial
        ? 'Partial Gmail contract inventory ready (additional messages exist in Gmail).'
        : 'Your Gmail contract extraction is finished.',
      text: isPartial
        ? 'Partial contract inventory table generated and delivered to conversation.'
        : 'Contract inventory table generated and delivered to conversation.',
    },
  });

  // The notification is queued durably; it counts as delivered only when the desktop reports it (see notificationOutbox).
  try {
    enqueueNotification(db, {
      kind: 'task_completed',
      sourceId: task.id,
      title: isPartial ? 'Partial Gmail Contract Inventory Ready' : 'Gmail Contract Extraction Completed',
      body: isPartial ? 'Partial contract inventory table delivered to your conversation.' : 'Contract inventory table delivered to your conversation.',
    });
  } catch { /* the result is already in the conversation; a queueing problem must not undo it */ }
  updateBackgroundTask(db, task.id, { notificationSent: true });

  if (broadcaster && typeof broadcaster.publishRuntime === 'function') {
    broadcaster.publishRuntime(notificationEvent);
  }
}

/** The calls a Gmail contract extraction makes: reads only (its attempts are frozen to these tools). */
const GMAIL_EXTRACTION_READS: ReadonlySet<string> = new Set(['gmail_search', 'gmail_read_thread', 'gmail_read_attachment']);
/** Background task types whose code only reads (external effects: none; local effects: its own result record). */
const READ_ONLY_BACKGROUND_TASKS: ReadonlySet<string> = new Set(['gmail_contract_extraction']);

/** Build 237: what the replay policy needs to know about an interrupted background task. */
export function backgroundResumeFacts(db: CoreDatabase, task: BackgroundTaskRecord): AutoResumeFacts {
  const payload = task.payload ?? {};
  // Every attempt this task has had (a resume runs under a new one): the current one and those its checkpoints name.
  const attemptIds = new Set<string>([task.attemptId]);
  for (const c of task.checkpoints ?? []) {
    const m = ((c as { metadata?: Record<string, unknown> }).metadata ?? {}) as Record<string, unknown>;
    for (const key of ['attemptId', 'previousAttemptId']) if (typeof m[key] === 'string' && m[key]) attemptIds.add(m[key] as string);
  }
  const ledger = ledgerFacts(db, [...attemptIds], GMAIL_EXTRACTION_READS);
  const recorded = Array.isArray(payload.toolCallsRecorded) ? (payload.toolCallsRecorded as Array<{ tool?: unknown }>) : [];
  const recordedNonReads = recorded.map((c) => String(c.tool ?? '')).filter((t) => t && !GMAIL_EXTRACTION_READS.has(t));
  const autoResume = (payload.autoResume ?? {}) as { count?: number; lastAt?: string };
  const authorized = hasConnectorPermission(db, 'gmail', 'read');
  // A real checkpoint: a stage this task's code knows, with the state that stage continues from.
  const checkpointValid = payload.stage === 'search'
    || (payload.stage === 'inspect_threads' && Array.isArray(payload.candidateThreadIds)
      && (payload.processedThreadIds === undefined || Array.isArray(payload.processedThreadIds)));
  return {
    checkpointValid,
    authorized,
    authorizationDetail: authorized ? undefined : 'Pandesh is no longer allowed to read Gmail',
    readOnlyKind: READ_ONLY_BACKGROUND_TASKS.has(task.taskType),
    nonReadCalls: [...ledger.nonReadCalls, ...recordedNonReads],
    unknownNonReads: ledger.unknownNonReads,
    autoResumes: Number(autoResume.count ?? 0),
    lastAutoResumeAt: autoResume.lastAt ?? null,
  };
}

/** Interrupted and not continued automatically: kept (with its checkpoint), shown now, and continued only by the person. */
function markBackgroundTaskInterrupted(db: CoreDatabase, broadcaster: EventBroadcaster | undefined, task: BackgroundTaskRecord, reason: string): void {
  const message = `Interrupted: Pandesh restarted while this task ran. It was not continued automatically because ${reason}. What it had already done is kept; press Continue to resume it.`;
  updateBackgroundTask(db, task.id, { status: 'failed', error: message, completedAt: nowIso() });
  try {
    const attempt = getAttempt(db, task.attemptId);
    if (!['completed', 'failed', 'cancelled'].includes(attempt.status)) {
      failAttempt(db, task.attemptId, { actor: BACKGROUND_WORKER_ACTOR, failureReason: message });
    }
  } catch { /* the task record carries the state */ }
  try {
    enqueueNotification(db, { kind: 'task_blocked', sourceId: `${task.id}:interrupted:${task.attemptId}`, title: 'A background task was interrupted', body: message.slice(0, 300) });
  } catch { /* advisory */ }
  const event = recordRuntimeEvent(db, {
    domain: 'background_task', entityId: task.id, eventType: 'background_task_interrupted', actor: BACKGROUND_WORKER_ACTOR, clientId: BACKGROUND_WORKER_CLIENT_ID,
    metadata: { taskId: task.id, attemptId: task.attemptId, conversationId: task.conversationId, reason },
  });
  if (broadcaster && typeof broadcaster.publishRuntime === 'function') broadcaster.publishRuntime(event);
}

/**
 * Scans for interrupted background tasks on Core boot (and every few seconds) and decides, by the Build 237 replay
 * policy, whether each may continue on its own; anything else is marked interrupted for the person to decide.
 */
export async function recoverBackgroundTasks(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  options: BackgroundWorkerOptions = {},
): Promise<BackgroundTaskRecord[]> {
  const pending = listBackgroundTasks(db, { status: 'in_progress', limit: 50 });
  const recovered: BackgroundTaskRecord[] = [];

  for (const task of pending) {
    if (activeWorkerControllers.has(task.id)) continue;
    // In progress with no worker in this process: it was interrupted (a restart). Build 237: never replayed blindly.
    // Facts that cannot be established mean the task is interrupted, never replayed.
    let decision: AutoResumeDecision;
    try { decision = decideAutoResume(backgroundResumeFacts(db, task)); } catch (error) {
      decision = { action: 'interrupt', reason: `its recorded state could not be read (${error instanceof Error ? error.message : String(error)})` };
    }
    if (decision.action === 'wait') continue;
    if (decision.action === 'interrupt') {
      markBackgroundTaskInterrupted(db, broadcaster, task, decision.reason);
      continue;
    }
    const autoResume = (task.payload.autoResume ?? {}) as { count?: number };
    updateBackgroundTask(db, task.id, { payload: { ...task.payload, autoResume: { count: (autoResume.count ?? 0) + 1, lastAt: nowIso() } } });
    const attempt = getAttempt(db, task.attemptId);
    if (!attempt || ['completed', 'failed', 'cancelled'].includes(attempt.status)) {
      const res = resumeBackgroundTask(db, broadcaster, task.id, options);
      if (res.resumed) {
        recovered.push(res.task);
      }
    } else {
      recovered.push(task);
      void runBackgroundTask(db, broadcaster, task.id, options).catch((err) => {
        console.error(`[backgroundWorker] Recovery of task ${task.id} failed:`, err);
      });
    }
  }

  return recovered;
}

/**
 * Starts the background task scheduler loop in Core.
 */
export function startBackgroundTaskLoop(
  db: CoreDatabase,
  broadcaster: EventBroadcaster | undefined,
  intervalMs = 5_000,
  options: BackgroundWorkerOptions = {},
): () => void {
  // Immediate recovery on boot
  if (!isEverythingStopped(db)) void recoverBackgroundTasks(db, broadcaster, options).catch(() => undefined);

  const timer = setInterval(() => {
    if (isEverythingStopped(db)) return;
    void recoverBackgroundTasks(db, broadcaster, options).catch(() => undefined);
  }, intervalMs);

  timer.unref?.();
  return () => {
    clearInterval(timer);
    for (const controller of activeWorkerControllers.values()) {
      controller.abort();
    }
    activeWorkerControllers.clear();
  };
}
