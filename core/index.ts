/**
 * KarkeDikha Core process entry point. Launched detached via
 * `ELECTRON_RUN_AS_NODE=1 <electron-binary> out-core/core.js`; must never be
 * imported from the Extension Host (see M31 architecture — the Core runs
 * outside the Extension Host process entirely).
 *
 * Required environment variables:
 *   KARKEDIKHA_CORE_TOKEN     - bearer token clients must present (never logged)
 *   KARKEDIKHA_DATA_DIR       - override for the global data dir (tests only; real
 *                               installs resolve the OS-appropriate default)
 *   KARKEDIKHA_CORE_PORT      - optional fixed port (default: OS-assigned ephemeral)
 *   KARKEDIKHA_OPENROUTER_API_KEY - host-injected OpenRouter key (never logged)
 */
import { userFolders } from './platform/userFolders';
import { deliverAttachment } from './runtime/mailAttachmentSave';
import { findRegisteredService, sharedProjectPortsController } from './runtime/projectPorts';
import * as os from 'node:os';
import * as path from 'node:path';
import { findIntegrationHome } from './shared/localIntegrations';
import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { resolveDataDir, resolvePaths } from './env/dataDir';
import { configureWhereabouts } from './runtime/whereabouts';
import { configureConfinedRunner, confinedRunnerAvailable } from './runtime/confinedRunner';
import { setConfinedRunnerProbe } from './domain/permissionModes';
import { openCoreDatabase } from './db/openCore';
import { configureFileCommits } from './runtime/fileCommit';
import { recoverPendingWrites } from './runtime/undoReceipts';
import { CoreDatabaseFailedError } from './db/preflight';
import { pruneOfferPollKeys } from './domain/commandQueue';
import { settleAttemptsOnBoot, settleIdleCapabilityAnchorsOnBoot } from './domain/bootReconciliation';
import { retireUnprovenGrants } from './domain/grantProvenance';
import { purgeExpiredResearchContent } from './domain/researchProvenance';
import { createWeatherCapabilityAdapter } from './runtime/weatherCapability';
import { createN8nCapabilityAdapter } from './runtime/n8nCapability';
import { createPluginCapabilityAdapter, stopPlugins } from './runtime/pluginCapability';
import { createFilesystemCapabilityAdapter } from './runtime/filesystemCapability';
import { createNetworkDriveCapabilityAdapter } from './runtime/networkDriveCapability';
import { createSystemManagementCapabilityAdapter } from './runtime/systemManagementCapability';
import { createPortManagementCapabilityAdapter } from './runtime/portManagementCapability';
import { createIntelligenceScoutCapabilityAdapter } from './runtime/intelligenceScoutCapability';
import { createIntelligenceScout, type IntelligenceScout } from './runtime/intelligenceScout';
import { createComputerUseCapabilityAdapter } from './runtime/computerUseCapability';
import { personChromeDir } from './runtime/personChrome';
import { createOperatorCapabilityAdapter, stopIdleDriverClients } from './runtime/operatorCapability';
import { createLocalVisionInspector } from './runtime/localVisionInspector';
import { createHermesSkillCapabilityAdapter } from './runtime/hermesSkillCapability';
import { createBotCapabilityAdapter } from './runtime/bots/botCapability';
import { createPortProcessManager } from './runtime/portManager';
import { acquireLockFile, claimSingletonDatabase } from './singleton/acquireSingleton';
import { removeLockFile } from './singleton/lockFile';
import { sweepTaskWorkspaces } from './runtime/kandev/workspaceSweep';
import { findForeignLiveOwners } from './singleton/foreignOwners';
import { watchEventLoopStalls } from './runtime/eventLoopWatch';
import { startFrozenLoopWatchdogSafely } from './runtime/frozenLoopWatchdog';
import { warmGpuDetection } from './runtime/hardwareCapacity';
import { writeDiscoveryRecord, removeDiscoveryRecord } from './discovery/record';
import { setServiceLaunchRecorder } from './runtime/serviceLaunches';
import { startApiServer } from './api/server';
import { attachWsServer } from './ws/server';
import { EventBroadcaster } from './ws/broadcaster';
import { latestSequence } from './domain/events';
import type { CoreInfo, CoreShutdownIntent } from './shared/wireTypes';
import { CORE_API_VERSION, CORE_EXIT_DATABASE_FAILED } from './shared/wireTypes';
import { hashCoreBundle } from './runtime/coreBundle';
import { drainAndSettle } from './runtime/gracefulShutdown';
import type { CoreDatabase } from './db/connection';
import { LocalAutonomySecurityKernel } from './security/kernel';
import { GovernedCapabilityRegistry, createWorkspaceCapabilityAdapter } from './runtime/governedCapability';
import { createGithubCapabilityAdapter, type GithubCommandExecutor } from './runtime/githubCapability';
import { readPublicPage } from './runtime/publicPage';
import { createResearchCapabilityAdapter } from './runtime/researchCapability';
import { createMemoryCapabilityAdapter } from './runtime/memoryCapability';
import { createBrowserCapabilityAdapter } from './runtime/browserCapability';
import { createImageStudioCapabilityAdapter } from './runtime/imageStudioCapability';
import { createPictureEditAdapter } from './runtime/pictureEditCapability';
import { createDocumentToolsAdapter } from './runtime/documentToolsCapability';
import { createRevenueCapabilityAdapter } from './runtime/revenueCapability';
import { createOllamaManagementAdapter } from './runtime/ollamaManagementCapability';
import { createExecutionPlanAdapter } from './runtime/executionPlanCapability';
import { createWishCapabilityAdapter } from './runtime/wishCapability';
import { resolveHostBrowserBin } from './runtime/hostBrowserBin';
import { closeAllBrowserSessions, reapOrphanedBrowsers } from './runtime/browserSession';
import { stopRunningCommands } from './runtime/longCommand';
import { startLeftovers } from './runtime/commandLeftovers';
import { captureProcessTree, defaultKillTree } from './runtime/processTree';
import { liveIdentities } from './api/processRoutes';
import { buildConnectorAdapters, CONNECTOR_CREDENTIAL_ENV } from './runtime/connectors/connectorDefinitions';
import type { ConnectorAdapter } from './runtime/connectors/connectorCapability';
import { createGwsGmailProbe, createGwsGmailExecutor, createGwsGmailPrepare, defaultGwsGmailConfigDir, type GwsGmailAdapterConfig, type GwsGmailDraftBindingStore } from './runtime/connectors/gwsGmailAdapter';
import { getGmailAccessToken, getGmailAccountEmail, googleScopeGranted, listGoogleAccounts, runWithGoogleAccount } from './runtime/connectors/gmailAccessTokenStore';
import type { ConnectorProbe } from './runtime/connectors/connectorCapability';
import { scopeGoogleExecutor, scopeGooglePrepare } from './runtime/connectors/googleAccountScope';
import { CALENDAR_EVENTS_SCOPE, createGwsCalendarExecutor, createGwsCalendarPrepare, createGwsCalendarProbe, defaultGwsCalendarConfigDir } from './runtime/connectors/gwsCalendarAdapter';
import { DRIVE_READONLY_SCOPE, createGwsDriveExecutor, createGwsDrivePrepare, createGwsDriveProbe, defaultGwsDriveConfigDir } from './runtime/connectors/gwsDriveAdapter';
import { TASKS_SCOPE, createGwsTasksExecutor, createGwsTasksPrepare, createGwsTasksProbe, defaultGwsTasksConfigDir } from './runtime/connectors/gwsTasksAdapter';
import { recordGmailDraftBinding, getGmailDraftBinding } from './domain/gmailDrafts';
import { createGmailOrganizeStore, createGmailTaskStore } from './domain/gmailChangePlans';
import { terminalNotice } from './runtime/connectors/gmailTask';
import { enqueueNotification, notificationCapability } from './domain/notificationOutbox';
import { GMAIL_MODIFY_SCOPE } from './runtime/connectors/gmailOrganize';
import { recordRuntimeEvent } from './domain/runtimeEvents';
import { configureDailyBriefRoutine, getDailyBriefRoutine } from './domain/assistantRoutine';
import type { ConnectorId } from './shared/wireTypes';
import { localRerouteEnvironment } from './runtime/autoRerouteRuntime';
import { localInstalledModels } from './runtime/escalation';
import { residentModels } from './runtime/ollamaResidency';
import { warmChatModelOnce } from './runtime/modelWarmup';
import { appList } from './runtime/appNames';
import { collectPcNow } from './runtime/pcNow';
import { KandevClient, stopStartedKandev } from './runtime/kandev/kandevClient';
import { startWorkerHost } from './runtime/kandev/workerHost';
import { hasConnectorPermission, setConnectorPermission } from './domain/connectors';
import { createCapabilityInventoryAdapter } from './runtime/capabilityInventory';
import { createPcOrganizerAdapter } from './runtime/pcOrganizer';
import { createHouseholdCapabilityAdapter } from './runtime/householdCapability';
import { createPhoneCapabilityAdapter } from './runtime/phone/phoneCapability';
import { createMediaProductionAdapter } from './runtime/mediaProduction';
import { createBlenderCapabilityAdapter } from './runtime/blenderCapability';
import { createWindowsControlsCapabilityAdapter } from './runtime/windowsControls';
import { interruptRunningMissionsOnBoot, missionsToResumeOnBoot, reopenMission, reportInterruptedMissions } from './domain/missions';
import { createWorkshopCapabilityAdapter } from './runtime/workshopCapability';
import { activeCompanionDeviceCount } from './domain/companionSync';
import { listHouseholdRoutines } from './domain/householdRoutines';
import { companionController } from './api/companionServer';
import type { ToolExecutionResult } from './runtime/toolRunner';
import { lastAsked } from './runtime/pictures/newPicture';
import { predecessorChain } from './runtime/replayGuard';
import { DbStepStore } from './runtime/toolSteps';

