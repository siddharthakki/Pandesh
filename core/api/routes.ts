import { Router } from './router';
import type { ApiContext, ApiResult } from './context';
import { CoreError } from '../domain/errors';
import { sharedCloudCredentials } from '../runtime/cloudCredentials';
import { listCloudModels, testCloudConnection, SELF_HOSTED_PUBLIC_REFUSAL } from '../runtime/cloudProviderProbe';
import { registerFreeModelRoutes } from './freeModelRoutes';
import { ProviderCatalog, isPrivateEndpoint } from '../platform/providerCatalog';
import { withIdempotency, lookupIdempotencyResult } from '../domain/idempotency';
import { latestSequence, listEventsAfter } from '../domain/events';
import * as projects from '../domain/projects';
import * as repositories from '../domain/repositories';
import * as stories from '../domain/stories';
import * as devStories from '../runtime/kandev/devStories';
import { KandevClient } from '../runtime/kandev/kandevClient';
import { registerBridgeRoutes } from './bridgeRoutes';
import { registerRoomRoutes } from './roomRoutes';
import { registerOperatorRoutes } from './operatorRoutes';
import { registerHouseholdRoutes } from './householdRoutes';
import { registerPhoneRoutes } from './phoneRoutes';
import { registerJugaadRoutes } from './jugaadRoutes';
import { registerSoftwareRoutes } from './softwareRoutes';
import { registerMailRoutes } from './mailRoutes';
import { registerBotRoutes } from './botRoutes';
import { registerRevenueRoutes } from './revenueRoutes';
import { registerWorkshopRoutes } from './workshopRoutes';
import { registerAgentRoutes } from './agentRoutes';
import { registerMissionRoutes } from './missionRoutes';
import { registerRoutineGrantRoutes } from './routineGrantRoutes';
import { registerSkillLearningRoutes } from './skillLearningRoutes';
import { registerAcademyRoutes } from './academyRoutes';
import { AcademyPractice } from '../runtime/academyPracticeRunner';
import { registerPersonalAppRoutes } from './personalAppRoutes';
import { registerSpellRoutes } from './spellRoutes';
import { registerProofRoutes } from './proofRoutes';
import { registerWatchRoutes } from './watchRoutes';
import { registerPhase3Routes } from './phase3Routes';
import { registerToolHubRoutes } from './toolHubRoutes';
import { registerModelSelectionRoutes, modelSelectionFor } from './modelSelectionRoutes';
import { registerSecondBrainRoutes } from './secondBrainRoutes';
import { registerProcessRoutes } from './processRoutes';
import { registerProjectPortsRoutes } from './projectPortsRoutes';
import { registerWorkspaceRoutes } from './workspaceRoutes';
import { registerGpuLeaseRoutes } from './gpuLeaseRoutes';
import type { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { agentScopeForAttempt, assignAgentRun } from '../domain/agents';
import { sameDataDir } from '../env/dataDir';

const kandevClient = new KandevClient();
import * as dependencies from '../domain/dependencies';
import { registerClientDevice } from '../domain/clientDevices';
import { importLegacyBoard, type LegacyImportRequest } from '../migration/importLegacyBoard';
import type { EventBroadcaster } from '../ws/broadcaster';
import type {
  BoardSnapshot,
  CoreInfo,
  StoryStatus,
  StoryType,
  DependencyType,
  RepositoryKind,
  ConversationMode,
  MessageRole,
  RequestedMode,
  ResolvedMode,
  AttemptStatus,
  AttemptKind,
  ApprovalKind,
  ModelSelectionEvidence,
  RepositoryContextPackage,
  AttemptRetryStrategy,
  ExecutionQualityEventType,
} from '../shared/wireTypes';
import type { CoreShutdownIntent, RepositoryLocationCapability } from '../shared/wireTypes';
import * as conversations from '../domain/conversations';
import * as conversationLedger from '../domain/conversationLedger';
import * as conversationWorkingState from '../domain/conversationWorkingState';
import * as attachments from '../domain/attachments';
import * as artifacts from '../domain/artifacts';
import * as requests from '../domain/requests';
import * as attempts from '../domain/attempts';
import { deriveResultStatus } from '../domain/resultStatus';
import { resolveResume } from '../runtime/resumeAttempt';
import { listTaskOverview } from '../domain/taskOverview';
import { createReadCache } from '../runtime/readCache';
import * as modelInvocations from '../domain/modelInvocations';
import * as toolInvocations from '../domain/toolInvocations';
import * as approvals from '../domain/approvals';
import * as checkpoints from '../domain/checkpoints';
import * as everydayTools from '../domain/everydayTools';
import * as commandQueue from '../domain/commandQueue';
import * as karkeDikha from '../domain/karkeDikhaLifecycle';
import * as backgroundTasks from '../domain/backgroundTasks';
import * as notificationOutbox from '../domain/notificationOutbox';
import { retireStaleApprovalNotifications } from '../domain/approvalNotifications';
import * as wishes from '../domain/wishes';
import * as wishOrders from '../domain/wishOrders';
import { renderWishStatus } from '../runtime/wishPipeline';
import * as permissionModes from '../domain/permissionModes';
import { cancelBackgroundTaskWorker, resumeBackgroundTask } from '../runtime/backgroundWorker';
import { latestRuntimeSequence, listRuntimeEventsAfter, recordRuntimeEvent } from '../domain/runtimeEvents';
import { isTerminalAttemptStatus } from '../domain/attemptTransitions';
import { careLook, careStateOf } from '../runtime/careTurn';
import { isMemorySaveIntent, steerPiAttempt } from '../runtime/piAgentEngine';
import { measuredRoutingInputFor } from '../runtime/routing/measuredRoutingInput';
import { residentModels } from '../runtime/ollamaResidency';
import { engineRoutingInputFor } from '../runtime/routing/engineRoutingInput';
import { getTaskOutcome, judgedOutcomeOf, objectiveFromRequest, updateTaskOutcome } from '../domain/taskOutcomes';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { undoInWords, undoTurnFile, withUndoOffers } from '../runtime/fileCommit';
import { isGerman } from '../shared/pictureWishes';
import { recheckReceipt } from '../runtime/receiptRecheck';
import { receiptReport, retryEligible, retrySummary, showsReceipt } from '../shared/receiptView';
import * as osModule from 'node:os';
import { classifyRequest } from '../domain/routing';
import { buildContextPolicy } from '../domain/contextPolicy';
import { parseInputModality } from '../domain/spokenInput';
import { parseReplyPersona } from '../domain/replyPersona';
import { parseUiSurface } from '../shared/uiDestinations';
import { confirmNavigation } from '../domain/uiNavigation';
import { classifyAttemptRecovery } from '../domain/recovery';
import { submitRequest } from '../domain/submission';
import { getAttemptContext } from '../domain/attemptContext';
import { listWorkspaceAttemptRehydration } from '../domain/attemptRehydration';
import { listRecentWorkspaceCapabilityActions } from '../domain/capabilityActionHistory';
import { listTaskHistory, getTaskHistoryDetail } from '../domain/history';
import type { RuntimeExecutor } from '../runtime/executor';
import { GovernedCapabilityRegistry, createWorkspaceCapabilityAdapter } from '../runtime/governedCapability';
import { resolveCapabilityApproval, cancelCapabilityAction, listCapabilityActions, hasInFlightCapabilityExecutions } from '../domain/capabilityDispatch';
import { setQuiescing } from '../runtime/updateGate';
import { computeUpdateReadiness } from '../runtime/updateReadiness';
import { heldByThisProcess } from '../runtime/cancellationRecovery';
import type { CoreDatabase } from '../db/connection';
import { dispatchConnectorAction } from '../domain/connectorDispatch';
import { LocalAutonomySecurityKernel, isEverythingStopped } from '../security/kernel';
import { getConnectorStatus, listConnectorStatuses, setConnectorPermission } from '../domain/connectors';
import { buildAssistantBrief, renderAssistantBriefMarkdown } from '../runtime/assistantBrief';
import {
  configureDailyBriefRoutine,
  disableDailyBriefRoutine,
  getDailyBriefRoutine,
} from '../domain/assistantRoutine';
import { WATCHDOG_ROUTINE, runWatchdogSoon, scheduleWatchdog, watchdogSchedule } from '../domain/watchdogRoutine';
import { describeCommandReview, updateCommandReviewSettings } from '../runtime/commandSecondOpinion';
import { readQueryPrivacySettings, updateQueryPrivacySettings } from '../runtime/queryPrivacySecondOpinion';
import { setScheduledTaskEnabled } from '../domain/scheduledTasks';
import { buildConnectorAdapters } from '../runtime/connectors/connectorDefinitions';
import { setGmailAccessToken, clearGmailAccessToken, listGoogleAccounts } from '../runtime/connectors/gmailAccessTokenStore';
import { summarizeGmailThreadLocally, type GmailSummaryMessageInput } from '../runtime/gmailSummary';
import { OllamaModelBackend, type ModelBackend } from '../runtime/modelBackend';
import type { ConnectorAdapter } from '../runtime/connectors/connectorCapability';
import type { ConnectorId } from '../shared/wireTypes';
import { findAttemptIdByPendingApproval } from '../domain/attemptLoopContinuation';
import { attemptRetryEligibility } from '../domain/retryPolicy';
import * as research from '../domain/research';
import * as workbench from '../domain/workbench';
import * as engineeringOrganization from '../domain/engineeringOrganization';
import { researchProviderName, type GovernedResearchRunner } from '../runtime/researchRunner';
import { fetchOllamaCatalog, withContextWindows } from '../runtime/ollamaCatalog';
import { autoRoutingCandidateModels } from '../domain/modelRouting';

const MAX_LIST_LIMIT = 200;

/**
 * The caller is the Pandesh app itself (its X-Host-Token over the host transport), the same check the host-only routes
 * (`requireHost`) make. A client id proves nothing: any holder of the Core bearer token can send any client id.
 */
function isTrustedHostCaller(ctx: ApiContext): boolean {
  const p = ctx.principal;
  return Boolean(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool);
}

function requireIdempotencyKey(ctx: ApiContext): string {
  if (!ctx.idempotencyKey) {
    throw new CoreError('invalid_request', 'Idempotency-Key header is required for mutating requests');
  }
  return ctx.idempotencyKey;
}

function asRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new CoreError('invalid_request', 'request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CoreError('invalid_request', `'${key}' is required and must be a non-empty string`);
  }
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CoreError('invalid_request', `'${key}' is required and must be numeric`);
  }
  return value;
}

function optionalNumber(query: URLSearchParams, key: string): number | undefined {
  const raw = query.get(key);
  if (raw === null) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new CoreError('invalid_request', `'${key}' must be numeric`);
  return n;
}

/** Broadcasts any story_events created by `fn` for `storyId` after it runs, via before/after sequence diffing. */
function withBroadcast<T>(ctx: ApiContext, broadcaster: EventBroadcaster, storyId: string, fn: () => T): T {
  const before = latestSequence(ctx.db);
  const result = fn();
  const newEvents = listEventsAfter(ctx.db, before, 100).filter((e) => e.storyId === storyId);
  for (const event of newEvents) broadcaster.publish(event);
  return result;
}

/** Same as withBroadcast but for the M32 runtime_events channel — broadcasts any
 * runtime_events created by `fn` regardless of entity, since a single API call can
 * touch multiple entities (e.g. creating an attempt also records a request-linked event). */
function withRuntimeBroadcast<T>(ctx: ApiContext, broadcaster: EventBroadcaster, fn: () => T): T {
  const before = latestRuntimeSequence(ctx.db);
  const result = fn();
  const newEvents = listRuntimeEventsAfter(ctx.db, before, 200);
  for (const event of newEvents) broadcaster.publishRuntime(event);
  return result;
}

export interface CoreInfoProvider {
  (): CoreInfo;
}

/**
 * The intent a shutdown request states. "quit" is the one a later build may act on, so it counts only when the
 * request names both this instance and this data directory; a request without them (older callers) stays "unknown".
 */
export function shutdownIntentOf(body: unknown, info: Pick<CoreInfo, 'instanceId' | 'dataDir'>): CoreShutdownIntent {
  // Never throws: a request with no body, or one that is not an object, is still a shutdown request.
  const record = (body && typeof body === 'object' ? body : {}) as { intent?: unknown; expectedInstanceId?: unknown; expectedDataDir?: unknown };
  if (record.intent === 'upgrade') return 'upgrade';
  const addressed = record.expectedInstanceId === info.instanceId
    && typeof record.expectedDataDir === 'string' && sameDataDir(record.expectedDataDir, info.dataDir);
  return record.intent === 'quit' && addressed ? 'quit' : 'unknown';
}

