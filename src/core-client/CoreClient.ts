import * as crypto from 'node:crypto';
import { WebSocket } from 'ws';
import type { CoreConnectionState, CoreConnectionStatus } from './ConnectionState';
import type { TaskOverviewRow } from '../../core/domain/taskOverview';
import type { ResolveResult as ModelResolveWire, SelectResult as ModelSelectResultWire, SelectionStatus as ModelSelectionStatusWire } from '../../core/runtime/modelSelection';
export type { ModelResolveWire, ModelSelectResultWire, ModelSelectionStatusWire };
import type {
  BoardSnapshot,
  CoreInfo,
  StoryEventRecord,
  RuntimeEventRecord,
  RuntimeTokenFrame,
  ConversationRailEntry,
  ConversationRecord,
  ConversationMessageRecord,
  ConversationMode,
  MessageRole,
  RequestEnvelopeRecord,
  RequestedMode,
  ResolvedMode,
  ContextPolicy,
  ToolPermissionPolicy,
  AttemptRecord,
  AttemptStatus,
  AttemptKind,
  ModelInvocationRecord,
  ToolInvocationRecord,
  ApprovalRecord,
  ApprovalKind,
  CheckpointRecord,
  AttemptContextRecord,
  KarkeDikhaValidationEvidence,
  KarkeDikhaValidationResult,
  WorkspaceAttemptRehydration,
  TaskHistoryEntry,
  TaskHistoryDetail,
  ModelSelectionEvidence,
  RepositoryContextPackage,
  AttemptRetryEligibility,
  AttemptRetryStrategy,
  ExecutionQualityEvidenceInput,
  AttachmentRecord,
  AttachmentKind,
  ArtifactRecord,
  ArtifactKind,
  ResearchSessionRecord,
  ResearchApprovalRecord,
  ResearchSourceRecord,
  CitationRecord,
  ConversationBranchRecord,
  ResponseAlternativeRecord,
  ConversationSearchResult,
  ConversationExport,
  EngineeringProductRequestRecord,
  EngineeringSprintRecord,
  EngineeringSprintItemRecord,
  EngineeringAssignmentRecord,
  EngineeringCiEvidenceRecord,
  CapabilityDispatchResult,
  CapabilityActionsSnapshot,
  RecentWorkspaceCapabilityActionsSnapshot,
  WorkspaceConversationLedgerSnapshot,
  ConversationWorkingStateRecord,
  ConversationConstraint,
  ConversationRelevantFile,
  ConversationPendingAction,
  ConversationExecutionPolicy,
  ClientType,
  ConnectorId,
  ConnectorStatus,
  ConnectorPermissions,
  AssistantBrief,
  DailyBriefRoutine,
} from '../../core/shared/wireTypes';

const MAX_RECONNECT_DELAY_MS = 30_000;
const BASE_RECONNECT_DELAY_MS = 1_000;
/**
 * How many times the client reopens the WebSocket on its own before it stops
 * and hands the decision back to the operator.
 *
 * Five attempts with exponential backoff is about half a minute of trying:
 * long enough for a Core that is restarting to come back on its own, short
 * enough that a Core that is gone does not leave the app looking broken for
 * minutes. After the cap the client is `disconnected`, the host re-launches
 * the Core once, and the operator gets a "Retry" button if that did not work.
 */
const MAX_RECONNECT_ATTEMPTS = 5;
const HEARTBEAT_STALE_MS = 45_000; // no server ping/pong/message for this long => assume dead, reconnect

/** Build 249: GET /v1/models/choices (core/runtime/modelChoices.ts). */
/** Stop-all state as Core reports it (the SAFE_MODE status). `active` is the only field the screens depend on. */
export interface StopState {
  active: boolean;
  reason: string | null;
  activatedAt: string | null;
  activatedBy: string | null;
}

export interface DesktopModelChoicesWire {
  at: string;
  auto: { selectable: boolean; code?: string; reason?: string };
  engines: Array<{ id: string; label: string; kind: string; baseUrl: string; reachable: boolean; modelCount: number; loaded: string[] }>;
  choices: Array<{ ref: string; engine: string; model: string; selectable: boolean; code?: string; reason?: string; note?: string; loaded?: boolean; advanced?: true; canSee?: boolean; canUseTools?: boolean }>;
  problems: string[];
}

export interface CoreClientOptions {
  baseUrl: string;
  token: string;
  clientId: string;
  clientVersion: string;
  /** Defaults to `vscode` so the extension host is unchanged. */
  clientType?: ClientType;
  /** Host-only secret sent as X-Host-Token on decisions that stand for the user (worker approvals). */
  hostToken?: string;
  /**
   * Test seam. Production Core pings every 15s; the watchdog uses 45s.
   * Override only in focused heartbeat tests.
   */
  heartbeatStaleMs?: number;
  onStatusChange?: (status: CoreConnectionStatus) => void;
  onStoryEvent?: (event: StoryEventRecord) => void;
  onRuntimeEvent?: (event: RuntimeEventRecord) => void;
  /** Ephemeral live token deltas (M32 Priority 1 Core-owned execution). Not
   * deduped/replayed — see `RuntimeTokenFrame`'s doc comment. */
  onRuntimeToken?: (frame: RuntimeTokenFrame) => void;
}

interface CoreRequestInit {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
}

export interface CoreKarkeDikhaWorkerCredentials {
  fenceToken: string;
  owner: string;
  frozenContextHash: string;
}

export interface CoreKarkeDikhaWorkerClaim {
  attempt: AttemptRecord;
  context: AttemptContextRecord;
  fence: { attemptId: string; token: string; generation: number; owner: string; expiresAt: string };
}

export class CoreApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CoreApiError';
  }
}

/** Replay after a reconnect: events per page, and the most pages one replay may read (a bounded catch-up, not an unbounded loop). */
export const REPLAY_PAGE_SIZE = 200;
export const REPLAY_MAX_PAGES = 50;

/**
 * Production Core client: real HTTP requests, a real authenticated
 * WebSocket connection with bounded exponential-backoff reconnect and
 * replay-on-reconnect via `/v1/events?after=`, and event dedup by ID. Never
 * falls back to any local Board store when disconnected — callers see the
 * connection state and must wait/retry.
 */
export class CoreClient {
  private status: CoreConnectionStatus = { state: 'starting' };
  private ws: WebSocket | undefined;
  private lastSeenSequence = 0;
  private seenEventIds = new Set<string>();
  private lastSeenRuntimeSequence = 0;
  private seenRuntimeEventIds = new Set<string>();
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private heartbeatWatchdog: NodeJS.Timeout | undefined;
  private lastMessageAt = Date.now();
  private disposed = false;

  constructor(private readonly options: CoreClientOptions) {}

  getStatus(): CoreConnectionStatus {
    return this.status;
  }

  private setStatus(status: CoreConnectionStatus): void {
    this.status = status;
    this.options.onStatusChange?.(status);
  }

  async start(): Promise<void> {
    await this.registerClient();
    const snapshot = await this.fetchBoardSnapshot();
    this.lastSeenSequence = snapshot.latestSequence;
    this.connectWebSocket();
  }

  async registerClient(): Promise<void> {
    await this.request('/v1/clients/register', {
      method: 'POST',
      body: {
        clientType: this.options.clientType ?? 'vscode',
        clientVersion: this.options.clientVersion,
      },
    });
  }

  async fetchBoardSnapshot(projectId?: string): Promise<BoardSnapshot> {
    return this.request<BoardSnapshot>('/v1/board/snapshot', { query: { projectId } });
  }

  // M37 engineering-company API. The Core owns these durable records; this
  // client is only a transport and never keeps a fallback organization store.
  async createEngineeringProductRequest(input: Record<string, unknown>): Promise<EngineeringProductRequestRecord> { return this.request('/v1/engineering/product-requests', { method: 'POST', body: input }); }
  async approveEngineeringProductRequest(id: string): Promise<EngineeringProductRequestRecord> { return this.request(`/v1/engineering/product-requests/${id}/approve`, { method: 'POST', body: {} }); }
  async planEngineeringSprint(input: Record<string, unknown>): Promise<{ sprint: EngineeringSprintRecord; items: EngineeringSprintItemRecord[] }> { return this.request('/v1/engineering/sprints', { method: 'POST', body: input }); }
  async startEngineeringSprint(id: string): Promise<EngineeringSprintRecord> { return this.request(`/v1/engineering/sprints/${id}/start`, { method: 'POST', body: {} }); }
  async dispatchEngineeringSprint(id: string, input: Record<string, unknown>): Promise<EngineeringAssignmentRecord | undefined> { return this.request(`/v1/engineering/sprints/${id}/dispatch`, { method: 'POST', body: input }); }
  async ingestEngineeringCiFailure(input: Record<string, unknown>): Promise<EngineeringCiEvidenceRecord> { return this.request('/v1/engineering/ci/failure', { method: 'POST', body: input }); }
  async engineeringSnapshot(projectId: string): Promise<{ requests: EngineeringProductRequestRecord[]; sprints: EngineeringSprintRecord[]; assignments: EngineeringAssignmentRecord[]; ci: EngineeringCiEvidenceRecord[] }> { return this.request('/v1/engineering/snapshot', { query: { projectId } }); }

  /** Delivers the OrcaRouter credential to Core's memory-only store (never persisted or echoed back). */
  async setOrcaRouterCredential(baseUrl: string, apiKey: string): Promise<{ configured: boolean; baseUrl?: string }> {
    return this.request('/v1/providers/orcarouter/credential', { method: 'POST', body: { baseUrl, apiKey } });
  }

  async clearOrcaRouterCredential(): Promise<{ configured: boolean }> {
    return this.request('/v1/providers/orcarouter/credential', { method: 'DELETE' });
  }