/**
 * Acceptance-only escape hatch: when set, the GitHub capability shells out
 * to `node <this script> <args>` instead of the real `gh` on PATH. This
 * exists only because `execFile('gh', ...)` without a shell (the real
 * `defaultExecutor` in `githubCapability.ts`) cannot resolve a PATH-scoped
 * `.cmd`/`.bat` fake `gh` on Windows: Win32 `CreateProcess` auto-appends
 * `.exe` to an extensionless command and never falls back to `.cmd`/`.bat`
 * without a shell, so a fake `gh.cmd` is silently skipped in favor of any
 * real `gh.exe` elsewhere on PATH, regardless of directory order. Invoking
 * `node <script>` sidesteps that entirely (`node.exe` is always resolvable,
 * and the fake script is passed as an explicit argument, no PATH search
 * involved) while still shelling out to a real child process with the same
 * argv/cwd/timeout/signal contract `GithubCommandExecutor` requires — this
 * swaps only the external command, never the approval/dispatch policy.
 * Unset (the default) leaves production behavior exactly as it was: the
 * real `defaultExecutor` shelling out to `gh`.
 */
function testGithubExecutorOverride(): GithubCommandExecutor | undefined {
  const scriptPath = process.env.KARKEDIKHA_TEST_GH_EXECUTOR_SCRIPT;
  if (!scriptPath) return undefined;
  return (args, opts) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [scriptPath, ...args],
        { cwd: opts.cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', timeout: opts.timeoutMs, signal: opts.signal },
        (err, stdout, stderr) => {
          const code = err && typeof (err as NodeJS.ErrnoException & { code?: number }).code === 'number'
            ? (err as unknown as { code: number }).code
            : err ? 1 : 0;
          resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? err?.message ?? ''), code });
        },
      );
    });
}

/**
 * M38: external-service capabilities (GitHub, governed research) are reached
 * through `POST /v1/capabilities/dispatch` (the extension-host Forge/legacy
 * tool-calling path) AND through `RuntimeExecutor`'s real packaged Saath Kar
 * agent loop — both dispatch the same governed decision/approval/evidence
 * path (`core/domain/capabilityDispatch.ts`), never a second authority.
 *
 * One `GovernedCapabilityRegistry` is shared by the HTTP dispatch route and
 * `RuntimeExecutor`, including the workspace adapter. Workspace reads remain
 * immediate while consequential workspace calls use `dispatchCapability`.
 * This ensures `run_command` cannot bypass durable mutation approval. It
 * exposes the pre-existing `run_command`/`read_file` definitions while routing
 * their execution through the approval-gated `dispatchCapability` path. The
 * GitHub capability
 * is registered only when a governed repository is explicitly configured —
 * an unconfigured capability is simply absent from the tool set (honest
 * absence), not a fake always-on blocker.
 */
/**
 * Jarvis Connector Foundation: unlike GitHub (opt-in, absent when
 * unconfigured), Gmail/Google Calendar/WhatsApp/Printer are the fixed
 * Everyday Tools catalog set and must always be registered so the registry
 * can truthfully report `not_configured` rather than silently omitting them
 * (see core/domain/connectors.ts).
 *
 * Gmail's `probe`/`executor` are backed by the pinned `gws` transport
 * (core/runtime/connectors/gwsGmailAdapter.ts) — see AI_OS_ARCHITECTURE.md
 * "Google Workspace CLI (`gws`) as connector transport" and "Gmail draft-bound
 * send safety" for the design. `isConfigured()` (the fixed
 * `CONNECTOR_CREDENTIAL_ENV.gmail` env var, set by Desktop only when a
 * refresh token is stored) reports whether Gmail is *connected*; the actual
 * short-lived access token used for every live `gws` call instead comes from
 * `gmailAccessTokenStore.ts`, an in-memory slot Desktop pushes into over an
 * authenticated loopback call so a token refresh never requires restarting
 * this Core process. Live calls also require `KARKEDIKHA_GWS_BIN` (the
 * pinned, digest-verified binary) to be staged. Google Calendar uses the same
 * grant and token (gwsCalendarAdapter.ts) and is usable only when Google
 * granted the calendar.events scope. WhatsApp/Printer still have no
 * `probe`/`executor` — they perform no live action; a future milestone wires
 * a real adapter behind this same seam.
 */