export function buildRouter(
  broadcaster: EventBroadcaster,
  coreInfo: CoreInfoProvider,
  onShutdown: (intent: CoreShutdownIntent) => void,
  executor?: RuntimeExecutor,
  researchRunner?: GovernedResearchRunner,
  capabilityRegistry?: GovernedCapabilityRegistry,
  connectorRegistry?: Map<ConnectorId, ConnectorAdapter>,
  // Deliberately independent of `executor`'s own backend (which may be
  // OpenRouter-selected) — Gmail summarization must be structurally
  // incapable of reaching a cloud model. Tests inject a fake; production
  // always gets a fresh local-only OllamaModelBackend.
  gmailSummaryBackend?: ModelBackend,
  bridge?: { dataDir: string },
  inferenceCoordinator?: InferenceCoordinator,
): Router<ApiContext, ApiResult> {
  const router = new Router<ApiContext, ApiResult>();
  const capabilities = capabilityRegistry ?? new GovernedCapabilityRegistry().register(createWorkspaceCapabilityAdapter());
  const connectors = connectorRegistry ?? buildConnectorAdapters();
  const summaryBackend = gmailSummaryBackend ?? new OllamaModelBackend();

  router.get('/v1/health', () => ({ status: 200, body: { status: 'ok', ...(inferenceCoordinator ? { gpuCoordination: inferenceCoordinator.coordinationSummary() } : {}) } }));

  router.get('/v1/core/info', () => ({ status: 200, body: coreInfo() }));

  // --- Cloud provider credentials (OrcaRouter) ---
  // The host owns the secret in SecretStorage and delivers it here so it takes effect without restarting Core.
  // Held in memory only: these routes intentionally bypass withIdempotency (which would persist the request
  // body) and never echo the key back.
  router.get('/v1/providers', () => ({
    status: 200,
    body: { providers: sharedCloudCredentials.providers().map(provider => ({ provider, ...sharedCloudCredentials.status(provider) })) },
  }));
  router.get('/v1/providers/:provider', (_ctx, match) => ({
    status: 200,
    body: sharedCloudCredentials.status(match.params.provider),
  }));
  router.post('/v1/providers/:provider/credential', (ctx, match) => {
    const body = asRecord(ctx.body);
    // A self-hosted provider is only free on a private address; a public one is refused before anything is stored.
    const providerRules = new ProviderCatalog().get(match.params.provider)?.modelRules?.freeness;
    if (providerRules?.kind === 'self-hosted' && !isPrivateEndpoint(requireString(body, 'baseUrl'))) {
      throw new CoreError('invalid_request', SELF_HOSTED_PUBLIC_REFUSAL);
    }
    try {
      sharedCloudCredentials.set(match.params.provider, {
        baseUrl: requireString(body, 'baseUrl'),
        apiKey: requireString(body, 'apiKey'),
      });
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw new CoreError('invalid_request', error instanceof Error ? error.message : 'invalid credential');
    }
    return { status: 200, body: sharedCloudCredentials.status(match.params.provider) };
  });
  // The free cloud model the user chose (no secret): what Pandesh may OFFER after every local model failed a task.
  router.post('/v1/cloud/preferred-model', (ctx) => {
    const body = asRecord(ctx.body);
    const provider = typeof body.provider === 'string' ? body.provider : '';
    const model = typeof body.model === 'string' ? body.model : '';
    try {
      sharedCloudCredentials.setPreferredModel(provider && model ? { provider, model, verifiedFree: body.verifiedFree === true } : undefined);
    } catch (error) {
      throw new CoreError('invalid_request', error instanceof Error ? error.message : 'invalid preferred model');
    }
    return { status: 200, body: { offerable: sharedCloudCredentials.offerableModel() ?? null } };
  });
  router.delete('/v1/providers/:provider/credential', (_ctx, match) => {
    sharedCloudCredentials.clear(match.params.provider);
    return { status: 200, body: sharedCloudCredentials.status(match.params.provider) };
  });
  // Free cloud pool: the catalog, real model discovery and one fixed public connection test. A key is only ever
  // read from the in-memory credential store; a test runs only against a model already verified free.
  const cloudCatalog = new ProviderCatalog();
  // The free-model registry keeps its last known-good copy in the data dir; without one it stays off.
  const freeModelRegistry = bridge ? registerFreeModelRoutes(router, { dataDir: bridge.dataDir, catalog: cloudCatalog }) : undefined;
  router.get('/v1/cloud/catalog', () => ({
    status: 200,
    body: {
      catalogVersion: cloudCatalog.version,
      providers: cloudCatalog.list().map(provider => ({
        id: provider.id,
        displayName: provider.displayName,
        freeTier: provider.freeTier,
        paymentMethodRequired: provider.paymentMethodRequired,
        signupUrl: provider.signupUrl,
        apiKeysUrl: provider.apiKeysUrl,
        docsUrl: provider.docsUrl,
        requiresBaseUrlInput: provider.requiresBaseUrlInput === true,
        baseUrl: provider.baseUrl,
        privacyWarning: provider.privacyWarning ?? null,
        lastVerifiedAt: provider.lastVerifiedAt,
        configured: sharedCloudCredentials.status(provider.id).configured,
      })),
    },
  }));
  router.post('/v1/cloud/providers/:provider/models', async (_ctx, match) => {
    const provider = cloudCatalog.get(match.params.provider);
    if (!provider) throw new CoreError('not_found', `Unknown cloud provider ${match.params.provider}`);
    const credential = sharedCloudCredentials.get(provider.id);
    if (!credential) return { status: 409, body: { error: 'not_configured', message: 'Add an API key for this provider first.' } };
    const listing = await listCloudModels(provider, credential);
    // Discovery is also verification evidence: only this makes a registry model `verified_free`.
    freeModelRegistry?.recordListing(provider.id, listing);
    return { status: 200, body: listing };
  });
  router.post('/v1/cloud/providers/:provider/test', async (ctx, match) => {
    const provider = cloudCatalog.get(match.params.provider);
    if (!provider) throw new CoreError('not_found', `Unknown cloud provider ${match.params.provider}`);
    const credential = sharedCloudCredentials.get(provider.id);
    if (!credential) return { status: 409, body: { error: 'not_configured', message: 'Add an API key for this provider first.' } };
    const model = requireString(asRecord(ctx.body), 'model');
    const listing = await listCloudModels(provider, credential);
    if (!listing.ok) return { status: 200, body: { ok: false, listing, test: null } };
    if (!listing.pool.some(entry => entry.id === model)) {
      return { status: 422, body: { error: 'model_not_free', message: 'That model is not in the verified free pool, so it was not called.' } };
    }
    return { status: 200, body: { ok: true, listing, test: await testCloudConnection(credential, model) } };
  });
  router.delete('/v1/providers', () => {
    sharedCloudCredentials.clearAll();
    return { status: 200, body: { providers: [] } };
  });

  // Application update gate. In memory only (a restart clears it), so these bypass idempotency persistence like the
  // provider credential routes. `quiesce` stops NEW Gmail writes; one already running is never interrupted.
  // Build 237: the one idle signal for the deploy guard, the in-app updater and the installer.
  const updateReadiness = (db: CoreDatabase) => computeUpdateReadiness(db, {
    activeAttempts: executor?.activeCount() ?? 0,
    held: executor ? heldByThisProcess(db, executor) : () => false,
  });
  // Lifecycle calls may name the Core they are meant for. A caller holding a copied profile's token and discovery record
  // reaches the right port of the WRONG Core; the named instance or data directory lets this Core refuse instead of
  // stopping or pausing the original profile.
  const assertAddressedToThisCore = (body: unknown) => {
    const record = (body && typeof body === 'object' ? body : {}) as { expectedInstanceId?: unknown; expectedDataDir?: unknown };
    const info = coreInfo();
    if (typeof record.expectedInstanceId === 'string' && record.expectedInstanceId !== info.instanceId) {
      throw new CoreError('conflict', 'This request was addressed to a different Core instance; nothing was changed.', { reason: 'instance_mismatch' });
    }
    if (typeof record.expectedDataDir === 'string' && !sameDataDir(record.expectedDataDir, info.dataDir)) {
      throw new CoreError('conflict', 'This request came from a different Pandesh profile; nothing was changed.', { reason: 'data_dir_mismatch' });
    }
  };

  router.get('/v1/core/update-readiness', (ctx) => ({ status: 200, body: updateReadiness(ctx.db) }));
  router.post('/v1/core/update-gate', (ctx) => {
    assertAddressedToThisCore(ctx.body);
    setQuiescing(asRecord(ctx.body).quiesce === true);
    return { status: 200, body: updateReadiness(ctx.db) };
  });

  router.post('/v1/core/shutdown', (ctx) => {
    assertAddressedToThisCore(ctx.body);
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'core.shutdown' }, ctx.body, () => {
      const intent = shutdownIntentOf(ctx.body, coreInfo());
      setImmediate(() => onShutdown(intent));
      return { status: 202, body: { status: 'shutting_down' } };
    });
  });

  // --- Projects ---
  router.get('/v1/projects', (ctx) => {
    const status = ctx.query.get('status') as 'active' | 'archived' | null;
    const limit = optionalNumber(ctx.query, 'limit');
    const offset = optionalNumber(ctx.query, 'offset');
    const list = projects.listProjects(ctx.db, {
      status: status ?? undefined,
      limit: limit !== undefined ? Math.min(limit, MAX_LIST_LIMIT) : undefined,
      offset,
    });
    return { status: 200, body: { projects: list } };
  });

  router.post('/v1/projects', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'projects.create' }, ctx.body, () => {
      const created = projects.createProject(ctx.db, {
        name: requireString(body, 'name'),
        aliases: Array.isArray(body.aliases) ? (body.aliases as string[]) : undefined,
        description: (body.description as string) ?? null,
        productContext: (body.productContext as Record<string, unknown>) ?? null,
        policyMetadata: (body.policyMetadata as Record<string, unknown>) ?? null,
      });
      return { status: 201, body: created };
    });
  });

  router.get('/v1/projects/:id', (ctx, match) => ({ status: 200, body: projects.getProject(ctx.db, match.params.id) }));

  router.patch('/v1/projects/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `projects.update:${match.params.id}` }, ctx.body, () => {
      const updated = projects.updateProject(ctx.db, match.params.id, {
        name: body.name as string | undefined,
        description: body.description as string | null | undefined,
        defaultRepositoryId: body.defaultRepositoryId as string | null | undefined,
        productContext: body.productContext as Record<string, unknown> | null | undefined,
        policyMetadata: body.policyMetadata as Record<string, unknown> | null | undefined,
        expectedRevision: body.expectedRevision as number | undefined,
      });
      return { status: 200, body: updated };
    });
  });

  router.post('/v1/projects/:id/archive', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `projects.archive:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: projects.archiveProject(ctx.db, match.params.id),
    }));
  });

  // --- Repositories ---
  router.get('/v1/repositories', (ctx) => {
    const projectId = ctx.query.get('projectId') ?? undefined;
    return { status: 200, body: { repositories: repositories.listRepositories(ctx.db, { projectId }) } };
  });

  router.post('/v1/repositories', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'repositories.create' }, ctx.body, () => ({
      status: 201,
      body: repositories.createRepository(ctx.db, {
        projectId: requireString(body, 'projectId'),
        name: requireString(body, 'name'),
        remoteUrl: (body.remoteUrl as string) ?? null,
        defaultBranch: (body.defaultBranch as string) ?? null,
        kind: requireString(body, 'kind') as RepositoryKind,
      }),
    }));
  });

  router.get('/v1/repositories/:id', (ctx, match) => ({ status: 200, body: repositories.getRepository(ctx.db, match.params.id) }));

  router.patch('/v1/repositories/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `repositories.update:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: repositories.updateRepository(ctx.db, match.params.id, {
        name: body.name as string | undefined,
        remoteUrl: body.remoteUrl as string | null | undefined,
        defaultBranch: body.defaultBranch as string | null | undefined,
        expectedRevision: body.expectedRevision as number | undefined,
      }),
    }));
  });

  router.post('/v1/repositories/:id/locations', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `repositories.location:${match.params.id}` }, ctx.body, () => ({
      status: 201,
      body: repositories.registerRepositoryLocation(ctx.db, {
        repositoryId: match.params.id,
        nodeIdentity: requireString(body, 'nodeIdentity'),
        localPath: requireString(body, 'localPath'),
        availability: (body.availability as 'available' | 'unavailable') ?? 'available',
        gitCapable: Boolean(body.gitCapable),
        remoteCapable: Boolean(body.remoteCapable),
        repositoryRootIdentity: (body.repositoryRootIdentity as string) ?? null,
        currentBranch: (body.currentBranch as string) ?? null,
        isClean: body.isClean === undefined ? null : Boolean(body.isClean),
        capability: requireString(body, 'capability') as RepositoryLocationCapability,
      }),
    }));
  });

  router.post('/v1/repositories/:id/archive', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `repositories.archive:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: repositories.archiveRepository(ctx.db, match.params.id),
    }));
  });

  // --- Development stories executed by Kandev (core/runtime/kandev/devStories.ts) ---
  router.get('/v1/dev-stories', async (ctx) => ({
    status: 200,
    body: await devStories.devStoryStatus(ctx.db, kandevClient, ctx.query.get('projectId') ?? undefined),
  }));
  // Worker tasks waiting for the person, from Core's records only (registered before '/:id', which would take the name for an id).
  router.get('/v1/dev-stories/needs-attention', (ctx) => {
    const principal = ctx.principal;
    if (!principal || principal.isModelOrTool || principal.role === 'unknown') {
      return { status: 403, body: { error: 'forbidden', reason: 'Task details need an authenticated interactive client.' } };
    }
    return { status: 200, body: { items: devStories.devStoriesNeedingAttention(ctx.db) } };
  });
  router.get('/v1/dev-stories/:id', async (ctx, match) => {
    // Bearer authentication already passed in the server. A model/tool/unidentified caller (a worker, for one) gets no task detail.
    const principal = ctx.principal;
    if (!principal || principal.isModelOrTool || principal.role === 'unknown') {
      return { status: 403, body: { error: 'forbidden', reason: 'Task details need an authenticated interactive client.' } };
    }
    return { status: 200, body: await devStories.devStoryDetail(ctx.db, kandevClient, match.params.id) };
  });
  router.post('/v1/dev-stories/plan', (ctx) => {
    // The bridge's internal fields (a private copy with the owner's development grant, an inspection) are Core's, never a client's.
    devStories.assertClientPlanInput(ctx.body);
    return { status: 201, body: devStories.planDevStories(ctx.db, asRecord(ctx.body) as unknown as devStories.PlanInput) };
  });
  router.post('/v1/dev-stories/dispatch', async (ctx) => {
    const body = asRecord(ctx.body);
    const storyIds = Array.isArray(body.storyIds) ? body.storyIds.map(String) : undefined;
    return { status: 200, body: { dispatched: await devStories.dispatchDevStories(ctx.db, kandevClient, { projectId: requireString(body, 'projectId'), storyIds }) } };
  });
  router.post('/v1/dev-stories/stop-all', async (ctx) => {
    const body = asRecord(ctx.body);
    return { status: 200, body: await devStories.stopAllDevStories(ctx.db, kandevClient, typeof body.reason === 'string' ? body.reason : undefined) };
  });
  router.post('/v1/dev-stories/:id/reassign', async (ctx, match) => {
    const body = asRecord(ctx.body);
    const story = await devStories.reassignDevStory(ctx.db, kandevClient, match.params.id, requireString(body, 'agent') as devStories.DevAgent, typeof body.model === 'string' ? body.model : undefined);
    return { status: 200, body: story };
  });
  // Build 276: "Close task" on a stopped worker card. The person's click only (the app), never a model or a worker.
  router.post('/v1/dev-stories/:id/close', (ctx, match) => {
    const p = ctx.principal;
    if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) return { status: 403, body: { error: 'forbidden', reason: 'Only the Pandesh app can close a task.' } };
    return { status: 200, body: devStories.closeDevStory(ctx.db, match.params.id) };
  });
  router.post('/v1/dev-stories/:id/retry', async (ctx, match) => {
    const body = asRecord(ctx.body);
    // What really happened, never a bare "internal error": started, recorded but not started yet, or nothing changed.
    return { status: 200, body: await devStories.retryDevStoryReported(ctx.db, kandevClient, match.params.id, typeof body.note === 'string' ? body.note : undefined) };
  });
  router.post('/v1/dev-stories/:id/verify-existing', async (ctx, match) => {
    // Bearer authentication already passed in the server. This also stops a model/tool/unidentified caller (which
    // includes a worker) from triggering integration of its own output.
    const principal = ctx.principal;
    if (!principal || principal.isModelOrTool || principal.role === 'unknown') {
      return { status: 403, body: { error: 'forbidden', reason: 'Verify Existing Work needs an authenticated interactive client.' } };
    }
    const body = asRecord(ctx.body);
    return { status: 200, body: await devStories.verifyExistingDevStory(ctx.db, kandevClient, match.params.id, typeof body.note === 'string' ? body.note : undefined) };
  });
  router.post('/v1/dev-stories/:id/approve-review', async (ctx, match) => {
    // Approving integrates the worker's change, so only the Panda host decides, proven by the host transport, exactly as for worker
    // permissions: a paired client (ChatGPT) or anything else holding the Core token must not approve work it asked for. Found
    // 2026-11-21 while building A5: this route had no caller check. The phone page reaches it through the desktop session (host).
    const principal = ctx.principal;
    if (!principal?.isTrustedHost || principal.source !== 'host_transport' || principal.isModelOrTool) {
      return { status: 403, body: { error: 'forbidden', reason: 'Changes can only be approved from Panda.' } };
    }
    const body = asRecord(ctx.body);
    await devStories.approveDevStoryReview(ctx.db, kandevClient, match.params.id, typeof body.note === 'string' ? body.note : undefined);
    return { status: 200, body: { ok: true } };
  });
  router.post('/v1/dev-stories/:id/device-verified', (ctx, match) => {
    const body = asRecord(ctx.body);
    devStories.confirmDeviceVerification(ctx.db, match.params.id, body.ok !== false, typeof body.note === 'string' ? body.note : undefined);
    return { status: 200, body: { ok: true } };
  });
  router.post('/v1/dev-stories/:id/permissions/:pendingId', async (ctx, match) => {
    const body = asRecord(ctx.body);
    // Only the Panda host decides for a person, proven by the verified host token. The X-Client-Id header is client-chosen and
    // proves nothing: anything holding the Core bearer token (a worker, a script) could send "desktop_x" and Allow its own request.
    const principal = ctx.principal;
    if (!principal?.isTrustedHost || principal.source !== 'host_transport' || principal.isModelOrTool) return { status: 403, body: { error: 'forbidden', reason: 'Worker approvals can only be decided from Panda.' } };
    const who = principal.id;
    await devStories.decideDevPermission(ctx.db, kandevClient, match.params.id, match.params.pendingId, body.allow === true, `${who} via ${body.via === 'phone' ? 'phone page' : 'Panda window'}`);
    return { status: 200, body: { ok: true } };
  });

  // --- Panda bridge: instructions relayed from a paired browser (core/api/bridgeRoutes.ts) ---
  if (bridge) registerBridgeRoutes(router, { dataDir: bridge.dataDir, executor, kandev: kandevClient });
  // --- The Room: shared conversation and task board for the owner, ChatGPT and the workers (core/api/roomRoutes.ts) ---
  if (bridge) registerRoomRoutes(router, { dataDir: bridge.dataDir, executor, kandev: kandevClient });
  // --- Master operator: one instruction, many tools (core/api/operatorRoutes.ts) ---
  if (bridge) registerOperatorRoutes(router, { dataDir: bridge.dataDir, executor, kandev: kandevClient });
  // --- Household OS: PC organization, routines, obligations, JUGAAD phone (core/api/householdRoutes.ts) ---
  registerPhoneRoutes(router);
  if (bridge) registerHouseholdRoutes(router, { dataDir: bridge.dataDir, connectors, broadcaster });
  // --- JUGAAD households: documents, receipts and search, isolated per household (core/api/jugaadRoutes.ts) ---
  if (bridge) registerJugaadRoutes(router, { dataDir: bridge.dataDir });
  // --- Software & Services, read-only inventory and update discovery (core/api/softwareRoutes.ts) ---
  if (bridge) registerSoftwareRoutes(router, { dataDir: bridge.dataDir });
  // --- My Bots and Automations: Hermes profiles as Bots, run read-only by Core (core/api/botRoutes.ts) ---
  if (bridge) registerBotRoutes(router, { dataDir: bridge.dataDir, connectors, broadcaster });
  // --- Mail Hub: read-only Outlook mail, local index (core/api/mailRoutes.ts) ---
  if (bridge) registerMailRoutes(router, { dataDir: bridge.dataDir, connectors, broadcaster });
  if (bridge) registerRevenueRoutes(router, { dataDir: bridge.dataDir });
  // --- Workshop: what Pandesh made, opened and refined in the window (core/api/workshopRoutes.ts) ---
  if (bridge) registerWorkshopRoutes(router, { dataDir: bridge.dataDir, broadcaster });
  // --- Specialist agents: definitions, status, history, delegation (core/api/agentRoutes.ts) ---
  registerAgentRoutes(router, { executor });
  // --- Missions: background objectives with specialist steps (core/api/missionRoutes.ts) ---
  registerMissionRoutes(router, { runner: executor ? () => executor.missions() : undefined });
  registerRoutineGrantRoutes(router);
  // --- Skill learning: mode, learned drafts and skills, promote / demote (host only) ---
  registerSkillLearningRoutes(router, { dataDir: bridge?.dataDir ?? null });
  // --- Academy practice: off by default, started by the person (core/runtime/academyPracticeRunner.ts) ---
  registerAcademyRoutes(router, { practice: bridge && executor ? (db) => new AcademyPractice({ db, dataDir: bridge.dataDir, executor, model: () => modelSelectionFor(db, { broadcaster, dataDir: bridge.dataDir }).effectiveRef({ conversationId: null }) ?? executor.contextDefaults().selectedModel ?? null }) : null });
  // --- Personal apps: typed declarative apps the window renders (core/api/personalAppRoutes.ts, host only) ---
  registerPersonalAppRoutes(router, { dataDir: bridge?.dataDir ?? null });
  registerSpellRoutes(router, { dataDir: bridge?.dataDir ?? null });
  registerProofRoutes(router, { dataDir: bridge?.dataDir ?? null });
  registerWatchRoutes(router, { dataDir: bridge?.dataDir ?? null });
  registerPhase3Routes(router, { dataDir: bridge?.dataDir ?? null });
  // --- Tools, Skills & MCP hub (core/api/toolHubRoutes.ts) ---
  registerToolHubRoutes(router, { registry: capabilities, connectors, dataDir: bridge?.dataDir ?? null });
  // The one model selection service (core/runtime/modelSelection.ts): voice, header, tray, chat, Settings all call it.
  registerModelSelectionRoutes(router, { broadcaster, dataDir: bridge?.dataDir ?? null });
  // --- Second Brain: search, inspector, timeline, graph, correct/forget (core/api/secondBrainRoutes.ts) ---
  registerSecondBrainRoutes(router);
  // --- Visual Execution: processes Pandesh started, live-verified (core/api/processRoutes.ts) ---
  if (bridge) registerProcessRoutes(router, { dataDir: bridge.dataDir });
  // --- Project Ports: configured workloads' folder/port/listener/status, Start/Stop, Change Port (core/api/projectPortsRoutes.ts) ---
  if (bridge) registerProjectPortsRoutes(router, { dataDir: bridge.dataDir });
  // --- User workspaces: Social Studio drafts (core/api/workspaceRoutes.ts) ---
  registerWorkspaceRoutes(router);
  // Build 241: GPU Lease Protocol v1.1 (InferenceLab) + host-only inference operations.
  if (inferenceCoordinator) registerGpuLeaseRoutes(router, { coordinator: inferenceCoordinator });

  // --- Stories ---
  router.get('/v1/stories', (ctx) => {
    const projectId = ctx.query.get('projectId') ?? undefined;
    const status = (ctx.query.get('status') as StoryStatus | null) ?? undefined;
    const includeArchived = ctx.query.get('includeArchived') === 'true';
    const limit = optionalNumber(ctx.query, 'limit');
    const offset = optionalNumber(ctx.query, 'offset');
    const list = stories.listStories(ctx.db, {
      projectId,
      status,
      includeArchived,
      limit: limit !== undefined ? Math.min(limit, MAX_LIST_LIMIT) : undefined,
      offset,
    });
    return { status: 200, body: { stories: list } };
  });

  router.post('/v1/stories', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    // A development story's spec decides which worker and model run it, what they are sent and what Core executes for it; only
    // Core's planner writes it (POST /v1/dev-stories/plan). A client-written one could also forge Core-internal consent fields.
    if (body.source && typeof body.source === 'object' && 'devStory' in (body.source as Record<string, unknown>)) {
      throw new CoreError('invalid_request', 'source.devStory is written by Pandesh itself; plan development stories with POST /v1/dev-stories/plan');
    }
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'stories.create' }, ctx.body, () => {
      const created = stories.createStory(ctx.db, {
        projectId: requireString(body, 'projectId'),
        repositoryId: (body.repositoryId as string) ?? null,
        title: requireString(body, 'title'),
        description: (body.description as string) ?? '',
        acceptanceCriteria: Array.isArray(body.acceptanceCriteria) ? (body.acceptanceCriteria as string[]) : undefined,
        priority: (body.priority as string) ?? null,
        status: body.status as StoryStatus | undefined,
        storyType: requireString(body, 'storyType') as StoryType,
        parentId: (body.parentId as string) ?? null,
        assignee: (body.assignee as Record<string, unknown>) ?? null,
        source: (body.source as Record<string, unknown>) ?? null,
        actor: ctx.actor,
        clientId: ctx.clientId,
        idempotencyKey: key,
      });
      broadcaster.publish({
        sequence: 0,
        id: '',
        storyId: created.id,
        eventType: 'story_created',
        actor: ctx.actor,
        clientId: ctx.clientId,
        idempotencyKey: key,
        createdAt: created.createdAt,
        metadata: {},
        resultingRevision: created.revision,
      });
      return { status: 201, body: created };
    });
  });

  router.get('/v1/stories/:id', (ctx, match) => ({ status: 200, body: stories.getStory(ctx.db, match.params.id) }));

  router.patch('/v1/stories/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `stories.update:${match.params.id}` }, ctx.body, () =>
      withBroadcast(ctx, broadcaster, match.params.id, () => ({
        status: 200,
        body: stories.updateStory(ctx.db, match.params.id, {
          title: body.title as string | undefined,
          description: body.description as string | undefined,
          acceptanceCriteria: Array.isArray(body.acceptanceCriteria) ? (body.acceptanceCriteria as string[]) : undefined,
          priority: body.priority as string | null | undefined,
          assignee: body.assignee as Record<string, unknown> | null | undefined,
          expectedRevision: body.expectedRevision as number | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
        }),
      })),
    );
  });

  router.post('/v1/stories/:id/transition', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `stories.transition:${match.params.id}` }, ctx.body, () =>
      withBroadcast(ctx, broadcaster, match.params.id, () => ({
        status: 200,
        body: stories.transitionStory(ctx.db, match.params.id, {
          toStatus: requireString(body, 'toStatus') as StoryStatus,
          expectedRevision: body.expectedRevision as number | undefined,
          reason: body.reason as string | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
        }),
      })),
    );
  });

  router.post('/v1/stories/:id/archive', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `stories.archive:${match.params.id}` }, ctx.body, () =>
      withBroadcast(ctx, broadcaster, match.params.id, () => ({
        status: 200,
        body: stories.archiveStory(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId, idempotencyKey: key }),
      })),
    );
  });

  router.post('/v1/stories/:id/comments', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `stories.comment:${match.params.id}` }, ctx.body, () =>
      withBroadcast(ctx, broadcaster, match.params.id, () => ({
        status: 201,
        body: stories.addComment(ctx.db, match.params.id, {
          author: ctx.actor,
          body: requireString(body, 'body'),
          clientId: ctx.clientId,
          idempotencyKey: key,
        }),
      })),
    );
  });

  router.post('/v1/stories/:id/dependencies', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `stories.dependency:${match.params.id}` }, ctx.body, () =>
      withBroadcast(ctx, broadcaster, match.params.id, () => ({
        status: 201,
        body: dependencies.addDependency(ctx.db, {
          storyId: match.params.id,
          dependsOnStoryId: requireString(body, 'dependsOnStoryId'),
          dependencyType: requireString(body, 'dependencyType') as DependencyType,
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
        }),
      })),
    );
  });

  // --- Board & events ---
  router.get('/v1/board/snapshot', (ctx) => {
    const projectId = ctx.query.get('projectId') ?? undefined;
    // includeArchived: true — clients (e.g. LocalBoardPanel) do their own Active/History split
    // client-side via each story's archivedAt; excluding archived stories here made the History
    // view permanently empty regardless of what the client asked for.
    const snapshot: BoardSnapshot = {
      latestSequence: latestSequence(ctx.db),
      projects: projects.listProjects(ctx.db, { limit: MAX_LIST_LIMIT }),
      stories: stories.listStories(ctx.db, { projectId, includeArchived: true, limit: MAX_LIST_LIMIT }),
      serverTimeIso: new Date().toISOString(),
    };
    return { status: 200, body: snapshot };
  });

  router.get('/v1/events', (ctx) => {
    const after = optionalNumber(ctx.query, 'after') ?? 0;
    const limit = Math.min(optionalNumber(ctx.query, 'limit') ?? 200, MAX_LIST_LIMIT);
    return { status: 200, body: { events: listEventsAfter(ctx.db, after, limit) } };
  });

  // --- M37: Core-owned engineering-company lifecycle ---
  router.post('/v1/engineering/product-requests', (ctx) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'engineering.product-request.create' }, ctx.body, () => ({
      status: 201,
      body: engineeringOrganization.createProductRequest(ctx.db, {
        projectId: requireString(body, 'projectId'), repositoryId: body.repositoryId as string | null | undefined,
        title: requireString(body, 'title'), goal: requireString(body, 'goal'),
        acceptanceCriteria: Array.isArray(body.acceptanceCriteria) ? body.acceptanceCriteria as string[] : [],
        definitionOfReady: Array.isArray(body.definitionOfReady) ? body.definitionOfReady as string[] : [],
        definitionOfDone: Array.isArray(body.definitionOfDone) ? body.definitionOfDone as string[] : [],
        dependencies: Array.isArray(body.dependencies) ? body.dependencies as string[] : [], estimatedPoints: requireNumber(body, 'estimatedPoints'), actor: ctx.actor, clientId: ctx.clientId,
      }),
    }));
  });
  router.post('/v1/engineering/product-requests/:id/approve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.product-request.approve:${match.params.id}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.approveProductRequest(ctx.db, match.params.id, ctx.actor, ctx.clientId) }));
  });
  router.post('/v1/engineering/sprints', (ctx) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'engineering.sprint.plan' }, ctx.body, () => ({ status: 201, body: engineeringOrganization.planSprint(ctx.db, { projectId: requireString(body, 'projectId'), repositoryId: body.repositoryId as string | null | undefined, name: requireString(body, 'name'), goal: requireString(body, 'goal'), capacityPoints: requireNumber(body, 'capacityPoints'), wipLimit: requireNumber(body, 'wipLimit'), storyIds: Array.isArray(body.storyIds) ? body.storyIds as string[] : [] }) }));
  });
  router.post('/v1/engineering/sprints/:id/start', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.sprint.start:${match.params.id}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.startSprint(ctx.db, match.params.id) }));
  });
  router.post('/v1/engineering/sprints/:id/dispatch', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.sprint.dispatch:${match.params.id}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.dispatchNext(ctx.db, { sprintId: match.params.id, workerIds: Array.isArray(body.workerIds) ? body.workerIds as string[] : [], leaseMs: requireNumber(body, 'leaseMs'), workspaceRoot: requireString(body, 'workspaceRoot'), selectedProvider: requireString(body, 'selectedProvider'), selectedModel: requireString(body, 'selectedModel'), actor: ctx.actor, clientId: ctx.clientId }) }));
  });
  router.post('/v1/engineering/ci/failure', (ctx) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'engineering.ci.failure' }, ctx.body, () => ({ status: 201, body: engineeringOrganization.ingestCiFailure(ctx.db, { storyId: requireString(body, 'storyId'), sourceAttemptId: requireString(body, 'sourceAttemptId'), pullRequestUrl: requireString(body, 'pullRequestUrl'), headSha: requireString(body, 'headSha'), runId: requireString(body, 'runId'), failedChecks: Array.isArray(body.failedChecks) ? body.failedChecks as string[] : [], errorSummary: requireString(body, 'errorSummary'), actor: ctx.actor, clientId: ctx.clientId }) }));
  });
  router.post('/v1/engineering/ci/:runId/repair', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.ci.repair:${match.params.runId}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.recordRepairEvidence(ctx.db, { failureRunId: match.params.runId, repairAttemptId: requireString(body, 'repairAttemptId'), replacementRunId: requireString(body, 'replacementRunId'), replacementHeadSha: requireString(body, 'replacementHeadSha'), regressionTests: Array.isArray(body.regressionTests) ? body.regressionTests as string[] : [], reviewed: body.reviewed === true }) }));
  });
  router.post('/v1/engineering/ci/:runId/replacement', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.ci.replacement:${match.params.runId}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.observeReplacementCi(ctx.db, match.params.runId, requireString(body, 'replacementRunId'), requireString(body, 'headSha'), requireString(body, 'conclusion') as never) }));
  });
  router.post('/v1/engineering/ci/:runId/human-merge', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.ci.human-merge:${match.params.runId}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.recordHumanMerge(ctx.db, { failureRunId: match.params.runId, mergedBy: requireString(body, 'mergedBy'), mergedAt: requireString(body, 'mergedAt') }) }));
  });
  router.post('/v1/engineering/sprints/:id/close', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `engineering.sprint.close:${match.params.id}` }, ctx.body, () => ({ status: 200, body: engineeringOrganization.closeSprint(ctx.db, match.params.id) }));
  });
  router.get('/v1/engineering/snapshot', (ctx) => ({ status: 200, body: engineeringOrganization.organizationSnapshot(ctx.db, requireString({ projectId: ctx.query.get('projectId') }, 'projectId')) }));

  // --- Client registration ---
  router.post('/v1/clients/register', (ctx) => {
    const body = asRecord(ctx.body);
    return {
      status: 200,
      body: registerClientDevice(ctx.db, {
        id: ctx.clientId,
        clientType: requireString(body, 'clientType') as 'vscode' | 'desktop' | 'ios' | 'headless',
        clientVersion: requireString(body, 'clientVersion'),
        deviceLabel: (body.deviceLabel as string) ?? null,
      }),
    };
  });

  // --- M35 correction: one workspace-scoped conversation ledger ---
  router.get('/v1/workspace-conversation-ledger', (ctx) => ({
    status: 200,
    body: conversationLedger.getWorkspaceConversationLedger(
      ctx.db,
      String(ctx.query.get('workspaceIdentity') ?? ''),
    ),
  }));

  router.post('/v1/workspace-conversation-ledger/bind', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'workspace-conversation-ledger.bind' }, ctx.body, () => ({
      status: 200,
      body: conversationLedger.bindWorkspaceConversation(ctx.db, {
        workspaceIdentity: requireString(body, 'workspaceIdentity'),
        localConversationId: requireString(body, 'localConversationId'),
        conversationId: requireString(body, 'conversationId'),
        title: (body.title as string) ?? null,
        makeCurrent: body.makeCurrent !== false,
        migrationMetadata: (body.migrationMetadata as Record<string, unknown>) ?? {},
      }),
    }));
  });

  router.post('/v1/workspace-conversation-ledger/select', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'workspace-conversation-ledger.select' }, ctx.body, () => ({
      status: 200,
      body: conversationLedger.selectWorkspaceConversation(
        ctx.db,
        requireString(body, 'workspaceIdentity'),
        requireString(body, 'localConversationId'),
      ),
    }));
  });

  router.post('/v1/workspace-conversation-ledger/archive', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'workspace-conversation-ledger.archive' }, ctx.body, () => ({
      status: 200,
      body: conversationLedger.archiveWorkspaceConversation(ctx.db, {
        workspaceIdentity: requireString(body, 'workspaceIdentity'),
        localConversationId: requireString(body, 'localConversationId'),
        actor: ctx.actor,
        clientId: ctx.clientId,
      }),
    }));
  });

  // --- M32: Conversations (now containers for all three visible modes) ---
  router.get('/v1/conversations', (ctx) => {
    const mode = (ctx.query.get('mode') as ConversationMode | null) ?? undefined;
    const includeArchived = ctx.query.get('includeArchived') === 'true';
    return { status: 200, body: { conversations: workbench.listConversationRail(ctx.db, { mode, includeArchived }) } };
  });

  router.post('/v1/conversations', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'conversations.create' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: conversations.createConversation(ctx.db, {
          mode: requireString(body, 'mode') as ConversationMode,
          projectId: (body.projectId as string) ?? null,
          repositoryId: (body.repositoryId as string) ?? null,
          title: (body.title as string) ?? null,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // M36 workbench reads are intentionally registered before `:id` routes so
  // the fixed `search` segment can never be mistaken for a conversation id.
  router.get('/v1/conversations/search', (ctx) => ({
    status: 200,
    body: { results: workbench.searchConversations(ctx.db, String(ctx.query.get('query') ?? ''), optionalNumber(ctx.query, 'limit') ?? undefined) },
  }));

  router.get('/v1/conversations/:id', (ctx, match) => ({ status: 200, body: conversations.getConversation(ctx.db, match.params.id) }));

  router.post('/v1/conversations/:id/archive', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.archive:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: conversations.archiveConversation(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  // Jarvis Conversations rail Checkpoint 1: archive must be recoverable.
  router.post('/v1/conversations/:id/unarchive', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.unarchive:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: conversations.unarchiveConversation(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  router.post('/v1/conversations/:id/rename', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.rename:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: conversations.renameConversation(ctx.db, match.params.id, { title: requireString(body, 'title'), actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  router.post('/v1/conversations/:id/pin', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.pin:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: conversations.pinConversation(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  router.post('/v1/conversations/:id/unpin', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.unpin:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: conversations.unpinConversation(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  // Whether Pandesh is waiting to hear how the person is (careTurn.ts): a message in such a chat never waits behind a running task.
  router.get('/v1/conversations/:id/care', (ctx, match) => ({ status: 200, body: { open: careStateOf(ctx.db, match.params.id).open } }));

  router.get('/v1/conversations/:id/messages', (ctx, match) => {
    const limit = optionalNumber(ctx.query, 'limit');
    const afterSeq = optionalNumber(ctx.query, 'afterSeq');
    return {
      status: 200,
      body: { messages: conversations.listMessages(ctx.db, match.params.id, { limit, afterSeq, statusApart: ctx.query.get('status') === 'apart' }) },
    };
  });

  router.post('/v1/conversations/:id/messages', (ctx, match) => {
    const body = asRecord(ctx.body);
    const role = requireString(body, 'role') as MessageRole;
    const content = requireString(body, 'content');
    const modelInvocationId = typeof body.modelInvocationId === 'string' ? body.modelInvocationId : null;
    // The origin check for modelInvocationId is in conversations.appendMessage (client-originated calls carry clientId).
    return withRuntimeBroadcast(ctx, broadcaster, () => ({
      status: 201,
      body: conversations.appendMessage(ctx.db, match.params.id, {
        role,
        content,
        modelInvocationId,
        actor: ctx.actor,
        clientId: ctx.clientId,
      }),
    }));
  });

  // --- M36: durable attachments (first vertical slice) ---
  router.get('/v1/conversations/:id/attachments', (ctx, match) => ({
    status: 200,
    body: { attachments: attachments.listAttachmentsForConversation(ctx.db, match.params.id) },
  }));

  router.post('/v1/conversations/:id/attachments', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attachments.create:${match.params.id}` }, ctx.body, () => ({
      status: 201,
      body: attachments.createPendingAttachment(ctx.db, {
        conversationId: match.params.id,
        originalName: requireString(body, 'originalName'),
        declaredMimeType: requireString(body, 'declaredMimeType'),
        kind: requireString(body, 'kind') as 'text' | 'image',
        byteSize: requireNumber(body, 'byteSize'),
        actor: ctx.actor,
        clientId: ctx.clientId,
      }),
    }));
  });

  router.get('/v1/attachments/:id', (ctx, match) => ({ status: 200, body: attachments.getAttachment(ctx.db, match.params.id) }));

  // Shared artifact subsystem. Registration is authenticated and host-only in
  // Desktop: no renderer IPC exposes arbitrary paths. Core verifies bytes and
  // persists their digest before returning a ready record.
  router.get('/v1/artifacts', (ctx) => ({
    status: 200,
    body: { artifacts: artifacts.listArtifacts(ctx.db, (ctx.query.get('conversationId') as string | null) ?? undefined) },
  }));
  router.get('/v1/artifacts/:id', (ctx, match) => ({ status: 200, body: artifacts.getArtifact(ctx.db, match.params.id) }));
  router.post('/v1/artifacts', (ctx) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'artifacts.register' }, ctx.body, () => ({
      status: 201,
      body: artifacts.registerArtifact(ctx.db, {
        conversationId: (body.conversationId as string) ?? null,
        requestId: (body.requestId as string) ?? null,
        attemptId: (body.attemptId as string) ?? null,
        kind: requireString(body, 'kind') as import('../shared/wireTypes').ArtifactKind,
        title: requireString(body, 'title'), mimeType: requireString(body, 'mimeType'),
        absolutePath: requireString(body, 'absolutePath'), source: requireString(body, 'source'),
        metadata: (body.metadata as Record<string, unknown>) ?? {}, actor: ctx.actor, clientId: ctx.clientId,
      }),
    }));
  });

  // Restart restoration (M36): the exact attachments linked to each message in
  // this conversation, keyed by messageId — lets a client rebuild attachment
  // chips/provenance from Core records instead of retained webview state.
  router.get('/v1/conversations/:id/message-attachments', (ctx, match) => ({
    status: 200,
    body: { byMessage: attachments.listAttachmentsByMessageForConversation(ctx.db, match.params.id) },
  }));

  // M36 governed research: this is the only path that can create a research
  // request. It writes approval state only; no provider or source request is
  // possible until the matching durable envelope is explicitly approved.
  router.post('/v1/conversations/:id/research', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `research.create:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({ status: 201, body: research.createResearchSession(ctx.db, { conversationId: match.params.id, query: requireString(body, 'query'), provider: researchProviderName(), actor: ctx.actor, clientId: ctx.clientId }) })));
  });

  router.get('/v1/conversations/:id/branch', (ctx, match) => ({ status: 200, body: { branch: workbench.getConversationBranch(ctx.db, match.params.id) } }));
  router.post('/v1/conversations/:id/branch', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.branch:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({ status: 201, body: workbench.branchConversation(ctx.db, { parentConversationId: match.params.id, branchPointMessageId: requireString(body, 'branchPointMessageId'), title: (body.title as string) ?? null, actor: ctx.actor, clientId: ctx.clientId }) })),
    );
  });
  router.get('/v1/conversations/:id/alternatives', (ctx, match) => ({ status: 200, body: { alternatives: workbench.listResponseAlternatives(ctx.db, match.params.id, (ctx.query.get('userMessageId') as string | null) ?? undefined) } }));
  router.post('/v1/conversations/:id/alternatives/:alternativeId/select', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.selectAlternative:${match.params.id}:${match.params.alternativeId}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({ status: 200, body: workbench.setActiveResponseAlternative(ctx.db, { conversationId: match.params.id, alternativeId: match.params.alternativeId, actor: ctx.actor, clientId: ctx.clientId }) })),
    );
  });
  router.get('/v1/conversations/:id/export', (ctx, match) => {
    const value = workbench.exportConversation(ctx.db, match.params.id);
    return ctx.query.get('format') === 'markdown'
      ? { status: 200, body: { format: 'markdown', content: workbench.renderConversationMarkdown(value) } }
      : { status: 200, body: { format: 'json', content: value } };
  });
  router.get('/v1/conversations/:id/research', (ctx, match) => ({ status: 200, body: { research: research.listResearchForConversation(ctx.db, match.params.id) } }));

  // --- Durable Conversational Continuity V1: bounded per-conversation working state ---
  // Read is workspace-scoped and fails closed (returns null) for another
  // workspace/profile, so a restored panel can never surface a different
  // project's objective.
  router.get('/v1/conversations/:id/working-state', (ctx, match) => ({
    status: 200,
    body: {
      workingState: conversationWorkingState.getConversationWorkingState(
        ctx.db,
        match.params.id,
        String(ctx.query.get('workspaceIdentity') ?? ''),
      ),
    },
  }));

  router.post('/v1/conversations/:id/working-state', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'conversations.working-state.save' }, ctx.body, () => ({
      status: 200,
      body: {
        workingState: conversationWorkingState.saveConversationWorkingState(ctx.db, match.params.id, {
          workspaceIdentity: requireString(body, 'workspaceIdentity'),
          startNewObjective: body.startNewObjective === true,
          currentObjective: requireString(body, 'currentObjective'),
          latestUserIntent: requireString(body, 'latestUserIntent'),
          latestExecutionPolicy: (body.latestExecutionPolicy as never) ?? null,
          relevantFiles: (body.relevantFiles as never) ?? [],
          relevantSymbols: (body.relevantSymbols as never) ?? [],
          userConstraints: (body.userConstraints as never) ?? [],
          latestFindingsSummary: (body.latestFindingsSummary as string) ?? null,
          pendingAction: (body.pendingAction as never) ?? null,
          latestTaskId: (body.latestTaskId as string) ?? null,
          latestProposalId: (body.latestProposalId as string) ?? null,
          latestValidationSummary: (body.latestValidationSummary as string) ?? null,
          pendingNewObjective: body.pendingNewObjective === true,
          awaitingObjectiveClarification: body.awaitingObjectiveClarification === true,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      },
    }));
  });

  router.delete('/v1/conversations/:id/working-state', (ctx, match) => {
    const workspaceIdentity = String(ctx.query.get('workspaceIdentity') ?? '');
    conversationWorkingState.clearConversationWorkingState(ctx.db, match.params.id, workspaceIdentity);
    return { status: 200, body: { cleared: true } };
  });

  router.get('/v1/research/:id', (ctx, match) => ({ status: 200, body: { session: research.getResearchSession(ctx.db, match.params.id), sources: research.listResearchSources(ctx.db, match.params.id) } }));
  router.post('/v1/research/:id/resolve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `research.resolve:${match.params.id}` }, ctx.body, () => withRuntimeBroadcast(ctx, broadcaster, () => {
      const session = research.resolveResearchApproval(ctx.db, match.params.id, { approvalId: requireString(body, 'approvalId'), requestedActionDigest: requireString(body, 'requestedActionDigest'), resolution: requireString(body, 'resolution') as 'approved' | 'rejected', actor: ctx.actor, clientId: ctx.clientId });
      if (session.state === 'running') researchRunner?.execute(session.id);
      return { status: 200, body: session };
    }));
  });
  router.get('/v1/messages/:id/citations', (ctx, match) => ({ status: 200, body: { citations: research.listCitationsForMessage(ctx.db, match.params.id) } }));

  router.post('/v1/attachments/:id/delete', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attachments.delete:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: attachments.softDeleteAttachment(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
    }));
  });

  // (A second, unreachable registration of POST /v1/conversations/:id/messages used to sit here and passed modelInvocationId
  // through unchecked; removed. The ownership check now lives in conversations.appendMessage, so no route can skip it.)

  // --- M32: Auto-mode routing (server-owned, deterministic, current-request-only) ---
  router.post('/v1/routing/classify', (ctx) => {
    const body = asRecord(ctx.body);
    const hasWorkspace = body.hasWorkspace === undefined ? true : Boolean(body.hasWorkspace);
    const gitCapable = body.gitCapable === undefined ? true : Boolean(body.gitCapable);
    const decision = classifyRequest(requireString(body, 'currentMessage'), { hasWorkspace, gitCapable });
    const contextPolicy = buildContextPolicy(decision.resolvedMode, {
      hasConversation: Boolean(body.conversationId),
      hasRepository: hasWorkspace,
      hasStory: Boolean(body.storyId),
    });
    return { status: 200, body: { ...decision, contextPolicy } };
  });

  // --- M32: Immutable request envelopes ---
  router.post('/v1/requests', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'requests.create' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: requests.createRequest(ctx.db, {
          clientId: ctx.clientId,
          currentMessage: requireString(body, 'currentMessage'),
          requestedMode: requireString(body, 'requestedMode') as RequestedMode,
          resolvedMode: requireString(body, 'resolvedMode') as ResolvedMode,
          routeReason: requireString(body, 'routeReason'),
          conversationId: (body.conversationId as string) ?? null,
          storyId: (body.storyId as string) ?? null,
          projectId: (body.projectId as string) ?? null,
          repositoryId: (body.repositoryId as string) ?? null,
          repositoryLocationId: (body.repositoryLocationId as string) ?? null,
          requestedProvider: (body.requestedProvider as string) ?? null,
          requestedModel: (body.requestedModel as string) ?? null,
          toolPermissionPolicy: (body.toolPermissionPolicy as Record<string, unknown>) ?? {},
          contextPolicy: (body.contextPolicy as requests.CreateRequestInput['contextPolicy']) ?? {
            includeConversationHistory: false,
            includeProjectContext: false,
            includeRepositoryContext: false,
            includeGlobalStoryContext: false,
          },
          correlationId: (body.correlationId as string) ?? key,
          idempotencyKey: key,
        }),
      })),
    );
  });

  router.get('/v1/requests/:id', (ctx, match) => ({ status: 200, body: requests.getRequest(ctx.db, match.params.id) }));

  // --- M32 correction (audit F1/F5): one atomic submission path. Replaces the
  // classify-then-create-request-then-create-attempt three-round-trip pattern
  // above with a single transaction that owns routing, request creation, and
  // first-attempt creation together — no producer can create a request with a
  // client-invented resolvedMode, and no request can exist without an attempt.
  router.post('/v1/submit', async (ctx) => {
    const key = requireIdempotencyKey(ctx);
    // Stop everything means nothing new starts: before this, a request sent while stopped became a running attempt that called the
    // model and reached an approval card (scratch S59, 2026-12-08). Refused here for every client; the desktop holds it in its queue.
    if (isEverythingStopped(ctx.db)) {
      throw new CoreError('conflict', 'Everything is stopped (Stop everything is on). Nothing was started. Resume, then send it again.');
    }
    const body = asRecord(ctx.body);
    if (body.autoSelectModel === true && (
      body.modelSelection !== undefined
      || body.requestedProvider !== undefined
      || body.requestedModel !== undefined
    )) {
      throw new CoreError('invalid_request', 'autoSelectModel cannot be combined with explicit provider or model selection');
    }
    // The model the person set as their default answers here too. "Auto" is what they pick when they want Pandesh to choose; a client that
    // merely sends no model must not bring another one, loaded beside the first on the same card (2026-12-23: both held 22 GB, the PC crawled).
    const setByPerson = body.autoSelectModel === true && !body.modelSelection
      ? modelSelectionFor(ctx.db, { broadcaster, dataDir: bridge?.dataDir ?? null }).effectiveRef({ conversationId: (body.conversationId as string) ?? null }) : null;
    const wantsAutoRouting = body.autoSelectModel === true && !body.modelSelection && !setByPerson;
    // A duplicate/retried submit with an already-terminal idempotency key
    // replays its cached response inside withIdempotency without touching
    // routing at all — skip the live catalog round-trip so a retry of a
    // completed submission is not made to wait on Ollama's reachability.
    const isDuplicateSubmit = wantsAutoRouting
      && lookupIdempotencyResult(ctx.db, { key, clientId: ctx.clientId, routeId: 'submit' }) !== undefined;
    const installedModelsCatalog = wantsAutoRouting && !isDuplicateSubmit
      ? await withContextWindows(await fetchOllamaCatalog(), autoRoutingCandidateModels())
      : undefined;
    // Build 242: measured routing inputs for an Auto turn (task signals + the GPU view, bounded at 1.5 s). Never for an explicit pick.
    const measuredRouting = installedModelsCatalog
      ? await measuredRoutingInputFor({
        db: ctx.db,
        text: String(body.currentMessage ?? ''),
        hasWorkspace: body.hasWorkspace === undefined ? true : Boolean(body.hasWorkspace),
        attachmentIds: Array.isArray(body.attachmentIds) ? (body.attachmentIds as string[]) : undefined,
        memorySave: isMemorySaveIntent(String(body.currentMessage ?? '')),
        candidates: autoRoutingCandidateModels(),
      })
      : undefined;
    // Build 252: other engines' qualified models (asked only when the capability table has engine evidence; 0.8 s bound).
    const engineRouting = measuredRouting && inferenceCoordinator
      ? await engineRoutingInputFor({ engine: (id) => inferenceCoordinator.engine(id) }).catch(() => undefined)
      : undefined;
    // Build 262: what Ollama holds now (bounded at 400 ms), so small talk answers on a loaded model instead of a swap.
    // Not under tests: the real Ollama's loaded models would make routing depend on this PC's state.
    const loadedNow = installedModelsCatalog && !process.env.VITEST
      ? await residentModels({ signal: AbortSignal.timeout(400) }).catch(() => undefined)
      : undefined;
    const residentNow = loadedNow ? new Set(loadedNow.keys()) : undefined;
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'submit' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const hasWorkspace = body.hasWorkspace === undefined ? true : Boolean(body.hasWorkspace);
        const gitCapable = body.gitCapable === undefined ? true : Boolean(body.gitCapable);
        const selection = body.modelSelection as ModelSelectionEvidence | undefined;
        const defaults = executor?.contextDefaults();
        // Phase 2b: an optional specialist agent; its effective scope is frozen with the request, atomically.
        const agentId = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : null;
        // The model selection service's answer (task > conversation > default) applies only when the request names no model
        // itself: an explicit per-request model, a selection record or Auto routing is never overridden.
        const serviceModel = !selection && body.requestedModel == null && !wantsAutoRouting && (body.autoSelectModel !== true || setByPerson)
          ? modelSelectionFor(ctx.db, { broadcaster, dataDir: bridge?.dataDir ?? null }).effectiveRef({ conversationId: (body.conversationId as string) ?? null })
          : null;
        const result = ctx.db.transaction(() => { const submitted = submitRequest(ctx.db, {
          clientId: ctx.clientId,
          currentMessage: requireString(body, 'currentMessage'),
          requestedMode: requireString(body, 'requestedMode') as RequestedMode,
          conversationId: (body.conversationId as string) ?? null,
          storyId: (body.storyId as string) ?? null,
          projectId: (body.projectId as string) ?? null,
          repositoryId: (body.repositoryId as string) ?? null,
          repositoryLocationId: (body.repositoryLocationId as string) ?? null,
          requestedProvider: (body.requestedProvider as string) ?? null,
          requestedModel: (body.requestedModel as string) ?? serviceModel,
          workspaceRoot: (body.workspaceRoot as string) ?? null,
          selectedProvider: wantsAutoRouting ? null : selection?.selectedProvider ?? (body.requestedProvider as string) ?? defaults?.selectedProvider,
          selectedModel: wantsAutoRouting ? null : selection?.selectedModel ?? (body.requestedModel as string) ?? serviceModel ?? defaults?.selectedModel,
          modelSelection: selection,
          installedModelsCatalog,
          ...(measuredRouting ? { measuredRouting } : {}),
          ...(engineRouting ? { engineRouting } : {}),
          ...(residentNow ? { residentModels: residentNow } : {}),
          contextWindowOverrideTokens: typeof body.contextWindowOverrideTokens === 'number' ? body.contextWindowOverrideTokens : undefined,
          repositoryContext: body.repositoryContext as RepositoryContextPackage | undefined,
          effectiveAllowedTools: Array.isArray((body.toolPermissionPolicy as { allowedTools?: unknown } | undefined)?.allowedTools)
            ? ((body.toolPermissionPolicy as { allowedTools: string[] }).allowedTools)
            : defaults?.allowedTools,
          toolPermissionPolicy: (body.toolPermissionPolicy as Record<string, unknown>) ?? {},
          capability: { hasWorkspace, gitCapable },
          correlationId: (body.correlationId as string) ?? key,
          idempotencyKey: key,
          attachmentIds: Array.isArray(body.attachmentIds) ? (body.attachmentIds as string[]) : undefined,
          inputModality: parseInputModality(body.inputModality),
          replyPersona: parseReplyPersona(body.replyPersona),
          uiSurface: parseUiSurface(body.uiSurface),
          clientOrigin: body.clientOrigin === 'mobile' ? 'mobile' : undefined,
          personOrigin: isTrustedHostCaller(ctx),
        });
        if (agentId && !submitted.duplicateOfActiveAttempt && !agentScopeForAttempt(ctx.db, submitted.attempt.id)) {
          assignAgentRun(ctx.db, { requestId: submitted.request.id, agentId, conversationRoot: (body.workspaceRoot as string) ?? null });
        }
        return submitted; });
        return { status: 201, body: result };
      }),
    );
  });

  // A regeneration is a new Core attempt over the original user turn.  It
  // deliberately does not append a second user message and does not create a
  // research session; it reuses the durable prior context/evidence only.
  router.post('/v1/conversations/:id/regenerate', (ctx, match) => {
    const key = requireIdempotencyKey(ctx); const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `conversations.regenerate:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const originalId = requireString(body, 'assistantMessageId');
        const history = conversations.listMessages(ctx.db, match.params.id, { limit: 2000 });
        const assistantIndex = history.findIndex(message => message.id === originalId && message.role === 'assistant');
        if (assistantIndex < 0) throw new CoreError('not_found', 'assistant response is not available in this conversation');
        const user = [...history.slice(0, assistantIndex)].reverse().find(message => message.role === 'user');
        if (!user) throw new CoreError('invalid_transition', 'assistant response has no preceding user turn to regenerate');
        const modelRow = ctx.db.get<{ selectedProvider: string; selectedModel: string; modelSelection: string | null; repositoryContext: string | null }>(
          `SELECT ac.selectedProvider, ac.selectedModel, ac.modelSelection, ac.repositoryContext FROM conversation_messages m
           JOIN model_invocations mi ON mi.id = m.modelInvocationId JOIN attempt_contexts ac ON ac.attemptId = mi.attemptId WHERE m.id = ?`, [originalId],
        );
        const defaults = executor?.contextDefaults();
        const selection = modelRow?.modelSelection ? JSON.parse(modelRow.modelSelection) as ModelSelectionEvidence : undefined;
        const result = submitRequest(ctx.db, {
          clientId: ctx.clientId, currentMessage: user.content, requestedMode: 'baat_kar', conversationId: match.params.id,
          requestedProvider: modelRow?.selectedProvider ?? defaults?.selectedProvider ?? null,
          requestedModel: modelRow?.selectedModel ?? defaults?.selectedModel ?? null,
          selectedProvider: modelRow?.selectedProvider ?? defaults?.selectedProvider ?? null,
          selectedModel: modelRow?.selectedModel ?? defaults?.selectedModel ?? null,
          modelSelection: selection,
          repositoryContext: modelRow?.repositoryContext ? JSON.parse(modelRow.repositoryContext) as RepositoryContextPackage : undefined,
          effectiveAllowedTools: [], toolPermissionPolicy: {}, capability: { hasWorkspace: Boolean(modelRow?.repositoryContext), gitCapable: false },
          correlationId: key, idempotencyKey: key, reuseUserMessageId: user.id, regenerateAssistantMessageId: originalId,
        });
        if (!executor) throw new CoreError('internal_error', 'no runtime executor is configured on this Core');
        void executor.execute(result.attempt.id).catch(() => { /* terminal failure is durably recorded */ });
        return { status: 201, body: result };
      }),
    );
  });

  // --- M32: Execution attempts ---
  router.post('/v1/attempts', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'attempts.create' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: attempts.createAttempt(ctx.db, {
          requestId: requireString(body, 'requestId'),
          kind: requireString(body, 'kind') as AttemptKind,
          actor: ctx.actor,
          clientId: ctx.clientId,
          context: {
            workspaceRoot: (body.workspaceRoot as string) ?? (requireString(body, 'kind') === 'saath_kar' ? executor?.contextDefaults().workspaceRoot : null),
            selectedProvider: executor?.contextDefaults().selectedProvider,
            selectedModel: executor?.contextDefaults().selectedModel,
            allowedTools: requireString(body, 'kind') === 'saath_kar' ? executor?.contextDefaults().allowedTools : [],
          },
        }),
      })),
    );
  });

  // Tasks screen: durable attempts with model, worker, current activity and last event.
  // Heavy synchronous projection that the desktop requests many times while its window loads (Build 182 stalled Core
  // for minutes on it): reused only while no event was recorded and for at most 2 s (runtime/readCache.ts).
  const overviewCache = createReadCache(2_000);
  router.get('/v1/tasks/overview', (ctx) => {
    const limit = optionalNumber(ctx.query, 'limit') ?? 20;
    return { status: 200, body: { tasks: overviewCache.get(`overview:${limit}`, String(latestSequence(ctx.db)), () => listTaskOverview(ctx.db, limit)) } };
  });

  router.get('/v1/attempts', (ctx) => {
    const requestId = ctx.query.get('requestId') ?? undefined;
    const status = (ctx.query.get('status') as AttemptStatus | null) ?? undefined;
    const activeOnly = ctx.query.get('activeOnly') === 'true';
    const limit = optionalNumber(ctx.query, 'limit');
    const offset = optionalNumber(ctx.query, 'offset');
    return { status: 200, body: { attempts: attempts.listAttempts(ctx.db, { requestId, status, activeOnly, limit, offset }) } };
  });

  // `resultStatus` is the work's result (completed | partial | blocked | failed | cancelled | interrupted | running), derived from
  // what Core recorded; `status` stays the attempt's lifecycle state. Consumers that show "did it work" read resultStatus.
  router.get('/v1/attempts/:id', (ctx, match) => {
    const attempt = attempts.getAttempt(ctx.db, match.params.id);
    const result = deriveResultStatus(ctx.db, match.params.id);
    // Verified completion: Core's judged outcome (answered · verified · executed_unverified · partial · blocked · failed ·
    // unknown), a separate dimension from the lifecycle and from resultStatus. Present only when one was recorded.
    const outcome = judgedOutcomeOf(ctx.db, match.params.id);
    // Directive P2: the job receipt (four dimensions + evidence), present once the turn recorded one.
    const receipt = getTurnReceipt(ctx.db, match.params.id);
    return { status: 200, body: { ...attempt, resultStatus: result.status, resultReason: result.reason, ...(outcome ? { outcome } : {}), ...(receipt ? { receipt: withUndoOffers(receipt) } : {}) } };
  });
  router.get('/v1/attempts/:id/receipt', (ctx, match) => {
    attempts.getAttempt(ctx.db, match.params.id); // 404 for an unknown attempt
    const receipt = getTurnReceipt(ctx.db, match.params.id);
    return receipt ? { status: 200, body: withUndoOffers(receipt) } : { status: 404, body: { error: 'no_receipt', message: 'this attempt has no receipt yet' } };
  });
  // P7: re-read the files the turn recorded (host only; idempotent) and fold the answers into correctness.
  router.post('/v1/attempts/:id/receipt/recheck', (ctx, match) => {
    if (!isTrustedHostCaller(ctx)) throw new CoreError('forbidden', 'only the Pandesh app can re-run a receipt check');
    attempts.getAttempt(ctx.db, match.params.id);
    const r = recheckReceipt(ctx.db, match.params.id);
    return r ? { status: 200, body: { ...withUndoOffers(r.receipt), changed: r.changed, checked: r.checked } } : { status: 404, body: { error: 'no_receipt', message: 'this attempt has no receipt yet' } };
  });
  // Undo beside a file of the result: the person's own click (host only). Exactly that file of that turn, and only while it is as the turn left it.
  router.post('/v1/attempts/:id/receipt/undo', (ctx, match) => {
    if (!isTrustedHostCaller(ctx)) throw new CoreError('forbidden', 'only the Pandesh app can undo a change from a receipt');
    const attempt = attempts.getAttempt(ctx.db, match.params.id);
    const undoId = (ctx.body as { undoId?: unknown } | undefined)?.undoId;
    if (typeof undoId !== 'string' || !undoId) throw new CoreError('invalid_request', 'undoId is required');
    const r = undoTurnFile(match.params.id, undoId);
    recordRuntimeEvent(ctx.db, { domain: 'attempt', entityId: match.params.id, eventType: 'file_change_undo', actor: 'person', metadata: { ok: r.ok, already: r.already === true, path: r.path, how: r.how ?? null, from: 'receipt' } });
    return { status: 200, body: { ok: r.ok, message: undoInWords(r, isGerman(ctx.db.get<{ m: string | null }>('SELECT currentMessage AS m FROM requests WHERE id = ?', [attempt.requestId])?.m ?? '') ? 'de' : 'en') } };
  });
  // P7: the one sanitized report (Copy and Export), and the Core-written follow-up for unfinished work.
  router.get('/v1/attempts/:id/receipt/report', (ctx, match) => {
    if (!isTrustedHostCaller(ctx)) throw new CoreError('forbidden', 'only the Pandesh app can read a receipt report');
    attempts.getAttempt(ctx.db, match.params.id);
    const receipt = getTurnReceipt(ctx.db, match.params.id);
    if (!receipt) return { status: 404, body: { error: 'no_receipt', message: 'this attempt has no receipt yet' } };
    const eligible = retryEligible(receipt.state);
    return { status: 200, body: { state: receipt.state, markdown: receiptReport(receipt, { home: osModule.homedir() }), retry: { eligible, ...(eligible ? { summary: retrySummary(receipt) } : {}) } } };
  });
  // P7: the receipts a chat shows under its replies (every turn that is not a plain answer).
  router.get('/v1/conversations/:id/receipts', (ctx, match) => {
    const rows = ctx.db.all<{ attemptId: string }>('SELECT attemptId FROM attempt_receipts WHERE conversationId = ? AND state <> ? ORDER BY judgedAt DESC LIMIT 200', [match.params.id, 'ANSWERED']);
    const receipts = rows.map((r) => getTurnReceipt(ctx.db, r.attemptId)).filter((r): r is NonNullable<typeof r> => r !== null && showsReceipt(r.state)).map(withUndoOffers);
    return { status: 200, body: { receipts } };
  });
  router.get('/v1/attempts/:id/context', (ctx, match) => ({ status: 200, body: getAttemptContext(ctx.db, match.params.id) }));

  // --- M32 Priority 1: Core-owned execution ---
  // Kicks off in-process execution of an attempt (model call runs inside the
  // Core, not the Extension Host). Fire-and-forget: returns 202 immediately;
  // progress is observed via the runtime_event / runtime_token WS channel and
  // attempt polling. Because the Core is a separate process, execution survives
  // the Extension Host/webview going away.
  router.post('/v1/attempts/:id/execute', (ctx, match) => {
    console.log(`[karkedikha-core ${new Date().toISOString()}] attemptId=${match.params.id} stage=execute_received`);
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.execute:${match.params.id}` }, ctx.body, () => {
      const attempt = attempts.getAttempt(ctx.db, match.params.id);
      if (!executor) {
        throw new CoreError('internal_error', 'no runtime executor is configured on this Core');
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      const workingDirectory = typeof body.workingDirectory === 'string' ? body.workingDirectory : undefined;
      executor.validateAttemptContext(match.params.id, { workingDirectory });
      // Do not await — execution runs in-process independently of this request.
      void executor.execute(match.params.id, { workingDirectory }).catch((err) => { console.error('[karkedikha-core EXECUTION FAILED]', err); });
      return { status: 202, body: { status: 'accepted', attemptId: attempt.id } };
    });
  });

  // --- M32: Activity — inspection works with no repository, no vscode dependency ---
  router.get('/v1/attempts/:id/recovery', (ctx, match) => {
    const attempt = attempts.getAttempt(ctx.db, match.params.id);
    const attemptApprovals = approvals.listApprovalsForAttempt(ctx.db, match.params.id);
    const context = getAttemptContext(ctx.db, match.params.id);
    return {
      status: 200,
      body: {
        classification: classifyAttemptRecovery(attempt, attemptApprovals, new Date().toISOString()),
        contextIdentity: context.contextIdentity,
        contextHash: context.contextHash,
      },
    };
  });

  // --- M33: durable task-history projection (additive, strictly read-only) ---
  router.get('/v1/history/tasks', (ctx) => {
    const limit = optionalNumber(ctx.query, 'limit');
    const offset = optionalNumber(ctx.query, 'offset');
    const workspaceRoot = ctx.query.get('workspaceRoot') ?? undefined;
    return { status: 200, body: { tasks: listTaskHistory(ctx.db, { limit, offset, workspaceRoot }) } };
  });

  router.get('/v1/history/tasks/:id', (ctx, match) => ({
    status: 200,
    body: getTaskHistoryDetail(ctx.db, match.params.id),
  }));

  router.get('/v1/workspaces/attempt-rehydration', (ctx) => {
    const workspaceRoot = ctx.query.get('workspaceRoot');
    if (!workspaceRoot) throw new CoreError('invalid_request', 'workspaceRoot is required');
    return { status: 200, body: listWorkspaceAttemptRehydration(ctx.db, workspaceRoot) };
  });

  // M38: read-only capability-card display query, independent of the
  // active-only execution-rehydration route above — see
  // core/domain/capabilityActionHistory.ts. Never creates an attempt/
  // approval/idempotency row; a resolved/denied card must keep restoring
  // for display even after its attempt has gone terminal.
  router.get('/v1/workspaces/recent-capability-actions', (ctx) => {
    const workspaceRoot = ctx.query.get('workspaceRoot');
    if (!workspaceRoot) throw new CoreError('invalid_request', 'workspaceRoot is required');
    return {
      status: 200,
      body: listRecentWorkspaceCapabilityActions(ctx.db, {
        workspaceRoot,
        limit: optionalNumber(ctx.query, 'limit'),
        since: ctx.query.get('since') ?? undefined,
      }),
    };
  });

  router.post('/v1/attempts/:id/transition', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.transition:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: attempts.transitionAttempt(ctx.db, match.params.id, {
          toStatus: requireString(body, 'toStatus') as AttemptStatus,
          expectedRevision: body.expectedRevision as number | undefined,
          reason: body.reason as string | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.post('/v1/attempts/:id/fail', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.fail:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: attempts.failAttempt(ctx.db, match.params.id, {
          failureReason: requireString(body, 'failureReason'),
          expectedRevision: body.expectedRevision as number | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // Idempotent by design (not just via Idempotency-Key): repeated cancel clicks are no-ops.
  router.post('/v1/attempts/:id/cancel', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.cancel:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const reached: string[] = [];
        const result = attempts.requestCancelAttempt(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId, reached });
        // Real cancellation: abort the live in-process model call, not just the status flag — the turn's and every
        // descendant's the Stop reached (Build 237).
        executor?.cancel(match.params.id);
        for (const child of reached) executor?.cancel(child);
        return { status: 200, body: result };
      }),
    );
  });

  // Steering: an instruction the user adds while a task is working. It is recorded in the conversation like any
  // user message and handed to the live run; it never restarts the task and never creates a second one.
  router.post('/v1/attempts/:id/steer', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new CoreError('invalid_request', 'text is required');
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.steer:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const attempt = attempts.getAttempt(ctx.db, match.params.id);
        if (isTerminalAttemptStatus(attempt.status)) {
          return { status: 200, body: { accepted: false, reason: 'That task has already finished.' } };
        }
        // Stop was pressed and the run is winding down: what is written now would go into a run that nobody hears any more.
        if (attempt.cancelRequestedAt) return { status: 200, body: { accepted: false, reason: 'That task is being stopped.' } };
        const correction = body.correction === true;
        const request = requests.getRequest(ctx.db, attempt.requestId);
        // The person before the question (careTurn.ts): such a message is never fed into a running task. The caller sends it as a turn of its own.
        if (careLook(ctx.db, request.conversationId, text)) return { status: 200, body: { accepted: false, ownTurn: true, reason: 'This message gets an answer of its own.' } };
        const result = steerPiAttempt(match.params.id, text, { correction });
        if (!result.accepted) return { status: 200, body: result };
        if (correction) approvals.replaceCardsByWords(ctx.db, match.params.id, request.conversationId, { actor: ctx.actor, clientId: ctx.clientId });
        const said = request.conversationId ? conversations.appendMessage(ctx.db, request.conversationId, { role: 'user', content: text, actor: ctx.actor, clientId: ctx.clientId }) : null;
        // A correction changes what the task is for: the durable task record says so, on the same task identity.
        if (correction) {
          try {
            if (getTaskOutcome(ctx.db, match.params.id)) {
              updateTaskOutcome(ctx.db, { attemptId: match.params.id, objective: objectiveFromRequest(`${request.currentMessage} — corrected by the user: ${text}`) });
            }
          } catch { /* the correction itself was accepted; the record keeps its previous objective */ }
        }
        recordRuntimeEvent(ctx.db, {
          domain: 'attempt', entityId: match.params.id, eventType: correction ? 'attempt_corrected' : 'attempt_steered', actor: ctx.actor, clientId: ctx.clientId,
          // The words belong to the task from now on (requestChanges.ts): a later round and the checks at the end read them from here.
          metadata: { chars: text.length, ...(said ? { messageId: said.id } : { text: text.slice(0, 2_000) }), ...(correction ? { mode: result.mode ?? 'steered' } : {}) },
        });
        return { status: 200, body: { accepted: true, ...(correction ? { mode: result.mode ?? 'steered' } : {}) } };
      }),
    );
  });

  router.post('/v1/attempts/:id/confirm-cancelled', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.confirmCancelled:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: attempts.confirmAttemptCancelled(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
      })),
    );
  });

  router.post('/v1/attempts/:id/retry', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.retry:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: attempts.retryAttempt(ctx.db, {
          predecessorAttemptId: match.params.id,
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
          strategy: body.strategy as AttemptRetryStrategy | undefined,
          guidance: (body.guidance as string) ?? null,
          selectedProvider: (body.selectedProvider as string) ?? null,
          selectedModel: (body.selectedModel as string) ?? null,
          modelSelection: body.modelSelection as ModelSelectionEvidence | undefined,
        }),
      })),
    );
  });

  router.get('/v1/attempts/:id/retry-eligibility', (ctx, match) => ({
    status: 200,
    body: attemptRetryEligibility(ctx.db, match.params.id),
  }));

  // M2: resume an interrupted (or failed, not cancelled) task as a successor of the same request. The successor is told what
  // the journal says was already done, and the replay guard refuses an identical repeat of a consequential call.
  router.post('/v1/attempts/:id/resume', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.resume:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const resolution = resolveResume(ctx.db, match.params.id, ctx.actor);
        // Build 326: an attempt that was already resumed resolves to the tail of its chain. A live tail, or one that ended for
        // good, is reported as it is: no new attempt, nothing started, and never a "resumed" answer when nothing ran.
        if (resolution.outcome === 'active' && !resolution.startable) {
          return { status: 200, body: { attempt: resolution.attempt, resumedFrom: match.params.id, resumed: false, alreadyRunning: true, note: resolution.reason } };
        }
        if (resolution.outcome === 'not_resumable') {
          return { status: 200, body: { attempt: resolution.attempt, resumedFrom: match.params.id, resumed: false, alreadyRunning: false, note: resolution.reason } };
        }
        const successor = resolution.attempt;
        if (!executor) throw new CoreError('internal_error', 'no runtime executor is configured on this Core');
        void executor.execute(successor.id).catch(() => { /* terminal failure is durably recorded */ });
        return { status: 202, body: { attempt: successor, resumedFrom: match.params.id } };
      }),
    );
  });

  router.post('/v1/attempts/:id/claim', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `attempts.claim:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: attempts.claimAttempt(ctx.db, match.params.id, {
          claimOwner: requireString(body, 'claimOwner'),
          leaseMs: (body.leaseMs as number) ?? 30_000,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // --- M32 correction: Core-owned Karke Dikha lifecycle, M15 worker protocol ---
  router.post('/v1/karke-dikha/attempts/:id/claim', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.claim:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: karkeDikha.claimKarkeDikhaAttempt(ctx.db, match.params.id, {
          owner: requireString(body, 'owner'),
          leaseMs: body.leaseMs as number | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.post('/v1/karke-dikha/attempts/:id/heartbeat', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.heartbeat:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: karkeDikha.renewKarkeDikhaLease(ctx.db, match.params.id, {
        fenceToken: requireString(body, 'fenceToken'),
        owner: requireString(body, 'owner'),
        frozenContextHash: requireString(body, 'frozenContextHash'),
        leaseMs: body.leaseMs as number | undefined,
      }),
    }));
  });

  // --- Background Tasks (Nonblocking delegation) ---
  router.get('/v1/background-tasks', (ctx) => {
    const conversationId = ctx.query?.get('conversationId') || undefined;
    const status = ctx.query?.get('status') || undefined;
    const taskType = ctx.query?.get('taskType') || undefined;
    const limit = ctx.query?.get('limit') ? Number(ctx.query.get('limit')) : undefined;
    const tasks = backgroundTasks.listBackgroundTasks(ctx.db, { conversationId, status, taskType, limit });
    return { status: 200, body: { tasks } };
  });

  router.get('/v1/background-tasks/:id', (ctx, match) => {
    const task = backgroundTasks.getBackgroundTask(ctx.db, match.params.id);
    if (!task) throw new CoreError('not_found', `background task '${match.params.id}' not found`);
    return { status: 200, body: task };
  });

  router.post('/v1/background-tasks/:id/cancel', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `backgroundTasks.cancel:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const body = asRecord(ctx.body);
        const reason = typeof body.reason === 'string' ? body.reason : 'Cancelled by user';
        const cancelled = cancelBackgroundTaskWorker(ctx.db, broadcaster, match.params.id, reason);
        return { status: 200, body: cancelled };
      }),
    );
  });

  router.post('/v1/background-tasks/:id/continue', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `backgroundTasks.continue:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const result = resumeBackgroundTask(ctx.db, broadcaster, match.params.id, {
          connectorRegistry: connectors,
          cwd: process.cwd(),
        });
        return { status: 200, body: result.task };
      }),
    );
  });

  // --- Chat permission modes and standing authorizations (Core decides; clients only record the user's choice) ---
  router.get('/v1/conversations/:id/permission', (ctx, match) => ({
    status: 200,
    body: {
      mode: permissionModes.getConversationPermissionMode(ctx.db, match.params.id),
      authorizations: permissionModes.listStandingAuthorizations(ctx.db, match.params.id).map((a) => ({ ...a, active: permissionModes.isActive(a) })),
      categories: permissionModes.AUTHORIZATION_CATEGORIES,
      maxMinutes: permissionModes.MAX_AUTHORIZATION_MINUTES,
      // Build 247: remembered folder reads apply to every conversation, so every conversation lists them.
      folderGrants: permissionModes.activeFolderReadGrants(ctx.db),
      // Build 262: Auto folders and "search this PC" apply to every conversation until the person turns them off.
      autoFolders: permissionModes.activeFolderAutoGrants(ctx.db),
      readPc: permissionModes.activeReadPcGrants(ctx.db).length > 0,
      fullAccess: permissionModes.activeFullAccessGrants(ctx.db).length > 0,
    },
  }));

  router.get('/v1/permission/folders', (ctx) => ({
    status: 200,
    body: { autoFolders: permissionModes.activeFolderAutoGrants(ctx.db), readPc: permissionModes.activeReadPcGrants(ctx.db).length > 0, fullAccess: permissionModes.activeFullAccessGrants(ctx.db).length > 0, categories: permissionModes.AUTHORIZATION_CATEGORIES },
  }));

  router.post('/v1/permission/folder-auto', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'permission.folder_auto' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: permissionModes.setFolderAuto(ctx.db, { folder: requireString(body, 'folder'), on: body.on === true, actor: ctx.actor, hostVerified: isTrustedHostCaller(ctx) }),
      })),
    );
  });

  router.post('/v1/permission/read-pc', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'permission.read_pc' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: permissionModes.setReadPc(ctx.db, { on: body.on === true, actor: ctx.actor, hostVerified: isTrustedHostCaller(ctx) }),
      })),
    );
  });

  // Full Access: on is the person's own decision in the app; off is always possible.
  router.post('/v1/permission/full-access', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'permission.full_access' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: permissionModes.setFullAccess(ctx.db, { on: body.on === true, actor: ctx.actor, hostVerified: isTrustedHostCaller(ctx) }),
      })),
    );
  });

  router.post('/v1/conversations/:id/permission-mode', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `permission.mode:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: permissionModes.setConversationPermissionMode(ctx.db, match.params.id, requireString(body, 'mode') as permissionModes.PermissionMode, ctx.actor, isTrustedHostCaller(ctx)),
      })),
    );
  });

  router.post('/v1/conversations/:id/authorizations', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `permission.grant:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: permissionModes.createStandingAuthorization(ctx.db, {
          conversationId: match.params.id,
          categories: Array.isArray(body.categories) ? body.categories.map(String) : [],
          workspaceRoot: typeof body.workspaceRoot === 'string' ? body.workspaceRoot : null,
          windowTitle: typeof body.windowTitle === 'string' ? body.windowTitle : null,
          expiresInMinutes: Number(body.expiresInMinutes),
          actor: ctx.actor,
          hostVerified: isTrustedHostCaller(ctx),
        }),
      })),
    );
  });

  router.post('/v1/authorizations/:id/revoke', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `permission.revoke:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: permissionModes.revokeStandingAuthorization(ctx.db, match.params.id, ctx.actor, typeof body.reason === 'string' ? body.reason : 'revoked by the user'),
      })),
    );
  });

  // --- Wish-to-Reality: goals are read here; only a person verifies money (the model can only record a claim) ---
  router.get('/v1/wishes', (ctx) => ({ status: 200, body: { goals: wishes.listWishGoals(ctx.db) } }));

  // Business authorization: only a person records it (registration, tax status, which outward actions are allowed).
  router.get('/v1/wishes/business', (ctx) => ({ status: 200, body: { business: wishOrders.getWishBusiness(ctx.db) } }));

  router.post('/v1/wishes/business', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'wishes.business.authorize' }, ctx.body, () => ({
      status: 200, body: { business: wishOrders.authorizeWishBusiness(ctx.db, asRecord(ctx.body), ctx.actor) },
    }));
  });

  router.get('/v1/wishes/:id', (ctx, match) => ({
    status: 200,
    body: { ...wishes.wishView(ctx.db, match.params.id), orders: wishOrders.listWishOrders(ctx.db, match.params.id), statusText: renderWishStatus(ctx.db, match.params.id) },
  }));

  router.post('/v1/wishes/:id/ledger/:entryId/verify', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const resolution = body.resolution === 'verified' ? 'verified' : body.resolution === 'rejected' ? 'rejected' : null;
    if (!resolution) throw new CoreError('invalid_request', "resolution must be 'verified' or 'rejected'");
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'wishes.ledger.verify' }, ctx.body, () => {
      if (!wishes.listWishLedger(ctx.db, match.params.id).some((e) => e.id === match.params.entryId)) throw new CoreError('not_found', 'ledger entry does not belong to this goal');
      const entry = wishes.verifyWishLedgerEntry(ctx.db, match.params.entryId, resolution, ctx.actor, { paymentReference: typeof body.paymentReference === 'string' ? body.paymentReference : null });
      const purchase = wishes.prepareWishPurchase(ctx.db, entry.goalId);
      return { status: 200, body: { entry, readiness: purchase, statusText: renderWishStatus(ctx.db, entry.goalId) } };
    });
  });

  // --- Notification outbox: the host reports what the operating system really did ---
  router.get('/v1/notifications', (ctx) => ({
    status: 200,
    body: (() => {
      // An approval that was decided or expired since it was queued is never shown: retire it before the host asks.
      retireStaleApprovalNotifications(ctx.db);
      return { ...notificationOutbox.notificationReport(ctx.db), deliverable: notificationOutbox.listDeliverable(ctx.db) };
    })(),
  }));

  router.post('/v1/notifications/channel', (ctx) => {
    requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    // A heartbeat upsert (the desktop sends it every 30 s): repeating it is harmless, and recording a replay row for each
    // one wrote 120 rows an hour (34,236 so far).
    return {
      status: 200,
      body: notificationOutbox.registerChannel(ctx.db, {
        channel: requireString(body, 'channel'),
        supported: body.supported === true,
        detail: typeof body.detail === 'string' ? body.detail : '',
      }),
    };
  });

  router.post('/v1/notifications/test', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'notifications.test' }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        const capability = notificationOutbox.notificationCapability(ctx.db);
        const { record } = notificationOutbox.enqueueNotification(ctx.db, {
          kind: 'test',
          sourceId: `test_${key}`,
          title: 'Pandesh test notification',
          body: 'If you can read this, Pandesh can notify you on this computer.',
        });
        return { status: 201, body: { notification: record, capability } };
      }),
    );
  });

  router.post('/v1/notifications/:id/delivery', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const status = body.status === 'delivered' ? 'delivered' : body.status === 'failed' ? 'failed' : body.status === 'skipped' ? 'skipped' : null;
    if (!status) throw new CoreError('invalid_request', "status must be 'delivered', 'failed' or 'skipped'");
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `notifications.delivery:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: notificationOutbox.recordDelivery(ctx.db, match.params.id, {
        status,
        via: typeof body.via === 'string' && body.via ? body.via : 'unknown',
        error: typeof body.error === 'string' ? body.error : undefined,
      }),
    }));
  });

  router.post('/v1/karke-dikha/attempts/:id/execution-quality', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.executionQuality:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: karkeDikha.recordKarkeDikhaExecutionQuality(ctx.db, match.params.id, {
          fenceToken: requireString(body, 'fenceToken'),
          owner: requireString(body, 'owner'),
          frozenContextHash: requireString(body, 'frozenContextHash'),
          eventType: requireString(body, 'eventType') as ExecutionQualityEventType,
          metadata: asRecord(body.metadata),
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
        }),
      })),
    );
  });

  router.post('/v1/karke-dikha/attempts/:id/approvals', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.approval:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: karkeDikha.requestKarkeDikhaApproval(ctx.db, match.params.id, {
          fenceToken: requireString(body, 'fenceToken'),
          owner: requireString(body, 'owner'),
          frozenContextHash: requireString(body, 'frozenContextHash'),
          kind: requireString(body, 'kind') as 'proposal' | 'mutation',
          summary: (body.summary as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // No response replay cache here: duplicate/replayed approval decisions must
  // reach the domain and fail closed against the consumed envelope.
  router.post('/v1/karke-dikha/approvals/:id/resolve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withRuntimeBroadcast(ctx, broadcaster, () => ({
      status: 200,
      body: karkeDikha.resolveKarkeDikhaApproval(ctx.db, match.params.id, {
        fenceToken: requireString(body, 'fenceToken'),
        owner: requireString(body, 'owner'),
        frozenContextHash: requireString(body, 'frozenContextHash'),
        resolution: requireString(body, 'resolution') as 'approved' | 'rejected',
        disposition: body.disposition as 'cancel' | 'revise' | undefined,
        attemptId: requireString(body, 'attemptId'),
        gate: requireString(body, 'gate') as ApprovalKind,
        expectedAttemptRevision: requireNumber(body, 'expectedAttemptRevision'),
        expectedAttemptStatus: requireString(body, 'expectedAttemptStatus') as AttemptStatus,
        requestedActionDigest: requireString(body, 'requestedActionDigest'),
        expectedRevision: requireNumber(body, 'expectedRevision'),
        actor: ctx.actor,
        clientId: ctx.clientId,
        idempotencyKey: key,
        // A worker's fenced credentials prove which attempt it is, not that a person decided: only the app's host transport does.
        hostVerified: isTrustedHostCaller(ctx),
      }),
    }));
  });

  router.post('/v1/karke-dikha/attempts/:id/validation/start', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.validation.start:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: karkeDikha.beginKarkeDikhaValidation(ctx.db, match.params.id, {
          fenceToken: requireString(body, 'fenceToken'),
          owner: requireString(body, 'owner'),
          frozenContextHash: requireString(body, 'frozenContextHash'),
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.post('/v1/karke-dikha/attempts/:id/validation/report', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.validation.report:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: karkeDikha.reportKarkeDikhaValidation(ctx.db, match.params.id, {
          fenceToken: requireString(body, 'fenceToken'),
          owner: requireString(body, 'owner'),
          frozenContextHash: requireString(body, 'frozenContextHash'),
          evidence: asRecord(body.evidence) as unknown as karkeDikha.KarkeDikhaValidationEvidence,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  for (const terminal of ['complete', 'fail', 'cancel'] as const) {
    router.post(`/v1/karke-dikha/attempts/:id/${terminal}`, (ctx, match) => {
      const key = requireIdempotencyKey(ctx);
      const body = asRecord(ctx.body);
      return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `karkeDikha.${terminal}:${match.params.id}` }, ctx.body, () =>
        withRuntimeBroadcast(ctx, broadcaster, () => {
          const common = {
            fenceToken: requireString(body, 'fenceToken'),
            owner: requireString(body, 'owner'),
            frozenContextHash: requireString(body, 'frozenContextHash'),
            actor: ctx.actor,
            clientId: ctx.clientId,
          };
          const result = terminal === 'complete'
            ? karkeDikha.completeKarkeDikhaAttempt(ctx.db, match.params.id, { ...common, summary: body.summary as Record<string, unknown> | undefined })
            : terminal === 'fail'
              ? karkeDikha.failKarkeDikhaAttempt(ctx.db, match.params.id, { ...common, failureReason: requireString(body, 'failureReason') })
              : karkeDikha.cancelKarkeDikhaAttempt(ctx.db, match.params.id, common);
          return { status: 200, body: result };
        }),
      );
    });
  }

  // --- M32: Model invocations (requested/actual model truth) ---
  router.post('/v1/attempts/:id/model-invocations', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `modelInvocations.start:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: modelInvocations.startModelInvocation(ctx.db, {
          attemptId: match.params.id,
          requestedProvider: (body.requestedProvider as string) ?? null,
          requestedModel: (body.requestedModel as string) ?? null,
          policyProvider: (body.policyProvider as string) ?? null,
          policyModel: (body.policyModel as string) ?? null,
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.get('/v1/attempts/:id/model-invocations', (ctx, match) => ({
    status: 200,
    body: { modelInvocations: modelInvocations.listModelInvocationsForAttempt(ctx.db, match.params.id) },
  }));

  router.post('/v1/model-invocations/:id/complete', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `modelInvocations.complete:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: modelInvocations.completeModelInvocation(ctx.db, match.params.id, {
          status: requireString(body, 'status') as 'succeeded' | 'failed' | 'cancelled',
          actualProvider: (body.actualProvider as string) ?? null,
          actualModel: (body.actualModel as string) ?? null,
          fallbackUsed: Boolean(body.fallbackUsed),
          fallbackReason: (body.fallbackReason as string) ?? null,
          usageMetadata: (body.usageMetadata as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // --- M32: Tool invocations ---
  router.post('/v1/attempts/:id/tool-invocations', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `toolInvocations.start:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: toolInvocations.startToolInvocation(ctx.db, {
          attemptId: match.params.id,
          toolName: requireString(body, 'toolName'),
          argsSummary: (body.argsSummary as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.get('/v1/attempts/:id/tool-invocations', (ctx, match) => ({
    status: 200,
    body: { toolInvocations: toolInvocations.listToolInvocationsForAttempt(ctx.db, match.params.id) },
  }));

  router.post('/v1/tool-invocations/:id/complete', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `toolInvocations.complete:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: toolInvocations.completeToolInvocation(ctx.db, match.params.id, {
          status: requireString(body, 'status') as 'succeeded' | 'failed' | 'cancelled',
          exitCode: body.exitCode === undefined ? null : (body.exitCode as number),
          evidence: (body.evidence as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  // --- M32: Approvals ---
  router.post('/v1/attempts/:id/approvals', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `approvals.create:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: approvals.createApproval(ctx.db, {
          attemptId: match.params.id,
          kind: requireString(body, 'kind') as ApprovalKind,
          summary: (body.summary as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.get('/v1/attempts/:id/approvals', (ctx, match) => ({
    status: 200,
    body: { approvals: approvals.listApprovalsForAttempt(ctx.db, match.params.id) },
  }));

  router.get('/v1/approvals/pending', (ctx) => ({ status: 200, body: { approvals: approvals.listPendingApprovals(ctx.db) } }));

  // Approval resolution intentionally bypasses response replay caching: the
  // domain must see and reject every duplicate/replayed decision explicitly.
  router.post('/v1/approvals/:id/resolve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 200,
        body: approvals.resolveApproval(ctx.db, match.params.id, {
          resolution: requireString(body, 'resolution') as 'approved' | 'rejected',
          attemptId: requireString(body, 'attemptId'),
          gate: requireString(body, 'gate') as ApprovalKind,
          expectedAttemptRevision: requireNumber(body, 'expectedAttemptRevision'),
          expectedAttemptStatus: requireString(body, 'expectedAttemptStatus') as AttemptStatus,
          requestedActionDigest: requireString(body, 'requestedActionDigest'),
          frozenContextHash: requireString(body, 'frozenContextHash'),
          expectedRevision: body.expectedRevision as number | undefined,
          actor: ctx.actor,
          clientId: ctx.clientId,
          idempotencyKey: key,
          hostVerified: isTrustedHostCaller(ctx),
        }),
      }));
  });

  // --- M38: Governed external capability dispatch ---
  // The single entry point for any caller (e.g. the extension-host Forge/agent
  // tool-calling path) reaching an external-service capability (GitHub, etc.).
  // Core owns the decision, approval envelope, evidence, and idempotency —
  // see core/domain/capabilityDispatch.ts. No idempotency-key wrapper here:
  // dispatchCapability is already idempotent by construction (matching
  // pending/approved/rejected approvals are found and reused, never re-created).
  router.post('/v1/capabilities/dispatch', async (ctx) => {
    const body = asRecord(ctx.body);
    // Jarvis Connector Foundation: a connector tool (Gmail/Google
    // Calendar/WhatsApp/Printer) is additionally gated on its
    // read/draft/execute permission tier before dispatchCapability's
    // unmodified approval/evidence/idempotency path runs; every other tool
    // (workspace/github/research/memory/browser) is unaffected.
    const result = await dispatchConnectorAction(ctx.db, capabilities, connectors, {
      correlationId: requireString(body, 'correlationId'),
      toolName: requireString(body, 'toolName'),
      arguments: (body.arguments as Record<string, unknown>) ?? {},
      cwd: requireString(body, 'cwd'),
      actor: ctx.actor,
      clientId: ctx.clientId,
      ...(isTrustedHostCaller(ctx) ? { personAsksNow: true } : {}),
      ...(typeof body.readOnlyFolder === 'string' && body.readOnlyFolder ? { readOnlyFolder: body.readOnlyFolder } : {}),
    });
    return { status: 200, body: result };
  });

  // --- Jarvis Connector Foundation ---
  // Truthful registry status (requirement #1) and durable read/draft/execute
  // permission grants (requirement #2) for Gmail/Google Calendar/WhatsApp/
  // Printer. See core/domain/connectors.ts — dispatch itself stays on
  // /v1/capabilities/dispatch above, gated by connectorDispatch.ts.
  router.get('/v1/connectors', (ctx) => ({
    status: 200,
    body: { connectors: listConnectorStatuses(ctx.db, connectors) },
  }));

  // --- Pandesh: the Personal Assistant brief ---
  //
  // One read-only projection of everything the operator's day actually
  // contains. `external=1` additionally reads the live calendar and mailbox
  // through the very same connector adapters and read-permission grants the
  // agent loop uses; without it the brief is Core's own state only, which is
  // what a fast Home load wants.
  const briefCache = createReadCache(3_000);
  router.get('/v1/assistant/brief', async (ctx) => {
    const external = ctx.query.get('external') === '1' || ctx.query.get('external') === 'true';
    const compute = () => buildAssistantBrief(ctx.db, {
      connectorRegistry: connectors,
      includeExternal: external,
    });
    // The live calendar and mailbox read (external) is never cached; Core's own state is, under the same rule as the overview.
    const brief = await (external ? compute() : briefCache.get('brief', String(latestSequence(ctx.db)), compute));
    return { status: 200, body: { brief, markdown: renderAssistantBriefMarkdown(brief) } };
  });

  // --- Reliability watchdog (scripts/watchdog/run-watchdog.mjs on a schedule) ---
  router.get('/v1/watchdog', (ctx) => {
    const schedule = watchdogSchedule(ctx.db);
    const runs = schedule
      ? ctx.db.all<Record<string, unknown>>("SELECT eventType, createdAt, metadata FROM runtime_events WHERE domain = 'watchdog_routine' AND entityId = ? ORDER BY sequence DESC LIMIT 20", [schedule.id])
        .map((r) => ({ eventType: r.eventType, at: r.createdAt, ...JSON.parse(String(r.metadata ?? '{}')) }))
      : [];
    return { status: 200, body: { routine: WATCHDOG_ROUTINE, schedule, runs } };
  });

  router.post('/v1/watchdog/schedule', (ctx) => {
    const body = asRecord(ctx.body);
    if (body.enabled === false) {
      const existing = watchdogSchedule(ctx.db);
      return { status: 200, body: { schedule: existing ? setScheduledTaskEnabled(ctx.db, existing.id, false) : null } };
    }
    return {
      status: 200,
      body: {
        schedule: scheduleWatchdog(ctx.db, {
          repoPath: String(body.repoPath ?? ''), stateDir: String(body.stateDir ?? ''),
          model: typeof body.model === 'string' ? body.model : undefined,
          dailyTime: typeof body.dailyTime === 'string' ? body.dailyTime : undefined,
          timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
          everyDays: typeof body.everyDays === 'number' ? body.everyDays : undefined,
        }),
      },
    };
  });

  // Sets the next run to now; the scheduler (not this request) then runs it on its next tick.
  router.post('/v1/watchdog/run-soon', (ctx) => ({ status: 200, body: { schedule: runWatchdogSoon(ctx.db) } }));

  // Optional local second opinions (Ollaya decision models), each off by default and advisory only: a warning on a
  // command's approval card, and a card before a search query that may carry private information. They never approve
  // or send anything. KARKEDIKHA_OLLAYA=0/1 overrides both.
  router.get('/v1/integrations/ollaya', async (ctx) => ({
    status: 200,
    body: { commandReview: await describeCommandReview(ctx.db), queryPrivacy: readQueryPrivacySettings(ctx.db) },
  }));
  router.post('/v1/integrations/ollaya', (ctx) => {
    const body = asRecord(ctx.body);
    const updated: Record<string, unknown> = {};
    if ('commandReview' in body) updated.commandReview = updateCommandReviewSettings(ctx.db, asRecord(body.commandReview));
    if ('queryPrivacy' in body) updated.queryPrivacy = updateQueryPrivacySettings(ctx.db, asRecord(body.queryPrivacy));
    if (!Object.keys(updated).length) throw new CoreError('invalid_request', "send 'commandReview' and/or 'queryPrivacy', e.g. {\"queryPrivacy\": {\"enabled\": true}}");
    return { status: 200, body: updated };
  });

  // --- Pandesh: the one proactive routine (a daily brief) ---
  router.get('/v1/assistant/routine/daily-brief', (ctx) => ({
    status: 200,
    body: { routine: getDailyBriefRoutine(ctx.db) },
  }));

  router.post('/v1/assistant/routine/daily-brief', (ctx) => {
    const body = asRecord(ctx.body);
    const enabled = body.enabled === undefined ? true : Boolean(body.enabled);
    if (!enabled) {
      return { status: 200, body: { routine: disableDailyBriefRoutine(ctx.db) } };
    }
    return {
      status: 200,
      body: {
        routine: configureDailyBriefRoutine(ctx.db, {
          dailyTime: requireString(body, 'dailyTime'),
          timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
          enabled: true,
        }),
      },
    };
  });

  /**
   * Answers a pending approval straight from the operator's own click on a
   * visible card — the Home card included.
   *
   * The approval envelope is read from the approval record itself, so it can
   * never be widened: it is exactly the envelope that was shown to the
   * operator. Every guard in `resolveCapabilityApproval` still applies — the
   * attempt revision, the attempt status, the requested-action digest and the
   * frozen context hash must all still match, so a stale card is refused
   * rather than applied.
   */
  router.post('/v1/assistant/approvals/:id/resolve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const approval = approvals.getApproval(ctx.db, match.params.id);
    const result = withRuntimeBroadcast(ctx, broadcaster, () => ({
      approval: resolveCapabilityApproval(ctx.db, {
        approvalId: approval.id,
        resolution: requireString(body, 'resolution') as 'approved' | 'rejected',
        attemptId: approval.attemptId,
        expectedAttemptRevision: approval.expectedAttemptRevision,
        expectedAttemptStatus: approval.expectedAttemptStatus,
        requestedActionDigest: approval.requestedActionDigest,
        frozenContextHash: approval.frozenContextHash,
        actor: ctx.actor,
        clientId: ctx.clientId,
        idempotencyKey: key,
        hostVerified: isTrustedHostCaller(ctx),
      }),
      resumedAttemptId: findAttemptIdByPendingApproval(ctx.db, approval.id) ?? null,
    }));
    if (result.resumedAttemptId && executor) {
      void executor.execute(result.resumedAttemptId);
    }
    return { status: 200, body: { ...result.approval, resumedAttemptId: result.resumedAttemptId } };
  });

  router.post('/v1/connectors/:id/permissions', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const connectorId = match.params.id as ConnectorId;
    if (!connectors.has(connectorId)) {
      throw new CoreError('not_found', `connector '${connectorId}' is not registered`);
    }
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `connectors.permissions:${connectorId}` }, ctx.body, () => ({
      status: 200,
      body: {
        permissions: setConnectorPermission(ctx.db, {
          connectorId,
          tier: requireString(body, 'tier'),
          granted: Boolean(body.granted),
          actor: ctx.actor,
          clientId: ctx.clientId,
          hostVerified: isTrustedHostCaller(ctx),
        }),
      },
    }));
  });

  // Gmail-only: Desktop mints and refreshes the short-lived OAuth access
  // token entirely outside Core (Core's own env is fixed at spawn time), then
  // pushes it here over this same authenticated loopback connection so a
  // refresh never requires restarting Core. Never persisted, never logged —
  // see runtime/connectors/gmailAccessTokenStore.ts. This is deliberately
  // Gmail-specific, not a generic connector-credential route: no other
  // connector has a live adapter to receive one yet.
  //
  // A token push is the one moment Core actually knows something changed for
  // Gmail, so it is also the moment that must re-probe: `health()` is cheap
  // and cached by design (never itself performs I/O — see
  // `connectorCapability.ts`), so without an explicit `probeHealth()` call
  // here the adapter would report "not been probed yet" forever after a
  // fresh/restarted Core, even once a valid token is pushed. Bounded by the
  // adapter's own probe timeout; never throws past a failed probe — a probe
  // failure is truthfully reported as this connector's health, not an HTTP
  // error, since the token push itself still succeeded.
  router.patch('/v1/connectors/gmail/access-token', async (ctx) => {
    const body = asRecord(ctx.body);
    const scopes = Array.isArray(body.scopes) ? body.scopes.filter((s): s is string => typeof s === 'string') : [];
    setGmailAccessToken(
      requireString(body, 'accessToken'),
      requireString(body, 'expiresAt'),
      requireString(body, 'accountEmail'),
      scopes,
      // Build 258: several Google accounts; an older Desktop sends neither field (one account = the main one).
      {
        ...(typeof body.primary === 'boolean' ? { primary: body.primary } : {}),
        ...(typeof body.label === 'string' || body.label === null ? { label: body.label as string | null } : {}),
      },
    );
    // One Google grant backs both connectors: probe both so each reports its own truth
    // (Calendar stays unavailable, with a reason, when its scope was not granted).
    await Promise.all((['gmail', 'google_calendar', 'google_drive', 'google_tasks'] as const).map((id) => connectors.get(id)?.probeHealth()));
    return {
      status: 200,
      body: {
        ok: true,
        connector: getConnectorStatus(ctx.db, connectors, 'gmail'),
        connectors: { gmail: getConnectorStatus(ctx.db, connectors, 'gmail'), google_calendar: getConnectorStatus(ctx.db, connectors, 'google_calendar') },
      },
    };
  });

  // Build 258: the connected Google accounts (emails, names, main account, granted scopes); never a token.
  router.get('/v1/connectors/google/accounts', async () => ({ status: 200, body: { accounts: listGoogleAccounts() } }));

  router.delete('/v1/connectors/gmail/access-token', async (ctx) => {
    // One account (Build 258: disconnecting one of several), or every account when none is named.
    const which = ctx.body && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>).accountEmail : undefined;
    clearGmailAccessToken(typeof which === 'string' && which.trim() ? which : undefined);
    // Re-probe rather than assuming: with no access token the real probe
    // truthfully fails closed (gwsGmailAdapter's probe reports "no Gmail
    // access token available"), so a previously cached `available` can never
    // survive a disconnect and leave dispatch falsely open.
    await Promise.all((['gmail', 'google_calendar', 'google_drive', 'google_tasks'] as const).map((id) => connectors.get(id)?.probeHealth()));
    return { status: 200, body: { ok: true, connector: getConnectorStatus(ctx.db, connectors, 'gmail') } };
  });

  // Explicit operator-triggered re-probe (Gmail diagnostics "Retry"), and
  // generically usable by any connector once it gains a real probe. Reuses
  // the same adapter instance and health authority as every other connector
  // route — this does not add a second registry or health source.
  router.post('/v1/connectors/:id/probe', async (ctx, match) => {
    const connectorId = match.params.id as ConnectorId;
    const adapter = connectors.get(connectorId);
    if (!adapter) {
      throw new CoreError('not_found', `connector '${connectorId}' is not registered`);
    }
    await adapter.probeHealth();
    return { status: 200, body: { connector: getConnectorStatus(ctx.db, connectors, connectorId) } };
  });

  // Local-only Gmail thread summarization — a raw, tool-free completion
  // (never the agent loop, never OpenRouter). See runtime/gmailSummary.ts.
  router.post('/v1/gmail/summarize-thread', async (ctx) => {
    const body = asRecord(ctx.body);
    const model = requireString(body, 'model');
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const messages: GmailSummaryMessageInput[] = rawMessages.map((m) => {
      const r = asRecord(m);
      return {
        from: typeof r.from === 'string' ? r.from : '',
        subject: typeof r.subject === 'string' ? r.subject : '',
        date: typeof r.date === 'string' ? r.date : '',
        bodyText: typeof r.bodyText === 'string' ? r.bodyText : '',
      };
    });
    if (!messages.length) throw new CoreError('invalid_request', "'messages' must be a non-empty array");
    const summary = await summarizeGmailThreadLocally({ backend: summaryBackend, model, messages });
    return { status: 200, body: { summary } };
  });

  // Approval resolution intentionally bypasses response replay caching, same
  // as /v1/approvals/:id/resolve — the domain must see every duplicate
  // decision explicitly rather than replaying a cached response.
  //
  // M38: an approval's own `attemptId` is the capability-dispatch anchor
  // attempt (core/domain/capabilityDispatch.ts), which is not necessarily
  // the Saath Kar attempt whose `RuntimeExecutor` model loop is actually
  // suspended on it (core/domain/attemptLoopContinuation.ts). When one is
  // found, Core resumes it here, in-process — approve or deny, exactly once,
  // fire-and-forget the same way `/v1/attempts/:id/execute` already is —
  // rather than requiring the caller to know about or separately trigger it.
  router.post('/v1/capabilities/approvals/:id/resolve', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    const result = withRuntimeBroadcast(ctx, broadcaster, () => ({
      approval: resolveCapabilityApproval(ctx.db, {
        approvalId: match.params.id,
        resolution: requireString(body, 'resolution') as 'approved' | 'rejected',
        attemptId: requireString(body, 'attemptId'),
        expectedAttemptRevision: requireNumber(body, 'expectedAttemptRevision'),
        expectedAttemptStatus: requireString(body, 'expectedAttemptStatus') as AttemptStatus,
        requestedActionDigest: requireString(body, 'requestedActionDigest'),
        frozenContextHash: requireString(body, 'frozenContextHash'),
        actor: ctx.actor,
        clientId: ctx.clientId,
        idempotencyKey: key,
        hostVerified: isTrustedHostCaller(ctx),
      }),
      resumedAttemptId: findAttemptIdByPendingApproval(ctx.db, match.params.id) ?? null,
      // Build 247: "Always allow reading this folder (90 days)" on a folder-read card, by a person in the app, for
      // exactly the folders the card named. A plain "Allow" never creates one.
      rememberedFolders: body.remember === permissionModes.FOLDER_READ_REMEMBER && body.resolution === 'approved'
        ? rememberFolderReadApproval(ctx.db, match.params.id, ctx.actor, isTrustedHostCaller(ctx))
        : [],
    }));
    if (result.resumedAttemptId && executor) {
      void executor.execute(result.resumedAttemptId);
    }
    return { status: 200, body: { ...result.approval, resumedAttemptId: result.resumedAttemptId, rememberedFolders: result.rememberedFolders } };
  });

  // Idempotent: cancelling an already-cancelling/terminal attempt is a no-op
  // (see requestCancelAttempt), so no Idempotency-Key wrapper is needed.
  router.post('/v1/capabilities/attempts/:id/cancel', (ctx, match) => ({
    status: 200,
    body: cancelCapabilityAction(ctx.db, match.params.id, { actor: ctx.actor, clientId: ctx.clientId }),
  }));

  // Read-only restart/webview-recreation restoration query: never creates an
  // attempt/approval/idempotency row, just re-derives Core's existing durable
  // state for this correlationId (e.g. the extension's chat conversationId).
  router.get('/v1/capabilities/actions', (ctx) => ({
    status: 200,
    body: listCapabilityActions(ctx.db, {
      correlationId: requireString({ correlationId: ctx.query.get('correlationId') }, 'correlationId'),
      clientId: ctx.clientId,
    }),
  }));

  // --- M32: Checkpoints ---
  router.post('/v1/attempts/:id/checkpoints', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `checkpoints.create:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => ({
        status: 201,
        body: checkpoints.createCheckpoint(ctx.db, {
          attemptId: match.params.id,
          kind: requireString(body, 'kind'),
          metadata: (body.metadata as Record<string, unknown>) ?? {},
          actor: ctx.actor,
          clientId: ctx.clientId,
        }),
      })),
    );
  });

  router.get('/v1/attempts/:id/checkpoints', (ctx, match) => ({
    status: 200,
    body: { checkpoints: checkpoints.listCheckpointsForAttempt(ctx.db, match.params.id) },
  }));

  // --- M32: Runtime event replay (conversation/request/attempt/invocation/approval stream) ---
  // The Pandesh window reports whether it opened a place the assistant asked for with navigate_to.
  router.post('/v1/ui-navigation/:id/confirm', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `ui-navigation.confirm:${match.params.id}` }, ctx.body, () =>
      withRuntimeBroadcast(ctx, broadcaster, () => {
        try {
          confirmNavigation(ctx.db, { navigationId: match.params.id, ok: body.ok === true, detail: typeof body.detail === 'string' ? body.detail : null, surface: parseUiSurface(body.surface) ?? null, actor: ctx.clientId });
        } catch (err) {
          throw new CoreError('not_found', (err as Error).message);
        }
        return { status: 200, body: { recorded: true } };
      }),
    );
  });

  router.get('/v1/runtime-events', (ctx) => {
    const after = optionalNumber(ctx.query, 'after') ?? 0;
    const limit = Math.min(optionalNumber(ctx.query, 'limit') ?? 200, MAX_LIST_LIMIT);
    return { status: 200, body: { events: listRuntimeEventsAfter(ctx.db, after, limit) } };
  });

  // --- Migration ---
  router.post('/v1/migration/import-legacy', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = ctx.body as LegacyImportRequest;
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'migration.import-legacy' }, ctx.body, () => ({
      status: 200,
      body: importLegacyBoard(ctx.db, body),
    }));
  });

  // --- Everyday Tools (Notes / Reminders) ---
  router.get('/v1/everyday/notes', (ctx) => ({
    status: 200,
    body: {
      notes: everydayTools.listNotes(ctx.db, {
        query: ctx.query.get('query') ?? undefined,
        limit: optionalNumber(ctx.query, 'limit') ?? undefined,
      }),
    },
  }));

  router.post('/v1/everyday/notes', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'everyday.notes.create' }, ctx.body, () => ({
      status: 201,
      body: everydayTools.createNote(ctx.db, {
        title: typeof body.title === 'string' ? body.title : undefined,
        body: requireString(body, 'body'),
      }),
    }));
  });

  router.get('/v1/everyday/notes/:id', (ctx, match) => ({
    status: 200,
    body: everydayTools.getNote(ctx.db, match.params.id),
  }));

  router.patch('/v1/everyday/notes/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `everyday.notes.update:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: everydayTools.updateNote(ctx.db, match.params.id, {
        title: typeof body.title === 'string' ? body.title : undefined,
        body: typeof body.body === 'string' ? body.body : undefined,
      }),
    }));
  });

  router.delete('/v1/everyday/notes/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `everyday.notes.delete:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: everydayTools.deleteNote(ctx.db, match.params.id),
    }));
  });

  router.get('/v1/everyday/reminders', (ctx) => {
    const statusRaw = ctx.query.get('status');
    const status = statusRaw === 'open' || statusRaw === 'all'
      || statusRaw === 'scheduled' || statusRaw === 'completed'
      || statusRaw === 'cancelled' || statusRaw === 'notified'
      ? statusRaw
      : 'open';
    return {
      status: 200,
      body: {
        reminders: everydayTools.listReminders(ctx.db, {
          status,
          limit: optionalNumber(ctx.query, 'limit') ?? undefined,
        }),
        due: everydayTools.listDueReminders(ctx.db),
      },
    };
  });

  router.post('/v1/everyday/reminders', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'everyday.reminders.create' }, ctx.body, () => ({
      status: 201,
      body: everydayTools.createReminder(ctx.db, {
        title: requireString(body, 'title'),
        body: typeof body.body === 'string' ? body.body : undefined,
        dueAt: requireString(body, 'dueAt'),
        timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
      }),
    }));
  });

  router.get('/v1/everyday/reminders/:id', (ctx, match) => ({
    status: 200,
    body: everydayTools.toReminderView(everydayTools.getReminder(ctx.db, match.params.id)),
  }));

  router.post('/v1/everyday/reminders/:id/complete', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `everyday.reminders.complete:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: everydayTools.toReminderView(everydayTools.completeReminder(ctx.db, match.params.id)),
    }));
  });

  router.post('/v1/everyday/reminders/:id/cancel', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `everyday.reminders.cancel:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: everydayTools.toReminderView(everydayTools.cancelReminder(ctx.db, match.params.id)),
    }));
  });

  router.post('/v1/everyday/reminders/:id/notified', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `everyday.reminders.notified:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: everydayTools.toReminderView(everydayTools.markReminderNotified(ctx.db, match.params.id)),
    }));
  });

  // --- Durable Command Queue ---
  router.get('/v1/command-queue', (ctx) => ({
    status: 200,
    body: commandQueue.queueSnapshot(ctx.db),
  }));

  router.post('/v1/command-queue', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'command-queue.enqueue' }, ctx.body, () => ({
      status: 201,
      body: commandQueue.enqueueCommand(ctx.db, {
        instruction: requireString(body, 'instruction'),
        title: typeof body.title === 'string' ? body.title : undefined,
        source: body.source === 'voice' || body.source === 'ui' ? body.source : 'text',
        dependsOnId: typeof body.dependsOnId === 'string' ? body.dependsOnId : null,
      }),
    }));
  });

  router.patch('/v1/command-queue/:id', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.edit:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.editCommand(ctx.db, match.params.id, {
        instruction: typeof body.instruction === 'string' ? body.instruction : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
      }),
    }));
  });

  router.post('/v1/command-queue/:id/reorder', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.reorder:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.reorderCommand(ctx.db, match.params.id, requireNumber(body, 'ordinal')),
    }));
  });

  router.post('/v1/command-queue/:id/skip', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.skip:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.skipCommand(ctx.db, match.params.id),
    }));
  });

  router.post('/v1/command-queue/:id/postpone', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.postpone:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.postponeCommand(ctx.db, match.params.id, requireString(body, 'until')),
    }));
  });

  router.post('/v1/command-queue/:id/remove', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.remove:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.removeCommand(ctx.db, match.params.id),
    }));
  });

  router.post('/v1/command-queue/offer-next', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    // Nothing queued: nothing to offer, nothing to replay. (Every poll used to leave an idempotency row behind.)
    if (!commandQueue.hasQueuedWork(ctx.db)) return { status: 200, body: { item: null } };
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'command-queue.offer-next' }, ctx.body, () => ({
      status: 200,
      body: { item: commandQueue.offerNextConfirmation(ctx.db, Date.now(), commandQueue.resolveConfirmationMs()) },
    }));
  });

  router.post('/v1/command-queue/:id/confirm-run', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.confirm:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.confirmRun(
        ctx.db,
        match.params.id,
        requireString(body, 'token'),
        requireNumber(body, 'revision'),
      ),
    }));
  });

  router.post('/v1/command-queue/:id/complete', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.complete:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.completeCommand(ctx.db, match.params.id, {
        outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
        attemptId: typeof body.attemptId === 'string' ? body.attemptId : undefined,
        requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
      }),
    }));
  });

  router.post('/v1/command-queue/:id/fail', (ctx, match) => {
    const key = requireIdempotencyKey(ctx);
    const body = asRecord(ctx.body);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: `command-queue.fail:${match.params.id}` }, ctx.body, () => ({
      status: 200,
      body: commandQueue.failCommand(ctx.db, match.params.id, requireString(body, 'error'), {
        attemptId: typeof body.attemptId === 'string' ? body.attemptId : undefined,
        requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
      }),
    }));
  });

  router.post('/v1/command-queue/reconcile', (ctx) => {
    const key = requireIdempotencyKey(ctx);
    return withIdempotency(ctx.db, { key, clientId: ctx.clientId, routeId: 'command-queue.reconcile' }, ctx.body, () => ({
      status: 200,
      body: { items: commandQueue.reconcileInterruptedActive(ctx.db) },
    }));
  });

  // M54 Security Kernel & Safe Mode APIs
  router.post('/v1/security/safe-mode/enter', (ctx) => {
    const kernel = LocalAutonomySecurityKernel.getInstance(ctx.db);
    const principal = ctx.principal;
    if (!principal || (!principal.isTrustedHost && !principal.isTrustedOperator) || principal.isModelOrTool) {
      return {
        status: 403,
        body: {
          error: 'forbidden',
          reason: 'Unauthorized: SAFE_MODE activation requires authenticated trusted host or operator authority.',
        },
      };
    }
    const body = (ctx.body ?? {}) as { reason?: string };
    const reason = typeof body.reason === 'string' && body.reason ? body.reason : 'Emergency trusted host trigger';
    // Like a Stop: broadcast the runtime events it records (the desktop ends a run on attempt_cancelled; without the broadcast it
    // kept the stopped run as "running" and queued every later request behind it, scratch S59 2026-12-08), and abort each live
    // in-process model call, not only the status.
    return withRuntimeBroadcast(ctx, broadcaster, () => {
      const report = kernel.getSafeModeManager().enterSafeMode({
        reason,
        actor: principal.id,
        isModelAction: false,
        principal,
      });
      for (const id of report.cancelledAttemptIds) executor?.cancel(id);
      return { status: 200, body: report };
    });
  });

  router.post('/v1/security/safe-mode/exit', (ctx) => {
    const kernel = LocalAutonomySecurityKernel.getInstance(ctx.db);
    const principal = ctx.principal;
    if (!principal || (!principal.isTrustedOperator && !principal.isTrustedHost) || principal.isModelOrTool) {
      return {
        status: 403,
        body: {
          error: 'forbidden',
          reason: 'Unauthorized: SAFE_MODE exit requires explicit trusted operator authority. Models and unprivileged clients cannot exit SAFE_MODE.',
        },
      };
    }
    const body = (ctx.body ?? {}) as { reason?: string };
    const reason = typeof body.reason === 'string' && body.reason ? body.reason : 'Operator reset';
    const report = kernel.getSafeModeManager().exitSafeMode({
      reason,
      actor: principal.id,
      isModelAction: false,
      principal,
    });
    return { status: 200, body: report };
  });

  router.get('/v1/security/safe-mode/status', (ctx) => {
    const kernel = LocalAutonomySecurityKernel.getInstance(ctx.db);
    return { status: 200, body: kernel.getSafeModeManager().getStatus() };
  });

  router.get('/v1/security/events', (ctx) => {
    const kernel = LocalAutonomySecurityKernel.getInstance(ctx.db);
    const limit = Number(ctx.query.get('limit') ?? 50);
    const events = kernel.getJournal().getRecentEvents(limit);
    return { status: 200, body: { events } };
  });

  return router;
}

/**
 * Build 247: turns an approved folder-read card into remembered folder grants (90 days) when the person chose "Always
 * allow reading this folder". Only read-only search-permission cards qualify; the folders are exactly the card's.
 */
function rememberFolderReadApproval(db: CoreDatabase, approvalId: string, actor: string, hostVerified: boolean): permissionModes.FolderReadGrant[] {
  const approval = approvals.getApproval(db, approvalId);
  const summary = (approval.summary ?? {}) as Record<string, unknown>;
  if (approval.status !== 'approved' || summary.toolName !== 'request_search_permission' || summary.accessLevel !== 'read_only') return [];
  const row = db.get<{ conversationId: string | null }>('SELECT r.conversationId FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [approval.attemptId]);
  if (!row?.conversationId) return [];
  const folders = Array.isArray(summary.proposedRoots) ? (summary.proposedRoots as unknown[]).map(String) : [];
  return permissionModes.createFolderReadGrants(db, { conversationId: row.conversationId, folders, actor, approvalId, hostVerified });
}