  /** Cloud pool credentials: same memory-only contract as OrcaRouter, for any catalog provider id. */
  async setProviderCredential(provider: string, baseUrl: string, apiKey: string): Promise<{ configured: boolean; baseUrl?: string }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/credential`, { method: 'POST', body: { baseUrl, apiKey } });
  }

  async clearProviderCredential(provider: string): Promise<{ configured: boolean }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/credential`, { method: 'DELETE' });
  }

  async clearAllProviderCredentials(): Promise<{ providers: string[] }> {
    return this.request('/v1/providers', { method: 'DELETE' });
  }

  /** A request that stands for the person at the Pandesh window (host-only routes): adds the X-Host-Token. */
  async requestAsHost<T>(path: string, init: CoreRequestInit = {}): Promise<T> {
    return this.request<T>(path, { ...init, headers: { ...(init.headers ?? {}), ...(this.options.hostToken ? { 'X-Host-Token': this.options.hostToken } : {}) } });
  }

  async request<T>(path: string, init: CoreRequestInit = {}): Promise<T> {
    const url = new URL(path, this.options.baseUrl);
    if (init.query) {
      for (const [key, value] of Object.entries(init.query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.token}`,
      'X-Client-Id': this.options.clientId,
      ...init.headers,
    };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
    else if (init.method && init.method !== 'GET') headers['Idempotency-Key'] = crypto.randomUUID();

    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    // 401 = the token itself is missing or wrong, so the whole connection is unusable. 403 = a valid caller asked for
    // a route it may not use (e.g. a host-only route without the host token): that one request fails, the connection
    // stays up. Treating 403 as a credential failure took the whole app down from one card (Build 165).
    if (res.status === 401) {
      this.setStatus({ state: 'authentication_failed', detail: `${path} rejected credentials` });
    }

    const bodyJson = await res.json().catch(() => undefined);
    if (!res.ok) {
      const error = (bodyJson as { error?: { code: string; message: string; details?: Record<string, unknown> } } | undefined)?.error;
      throw new CoreApiError(res.status, error?.code ?? 'internal_error', error?.message ?? `request to ${path} failed`, error?.details);
    }
    return bodyJson as T;
  }

  private connectWebSocket(): void {
    if (this.disposed) return;
    const wsUrl = this.options.baseUrl.replace(/^http/, 'ws') + '/v1/ws';
    const socket = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${this.options.token}` } });
    this.ws = socket;

    socket.on('open', () => {
      this.markSocketAlive();
      this.startHeartbeatWatchdog();
    });

    socket.on('message', (raw) => {
      this.markSocketAlive();
      this.handleMessage(raw.toString());
    });

    // Core sends WebSocket ping frames every 15s and records our pong. The
    // watchdog previously ignored both ping and pong, so a quiet-but-healthy
    // socket looked dead after 45s and reconnect churned. Either frame is
    // proof of liveness.
    socket.on('ping', () => this.markSocketAlive());
    socket.on('pong', () => this.markSocketAlive());

    socket.on('close', () => {
      this.stopHeartbeatWatchdog();
      if (!this.disposed) this.scheduleReconnect();
    });

    socket.on('error', () => {
      // 'close' fires after 'error' for connection failures; reconnect is scheduled there.
    });

    socket.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        this.setStatus({ state: 'authentication_failed', detail: 'WebSocket handshake rejected credentials' });
      }
    });
  }

  private handleMessage(raw: string): void {
    let msg: {
      type: string;
      instanceId?: string;
      latestSequence?: number;
      event?: StoryEventRecord | RuntimeEventRecord;
      attemptId?: string;
      invocationId?: string;
      delta?: string;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'connected') {
      this.reconnectAttempt = 0;
      this.setStatus({ state: 'connected', coreVersion: undefined });
      void this.replayMissedEvents();
      void this.replayMissedRuntimeEvents();
      return;
    }

    if (msg.type === 'event' && msg.event) {
      this.ingestEvent(msg.event as StoryEventRecord);
    }

    if (msg.type === 'runtime_event' && msg.event) {
      this.ingestRuntimeEvent(msg.event as RuntimeEventRecord);
    }

    if (msg.type === 'runtime_token' && msg.attemptId && msg.invocationId && msg.delta !== undefined) {
      this.options.onRuntimeToken?.({ attemptId: msg.attemptId, invocationId: msg.invocationId, delta: msg.delta });
    }
  }

  private ingestEvent(event: StoryEventRecord): void {
    if (this.seenEventIds.has(event.id)) return;
    this.seenEventIds.add(event.id);
    if (this.seenEventIds.size > 5000) {
      // Bound memory: drop the oldest half once the dedup set grows large. Safe because
      // sequence-based replay is the source of truth for anything this doesn't catch.
      const toDelete = [...this.seenEventIds].slice(0, 2500);
      for (const id of toDelete) this.seenEventIds.delete(id);
    }
    if (event.sequence > this.lastSeenSequence) this.lastSeenSequence = event.sequence;
    this.options.onStoryEvent?.(event);
  }

  private ingestRuntimeEvent(event: RuntimeEventRecord): void {
    if (this.seenRuntimeEventIds.has(event.id)) return;
    this.seenRuntimeEventIds.add(event.id);
    if (this.seenRuntimeEventIds.size > 5000) {
      const toDelete = [...this.seenRuntimeEventIds].slice(0, 2500);
      for (const id of toDelete) this.seenRuntimeEventIds.delete(id);
    }
    if (event.sequence > this.lastSeenRuntimeSequence) this.lastSeenRuntimeSequence = event.sequence;
    this.options.onRuntimeEvent?.(event);
  }

  /**
   * Build 326: replay pages until a page comes back with fewer events than the page size (a gap longer than one page used to
   * be lost for good, and a missed terminal event left the run showing as running). Bounded: a hard page cap, and it stops
   * at the first failure or when a page does not move the sequence forward.
   */
  private async replayMissedEvents(): Promise<void> {
    await this.replayPages('/v1/events', () => this.lastSeenSequence, (events) => { for (const event of events as StoryEventRecord[]) this.ingestEvent(event); });
  }

  private async replayMissedRuntimeEvents(): Promise<void> {
    await this.replayPages('/v1/runtime-events', () => this.lastSeenRuntimeSequence, (events) => { for (const event of events as RuntimeEventRecord[]) this.ingestRuntimeEvent(event); });
  }

  private async replayPages(path: string, position: () => number, ingest: (events: unknown[]) => void): Promise<void> {
    try {
      for (let page = 0; page < REPLAY_MAX_PAGES; page++) {
        const before = position();
        const result = await this.request<{ events: unknown[] }>(path, { query: { after: before, limit: REPLAY_PAGE_SIZE } });
        const events = result.events ?? [];
        ingest(events);
        if (events.length < REPLAY_PAGE_SIZE || position() <= before) return;
      }
    } catch {
      // Replay failure isn't fatal — the WS stream will keep delivering new events; a future
      // reconnect will try replay again from wherever the last seen sequence has advanced to.
    }
  }

  // --- M32: durable agent-runtime convenience methods ---

  async createConversation(input: { mode: ConversationMode; projectId?: string | null; repositoryId?: string | null; title?: string | null }): Promise<ConversationRecord> {
    return this.request<ConversationRecord>('/v1/conversations', { method: 'POST', body: input });
  }

  async getWorkspaceConversationLedger(workspaceIdentity: string): Promise<WorkspaceConversationLedgerSnapshot> {
    return this.request('/v1/workspace-conversation-ledger', { query: { workspaceIdentity } });
  }

  async bindWorkspaceConversation(input: {
    workspaceIdentity: string;
    localConversationId: string;
    conversationId: string;
    title?: string | null;
    makeCurrent?: boolean;
    migrationMetadata?: Record<string, unknown>;
  }): Promise<WorkspaceConversationLedgerSnapshot> {
    return this.request('/v1/workspace-conversation-ledger/bind', { method: 'POST', body: input });
  }

  /**
   * Durable Conversational Continuity V1. Workspace-scoped by construction:
   * Core returns `null` (never another project's objective) when the stored
   * record belongs to a different workspace identity.
   */
  async getConversationWorkingState(
    conversationId: string,
    workspaceIdentity: string,
  ): Promise<ConversationWorkingStateRecord | null> {
    const { workingState } = await this.request<{ workingState: ConversationWorkingStateRecord | null }>(
      `/v1/conversations/${encodeURIComponent(conversationId)}/working-state`,
      { query: { workspaceIdentity } },
    );
    return workingState ?? null;
  }

  async saveConversationWorkingState(
    conversationId: string,
    input: {
      workspaceIdentity: string;
      startNewObjective?: boolean;
      currentObjective: string;
      latestUserIntent: string;
      latestExecutionPolicy?: ConversationExecutionPolicy | null;
      relevantFiles?: ConversationRelevantFile[];
      relevantSymbols?: string[];
      userConstraints?: ConversationConstraint[];
      latestFindingsSummary?: string | null;
      pendingAction?: ConversationPendingAction | null;
      latestTaskId?: string | null;
      latestProposalId?: string | null;
      latestValidationSummary?: string | null;
      pendingNewObjective?: boolean;
      awaitingObjectiveClarification?: boolean;
    },
  ): Promise<ConversationWorkingStateRecord> {
    const { workingState } = await this.request<{ workingState: ConversationWorkingStateRecord }>(
      `/v1/conversations/${encodeURIComponent(conversationId)}/working-state`,
      { method: 'POST', body: input },
    );
    return workingState;
  }

  async clearConversationWorkingState(
    conversationId: string,
    workspaceIdentity: string,
  ): Promise<void> {
    await this.request<{ cleared: boolean }>(
      `/v1/conversations/${encodeURIComponent(conversationId)}/working-state`,
      { method: 'DELETE', query: { workspaceIdentity } },
    );
  }

  async selectWorkspaceConversation(
    workspaceIdentity: string,
    localConversationId: string,
  ): Promise<WorkspaceConversationLedgerSnapshot> {
    return this.request('/v1/workspace-conversation-ledger/select', {
      method: 'POST',
      body: { workspaceIdentity, localConversationId },
    });
  }

  async archiveWorkspaceConversation(
    workspaceIdentity: string,
    localConversationId: string,
  ): Promise<WorkspaceConversationLedgerSnapshot> {
    return this.request('/v1/workspace-conversation-ledger/archive', {
      method: 'POST',
      body: { workspaceIdentity, localConversationId },
    });
  }

  async listConversations(query?: { mode?: ConversationMode; includeArchived?: boolean }): Promise<{ conversations: ConversationRailEntry[] }> {
    return this.request('/v1/conversations', { query });
  }

  /** Development stories executed through Kandev: counts plus one compact row per story. */
  async getDevStories(projectId?: string): Promise<{ available: boolean; counts: Record<string, number>; stories: Array<Record<string, unknown>> }> {
    return this.request('/v1/dev-stories', { query: { projectId } });
  }

  async decideDevStoryPermission(storyId: string, pendingId: string, allow: boolean, via: 'window' | 'phone' = 'window'): Promise<{ ok: boolean }> {
    return this.request(`/v1/dev-stories/${encodeURIComponent(storyId)}/permissions/${encodeURIComponent(pendingId)}`, { method: 'POST', body: { allow, via }, headers: this.options.hostToken ? { 'X-Host-Token': this.options.hostToken } : undefined });
  }

  async stopAllDevStories(): Promise<{ stopped: string[]; stillRunning: string[]; kandevAvailable: boolean }> {
    return this.request('/v1/dev-stories/stop-all', { method: 'POST', body: {} });
  }

  /** Stop-all (B-06): the persisted state of the owner's "stop everything" (Core's SAFE_MODE flag). */
  async getStopState(): Promise<StopState> {
    return this.request('/v1/security/safe-mode/status');
  }

  /** Stops everything and keeps it stopped until the owner resumes. Host token: a model or tool cannot call this. */
  async stopEverything(reason?: string): Promise<{ active: boolean; cancelledAttemptIds: string[] }> {
    return this.requestAsHost('/v1/security/safe-mode/enter', { method: 'POST', body: { reason: reason ?? 'The owner pressed Stop everything' } });
  }

  /** The user's Stop / Pause / Resume keys for operator and desktop calls (host token: a model or tool cannot call this). */
  async operatorControl(op: 'stop' | 'pause' | 'resume'): Promise<{ paused: boolean; stopEpoch: number; needsFreshRead: boolean }> {
    return this.requestAsHost('/v1/operator/control', { method: 'POST', body: { op } });
  }

  /** Resumes what stop-all paused; timed work continues from its normal schedule. */
  async resumeEverything(): Promise<{ active: boolean }> {
    return this.requestAsHost('/v1/security/safe-mode/exit', { method: 'POST', body: { reason: 'The owner pressed Resume' } });
  }

  async approveDevStoryReview(storyId: string): Promise<{ ok: boolean }> {
    // Host-only route (Core checks the host token): without it every approval, from the window or the phone, was a 403.
    return this.requestAsHost(`/v1/dev-stories/${encodeURIComponent(storyId)}/approve-review`, { method: 'POST', body: {} });
  }

  /** Verify and integrate the work a stopped worker left in its worktree, without starting a worker. */
  async verifyExistingDevStory(storyId: string): Promise<{ outcome: 'integrated' | 'blocked' | 'awaiting-review'; status: string; commit: string | null; reason: string | null }> {
    return this.request(`/v1/dev-stories/${encodeURIComponent(storyId)}/verify-existing`, { method: 'POST', body: {} });
  }

  async retryDevStory(storyId: string): Promise<{ ok: boolean }> {
    return this.request(`/v1/dev-stories/${encodeURIComponent(storyId)}/retry`, { method: 'POST', body: {} });
  }

  async getDevStory(storyId: string): Promise<{ story: any; timeline: Array<{ at: string; event: string; text: string }>; changedFiles: string[] }> {
    return this.request(`/v1/dev-stories/${encodeURIComponent(storyId)}`);
  }

  /** Confirm (or fail) the steps a device check needs a physical phone for — e.g. mobile Tasks itself. */
  async confirmDeviceVerification(storyId: string, ok: boolean, note?: string): Promise<{ ok: boolean }> {
    return this.request(`/v1/dev-stories/${encodeURIComponent(storyId)}/device-verified`, { method: 'POST', body: { ok, note } });
  }

  async listArtifacts(conversationId?: string): Promise<{ artifacts: ArtifactRecord[] }> {
    return this.request('/v1/artifacts', { query: { conversationId } });
  }

  async getArtifact(artifactId: string): Promise<ArtifactRecord> {
    return this.request(`/v1/artifacts/${encodeURIComponent(artifactId)}`);
  }

  async registerArtifact(input: { conversationId?: string | null; requestId?: string | null; attemptId?: string | null; kind: ArtifactKind; title: string; mimeType: string; absolutePath: string; source: string; metadata?: Record<string, unknown> }): Promise<ArtifactRecord> {
    return this.request('/v1/artifacts', { method: 'POST', body: input });
  }

  // --- Workshop (core/api/workshopRoutes.ts): host-only ---
  async listWorkshops(input: { conversationId?: string | null; scope?: 'recent' } = {}): Promise<{ workshops: import('../../core/shared/workshop/model').WorkshopSummary[] }> {
    return this.requestAsHost('/v1/workshops', { query: { ...(input.conversationId ? { conversationId: input.conversationId } : {}), ...(input.scope ? { scope: input.scope } : {}) } });
  }

  async getWorkshop(workshopId: string): Promise<{ workshop: import('../../core/shared/workshop/model').WorkshopSummary }> {
    return this.requestAsHost(`/v1/workshops/${encodeURIComponent(workshopId)}`);
  }

  /** What the window has open in a conversation, so "it" in chat means the thing on screen. */
  async focusWorkshop(conversationId: string, input: { workshopId: string | null; artifactId: string | null; open: boolean }): Promise<{ recorded: boolean }> {
    return this.requestAsHost(`/v1/conversations/${encodeURIComponent(conversationId)}/workshop-focus`, { method: 'POST', body: input });
  }

  /** The window's answer to a Workshop view command Core asked it to carry out. */
  async confirmWorkshopCommand(commandId: string, input: { ok: boolean; detail?: string; state?: Record<string, unknown> }): Promise<{ recorded: boolean }> {
    return this.requestAsHost(`/v1/workshop-commands/${encodeURIComponent(commandId)}/confirm`, { method: 'POST', body: input });
  }

  /** An edit the person made with the Workshop's own controls. */
  async saveWorkshopVersion(workshopId: string, input: { conversationId?: string | null; parentArtifactId: string; edits?: unknown[]; set?: Record<string, unknown>; adjust?: Record<string, unknown> }): Promise<{ artifact: ArtifactRecord }> {
    return this.requestAsHost(`/v1/workshops/${encodeURIComponent(workshopId)}/versions`, { method: 'POST', body: input });
  }

  /** A GLB the window exported, staged by this host; Core verifies it before keeping it. */
  async exportWorkshop(workshopId: string, input: { conversationId?: string | null; sourceArtifactId: string; format: 'glb'; stagedPath: string; expectedNodes?: string[]; engine?: string }): Promise<{ verified: boolean; artifact?: ArtifactRecord; checks: string[]; meshes?: number; triangles?: number | null }> {
    return this.requestAsHost(`/v1/workshops/${encodeURIComponent(workshopId)}/exports`, { method: 'POST', body: input });
  }

  async getConversation(conversationId: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}`);
  }

  async archiveConversation(conversationId: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/archive`, { method: 'POST', body: {} });
  }

  async unarchiveConversation(conversationId: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/unarchive`, { method: 'POST', body: {} });
  }

  async renameConversation(conversationId: string, title: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/rename`, { method: 'POST', body: { title } });
  }

  async pinConversation(conversationId: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/pin`, { method: 'POST', body: {} });
  }

  async unpinConversation(conversationId: string): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/unpin`, { method: 'POST', body: {} });
  }

  async appendMessage(conversationId: string, input: { role: MessageRole; content: string; modelInvocationId?: string | null }): Promise<ConversationMessageRecord> {
    return this.request<ConversationMessageRecord>(`/v1/conversations/${conversationId}/messages`, { method: 'POST', body: input });
  }

  /** Whether this chat has an open care: its messages are sent at once, also while a task runs. */
  async careOpen(conversationId: string): Promise<boolean> {
    return (await this.request<{ open: boolean }>(`/v1/conversations/${encodeURIComponent(conversationId)}/care`)).open === true;
  }

  async listMessages(conversationId: string, query?: { limit?: number; afterSeq?: number }): Promise<{ messages: ConversationMessageRecord[] }> {
    return this.request(`/v1/conversations/${conversationId}/messages`, { query });
  }

  async searchConversations(query: string, limit?: number): Promise<{ results: ConversationSearchResult[] }> {
    return this.request('/v1/conversations/search', { query: { query, limit } });
  }

  async branchConversation(conversationId: string, input: { branchPointMessageId: string; title?: string }): Promise<ConversationRecord> {
    return this.request(`/v1/conversations/${conversationId}/branch`, { method: 'POST', body: input });
  }

  async getConversationBranch(conversationId: string): Promise<{ branch: ConversationBranchRecord | null }> {
    return this.request(`/v1/conversations/${conversationId}/branch`);
  }

  async listResponseAlternatives(conversationId: string, userMessageId?: string): Promise<{ alternatives: ResponseAlternativeRecord[] }> {
    return this.request(`/v1/conversations/${conversationId}/alternatives`, { query: { userMessageId } });
  }

  async selectResponseAlternative(conversationId: string, alternativeId: string): Promise<ResponseAlternativeRecord> {
    return this.request(`/v1/conversations/${conversationId}/alternatives/${alternativeId}/select`, { method: 'POST', body: {} });
  }

  async regenerateResponse(conversationId: string, assistantMessageId: string): Promise<{ request: RequestEnvelopeRecord; attempt: AttemptRecord; planningOnly: boolean; messageId: string | null }> {
    return this.request(`/v1/conversations/${conversationId}/regenerate`, { method: 'POST', body: { assistantMessageId } });
  }

  async exportConversation(conversationId: string, format: 'json' | 'markdown'): Promise<{ format: 'json'; content: ConversationExport } | { format: 'markdown'; content: string }> {
    return this.request(`/v1/conversations/${conversationId}/export`, { query: { format } });
  }

  // --- Everyday Tools (Notes / Reminders) ---
  async listEverydayNotes(query?: string): Promise<{ notes: Array<{ id: string; title: string; body: string; createdAt: string; updatedAt: string; deletedAt: string | null }> }> {
    return this.request('/v1/everyday/notes', { query: query ? { query } : undefined });
  }

  async createEverydayNote(input: { title?: string; body: string }): Promise<{ id: string; title: string; body: string; createdAt: string; updatedAt: string; deletedAt: string | null }> {
    return this.request('/v1/everyday/notes', { method: 'POST', body: input });
  }

  async updateEverydayNote(id: string, input: { title?: string; body?: string }): Promise<{ id: string; title: string; body: string; createdAt: string; updatedAt: string; deletedAt: string | null }> {
    return this.request(`/v1/everyday/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  }

  async deleteEverydayNote(id: string): Promise<{ id: string; title: string; body: string; createdAt: string; updatedAt: string; deletedAt: string | null }> {
    return this.request(`/v1/everyday/notes/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} });
  }

  async listEverydayReminders(status: 'open' | 'all' | 'scheduled' | 'completed' | 'cancelled' | 'notified' = 'open'): Promise<{
    reminders: Array<Record<string, unknown>>;
    due: Array<Record<string, unknown>>;
  }> {
    return this.request('/v1/everyday/reminders', { query: { status } });
  }

  async createEverydayReminder(input: { title: string; body?: string; dueAt: string; timezone?: string }): Promise<Record<string, unknown>> {
    return this.request('/v1/everyday/reminders', { method: 'POST', body: input });
  }

  async completeEverydayReminder(id: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/everyday/reminders/${encodeURIComponent(id)}/complete`, { method: 'POST', body: {} });
  }

  async cancelEverydayReminder(id: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/everyday/reminders/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} });
  }

  // --- Chat permission modes and standing authorizations (Core decides; the client records the user's choice) ---
  /** The window's answer to a navigate_to request: it opened the place, or why it could not. */
  async confirmUiNavigation(navigationId: string, input: { ok: boolean; detail?: string; surface?: 'v2' | 'classic' }): Promise<{ recorded: boolean }> {
    return this.request(`/v1/ui-navigation/${encodeURIComponent(navigationId)}/confirm`, { method: 'POST', body: input });
  }

  async getConversationPermission(conversationId: string): Promise<{
    mode: 'ask' | 'auto' | 'plan';
    authorizations: Array<{ id: string; categories: string[]; workspaceRoot: string | null; expiresAt: string; createdAt: string; revokedAt: string | null; active: boolean; pins: { npmScripts?: Record<string, string> } }>;
    categories: Record<string, string>;
    maxMinutes: number;
    folderGrants?: Array<{ id: string; folder: string; expiresAt: string }>;
  }> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/permission`);
  }

  // Widening a chat's mode and granting a standing authorization are a person's decisions: sent as the host (the app), the
  // only caller Core accepts them from.
  async setConversationPermissionMode(conversationId: string, mode: 'ask' | 'auto' | 'plan'): Promise<{ mode: string; revoked: string[] }> {
    return this.requestAsHost(`/v1/conversations/${encodeURIComponent(conversationId)}/permission-mode`, { method: 'POST', body: { mode } });
  }

  async grantStandingAuthorization(conversationId: string, input: { categories: string[]; workspaceRoot?: string | null; expiresInMinutes: number; windowTitle?: string | null }): Promise<Record<string, unknown>> {
    return this.requestAsHost(`/v1/conversations/${encodeURIComponent(conversationId)}/authorizations`, { method: 'POST', body: input });
  }

  /**
   * Build 291: registered local services (Settings → Software & Services). The desktop host uses these to start or
   * restart a service a feature needs (Voice Studio for speech); Core owns the process, so Stop works from either place.
   */
  async listProjectPorts(): Promise<{ workloads: Array<{ id: string; label: string; folder: string; assignedPort: number; status: string; supportsLifecycle: boolean }> }> {
    return this.requestAsHost('/v1/project-ports');
  }

  async configureProjectPort(input: { id?: string; label: string; folder: string; kind: 'dev' | 'compose' | 'inference'; preferredPort?: number; launchCommand: { command: string; args: string[] } | null }): Promise<{ id: string; label: string; assignedPort: number }> {
    return this.requestAsHost('/v1/project-ports', { method: 'POST', body: input });
  }

  async startProjectPort(id: string): Promise<{ started: boolean; reason?: string; port?: number }> {
    return this.requestAsHost(`/v1/project-ports/${encodeURIComponent(id)}/start`, { method: 'POST', body: {} });
  }

  async restartProjectPort(id: string): Promise<{ restarted: boolean; reason?: string; port?: number }> {
    return this.requestAsHost(`/v1/project-ports/${encodeURIComponent(id)}/restart`, { method: 'POST', body: {} });
  }

  /** Build 262: Auto folders and "Search this PC" (every conversation, until the person turns them off). */
  async getFolderPermissions(): Promise<{ autoFolders: Array<{ id: string; folder: string | null; createdAt: string }>; readPc: boolean; fullAccess?: boolean; categories?: Record<string, string> }> {
    return this.request('/v1/permission/folders');
  }

  async setFolderAuto(folder: string, on: boolean): Promise<Record<string, unknown>> {
    return this.requestAsHost('/v1/permission/folder-auto', { method: 'POST', body: { folder, on } });
  }

  async setReadPc(on: boolean): Promise<Record<string, unknown>> {
    return this.requestAsHost('/v1/permission/read-pc', { method: 'POST', body: { on } });
  }

  /** Full Access (core/domain/fullAccess.ts): on is the person's own decision in the app; off is always possible. */
  async setFullAccess(on: boolean): Promise<Record<string, unknown>> {
    return this.requestAsHost('/v1/permission/full-access', { method: 'POST', body: { on } });
  }

  async revokeStandingAuthorization(id: string, reason?: string): Promise<Record<string, unknown>> {
    return this.requestAsHost(`/v1/authorizations/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: { reason: reason ?? 'revoked by the user' } });
  }

  // --- Notification outbox (the host reports what the operating system really did) ---
  async getNotifications(): Promise<{
    capability: { canNotify: boolean; channel: string | null; statement: string };
    counts: { pending: number; delivered: number; failed: number; skipped?: number };
    deliverable: Array<{ id: string; kind: string; sourceId: string; title: string; body: string; status: string; attempts: number; createdAt?: string }>;
    recent: Array<Record<string, unknown>>;
  }> {
    return this.request('/v1/notifications');
  }

  // --- The phone's app (the host passes the chat's questions on and brings the answers back) ---
  async reportPhones(phones: Array<{ id: string; name: string; can: string[] }>): Promise<void> { await this.requestAsHost('/v1/phone/here', { method: 'POST', body: { phones } }); }
  async takePhoneAsks(waitMs: number): Promise<Array<{ id: string; phone: string; what: string; args: Record<string, unknown> }>> {
    return (await this.requestAsHost<{ asks: Array<{ id: string; phone: string; what: string; args: Record<string, unknown> }> }>('/v1/phone/asks', { method: 'POST', body: { waitMs } })).asks;
  }
  async answerPhoneAsk(answer: { id: string; phone: string; ok: boolean; result?: unknown; error?: string }): Promise<boolean> {
    return (await this.requestAsHost<{ taken: boolean }>('/v1/phone/answer', { method: 'POST', body: answer })).taken;
  }

  async registerNotificationChannel(input: { channel: string; supported: boolean; detail: string }): Promise<Record<string, unknown>> {
    return this.request('/v1/notifications/channel', { method: 'POST', body: input });
  }

  async reportNotificationDelivery(id: string, input: { status: 'delivered' | 'failed' | 'skipped'; via: string; error?: string }): Promise<Record<string, unknown>> {
    return this.request(`/v1/notifications/${encodeURIComponent(id)}/delivery`, { method: 'POST', body: input });
  }

  async enqueueTestNotification(): Promise<{ notification: Record<string, unknown>; capability: Record<string, unknown> }> {
    return this.request('/v1/notifications/test', { method: 'POST', body: {} });
  }

  async markEverydayReminderNotified(id: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/everyday/reminders/${encodeURIComponent(id)}/notified`, { method: 'POST', body: {} });
  }

  // --- Durable Command Queue ---
  async getCommandQueue(): Promise<{
    active: Record<string, unknown> | null;
    confirming: Record<string, unknown> | null;
    waiting: Array<Record<string, unknown>>;
    recentTerminal: Array<Record<string, unknown>>;
  }> {
    return this.request('/v1/command-queue');
  }

  /** Hands an instruction to a task that is still working. `accepted: false` says why it could not be (finished, not steerable). */
  async steerAttempt(attemptId: string, text: string, options: { correction?: boolean } = {}): Promise<{ accepted: boolean; /** Core wants this message as a turn of its own (careTurn.ts). */ ownTurn?: boolean; reason?: string; mode?: 'superseded' | 'steered' }> {
    return this.request(`/v1/attempts/${encodeURIComponent(attemptId)}/steer`, { method: 'POST', body: options.correction ? { text, correction: true } : { text } });
  }

  async enqueueCommand(input: { instruction: string; title?: string; source?: string; dependsOnId?: string | null }): Promise<Record<string, unknown>> {
    return this.request('/v1/command-queue', { method: 'POST', body: input });
  }

  async editCommandQueueItem(id: string, input: { instruction?: string; title?: string }): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  }

  async reorderCommandQueueItem(id: string, ordinal: number): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/reorder`, { method: 'POST', body: { ordinal } });
  }

  async skipCommandQueueItem(id: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/skip`, { method: 'POST', body: {} });
  }

  async postponeCommandQueueItem(id: string, until: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/postpone`, { method: 'POST', body: { until } });
  }

  async removeCommandQueueItem(id: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/remove`, { method: 'POST', body: {} });
  }

  async offerNextCommandConfirmation(): Promise<{ item: Record<string, unknown> | null }> {
    return this.request('/v1/command-queue/offer-next', { method: 'POST', body: {} });
  }

  async confirmCommandRun(id: string, token: string, revision: number): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/confirm-run`, {
      method: 'POST',
      body: { token, revision },
    });
  }

  async completeCommandQueueItem(id: string, input: { outcome?: string; attemptId?: string; requestId?: string } = {}): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/complete`, { method: 'POST', body: input });
  }

  async failCommandQueueItem(id: string, error: string, input: { attemptId?: string; requestId?: string } = {}): Promise<Record<string, unknown>> {
    return this.request(`/v1/command-queue/${encodeURIComponent(id)}/fail`, { method: 'POST', body: { error, ...input } });
  }

  async reconcileCommandQueue(): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request('/v1/command-queue/reconcile', { method: 'POST', body: {} });
  }

  async classifyRoute(
    currentMessage: string,
    context?: { hasWorkspace?: boolean; gitCapable?: boolean; conversationId?: string; storyId?: string },
  ): Promise<{ resolvedMode: ResolvedMode; routeReason: string; planningOnly: boolean; contextPolicy: ContextPolicy }> {
    return this.request('/v1/routing/classify', { method: 'POST', body: { currentMessage, ...context } });
  }

  /**
   * The one atomic Core submission path (M32 correction Phase 2/3, audit
   * F1/F5): wraps `POST /v1/submit`, which classifies (only when
   * `requestedMode` is `'auto'`), builds the context policy, creates the
   * immutable request, and creates its first attempt — all in one Core-side
   * transaction. Replaces the three-round-trip `classifyRoute` +
   * `createRequestEnvelope` + `createAttempt` pattern for any new call site:
   * this method does no classification or routing itself, it only forwards
   * the caller's input to Core and returns the one canonical
   * `{ request, attempt }` result Core produced.
   */
  async submit(input: {
    currentMessage: string;
    requestedMode: RequestedMode;
    conversationId?: string | null;
    storyId?: string | null;
    projectId?: string | null;
    repositoryId?: string | null;
    repositoryLocationId?: string | null;
    requestedProvider?: string | null;
    requestedModel?: string | null;
    /** Opt-in Core-owned local model routing. Explicit model evidence still wins. */
    autoSelectModel?: boolean;
    /** The user's explicit `ollama-agent.contextWindow` for a Core-routed (Auto) attempt. */
    contextWindowOverrideTokens?: number;
    modelSelection?: ModelSelectionEvidence;
    repositoryContext?: RepositoryContextPackage;
    workspaceRoot?: string | null;
    toolPermissionPolicy?: ToolPermissionPolicy;
    hasWorkspace?: boolean;
    gitCapable?: boolean;
    correlationId?: string;
    /** Stable, already-`ready` attachment ids for this turn (max 5). Requires
     * `conversationId`. Frozen into the attempt context by Core. */
    attachmentIds?: string[];
    /** Phase 2b: run this request as a specialist agent (Core freezes its scope). */
    agentId?: string;
    /** 'voice' when the message is a speech transcript; Core freezes it so the model can ask about misheard words. */
    inputModality?: 'text' | 'voice';
    /** Build 260: 'butler' when the owner switched on the Jarvis butler persona (tone only; Core freezes it). */
    replyPersona?: 'standard' | 'butler';
    /** The Pandesh window (interface) the message came from; only then may the assistant open places in it. */
    uiSurface?: 'v2' | 'classic';
  }): Promise<{ request: RequestEnvelopeRecord; attempt: AttemptRecord; planningOnly: boolean; messageId: string | null; modelSelection: ModelSelectionEvidence }> {
    // A message typed or spoken in the app (or on the paired phone through it) is the person's own: sent as the host, so Core
    // can tell it from automation when it answers a consent question (Core's cloud offer).
    return this.requestAsHost('/v1/submit', { method: 'POST', body: input });
  }

  async createRequestEnvelope(input: {
    currentMessage: string;
    requestedMode: RequestedMode;
    resolvedMode: ResolvedMode;
    routeReason: string;
    conversationId?: string | null;
    storyId?: string | null;
    projectId?: string | null;
    repositoryId?: string | null;
    repositoryLocationId?: string | null;
    requestedProvider?: string | null;
    requestedModel?: string | null;
    toolPermissionPolicy?: ToolPermissionPolicy;
    contextPolicy: ContextPolicy;
    correlationId?: string;
  }): Promise<RequestEnvelopeRecord> {
    return this.request<RequestEnvelopeRecord>('/v1/requests', { method: 'POST', body: input });
  }

  async createAttempt(input: { requestId: string; kind: AttemptKind }): Promise<AttemptRecord> {
    return this.request<AttemptRecord>('/v1/attempts', { method: 'POST', body: input });
  }

  async transitionAttempt(attemptId: string, input: { toStatus: AttemptStatus; expectedRevision?: number; reason?: string }): Promise<AttemptRecord> {
    return this.request<AttemptRecord>(`/v1/attempts/${attemptId}/transition`, { method: 'POST', body: input });
  }

  async cancelAttempt(attemptId: string): Promise<AttemptRecord> {
    return this.request<AttemptRecord>(`/v1/attempts/${attemptId}/cancel`, { method: 'POST', body: {} });
  }

  async retryAttempt(attemptId: string, input: {
    strategy?: AttemptRetryStrategy;
    guidance?: string;
    selectedProvider?: string;
    selectedModel?: string;
    modelSelection?: ModelSelectionEvidence;
  } = {}): Promise<AttemptRecord> {
    return this.request<AttemptRecord>(`/v1/attempts/${attemptId}/retry`, { method: 'POST', body: input });
  }

  /** M2: resume an interrupted or partly done task as a successor attempt of the same request (the owner pressed Resume). */
  async resumeAttempt(attemptId: string): Promise<{ attempt: AttemptRecord; resumedFrom: string }> {
    return this.request<{ attempt: AttemptRecord; resumedFrom: string }>(`/v1/attempts/${attemptId}/resume`, { method: 'POST', body: {} });
  }

  async getAttemptRetryEligibility(attemptId: string): Promise<AttemptRetryEligibility> {
    return this.request<AttemptRetryEligibility>(`/v1/attempts/${attemptId}/retry-eligibility`);
  }

  async recordKarkeDikhaExecutionQuality(
    attemptId: string,
    credentials: CoreKarkeDikhaWorkerCredentials,
    evidence: ExecutionQualityEvidenceInput,
  ): Promise<RuntimeEventRecord> {
    return this.request<RuntimeEventRecord>(`/v1/karke-dikha/attempts/${attemptId}/execution-quality`, {
      method: 'POST',
      body: { ...credentials, ...evidence },
    });
  }

  async startModelInvocation(attemptId: string, input: { requestedProvider?: string | null; requestedModel?: string | null; policyProvider?: string | null; policyModel?: string | null }): Promise<ModelInvocationRecord> {
    return this.request<ModelInvocationRecord>(`/v1/attempts/${attemptId}/model-invocations`, { method: 'POST', body: input });
  }

  async completeModelInvocation(id: string, input: { status: 'succeeded' | 'failed' | 'cancelled'; actualProvider?: string | null; actualModel?: string | null; fallbackUsed?: boolean; fallbackReason?: string | null; usageMetadata?: Record<string, unknown> }): Promise<ModelInvocationRecord> {
    return this.request<ModelInvocationRecord>(`/v1/model-invocations/${id}/complete`, { method: 'POST', body: input });
  }

  async startToolInvocation(attemptId: string, input: { toolName: string; argsSummary?: Record<string, unknown> }): Promise<ToolInvocationRecord> {
    return this.request<ToolInvocationRecord>(`/v1/attempts/${attemptId}/tool-invocations`, { method: 'POST', body: input });
  }

  async completeToolInvocation(id: string, input: { status: 'succeeded' | 'failed' | 'cancelled'; exitCode?: number | null; evidence?: Record<string, unknown> }): Promise<ToolInvocationRecord> {
    return this.request<ToolInvocationRecord>(`/v1/tool-invocations/${id}/complete`, { method: 'POST', body: input });
  }

  async createApproval(attemptId: string, input: { kind: ApprovalKind; summary?: Record<string, unknown> }): Promise<ApprovalRecord> {
    return this.request<ApprovalRecord>(`/v1/attempts/${attemptId}/approvals`, { method: 'POST', body: input });
  }

  async resolveApproval(id: string, input: {
    resolution: 'approved' | 'rejected';
    attemptId?: string;
    gate?: ApprovalKind;
    expectedAttemptRevision?: number;
    expectedAttemptStatus?: AttemptStatus;
    requestedActionDigest?: string;
    frozenContextHash?: string;
    expectedRevision?: number;
  }): Promise<ApprovalRecord> {
    // A decision stands for the person at the Pandesh window: the app sends its host token (no-op for other clients).
    return this.requestAsHost<ApprovalRecord>(`/v1/approvals/${id}/resolve`, { method: 'POST', body: input });
  }

  async createCheckpoint(attemptId: string, input: { kind: string; metadata?: Record<string, unknown> }): Promise<CheckpointRecord> {
    return this.request<CheckpointRecord>(`/v1/attempts/${attemptId}/checkpoints`, { method: 'POST', body: input });
  }

  async getAttempt(attemptId: string): Promise<AttemptRecord> {
    return this.request<AttemptRecord>(`/v1/attempts/${attemptId}`);
  }

  async getRequest(requestId: string): Promise<RequestEnvelopeRecord> {
    return this.request<RequestEnvelopeRecord>(`/v1/requests/${requestId}`);
  }

  async getAttemptContext(attemptId: string): Promise<AttemptContextRecord> {
    return this.request<AttemptContextRecord>(`/v1/attempts/${attemptId}/context`);
  }

  async claimKarkeDikhaAttempt(attemptId: string, input: { owner: string; leaseMs?: number }): Promise<CoreKarkeDikhaWorkerClaim> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/claim`, { method: 'POST', body: input });
  }

  async heartbeatKarkeDikhaAttempt(attemptId: string, credentials: CoreKarkeDikhaWorkerCredentials): Promise<AttemptRecord> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/heartbeat`, { method: 'POST', body: credentials });
  }

  async requestKarkeDikhaApproval(
    attemptId: string,
    credentials: CoreKarkeDikhaWorkerCredentials,
    input: { kind: 'proposal' | 'mutation'; summary: Record<string, unknown> },
  ): Promise<{ attempt: AttemptRecord; approval: ApprovalRecord }> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/approvals`, {
      method: 'POST',
      body: { ...credentials, ...input },
    });
  }

  async resolveKarkeDikhaApproval(
    approval: ApprovalRecord,
    credentials: CoreKarkeDikhaWorkerCredentials,
    input: { resolution: 'approved' | 'rejected'; disposition?: 'cancel' | 'revise' },
  ): Promise<{ attempt: AttemptRecord; approval: ApprovalRecord }> {
    return this.request(`/v1/karke-dikha/approvals/${approval.id}/resolve`, {
      method: 'POST',
      body: {
        ...credentials,
        ...input,
        attemptId: approval.attemptId,
        gate: approval.kind,
        expectedAttemptRevision: approval.expectedAttemptRevision,
        expectedAttemptStatus: approval.expectedAttemptStatus,
        requestedActionDigest: approval.requestedActionDigest,
        expectedRevision: approval.revision,
      },
    });
  }

  async beginKarkeDikhaValidation(attemptId: string, credentials: CoreKarkeDikhaWorkerCredentials): Promise<AttemptRecord> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/validation/start`, { method: 'POST', body: credentials });
  }

  async reportKarkeDikhaValidation(
    attemptId: string,
    credentials: CoreKarkeDikhaWorkerCredentials,
    evidence: KarkeDikhaValidationEvidence,
  ): Promise<KarkeDikhaValidationResult> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/validation/report`, {
      method: 'POST',
      body: { ...credentials, evidence },
    });
  }

  async completeKarkeDikhaAttempt(
    attemptId: string,
    credentials: CoreKarkeDikhaWorkerCredentials,
    summary?: Record<string, unknown>,
  ): Promise<AttemptRecord> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/complete`, { method: 'POST', body: { ...credentials, summary } });
  }

  async failKarkeDikhaAttempt(
    attemptId: string,
    credentials: CoreKarkeDikhaWorkerCredentials,
    failureReason: string,
  ): Promise<AttemptRecord> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/fail`, { method: 'POST', body: { ...credentials, failureReason } });
  }

  async cancelKarkeDikhaAttempt(attemptId: string, credentials: CoreKarkeDikhaWorkerCredentials): Promise<AttemptRecord> {
    return this.request(`/v1/karke-dikha/attempts/${attemptId}/cancel`, { method: 'POST', body: credentials });
  }

  /**
   * Asks the Core to *run* this attempt in-process (M32 Priority 1 — Core-owned
   * execution). Fire-and-forget on the Core side (202 Accepted): the model call
   * and any Saath Kar tool processes execute inside the Core, so they survive
   * this Extension Host going away. Progress is observed via the runtime_event /
   * runtime_token WS channel and attempt polling.
   */
  async executeAttempt(attemptId: string, input: { workingDirectory?: string } = {}): Promise<{ status: string; attemptId: string }> {
    return this.request(`/v1/attempts/${attemptId}/execute`, { method: 'POST', body: input });
  }

  async getAttemptRecovery(attemptId: string): Promise<{ classification: 'safely_resumable' | 'safely_retryable_from_scratch' | 'awaiting_human_approval' | 'requires_reconciliation' | 'terminal'; contextIdentity: string; contextHash: string }> {
    return this.request(`/v1/attempts/${attemptId}/recovery`);
  }

  /** Durable task rows for the Tasks screen: status, model, worker, current activity, last event. */
  /** Build 249: every model on every configured local engine with Core's verdict; `ref` checks one reference. */
  async getModelChoices(): Promise<DesktopModelChoicesWire> {
    return this.requestAsHost('/v1/models/choices');
  }

  /** First-run setup readiness (GET /v1/setup/readiness, core/runtime/setup/firstRunProbe.ts). */
  async getSetupReadiness(params: { model?: string | null; workspace?: string | null; voice?: 'ready' | 'missing' | 'unknown' } = {}): Promise<Record<string, unknown>> {
    const q = new URLSearchParams();
    if (params.model) q.set('model', params.model);
    if (params.workspace) q.set('workspace', params.workspace);
    if (params.voice) q.set('voice', params.voice);
    const qs = q.toString();
    return this.requestAsHost(`/v1/setup/readiness${qs ? `?${qs}` : ''}`);
  }

  /** First-run setup calls (core/api/toolHubRoutes.ts). */
  async setupCall<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>): Promise<T> {
    return this.requestAsHost<T>(path, method === 'POST' ? { method, body: body ?? {} } : {});
  }

  /** The attempt as Core judged it: lifecycle status, result status and the judged outcome (verified, executed_unverified, ...). */
  async getAttemptJudgement(attemptId: string): Promise<{ status: string; resultStatus?: string; resultReason?: string | null; outcome?: { state: string; cause: string | null; reason: string | null } }> {
    return this.request(`/v1/attempts/${encodeURIComponent(attemptId)}`);
  }

  /** Build 249: the dashboard's one read (GET /v1/dashboard, core/runtime/dashboard.ts). */
  async getDashboard(): Promise<Record<string, unknown>> {
    return this.requestAsHost('/v1/dashboard');
  }

  async checkModelChoice(ref: string): Promise<{ ref: string; selectable: boolean; code?: string; reason?: string }> {
    return this.requestAsHost('/v1/models/choices', { query: { ref } });
  }

  /** P7 job receipt: the receipt of an attempt, the receipts a chat shows, re-run checks, and the one sanitized report. */
  async getAttemptReceipt(attemptId: string): Promise<Record<string, any>> { return this.requestAsHost(`/v1/attempts/${encodeURIComponent(attemptId)}/receipt`); }
  async listConversationReceipts(conversationId: string): Promise<{ receipts: Array<Record<string, any>> }> { return this.requestAsHost(`/v1/conversations/${encodeURIComponent(conversationId)}/receipts`); }
  async recheckAttemptReceipt(attemptId: string): Promise<Record<string, any>> { return this.requestAsHost(`/v1/attempts/${encodeURIComponent(attemptId)}/receipt/recheck`, { method: 'POST', body: {} }); }
  /** Undo of one file of a turn (evidence.undo of its receipt). */
  async undoAttemptFile(attemptId: string, undoId: string): Promise<{ ok: boolean; message: string }> { return this.requestAsHost(`/v1/attempts/${encodeURIComponent(attemptId)}/receipt/undo`, { method: 'POST', body: { undoId } }); }
  async getAttemptReceiptReport(attemptId: string): Promise<{ state: string; markdown: string; retry: { eligible: boolean; summary?: string } }> { return this.requestAsHost(`/v1/attempts/${encodeURIComponent(attemptId)}/receipt/report`); }
  /** The model selection service (core/runtime/modelSelection.ts): one authority for voice, header, tray, chat, Settings. */
  async getModelSelection(ctx: { conversationId?: string; taskId?: string } = {}): Promise<ModelSelectionStatusWire> {
    return this.requestAsHost('/v1/models/selection', { query: { ...ctx } });
  }
  async listModelSelection(ctx: { conversationId?: string; taskId?: string } = {}): Promise<DesktopModelChoicesWire & { selected: string; scope: string; loading: string | null }> {
    return this.requestAsHost('/v1/models/selection/list', { query: { ...ctx } });
  }
  async resolveModel(spoken: string): Promise<ModelResolveWire> {
    return this.requestAsHost('/v1/models/selection/resolve', { method: 'POST', body: { spoken } });
  }
  async selectModelThroughCore(input: { ref: string; scope?: 'default' | 'conversation' | 'task'; conversationId?: string; taskId?: string; source: string; restoreAfterTask?: boolean }): Promise<ModelSelectResultWire> {
    return this.requestAsHost('/v1/models/selection/select', { method: 'POST', body: input });
  }
  async restorePreviousModel(input: { scope?: 'default' | 'conversation' | 'task'; conversationId?: string; taskId?: string; source: string }): Promise<ModelSelectResultWire> {
    return this.requestAsHost('/v1/models/selection/restore', { method: 'POST', body: input });
  }

  async getTaskOverview(limit = 20): Promise<{ tasks: TaskOverviewRow[] }> {
    return this.request('/v1/tasks/overview', { query: { limit } });
  }

  async listAttempts(query?: { requestId?: string; status?: AttemptStatus; activeOnly?: boolean; limit?: number; offset?: number }): Promise<{ attempts: AttemptRecord[] }> {
    return this.request('/v1/attempts', { query });
  }

  /** M33: durable task-history projection (additive Core read API). */
  async listTaskHistory(query?: { limit?: number; offset?: number; workspaceRoot?: string }): Promise<{ tasks: TaskHistoryEntry[] }> {
    return this.request('/v1/history/tasks', { query });
  }

  async getTaskHistoryDetail(attemptId: string): Promise<TaskHistoryDetail> {
    return this.request(`/v1/history/tasks/${attemptId}`);
  }

  /** One read-only activation snapshot, already scoped by Core to this exact
   * workspace and to non-terminal attempts. */
  async getWorkspaceAttemptRehydration(workspaceRoot: string): Promise<WorkspaceAttemptRehydration> {
    return this.request('/v1/workspaces/attempt-rehydration', { query: { workspaceRoot } });
  }

  /** M38: read-only capability-card display query, independent of
   * `getWorkspaceAttemptRehydration`'s active-execution-recovery contract —
   * a resolved/denied capability card must keep restoring for display even
   * after the attempt that created it has gone terminal. Never depends on
   * `rehydrateCoreAttempts()` having run first. */
  async listRecentWorkspaceCapabilityActions(workspaceRoot: string): Promise<RecentWorkspaceCapabilityActionsSnapshot> {
    return this.request('/v1/workspaces/recent-capability-actions', { query: { workspaceRoot } });
  }

  // --- M36: durable attachments (first vertical slice) ---

  /** Creates a pending (`uploading`) attachment record. No bytes travel with
   * this call — see `uploadAttachmentBytes`, a separate bounded raw upload. */
  async createAttachment(
    conversationId: string,
    input: { originalName: string; declaredMimeType: string; kind: AttachmentKind; byteSize: number },
  ): Promise<AttachmentRecord> {
    return this.request<AttachmentRecord>(`/v1/conversations/${conversationId}/attachments`, { method: 'POST', body: input });
  }

  /**
   * Streams raw bytes to the Core's bounded binary upload route — never
   * base64/JSON, since Core's normal JSON body cap is 1 MiB. Accepts a
   * Node `ReadableStream` (e.g. `fs.createReadStream`) plus the exact
   * declared byte size so the whole attachment is never buffered in the
   * Extension Host process; `declaredByteSize` becomes the `Content-Length`
   * header, which the Core route requires and validates against the
   * attachment's declared `byteSize`. Node's `fetch` requires
   * `duplex: 'half'` for a streaming request body.
   */
  async uploadAttachmentBytes(attachmentId: string, source: NodeJS.ReadableStream, declaredByteSize: number): Promise<AttachmentRecord> {
    const url = new URL(`/v1/attachments/${attachmentId}/bytes`, this.options.baseUrl);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.token}`,
        'X-Client-Id': this.options.clientId,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(declaredByteSize),
      },
      // Node's fetch BodyInit typing doesn't accept a Node ReadableStream
      // directly, but undici's fetch accepts one at runtime when `duplex`
      // is set — this keeps the file off the JS heap during upload.
      body: source as unknown as BodyInit,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    const bodyJson = await res.json().catch(() => undefined);
    if (!res.ok) {
      const error = (bodyJson as { error?: { code: string; message: string; details?: Record<string, unknown> } } | undefined)?.error;
      throw new CoreApiError(res.status, error?.code ?? 'internal_error', error?.message ?? 'attachment upload failed', error?.details);
    }
    return bodyJson as AttachmentRecord;
  }

  async getAttachment(attachmentId: string): Promise<AttachmentRecord> {
    return this.request<AttachmentRecord>(`/v1/attachments/${attachmentId}`);
  }

  async listConversationAttachments(conversationId: string): Promise<{ attachments: AttachmentRecord[] }> {
    return this.request(`/v1/conversations/${conversationId}/attachments`);
  }

  /** Restart restoration (M36): attachments linked to each message, keyed by messageId. */
  async listConversationMessageAttachments(conversationId: string): Promise<{ byMessage: Record<string, AttachmentRecord[]> }> {
    return this.request(`/v1/conversations/${conversationId}/message-attachments`);
  }

  async createResearch(conversationId: string, query: string): Promise<{ session: ResearchSessionRecord; approval: ResearchApprovalRecord }> {
    return this.request(`/v1/conversations/${conversationId}/research`, { method: 'POST', body: { query } });
  }

  async resolveResearch(sessionId: string, input: { approvalId: string; requestedActionDigest: string; resolution: 'approved' | 'rejected' }): Promise<ResearchSessionRecord> {
    return this.request(`/v1/research/${sessionId}/resolve`, { method: 'POST', body: input });
  }

  async getResearch(sessionId: string): Promise<{ session: ResearchSessionRecord; sources: ResearchSourceRecord[] }> {
    return this.request(`/v1/research/${sessionId}`);
  }

  async listConversationResearch(conversationId: string): Promise<{ research: ResearchSessionRecord[] }> {
    return this.request(`/v1/conversations/${conversationId}/research`);
  }

  async listMessageCitations(messageId: string): Promise<{ citations: CitationRecord[] }> {
    return this.request(`/v1/messages/${messageId}/citations`);
  }

  async deleteAttachment(attachmentId: string): Promise<AttachmentRecord> {
    return this.request<AttachmentRecord>(`/v1/attachments/${attachmentId}/delete`, { method: 'POST', body: {} });
  }

  /**
   * M38: the only way to reach a governed external-service capability
   * (GitHub, etc.). Core owns the decision, approval, evidence, and
   * idempotency entirely — this call never decides or executes locally.
   * See core/domain/capabilityDispatch.ts.
   */
  async dispatchCapability(input: {
    correlationId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    cwd: string;
    /** The open folder when Pandesh may only read it: no changed picture is written there. */
    readOnlyFolder?: string;
  }): Promise<CapabilityDispatchResult> {
    return this.request('/v1/capabilities/dispatch', { method: 'POST', body: input });
  }

  /** Relays a human decision to the exact Core approval envelope returned by
   * `dispatchCapability` — never fabricates or widens the envelope fields. */
  /** Aborts any in-flight adapter call for this capability action and marks
   * the anchor attempt cancelling — idempotent, safe to call more than once. */
  async cancelCapabilityAction(attemptId: string): Promise<AttemptRecord> {
    return this.request(`/v1/capabilities/attempts/${attemptId}/cancel`, { method: 'POST', body: {} });
  }

  /**
   * `resumedAttemptId` is non-null when this approval belonged to a Saath Kar
   * attempt whose `RuntimeExecutor` model loop was suspended on it — Core
   * already resumed that attempt's loop (and, for an approval, already
   * executed the action) as part of resolving it. Callers must not also
   * dispatch the action themselves in that case (see `AgentPanel.resolveRestoredCapabilityApproval`).
   */
  async resolveCapabilityApproval(approvalId: string, input: {
    resolution: 'approved' | 'rejected';
    attemptId: string;
    expectedAttemptRevision: number;
    expectedAttemptStatus: AttemptStatus;
    requestedActionDigest: string;
    frozenContextHash: string;
    /** Build 247: 'folder_read_90d' = "Always allow reading this folder (90 days)" on a folder-read card. */
    remember?: 'folder_read_90d';
  }): Promise<ApprovalRecord & { resumedAttemptId: string | null; rememberedFolders?: Array<{ id: string; folder: string; expiresAt: string }> }> {
    return this.requestAsHost(`/v1/capabilities/approvals/${approvalId}/resolve`, { method: 'POST', body: input });
  }

  /**
   * M38 restart restoration: reads back the restorable capability actions
   * (pending or recently-terminal 'mutation' approvals) anchored on this
   * correlationId — e.g. the chat panel's durable `conversationId` — without
   * creating anything. Used by `AgentPanel` to re-derive approval cards after
   * a webview recreation or Extension Host restart.
   */
  async listCapabilityActions(correlationId: string): Promise<CapabilityActionsSnapshot> {
    return this.request(`/v1/capabilities/actions?correlationId=${encodeURIComponent(correlationId)}`);
  }

  /**
   * Jarvis Connector Foundation: truthful state (`not_configured` /
   * `connecting` / `connected` / `degraded` / `unavailable`) and
   * read/draft/execute permission grants for Gmail, Google Calendar,
   * WhatsApp, and Printer. See core/domain/connectors.ts.
   */
  async listConnectors(): Promise<{ connectors: ConnectorStatus[] }> {
    return this.request('/v1/connectors');
  }

  /**
   * Pandesh's brief: the operator's Home attention items and the Today
   * briefing, plus the same brief rendered as text so the conversation and
   * the app always say the same thing.
   *
   * `external` additionally reads the live calendar and mailbox through the
   * connector adapters. It is off by default so a Home load stays fast.
   */
  async getAssistantBrief(external = false): Promise<{ brief: AssistantBrief; markdown: string }> {
    return this.request('/v1/assistant/brief', { query: { external: external ? '1' : '0' } });
  }

  /** Standing write permission (host-only): the folder routines and the state of each one's permission. */
  async routineWriteGrants(): Promise<{ routines: RoutineWriteGrantRow[]; operations: string[]; caps: Record<string, number>; defaults: Record<string, number> }> {
    return this.requestAsHost('/v1/routine-write-grants');
  }
  async grantRoutineWrite(taskId: string, limits?: Record<string, number>): Promise<unknown> {
    return this.requestAsHost(`/v1/scheduled-tasks/${encodeURIComponent(taskId)}/write-grant`, { method: 'POST', body: { confirm: true, ...(limits ? { limits } : {}) } });
  }
  async revokeRoutineWrite(taskId: string): Promise<{ revoked: number }> {
    return this.requestAsHost(`/v1/scheduled-tasks/${encodeURIComponent(taskId)}/write-grant`, { method: 'DELETE' });
  }

  /** Skills (host-only): the catalog, one skill's detail, its actions, the learning mode and the voice commands' Core side. */
  async appsList(): Promise<{ apps: unknown[] }> { return this.requestAsHost('/v1/apps'); }
  async appGet(id: string): Promise<unknown> { return this.requestAsHost(`/v1/apps/${encodeURIComponent(id)}`); }
  async appUpdateRows(id: string, table: string, rows: unknown[], expectedRevision: number): Promise<unknown> { return this.requestAsHost(`/v1/apps/${encodeURIComponent(id)}/rows`, { method: 'PUT', body: { table, rows, expectedRevision } }); }
  /** Spell Forge, owner side (core/api/spellRoutes.ts). */
  async spellRequest(pathPart: string, body?: Record<string, unknown>): Promise<unknown> { return this.requestAsHost(`/v1/spells${pathPart}`, body ? { method: 'POST', body } : {}); }
  /** Proof Vision and watches, owner side (core/api/proofRoutes.ts, watchRoutes.ts). */
  async panelRequest(area: 'proofs' | 'watches' | 'fusion' | 'multiverse' | 'decisions', pathPart: string, body?: Record<string, unknown>, method: 'POST' | 'PUT' | 'DELETE' = 'POST'): Promise<unknown> { return this.requestAsHost(`/v1/${area}${pathPart}`, body ? { method, body } : method === 'DELETE' ? { method } : {}); }
  async appDelete(id: string): Promise<unknown> { return this.requestAsHost(`/v1/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
  async skillsCatalog(): Promise<unknown> { return this.requestAsHost('/v1/skills/catalog'); }
  async skillInspect(id: string): Promise<unknown> { return this.requestAsHost(`/v1/skills/item/${encodeURIComponent(id)}/inspect`); }
  async skillAction(id: string, action: string): Promise<unknown> { return this.requestAsHost(`/v1/skills/item/${encodeURIComponent(id)}/${encodeURIComponent(action)}`, { method: 'POST', body: { confirm: true } }); }
  async skillRestore(recycleId: string): Promise<unknown> { return this.requestAsHost(`/v1/skills/recycle/${encodeURIComponent(recycleId)}/restore`, { method: 'POST', body: {} }); }
  async skillsShared(): Promise<unknown> { return this.requestAsHost('/v1/skills/shared'); }
  async skillShare(agent: string, name: string, action: 'import' | 'give' | 'take-back'): Promise<unknown> { return this.requestAsHost(`/v1/skills/shared/${encodeURIComponent(agent)}/${encodeURIComponent(name)}/${action}`, { method: 'POST', body: {} }); }
  async skillsSetMode(mode: string): Promise<unknown> { return this.requestAsHost('/v1/skills/learning/mode', { method: 'PATCH', body: { mode } }); }
  async skillsNextTurn(body: { skillId?: string; useLast?: boolean; conversationId?: string | null }): Promise<{ ok: boolean; skillId?: string; name?: string; reason?: string }> { return this.requestAsHost('/v1/skills/next-turn', { method: 'POST', body }); }
  async skillsLearnLast(conversationId: string | null): Promise<{ ok: boolean; id?: string; name?: string; steps?: number; version?: number; message: string }> { return this.requestAsHost('/v1/skills/learn-last', { method: 'POST', body: { conversationId } }); }

  /** The user-configured daily brief routine, or null when it was never set up. */
  async getDailyBriefRoutine(): Promise<{ routine: DailyBriefRoutine | null }> {
    return this.request('/v1/assistant/routine/daily-brief');
  }

  /** Creates, reschedules, enables or disables the daily brief routine. */
  async configureDailyBriefRoutine(input: {
    dailyTime: string;
    timezone?: string;
    enabled?: boolean;
  }): Promise<{ routine: DailyBriefRoutine | null }> {
    return this.request('/v1/assistant/routine/daily-brief', { method: 'POST', body: input });
  }

  /**
   * Answers a pending approval from the operator's own click on a visible card.
   * Core reads the approval envelope from the approval record itself, so the
   * decision can never be widened — and a stale card is refused, not applied.
   */
  async resolveAssistantApproval(
    approvalId: string,
    resolution: 'approved' | 'rejected',
  ): Promise<{ id: string; status: string; resolution: string | null; resumedAttemptId: string | null }> {
    return this.requestAsHost(`/v1/assistant/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: 'POST',
      body: { resolution },
    });
  }

  /** Grants or revokes exactly one read/draft/execute tier for one connector.
   * Reading a connector must never grant drafting or execution — each tier is
   * set independently. */
  async setConnectorPermission(connectorId: ConnectorId, input: { tier: 'read' | 'draft' | 'execute'; granted: boolean }): Promise<{ permissions: ConnectorPermissions }> {
    // Granting a tier is a person's decision: sent as the host (the app), the only caller Core accepts it from.
    return this.requestAsHost(`/v1/connectors/${encodeURIComponent(connectorId)}/permissions`, { method: 'POST', body: input });
  }

  /**
   * Pushes a freshly minted short-lived Gmail access token into Core's
   * in-memory store (`core/runtime/connectors/gmailAccessTokenStore.ts`) over
   * this same authenticated loopback connection — this is how a token refresh
   * reaches Core without restarting it. Desktop owns minting/refresh entirely;
   * Core never sees the refresh token. Core re-probes Gmail health as part of
   * handling this request and returns the result, so a push that lands on an
   * otherwise-healthy connector makes it immediately dispatchable — no
   * separate round trip, no Core restart.
   */
  async pushGmailAccessToken(input: { accessToken: string; expiresAt: string; accountEmail: string; scopes?: string[]; primary?: boolean; label?: string | null }): Promise<{ ok: true; connector: ConnectorStatus; connectors?: Partial<Record<ConnectorId, ConnectorStatus>> }> {
    return this.request('/v1/connectors/gmail/access-token', { method: 'PATCH', body: input });
  }

  /** Clears Core's in-memory Gmail access token (disconnect/revocation) and
   * re-probes, so a previously cached "available" health can never outlive
   * the token that made it true. */
  async clearGmailAccessToken(accountEmail?: string): Promise<{ ok: true; connector: ConnectorStatus }> {
    // Build 258: one account of several; without an email every account is cleared (older behaviour).
    return this.request('/v1/connectors/gmail/access-token', { method: 'DELETE', ...(accountEmail ? { body: { accountEmail } } : {}) });
  }

  /** Explicit operator-triggered re-probe (Gmail diagnostics "Retry"),
   * generic across connectors — reuses the one health authority in
   * `core/domain/connectors.ts`, never a second one. */
  async retryConnectorProbe(connectorId: ConnectorId): Promise<{ connector: ConnectorStatus }> {
    return this.request(`/v1/connectors/${encodeURIComponent(connectorId)}/probe`, { method: 'POST' });
  }

  /** Local-only summary of an email thread's already-fetched messages — a
   * raw, tool-free completion, never routed through OpenRouter or the agent
   * loop. See core/runtime/gmailSummary.ts. */
  async summarizeGmailThread(input: { model: string; messages: Array<{ from: string; subject: string; date: string; bodyText: string }> }): Promise<{ summary: string }> {
    return this.request('/v1/gmail/summarize-thread', { method: 'POST', body: input });
  }

  /**
   * M39: the durable tool-invocation evidence recorded on an attempt. Used by
   * `AgentPanel` to fetch a governed capability call's full result (which
   * lives on the capability anchor attempt, not the Saath Kar attempt) so the
   * chat webview can render it — Core stays the only source of that evidence.
   */
  async listToolInvocations(attemptId: string): Promise<{ toolInvocations: ToolInvocationRecord[] }> {
    return this.request(`/v1/attempts/${encodeURIComponent(attemptId)}/tool-invocations`);
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    this.reconnectAttempt += 1;
    if (this.reconnectAttempt > MAX_RECONNECT_ATTEMPTS) {
      // Bounded. An unbounded reconnect loop against a Core that is not there
      // is a background job that never ends and never recovers on its own: the
      // user sees a counter climbing for hours and has no idea what to do.
      // After the cap the client stops, says so in words, and waits for the
      // operator to ask it to try again.
      this.stopHeartbeatWatchdog();
      this.setStatus({
        state: 'disconnected',
        detail: 'The local Core did not answer. Pandesh stopped retrying on its own — use Retry to try again, or restart the Core.',
      });
      return;
    }
    const delay = Math.min(BASE_RECONNECT_DELAY_MS * 2 ** (this.reconnectAttempt - 1), MAX_RECONNECT_DELAY_MS);
    // The operator sees a sentence, not a counter. The attempt number is
    // still tracked internally for the backoff, but it is never user-facing.
    this.setStatus({ state: 'reconnecting', detail: 'The local Core is not answering. Reconnecting…' });
    this.reconnectTimer = setTimeout(() => this.connectWebSocket(), delay);
  }

  /**
   * Reconnects now, on the operator's request.
   *
   * This is the recovery action behind the "Retry" button. It resets the
   * attempt counter, so a human retry always starts from a clean slate
   * instead of inheriting a long backoff.
   */
  retryConnection(): void {
    if (this.disposed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnectAttempt = 0;
    this.setStatus({ state: 'reconnecting', detail: 'The local Core is not answering. Reconnecting…' });
    this.connectWebSocket();
  }

  private markSocketAlive(): void {
    this.lastMessageAt = Date.now();
  }

  private heartbeatStaleMs(): number {
    return this.options.heartbeatStaleMs ?? HEARTBEAT_STALE_MS;
  }

  private startHeartbeatWatchdog(): void {
    this.stopHeartbeatWatchdog();
    const staleMs = this.heartbeatStaleMs();
    this.heartbeatWatchdog = setInterval(() => {
      if (Date.now() - this.lastMessageAt > staleMs) {
        this.ws?.terminate();
      }
    }, staleMs / 2);
  }

  private stopHeartbeatWatchdog(): void {
    if (this.heartbeatWatchdog) {
      clearInterval(this.heartbeatWatchdog);
      this.heartbeatWatchdog = undefined;
    }
  }

  /** Disconnects this client only — never terminates the Core process itself. */
  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopHeartbeatWatchdog();
    this.ws?.close();
  }
}

/** One folder routine as the host window shows it for standing write permission. */
export interface RoutineWriteGrantRow {
  taskId: string; title: string; instruction: string; dailyTime: string | null; folder: string; access: string | null; grantable: boolean;
  status: 'none' | 'active' | 'stale';
  active: { id: string; grantedAt: string; frozen: { operations: string[]; limits: Record<string, number> } & Record<string, unknown> } | null;
}