function buildConnectorRegistry(dataDir: string, db: CoreDatabase): Map<ConnectorId, ConnectorAdapter> {
  const fixturePath = process.env.KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH;
  let testGmailOverride: {
    isConnected: () => boolean;
    probe: () => Promise<{ ok: boolean }>;
    executor: (toolName: string, args: Record<string, unknown>) => Promise<ToolExecutionResult>;
  } | undefined;

  if (fixturePath && fs.existsSync(fixturePath)) {
    try {
      const fixtureData = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
      testGmailOverride = {
        isConnected: () => true,
        probe: async () => ({ ok: true }),
        executor: async (toolName: string, args: Record<string, unknown>): Promise<ToolExecutionResult> => {
          if (fixtureData.delayMs && typeof fixtureData.delayMs === 'number') {
            await new Promise((r) => setTimeout(r, fixtureData.delayMs));
          }
          if (toolName === 'gmail_search') {
            return {
              status: 'succeeded',
              exitCode: 0,
              output: JSON.stringify(fixtureData.search ?? { results: [] }),
            };
          }
          if (toolName === 'gmail_read_thread') {
            const threadId = String(args.threadId || '');
            const thread = fixtureData.threads?.[threadId] ?? fixtureData.threads?.default ?? { id: threadId, messages: [] };
            return {
              status: 'succeeded',
              exitCode: 0,
              output: JSON.stringify(thread),
            };
          }
          if (toolName === 'gmail_read_attachment') {
            let attId = String(args.attachmentId || '');
            // Like the real adapter: only a unique file name is resolved from the message's list (handles never by position).
            if (fixtureData.strictAttachmentIds === true && !fixtureData.attachments?.[attId]) {
              const listed = (fixtureData.search?.results ?? []).find((m: { id?: string }) => m.id === String(args.messageId || ''))?.attachments ?? [];
              const named = listed.filter((a: { filename?: string }) => a.filename && a.filename.toLowerCase() === attId.toLowerCase());
              const hit = named.length === 1 ? named[0] : undefined;
              if (hit?.id) attId = String(hit.id);
            }
            // Like Gmail: an id the fixture does not hold is an invalid token (no default attachment), so a mis-copied id fails.
            if (fixtureData.strictAttachmentIds === true && !fixtureData.attachments?.[attId]) {
              return { status: 'failed', exitCode: 1, output: 'Invalid attachment token', resultCategory: 'gmail_read_attachment_failed' } as ToolExecutionResult;
            }
            const att = fixtureData.attachments?.[attId] ?? fixtureData.attachments?.default ?? {
              filename: String(args.filename || 'contract.pdf'),
              mimeType: 'application/pdf',
              extractedText: 'Contract terms and agreement details.',
            };
            return {
              status: 'succeeded',
              exitCode: 0,
              output: JSON.stringify(att),
            };
          }
          // Saving: the fixture's own bytes, or its text as bytes.
          if (toolName === 'gmail_fetch_attachment') {
            const att = fixtureData.attachments?.[String(args.attachmentId || '')] as { base64?: string; extractedText?: string } | undefined;
            if (!att) return { status: 'failed', exitCode: 1, output: 'Invalid attachment token', resultCategory: 'gmail_save_attachment_failed' } as ToolExecutionResult;
            return deliverAttachment(String(args.saveKey || ''), Buffer.from(att.base64 ?? att.extractedText ?? '', att.base64 ? 'base64' : 'utf8'), null);
          }
          return { status: 'failed', exitCode: 1, output: `Tool ${toolName} not supported in read-only test fixture` };
        },
      };
      if (!hasConnectorPermission(db, 'gmail', 'read')) {
        setConnectorPermission(db, {
          connectorId: 'gmail',
          tier: 'read',
          granted: true,
          actor: 'test:fixture',
          // Only with KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH (a read-only test fixture on a scratch instance): no person is there to
          // grant it, and the grant reaches nothing real.
          hostVerified: true,
        });
      }
      process.env[CONNECTOR_CREDENTIAL_ENV.gmail] = 'test-fixture';
    } catch (e) {
      console.error('[core] Failed to load KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH:', e);
    }
  }

  const bindings: GwsGmailDraftBindingStore = {
    record: (content) => recordGmailDraftBinding(db, { content }),
    get: (draftId) => getGmailDraftBinding(db, draftId),
  };
  const gmailAdapterConfig: GwsGmailAdapterConfig = {
    getAccessToken: () => getGmailAccessToken(),
    getAccountEmail: () => getGmailAccountEmail(),
    configDir: defaultGwsGmailConfigDir(dataDir),
    bindings,
    organize: {
      store: createGmailOrganizeStore(db),
      tasks: createGmailTaskStore(db, (task) => {
        // A task that finished (verified in Gmail) or is stuck is the only thing worth a notification.
        const notice = terminalNotice(task, Date.now());
        if (notice) enqueueNotification(db, notice);
      }),
      notifyCapability: () => notificationCapability(db),
      // Incremental consent: inbox changes need gmail.modify, which Desktop requests only when the user opts in.
      hasModifyScope: () => googleScopeGranted(GMAIL_MODIFY_SCOPE),
      onProgress: (event) => {
        try {
          recordRuntimeEvent(db, { domain: 'connector', entityId: 'gmail', eventType: 'gmail_organize_progress', actor: 'core', metadata: { ...event } });
        } catch { /* progress is advisory; a failed event never fails the tool */ }
      },
    },
  };
  // Google Calendar rides the same OAuth grant and access token as Gmail; it is
  // only usable when Google actually granted the calendar.events scope.
  const calendarAdapterConfig = {
    getAccessToken: () => getGmailAccessToken(),
    getAccountEmail: () => getGmailAccountEmail(),
    hasCalendarScope: () => googleScopeGranted(CALENDAR_EVENTS_SCOPE),
    configDir: defaultGwsCalendarConfigDir(dataDir),
  };
  const driveAdapterConfig = {
    getAccessToken: () => getGmailAccessToken(),
    getAccountEmail: () => getGmailAccountEmail(),
    hasDriveScope: () => googleScopeGranted(DRIVE_READONLY_SCOPE),
    configDir: defaultGwsDriveConfigDir(dataDir),
  };
  const tasksAdapterConfig = {
    getAccessToken: () => getGmailAccessToken(),
    getAccountEmail: () => getGmailAccountEmail(),
    hasTasksScope: () => googleScopeGranted(TASKS_SCOPE),
    configDir: defaultGwsTasksConfigDir(dataDir),
  };
  /** The connector counts as usable when ANY connected account granted the scope; the per-account check is in the tool. */
  const anyGoogleAccountHas = (scope: string) => listGoogleAccounts().some((a) => a.scopes.includes(scope));
  /** Probe on an account that granted the scope (the main account may not have it). */
  const probeOnAccountWith = (scope: string, probe: ConnectorProbe): ConnectorProbe => (signal) => {
    const holder = listGoogleAccounts().find((x) => x.scopes.includes(scope));
    return holder ? runWithGoogleAccount(holder.accountEmail, () => probe(signal)) : probe(signal);
  };
  const registry = buildConnectorAdapters({
    gmail: {
      isConnected: testGmailOverride?.isConnected ?? (() => getGmailAccountEmail() !== null),
      probe: testGmailOverride?.probe ?? createGwsGmailProbe(gmailAdapterConfig),
      // Build 258: every Google tool call names its account (or "all" for searches); see googleAccountScope.ts.
      executor: scopeGoogleExecutor((testGmailOverride?.executor as any) ?? createGwsGmailExecutor(gmailAdapterConfig)),
      prepare: scopeGooglePrepare(createGwsGmailPrepare(gmailAdapterConfig)),
      accountKey: testGmailOverride ? () => 'fixture' : () => getGmailAccountEmail(),
    },
    google_calendar: {
      isConnected: () => getGmailAccountEmail() !== null && googleScopeGranted(CALENDAR_EVENTS_SCOPE),
      notConfiguredReason: () => (getGmailAccountEmail() !== null
        ? 'Google did not grant Calendar access for this sign-in. Disconnect and connect Google again to add it.'
        : 'Google is not connected. Connect Google to use Calendar.'),
      probe: createGwsCalendarProbe(calendarAdapterConfig),
      executor: scopeGoogleExecutor(createGwsCalendarExecutor(calendarAdapterConfig)),
      prepare: scopeGooglePrepare(createGwsCalendarPrepare(calendarAdapterConfig)),
    },
    // Build 261: Drive (read-only) and Google Tasks on the same per-account token; each needs its own scope, which the
    // owner turns on per account (Connections → Google → "Enable Drive & Tasks").
    google_drive: {
      isConnected: () => getGmailAccountEmail() !== null && anyGoogleAccountHas(DRIVE_READONLY_SCOPE),
      notConfiguredReason: () => (getGmailAccountEmail() !== null
        ? 'Google Drive is not enabled for any connected Google account. Connections → Google → "Enable Drive & Tasks".'
        : 'Google is not connected. Connect Google to use Drive.'),
      probe: probeOnAccountWith(DRIVE_READONLY_SCOPE, createGwsDriveProbe(driveAdapterConfig)),
      executor: scopeGoogleExecutor(createGwsDriveExecutor(driveAdapterConfig)),
      prepare: scopeGooglePrepare(createGwsDrivePrepare()),
    },
    google_tasks: {
      isConnected: () => getGmailAccountEmail() !== null && anyGoogleAccountHas(TASKS_SCOPE),
      notConfiguredReason: () => (getGmailAccountEmail() !== null
        ? 'Google Tasks is not enabled for any connected Google account. Connections → Google → "Enable Drive & Tasks".'
        : 'Google is not connected. Connect Google to use Google Tasks.'),
      probe: probeOnAccountWith(TASKS_SCOPE, createGwsTasksProbe(tasksAdapterConfig)),
      executor: scopeGoogleExecutor(createGwsTasksExecutor(tasksAdapterConfig)),
      prepare: scopeGooglePrepare(createGwsTasksPrepare(tasksAdapterConfig)),
    },
  });
  if (testGmailOverride) {
    registry.get('gmail')?.probeHealth().catch(() => {});
  }
  return registry;
}

function buildCapabilityRegistry(dataDir: string, db: CoreDatabase, connectors: Map<ConnectorId, ConnectorAdapter>, scout: IntelligenceScout, broadcaster?: EventBroadcaster): GovernedCapabilityRegistry {
  const research = createResearchCapabilityAdapter({ readPage: (url) => readPublicPage(url) });
  const githubRepository = process.env.KARKEDIKHA_GITHUB_REPOSITORY;
  const github = githubRepository
    ? createGithubCapabilityAdapter({ repository: githubRepository, cwd: dataDir, executor: testGithubExecutorOverride() })
    : undefined;
  // M39: one shared memory adapter lets the HTTP route and RuntimeExecutor
  // reach one governed memory capability and approval authority.
  const memory = createMemoryCapabilityAdapter({ db });
  // Directive P3: discovered (setting, local-integrations.json, or the developer layout on any drive); the adapter
  // reports "not configured" honestly when no Studio is installed.
  const imageStudioRoot = findIntegrationHome('imagestudio', 'app.py')
    ?? process.env.KARKEDIKHA_IMAGE_STUDIO_ROOT
    ?? path.join(os.homedir(), 'ImageGeneration');
  // Another local Studio port (an isolated test profile); anything that is not loopback HTTP is ignored.
  const imageStudioUrl = (() => {
    const value = process.env.KARKEDIKHA_IMAGE_STUDIO_URL?.trim();
    if (!value) return undefined;
    try { const u = new URL(value); return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) ? value : undefined; } catch { return undefined; }
  })();

  // n8n (local, through its instance-level MCP server): four allowlisted tools; runs ask for approval unless the workflow is tagged pandesh-readonly.
  const n8n = createN8nCapabilityAdapter();
  const registry: GovernedCapabilityRegistry = new GovernedCapabilityRegistry()
    .register(createWorkspaceCapabilityAdapter())
    .register(research)
    .register(memory)
    .register(createImageStudioCapabilityAdapter({
      db,
      studioRoot: imageStudioRoot,
    // Build 288: ComfyUI / Image Studio down → start the service the owner registered (Software & Services), then continue.
    services: {
      find: (match: RegExp) => findRegisteredService(sharedProjectPortsController(dataDir), match),
      start: (id: string) => sharedProjectPortsController(dataDir).start(id),
    },
      ...(imageStudioUrl ? { baseUrl: imageStudioUrl } : {}),
      // Pandesh keeps the images it generated through ComfyUI in its OWN data
      // directory: they are Core artifacts with durable ids, and they must
      // survive a restart of either Core or the desktop app.
      outputDir: path.join(dataDir, 'comfyui-output'),
      personFolders: () => userFolders(),
      // A local vision model checks each generated picture against the request (and drives one retry of a change it misses).
      inspectImage: createLocalVisionInspector(),
    }))
    // Editing a picture that is there: background away, one thing recoloured, removed or replaced.
    .register(createPictureEditAdapter({ db, dataDir, inspectImage: createLocalVisionInspector(), services: { find: (match: RegExp) => findRegisteredService(sharedProjectPortsController(dataDir), match), start: (id: string) => sharedProjectPortsController(dataDir).start(id) } }))
    .register(createBrowserCapabilityAdapter({ browserBin: resolveHostBrowserBin(), db, previewDir: path.join(dataDir, 'activity-previews', 'browser'), dataDir }))
    .register(createComputerUseCapabilityAdapter({ dataDir, inspectImage: createLocalVisionInspector() }))
    .register(createOperatorCapabilityAdapter({ dataDir, personChromeDir: personChromeDir(), inspectImage: createLocalVisionInspector(), lastAsked: (conversation) => lastAsked(db, conversation), stepStore: (attemptId) => new DbStepStore(db, [attemptId, ...predecessorChain(db, attemptId)]) }))
    .register(createHermesSkillCapabilityAdapter())
    .register(createWeatherCapabilityAdapter())
    .register(n8n)
    .register(createPluginCapabilityAdapter({ db, dataDir }))
    .register(createFilesystemCapabilityAdapter())
    .register(createNetworkDriveCapabilityAdapter())
    .register(createSystemManagementCapabilityAdapter())
  .register(createPortManagementCapabilityAdapter({ dataDir }))
  .register(createIntelligenceScoutCapabilityAdapter({ dataDir, db, scout }))
    .register(createCapabilityInventoryAdapter({
      db, connectors,
      pcNow: () => collectPcNow({ db, connectors, toolHealth: () => ({ total: registry.definitions().length, health: registry.healthSnapshot() }) }),
      companionDevices: () => activeCompanionDeviceCount(db),
      scheduledRoutines: () => listHouseholdRoutines(db, 0).filter((r) => r.enabled).length,
    }))
    .register(createPcOrganizerAdapter({ db }))
    .register(createPhoneCapabilityAdapter())
    .register(createHouseholdCapabilityAdapter({ db, dataDir, connectorRegistry: connectors }))
    .register(createDocumentToolsAdapter({ downloadsDir: path.join(dataDir, 'downloads'), dataDir }))
    .register(createRevenueCapabilityAdapter({ dataDir }))
    .register(createOllamaManagementAdapter({ db }))
    .register(createMediaProductionAdapter({ inspectImage: createLocalVisionInspector(), dataDir, db }))
    // Blender, headless through bpy: projects, renders and exports in the selected folder, each checked by reopening the files.
    .register(createBlenderCapabilityAdapter({ dataDir, inspectImage: createLocalVisionInspector() }))
    // Volume, brightness, media keys and playing music or a video, each read back from Windows (core/runtime/windowsControls.ts).
    .register(createWindowsControlsCapabilityAdapter({ dataDir }))
    // My Bots: Hermes profiles that read with Core's own sources and report; never an acting tool (core/runtime/bots).
    .register(createBotCapabilityAdapter({ db, dataDir, connectorRegistry: connectors, broadcaster }))
    // The Workshop: versions are Core artifacts; a view command must reach the window while the tool waits for its answer.
    .register(createWorkshopCapabilityAdapter({ db, dataDir, publish: broadcaster ? (event) => broadcaster.publishRuntime(event) : undefined }));
  // The plan capability reads the registry it is registered in (it checks a
  // declared plan against the capabilities that really exist), so it is
  // added last.
  // Learn n8n's real health without blocking anything (never in tests: no PowerShell child, no network).
  if (!process.env.VITEST) n8n.probeHealth().catch(() => {});
  registry.register(createExecutionPlanAdapter({ db, registry }));
  registry.register(createWishCapabilityAdapter({ db, dataDir }));
  if (github) {
    registry.register(github);
  }
  for (const adapter of connectors.values()) {
    registry.register(adapter);
  }
  return registry;
}

// Baked in at build time by esbuild.core.js via a `define` replacement. core/index.ts is only
// ever executed as the bundled out-core/core.js (spawned as a detached child process — see
// core/test/coreProcess.test.ts); it is never imported directly by any test or dev-time runner.
// A `require('../package.json')` fallback was tried here previously and is deliberately not
// used: even guarded behind a dead `typeof` branch, esbuild's bundler still resolves and inlines
// the entire package.json (including the "scripts" section, full of internal harness file paths)
// into the shipped Core bundle before minification can prove the branch unreachable.
declare const __KARKEDIKHA_CORE_VERSION__: string | undefined;

function resolveCoreVersion(): string {
  return typeof __KARKEDIKHA_CORE_VERSION__ !== 'undefined' ? __KARKEDIKHA_CORE_VERSION__ : '0.0.0-dev';
}

function redactedLog(message: string): void {
  // Never write the token or full Authorization headers here; this is the only logging surface
  // for the Core process (stdio is 'ignore' when spawned detached in production, so in practice
  // this only matters for the manual/dev launch path and diagnostics).
  // eslint-disable-next-line no-console
  console.log(`[karkedikha-core ${new Date().toISOString()}] ${message}`);
}

// Last words. Node ends the process on an uncaught exception (and on an unhandled rejection, which it raises as one);
// this only adds one dated, bounded line saying which of the two it was, written before Node prints its own trace.
// It is a monitor, not a handler: it cannot keep a Core in an unknown state alive.
process.on('uncaughtExceptionMonitor', (err, origin) => {
  const text = err instanceof Error ? err.stack ?? err.message : String(err);
  const token = process.env.KARKEDIKHA_CORE_TOKEN;
  // The token is removed first and the text cut second: cutting first could leave part of a token at the end.
  redactedLog(`fatal ${origin}, the Core is exiting: ${(token ? text.split(token).join('[token]') : text).slice(0, 2000)}`);
});

async function main(): Promise<void> {
  const token = process.env.KARKEDIKHA_CORE_TOKEN;
  if (!token) {
    console.error(`[karkedikha-core ${new Date().toISOString()}] KARKEDIKHA_CORE_TOKEN is not set; refusing to start unauthenticated.`);
    process.exit(1);
  }

  const dataDir = resolveDataDir();
  configureWhereabouts(dataDir);
  const paths = resolvePaths(dataDir);
  const coreVersion = resolveCoreVersion();
  const startedAt = new Date().toISOString();

  const instanceId = crypto.randomUUID();

  // Build 236 review (final P0): ATOMICALLY take this profile's lock file BEFORE the database is opened. Of two Cores
  // starting at once exactly one ever opens, migrates, backs up or prunes it; the other exits having opened nothing.
  // A lock copied from another profile (a Build 160 one names no directory) is recognised by asking the live Core it
  // names which directory it serves; a dead owner's lock is taken over by exactly one starter.
  const lockForeign = await findForeignLiveOwners({ lockFilePath: paths.lockFilePath, discoveryRecordPath: paths.discoveryRecordPath, token: token as string, dataDir })
    .catch(() => new Set<string>());
  const lock = acquireLockFile({ lockFilePath: paths.lockFilePath, instanceId, apiVersion: CORE_API_VERSION, coreVersion, dataDir, foreignInstanceIds: lockForeign });
  if (!lock.acquired) {
    console.log(`[karkedikha-core ${new Date().toISOString()}] another Core instance already owns this database (${lock.reason}); exiting before opening it`);
    process.exit(0);
    return;
  }

  let db: CoreDatabase;
  try {
    const opened = openCoreDatabase(paths.databasePath, { backupDir: paths.migrationBackupDir });
    db = opened.db;
    if (opened.preMigrationBackup) {
      console.log(`[karkedikha-core ${new Date().toISOString()}] database upgraded (migrations ${opened.migrationsApplied.join(', ')}); the previous schema was backed up first to ${opened.preMigrationBackup}`);
    }
  } catch (err) {
    if (err instanceof CoreDatabaseFailedError) {
      console.error(`[karkedikha-core ${new Date().toISOString()}] database_failed: ${err.diagnosticReason}`);
    } else {
      console.error(`[karkedikha-core ${new Date().toISOString()}] database_failed: unexpected error opening database`, err);
    }
    removeLockFile(paths.lockFilePath);
    process.exit(CORE_EXIT_DATABASE_FAILED);
    return;
  }

  configureFileCommits({ dataDir });
  // A write to a person's file that a crash interrupted: put its file back or settle its undo record (nothing pending: nothing written).
  try { recoverPendingWrites(dataDir); } catch (err) { console.warn('[karkedikha-core] interrupted writes were not recovered:', err instanceof Error ? err.message : err); }

  // Build 334: the confined command runner. The launcher is compiled once into <data dir>\bin in the background; a turn that
  // starts before it is ready (or without it) simply keeps asking, exactly as before. PANDESH_CONFINED_RUNNER=off turns it off.
  if (process.env.PANDESH_CONFINED_RUNNER !== 'off') {
    setConfinedRunnerProbe(confinedRunnerAvailable);
    void configureConfinedRunner({ dataDir }).then((status) => {
      console.log(`[karkedikha-core ${new Date().toISOString()}] confined command runner: ${status.available ? 'ready' : `unavailable (${status.reason ?? 'unknown'}); commands keep asking`}`);
    }).catch(() => { /* never into a turn */ });
  }

  const broadcaster = new EventBroadcaster();
  const requestedPort = process.env.KARKEDIKHA_CORE_PORT ? Number(process.env.KARKEDIKHA_CORE_PORT) : undefined;
  const connectorRegistry = buildConnectorRegistry(dataDir, db);
  if (process.env.KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH) {
    await connectorRegistry.get('gmail')?.probeHealth().catch(() => {});
  }
  // One Intelligence Scout instance is shared by the capability the model
  // reaches and the scheduler that fires a watch, so both see the same
  // durable watch list and the same last-seen versions.
  const scout = createIntelligenceScout({ dataDir });
  const capabilityRegistry = buildCapabilityRegistry(dataDir, db, connectorRegistry, scout, broadcaster);

  // The daily brief routine is NOT created here.
  //
  // A proactive routine that speaks to the user on its own schedule is
  // something the user has to ask for: an assistant that starts reporting
  // every morning because it was installed is not a personal assistant, it
  // is a notification nobody consented to. The routine is created when the
  // operator asks for it — `configureDailyBriefRoutine`, driven by Home →
  // "Daily brief" — and it stays off until then. The follow-up check is
  // different: it only ever acts on a promise the user actually made, so it
  // needs no separate consent.

  const bundleHash = hashCoreBundle(process.argv[1]);
  const api = await startApiServer({
    db,
    token,
    broadcaster,
    dataDir,
    // The packaged Saath Kar loop and direct capability API share one
    // registry and therefore one workspace-mutation approval boundary.
    executorOptions: { dataDir, governedCapabilities: capabilityRegistry, connectorRegistry, rerouteEnvironment: localRerouteEnvironment, escalationInventory: () => localInstalledModels(), escalationResidency: () => residentModels() },
    capabilityRegistry,
    connectorRegistry,
    scout,
    scheduler: true,
    // Build 236 (F2/F6): no loop runs and no route answers until this Core holds the singleton lock (below).
    deferLoops: true,
    port: requestedPort,
    coreInfo: (): CoreInfo => ({
      coreVersion,
      apiVersion: CORE_API_VERSION,
      instanceId,
      startedAt,
      nodeVersion: process.version,
      electronVersion: process.versions.electron ?? null,
      dataDir,
      bundleHash,
    }),
    onShutdown: (intent) => {
      redactedLog(`authenticated shutdown requested (intent: ${intent}), exiting`);
      shutdown(intent).finally(() => process.exit(0));
    },
  });

  // A profile copied while its Core ran carries that Core's lock, discovery
  // record and database claim. They name a live process that serves ANOTHER
  // directory; it must neither block this Core nor be mistaken for its owner.
  const foreignInstanceIds = await findForeignLiveOwners({
    lockFilePath: paths.lockFilePath,
    discoveryRecordPath: paths.discoveryRecordPath,
    db,
    token: token as string,
    dataDir,
  }).catch(() => new Set<string>());
  // What the lock-file check proved before the database was opened still holds: this process has since replaced that
  // lock, so the copied owner it named can no longer be probed through it (the launcher may also have dropped the
  // copied discovery record).
  for (const id of lockForeign) foreignInstanceIds.add(id);
  if (foreignInstanceIds.size > 0) {
    redactedLog(`ignoring ${foreignInstanceIds.size} lock/claim record(s) copied from another profile's running Core`);
  }

  // The second layer: this process already holds the lock file (taken before the database was opened); now the
  // authoritative database claim. Losing it releases the lock file.
  const singleton = claimSingletonDatabase({ lockFilePath: paths.lockFilePath, db, record: lock.record, dataDir, foreignInstanceIds });

  if (!singleton.acquired) {
    redactedLog(`another Core instance already owns this database (${singleton.reason}); exiting`);
    await api.close();
    db.close();
    process.exit(0);
    return;
  }

  const singletonHandle = singleton.handle;
  singletonHandle.setPort?.(api.port);
  singletonHandle.startHeartbeat();

  // Build 236 (F2/F6): every boot reconciliation runs only now that this Core owns the database. A Core that lost the race
  // above exited without touching attempts, missions, routine runs, grants or task copies.
  try {
    const settled = settleAttemptsOnBoot(db);
    if (settled.length > 0) {
      redactedLog(`boot reconciliation: settled ${settled.length} attempt(s) whose owner is gone, without replay (${settled.map((a) => `${a.attemptId}:${a.previousStatus}->${a.outcome}${a.unknownTools ? ` (${a.unknownTools} unknown)` : ''}`).join(', ')})`);
    }
  } catch (err) {
    redactedLog(`boot reconciliation: settlement failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const anchors = settleIdleCapabilityAnchorsOnBoot(db);
    if (anchors.length > 0) redactedLog(`boot reconciliation: closed ${anchors.length} idle conversation capability anchor(s)`);
  } catch (err) {
    redactedLog(`boot reconciliation: anchor settlement failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const purged = purgeExpiredResearchContent(db);
    if (purged > 0) redactedLog(`research provenance: cleared the stored text of ${purged} source(s) past retention`);
  } catch (err) {
    redactedLog(`research provenance: retention purge failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Bounded retention of the bridge's private task copies: at start and every hour. Unresolved changes are kept as one patch; running tasks are never touched.
  const sweepWorkspaces = () => { try { const r = sweepTaskWorkspaces(db, dataDir); if (r.removed.length || r.expiredPatches.length) redactedLog(`task copies: removed ${r.removed.length} (${Math.round(r.bytesFreed / 1048576)} MB), kept ${r.retainedPatches.length} patch(es), expired ${r.expiredPatches.length} old patch(es)`); } catch { /* a database from before the bridge */ } };
  sweepWorkspaces();
  const sweepTimer = setInterval(sweepWorkspaces, 3600_000);
  sweepTimer.unref();
  const prunePollKeys = () => { try { const pruned = pruneOfferPollKeys(db); if (pruned > 0) redactedLog(`idempotency: removed ${pruned} poll replay record(s) older than a day`); } catch (err) { redactedLog(`idempotency prune failed: ${err instanceof Error ? err.message : String(err)}`); } };
  prunePollKeys();
  const pruneTimer = setInterval(prunePollKeys, 3600_000);
  pruneTimer.unref();
  // Build 262: load the last chat model once, 10 s after start, so the first message after a restart is not an 18 s load.
  // Skips itself when a turn runs, Ollama holds a model or the GPU lacks room (modelWarmup.ts). Off in tests and with KARKEDIKHA_WARMUP=0.
  if (!process.env.VITEST && process.env.KARKEDIKHA_WARMUP !== '0') {
    // Build 277: at Windows login Ollama often starts after Core ("warm-up skipped: Ollama did not answer" at 10 s), and the first Room
    // reply then waited minutes for the model to load. Try again every 15 s while Ollama is not up yet, at most 20 times (5 min).
    const warm = (attempt: number) => {
      void warmChatModelOnce(db)
        .then(({ decision, result }) => {
          if (!decision.warm && /did not answer/i.test(decision.reason) && attempt < 20) { const t = setTimeout(() => warm(attempt + 1), 15_000); t.unref(); return; }
          redactedLog(decision.warm ? `warm-up: ${decision.model} ${result?.ok ? `loaded in ${result.durationMs} ms` : `not loaded (${result?.error ?? 'unknown'})`}${attempt ? ` (after ${attempt} retr${attempt === 1 ? 'y' : 'ies'} waiting for Ollama)` : ''}` : `warm-up skipped: ${decision.reason}`);
        })
        .catch((err) => redactedLog(`warm-up failed: ${err instanceof Error ? err.message : String(err)}`));
    };
    const warmTimer = setTimeout(() => warm(0), 10_000);
    warmTimer.unref();
    // The installed apps, read once after start (names only, in memory), so the first "open ..." does not wait for Windows.
    if (process.platform === 'win32') setTimeout(() => { void appList().catch(() => undefined); }, 15_000).unref();
    // Build 277: start the worker coordinator (Kandev) once after start, so the first Room request does not wait for it and its agent
    // probe ("claude is not usable in Kandev: probing"). Nothing runs in it; a PC without the launcher just logs why.
    if (process.env.KARKEDIKHA_KANDEV_AUTOSTART !== '0') {
      const kandevTimer = setTimeout(() => {
        // Build 278: through workerHost, so the Room can show whether workers are ready and who started Kandev.
        void startWorkerHost(new KandevClient()).then((s) => redactedLog(s.state === 'ready'
          ? `kandev: ready for worker agents (${s.startedBy === 'pandesh' ? 'started by Pandesh' : 'already running when Pandesh started'})`
          : `kandev: not started (${s.detail ?? s.state})`));
      }, 20_000);
      kandevTimer.unref();
    }
  }
  // Build 235: authority no person decided in the app (granted by a token client before the boundary existed) is withdrawn.
  try {
    const sweep = retireUnprovenGrants(db);
    const n = sweep.connectorPermissions.length + sweep.autoChats.length + sweep.standingAuthorizations.length + sweep.missionAuthorizations.length;
    if (n) redactedLog(`grant provenance: withdrew ${sweep.connectorPermissions.length} connector permission(s), ${sweep.autoChats.length} Auto chat(s), ${sweep.standingAuthorizations.length} standing authorization(s), ${sweep.missionAuthorizations.length} mission authorization(s) with no person decision on record`);
  } catch (err) { redactedLog(`grant provenance sweep failed: ${err instanceof Error ? err.message : String(err)}`); }
  // A mission that was running when Core stopped has no runner now: mark it interrupted (it can be continued).
  try { const stopped = interruptRunningMissionsOnBoot(db); if (stopped.length) redactedLog(`boot reconciliation: ${stopped.length} mission(s) were running at shutdown and are now marked interrupted`); } catch { /* a database from before missions */ }
  // Only now: the scheduler, the background, bridge, dev-story and follow-up loops, cancellation recovery, and every route.
  api.startLoops();
  // Build 333: a mission a restart interrupted continues on its own, once, when the person approved it for unattended file
  // work (missionsToResumeOnBoot). Bounded: the count is written with the reopening, so a second start finds nothing to do.
  try {
    for (const id of missionsToResumeOnBoot(db)) {
      try { reopenMission(db, id, { automatic: true }); api.executor.missions().start(id); redactedLog(`boot reconciliation: mission ${id} continues from its first unfinished step (automatic, once)`); }
      catch (err) { redactedLog(`boot reconciliation: mission ${id} was not continued: ${err instanceof Error ? err.message : String(err)}`); }
    }
    for (const id of reportInterruptedMissions(db)) redactedLog(`boot reconciliation: mission ${id} stays interrupted; the person was told how to continue it`);
  } catch { /* a database from before missions */ }
  // A long job that was going on by itself when Core stopped (keepGoing.ts): its round is taken up again or closed with its
  // report. One decision per round is on record, so a second start finds nothing to do.
  try { const rounds = api.executor.keepGoingTick(); if (rounds.length) redactedLog(`boot reconciliation: ${rounds.length} round(s) of a long job continue after the restart`); } catch (err) { redactedLog(`boot reconciliation: long jobs were not looked at: ${err instanceof Error ? err.message : String(err)}`); }

  // Reap host browsers left behind when a previous Core process crashed. Uses
  // the existing browser lifecycle (process records + killProcessTree) so a
  // session never outlives the Core that governs its network guard.
  try {
    const reaped = reapOrphanedBrowsers(dataDir);
    if (reaped.reaped > 0) redactedLog(`browser recovery: reaped ${reaped.reaped} orphaned browser process(es)${reaped.errors.length ? ` (${reaped.errors.join('; ')})` : ''}`);
  } catch (err) {
    redactedLog(`browser recovery: failed to reap orphaned browsers: ${err instanceof Error ? err.message : String(err)}`);
  }

  // The same for programs a job left running in the background. Not waited for: the start of Pandesh does not hang on it.
  const endLeftovers = async (triesLeft: number): Promise<void> => {
    const r = await startLeftovers({ file: path.join(dataDir, 'running-commands.json'), identities: (pids) => liveIdentities(pids), below: async (pid) => (await captureProcessTree(pid)).descendants, kill: defaultKillTree });
    if (r.ended) redactedLog(`command recovery: ended ${r.ended} program(s) that a cut-off Pandesh had left running`);
    if (r.unseen && triesLeft > 0) setTimeout(() => { void endLeftovers(triesLeft - 1).catch(() => undefined); }, 60_000).unref();
  };
  void endLeftovers(2).catch(() => undefined);

  // Register this Core instance as a Pandesh-managed service so launcher and
  // port tools can discover its endpoint and prove ownership (PID + start).
  let bootPortManager: ReturnType<typeof createPortProcessManager> | null = null;
  try {
    const portManager = createPortProcessManager({ dataDir });
    bootPortManager = portManager;
    // The starters outside the workload list (Hermes gateway, ComfyUI for video, the operation driver, OpenCode)
    // record their launches through this manager.
    setServiceLaunchRecorder({ manager: portManager, log: redactedLog });
    portManager.register({
      name: 'karkeDikha-core',
      port: api.port,
      pid: process.pid,
      ownedByPandesh: true,
      executable: process.execPath,
      // The unauthenticated liveness route; `/health` requires the bearer token.
      healthUrl: `http://127.0.0.1:${api.port}/v1/health`,
      // The real start time of this process, not "now": a recorded value that
      // was never true would make the PID-reuse guard unreliable.
      processStartMs: Date.now() - Math.round(process.uptime() * 1000),
    });
    // Ownership PROVENANCE. The registry flag above only records a claim;
    // this durable record is the evidence that Pandesh itself started this
    // process, and it is what the shared ownership boundary checks before it
    // is ever allowed to terminate anything. Only trusted internal code
    // writes provenance — a model-reachable registration cannot.
    portManager.recordOwnership({
      pid: process.pid,
      creationTimeMs: Date.now() - Math.round(process.uptime() * 1000),
      executablePath: process.execPath,
      source: 'core:boot',
    });
    // Launch records of processes that are gone or replaced (a recycled pid) are dropped; a live one never is. Not awaited
    // and bounded (see pruneStale): boot does not wait on process identity lookups.
    void portManager.pruneLaunchRecords().then((r) => {
      if (r.removed.length > 0) redactedLog(`ownership ledger: dropped ${r.removed.length} record(s) of processes that are gone, ${r.kept} kept${r.deferred ? `, ${r.deferred} not yet checked` : ''}`);
    }).catch((err) => redactedLog(`ownership ledger: prune failed: ${err instanceof Error ? err.message : String(err)}`));
    // Session services an earlier Core of this profile started and left running (a crash, or a restart for an
    // upgrade) become this Core's services: they are in use again, not orphans. Not awaited: boot does not wait on
    // process identity lookups. Nothing is started or stopped here.
    void portManager.reclaimSessionServices().then((r) => {
      if (r.reclaimed.length > 0) redactedLog(`session services: took over ${r.reclaimed.length} left running by an earlier Core (${r.reclaimed.join(', ')})`);
      for (const l of r.left) redactedLog(`session services: ${l.name} not taken over: ${l.reason}`);
    }).catch((err) => redactedLog(`session services: take-over check failed: ${err instanceof Error ? err.message : String(err)}`));
  } catch (err) {
    redactedLog(`port manager registration failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  await writeDiscoveryRecord(paths.discoveryRecordPath, {
    pid: process.pid,
    port: api.port,
    apiVersion: CORE_API_VERSION,
    coreVersion,
    instanceId,
    startedAtIso: startedAt,
  });

  const wsHandle = attachWsServer({
    httpServer: api.server,
    token,
    broadcaster,
    instanceId,
    latestSequence: () => latestSequence(db),
  });

  // The registration above is recorded as "starting". One health check, now that the Core is published and serving,
  // settles it; not awaited, so start never waits on it.
  void bootPortManager?.healthCheck('karkeDikha-core')
    .then((r) => { if (!r.healthy) redactedLog(`port manager: own health check after start: ${r.reason ?? 'not healthy'}`); })
    .catch((err) => redactedLog(`port manager: own health check after start failed: ${err instanceof Error ? err.message : String(err)}`));

  // The JUGAAD phone listener: off unless the person turned phone sync on (companion-sync.json).
  const companion = companionController(db, dataDir, redactedLog);
  // Not awaited: DPAPI runs in a PowerShell child and took ~50 s on Build 181's first starts. Phone sync starts when it is
  // ready; Core is usable from the moment it listens.
  void companion.apply().catch((err) => redactedLog(`companion: ${err instanceof Error ? err.message : String(err)}`));
  watchEventLoopStalls(redactedLog, { label: 'core', explain: true });
  // A freeze is reported while it lasts (from a worker thread), naming the child process that holds the loop.
  // Optional: when a worker cannot be created (low memory, code generation disallowed), Core runs on without it.
  startFrozenLoopWatchdogSafely(redactedLog, { label: 'core' });
  // The first turn gets a GPU answer without waiting (nvidia-smi runs asynchronously, never on the turn path).
  warmGpuDetection();

  redactedLog(
    `listening on 127.0.0.1:${api.port}, instance ${instanceId}, coreVersion ${coreVersion}, bundleHash ${bundleHash ?? 'unknown'}, apiVersion ${CORE_API_VERSION}, node ${process.version}, electron ${process.versions.electron ?? 'n/a'}, dataDir ${dataDir}`,
  );

  // One shutdown, one promise: a second request (a second signal, or a signal after the authenticated request) waits
  // for the same shutdown. Returning at once let its caller exit the process while work was still being drained.
  // The intent belongs to the request that started the shutdown: a later request waits for the same shutdown and
  // cannot change it (an upgrade or a signal never becomes a quit). Nothing acts on it yet; it is recorded.
  let shutdownPromise: Promise<void> | null = null;
  let shutdownIntent: CoreShutdownIntent = 'unknown';
  function shutdown(intent: CoreShutdownIntent = 'unknown'): Promise<void> {
    if (!shutdownPromise) {
      shutdownIntent = intent;
      shutdownPromise = runShutdown();
    }
    return shutdownPromise;
  }
  async function runShutdown(): Promise<void> {
    // Build 236 (F3): nothing new starts; work in flight (a Gmail write included) gets a bounded grace to finish; what is
    // still running is settled as Interrupted (resumable, open tool calls unknown), missions as interrupted; then aborted.
    redactedLog(`shutdown: started, intent ${shutdownIntent}`);
    try {
      api.beginShutdown();
      const r = await drainAndSettle({ db, executor: api.executor, graceMs: 30_000, unwindMs: 5_000 });
      redactedLog(`shutdown: ${r.drained ? 'all work finished' : 'grace period ended with work in flight'}; settled ${r.settled.filter((s) => s.outcome !== 'skipped').length} attempt(s) as interrupted, ${r.missions.length} mission(s) interrupted, ${r.aborted} execution(s) aborted`);
    } catch (err) {
      redactedLog(`shutdown: settlement failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    wsHandle.close();
    await companion.close().catch(() => undefined);
    await closeAllBrowserSessions();
    // Commands that went on in the background end with the app.
    await stopPlugins().catch(() => 0);
    const commands = await stopRunningCommands();
    if (commands > 0) redactedLog(`shutdown: ${commands} background command(s) stopped`);
    // This Core's own operation-driver children: only this process can talk to them, so they are ended here when
    // they are idle (work was drained above). A busy or starting one is left and named.
    try {
      const drivers = stopIdleDriverClients();
      if (drivers.stopped > 0 || drivers.left.length > 0) redactedLog(`shutdown: operation driver: ${drivers.stopped} stopped${drivers.left.length ? `, left running: ${drivers.left.join('; ')}` : ''}`);
    } catch (err) {
      redactedLog(`shutdown: operation driver could not be stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
    // The Kandev this Core started (not one that was already running) goes with it, whole tree, after its identity is
    // verified again. Otherwise it outlives Core, keeps its inherited sockets, and the next Pandesh adopts it.
    try {
      const line = await stopStartedKandev();
      if (line) redactedLog(`shutdown: ${line}`);
    } catch (err) {
      redactedLog(`shutdown: Kandev could not be stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Session services are reported, not stopped: none of them offers a "stop if idle" operation yet, and a forced
    // stop could end work Pandesh cannot see. The next Core of this profile takes them over at boot. The manager from
    // boot is reused: making one reconciles and writes the registry, and this is a read.
    try {
      const left = bootPortManager?.sessionServices() ?? [];
      if (left.length > 0) redactedLog(`shutdown: ${left.length} session record(s) with a running pid left as they are, no safe stop is available for them: ${left.map((s) => `${s.name} (port ${s.port}, pid ${s.pid})`).join(', ')}`);
    } catch (err) {
      redactedLog(`shutdown: session services could not be listed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await api.close();
    singletonHandle.release();
    removeDiscoveryRecord(paths.discoveryRecordPath);
    db.close();
  }

  process.on('SIGTERM', () => shutdown().finally(() => process.exit(0)));
  process.on('SIGINT', () => shutdown().finally(() => process.exit(0)));
}

main().catch((err) => {
  console.error(`[karkedikha-core ${new Date().toISOString()}] fatal startup error:`, err);
  process.exit(1);
});
