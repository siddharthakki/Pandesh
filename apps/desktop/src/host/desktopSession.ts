import * as fs from 'node:fs';
import { isNewProfile, migrationStamp, shouldMigrateSetup } from './setupProfile';
import { coreDetailWithModelNote, modelMissingMessage, noEngineMessage, noModelMessage, noVisionModelMessage } from './setupMessages';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CoreLauncher, defaultCorePath, noteCoreShutdownRequest } from '../../../../src/core-client/CoreLauncher';
import { CoreApiError, CoreClient, type StopState } from '../../../../src/core-client/CoreClient';
import { callUntilCoreAnswers } from './stopRetry';
import { discardForeignDiscoveryRecord, probeOwnedCore, shutdownRequestBody } from '../../../../src/core-client/coreOwnership';
import type { RuntimeEventRecord, RuntimeTokenFrame, ConnectorId, ConnectorStatus, ApprovalRecord, CapabilityDispatchResult, CoreShutdownIntent } from '../../../../core/shared/wireTypes';
import {
  assertLocalModelInstalled,
  buildDesktopCoreExtraEnv,
  listInstalledOllamaModels,
  OPENROUTER_NOT_READY_MESSAGE,
  OPENROUTER_OFFICIAL_API_BASE,
  OPENROUTER_SUBMISSION_READY,
  requireOpenRouterSelection,
  resolveDesktopProviderConfig,
  resolveLegacyModelForMigration,
  resolveOpenRouterConfig,
  type DesktopProviderConfig,
} from './desktopConfig';
import {
  clearOpenRouterApiKey,
  loadOpenRouterApiKey,
  openRouterApiKeyPresent,
  storeOpenRouterApiKey,
  tryElectronSecretBox,
} from './openRouterCredential';
import { buildConnectorCredentialEnv, storeConnectorCredential, clearConnectorCredential } from './connectorCredentials';
import { createPortProcessManager } from '../../../../core/runtime/portManager';
import { CLOUD_PUBLIC_TEXT_SYSTEM_PROMPT, decideCloudPublicText } from '../../../../core/runtime/cloudPublicText';
import {
  isCloudOff,
  loadCloudSettings,
  saveCloudSettings,
} from './cloudProviderSettings';
import { cloudListingIsStale, loadCloudListings, saveCloudListings } from './cloudListingCache';
import { CredentialVault, defaultCredentialBackend, listBackupProviders, type CredentialStatus } from './credentialVault';
import { GmailTokenManager, type GmailConnectionStatus } from './gmailTokenManager';
import { GoogleExtraAccounts } from './googleExtraAccounts';
import {
  clearStoredGoogleOAuthClient,
  maskGoogleClientId,
  parseGoogleClientSecretJson,
  resolveGoogleOAuthClient,
  storeGoogleOAuthClient,
  validateGoogleOAuthClientInput,
  type GoogleOAuthClientSource,
} from './googleOAuthClientStore';
import { classifyGoogleError } from './googleErrorGuide';
import { GOOGLE_CALENDAR_SCOPE, GMAIL_MODIFY_SCOPE, googleServicesOf, type GoogleService } from './gmailOAuth';
import { routeSendWhileRunning, wordForCard } from './composerRouting';
import { AttachmentStaging, type StagedAttachmentView } from './desktopAttachments';
import { chooseVisionModel, fetchOllamaVisionModels, visionSelectionEvidence } from './desktopVision';
import { readSelectedModel, writeSelectedModel } from './desktopModelSelection';
import { readSelectedConversation, writeSelectedConversation, clearSelectedConversation, readQueuedChats, writeQueuedChats } from './desktopConversationSelection';
import {
  requireMatchingPending,
  selectActionableApproval,
  toApprovalEnvelope,
  toCapabilityResolveInput,
  toDesktopApprovalCard,
  type DesktopApprovalEnvelope,
} from './desktopApproval';
import {
  authorizeDesktopTaskScope,
  describeDesktopTaskScope,
  type DesktopTaskScope,
} from './desktopTaskScope';
import { resolveHostBrowserBin } from '../../../../core/runtime/hostBrowserBin';
import { reapOrphanedBrowsers } from '../../../../core/runtime/browserSession';
import { redactSecrets } from '../../../../core/platform/credentialStore';
import { AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL } from '../../../../core/domain/modelRouting';
import { isApprovedLocalModel } from '../../../../core/shared/approvedModels';
import { saysItOutright } from '../../../../core/runtime/careWords';
import { getOrCreateDesktopClientId, getOrCreateDesktopToken, getOrCreateHostToken } from './desktopToken';
import {
  checkWorkspaceFolder, clearWorkspaceRecord, folderInside, isWorkspaceAccess, readRecentWorkspaces, readWorkspaceRecord,
  rememberWorkspace, writeWorkspaceRecord, type FolderCheck, type RecentWorkspace, type WorkspaceAccess, type WorkspaceSource,
} from './workspaceAccess';
import { asksToChangeFiles, findFolderMentionWithin, findFolderOfNamedFile } from './folderMention';
import { answerMigration, planMigration, withAutoRefusal, type MigrationDeps } from './folderAutoMigration';
import { folderAutoRefusal } from '../../../../core/domain/permissionModes';
import { emptyMissionCockpit, projectMissionCockpit } from './missionCockpit';
import { WorkspaceActivityLog, activityTitle } from './workspaceActivity';
import { BROWSER_SCREENSHOT_SOURCE, sanitizeToolActivity } from '../../../../core/shared/toolActivity';
import {
  classifyTurnOutcomeKind,
  detectImageGenerationIntent,
  detectWeatherIntent,
  extractBareLocationAnswer,
  extractImageGenerationPrompt,
  selectImageCheckpoint,
  detectImageFollowUp,
  detectVideoGenerationIntent,
  isVideoProductionRequest,
  extractVideoPrompt,
  composeEditPrompt,
  extractWeatherLocation,
  extractWeatherComparison,
  planDesktopInteraction,
  isStopIntent,
  type DesktopInteractionMode,
  type DesktopTurnOutcome,
  type DesktopTurnOutcomeKind,
  PLACEHOLDER_CONVERSATION_PREFIX,
  isPlaceholderConversationId,
} from './desktopInteractionRouting';
import { editReadyText, germanPicture, isPictureEdit, MEDIA_TOOLS, newPictureArguments, planPictureEdit, type MediaTool } from './pictureRequests';
import { pictureEdit } from '../../../../core/shared/pictureWishes';
import {
  everydayIntentActs,
  formatLocalInstant,
  hostTimezone,
  parseEverydayIntent,
} from './everydayToolsIntent';
import { EverydayReminderScheduler } from './everydayReminderScheduler';
import { EverydayTimerManager } from './everydayTimerManager';
import { everydayToolCatalog } from './everydayToolCatalog';
import { listWorkerOptions, findWorkerOption, resolveWorkerProfile } from '../../../../core/runtime/localCoreQuestion';
import { probeDesktopLocalSpeech, transcribeDesktopUtterance, VOICE_VOCABULARY_FILE_NAME } from './desktopLocalSpeech';
import { ensureVoiceVocabularyFile } from '../../../../core/attachments/parakeetEngine';
import { parseSpeechRate, parseTtsEngine, readHostPreferences, writeHostPreferences, type ReplyPersona, type TtsEngine } from './desktopHostPreferences';
import { PocketTtsCancelled, PocketTtsEngine, probePocketTts } from './pocketTts';
import { listVoiceStudioVoices, probeVoiceStudio, synthesizeVoiceStudio, voiceStudioConfigFromEnv, type VoiceStudioConfig } from './voiceStudioTts';
import { VoiceStudioService } from './voiceStudioService';
import { KOKORO_BRITISH_VOICES, KokoroTtsEngine, kokoroPaths, parseKokoroVoice, probeKokoro, type KokoroPaths } from './kokoroTts';
import { SkillCommandRunner, type SkillClient } from './skillCommandRunner';
import { jarvisReply, parseJarvisCommand, resolveVoiceName, type JarvisCommand } from './jarvisCommands';
import { ModelVoiceFlow, adoptedHostSelection, type ModelFlowPort } from './modelVoiceFlow';
import { phoneModelChoices, type PhoneModelPort } from './mobileModel';
import type { ModelSelectResultWire } from '../../../../src/core-client/CoreClient';
import {
  probeDesktopLocalSpeechResponse,
  synthesizeDesktopSpeech,
} from './desktopLocalSpeechResponse';
import type {
  DesktopActivityEvent,
  DesktopWorkspaceActivity,
  DesktopApprovalCard,
  DesktopApprovalResolution,
  DesktopLocalSpeechResponseStatus,
  DesktopVoiceSettings,
  DesktopLocalSpeechStatus,
  DesktopOpenRouterKeyResult,
  DesktopOpenRouterStatus,
  DesktopSnapshot,
  DesktopPermissionGrant,
  DesktopPermissionMode,
  DesktopPermissionState,
  DesktopSpeakResult,
  DesktopTranscribeResult,
  DesktopWakeAudioMeta,
  DesktopWakeDiagnostics,
  DesktopWakeWordStatus,
  EverydayToolsSnapshot,
  CommandQueueSnapshot,
  CommandQueueItemView,
  DesktopGmailActionResult,
  ConversationOpenResult,
  ConversationRailEntryView,
  ConversationSearchResultView,
  DesktopResearchApprovalView,
  DesktopResearchResultView,
  DesktopArtifactView,
  DesktopArtifactPreview,
  DesktopImageGenerationResult,
  DesktopImageStudioStatus,
  DesktopWeatherResult,
  DesktopSubmitResult,
  DesktopAssistantBrief,
  DesktopDailyBriefRoutine,
  DesktopCloudCatalog,
  DesktopCloudConnectionTest,
  DesktopCloudModelListing,
  DesktopCloudProviderView,
  DesktopCloudPublicTextPreview,
  DesktopFreeModelsState,
  DesktopCloudState,
  DesktopFolderMention,
  DesktopWorkspaceView,
  DesktopWorkshopContent,
  DesktopWorkshopSummary,
  DesktopModelChoices,
} from '../ipc';
import { isWorkshopViewAction, workshopMetaOf } from '../../../../core/shared/workshop/model';
import { parseSceneFile } from '../../../../core/shared/workshop/scene3d';
import { parseSimulationFile } from '../../../../core/shared/workshop/simulation';
import { parseVideoRecipe } from '../../../../core/shared/workshop/video';
import {
  OpenWakeWordEngine,
  probeDesktopWakeWord,
} from './desktopWakeWord';
import { WAKE_SCORE_THRESHOLD, WAKE_WARMUP_AUDIO_FRAMES } from './wakeWordConfig';
import { collectDesktopHostTelemetry, type DesktopHostTelemetry } from './desktopHostTelemetry';
import { runStartupStep } from './startupResilience';
import { shouldSkipToast } from './approvalToastPolicy';
import { buildConversationContextView, conversationWorkspaceIdentity } from './desktopConversationContext';
import { dueNow } from './phoneAlerts';
import {
  ensureImageStudioServices,
  optimizeImagePrompt,
  probeImageStudioServices,
  IMAGE_STUDIO_APP_URL,
  type ImageStudioServiceStatus,
} from './desktopImageStudio';
import { defaultOllamaUrl } from '../../../../core/runtime/inference/gatewayConfig';

export const AUTO_MODEL = '__auto__';

/** How long a Stop waits for Core to confirm the attempt reached a terminal
 * state before the desktop says plainly that the stop was not confirmed. */
export const CANCEL_CONFIRM_TIMEOUT_MS = 8_000;

/** A navigate_to request older than this is history (replayed on connect), never a live request. Core waits 5 s. */
export const NAVIGATION_FRESH_MS = 15_000;

/** A Workshop command older than this is history. Core waits up to 6 s for a view and 45 s for an export. */
export const WORKSHOP_COMMAND_FRESH_MS = 50_000;

/** How long the search for a folder named in a message may take before the message is simply sent as it is. */
export const FOLDER_MENTION_TIMEOUT_MS = 1_500;

/** A Core that failed to start gets ONE more try after this long (a lock file or port that is released a moment later). */
export const FIRST_START_RETRY_DELAY_MS = 5_000;
/** Launcher states a second try can change. 'database_failed' (Core could not open its database), a rejected token and an incompatible Core need the person. */
const FIRST_START_RETRYABLE_STATES: ReadonlySet<string> = new Set(['start_failed', 'unavailable']);

export interface DesktopSessionOptions {
  productRoot: string;
  /** The interface this host's window shows. Messages from the window carry it, so the assistant can open places there. */
  uiSurface?: () => 'v2' | 'classic' | null;
  dataDir?: string;
  corePath?: string;
  bundledCoreVersion?: string;
  /** Wait before the single automatic retry of a failed first Core start (default 5 s). Tests shorten it. */
  firstStartRetryDelayMs?: number;
  evidenceLogPath?: string;
  log?: (message: string) => void;
  /** Electron (or test) desktop notification sink. */
  notifyReminder?: (input: { id: string; title: string; body: string }) => void | Promise<void>;
  /** Called when a reminder notification should open UI for that reminder. */
  onReminderNotificationClick?: (reminderId: string) => void;
  /** Pending queue confirmation while the window may be hidden. Never auto-runs. */
  notifyQueueConfirm?: (input: {
    id: string;
    title: string;
    instruction: string;
    token: string;
    revision: number;
  }) => void | Promise<void>;
  onQueueConfirmNotificationClick?: (commandId: string) => void;
  /**
   * Shows one outbox notification through the operating system and resolves with what really happened. Only a
   * resolved `ok: true` is ever reported to Core as delivered.
   */
  deliverNotification?: (input: { id: string; kind: string; title: string; body: string }) => Promise<{ ok: boolean; via: string; error?: string }>;
  /** The same notice for the phones that asked for alerts. It never decides whether the notice counts as delivered. */
  /** `urgent`: goes out in quiet hours too. */
  alertPhones?: (input: { id: string; title: string; body: string; createdAt?: string; urgent?: boolean; asks?: boolean }) => void;
  /** True while the owner is looking at the Pandesh window (visible, not minimised, focused). Approval toasts are skipped then. */
  windowAttended?: () => boolean;
  /** What this host can honestly say about its notification channel. */
  notificationChannel?: () => { supported: boolean; detail: string };
  ensureImageStudio?: (onStatus?: (text: string) => void) => Promise<ImageStudioServiceStatus>;
  /** Test seam for the Studio's local prompt optimizer. */
  optimizeImagePrompt?: (prompt: string) => Promise<{ prompt: string; negativePrompt: string | null; optimized: boolean }>;
  probeImageStudio?: () => Promise<ImageStudioServiceStatus>;
  /** How long a Stop waits for Core to confirm the attempt reached a terminal
   * state before the desktop reports that the stop was not confirmed. */
  cancelConfirmTimeoutMs?: number;
}

/** Within this time the same care message again is a double Enter; later it is the person saying it again. */
const CARE_RESEND_MS = 3_000;

interface ActiveTurn {
  attemptId: string;
  requestId: string;
  conversationId: string;
  goal: string;
  tokenBuffer: string;
  terminal: boolean;
  /** Set only when this turn originated from a voice submission, so the
   * first-token log can be correlated with the renderer's per-turn voice
   * telemetry (see stage=transcript_submitted). */
  voiceTurnId?: string;
  clientOrigin?: 'desktop' | 'mobile';
  /** True once the stage=first_token log has fired for this attempt — a
   * turn-scoped flag (not a Set) since ActiveTurn already models "one turn
   * at a time" and resets on every new submission. */
  firstTokenLogged?: boolean;
  startedAt?: string;
}

/** A staged attachment handed to one send (host-private path included). */
export type StagedForSend = StagedAttachmentView & { filePath: string };

interface MediaPlan {
  toolName: MediaTool;
  label: string;
  prompt: string;
  checkpoint?: string;
  arguments: Record<string, unknown>;
  /** The image attached to this message, to be registered as the edit/animation reference. */
  attachedImage?: StagedForSend;
}

/** The permission mode Core froze on a request (Ask when the request predates permission modes). */
function frozenModeOf(request: { toolPermissionPolicy?: Record<string, unknown> } | null | undefined): DesktopPermissionMode {
  const mode = (request?.toolPermissionPolicy?.permission as { mode?: string } | undefined)?.mode;
  return mode === 'auto' || mode === 'plan' ? mode : 'ask';
}

/**
 * Build 236 (F3): how long the host waits for Core to exit after asking it to shut down. Core's shutdown gives work in
 * flight up to 30 s, unwinds aborted executions for up to 5 s, then closes; the host, the installer and the deploy
 * scripts all wait longer than that before they force-stop it.
 */
export const CORE_SHUTDOWN_WAIT_MS = 45_000;

export class DesktopSession {
  readonly dataDir: string;
  readonly token: string;
  readonly clientId: string;
  private client: CoreClient | undefined;
  private folder: string | null = null;
  /** How far the person let Pandesh into `folder` (workspaceAccess.ts); sent with every request, frozen by Core. */
  private workspaceAccess: WorkspaceAccess = 'read_write';
  private workspaceGrantedAt: string | null = null;
  private workspaceSource: WorkspaceSource | null = null;
  private recentWorkspaces: RecentWorkspace[] = [];
  private provider: DesktopProviderConfig | undefined;
  private modelAvailable: boolean | null = null;
  private installedModels: string[] = [];
  /** Build 249: Core's model choices; the menu and the pick check use them. */
  private modelChoices: DesktopModelChoices | null = null;
  private operatorSelectedModel: string | null = null;
  private coreSelectionAdopted = false;
  /** The model Core is verifying/loading for a switch right now (shown in the menu as "loading"). */
  private modelLoadingRef: string | null = null;
  /** Counts the picks, so a pick that fails late never undoes a newer one. */
  private modelPicks = 0;
  /** Voice/typed model commands over Core's one model selection service. */
  private readonly modelFlow = new ModelVoiceFlow(this.modelFlowPort());
  /** The saved model choice as this start found it (setup wizard: a profile with none and no conversations is new). */
  private selectedModelAtStart: string | null = null;
  private newProfile: boolean | null = null;
  /** Build 242: Core's measured-routing mode, read once per connect. Only the Auto label follows it; no stored pick changes. */
  private autoRouting: 'off' | 'shadow' | 'on' = 'off';
  private coreState: DesktopSnapshot['coreState'] = 'starting';
  private coreDetail: string | undefined;
  /** The Core this session is currently attached to. */
  private coreBaseUrl: string | undefined;
  /** True once a lost Core has been re-launched automatically, so the
   *  recovery is a single attempt and never a loop. */
  private coreRecoveryAttempted = false;
  /** The one pending automatic retry of a failed first start. */
  private firstStartRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** True once the services that wait for a connected Core (reminders, notification delivery, first reads) were started. */
  private postConnectStarted = false;
  private active: ActiveTurn | undefined;
  private pending: { card: DesktopApprovalCard; envelope: DesktopApprovalEnvelope } | undefined;
  private taskScope: DesktopTaskScope | null = null;
  private coreBuild: DesktopSnapshot['coreBuild'];
  private approvedApproval: DesktopApprovalCard | null = null;
  private cockpitEvents: DesktopActivityEvent[] = [];
  /** The contextual workspace's bounded, persisted record of real steps. */
  private readonly workspaceActivity: WorkspaceActivityLog;
  private missionStartedAt: string | null = null;
  private selectedWorker = 'local-core';
  /** Phase 2b: the specialist agent the next turns are addressed to (null = Pandesh itself). */
  private selectedAgentId: string | null = null;
  private selectedInferenceProvider: 'ollama' | 'openrouter' | 'cloud' = 'ollama';
  private cloudCatalogCache: DesktopCloudCatalog | null = null;
  private cloudListings = new Map<string, DesktopCloudModelListing>();
  private cloudTests = new Map<string, DesktopCloudConnectionTest>();
  private cloudCatalogRetry: NodeJS.Timeout | null = null;
  private cloudCatalogRetries = 0;
  private cloudListingRefresh: Promise<void> | null = null;
  /** Provider API keys: Windows Credential Manager (legacy safeStorage files are still read). Never sent to the renderer. */
  private readonly vault: CredentialVault;
  /** Masked status per provider, refreshed after every key change; values never live here. */
  private credentialStatus: Record<string, CredentialStatus> = {};
  /** Set when the operator explicitly approved the exact text of the next cloud send. */
  private cloudApprovedText: string | null = null;
  private activeWorker: string | null = null;
  /** Frozen on the active attempt for cockpit spend display. */
  private activeSpendCapUsd: number | null = null;
  private activeProvider: 'ollama' | 'openrouter' | 'cloud' | null = null;
  private activeModel: string | null = null;
  private activeContextEnvelope: number | null = null;
  private readonly listeners = new Set<(event: DesktopActivityEvent) => void>();
  private readonly localSpeech: DesktopLocalSpeechStatus;
  private localSpeechResponse: DesktopLocalSpeechResponseStatus;
  private wakeWord: DesktopWakeWordStatus;
  private wakeEngine: OpenWakeWordEngine | null = null;
  /** Raised whenever the wake engine is turned off or the session is disposed; an engine still starting then is dropped. */
  private wakeEpoch = 0;

  /**
   * The wake engine, started if needed. Starting takes time: if the wake word was turned off or the session was
   * disposed meanwhile, or another call's engine arrived first, the engine this call started is stopped, not kept.
   */
  private async ensureWakeEngine(): Promise<OpenWakeWordEngine | null> {
    if (this.wakeEngine) return this.wakeEngine;
    const epoch = this.wakeEpoch;
    const engine = await OpenWakeWordEngine.create(this.options.productRoot);
    // Turned off or disposed meanwhile: this caller belongs to the earlier state and gets no engine, not even one
    // that a later turn-on has started since.
    if (epoch !== this.wakeEpoch) { engine.dispose(); return null; }
    if (this.wakeEngine) { engine.dispose(); return this.wakeEngine; }
    this.wakeEngine = engine;
    return engine;
  }
  private wakeEnabled = false;
  private wakeMuted = false;
  private wakeDiagnostics: DesktopWakeDiagnostics = emptyWakeDiagnostics();
  private voiceMode = true;
  private speaking = false;
  /** Monotonic id for the current speak attempt. speakText's catch block is
   * an async continuation that can race a newer speakText/stopSpeaking call
   * (e.g. a failed synth for an abandoned reply resolving after a new one
   * has already started speaking) — same bug class as the renderer's
   * speechGeneration guard, mirrored host-side so a stale attempt's failure
   * handler cannot clear `speaking` out from under a newer one. */
  private speakGeneration = 0;
  private pocketTts: PocketTtsEngine | null = null;
  private pocketFailedAt = 0;
  /** Build 260: Voice Studio's last health answer (null = not asked yet), and when a synthesis last failed. */
  private voiceStudioReachable: boolean | null = null;
  private voiceStudioFailedAt = 0;
  private voiceStudioProbeInFlight = false;
  /** The engine that actually spoke the last reply (a fallback shows here). */
  private lastSpokenEngine: string | null = null;
  /** Build 262: a background Voice Studio warm-up is running. */
  private voiceStudioWarming = false;
  /** Build 291: Kokoro CPU engine (started on first use), its last failure, and the last "another voice spoke" notice. */
  private kokoroTts: KokoroTtsEngine | null = null;
  private kokoroFailedAt = 0;
  private kokoroLastError = '';
  private lastVoiceNotice: string | null = null;
  private voiceConversationId: string | null = null;
  /** Jarvis Conversations rail (Checkpoint 1) — the conversation explicitly
   * opened/selected via the rail, persisted across restart. Distinct from
   * `voiceConversationId` (the per-process lazily-created default), which
   * keeps working unchanged for the two call sites that never touch the
   * rail. `submitTask` prefers this one when set. */
  private selectedConversationId: string | null = null;
  /** D8: whether the local model server answered the last probe (null = not probed yet). */
  private modelServerReachable: boolean | null = null;
  private interactionMode: DesktopInteractionMode = 'chat';
  private lastTurnOutcome: DesktopTurnOutcome | null = null;
  /** Truthful "what actually happened" label, independent of the coarser
   * completed/failed/cancelled state above — see `DesktopTurnOutcomeKind`. */
  private turnOutcomeKind: DesktopTurnOutcomeKind | null = null;
  /** Set only for a `blocked_needs_workspace` outcome — the exact reason,
   * for a Select-folder action in the conversation pane (never a Core call
   * happens for this outcome; nothing to inspect on `this.active`). */
  private blockedReason: string | null = null;
  private hostTelemetry: DesktopHostTelemetry | null = null;
  private readonly voiceListeners = new Set<(event: Record<string, unknown>) => void>();
  private everydayTools: EverydayToolsSnapshot = emptyEverydayToolsSnapshot();
  private commandQueue: CommandQueueSnapshot = emptyCommandQueueSnapshot();
  private reminderScheduler: EverydayReminderScheduler | null = null;
  private readonly timerManager: EverydayTimerManager;
  /** Serialize wake PCM into the worker so frames stay ordered without IPC storms. */
  private wakePushTail: Promise<unknown> = Promise.resolve();
  private queueOfferTimer: NodeJS.Timeout | null = null;
  private executingQueuedCommandId: string | null = null;
  private lastQueueConfirmNotifyKey: string | null = null;
  private readonly gmailTokenManager: GmailTokenManager;
  private readonly googleExtraAccounts: GoogleExtraAccounts;
  private googleAddingAccount = false;
  private googleExtraError: string | null = null;
  private gmailStatusCache: GmailConnectionStatus;
  /** Last failed browser sign-in (never a token). Cleared on the next attempt. */
  private googleConnectError: string | null = null;
  private googleConnecting = false;
  /** Core's read grant for Gmail / Calendar (a signed-in account can still have none). Null until Core has answered. */
  private googleCoreAccess: { gmail: boolean; calendar: boolean; drive?: boolean; tasks?: boolean } | null = null;
  /** A single in-flight Gmail UI action approval, entirely independent of
   * the chat/task `this.pending` slot — Gmail's Search/Thread/Draft surface
   * is driven directly by the renderer, never by a Saath Kar attempt. */
  private pendingGmailApproval: { toolName: string; arguments: Record<string, unknown>; approval: ApprovalRecord } | null = null;
  private pendingImageApproval: { arguments: Record<string, unknown>; approval: ApprovalRecord; correlationId: string; toolName?: MediaTool } | null = null;
  /** Workshop commands already passed to the window (Core replays events on reconnect). */
  private readonly handledWorkshopCommands = new Set<string>();
  private activeImageAttemptId: string | null = null;
  private pendingWeatherApproval: { arguments: Record<string, unknown>; approval: ApprovalRecord; correlationId: string } | null = null;
  private activeWeatherAttemptId: string | null = null;
  /** Last location a weather question resolved to, so a same-conversation
   * follow-up ("will it rain?" right after "weather in Ulm?") doesn't have
   * to repeat the place name every time. Cleared on a fresh conversation. */
  private lastWeatherLocation: string | null = null;
  /** True right after Jarvis asked "Which location?" — the very next
   * utterance is treated as the answer even though a bare place name
   * ("Ulm", "in Ulm") has no weather noun of its own and would otherwise
   * fall through to ordinary chat instead of resolving the weather lookup. */
  private awaitingWeatherLocation = false;
  private readonly attachmentStaging: AttachmentStaging;
  /** Why the model answering this turn differs from (or was chosen beyond) the user's selection, e.g. it can see images. */
  private modelNote: string | null = null;
  /** Live streaming evidence per attempt (first/last token time, chunk count) for the Tasks telemetry. */
  private readonly tokenStats = new Map<string, { firstAt: number; lastAt: number; chunks: number }>();
  private submissionQueue: Array<{
    goal: string;
    workerId?: string;
    voiceTurnId?: string;
    staged?: StagedForSend[];
    clientOrigin: 'desktop' | 'mobile';
    resolve: (res: { requestId: string; attemptId: string; model: string }) => void;
    reject: (err: any) => void;
  }> = [];

  constructor(private readonly options: DesktopSessionOptions) {
    this.dataDir = options.dataDir ?? defaultDesktopDataDir();
    this.vault = new CredentialVault(this.dataDir, defaultCredentialBackend(), () => tryElectronSecretBox());
    this.token = getOrCreateDesktopToken(this.dataDir);
    this.clientId = getOrCreateDesktopClientId(this.dataDir);
    this.attachmentStaging = new AttachmentStaging(path.join(this.dataDir, 'attachment-staging'));
    this.workspaceActivity = new WorkspaceActivityLog(path.join(this.dataDir, 'workspace-activity', 'activities.json'));
    this.recentWorkspaces = readRecentWorkspaces(this.dataDir);
    this.operatorSelectedModel = readSelectedModel(this.dataDir);
    this.selectedModelAtStart = this.operatorSelectedModel;
    // A free cloud model the user picked (and consented to at pick time) stays the chat model across a restart. Before
    // this, the provider restarted as local while the stored pick remained, so the v2 menu showed the cloud model as
    // selected, chats ran locally, and choosing a local model could not clear it (owner test, 2026-11-12).
    try {
      const cloud = loadCloudSettings(this.dataDir);
      const at = cloud.selectedModel?.indexOf('::') ?? -1;
      if (cloud.selectedModel && at > 0 && cloud.enabledProviders.includes(cloud.selectedModel.slice(0, at))) this.selectedInferenceProvider = 'cloud';
    } catch { /* unreadable cloud settings: stay local */ }
    // The last verified free-model lists survive a restart, so the model menus have something to offer at once.
    this.cloudListings = loadCloudListings(this.dataDir);
    this.selectedConversationId = readSelectedConversation(this.dataDir);
    ensureVoiceVocabularyFile(path.join(this.dataDir, VOICE_VOCABULARY_FILE_NAME));
    this.localSpeech = probeDesktopLocalSpeech(this.options.productRoot, this.dataDir);
    this.localSpeechResponse = probeDesktopLocalSpeechResponse(this.options.productRoot, process.env, this.ttsPreference());
    this.wakeWord = probeDesktopWakeWord(this.options.productRoot, { enabled: false, muted: false });
    // Build 258: the owner's other Google accounts; same OAuth client and encrypted storage as the main one.
    this.googleExtraAccounts = new GoogleExtraAccounts({
      dataDir: this.dataDir,
      getClient: () => this.client ?? null,
      getPrimaryEmail: () => this.gmailStatusCache?.accountEmail ?? null,
      resolveClientConfig: () => resolveGoogleOAuthClient(this.dataDir, tryElectronSecretBox()).config,
      onChange: () => this.emit({ kind: 'status', at: nowIso(), summary: 'Google accounts updated' }),
    });
    this.gmailTokenManager = new GmailTokenManager({
      dataDir: this.dataDir,
      getClient: () => this.client ?? null,
      resolveClientConfig: () => resolveGoogleOAuthClient(this.dataDir, tryElectronSecretBox()).config,
      getLabel: (email) => this.googleExtraAccounts.labelOf(email),
      onStatusChange: (status) => {
        this.gmailStatusCache = status;
        this.emit({ kind: 'status', at: nowIso(), summary: status.connected ? `Gmail connected (${status.accountEmail})` : 'Gmail disconnected' });
      },
    });
    this.gmailStatusCache = this.gmailTokenManager.getStatus();
    this.timerManager = new EverydayTimerManager({
      dataDir: this.dataDir,
      notify: async (input) => {
        this.tellPhones(input);
        if (this.options.notifyReminder) {
          try {
            await this.options.notifyReminder(input);
          } catch { /* ignore notification errors */ }
        }
        this.emit({
          kind: 'activity',
          at: nowIso(),
          summary: input.title,
          eventType: 'everyday_timer_alert',
          text: input.id,
        });
        await this.refreshEverydayTools();
      },
      onTimerChange: async () => {
        await this.refreshEverydayTools();
      },
      log: this.options.log,
    });
  }

  /** Host-only local ASR probe (Whisper WASM or configured external command). */
  getLocalSpeechStatus(): DesktopLocalSpeechStatus {
    return { ...this.localSpeech };
  }

  /** Piper TTS probe — available when staged via fetch-piper.mjs. */
  getLocalSpeechResponseStatus(): DesktopLocalSpeechResponseStatus {
    const preferred = this.ttsPreference();
    this.localSpeechResponse = probeDesktopLocalSpeechResponse(this.options.productRoot, process.env, preferred);
    if (preferred === 'voicestudio') {
      this.refreshVoiceStudioReachability();
      if (this.voiceStudioReachable) {
        const voice = this.voiceStudioVoice();
        this.localSpeechResponse = { capability: 'available', engine: `Voice Studio (${voiceStudioConfigFromEnv(process.env, voice).model})`, blocker: '', voices: [voice ?? 'default'] };
      }
    } else if (preferred === 'kokoro' && probeKokoro(this.kokoroPaths()).ready) {
      const voice = readHostPreferences(this.dataDir).kokoroVoice;
      this.localSpeechResponse = { capability: 'available', engine: `Kokoro (${voice}, CPU)`, blocker: '', voices: [voice] };
    }
    return {
      ...this.localSpeechResponse,
      voices: [...this.localSpeechResponse.voices],
    };
  }

  getWakeWordStatus(): DesktopWakeWordStatus {
    this.wakeWord = probeDesktopWakeWord(this.options.productRoot, {
      enabled: this.wakeEnabled,
      muted: this.wakeMuted,
    });
    return { ...this.wakeWord };
  }

  getWakeDiagnostics(): DesktopWakeDiagnostics {
    return {
      ...this.wakeDiagnostics,
      engineReady: Boolean(this.wakeEngine) && this.wakeEnabled,
      recentScores: [...this.wakeDiagnostics.recentScores],
    };
  }

  reportWakeCapture(meta: Record<string, unknown>): DesktopSnapshot {
    const captureError = typeof meta.captureError === 'string' ? meta.captureError : '';
    if (captureError) {
      this.wakeDiagnostics.captureActive = false;
      this.wakeDiagnostics.captureError = captureError;
    } else if (meta.captureActive === true) {
      this.wakeDiagnostics.captureActive = true;
      this.wakeDiagnostics.captureError = '';
    } else if (meta.captureActive === false) {
      this.wakeDiagnostics.captureActive = false;
    }
    if (typeof meta.rms === 'number') this.wakeDiagnostics.micRms = meta.rms;
    if (typeof meta.contextSampleRate === 'number') {
      this.wakeDiagnostics.contextSampleRate = meta.contextSampleRate;
    } else if (typeof meta.sampleRate === 'number') {
      this.wakeDiagnostics.contextSampleRate = meta.sampleRate;
    }
    if (typeof meta.trackLabel === 'string') this.wakeDiagnostics.trackLabel = meta.trackLabel;
    if (typeof meta.framesEmitted === 'number') {
      this.wakeDiagnostics.framesReceived = Math.max(
        this.wakeDiagnostics.framesReceived,
        meta.framesEmitted,
      );
    }
    return this.snapshot();
  }

  onVoiceEvent(listener: (event: Record<string, unknown>) => void): () => void {
    this.voiceListeners.add(listener);
    return () => this.voiceListeners.delete(listener);
  }

  private emitVoice(event: Record<string, unknown>): void {
    for (const listener of this.voiceListeners) {
      try { listener(event); } catch { /* ignore */ }
    }
  }

  async setWakeWordEnabled(enabled: boolean): Promise<DesktopSnapshot> {
    const probe = probeDesktopWakeWord(this.options.productRoot, {
      enabled,
      muted: this.wakeMuted,
    });
    if (enabled && probe.capability !== 'available') {
      throw new Error(probe.blocker || 'Wake word unavailable');
    }
    this.wakeEnabled = enabled;
    if (!enabled) {
      this.wakeEpoch += 1;
      this.wakeEngine?.dispose();
      this.wakeEngine = null;
      this.wakeDiagnostics = emptyWakeDiagnostics();
    } else if (!this.wakeEngine && await this.ensureWakeEngine()) {
      this.wakeDiagnostics.engineReady = true;
      this.wakeDiagnostics.captureError = '';
      this.wakeDiagnostics.monitorStartedAt = nowIso();
      this.wakeDiagnostics.wakeDetectMs = null;
      this.wakeDiagnostics.thresholdCrossings = 0;
      this.wakeDiagnostics.approachCount = 0;
      this.wakeDiagnostics.peakScore = 0;
      this.wakeDiagnostics.framesReceived = 0;
      this.wakeDiagnostics.framesSinceReset = 0;
      this.wakeDiagnostics.readyForDetect = false;
      this.wakeDiagnostics.threshold = WAKE_SCORE_THRESHOLD;
      this.wakeDiagnostics.recentScores = [];
    }
    this.wakeWord = probeDesktopWakeWord(this.options.productRoot, {
      enabled: this.wakeEnabled,
      muted: this.wakeMuted,
    });
    this.emitVoice({
      kind: 'wake_state',
      enabled: this.wakeEnabled,
      muted: this.wakeMuted,
      engineReady: Boolean(this.wakeEngine),
      at: nowIso(),
    });
    return this.snapshot();
  }

  setWakeWordMuted(muted: boolean): DesktopSnapshot {
    this.wakeMuted = muted;
    if (muted) this.wakeDiagnostics.captureActive = false;
    this.wakeWord = probeDesktopWakeWord(this.options.productRoot, {
      enabled: this.wakeEnabled,
      muted: this.wakeMuted,
    });
    this.emitVoice({
      kind: 'wake_state',
      enabled: this.wakeEnabled,
      muted: this.wakeMuted,
      at: nowIso(),
    });
    return this.snapshot();
  }

  setVoiceMode(enabled: boolean): DesktopSnapshot {
    this.voiceMode = Boolean(enabled);
    return this.snapshot();
  }

  async pushWakeAudioBase64(
    pcmBase64: string,
    meta?: DesktopWakeAudioMeta | Record<string, unknown>,
  ): Promise<{ score: number; detected: boolean; diagnostics: DesktopWakeDiagnostics }> {
    const run = async () => this.pushWakeAudioBase64Unlocked(pcmBase64, meta);
    const result = this.wakePushTail.then(run, run);
    this.wakePushTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async pushWakeAudioBase64Unlocked(
    pcmBase64: string,
    meta?: DesktopWakeAudioMeta | Record<string, unknown>,
  ): Promise<{ score: number; detected: boolean; diagnostics: DesktopWakeDiagnostics }> {
    if (meta) this.reportWakeCapture({ ...meta, captureActive: true });
    if (!this.wakeEnabled || this.wakeMuted || this.speaking) {
      return { score: 0, detected: false, diagnostics: this.getWakeDiagnostics() };
    }
    const hadEngine = Boolean(this.wakeEngine);
    const engine = await this.ensureWakeEngine();
    // Turned off or disposed while the engine was starting: this audio is dropped.
    if (!engine) return { score: 0, detected: false, diagnostics: this.getWakeDiagnostics() };
    if (!hadEngine) this.wakeDiagnostics.engineReady = true;
    const buf = Buffer.from(String(pcmBase64 ?? ''), 'base64');
    if (buf.length < 2) {
      return { score: 0, detected: false, diagnostics: this.getWakeDiagnostics() };
    }
    const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    this.wakeDiagnostics.framesReceived += 1;
    this.wakeDiagnostics.framesSinceReset += 1;
    this.wakeDiagnostics.readyForDetect = this.wakeDiagnostics.framesSinceReset >= WAKE_WARMUP_AUDIO_FRAMES;
    if (!this.wakeDiagnostics.monitorStartedAt) {
      this.wakeDiagnostics.monitorStartedAt = nowIso();
    }
    const started = Date.now();
    const result = await engine.pushInt16(pcm);
    const inferenceMs = typeof result.detectMs === 'number' ? result.detectMs : (Date.now() - started);
    this.wakeDiagnostics.lastInferenceMs = inferenceMs;
    this.wakeDiagnostics.lastScore = result.score;
    this.wakeDiagnostics.lastScoreAt = nowIso();
    this.wakeDiagnostics.peakScore = Math.max(this.wakeDiagnostics.peakScore, result.score);
    this.wakeDiagnostics.threshold = WAKE_SCORE_THRESHOLD;
    this.wakeDiagnostics.recentScores = [
      ...this.wakeDiagnostics.recentScores,
      Number(result.score.toFixed(4)),
    ].slice(-24);
    this.wakeDiagnostics.engineReady = true;
    this.wakeDiagnostics.captureActive = true;
    this.wakeDiagnostics.captureError = '';
    const approachFloor = this.wakeDiagnostics.threshold * 0.75;
    if (result.score >= approachFloor) {
      this.wakeDiagnostics.approachCount += 1;
    }
    const detected = result.detected;
    if (detected) {
      this.wakeDiagnostics.thresholdCrossings += 1;
      this.wakeDiagnostics.lastDetectedAt = nowIso();
      this.wakeDiagnostics.lastDetectedScore = result.score;
      if (this.wakeDiagnostics.monitorStartedAt) {
        const armed = Date.parse(this.wakeDiagnostics.monitorStartedAt);
        this.wakeDiagnostics.wakeDetectMs = Number.isFinite(armed)
          ? Math.max(0, Date.now() - armed)
          : null;
      } else {
        this.wakeDiagnostics.wakeDetectMs = null;
      }
      this.emitVoice({
        kind: 'wake_detected',
        score: this.wakeDiagnostics.lastDetectedScore,
        threshold: this.wakeDiagnostics.threshold,
        inferenceMs,
        wakeDetectMs: this.wakeDiagnostics.wakeDetectMs,
        detectMs: this.wakeDiagnostics.wakeDetectMs,
        framesReceived: this.wakeDiagnostics.framesReceived,
        peakScore: this.wakeDiagnostics.peakScore,
        at: result.at,
      });
      engine.reset();
      this.wakeDiagnostics.framesSinceReset = 0;
      this.wakeDiagnostics.readyForDetect = false;
      this.wakeDiagnostics.recentScores = [];
    } else if (this.wakeDiagnostics.framesReceived % 12 === 0) {
      this.emitVoice({
        kind: 'wake_score',
        score: result.score,
        peakScore: this.wakeDiagnostics.peakScore,
        threshold: this.wakeDiagnostics.threshold,
        thresholdCrossings: this.wakeDiagnostics.thresholdCrossings,
        approachCount: this.wakeDiagnostics.approachCount,
        framesReceived: this.wakeDiagnostics.framesReceived,
        framesSinceReset: this.wakeDiagnostics.framesSinceReset,
        readyForDetect: this.wakeDiagnostics.readyForDetect,
        micRms: this.wakeDiagnostics.micRms,
        contextSampleRate: this.wakeDiagnostics.contextSampleRate,
        inferenceMs,
        wakeDetectMs: this.wakeDiagnostics.wakeDetectMs,
        at: nowIso(),
      });
    }
    return {
      score: result.score,
      detected,
      diagnostics: this.getWakeDiagnostics(),
    };
  }

  /** The voice of this PC as a sound file for the phone. Nothing plays here, so nothing here waits for it to end (speakText is for the PC). */
  async speechForPhone(text: string): Promise<{ wavBase64: string; engine: string }> {
    const spoken = await this.synthesizeWithFallback(this.ttsPreference(), text);
    return { wavBase64: spoken.wav.toString('base64'), engine: spoken.engine };
  }

  async speakText(text: string): Promise<DesktopSpeakResult> {
    const started = Date.now();
    const generation = ++this.speakGeneration;
    this.speaking = true;
    this.emitVoice({
      kind: 'speaking',
      at: nowIso(),
      buttonStop: true,
      spokenBargeIn: false,
      spokenBargeInBlocker:
        'Spoken interruption is unavailable while microphone capture is suppressed during playback.',
    });
    try {
      const spoken = await this.synthesizeWithFallback(this.ttsPreference(), text);
      if (generation !== this.speakGeneration) {
        // Superseded or stopped while synthesizing: hand back nothing to play.
        return { wavBase64: '', engine: 'cancelled', synthesizeMs: Date.now() - started, cancelled: true };
      }
      const wavBase64 = spoken.wav.toString('base64');
      const synthesizeMs = Date.now() - started;
      this.lastSpokenEngine = spoken.engine;
      this.lastVoiceNotice = spoken.notice ?? null;
      this.options.log?.(
        `speakText: ${synthesizeMs}ms synth (engine=${spoken.engine}, chars=${text.length}, wavKB=${Math.round(wavBase64.length * 0.75 / 1024)})${spoken.notice ? ` notice="${spoken.notice}"` : ''}`,
      );
      return {
        wavBase64,
        engine: spoken.engine,
        synthesizeMs,
        ...(spoken.notice ? { notice: spoken.notice } : {}),
      };
    } catch (err) {
      if (generation !== this.speakGeneration) {
        // A newer speakText/stopSpeaking already superseded this attempt —
        // do not clear `speaking`, it belongs to the newer generation now.
        this.options.log?.(`speakText: dropped stale failure (generation=${generation}, current=${this.speakGeneration})`);
        throw err;
      }
      this.speaking = false;
      this.emitVoice({ kind: 'speak_failed', at: nowIso(), summary: String(err) });
      throw err;
    }
  }

  private ttsPreference(): TtsEngine {
    const env = process.env.PANDESH_TTS_ENGINE?.trim().toLowerCase();
    if (env === 'pocket' || env === 'piper' || env === 'voicestudio' || env === 'kokoro') return env;
    return readHostPreferences(this.dataDir).ttsEngine;
  }

  private speechRate(): number {
    return readHostPreferences(this.dataDir).speechRate;
  }

  private voiceStudioConfig(voice = this.voiceStudioVoice()): VoiceStudioConfig {
    return { ...voiceStudioConfigFromEnv(process.env, voice), speed: this.speechRate() };
  }

  /** Build 291: Pandesh starts Voice Studio itself (when the owner registered it) and can restart it. */
  private readonly voiceStudioService = new VoiceStudioService({
    config: () => this.voiceStudioConfig(),
    probe: (c) => probeVoiceStudio(c),
    core: () => this.client ?? null,
    log: (line) => this.options.log?.(line),
  });

  private kokoroPaths(): KokoroPaths { return kokoroPaths(this.options.productRoot); }

  private kokoroEngine(): KokoroTtsEngine {
    this.kokoroTts ??= new KokoroTtsEngine({ paths: this.kokoroPaths(), outDir: path.join(os.tmpdir(), 'karkedikha-tts'), log: this.options.log });
    return this.kokoroTts;
  }

  private static engineLabel(engine: TtsEngine): string {
    return engine === 'voicestudio' ? 'Voice Studio' : engine === 'kokoro' ? 'Kokoro' : engine === 'pocket' ? 'Pocket TTS' : 'Piper';
  }

  /**
   * Build 291: the chosen engine speaks; when it cannot, the next one does and the result carries a one-sentence notice
   * (owner's rule: never switch voices silently). Order: chosen → Kokoro (British, CPU) → Piper (always bundled).
   */
  private async synthesizeWithFallback(preferred: TtsEngine, text: string): Promise<{ wav: Buffer; engine: string; notice?: string }> {
    const first = await this.trySynthesize(preferred, text);
    if ('wav' in first) return first;
    const chain: TtsEngine[] = preferred === 'kokoro' || preferred === 'piper' ? ['piper'] : ['kokoro', 'piper'];
    for (const next of chain.filter((e) => e !== preferred)) {
      const r = await this.trySynthesize(next, text);
      if ('wav' in r) return { ...r, notice: `${DesktopSession.engineLabel(preferred)} ${first.why}, so ${DesktopSession.engineLabel(next)} spoke instead.` };
    }
    throw new Error(`${DesktopSession.engineLabel(preferred)} ${first.why}, and no backup voice could speak`);
  }

  private async trySynthesize(engine: TtsEngine, text: string): Promise<{ wav: Buffer; engine: string } | { why: string }> {
    if (engine === 'voicestudio') return this.trySynthesizeVoiceStudio(text);
    if (engine === 'kokoro') return this.trySynthesizeKokoro(text);
    if (engine === 'pocket') {
      const wav = await this.trySynthesizePocket(text);
      return wav ? { wav, engine: 'pocket-tts (CPU)' } : { why: 'could not speak' };
    }
    try {
      const piper = synthesizeDesktopSpeech(this.options.productRoot, text, process.env, this.speechRate());
      try { return { wav: fs.readFileSync(piper.wavPath), engine: piper.engine }; } finally { fs.rmSync(piper.wavPath, { force: true }); }
    } catch (err) {
      return { why: `failed (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  private async trySynthesizeKokoro(text: string): Promise<{ wav: Buffer; engine: string } | { why: string }> {
    const probe = probeKokoro(this.kokoroPaths());
    if (!probe.ready) return { why: `is not available (${probe.blocker})` };
    if (Date.now() - this.kokoroFailedAt < 30_000) return { why: `failed a moment ago (${this.kokoroLastError})` };
    const voice = readHostPreferences(this.dataDir).kokoroVoice;
    try {
      const r = await this.kokoroEngine().synthesize(text, voice, this.speechRate());
      this.options.log?.(`speakText: kokoro start=${r.startMs}ms synth=${r.ms}ms audio=${r.seconds}s (voice=${voice})`);
      return { wav: r.wav, engine: `kokoro (${voice}, CPU)` };
    } catch (err) {
      this.kokoroFailedAt = Date.now();
      this.kokoroLastError = err instanceof Error ? err.message : String(err);
      this.options.log?.(`speakText: kokoro failed: ${this.kokoroLastError}`);
      return { why: `failed (${this.kokoroLastError})` };
    }
  }

  private voiceStudioVoice(): string | null {
    return readHostPreferences(this.dataDir).voiceStudioVoice;
  }

  /** The globe next to the message box, for the next messages from the PC and the phone. */
  internetOn(): boolean {
    return !readHostPreferences(this.dataDir).internetOff;
  }

  setInternet(on: boolean): DesktopSnapshot {
    writeHostPreferences(this.dataDir, { internetOff: !on });
    this.emit({ kind: 'status', at: nowIso(), summary: on ? 'Internet is on for your next messages' : 'Internet is off for your next messages: Pandesh stays on this PC' });
    return this.snapshot();
  }

  private replyPersona(): ReplyPersona {
    return readHostPreferences(this.dataDir).replyPersona;
  }

  /** Asks Voice Studio's health check in the background; the snapshot shows the answer on the next refresh. */
  private refreshVoiceStudioReachability(): void {
    if (this.voiceStudioProbeInFlight) return;
    this.voiceStudioProbeInFlight = true;
    void probeVoiceStudio(voiceStudioConfigFromEnv(process.env, this.voiceStudioVoice()))
      .then((ok) => { this.voiceStudioReachable = ok; })
      .finally(() => { this.voiceStudioProbeInFlight = false; });
  }

  /** Build 260: what Settings shows: the chosen engine, the voice, whether Voice Studio answers, and the persona. */
  getVoiceSettings(): DesktopVoiceSettings {
    const prefs = readHostPreferences(this.dataDir);
    const engine = this.ttsPreference();
    if (engine === 'voicestudio') this.refreshVoiceStudioReachability();
    const vs = this.voiceStudioService.getStatus();
    return {
      engine,
      voiceStudioVoice: prefs.voiceStudioVoice,
      voiceStudioReachable: this.voiceStudioReachable,
      voiceStudioUrl: voiceStudioConfigFromEnv(process.env, null).baseUrl,
      persona: prefs.replyPersona,
      lastSpokenEngine: this.lastSpokenEngine,
      kokoroVoice: prefs.kokoroVoice,
      kokoroVoices: [...KOKORO_BRITISH_VOICES],
      kokoroBlocker: probeKokoro(this.kokoroPaths()).blocker,
      speechRate: prefs.speechRate,
      voiceStudioService: { state: vs.state, detail: vs.detail || this.lastVoiceNotice || '', registered: Boolean(vs.registeredId), home: vs.home },
    };
  }

  /** Build 260: Settings and the spoken commands change the engine, voice and persona here (durable host preferences). */
  setVoiceSettings(patch: { engine?: string; voiceStudioVoice?: string | null; persona?: string; kokoroVoice?: string; speechRate?: number }): DesktopVoiceSettings {
    const next: Partial<{ ttsEngine: TtsEngine; voiceStudioVoice: string | null; replyPersona: ReplyPersona; kokoroVoice: string; speechRate: number }> = {};
    if (patch.engine !== undefined) next.ttsEngine = parseTtsEngine(patch.engine);
    if (patch.voiceStudioVoice !== undefined) next.voiceStudioVoice = patch.voiceStudioVoice?.trim().slice(0, 80) || null;
    if (patch.persona !== undefined) next.replyPersona = patch.persona === 'butler' ? 'butler' : 'standard';
    if (patch.kokoroVoice !== undefined) next.kokoroVoice = parseKokoroVoice(patch.kokoroVoice);
    if (patch.speechRate !== undefined) next.speechRate = parseSpeechRate(patch.speechRate);
    writeHostPreferences(this.dataDir, next);
    if (next.ttsEngine === 'voicestudio') { this.voiceStudioFailedAt = 0; this.refreshVoiceStudioReachability(); this.warmVoiceStudio('selected'); }
    else if (patch.voiceStudioVoice !== undefined && this.ttsPreference() === 'voicestudio') this.warmVoiceStudio('voice changed');
    if (next.ttsEngine === 'kokoro') { this.kokoroFailedAt = 0; this.warmKokoro('selected'); }
    this.emit({ kind: 'status', at: nowIso(), summary: 'Voice settings updated' });
    return this.getVoiceSettings();
  }

  /** Build 291: Settings → Voice "Let Pandesh start Voice Studio": registers it once, then starts it if it is down. */
  async setUpVoiceStudio(): Promise<DesktopVoiceSettings> {
    await this.voiceStudioService.register();
    if (this.ttsPreference() === 'voicestudio') this.warmVoiceStudio('set up');
    return this.getVoiceSettings();
  }

  /** Build 291: Settings → Voice "Restart Voice Studio" (and the spoken "restart Voice Studio"). */
  async restartVoiceStudio(): Promise<DesktopVoiceSettings> {
    this.voiceStudioFailedAt = 0;
    const status = await this.voiceStudioService.restart();
    if (status.state === 'ready') { this.voiceStudioReachable = true; this.warmVoiceStudio('restarted'); }
    return this.getVoiceSettings();
  }

  /**
   * Build 291: hear a voice before choosing it (Settings → Voice → Preview). Uses exactly that engine and voice, with no
   * fallback: a preview that cannot be made says why instead of playing another voice.
   */
  async previewVoice(input: { engine?: string; voice?: string; text?: string }): Promise<{ wavBase64: string; engine: string; synthesizeMs: number }> {
    const engine = parseTtsEngine(input.engine ?? this.ttsPreference());
    const text = (input.text?.trim() || 'Good evening. Your ten o\'clock moved to eleven, and the report is ready when you are.').slice(0, 400);
    const started = Date.now();
    let r: { wav: Buffer; engine: string } | { why: string };
    if (engine === 'kokoro' && input.voice) {
      const voice = parseKokoroVoice(input.voice);
      try { const k = await this.kokoroEngine().synthesize(text, voice, this.speechRate()); r = { wav: k.wav, engine: `kokoro (${voice}, CPU)` }; } catch (err) { r = { why: `failed (${err instanceof Error ? err.message : String(err)})` }; }
    } else if (engine === 'voicestudio') {
      const ok = await this.voiceStudioService.ensure('preview');
      if (!ok.ok) r = { why: `is not available: ${this.voiceStudioService.getStatus().detail}` };
      else {
        try { r = { wav: await synthesizeVoiceStudio(this.voiceStudioConfig(input.voice ?? this.voiceStudioVoice()), text, undefined, 180_000), engine: 'voicestudio' }; } catch (err) { r = { why: `failed (${err instanceof Error ? err.message : String(err)})` }; }
      }
    } else {
      r = await this.trySynthesize(engine, text);
    }
    if (!('wav' in r)) throw new Error(`${DesktopSession.engineLabel(engine)} ${r.why}`);
    return { wavBase64: r.wav.toString('base64'), engine: r.engine, synthesizeMs: Date.now() - started };
  }

  /** Build 291: loads Kokoro once in the background so the first reply is warm (~1-2 s cold start). */
  private warmKokoro(reason: string): void {
    if (process.env.PANDESH_VOICE_WARMUP === '0' || process.env.VITEST) return;
    if (!probeKokoro(this.kokoroPaths()).ready) return;
    const started = Date.now();
    void this.kokoroEngine().warm()
      .then(() => this.options.log?.(`voice warm-up (${reason}): Kokoro ready in ${Date.now() - started}ms`))
      .catch((err) => { this.kokoroFailedAt = Date.now(); this.kokoroLastError = String(err); this.options.log?.(`voice warm-up (${reason}): Kokoro failed: ${String(err)}`); });
  }

  /** Build 291: at app start, the chosen voice is made ready (Voice Studio started if registered, Kokoro loaded). */
  private warmChosenVoice(reason: string): void {
    const engine = this.ttsPreference();
    if (engine === 'voicestudio') this.warmVoiceStudio(reason);
    else if (engine === 'kokoro') this.warmKokoro(reason);
  }

  /**
   * Build 262: loads the Voice Studio voice once in the background, so the first spoken reply is warm. Measured
   * 2026-12-04: OmniVoice takes ~65 s to load cold (longer than the 60 s reply timeout, so Piper spoke the first reply)
   * and 1.3-2.2 s per sentence once loaded. Runs only when Voice Studio is the chosen engine and answers its health
   * check; one at a time; nothing is played. Off with PANDESH_VOICE_WARMUP=0.
   */
  private warmVoiceStudio(reason: string): void {
    if (process.env.PANDESH_VOICE_WARMUP === '0' || process.env.VITEST || this.voiceStudioWarming) return;
    if (this.ttsPreference() !== 'voicestudio') return;
    const config = this.voiceStudioConfig();
    this.voiceStudioWarming = true;
    const started = Date.now();
    // Build 291: not answering → Pandesh starts it (when registered), then loads the voice.
    void this.voiceStudioService.ensure(`warm-up: ${reason}`)
      .then(async (r) => {
        if (!r.ok) { this.voiceStudioReachable = false; this.options.log?.(`voice warm-up (${reason}): Voice Studio not ready (${r.step}); skipped`); return; }
        await synthesizeVoiceStudio(config, 'Hello.', undefined, 180_000);
        this.voiceStudioReachable = true;
        this.voiceStudioFailedAt = 0;
        this.options.log?.(`voice warm-up (${reason}): Voice Studio ready in ${Date.now() - started}ms (voice=${config.voice})`);
      })
      .catch((err) => this.options.log?.(`voice warm-up (${reason}) failed after ${Date.now() - started}ms: ${String(err)}`))
      .finally(() => { this.voiceStudioWarming = false; });
  }

  /**
   * Voice Studio WAV, or the reason it cannot speak this piece (the caller says so and a backup voice speaks).
   * Build 291: when it is down, Pandesh starts it in the background (registered service), so the next reply is in the
   * chosen voice again; the current piece is never held for the ~30-90 s a cold start takes.
   */
  private async trySynthesizeVoiceStudio(text: string): Promise<{ wav: Buffer; engine: string } | { why: string }> {
    const status = this.voiceStudioService.getStatus();
    if (status.state === 'starting') return { why: 'is starting' };
    // Still loading the voice: a backup speaks now rather than making the person wait up to a minute.
    if (this.voiceStudioWarming) { this.options.log?.('speakText: Voice Studio is still loading its voice; a backup speaks this one'); return { why: 'is still loading its voice' }; }
    // After a failure, go straight to the backup for a short cooldown instead of waiting on a dead service each reply.
    if (Date.now() - this.voiceStudioFailedAt < 30_000) return { why: status.state === 'not_registered' ? 'is not running (Settings → Voice → Let Pandesh start Voice Studio)' : 'is not answering' };
    const config = this.voiceStudioConfig();
    const started = Date.now();
    try {
      const wav = await synthesizeVoiceStudio(config, text);
      this.voiceStudioReachable = true;
      this.options.log?.(`speakText: voicestudio ${Date.now() - started}ms (model=${config.model}, voice=${config.voice})`);
      return { wav, engine: `voicestudio (${this.voiceStudioVoice() ?? 'default'})` };
    } catch (err) {
      this.voiceStudioFailedAt = Date.now();
      this.voiceStudioReachable = false;
      const unreachable = /fetch failed|ECONNREFUSED|aborted|timed? ?out/i.test(String(err));
      this.options.log?.(`speakText: voicestudio failed${unreachable ? ' (not answering); starting it' : ''}: ${String(err)}`);
      if (unreachable) this.warmVoiceStudio('speech found it down');
      // Whether Pandesh can start it is known only once Core has been asked; the next piece says "is starting" or why not.
      return { why: unreachable ? 'is not running' : `failed (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  /** Pocket TTS WAV, or null to fall back to the existing engine (not selected, not provisioned, or failing). */
  private async trySynthesizePocket(text: string): Promise<Buffer | null> {
    if (this.ttsPreference() !== 'pocket' || !probePocketTts(this.options.productRoot).ready) return null;
    // After a failure, go straight to the fallback for a short cooldown instead of re-paying engine start.
    if (Date.now() - this.pocketFailedAt < 30_000) return null;
    this.pocketTts ??= new PocketTtsEngine({
      productRoot: this.options.productRoot,
      dataDir: this.dataDir,
      log: this.options.log,
    });
    try {
      const result = await this.pocketTts.synthesize(text);
      this.options.log?.(
        `speakText: pocket start=${result.startMs}ms firstAudio=${result.firstAudioMs}ms total=${result.totalMs}ms`,
      );
      return result.wav;
    } catch (err) {
      if (err instanceof PocketTtsCancelled) return null;
      this.pocketFailedAt = Date.now();
      this.options.log?.(`speakText: pocket failed, falling back to piper: ${String(err)}`);
      return null;
    }
  }

  stopSpeaking(reason: 'button' | 'host' = 'button'): DesktopSnapshot {
    this.pocketTts?.cancel();
    this.speakGeneration += 1;
    this.speaking = false;
    this.emitVoice({
      kind: 'speak_stopped',
      reason,
      at: nowIso(),
      interruption: reason === 'button' ? 'button_stop' : 'host_stop',
    });
    return this.snapshot();
  }

  markPlaybackFinished(): DesktopSnapshot {
    this.speaking = false;
    this.options.log?.('markPlaybackFinished: speaking=false');
    this.emitVoice({ kind: 'speak_finished', at: nowIso() });
    return this.snapshot();
  }

  async transcribeUtteranceWavBase64(wavBase64: string, voiceTurnId?: string): Promise<DesktopTranscribeResult> {
    const trimmed = String(wavBase64 ?? '').trim();
    if (!trimmed) throw new Error('no audio was captured');
    const wavBytes = Buffer.from(trimmed, 'base64');
    if (wavBytes.length < 44) throw new Error('captured audio is too short to transcribe');
    const turnTag = voiceTurnId ? ` turn=${voiceTurnId}` : '';
    const startedNs = process.hrtime.bigint();
    this.options.log?.(`[voice]${turnTag} stage=asr_started`);
    const { transcript, engine, review } = await transcribeDesktopUtterance(this.options.productRoot, wavBytes, this.dataDir);
    const asrMs = Number(process.hrtime.bigint() - startedNs) / 1e6;
    this.options.log?.(
      `[voice]${turnTag} stage=asr_completed asrMs=${Math.round(asrMs)} engine=${engine} chars=${transcript?.length ?? 0} review=${review.required}`,
    );
    // An empty transcript here is routine, not exceptional: Whisper can
    // hallucinate a non-speech caption ("[MUSIC]") on silence/ambient noise,
    // which is already stripped to '' upstream. Throwing would surface a
    // raw IPC error instead of the renderer's normal "no speech captured"
    // message, so return it and let the caller decide.
    return { transcript, engine, review: { required: review.required, reasons: review.reasons, corrections: review.corrections } };
  }

  async refreshHostTelemetry(): Promise<DesktopHostTelemetry> {
    const apiBase = this.selectedInferenceProvider === 'openrouter'
      ? OPENROUTER_OFFICIAL_API_BASE
      : (this.provider?.apiBase ?? defaultOllamaUrl());
    this.hostTelemetry = await collectDesktopHostTelemetry({
      folder: this.folder,
      apiBase,
    });
    return this.hostTelemetry;
  }

  getHostTelemetry(): DesktopHostTelemetry | null {
    return this.hostTelemetry ? { ...this.hostTelemetry } : null;
  }

  onEvent(listener: (event: DesktopActivityEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): DesktopSnapshot {
    const running = Boolean(this.active && !this.active.terminal);
    const terminal = Boolean(this.active?.terminal);
    const openRouter = this.openRouterStatus();
    const inference = this.selectedInferenceProvider;
    const displayProvider = running && this.active
      ? (this.activeProvider ?? inference)
      : inference;
    const displayRouting = displayProvider === 'openrouter'
      ? 'explicit-openrouter'
      : displayProvider === 'cloud'
        ? 'explicit-cloud'
        : 'local-only';
    const modelIsAuto = inference === 'ollama' && this.operatorSelectedModel === AUTO_MODEL;
    const cloudSelection = this.selectedCloudSelection();
    const displayModel = running && this.activeModel
      ? this.activeModel
      : displayProvider === 'openrouter'
        ? (openRouter.model ?? null)
        : displayProvider === 'cloud' && cloudSelection
          ? cloudSelection.modelId
          // D9: under Auto the configured label (gemma4:12b) is not what ran; show the model Core
          // last actually chose, or nothing until it has chosen one.
          : modelIsAuto
            ? (this.activeModel && this.activeModel !== AUTO_MODEL ? this.activeModel : null)
            : (this.provider?.model ?? null);
    const displayApiBase = displayProvider === 'openrouter'
      ? OPENROUTER_OFFICIAL_API_BASE
      : (this.provider?.apiBase ?? defaultOllamaUrl());
    return {
      coreState: this.coreState,
      coreDetail: this.coreDetail,
      folder: this.folder,
      workspace: this.workspaceView(),
      recentWorkspaces: this.recentWorkspaces.map((r) => ({ ...r })),
      model: displayModel,
      modelIsAuto,
      autoRouting: this.autoRouting,
      modelAvailable: displayProvider === 'openrouter' ? null : this.modelAvailable,
      modelServerReachable: displayProvider === 'openrouter' ? null : this.modelServerReachable,
      installedModels: [...this.installedModels],
      modelChoices: this.modelChoices,
      modelLoading: this.modelLoadingRef,
      modelPicked: inference === 'ollama' ? this.operatorSelectedModel : null,
      cloud: this.getCloudState(),
      selectedInferenceProvider: inference,
      provider: displayProvider,
      routingPolicy: displayRouting,
      apiBase: displayApiBase,
      attemptId: this.active?.attemptId ?? null,
      requestId: this.active?.requestId ?? null,
      task: this.active?.goal ?? null,
      running,
      awaitingApproval: Boolean(this.pending),
      pendingApproval: this.pending?.card ?? null,
      pendingImageApproval: this.pendingImageApproval
        ? {
          approvalId: this.pendingImageApproval.approval.id,
          attemptId: this.activeImageAttemptId,
          presentation: this.pendingImageApproval.approval.presentation ?? null,
          request: {
            prompt: String(this.pendingImageApproval.arguments.prompt ?? ''),
            checkpoint: String(this.pendingImageApproval.arguments.checkpoint ?? ''),
            width: Number(this.pendingImageApproval.arguments.width ?? 0) || null,
            height: Number(this.pendingImageApproval.arguments.height ?? 0) || null,
            outputCount: Number(this.pendingImageApproval.arguments.outputCount ?? 1) || 1,
            toolName: this.pendingImageApproval.toolName ?? 'image_generate',
            seconds: Number(this.pendingImageApproval.arguments.seconds ?? 0) || null,
            fromReference: Boolean(this.pendingImageApproval.arguments.referenceArtifactId || this.pendingImageApproval.arguments.startArtifactId),
          },
        }
        : null,
      internetOn: this.internetOn(),
      pendingWeatherApproval: this.pendingWeatherApproval
        ? { approvalId: this.pendingWeatherApproval.approval.id, attemptId: this.activeWeatherAttemptId, presentation: this.pendingWeatherApproval.approval.presentation ?? null }
        : null,
      taskScope: this.taskScope,
      coreBuild: this.coreBuild,
      workers: listWorkerOptions().map((option) => ({ ...option })),
      selectedWorker: this.selectedWorker,
      selectedAgentId: this.selectedAgentId,
      activeWorker: this.activeWorker,
      openRouter: this.openRouterStatus(),
      localSpeech: this.getLocalSpeechStatus(),
      localSpeechResponse: this.getLocalSpeechResponseStatus(),
      voiceSettings: this.getVoiceSettings(),
      wakeWord: this.getWakeWordStatus(),
      wakeDiagnostics: this.getWakeDiagnostics(),
      voiceMode: this.voiceMode,
      speaking: this.speaking,
      interactionMode: this.interactionMode,
      lastTurnOutcome: this.lastTurnOutcome,
      turnOutcomeKind: this.turnOutcomeKind,
      blockedReason: this.blockedReason,
      speechInterrupt: {
        buttonStop: this.speaking,
        spokenBargeIn: false,
        spokenBargeInBlocker: this.speaking
          ? 'Spoken interruption is unavailable while microphone capture is suppressed during playback. Use Stop.'
          : '',
      },
      hostTelemetry: this.hostTelemetry,
      everydayTools: this.everydayTools,
      commandQueue: this.commandQueue,
      gmail: this.gmailStatus(),
      stagedAttachments: this.attachmentStaging.list(),
      modelNote: this.modelNote,
      selectedConversationId: this.selectedConversationId,
      permission: this.permissionFor(this.selectedConversationId),
      // A host-side placeholder (image_*) is not a Core conversation; exposing it makes the UI open a conversation that does not exist.
      activeConversationId: this.active && !isPlaceholderConversationId(this.active.conversationId) ? this.active.conversationId : null,
      workspaceActivities: this.workspaceActivitiesForView(),
      cockpit: this.active
        ? projectMissionCockpit(this.cockpitEvents, {
          requestId: this.active.requestId,
          attemptId: this.active.attemptId,
          running,
          terminal,
          pendingApproval: this.pending?.card ?? null,
          approvedApproval: this.approvedApproval,
          startedAt: this.missionStartedAt,
          nowMs: Date.now(),
          spendCapUsd: this.activeSpendCapUsd,
        })
        : emptyMissionCockpit(),
    };
  }

  /** Non-secret OpenRouter readiness for the snapshot. Never loads the key. */
  openRouterStatus(): DesktopOpenRouterStatus {
    const config = resolveOpenRouterConfig({
      selectedWorkspaceRoot: this.folder,
      productRoot: this.options.productRoot,
    });
    return {
      keyConfigured: openRouterApiKeyPresent(this.dataDir),
      apiBase: OPENROUTER_OFFICIAL_API_BASE,
      model: config.model,
      maxUsd: config.maxUsd,
      submissionReady: OPENROUTER_SUBMISSION_READY,
      statusDetail: OPENROUTER_SUBMISSION_READY
        ? 'OpenRouter may be selected when key, model, and USD cap are configured'
        : OPENROUTER_NOT_READY_MESSAGE,
    };
  }

  /**
   * Host-only set/replace. Key is accepted only on this path, encrypted with
   * OS-backed safeStorage, and never returned, logged, or put on the snapshot.
   */
  setOpenRouterApiKey(apiKey: string): DesktopOpenRouterKeyResult {
    const box = tryElectronSecretBox();
    if (!box) {
      throw new Error('host encrypted storage is not available; refusing to persist OpenRouter API key');
    }
    storeOpenRouterApiKey(this.dataDir, apiKey, box);
    this.emit({ kind: 'status', at: nowIso(), summary: 'OpenRouter API key stored (encrypted)' });
    return { keyConfigured: true };
  }

  clearOpenRouterApiKey(): DesktopOpenRouterKeyResult {
    clearOpenRouterApiKey(this.dataDir);
    this.emit({ kind: 'status', at: nowIso(), summary: 'OpenRouter API key cleared' });
    return { keyConfigured: false };
  }

  /** Non-secret Gmail connection status for the snapshot. Never loads a token. */
  gmailStatus(): DesktopSnapshot['gmail'] {
    const cache = this.gmailStatusCache;
    let clientSource: GoogleOAuthClientSource = null;
    let clientHint: string | null = null;
    let configBlocker: string | null = null;
    try {
      const resolved = resolveGoogleOAuthClient(this.dataDir, tryElectronSecretBox());
      clientSource = resolved.source;
      clientHint = maskGoogleClientId(resolved.config.clientId);
    } catch (err) {
      configBlocker = err instanceof Error ? err.message : String(err);
    }
    // "Connected" is only ever claimed after OAuth succeeded AND Core's live
    // Gmail probe passed against the real API for this very session — a
    // stored credential alone (e.g. right after a restart) is not verified.
    const verified = Boolean(cache.connected && cache.accountEmail && !cache.capabilityBlocker && cache.lastRefreshedAt);
    const failure = this.googleConnectError ?? cache.lastError ?? (cache.connected ? cache.capabilityBlocker : null);
    return {
      ...cache,
      configBlocker,
      connecting: this.googleConnecting,
      clientSource,
      clientHint,
      verified,
      calendarAccess: cache.scopes.includes(GOOGLE_CALENDAR_SCOPE) ? 'granted' : 'not_granted',
      inboxOrganization: cache.scopes.includes(GMAIL_MODIFY_SCOPE) ? 'granted' : 'not_granted',
      services: googleServicesOf(cache.scopes),
      calendarBlocker: cache.calendarBlocker,
      coreAccess: this.googleCoreAccess,
      helperStaged: this.googleHelperPath() !== null,
      recovery: classifyGoogleError(failure),
      label: cache.accountEmail ? this.googleExtraAccounts.labelOf(cache.accountEmail) : null,
      extraAccounts: this.googleExtraAccounts.list().map((a) => ({
        accountEmail: a.accountEmail, label: a.label, connected: a.connected, lastError: a.lastError, lastRefreshedAt: a.lastRefreshedAt,
        calendarAccess: a.scopes.includes(GOOGLE_CALENDAR_SCOPE) ? 'granted' as const : 'not_granted' as const,
        services: googleServicesOf(a.scopes),
      })),
      addingAccount: this.googleAddingAccount,
      extraAccountsError: this.googleExtraError,
    };
  }

  /** Build 258: Google's account chooser in the browser; the chosen account becomes one more Google account. */
  async addGoogleAccount(): Promise<DesktopSnapshot['gmail']> {
    this.googleExtraError = null;
    if (!this.gmailStatusCache.connected) {
      this.googleExtraError = 'Connect your main Google account first; then add the others.';
      return this.gmailStatus();
    }
    this.googleAddingAccount = true;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Waiting for Google sign-in (another account) in your browser…' });
    try {
      const added = await this.googleExtraAccounts.add();
      this.emit({ kind: 'status', at: nowIso(), summary: `Google account added (${added.accountEmail})` });
    } catch (err) {
      this.googleExtraError = err instanceof Error ? err.message : String(err);
    } finally {
      this.googleAddingAccount = false;
    }
    return this.gmailStatus();
  }

  /** Build 258: the owner's name for any Google account (main or extra); empty removes it. */
  async renameGoogleAccount(accountEmail: string, label: string): Promise<DesktopSnapshot['gmail']> {
    this.googleExtraError = null;
    try {
      await this.googleExtraAccounts.rename(accountEmail, label);
      // The main account learns its new name on its next push; push now.
      if (this.gmailStatusCache.accountEmail?.toLowerCase() === accountEmail.trim().toLowerCase()) await this.gmailTokenManager.ensureFreshAccessToken();
    } catch (err) {
      this.googleExtraError = err instanceof Error ? err.message : String(err);
    }
    return this.gmailStatus();
  }

  /** Build 258: disconnects one extra Google account (the main one uses disconnectGmail). */
  async removeGoogleAccount(accountEmail: string): Promise<DesktopSnapshot['gmail']> {
    this.googleExtraError = null;
    try {
      await this.googleExtraAccounts.remove(accountEmail);
      this.emit({ kind: 'status', at: nowIso(), summary: `Google account disconnected (${accountEmail})` });
    } catch (err) {
      this.googleExtraError = err instanceof Error ? err.message : String(err);
    }
    return this.gmailStatus();
  }

  /** The pinned `gws` helper Core needs for live Gmail calls: an explicit
   * `KARKEDIKHA_GWS_BIN`, else the build-time staged `runtime/gws/gws.exe`
   * next to the product. Presence only — Core verifies the pinned digest. */
  private googleHelperPath(): string | null {
    const explicit = process.env.KARKEDIKHA_GWS_BIN?.trim();
    if (explicit) return fs.existsSync(explicit) ? explicit : null;
    const staged = path.join(this.options.productRoot, 'runtime', 'gws', 'gws.exe');
    return fs.existsSync(staged) ? staged : null;
  }

  /** Stores the operator's own OAuth Desktop client (encrypted). Validation
   * errors are plain, actionable sentences shown verbatim in the UI. */
  saveGoogleOAuthClient(clientId: string, clientSecret: string): DesktopSnapshot['gmail'] {
    if (this.gmailStatusCache.connected) {
      throw new Error('Disconnect Google before changing the OAuth client — the existing sign-in belongs to the old one.');
    }
    const validated = validateGoogleOAuthClientInput(clientId, clientSecret);
    storeGoogleOAuthClient(this.dataDir, validated, tryElectronSecretBox());
    this.googleConnectError = null;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Google OAuth client saved' });
    return this.gmailStatus();
  }

  /** Cancels a sign-in that is waiting on the browser (recovery for a closed tab). */
  cancelGoogleConnect(): DesktopSnapshot['gmail'] {
    this.gmailTokenManager.cancelConnect();
    this.googleExtraAccounts.cancelAdd(); // Build 258: "Add Google account" waits on the browser too.
    return this.gmailStatus();
  }

  /** Imports the OAuth client from Google's "Download JSON" file (picked by the user in a native dialog). */
  importGoogleOAuthClientJson(text: string): DesktopSnapshot['gmail'] {
    const parsed = parseGoogleClientSecretJson(text);
    return this.saveGoogleOAuthClient(parsed.clientId, parsed.clientSecret ?? '');
  }

  async clearGoogleOAuthClient(): Promise<DesktopSnapshot['gmail']> {
    await this.disconnectGmail();
    clearStoredGoogleOAuthClient(this.dataDir);
    this.googleConnectError = null;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Google OAuth client removed' });
    return this.gmailStatus();
  }

  /** Opens the system browser for Google sign-in and waits for the loopback
   * callback — see `gmailOAuth.ts`/`gmailTokenManager.ts`. Failures (missing
   * client, user cancelled, timeout, Google rejecting the client, …) are
   * recorded and returned in the status with a recovery guide rather than
   * thrown, so the UI can show exactly what to do next. */
  async connectGmail(): Promise<DesktopSnapshot['gmail']> {
    this.googleConnectError = null;
    this.googleConnecting = true;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Waiting for Google sign-in in your browser…' });
    try {
      await this.gmailTokenManager.connect();
      await this.grantGmailPermissions();
    } catch (err) {
      this.googleConnectError = err instanceof Error ? err.message : String(err);
    } finally {
      this.googleConnecting = false;
    }
    await this.refreshGoogleCoreAccess();
    return this.gmailStatus();
  }

  /**
   * "Allow" on a Google account that is still signed in but whose Pandesh access is not granted (Build 236: Build 235 withdrew
   * grants that no person had made; the only way back was Disconnect → Connect Google). The person's click in the app, sent
   * through the host like every grant, so Core records it as a person's decision. Nothing else changes.
   */
  async allowGoogleAccess(): Promise<DesktopSnapshot['gmail']> {
    this.googleConnectError = null;
    try {
      await this.grantGmailPermissions();
    } catch (err) {
      this.googleConnectError = err instanceof Error ? err.message : String(err);
    }
    await this.refreshGoogleCoreAccess();
    return this.gmailStatus();
  }

  /** Core's own read grant for Gmail and Calendar; unknown (null) until Core has answered once. */
  private async refreshGoogleCoreAccess(): Promise<void> {
    try {
      const { connectors } = await this.requireClient().listConnectors();
      this.setGoogleCoreAccess(connectors);
    } catch {
      /* unknown: the card keeps its sign-in wording */
    }
  }

  private setGoogleCoreAccess(connectors: ConnectorStatus[]): void {
    const read = (id: string) => Boolean(connectors.find((c) => c.id === id)?.permissions?.read);
    if (!connectors.some((c) => c.id === 'gmail')) return;
    this.googleCoreAccess = { gmail: read('gmail'), calendar: read('google_calendar'), drive: read('google_drive'), tasks: read('google_tasks') };
  }

  async disconnectGmail(): Promise<DesktopSnapshot['gmail']> {
    this.googleConnectError = null;
    await this.gmailTokenManager.disconnect();
    await this.revokeGmailPermissions();
    await this.refreshGoogleCoreAccess();
    this.pendingGmailApproval = null;
    return this.gmailStatus();
  }

  /** Opt-in, incremental: asks Google for ONLY the gmail.modify permission so Pandesh can organize mail. Failures are
   * recorded in the status like a connect failure; the existing sign-in is never touched by a refusal. */
  async allowInboxOrganization(): Promise<DesktopSnapshot['gmail']> {
    this.googleConnectError = null;
    this.googleConnecting = true;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Waiting for Google to confirm the inbox organization permission…' });
    try {
      await this.gmailTokenManager.grantInboxOrganization();
    } catch (err) {
      this.googleConnectError = err instanceof Error ? err.message : String(err);
    } finally {
      this.googleConnecting = false;
    }
    return this.gmailStatus();
  }

  /** Build 261: turns Drive/Tasks on for one account (main or extra) through a full Google re-consent. A refusal leaves
   * the existing sign-in as it was; the result says what Google granted. */
  async enableGoogleServices(accountEmail: string, services: GoogleService[]): Promise<{ status: DesktopSnapshot['gmail']; enabled: GoogleService[]; declined: GoogleService[]; lost: string[] }> {
    const wanted = [...new Set(services.filter((s): s is GoogleService => s === 'drive' || s === 'tasks'))];
    this.googleConnectError = null;
    this.googleExtraError = null;
    this.googleConnecting = true;
    this.emit({ kind: 'status', at: nowIso(), summary: 'Waiting for Google to confirm the new permissions…' });
    let verdict = { enabled: [] as GoogleService[], declined: wanted, lost: [] as string[] };
    try {
      const main = this.gmailStatusCache.accountEmail;
      verdict = main && main.toLowerCase() === accountEmail.trim().toLowerCase()
        ? await this.gmailTokenManager.enableServices(wanted)
        : await this.googleExtraAccounts.enableServices(accountEmail, wanted);
    } catch (err) {
      this.googleExtraError = err instanceof Error ? err.message : String(err);
    } finally {
      this.googleConnecting = false;
    }
    // The person just said yes to these services at Google: open Pandesh's own gate for them too (same click, same person).
    if (verdict.enabled.length) { try { await this.grantGmailPermissions(); } catch (err) { this.googleExtraError = err instanceof Error ? err.message : String(err); } }
    await this.refreshGoogleCoreAccess();
    return { status: this.gmailStatus(), ...verdict };
  }

  /** Gmail diagnostics "Retry" — re-checks Core's live capability health
   * without touching OAuth connection state at all. */
  async retryGmailProbe(): Promise<DesktopSnapshot['gmail']> {
    await this.gmailTokenManager.retryProbe();
    await this.refreshGoogleCoreAccess();
    return this.gmailStatus();
  }

  /** Single-user desktop app: once the operator has connected their own
   * Google account through the OAuth consent screen, all three tiers are
   * granted immediately — the human-in-the-loop control that actually
   * matters is the per-action approval card (and, for sending, the
   * draft-bound digest re-verification), not withholding this coarser gate
   * from the account's own owner. */
  private async grantGmailPermissions(): Promise<void> {
    const client = this.requireClient();
    for (const tier of ['read', 'draft', 'execute'] as const) {
      await client.setConnectorPermission('gmail', { tier, granted: true });
    }
    // Calendar rides the same sign-in; its tiers are only opened when Google
    // actually granted the Calendar scope. Each write still needs its own approval card.
    if (this.gmailStatusCache.scopes.includes(GOOGLE_CALENDAR_SCOPE)) {
      for (const tier of ['read', 'draft', 'execute'] as const) {
        await client.setConnectorPermission('google_calendar', { tier, granted: true });
      }
    }
    // Build 276: Drive and Tasks the same way, when Google granted them for any connected account. Before, "Enable Drive & Tasks"
    // got Google's consent but Pandesh never opened its own gate, so every Drive search ended "does not have the 'read' permission".
    const scopes = [this.gmailStatusCache.scopes, ...this.googleExtraAccounts.list().map((a) => a.scopes)];
    const anyHas = (service: GoogleService) => scopes.some((s) => googleServicesOf(s)[service]);
    if (anyHas('drive')) await client.setConnectorPermission('google_drive', { tier: 'read', granted: true }); // read-only by design
    if (anyHas('tasks')) {
      for (const tier of ['read', 'draft', 'execute'] as const) await client.setConnectorPermission('google_tasks', { tier, granted: true });
    }
  }

  private async revokeGmailPermissions(): Promise<void> {
    try {
      const client = this.requireClient();
      for (const tier of ['read', 'draft', 'execute'] as const) {
        await client.setConnectorPermission('gmail', { tier, granted: false });
        await client.setConnectorPermission('google_calendar', { tier, granted: false });
        await client.setConnectorPermission('google_drive', { tier, granted: false });
        await client.setConnectorPermission('google_tasks', { tier, granted: false });
      }
    } catch {
      /* Core may not be reachable; local disconnect already happened */
    }
  }

  private static readonly GMAIL_UI_TOOLS = new Set(['gmail_search', 'gmail_read_thread', 'gmail_create_draft', 'gmail_send_draft']);

  /** The one entry point the Gmail UI surface uses to run any of its four
   * typed actions — bounded to exactly those tool names (defense in depth on
   * top of Core's own allowlist), always through the same governed
   * dispatch/approval path every other consequential Core action uses. */
  async dispatchGmailAction(toolName: string, args: Record<string, unknown>): Promise<DesktopGmailActionResult> {
    if (!DesktopSession.GMAIL_UI_TOOLS.has(toolName)) {
      throw new Error(`'${toolName}' is not a Gmail action this surface may call`);
    }
    const client = this.requireClient();
    const result = await client.dispatchCapability({
      correlationId: 'gmail-ui',
      toolName,
      arguments: args,
      cwd: this.folder ?? this.dataDir,
    });
    if (result.outcome === 'approval_required') {
      this.pendingGmailApproval = { toolName, arguments: args, approval: result.approval };
    }
    return toGmailActionResultView(result);
  }

  /** Resolves the one pending Gmail approval (e.g. the send-confirmation
   * card) and, on approval, re-dispatches the identical {toolName,arguments}
   * so the caller gets the executed outcome in one round trip — mirrors the
   * existing restored-approval pattern in `resolvePending` above. */
  async resolveGmailApproval(approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopGmailActionResult> {
    const held = this.pendingGmailApproval;
    if (!held || held.approval.id !== approvalId) {
      throw new Error('no matching pending Gmail approval');
    }
    this.pendingGmailApproval = null;
    const client = this.requireClient();
    await client.resolveCapabilityApproval(approvalId, {
      resolution,
      attemptId: held.approval.attemptId,
      expectedAttemptRevision: held.approval.expectedAttemptRevision,
      expectedAttemptStatus: held.approval.expectedAttemptStatus,
      requestedActionDigest: held.approval.requestedActionDigest,
      frozenContextHash: held.approval.frozenContextHash,
    });
    if (resolution === 'rejected') {
      return { outcome: 'denied', reason: 'rejected by operator' };
    }
    const result = await client.dispatchCapability({
      correlationId: 'gmail-ui',
      toolName: held.toolName,
      arguments: held.arguments,
      cwd: this.folder ?? this.dataDir,
    });
    return toGmailActionResultView(result);
  }

  /** Local-only summary of an already-fetched thread's messages, using the
   * currently selected local Ollama model. Never reaches OpenRouter — see
   * `core/runtime/gmailSummary.ts`. */
  async summarizeGmailThread(messages: Array<{ from: string; subject: string; date: string; bodyText: string }>): Promise<{ summary: string }> {
    const client = this.requireClient();
    const model = await this.resolveSummarizationModel();
    return client.summarizeGmailThread({ model, messages });
  }

  /**
   * Resolves the concrete, currently-installed local model Gmail
   * summarization should use — always against the live Ollama catalog, never
   * `resolveDesktopProviderConfig`'s synchronous best-effort label and never
   * a stale legacy editor setting. An explicit operator selection that is no
   * longer installed fails closed rather than silently substituting; Auto
   * uses Core's own chat preference chain (`core/domain/modelRouting.ts`)
   * filtered to what is actually installed.
   */
  private async resolveSummarizationModel(): Promise<string> {
    const installed = await this.refreshInstalledModels();
    const isInstalled = (name: string) => installed.includes(name) || installed.some((m) => m === name || m.startsWith(`${name}:`));
    if (this.operatorSelectedModel && this.operatorSelectedModel !== AUTO_MODEL) {
      if (!isInstalled(this.operatorSelectedModel)) {
        throw new Error(`Selected model '${this.operatorSelectedModel}' is not installed. Select an installed model.`);
      }
      return this.operatorSelectedModel;
    }
    const candidate = [AUTO_PRIMARY_MODEL, AUTO_FALLBACK_MODEL, AUTO_RETAINED_MODEL].find(isInstalled);
    if (!candidate) {
      throw new Error('no installed local model is available for summarization; install an Ollama model or select one in Pandesh');
    }
    return candidate;
  }

  /**
   * Jarvis Connector Foundation host-only set/replace. Mirrors
   * `setOpenRouterApiKey`: the credential is accepted only on this path,
   * encrypted with OS-backed safeStorage, and never returned, logged, or put
   * on the renderer snapshot. Core sees only the decrypted value injected
   * into its own process env on next start (`coreExtraEnv`).
   */
  setConnectorCredential(connectorId: ConnectorId, credential: string): { configured: boolean } {
    const box = tryElectronSecretBox();
    if (!box) {
      throw new Error('host encrypted storage is not available; refusing to persist connector credential');
    }
    storeConnectorCredential(this.dataDir, connectorId, credential, box);
    this.emit({ kind: 'status', at: nowIso(), summary: `${connectorId} credential stored (encrypted)` });
    return { configured: true };
  }

  clearConnectorCredential(connectorId: ConnectorId): { configured: boolean } {
    clearConnectorCredential(this.dataDir, connectorId);
    this.emit({ kind: 'status', at: nowIso(), summary: `${connectorId} credential cleared` });
    return { configured: false };
  }

  private coreExtraEnv(): Record<string, string> {
    this.refreshProviderSoft();
    const openRouter = resolveOpenRouterConfig({
      selectedWorkspaceRoot: this.folder,
      productRoot: this.options.productRoot,
    });
    const box = tryElectronSecretBox();
    const env = buildDesktopCoreExtraEnv({
      ollamaModel: this.provider?.model || 'unset',
      ollamaApiBase: this.provider?.apiBase ?? defaultOllamaUrl(),
      hostBrowserBin: resolveHostBrowserBin() ?? undefined,
      openRouterModel: openRouter.model,
      openRouterMaxUsd: openRouter.maxUsd,
      openRouterApiKey: loadOpenRouterApiKey(this.dataDir, box),
    });
    // Jarvis Connector Foundation: any stored Gmail/Google Calendar/WhatsApp/
    // Printer credential is decrypted host-side and injected into Core's
    // spawn env only — never returned, logged, or put on the renderer
    // snapshot (see apps/desktop/src/host/connectorCredentials.ts).
    Object.assign(env, buildConnectorCredentialEnv(this.dataDir, box));
    // Live Gmail calls need the pinned gws helper; use the staged copy when the
    // operator has not pointed KARKEDIKHA_GWS_BIN somewhere else.
    if (!process.env.KARKEDIKHA_GWS_BIN?.trim()) {
      const helper = this.googleHelperPath();
      if (helper) env.KARKEDIKHA_GWS_BIN = helper;
    }
    if (process.env.KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH) {
      env.KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH = process.env.KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH;
    }
    env.KARKEDIKHA_HOST_TOKEN = getOrCreateHostToken(this.dataDir);
    const confirmMs = process.env.KARKEDIKHA_COMMAND_QUEUE_CONFIRM_MS?.trim();
    if (confirmMs) env.KARKEDIKHA_COMMAND_QUEUE_CONFIRM_MS = confirmMs;
    return env;
  }

  /**
   * Runs at most once per Desktop profile (`selected-model.json` presence is
   * the marker — see `desktopModelSelection.ts`): a fresh profile defaults to
   * Auto and persists that choice immediately, adopting a legacy
   * `.vscode`/Cursor/VS Code `ollama-agent.*` chat-model setting only when it
   * is currently installed. After this runs once, `resolveDesktopProviderConfig`
   * never reads those editor settings again — Jarvis's own persisted
   * selection is authoritative from here on, per AI_OS_STATE.md's model
   * ownership fix.
   */
  private async runLegacyModelMigrationIfNeeded(): Promise<void> {
    if (this.operatorSelectedModel !== null) return;
    const legacy = resolveLegacyModelForMigration({
      selectedWorkspaceRoot: this.folder,
      productRoot: this.options.productRoot,
    });
    let migrated: string | null = null;
    if (legacy) {
      try {
        const installed = await listInstalledOllamaModels(this.provider?.apiBase ?? defaultOllamaUrl());
        const isInstalled = installed.includes(legacy.model)
          || installed.some((name) => name === legacy.model || name.startsWith(`${legacy.model}:`));
        if (isInstalled) migrated = legacy.model;
      } catch {
        // Ollama unreachable at startup — never guess; fall through to Auto.
      }
    }
    this.operatorSelectedModel = migrated ?? AUTO_MODEL;
    writeSelectedModel(this.dataDir, this.operatorSelectedModel);
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: migrated
        ? `Migrated legacy editor model setting '${migrated}' (from ${legacy!.source}) to Jarvis's own model selection, one time only`
        : 'No persisted model selection found; defaulting to automatic local model routing',
    });
  }

  async start(): Promise<void> {
    await this.runLegacyModelMigrationIfNeeded();
    this.refreshProviderSoft();
    this.warmVoiceStudio('start');

    const outcome = await this.newCoreLauncher().ensureCoreRunning();
    this.options.log?.(`Core launcher outcome: ${outcome.state}${'detail' in outcome && outcome.detail ? ` ${outcome.detail}` : ''}`);
    if (outcome.state !== 'connected') {
      this.coreState = outcome.state;
      this.coreDetail = 'detail' in outcome ? outcome.detail : undefined;
      this.emit({ kind: 'error', at: nowIso(), summary: `Core ${outcome.state}${this.coreDetail ? `: ${this.coreDetail}` : ''}` });
      this.scheduleFirstStartRetry(outcome.state);
      return;
    }
    await this.attachCoreClient(outcome.baseUrl);
    this.coreState = 'connected';
    this.coreDetail = undefined;
    this.coreBuild = {
      instanceId: outcome.info.instanceId,
      bundleHash: outcome.info.bundleHash,
      busy: outcome.info.busy,
    };
    this.options.log?.(
      `Core connected instance=${outcome.info.instanceId} bundleHash=${outcome.info.bundleHash ?? 'unknown'} busy=${String(outcome.info.busy ?? false)}`,
    );
    // Gmail's access token lives only in this Core process's memory
    // (gmailAccessTokenStore.ts) — a fresh/restarted Core has none until
    // pushed, regardless of whether Gmail was already connected.
    void this.gmailTokenManager.onCoreReady().then(() => this.googleExtraAccounts.onCoreReady());
    await this.startPostConnectServices();
  }

  /** A reminder or a timer that is due is told on the phones as well: whoever is not at the PC needs it there (29 Dec 2026: it came on the PC only). */
  private tellPhones(input: { id: string; title: string; body: string }): void {
    try { this.options.alertPhones?.(dueNow(input, Date.now())); } catch { /* the PC tells it in any case */ }
  }

  /**
   * What a connected Core is for: reminder alerts, notification delivery and the first reads. Started once, by whichever
   * connection happens first (the first start, the single automatic retry, or "Try again").
   */
  private async startPostConnectServices(): Promise<void> {
    if (this.postConnectStarted) return;
    this.postConnectStarted = true;
    this.reminderScheduler = new EverydayReminderScheduler({
      notify: async (input) => {
        // Mark notified first so sleep/resume cannot double-deliver the same due item.
        try {
          await this.requireClient().markEverydayReminderNotified(input.id);
        } catch (err) {
          this.options.log?.(`mark notified before alert failed: ${(err as Error).message}`);
        }
        this.tellPhones(input);
        if (this.options.notifyReminder) await this.options.notifyReminder(input);
        else this.options.log?.(`reminder due (no desktop notifier): ${input.body}`);
        this.emit({
          kind: 'status',
          at: nowIso(),
          summary: `Desktop alert: ${input.body}`,
          eventType: 'everyday_reminder_alert',
          text: input.id,
        });
        await this.refreshEverydayTools();
      },
      markNotified: async () => {
        // Already marked in notify for at-most-once delivery across resume.
      },
      log: this.options.log,
    });
    // A slow Core must cost time, never the app: wait for the client's own reconnect and retry (startupResilience.ts).
    const init = await runStartupStep('post-connect initialisation', () => this.initialiseAfterConnect(), {
      isReady: () => this.coreState === 'connected',
      waitForReady: (ms) => this.waitForCoreConnected(ms),
      log: this.options.log,
    });
    if (!init.ok) {
      this.coreDetail = `Core is slow to answer (${init.error.message}). Use Retry.`;
      this.options.log?.(`startup: continuing without finishing initialisation: ${init.error.message}`);
      this.emit({ kind: 'error', at: nowIso(), summary: this.coreDetail });
    }
  }

  /** Resolves true once the Core client reports connected, false after `ms`. */
  private async waitForCoreConnected(ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (this.coreState === 'connected') return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return this.coreState === 'connected';
  }

  /** Everything the desktop reads from Core after connecting. Every step is safe to run again. */
  private async initialiseAfterConnect(): Promise<void> {
    await this.refreshEverydayTools();
    this.startNotificationDelivery();
    await this.reconcileRemindersAfterResume('startup');
    await this.refreshCommandQueue();
    await this.requireClient().reconcileCommandQueue();
    await this.refreshCommandQueue();
    this.scheduleQueueOffer();
    await this.refreshModelAvailability();
    await this.refreshAutoRoutingMode();
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: this.operatorSelectedModel === AUTO_MODEL
        ? 'Core connected. Automatic local model routing is selected.'
        : `Core connected. Local model ${this.provider?.model ?? 'unset'} (${this.modelAvailable ? 'installed' : 'missing'}).`,
    });
    await this.refreshInstalledModels();
    await this.refreshCloudCatalog();
    await this.restorePendingApproval(this.selectedConversationId);
    await this.restorePendingMediaApproval(this.selectedConversationId);
    // Seed the permission panel on connect: without this the Auto dialog stays on "Core has not reported what
    // Auto can cover yet" until the first conversation change, and a failed lookup used to latch permanently.
    this.permissionLookupFailures.clear();
    await this.refreshPermission().catch((err) => {
      this.options.log?.(`permission lookup failed on connect: ${(err as Error).message}`);
    });
  }

  /**
   * Creates the Core client for a reachable Core and opens its event stream.
   *
   * Kept separate from `start()` so that "Retry" can attach to a Core that
   * was re-launched after the previous one went away, with exactly the same
   * wiring as the first connection.
   */
  private async attachCoreClient(baseUrl: string): Promise<void> {
    const client = new CoreClient({
      baseUrl,
      token: this.token,
      clientId: this.clientId,
      clientVersion: this.options.bundledCoreVersion ?? '0.1.0',
      clientType: 'desktop',
      hostToken: getOrCreateHostToken(this.dataDir),
      onStatusChange: (status) => {
        this.coreState = mapCoreState(status.state);
        this.coreDetail = status.detail;
        if (status.state === 'connected') {
          this.coreRecoveryAttempted = false;
        } else if (status.state === 'disconnected' && !this.coreRecoveryAttempted) {
          // The Core is gone and the client stopped trying on its own. Bring
          // it back once — a single, bounded attempt, never a loop. If that
          // does not work the operator gets a "Retry" button instead.
          this.coreRecoveryAttempted = true;
          this.options.log?.('core connection lost — re-launching the Core once');
          void this.retryCoreConnection();
        }
        this.emit({ kind: 'status', at: nowIso(), summary: `Core ${status.state}` });
      },
      onRuntimeEvent: (event) => void this.handleRuntimeEvent(event),
      onRuntimeToken: (frame) => this.handleToken(frame),
    });
    this.client = client;
    this.coreBaseUrl = baseUrl;
    await client.start();
    void this.refreshGoogleCoreAccess();
    // Build 291: the chosen voice is made ready at start (after a reboot Voice Studio was down until someone noticed).
    this.warmChosenVoice('app start');
  }

  private newCoreLauncher(): CoreLauncher {
    return new CoreLauncher({
      corePath: this.options.corePath ?? defaultCorePath(this.options.productRoot),
      token: this.token,
      bundledCoreVersion: this.options.bundledCoreVersion ?? resolveBundledCoreVersion(this.options.productRoot),
      dataDir: this.dataDir,
      nodeExecutable: process.env.KARKEDIKHA_DESKTOP_NODE,
      extraEnv: this.coreExtraEnv(),
      log: this.options.log,
    });
  }

  /**
   * A first start that failed gets exactly ONE more try after a short fixed wait, through the same path as "Try again"
   * and under the same guard as the recovery of a lost Core (coreRecoveryAttempted, cleared only by a connection). Never
   * a loop: if the retry fails too, the failed state and its reason stay for the person. A database that cannot be opened,
   * a rejected token and an incompatible Core are not retried: a second try cannot change them.
   */
  private scheduleFirstStartRetry(state: string): void {
    if (!FIRST_START_RETRYABLE_STATES.has(state) || this.coreRecoveryAttempted || this.firstStartRetryTimer) return;
    this.coreRecoveryAttempted = true;
    const delay = this.options.firstStartRetryDelayMs ?? FIRST_START_RETRY_DELAY_MS;
    this.options.log?.(`Core did not start (${state}) — trying once more in ${Math.round(delay / 1000)} s`);
    this.firstStartRetryTimer = setTimeout(() => {
      this.firstStartRetryTimer = null;
      if (this.coreState === 'connected') return; // the person already pressed "Try again"
      void this.retryCoreConnection().catch((err) => this.options.log?.(`automatic retry of the first Core start failed: ${(err as Error).message}`));
    }, delay);
    this.firstStartRetryTimer.unref?.();
  }

  /**
   * Reconnects to the local Core, on the operator's request.
   *
   * The client stops retrying on its own after a bounded number of attempts,
   * so this is the deliberate recovery action behind the "Retry" button. It
   * creates no task, calls no model and touches nothing the operator owns:
   * it re-launches a Core that is gone, or reopens the stream to one that is
   * there.
   */
  async retryCoreConnection(): Promise<DesktopSnapshot> {
    const outcome = await this.newCoreLauncher().ensureCoreRunning();
    this.options.log?.(`Core launcher outcome on retry: ${outcome.state}${'detail' in outcome && outcome.detail ? ` ${outcome.detail}` : ''}`);
    if (outcome.state !== 'connected') {
      this.coreState = outcome.state;
      this.coreDetail = 'detail' in outcome ? outcome.detail : undefined;
      this.emit({ kind: 'error', at: nowIso(), summary: `Core ${outcome.state}` });
      return this.snapshot();
    }
    if (this.client && this.coreBaseUrl === outcome.baseUrl) {
      // The same Core is still there: reopen the stream.
      this.client.retryConnection();
      return this.snapshot();
    }
    // A different Core: attach to it. The old client is disposed first, so
    // it cannot keep reconnecting to a port that no longer answers.
    this.client?.dispose();
    await this.attachCoreClient(outcome.baseUrl);
    this.coreState = 'connected';
    this.coreDetail = undefined;
    this.coreBuild = {
      instanceId: outcome.info.instanceId,
      bundleHash: outcome.info.bundleHash,
      busy: outcome.info.busy,
    };
    // A fresh Core has an empty in-memory access-token slot, so the stored
    // Google token has to be pushed again — otherwise mail and calendar would
    // silently stop working after a Core restart.
    void this.gmailTokenManager.onCoreReady().then(() => this.googleExtraAccounts.onCoreReady());
    // A first start that failed never started these; a Core that came back after a drop already has them.
    await this.startPostConnectServices();
    this.emit({ kind: 'status', at: nowIso(), summary: 'Core reconnected.' });
    return this.snapshot();
  }

  clearFolder(): DesktopSnapshot {
    this.folder = null;
    this.taskScope = null;
    this.workspaceAccess = 'read_write';
    this.workspaceGrantedAt = null;
    this.workspaceSource = null;
    // Both the file this build writes and the one older builds wrote: "Stop using this folder" survives a restart.
    clearWorkspaceRecord(this.dataDir);
    this.refreshProviderSoft();
    void this.refreshModelAvailability();
    void this.refreshInstalledModels();
    this.emit({ kind: 'status', at: nowIso(), summary: 'No workspace selected.' });
    return this.snapshot();
  }

  /**
   * Makes `folder` the workspace. Without `grant` (the Classic folder picker, which has no access choice) the folder
   * gets read and write access, as it always did; the v2 card passes the person's choice through `useWorkspace`.
   */
  setFolder(folder: string, grant: { access?: WorkspaceAccess; source?: WorkspaceSource; grantedAt?: string } = {}): DesktopSnapshot {
    if (!folder || !folder.trim()) {
      return this.clearFolder();
    }
    const resolved = path.resolve(folder.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`folder does not exist: ${resolved}`);
    }
    const check = checkWorkspaceFolder(resolved, { dataDir: this.dataDir });
    if (check.state === 'refused') throw new Error(`Pandesh can't use ${resolved} as the workspace: ${check.reason}.`);
    this.folder = resolved;
    this.workspaceAccess = grant.access ?? 'read_write';
    this.workspaceSource = grant.source ?? 'picker';
    this.workspaceGrantedAt = grant.grantedAt || nowIso();
    this.taskScope = describeDesktopTaskScope(resolved);
    writeWorkspaceRecord(this.dataDir, { folder: resolved, access: this.workspaceAccess, grantedAt: this.workspaceGrantedAt, source: this.workspaceSource });
    if (this.workspaceSource !== 'earlier_build') this.recentWorkspaces = rememberWorkspace(this.dataDir, resolved, this.workspaceAccess);
    this.refreshProviderSoft();
    void this.refreshModelAvailability();
    void this.refreshInstalledModels();
    this.emit({ kind: 'status', at: nowIso(), summary: `Repository ${resolved} (${this.workspaceAccess === 'read' ? 'read only' : 'read and write'})` });
    return this.snapshot();
  }

  /**
   * The person's answer on the v2 folder card: this folder becomes the workspace with the access they ticked. Read is
   * required (a folder Pandesh may not read cannot be a workspace); Write is optional. Refused while a task runs, so a
   * running task never sees its folder change under it.
   */
  useWorkspace(folder: string, access: { read: boolean; write: boolean }, source: 'picker' | 'chat' | 'recent'): DesktopSnapshot {
    if (this.isBusy()) throw new Error('Wait for the running task to finish before changing the workspace folder.');
    if (!access?.read) throw new Error('A workspace needs read access: Pandesh cannot work with a folder it may not read.');
    const check = checkWorkspaceFolder(String(folder ?? ''), { dataDir: this.dataDir });
    if (check.state !== 'ok') throw new Error(`Pandesh can't use ${check.folder} as the workspace: ${check.reason}.`);
    const where = source === 'chat' || source === 'recent' || source === 'picker' ? source : 'picker';
    return this.setFolder(check.folder, { access: access.write ? 'read_write' : 'read', source: where });
  }

  /** Changes what Pandesh may do in the current folder ("Allow writing" / "Make read-only"). Applies from the next message. */
  setWorkspaceAccess(access: WorkspaceAccess): DesktopSnapshot {
    if (!this.folder) throw new Error('No workspace folder is selected.');
    if (this.isBusy()) throw new Error('Wait for the running task to finish before changing what Pandesh may do in this folder.');
    if (!isWorkspaceAccess(access)) throw new Error(`'${String(access)}' is not a folder access level.`);
    return this.setFolder(this.folder, { access, source: this.workspaceSource === 'earlier_build' || !this.workspaceSource ? 'picker' : this.workspaceSource });
  }

  /** Whether `folder` can be the workspace, and what the person should know first (the v2 folder card). */
  checkWorkspaceFolder(folder: string): FolderCheck {
    return withAutoRefusal(checkWorkspaceFolder(String(folder ?? ''), { dataDir: this.dataDir }));
  }

  /**
   * A message that names a folder by its full path, when that folder is not already the workspace (or inside it): the
   * v2 window then asks the person whether to make it the workspace, and with which access, before the message is
   * sent. Null when there is nothing to ask. The disk search is bounded, so a slow drive never holds a message long.
   */
  async inspectFolderMention(text: string): Promise<DesktopFolderMention | null> {
    const needsWrite = asksToChangeFiles(String(text ?? ''));
    // A request to create or change one file names the file, not its folder: its folder is then the one to ask about.
    const mention = await findFolderMentionWithin(String(text ?? ''), FOLDER_MENTION_TIMEOUT_MS)
      ?? (needsWrite ? await Promise.race([findFolderOfNamedFile(String(text ?? '')), new Promise<null>((resolve) => setTimeout(() => resolve(null), FOLDER_MENTION_TIMEOUT_MS))]).catch(() => null) : null);
    if (!mention) return null;
    if (this.folder && folderInside(mention.folder, this.folder)) {
      // Already the workspace. Nothing to ask, unless it is read-only and the message asks to change files there: then the
      // same card comes back for this workspace with Write offered, instead of a refusal in words that sends the person
      // to find a menu.
      if (!(needsWrite && this.workspaceAccess === 'read')) return null;
      const here = withAutoRefusal(checkWorkspaceFolder(this.folder, { dataDir: this.dataDir }));
      return { folder: here.folder, spelled: mention.spelled, check: here, rememberedAccess: 'read', needsWrite: true };
    }
    const check = withAutoRefusal(checkWorkspaceFolder(mention.folder, { dataDir: this.dataDir }));
    const remembered = this.recentWorkspaces.find((r) => folderInside(r.folder, check.folder) && folderInside(check.folder, r.folder));
    return { folder: check.folder, spelled: mention.spelled, check, rememberedAccess: remembered?.access ?? null, ...(needsWrite ? { needsWrite: true } : {}) };
  }

  /** The workspace as the window shows it: the folder, what Pandesh may do there, and since when. */
  private workspaceView(): DesktopWorkspaceView | null {
    if (!this.folder) return null;
    return { folder: this.folder, access: this.workspaceAccess, grantedAt: this.workspaceGrantedAt, source: this.workspaceSource ?? 'picker' };
  }

  restoreLastFolder(): DesktopSnapshot | null {
    if (this.folder) return this.snapshot();
    const previous = readWorkspaceRecord(this.dataDir);
    if (!previous) return null;
    try {
      return this.setFolder(previous.folder, { access: previous.access, source: previous.source, grantedAt: previous.grantedAt });
    } catch (err) {
      this.options.log?.(`last workspace unavailable: ${(err as Error).message}`);
      return null;
    }
  }

  async restoreActiveTask(): Promise<DesktopSnapshot> {
    if (!this.folder) this.restoreLastFolder();
    if (!this.folder || (this.active && !this.active.terminal)) return this.snapshot();
    const client = this.requireClient();
    const rehydration = await client.getWorkspaceAttemptRehydration(this.folder);
    const record = rehydration.attempts[0];
    if (!record || record.recovery === 'terminal' || record.recovery === 'requires_reconciliation') {
      return this.snapshot();
    }
    const conversationId = record.request.conversationId;
    if (!conversationId) return this.snapshot();
    this.taskScope = authorizeDesktopTaskScope(describeDesktopTaskScope(this.folder)!);
    this.active = {
      attemptId: record.attempt.id,
      requestId: record.request.id,
      conversationId,
      goal: record.context.taskInput || record.request.currentMessage,
      tokenBuffer: '',
      terminal: false,
    };
    this.cockpitEvents = [];
    this.approvedApproval = null;
    this.missionStartedAt = record.attempt.startedAt ?? record.attempt.createdAt;
    this.recordEvidence({
      type: 'restored',
      requestId: record.request.id,
      attemptId: record.attempt.id,
      status: record.attempt.status,
      recovery: record.recovery,
      folder: this.folder,
    });
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: record.attempt.id,
      requestId: record.request.id,
      summary: `Restored ${record.attempt.id} (${record.attempt.status})`,
    });
    if (record.attempt.status === 'waiting_for_approval' || record.recovery === 'awaiting_human_approval') {
      await this.loadPendingApproval();
    }
    return this.snapshot();
  }

  /** Selects the worker for the next submission. Fails closed on a gated one. */
  selectWorker(workerId: string): DesktopSnapshot {
    const resolved = resolveWorkerProfile(workerId);
    if (!resolved.ok) throw new Error(resolved.reason);
    this.selectedWorker = workerId;
    return this.snapshot();
  }

  selectProvider(provider: 'ollama' | 'openrouter'): DesktopSnapshot {
    if (provider !== 'ollama' && provider !== 'openrouter') {
      throw new Error(`unsupported inference provider '${provider}'`);
    }
    if (provider === 'openrouter') {
      if (!OPENROUTER_SUBMISSION_READY) {
        throw new Error(OPENROUTER_NOT_READY_MESSAGE);
      }
      if (isLocalCoreWorker(this.selectedWorker)) {
        throw new Error('OpenRouter is not available for local read-only Core questions');
      }
    }
    if (this.selectedInferenceProvider === 'cloud') saveCloudSettings(this.dataDir, { selectedModel: null });
    this.selectedInferenceProvider = provider;
    return this.snapshot();
  }

  /**
   * Build 242 (owner decision D2): read Core's measured-routing mode from /v1/core/info. It changes only how the Auto
   * entry is named ("Auto (measured)" when 'on'); it never writes or replaces the stored model selection. An older or
   * unreachable Core counts as 'off'.
   */
  private async refreshAutoRoutingMode(): Promise<void> {
    try {
      const probe = await probeOwnedCore({ dataDir: this.dataDir, token: this.token, timeoutMs: 2_000 });
      const mode = probe.state === 'owned' ? probe.info.measuredRouting : undefined;
      this.autoRouting = mode === 'on' || mode === 'shadow' ? mode : 'off';
    } catch {
      this.autoRouting = 'off';
    }
  }

  async refreshInstalledModels(): Promise<string[]> {
    this.refreshProviderSoft();
    const apiBase = this.provider?.apiBase ?? defaultOllamaUrl();
    try {
      this.installedModels = await listInstalledOllamaModels(apiBase);
      this.modelServerReachable = true;
      // The only installed model is adopted as the selection only when it is an approved one (C1, Build 236).
      if (!this.operatorSelectedModel && this.installedModels.length === 1 && isApprovedLocalModel(this.installedModels[0])) {
        this.operatorSelectedModel = this.installedModels[0];
        writeSelectedModel(this.dataDir, this.operatorSelectedModel);
      }
    } catch (err) {
      this.installedModels = [];
      this.modelServerReachable = !/unreachable|ECONNREFUSED|fetch failed/i.test((err as Error).message);
      this.coreDetail = coreDetailWithModelNote(this.coreState, this.coreDetail, this.modelServerReachable ? (err as Error).message : this.modelServerUnreachableMessage(apiBase));
      this.emit({ kind: 'error', at: nowIso(), summary: (err as Error).message });
    }
    await this.refreshModelChoices();
    return [...this.installedModels];
  }

  /** Build 249: Core's verdict on every model of every configured local engine (the same rules a turn applies). */
  private async refreshModelChoices(): Promise<void> {
    if (!this.client) return;
    try {
      // The selection service's list is modelChoices plus the selected/loading state; an older Core only has the plain list.
      const wire = await this.client.listModelSelection().catch(() => this.client!.getModelChoices());
      this.modelChoices = {
        auto: wire.auto,
        engines: wire.engines.map((e) => ({ id: e.id, label: e.label, reachable: e.reachable, modelCount: e.modelCount })),
        choices: wire.choices.map((c) => ({ ref: c.ref, engine: c.engine, model: c.model, selectable: c.selectable, ...(c.code ? { code: c.code } : {}), ...(c.reason ? { reason: c.reason } : {}), ...(c.note ? { note: c.note } : {}), ...(c.loaded !== undefined ? { loaded: c.loaded } : {}) })),
      };
    } catch {
      // An older Core without the route, or Core busy: the Ollama list stands, as before.
      this.modelChoices = null;
    }
    await this.adoptCoreSelection();
  }

  /**
   * Once per connect: the selection Core stored (its database survives a restart) is the truth; the host's own record follows it.
   * selected-model.json stays as a mirror, and still serves an older Core that has no selection service.
   */
  private async adoptCoreSelection(): Promise<void> {
    if (this.coreSelectionAdopted || !this.client) return;
    try {
      const core = await this.client.getModelSelection();
      this.coreSelectionAdopted = true;
      const next = adoptedHostSelection(core, this.operatorSelectedModel, AUTO_MODEL);
      if (!next) return;
      this.operatorSelectedModel = next;
      writeSelectedModel(this.dataDir, next);
      this.refreshProviderSoft();
    } catch { /* an older Core, or Core busy: the mirror stands and the next refresh asks again */ }
  }

  /** The phone's model control: the same service, with the cloud rule (a phone never makes the first cloud choice). */
  phoneModelPort(): PhoneModelPort {
    const need = () => { if (!this.client) throw new Error('Pandesh Core is not connected'); return this.client; };
    const convId = () => this.selectedConversationId ?? undefined;
    return {
      overview: async () => {
        const [status, list] = await Promise.all([need().getModelSelection({ conversationId: convId() }), need().listModelSelection({ conversationId: convId() })]);
        const loading = list.loading ?? this.modelLoadingRef;
        return { status, selected: list.selected, loading, auto: list.auto.selectable, choices: phoneModelChoices(list.choices, (ref) => this.modelLabelFrom(list, ref)) };
      },
      resolve: async (spoken) => ({ result: await need().resolveModel(spoken) }),
      select: async (ref) => {
        const r = await this.selectModelRaw(ref, 'mobile');
        return { selected: ref, appliesTo: r && r.ok ? r.appliesTo : 'now', label: this.modelLabel(ref) };
      },
      restore: async () => ({ message: await this.modelFlow.restorePrevious() }),
      cloudAllowed: (ref) => loadCloudSettings(this.dataDir).selectedModel === ref,
    };
  }

  private modelLabelFrom(list: { choices: Array<{ ref: string; engine: string; model: string }>; engines: Array<{ id: string; label: string }> }, ref: string): string {
    const c = list.choices.find((m) => m.ref === ref);
    if (!c) return ref;
    return `${c.model} on ${list.engines.find((e) => e.id === c.engine)?.label ?? c.engine}`;
  }

  /** Build 249: Core refuses this pick with a reason (null = Core accepts it, or Core could not say). */
  private async coreRefusesModel(ref: string): Promise<string | null> {
    if (!this.client) return null;
    try {
      const verdict = await this.client.checkModelChoice(ref);
      return verdict.selectable ? null : (verdict.reason ?? `${ref} cannot be used`);
    } catch {
      return null;
    }
  }

  /** The ref Core's service stores: the host's Auto marker is "auto" there. */
  private coreRef(name: string): string { return name === AUTO_MODEL ? 'auto' : name; }

  /**
   * Core's model selection service decides and verifies the switch (verdict + a 1-token warm-up). A refusal throws with its
   * reason and nothing here changes, so the previous model stays in use. Returns undefined on an older Core without the route
   * (the host's own checks then apply, as before).
   */
  private async coreSelect(name: string, source: 'voice' | 'header' | 'tray' | 'chat' | 'settings' | 'palette' | 'mobile'): Promise<ModelSelectResultWire | undefined> {
    if (!this.client) return undefined;
    this.modelLoadingRef = name;
    // The header (PC and phone) says at once that this model is on its way.
    this.emit({ kind: 'status', at: nowIso(), summary: `Switching to ${this.modelLabel(name)}` });
    let result: ModelSelectResultWire;
    try {
      result = await this.client.selectModelThroughCore({ ref: this.coreRef(name), scope: 'default', source });
    } catch { return undefined; } finally { if (this.modelLoadingRef === name) this.modelLoadingRef = null; }
    if (!result.ok) throw new Error(result.reason);
    return result;
  }

  /** The plain label of a model reference for speech and menus: "Qwen4 on Strata". */
  private modelLabel(ref: string): string {
    if (ref === AUTO_MODEL || ref === 'auto') return 'Auto';
    const c = this.modelChoices?.choices.find((m) => m.ref === ref);
    if (!c) return ref;
    const engine = this.modelChoices?.engines.find((e) => e.id === c.engine)?.label ?? c.engine;
    return c.engine === 'ollama' ? `${c.model} on ${engine}` : `${c.model} on ${engine}`;
  }

  private modelFlowPort(): ModelFlowPort {
    const need = () => { if (!this.client) throw new Error('Pandesh Core is not connected, so the model could not be changed'); return this.client; };
    const convId = () => this.selectedConversationId ?? this.voiceConversationId ?? undefined;
    return {
      resolve: (spoken) => need().resolveModel(spoken),
      select: async (ref) => {
        try {
          const r = await this.selectModelRaw(ref, 'voice');
          // "Loaded" only on proof: Core's warm-up answered, or the engines report the selected model loaded now.
          // Only a warm-up that answered proves it (packaged check: llama-swap listed Qwen4 as loaded and the next turn spent 30 s loading it).
          const loaded = Boolean(r && r.ok && r.verified === 'warmed');
          return { ok: true as const, appliesTo: r && r.ok ? r.appliesTo : 'now', label: this.modelLabel(ref), loaded, cloud: !r };
        } catch (err) { return { ok: false as const, reason: err instanceof Error ? err.message : String(err) }; }
      },
      restore: async () => {
        const r = await need().restorePreviousModel({ source: 'voice' });
        if (!r.ok) return { ok: false as const, reason: r.reason };
        const back = r.status.selected === 'auto' ? AUTO_MODEL : r.status.selected;
        await this.selectModelRaw(back, 'voice', true);
        return { ok: true as const, appliesTo: r.appliesTo, label: this.modelLabel(back), loaded: r.verified === 'warmed' };
      },
      status: async () => {
        const s = await need().getModelSelection({ conversationId: convId() });
        return { ...s, selectedLabel: this.modelLabel(s.selected) };
      },
      currentLabel: async () => this.modelLabel(this.operatorSelectedModel ?? AUTO_MODEL),
      // The progress line reaches the screen as a status event (the final confirmation is the spoken result).
      say: (line) => this.emit({ kind: 'status', at: nowIso(), summary: line, text: line }),
    };
  }

  async selectModel(model: string, source: 'voice' | 'header' | 'tray' | 'chat' | 'settings' | 'palette' | 'mobile' = 'chat'): Promise<DesktopSnapshot> {
    await this.selectModelRaw(model, source);
    return this.snapshot();
  }

  /** selectModel's work; `alreadyInCore` when Core's service just made the change itself (restore), so only the host mirror follows. */
  private async selectModelRaw(model: string, source: 'voice' | 'header' | 'tray' | 'chat' | 'settings' | 'palette' | 'mobile', alreadyInCore = false): Promise<ModelSelectResultWire | undefined> {
    const name = model.trim();
    if (!name) throw new Error('model name is required');
    // The one conversation dropdown carries local, Auto and free cloud models.
    if (name.includes('::')) { await this.selectCloudModel(name); return undefined; }
    if (name !== AUTO_MODEL) await this.refreshInstalledModels();
    const onOtherEngine = name.includes('#');
    if (name !== AUTO_MODEL && !onOtherEngine && this.installedModels.length > 0 && !this.installedModels.includes(name)
      && !this.installedModels.some((installed) => installed === name || installed.startsWith(`${name}:`))) {
      throw new Error(`model '${name}' is not installed in Ollama`);
    }
    const previousModel = this.operatorSelectedModel;
    // A message sent while the picked model still loads is for that model (2027-01-01: a message 18 s after the pick went to
    // the old one). Only this session's choice moves now; Core's record and the file follow when Core has verified the pick.
    const pick = ++this.modelPicks;
    this.operatorSelectedModel = name;
    // A person who leaves a cloud model must not have the next message sent there while the local one loads.
    const leftCloud = this.selectedInferenceProvider === 'cloud';
    if (leftCloud) this.selectedInferenceProvider = 'ollama';
    try {
      return await this.finishModelPick(name, source, alreadyInCore, previousModel);
    } catch (err) {
      // Refused or not loaded: the previous model stays in use, unless another one was picked meanwhile.
      if (this.modelPicks === pick) {
        this.operatorSelectedModel = previousModel;
        if (leftCloud) this.selectedInferenceProvider = 'cloud';
      }
      throw err;
    }
  }

  private async finishModelPick(name: string, source: 'voice' | 'header' | 'tray' | 'chat' | 'settings' | 'palette' | 'mobile', alreadyInCore: boolean, previousModel: string | null): Promise<ModelSelectResultWire | undefined> {
    // Core verifies the pick: a refusal throws and selectModelRaw puts the previous model back.
    const coreResult = alreadyInCore ? undefined : await this.coreSelect(name, source);
    // Choosing Auto or a local model always ends a stored cloud pick, even one the provider state no longer reflects.
    if (this.selectedInferenceProvider === 'cloud' || loadCloudSettings(this.dataDir).selectedModel) {
      saveCloudSettings(this.dataDir, { selectedModel: null });
      if (this.selectedInferenceProvider === 'cloud') this.selectedInferenceProvider = 'ollama';
      void this.pushPreferredCloudModel(loadCloudSettings(this.dataDir).enabledProviders);
    }
    if (coreResult || alreadyInCore) {
      // Core's service already verified this pick.
    } else if (name !== AUTO_MODEL) {
      const refused = await this.coreRefusesModel(name);
      if (refused) throw new Error(refused);
    } else if (this.modelChoices && !this.modelChoices.auto.selectable) {
      throw new Error(`Auto is not available: ${this.modelChoices.auto.reason ?? 'Core cannot choose a model right now'}`);
    }
    this.operatorSelectedModel = name;
    // selected-model.json is now only a MIRROR of Core's selection service (kept for one release so an older host or a
    // rollback still reads the pick); Core imported it once and is the source of truth.
    writeSelectedModel(this.dataDir, name);
    if (name === AUTO_MODEL) {
      this.refreshProviderSoft();
      this.modelAvailable = null;
    } else {
      this.refreshProvider();
      await this.refreshModelAvailability();
    }
    this.emit({ kind: 'status', at: nowIso(), summary: name === AUTO_MODEL ? 'Selected automatic local model routing' : `Selected local model ${name}` });

    // Persist model switch event into active conversation history if switched
    if (previousModel && previousModel !== name) {
      const convId = this.selectedConversationId ?? this.voiceConversationId;
      if (convId) {
        try {
          const client = this.client;
          if (client) {
            await client.appendMessage(convId, {
              role: 'system',
              content: JSON.stringify({
                type: 'model_switch',
                fromModel: previousModel,
                toModel: name,
                timestamp: nowIso(),
              }),
            });
          }
        } catch (err: any) {
          this.options.log?.(`[desktopSession] Failed to persist model switch event: ${err?.message}`);
        }
      }
    }

    return coreResult;
  }

  // ── Free cloud providers ────────────────────────────────────────────────────────────────
  // Cloud is off by default. Keys are encrypted with safeStorage and handed to Core once per
  // launch; nothing is sent until the operator selects a verified-free model and approves the
  // exact public text of a message.

  private cloudBox() {
    return tryElectronSecretBox();
  }

  private selectedCloudSelection(): { providerId: string; modelId: string } | null {
    const selected = loadCloudSettings(this.dataDir).selectedModel;
    if (!selected) return null;
    const index = selected.indexOf('::');
    if (index <= 0) return null;
    return { providerId: selected.slice(0, index), modelId: selected.slice(index + 2) };
  }

  /** Best-effort: Core holds credentials in memory only, so a restarted Core needs them again. */
  private async pushCloudCredentials(): Promise<void> {
    const client = this.client;
    if (!client) return;
    const settings = loadCloudSettings(this.dataDir);
    const catalog = this.cloudCatalogCache;
    for (const providerId of settings.enabledProviders) {
      const apiKey = await this.vault.get(providerId).catch(() => null);
      if (!apiKey) continue;
      const baseUrl = settings.baseUrls[providerId] ?? catalog?.providers.find((p) => p.id === providerId)?.baseUrl;
      if (!baseUrl) continue;
      try {
        await client.setProviderCredential(providerId, baseUrl, apiKey);
      } catch (error) {
        this.options.log?.(`cloud key push failed for ${providerId}: ${(error as Error).message}`);
      }
    }
    await this.pushPreferredCloudModel(settings.enabledProviders);
  }

  /**
   * Tells Core which free cloud model the user chose (no secret), so that after every local model failed a task Core
   * can OFFER it — and use it only after the user says yes. `verifiedFree` comes from Core's own model discovery.
   */
  private async pushPreferredCloudModel(enabledProviders: readonly string[]): Promise<void> {
    const client = this.client;
    if (!client) return;
    const selection = this.selectedCloudSelection();
    try {
      if (!selection || !enabledProviders.includes(selection.providerId)) {
        await client.request('/v1/cloud/preferred-model', { method: 'POST', body: {} });
        return;
      }
      if (!this.cloudListings.get(selection.providerId)) {
        try {
          const listing = await client.request<DesktopCloudModelListing>(`/v1/cloud/providers/${encodeURIComponent(selection.providerId)}/models`, { method: 'POST', body: {} });
          this.rememberCloudListing(selection.providerId, listing);
        } catch { /* not verified: Core will not offer it */ }
      }
      const verifiedFree = (this.cloudListings.get(selection.providerId)?.pool ?? []).some((entry) => entry.id === selection.modelId);
      await client.request('/v1/cloud/preferred-model', { method: 'POST', body: { provider: selection.providerId, model: selection.modelId, verifiedFree } });
    } catch (error) {
      this.options.log?.(`cloud model preference push failed: ${(error as Error).message}`);
    }
  }

  private rememberCloudListing(providerId: string, listing: DesktopCloudModelListing): void {
    this.cloudListings.set(providerId, listing);
    if (!listing.ok) return;
    try { saveCloudListings(this.dataDir, this.cloudListings); } catch (error) { this.options.log?.(`cloud listing not saved: ${(error as Error).message}`); }
  }

  private forgetCloudListing(providerId: string): void {
    this.cloudListings.delete(providerId);
    try { saveCloudListings(this.dataDir, this.cloudListings); } catch { /* the in-memory copy is already gone */ }
  }

  /**
   * Reads the catalog Core ships. Cached for the session; a failure leaves the last good copy and is tried again
   * (a Core that was still starting used to leave the provider list empty until the next app restart).
   */
  async refreshCloudCatalog(): Promise<DesktopCloudState> {
    try {
      const catalog = await this.requireClient().request<DesktopCloudCatalog>('/v1/cloud/catalog');
      this.cloudCatalogCache = catalog;
      this.cloudCatalogRetries = 0;
      if (this.cloudCatalogRetry) { clearTimeout(this.cloudCatalogRetry); this.cloudCatalogRetry = null; }
      await this.refreshCredentialStatus();
      await this.pushCloudCredentials();
      void this.refreshStaleCloudListings();
    } catch (error) {
      this.options.log?.(`cloud catalog unavailable: ${(error as Error).message}`);
      this.scheduleCloudCatalogRetry();
    }
    return this.getCloudState();
  }

  private scheduleCloudCatalogRetry(): void {
    if (this.cloudCatalogRetry || this.cloudCatalogCache || this.cloudCatalogRetries >= 20) return;
    const delay = Math.min(120_000, 5_000 * 2 ** Math.min(this.cloudCatalogRetries, 5));
    this.cloudCatalogRetries += 1;
    this.cloudCatalogRetry = setTimeout(() => {
      this.cloudCatalogRetry = null;
      void this.refreshCloudCatalog().then(() => { if (this.cloudCatalogCache) this.emit({ kind: 'status', at: nowIso(), summary: 'Cloud providers loaded' }); });
    }, delay);
    this.cloudCatalogRetry.unref?.();
  }

  /**
   * Checks the free-model list of each provider the person switched on and gave a key, when the stored list is
   * missing or older than a day. One GET of the provider's model list with its key: no prompt, no user content.
   * Providers that are off, or have no key, are never contacted.
   */
  private refreshStaleCloudListings(): Promise<void> {
    if (this.cloudListingRefresh) return this.cloudListingRefresh;
    this.cloudListingRefresh = (async () => {
      const settings = loadCloudSettings(this.dataDir);
      let changed = false;
      for (const providerId of settings.enabledProviders) {
        if (!this.credentialStatus[providerId]?.configured) continue;
        if (!cloudListingIsStale(this.cloudListings.get(providerId), Date.now())) continue;
        try {
          const listing = await this.requireClient().request<DesktopCloudModelListing>(`/v1/cloud/providers/${encodeURIComponent(providerId)}/models`, { method: 'POST', body: {} });
          // A failed check keeps the last good list (shown with its age); only a first failure is recorded as such.
          if (listing.ok || !this.cloudListings.get(providerId)?.ok) this.rememberCloudListing(providerId, listing);
          if (!listing.ok) this.options.log?.(`cloud model list for ${providerId} not refreshed: ${listing.errorClass ?? listing.error ?? 'unknown error'}`);
          changed = true;
        } catch (error) {
          this.options.log?.(`cloud model list for ${providerId} not refreshed: ${(error as Error).message}`);
        }
      }
      if (changed) this.emit({ kind: 'status', at: nowIso(), summary: 'Free cloud model lists checked' });
    })().finally(() => { this.cloudListingRefresh = null; });
    return this.cloudListingRefresh;
  }

  getCloudState(): DesktopCloudState {
    const settings = loadCloudSettings(this.dataDir);
    const catalog = this.cloudCatalogCache;
    const providers: DesktopCloudProviderView[] = (catalog?.providers ?? []).map((provider) => ({
      id: provider.id,
      displayName: provider.displayName,
      configured: Boolean(this.credentialStatus[provider.id]?.configured),
      keyHint: this.credentialStatus[provider.id]?.hint ?? null,
      keySource: this.credentialStatus[provider.id]?.source ?? null,
      enabled: settings.enabledProviders.includes(provider.id),
      requiresBaseUrlInput: provider.requiresBaseUrlInput,
      baseUrl: settings.baseUrls[provider.id] ?? null,
      endpoint: settings.baseUrls[provider.id] ?? (provider as { baseUrl?: string }).baseUrl ?? null,
      freeTier: provider.freeTier,
      paymentMethodRequired: provider.paymentMethodRequired,
      signupUrl: provider.signupUrl,
      apiKeysUrl: provider.apiKeysUrl,
      docsUrl: provider.docsUrl,
      lastVerifiedAt: provider.lastVerifiedAt,
      privacyWarning: provider.privacyWarning,
    }));
    return {
      off: isCloudOff(settings),
      catalogVersion: catalog?.catalogVersion ?? '',
      enabledProviders: settings.enabledProviders,
      selectedModel: settings.selectedModel,
      localFallback: settings.localFallback,
      providers,
      listings: Object.fromEntries(this.cloudListings),
      tests: Object.fromEntries(this.cloudTests),
    };
  }

  /** Stores a key encrypted, enables the provider and pushes it to Core. Returns the new state. */
  async saveCloudProviderKey(providerId: string, apiKey: string, baseUrl?: string): Promise<DesktopCloudState> {
    if (!this.cloudCatalogCache) await this.refreshCloudCatalog();
    const provider = this.cloudCatalogCache?.providers.find((entry) => entry.id === providerId);
    if (!provider) throw new Error(`${providerId} is not a known provider in the catalog`);
    const trimmedUrl = (baseUrl ?? '').trim().replace(/\/$/, '');
    if (provider.requiresBaseUrlInput && !trimmedUrl) throw new Error(`${provider.displayName} needs its endpoint with your account id filled in`);
    await this.vault.set(providerId, apiKey);
    await this.refreshCredentialStatus();
    const settings = loadCloudSettings(this.dataDir);
    saveCloudSettings(this.dataDir, {
      enabledProviders: [...new Set([...settings.enabledProviders, providerId])],
      ...(trimmedUrl ? { baseUrls: { ...settings.baseUrls, [providerId]: trimmedUrl } } : {}),
    });
    await this.pushCloudCredentials();
    // A new key invalidates what was discovered with the old one.
    this.forgetCloudListing(providerId);
    this.cloudTests.delete(providerId);
    this.emit({ kind: 'status', at: nowIso(), summary: `Saved ${provider.displayName} key; cloud models are now discoverable` });
    return this.getCloudState();
  }

  async clearCloudProviderKey(providerId: string): Promise<DesktopCloudState> {
    await this.vault.delete(providerId);
    await this.refreshCredentialStatus();
    const settings = loadCloudSettings(this.dataDir);
    const selected = settings.selectedModel?.startsWith(`${providerId}::`) ? null : settings.selectedModel;
    if (selected === null && this.selectedInferenceProvider === 'cloud') this.selectedInferenceProvider = 'ollama';
    saveCloudSettings(this.dataDir, {
      enabledProviders: settings.enabledProviders.filter((id) => id !== providerId),
      selectedModel: selected,
    });
    this.forgetCloudListing(providerId);
    this.cloudTests.delete(providerId);
    try { await this.requireClient().clearProviderCredential(providerId); } catch { /* Core may be down; the key is gone from disk either way. */ }
    return this.getCloudState();
  }

  async setCloudProviderEnabled(providerId: string, enabled: boolean): Promise<DesktopCloudState> {
    const settings = loadCloudSettings(this.dataDir);
    saveCloudSettings(this.dataDir, {
      enabledProviders: enabled
        ? [...new Set([...settings.enabledProviders, providerId])]
        : settings.enabledProviders.filter((id) => id !== providerId),
    });
    if (enabled) await this.pushCloudCredentials();
    // A switched-off provider must not stay usable in Core (routing or fallback) until the next restart.
    else { try { await this.requireClient().clearProviderCredential(providerId); } catch { /* Core may be down */ } }
    return this.getCloudState();
  }

  /** Real model discovery. Only free, generative models are returned by Core. */
  async discoverCloudModels(providerId: string): Promise<DesktopCloudState> {
    const client = this.requireClient();
    const key = await this.vault.get(providerId);
    if (!key) throw new Error('Add an API key for this provider first.');
    const settings = loadCloudSettings(this.dataDir);
    const baseUrl = settings.baseUrls[providerId] ?? this.cloudCatalogCache?.providers.find((p) => p.id === providerId)?.baseUrl;
    if (!baseUrl) throw new Error('No endpoint is known for this provider.');
    await client.setProviderCredential(providerId, baseUrl, key);
    const listing = await client.request<DesktopCloudModelListing>(`/v1/cloud/providers/${encodeURIComponent(providerId)}/models`, { method: 'POST', body: {} });
    this.rememberCloudListing(providerId, listing);
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: listing.ok
        ? `${providerId}: ${listing.pool.length} free model${listing.pool.length === 1 ? '' : 's'} found in ${listing.latencyMs} ms`
        : `${providerId} model discovery failed: ${listing.error ?? listing.errorClass ?? 'unknown error'}`,
    });
    return this.getCloudState();
  }

  /** Sends one fixed public test prompt to a model already verified free. */
  async testCloudProvider(providerId: string, model: string): Promise<DesktopCloudState> {
    const client = this.requireClient();
    const body = await client.request<{ ok: boolean; listing: DesktopCloudModelListing; test: DesktopCloudConnectionTest | null }>(
      `/v1/cloud/providers/${encodeURIComponent(providerId)}/test`,
      { method: 'POST', body: { model } },
    );
    this.rememberCloudListing(providerId, body.listing);
    if (body.test) this.cloudTests.set(providerId, body.test);
    return this.getCloudState();
  }

  /**
   * Selects the free cloud model the conversation dropdown will offer, or null to go back to
   * local. Selecting does not turn cloud on for private content: every send still needs the
   * operator's approval of its exact public text.
   */
  selectCloudModel(encoded: string | null): DesktopSnapshot {
    if (encoded === null) {
      saveCloudSettings(this.dataDir, { selectedModel: null });
      if (this.selectedInferenceProvider === 'cloud') this.selectedInferenceProvider = 'ollama';
      void this.pushPreferredCloudModel(loadCloudSettings(this.dataDir).enabledProviders);
      return this.snapshot();
    }
    const index = encoded.indexOf('::');
    if (index <= 0) throw new Error('cloud model selection must be <provider>::<model>');
    const providerId = encoded.slice(0, index);
    const modelId = encoded.slice(index + 2);
    if (!modelId.trim()) throw new Error('model name is required');
    const settings = loadCloudSettings(this.dataDir);
    if (encoded === AUTO_FREE_CLOUD) {
      // Auto: Core's router picks among providers you approved for automatic routing, per send.
      if (settings.enabledProviders.length === 0) throw new Error('enable a provider first');
      saveCloudSettings(this.dataDir, { selectedModel: encoded });
      this.selectedInferenceProvider = 'cloud';
      this.emit({ kind: 'status', at: nowIso(), summary: 'Cloud model: Auto (best approved free model) — chats you start now run on it' });
      return this.snapshot();
    }
    if (!settings.enabledProviders.includes(providerId)) throw new Error('enable that provider first');
    // After a restart the discovered pool is gone; Core re-checks freeness on the real call.
    if (!this.cloudListings.get(providerId) && this.cloudBox()) {
      void this.discoverCloudModels(providerId).catch(() => undefined);
    }
    saveCloudSettings(this.dataDir, { selectedModel: encoded });
    this.selectedInferenceProvider = 'cloud';
    void this.pushPreferredCloudModel(settings.enabledProviders);
    this.emit({ kind: 'status', at: nowIso(), summary: `Cloud model selected: ${providerId} ${modelId} — chats you start now run on it` });
    return this.snapshot();
  }

  setCloudLocalFallback(enabled: boolean): DesktopSnapshot {
    saveCloudSettings(this.dataDir, { localFallback: Boolean(enabled) });
    return this.snapshot();
  }

  /**
   * Resolves what a cloud send would use: the selected model (or, under Auto, the router's pick) plus the approved
   * free alternatives it may switch to if that one is rate-limited. Core's existing pool router decides; the host
   * only shows it. Private content never reaches this path (the public-text gate below refuses it first).
   */
  private async resolveCloudPlan(): Promise<{ providerId: string; modelId: string; fallbacks: Array<{ provider: string; model: string }>; routed: boolean; blocked?: string; selectionReason: string }> {
    const selection = this.selectedCloudSelection();
    if (!selection) throw new Error('no cloud model is selected');
    const auto = `${selection.providerId}::${selection.modelId}` === AUTO_FREE_CLOUD;
    const exclude = auto ? [] : [`${selection.providerId}::${selection.modelId}`];
    let route: { decision: { kind: 'selected'; candidate: { descriptor: { provider: string; modelId: string } }; alternatives: Array<{ descriptor: { provider: string; modelId: string } }> } | { kind: 'blocked'; reason: string }; preferences: { fallbackOnRateLimit: boolean } } | null = null;
    try {
      route = await this.requireClient().requestAsHost('/v1/cloud/route', { method: 'POST', body: { task: 'chat', privacy: 'public', exclude } });
    } catch (error) {
      this.options.log?.(`cloud route unavailable: ${(error as Error).message}`);
    }
    const picks = route?.decision.kind === 'selected' ? [route.decision.candidate, ...route.decision.alternatives].map((c) => ({ provider: c.descriptor.provider, model: c.descriptor.modelId })) : [];
    if (auto) {
      if (!picks.length) {
        return { providerId: 'auto', modelId: 'free', fallbacks: [], routed: true, blocked: route?.decision.kind === 'blocked' ? route.decision.reason : 'The model router is unavailable.', selectionReason: 'Auto' };
      }
      const [first, ...rest] = picks;
      return { providerId: first.provider, modelId: first.model, fallbacks: route?.preferences.fallbackOnRateLimit ? rest.slice(0, 3) : [], routed: true, selectionReason: 'Auto picked the best approved, verified-free, qualified model' };
    }
    return { providerId: selection.providerId, modelId: selection.modelId, fallbacks: route?.preferences.fallbackOnRateLimit ? picks.slice(0, 3) : [], routed: false, selectionReason: 'You selected this model' };
  }

  /** The exact two messages a cloud send would carry, for the approval card. */
  async previewCloudPublicText(text: string): Promise<DesktopCloudPublicTextPreview> {
    const plan = await this.resolveCloudPlan();
    const selection = { providerId: plan.providerId, modelId: plan.modelId };
    const provider = this.cloudCatalogCache?.providers.find((entry) => entry.id === selection.providerId);
    const trimmed = text.trim();
    const pool = this.cloudListings.get(selection.providerId)?.pool ?? [];
    // A routed pick was verified free by Core's registry; an explicit pick must be in the discovered free pool.
    const eligibleModel = !plan.blocked && (plan.routed || pool.some((entry) => entry.id === selection.modelId));
    // The same fail-closed gate Core applies, so a refusal is shown before anything is approved or sent.
    const gate = decideCloudPublicText({
      approved: true,
      freeness: eligibleModel ? 'free' : 'unknown',
      toolCount: 0,
      attachmentCount: this.attachmentStaging.list().length,
      workspaceContext: false,
      memoryContext: false,
      autonomousContext: false,
      historyTurns: 0,
      text: trimmed,
    });
    const reason = plan.blocked
      ?? (gate.allowed
        ? undefined
        : gate.code === 'not_verified_free'
          ? 'This model is not in the verified free pool.'
          : gate.reason.replace(/\s*Nothing was sent to the cloud\.$/, ''));
    const nameOf = (id: string) => this.cloudCatalogCache?.providers.find((entry) => entry.id === id)?.displayName ?? id;
    return {
      providerId: selection.providerId,
      model: selection.modelId,
      providerName: provider?.displayName ?? selection.providerId,
      systemPrompt: CLOUD_PUBLIC_TEXT_SYSTEM_PROMPT,
      text: trimmed,
      eligible: !reason,
      reason,
      selectionReason: plan.selectionReason,
      fallbacks: plan.fallbacks.map((f) => ({ providerId: f.provider, model: f.model, providerName: nameOf(f.provider) })),
    };
  }

  /** Records the operator's approval of this exact text. The next cloud send must match it. */
  approveCloudPublicText(text: string): void {
    this.cloudApprovedText = text.trim();
  }

  // ── Free model registry and provider credentials ──────────────────────────────────────────

  private async refreshCredentialStatus(): Promise<void> {
    const ids = (this.cloudCatalogCache?.providers ?? []).map((p) => p.id);
    try {
      this.credentialStatus = await this.vault.status(ids);
    } catch (error) {
      this.options.log?.(`credential status unavailable: ${(error as Error).message}`);
    }
  }

  /** Registry, routing preferences, credential status. Never a key. */
  async getFreeModels(): Promise<DesktopFreeModelsState> {
    if (!this.cloudCatalogCache) await this.refreshCloudCatalog();
    const registry = await this.requireClient().requestAsHost<Record<string, unknown>>('/v1/cloud/registry');
    const legacyOnly = await this.vault.legacyOnly((this.cloudCatalogCache?.providers ?? []).map((p) => p.id)).catch(() => []);
    return { registry, credentials: { backend: this.vault.backendKind, status: this.credentialStatus, legacyOnly }, cloud: this.getCloudState() } as DesktopFreeModelsState;
  }

  async refreshFreeModels(): Promise<DesktopFreeModelsState> {
    await this.pushCloudCredentials();
    const result = await this.requireClient().requestAsHost<{ outcome: { report: { summary: string }; errors: string[] } }>('/v1/cloud/registry/refresh', { method: 'POST', body: {} });
    this.emit({ kind: 'status', at: nowIso(), summary: `Free model registry: ${result.outcome.report.summary}${result.outcome.errors.length ? ` (${result.outcome.errors.length} source problem(s); last good data kept)` : ''}` });
    return this.getFreeModels();
  }

  async setFreeModelPreferences(prefs: { autoProviders?: string[]; disabledProviders?: string[]; preferredOrder?: string[]; fallbackOnRateLimit?: boolean }): Promise<DesktopFreeModelsState> {
    await this.requireClient().requestAsHost('/v1/cloud/registry/preferences', { method: 'POST', body: prefs });
    return this.getFreeModels();
  }

  async setFreeModelSchedule(enabled: boolean): Promise<DesktopFreeModelsState> {
    await this.requireClient().requestAsHost('/v1/cloud/registry/schedule', { method: 'POST', body: { enabled } });
    return this.getFreeModels();
  }

  /** One GET /models with the stored key: tests the key and refreshes free/paid evidence. */
  async testProviderKey(providerId: string): Promise<DesktopFreeModelsState> {
    await this.pushCloudCredentials();
    const key = await this.vault.get(providerId);
    if (!key) throw new Error('Pending setup: add an API key for this provider first.');
    const settings = loadCloudSettings(this.dataDir);
    const baseUrl = settings.baseUrls[providerId] ?? this.cloudCatalogCache?.providers.find((p) => p.id === providerId)?.baseUrl;
    if (!baseUrl) throw new Error('No endpoint is known for this provider.');
    await this.requireClient().setProviderCredential(providerId, baseUrl, key);
    await this.discoverCloudModels(providerId);
    return this.getFreeModels();
  }

  /** Runs the small qualification suite for one verified-free model. Explicit user action only. */
  async qualifyFreeModel(providerId: string, model: string): Promise<DesktopFreeModelsState> {
    const result = await this.requireClient().requestAsHost<{ record?: { capabilities: Record<string, boolean> }; message?: string }>(
      `/v1/cloud/registry/providers/${encodeURIComponent(providerId)}/qualify`, { method: 'POST', body: { model } },
    );
    if (!result.record) throw new Error(result.message ?? 'qualification was refused');
    const caps = Object.entries(result.record.capabilities).filter(([, v]) => v).map(([k]) => k);
    this.emit({ kind: 'status', at: nowIso(), summary: `Qualified ${providerId} ${model}: ${caps.length ? caps.join(', ') : 'nothing passed'}` });
    return this.getFreeModels();
  }

  /** Copies legacy encrypted-file keys into Windows Credential Manager (read back and verified). */
  async migrateLegacyKeys(providerIds: string[]): Promise<{ results: Array<{ provider: string; migrated: boolean; reason?: string }>; state: DesktopFreeModelsState }> {
    const results = await this.vault.migrateLegacy(providerIds);
    await this.refreshCredentialStatus();
    return { results, state: await this.getFreeModels() };
  }

  async exportCredentialBackup(file: string, passphrase: string, providerIds: string[]): Promise<{ file: string; providers: string[] }> {
    return this.vault.exportBackup(file, passphrase, providerIds);
  }

  async inspectCredentialBackup(file: string, passphrase: string): Promise<{ providers: string[] }> {
    return { providers: await listBackupProviders(file, passphrase) };
  }

  async restoreCredentialBackup(file: string, passphrase: string, providerIds: string[]): Promise<{ restored: string[]; skipped: string[]; state: DesktopFreeModelsState }> {
    const result = await this.vault.restoreBackup(file, passphrase, providerIds);
    await this.refreshCredentialStatus();
    await this.pushCloudCredentials();
    return { ...result, state: await this.getFreeModels() };
  }

  // ── Composer attachments (staged here, uploaded to Core only when a message is sent) ──
  listStagedAttachments(): StagedAttachmentView[] {
    return this.attachmentStaging.list();
  }

  stageAttachmentFile(sourcePath: string): StagedAttachmentView {
    return this.attachmentStaging.stageFile(sourcePath);
  }

  /** A file for one caller's own send, never in the shared composer list (see AttachmentStaging.stageFileOwned). */
  stageAttachmentFileOwned(sourcePath: string): StagedForSend {
    return this.attachmentStaging.stageFileOwned(sourcePath);
  }

  stageAttachmentBytesOwned(name: string, bytes: Uint8Array): StagedForSend {
    return this.attachmentStaging.stageBytesOwned(name, bytes);
  }

  /** A message that waits for another chat's task takes its files along, so no other window's message can carry them off. */
  takeStagedForWaiting(): StagedForSend[] { return this.attachmentStaging.take(); }
  restoreStaged(staged: StagedForSend[]): void { if (staged.length) this.attachmentStaging.restore(staged); }

  /** Deletes owned staged copies the caller no longer needs (its capsule closed or its selection was removed). */
  releaseOwnedAttachments(items: StagedForSend[]): void {
    this.attachmentStaging.release(items);
  }

  stageAttachmentBytes(name: string, bytes: Uint8Array): StagedAttachmentView {
    return this.attachmentStaging.stageBytes(name, bytes);
  }

  removeStagedAttachment(id: string): void {
    this.attachmentStaging.remove(id);
  }

  async submitTask(
    goal: string,
    workerId?: string,
    voiceTurnId?: string,
    clientOrigin: 'desktop' | 'mobile' = 'desktop',
    preStaged?: StagedForSend[],
    /**
     * The conversation this send goes to, bound by the host at the send boundary ('new' = the one this send creates). It
     * is used for the attachments and the submit even if another window changes the selection while this send awaits
     * (ChatGPT review, Room #436). Left out, the selection at that later point is used, as before.
     */
    bound?: string | 'new',
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    const text = goal.trim();
    if (!text) throw new Error('task text is required');
    // Stop everything is on: nothing new starts (Core refuses it too). The request is held in the command queue, which asks the
    // person to confirm it once everything is resumed, instead of failing or starting work while stopped (scratch S59, 2026-12-08).
    {
      // A failed check (thrown or rejected) is "not known to be stopped": Core's own /v1/submit refusal still holds the line.
      const stop = await Promise.resolve().then(() => this.requireClient().getStopState()).catch(() => null);
      if (stop?.active) {
        // Attachments cannot ride in the command queue: they stay staged (list() does not take them) for after the resume.
        if ((preStaged?.length ?? 0) > 0 || this.attachmentStaging.list().length > 0) {
          throw new Error('Everything is stopped (Stop everything is on), so nothing was sent. Your attachments are kept. Resume, then send again.');
        }
        const item = await this.requireClient().enqueueCommand({ instruction: text, source: 'text' });
        await this.refreshCommandQueue();
        this.emit({ kind: 'status', at: nowIso(), summary: `Held, everything is stopped: "${text.slice(0, 50)}${text.length > 50 ? '...' : ''}". Resume to run it.`, eventType: 'composer_instruction_queued', clientOrigin });
        const held: { requestId: string; attemptId: string; model: string; routed: 'queued'; commandId: string } = { requestId: '', attemptId: '', model: this.activeModel ?? '', routed: 'queued', commandId: String(item.id) };
        return held;
      }
    }
    const staged = preStaged ?? this.attachmentStaging.take();

    if (this.active && !this.active.terminal) {
      if (staged.length === 0) {
        const everyday = parseEverydayIntent(text);
        if (everyday && (
          everyday.kind === 'start_timer' ||
          everyday.kind === 'stop_timer' ||
          everyday.kind === 'pause_timer' ||
          everyday.kind === 'resume_timer' ||
          everyday.kind === 'query_timer'
        ) && !(everydayIntentActs(everyday) && await this.planOnlyForNextMessage())) {
          return this.handleTimerIntentDirect(text, everyday, clientOrigin);
        }
      }
      return new Promise((resolve, reject) => {
        this.submissionQueue.push({
          goal: text,
          workerId,
          voiceTurnId,
          staged,
          clientOrigin,
          resolve,
          reject,
        });
        this.emit({
          kind: 'status',
          at: nowIso(),
          summary: `Request queued: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`,
          clientOrigin,
        });
      });
    }

    try {
      return await this.submitTaskCore(text, workerId, voiceTurnId, clientOrigin, staged, bound);
    } catch (err) {
      // Nothing was sent: the person's files go back to the composer instead of being lost. Files the caller passed in
      // (a capsule's own selection) stay with that caller: putting them in the shared list would hand them to the next
      // send from any window (ChatGPT review, Room #434).
      if (!preStaged) this.attachmentStaging.restore(staged);
      throw err;
    }
  }

  private async submitTaskCore(
    text: string,
    workerId: string | undefined,
    voiceTurnId: string | undefined,
    clientOrigin: 'desktop' | 'mobile',
    staged: StagedForSend[],
    bound?: string | 'new',
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    this.modelNote = null;
    // Build 260: "switch to Qwen", "switch your voice to Butler", "turn on Jarvis mode": fixed patterns, decided here, never
    // by the model. They change a setting the person could change in the menus, so Plan only does not hold them back.
    // A pending "Do you mean A or B?" takes this message as its answer when it is one; otherwise it is an ordinary message.
    let jarvis: JarvisCommand | null = null;
    if (staged.length === 0 && this.modelFlow.hasPending()) {
      if (this.modelFlow.isAnswer(text)) jarvis = { kind: 'model_answer', text };
      else this.modelFlow.clear();
    }
    if (!jarvis) jarvis = staged.length === 0 ? (this.skillAnswer(text) ?? parseJarvisCommand(text)) : null;
    if (jarvis) return this.handleJarvisCommand(text, jarvis, clientOrigin);
    // Attachments change what the message means: skip the keyword shortcuts (reminders, weather) that would drop them.
    const shortcut = staged.length === 0 ? parseEverydayIntent(text) : null;
    // Plan only: a shortcut that would create, change or run something is skipped and the message goes to Core.
    const planOnly = await this.planOnlyForNextMessage();
    const everyday = shortcut && planOnly && everydayIntentActs(shortcut) ? null : shortcut;
    if (everyday) {
      if (everyday.kind === 'daily_brief') {
        return this.handleAssistantBriefIntent(text, clientOrigin);
      }
      return this.handleEverydayIntent(text, everyday, clientOrigin);
    }
    const media = planOnly ? null : await this.planMediaRequest(text, staged);
    if (media) {
      const result = await this.handleImageGenerationIntent(text, clientOrigin, media);
      if (media.attachedImage) this.attachmentStaging.release(staged);
      return result;
    }
    // Build 309: the host answers weather itself only when it knows the place (named, a two-place comparison, or the
    // conversation's last one). Without one it no longer stops the turn with "Which location?": master suite v2 showed
    // "plan a picnic … if it rains" and "winter tyres" stuck on that question three turns running. Such a message goes
    // to the model, which sees the whole request and has get_weather when a forecast is really wanted.
    if (staged.length === 0 && this.internetOn() && detectWeatherIntent(text, this.lastWeatherLocation)
      && (extractWeatherLocation(text) || extractWeatherComparison(text) || this.lastWeatherLocation)) {
      return this.handleWeatherIntent(text, clientOrigin);
    }
    if (this.awaitingWeatherLocation) {
      const bareLocation = extractBareLocationAnswer(text);
      if (bareLocation) {
        return this.handleWeatherIntent(`weather in ${bareLocation}`, clientOrigin);
      }
      // Not a plausible location answer — a real new request instead;
      // let it fall through normally rather than misrouting it.
      this.awaitingWeatherLocation = false;
    }
    const worker = (workerId ?? this.selectedWorker).trim();
    // Fail closed here, not in the renderer: a gated external worker cannot
    // be submitted even if the picker is bypassed.
    const resolvedWorker = resolveWorkerProfile(worker);
    if (!resolvedWorker.ok) throw new Error(resolvedWorker.reason);
    this.selectedWorker = worker;
    // A free cloud model picked before the chat runs the whole chat on that model (owner, 2026-11-12: "I need cloud model
    // to work if that is selected before starting a chat"). Only Pandesh's own assistant runs there; Core still refuses it
    // unless the key is delivered and the model is free, and Core's private-data boundary (core/runtime/cloudDataBoundary.ts)
    // keeps tools that read files, email, calendar or memory, and earlier local turns, away from it.
    const useCloud = this.selectedInferenceProvider === 'cloud';
    let cloudSelection = useCloud ? this.selectedCloudSelection() : null;
    // Auto: the registry router's current pick (approved, keyed, verified free, qualified) becomes this chat's model.
    let cloudRoutedPick = false;
    if (useCloud && cloudSelection && `${cloudSelection.providerId}::${cloudSelection.modelId}` === AUTO_FREE_CLOUD) {
      await this.pushCloudCredentials();
      const plan = await this.resolveCloudPlan();
      if (plan.blocked) throw new Error(`Auto found no free cloud model to use: ${plan.blocked} Nothing was sent.`);
      cloudSelection = { providerId: plan.providerId, modelId: plan.modelId };
      cloudRoutedPick = true;
    }
    if (useCloud) {
      if (!cloudSelection) throw new Error('Choose a free cloud model first (Settings → Cloud), or pick a local model.');
      if (worker === 'hermes' || worker === 'opencode') {
        throw new Error(`A cloud model runs Pandesh's own assistant only, not ${worker === 'hermes' ? 'Hermes' : 'OpenCode'}. Pick the Pandesh worker, or a local model for ${worker === 'hermes' ? 'Hermes' : 'OpenCode'}. Nothing was sent.`);
      }
      if (staged.some((item) => item.kind === 'image')) {
        throw new Error('Images are only read by local models. Remove the image or pick a local model. Nothing was sent.');
      }
      await this.pushCloudCredentials();
      const pool = this.cloudListings.get(cloudSelection.providerId)?.pool ?? [];
      const picked = cloudSelection;
      if (!cloudRoutedPick && !pool.some((entry) => entry.id === picked.modelId)) {
        throw new Error(`${cloudSelection.modelId} is not in the verified free pool of ${cloudSelection.providerId}, so nothing was sent. Pick another free cloud model, or a local model.`);
      }
    }
    const hasFolder = Boolean(this.folder);
    const client = this.requireClient();
    const useOpenRouter = !useCloud && this.selectedInferenceProvider === 'openrouter';
    const isAutoModel = !useOpenRouter && !useCloud && this.operatorSelectedModel === AUTO_MODEL;
    if (isAutoModel) this.refreshProviderSoft();
    else if (!useCloud) this.refreshProvider();
    if (useOpenRouter) {
      if (!OPENROUTER_SUBMISSION_READY) {
        throw new Error(OPENROUTER_NOT_READY_MESSAGE);
      }
      if (isLocalCoreWorker(worker)) {
        throw new Error('OpenRouter is not available for local read-only Core questions');
      }
    }
    let openRouterSelection: ReturnType<typeof requireOpenRouterSelection> | undefined;
    if (useOpenRouter) {
      if (!this.folder) throw new Error('select a repository before using OpenRouter');
      const config = resolveOpenRouterConfig({
        selectedWorkspaceRoot: this.folder,
        productRoot: this.options.productRoot,
      });
      openRouterSelection = requireOpenRouterSelection(config, openRouterApiKeyPresent(this.dataDir));
    } else if (useCloud) {
      // Checked above: the key was pushed and the model is in Core's verified free pool.
    } else if (isAutoModel) {
      await this.refreshInstalledModels();
      if (this.installedModels.length === 0 && this.modelServerReachable === false) {
        throw new Error(this.modelServerUnreachableMessage(this.provider?.apiBase ?? defaultOllamaUrl()));
      }
      if (this.installedModels.length === 0) {
        throw new Error(noModelMessage());
      }
    } else {
      await this.refreshModelAvailability();
      if (this.modelAvailable !== true) {
        throw new Error(this.localModelUnavailableMessage());
      }
    }

    if (hasFolder) {
      const scope = describeDesktopTaskScope(this.folder!);
      if (!scope) throw new Error('select a repository before submitting');
      this.taskScope = authorizeDesktopTaskScope(scope);
    } else {
      this.taskScope = null;
    }

    const workerOption = findWorkerOption(worker)!;
    const plan = planDesktopInteraction({ hasFolder, workerId: worker, goalText: text, workspaceWritable: this.workspaceAccess === 'read_write' });
    if (plan.blockReason) {
      if (plan.needsWorkspace) {
        // Truthful, non-throwing outcome the conversation pane can render
        // with a Select-folder action — never a silent downgrade to chat.
        this.turnOutcomeKind = 'blocked_needs_workspace';
        this.blockedReason = plan.blockReason;
        this.emit({ kind: 'status', at: nowIso(), summary: plan.blockReason });
      }
      throw new Error(plan.blockReason);
    }
    this.interactionMode = plan.mode;
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    const chatWithoutRepo = plan.mode === 'chat';
    const requestedMode = plan.requestedMode;
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: chatWithoutRepo
        ? 'Conversation without repository (chat)'
        : workerOption.mode === 'read_only'
          ? `Selected ${workerOption.label}`
          : `Authorized task scope for ${this.taskScope!.repository}; delivery ${this.taskScope!.deliveryDestination}`,
    });

    let conversationId = bound === undefined ? this.selectedConversationId ?? this.voiceConversationId : bound === 'new' ? null : bound;
    if (!conversationId) {
      const conversation = await client.createConversation({
        mode: requestedMode,
        title: text.slice(0, 80),
      });
      conversationId = conversation.id;
      // The mode picked before this conversation existed must be in Core before the turn is submitted and frozen.
      await this.applyPendingPermission(conversationId);
    }
    // Continuing an opened conversation must keep using the same Core
    // conversation ID; submitting from the default (never-opened) state
    // keeps that ID as both the active and selected conversation going forward.
    this.voiceConversationId = conversationId;
    this.selectedConversationId = conversationId;
    writeSelectedConversation(this.dataDir, conversationId);
    const internetOff = !this.internetOn();
    let model = useCloud ? cloudSelection!.modelId : useOpenRouter ? openRouterSelection!.model : isAutoModel ? AUTO_MODEL : this.provider!.model;
    const selectedProvider = useCloud ? cloudSelection!.providerId : useOpenRouter ? 'openrouter' : 'ollama';

    // Attachments: pick a model that can see images when needed, then hand every file to Core's
    // upload pipeline (bounded streaming, byte-sniffed kind, frozen hash, local document extraction).
    let visionChoice: ReturnType<typeof chooseVisionModel> = null;
    if (staged.some((item) => item.kind === 'image')) {
      if (useOpenRouter) throw new Error('Images are only read by local models. Switch off OpenRouter to send this image.');
      const visionModels = await fetchOllamaVisionModels(this.provider?.apiBase ?? defaultOllamaUrl(), [...this.installedModels]);
      visionChoice = chooseVisionModel({ selectedModel: isAutoModel ? '' : model, isAuto: isAutoModel, visionModels });
      if (!visionChoice) {
        // C1 (Build 236): Auto uses only approved models; one outside the list is the person's to pick by hand.
        throw new Error(visionModels.length
          ? `None of the approved models that can see images is installed, so Auto did not pick one. Vision-capable models you have installed and can pick by hand: ${visionModels.join(', ')}.`
          : noVisionModelMessage());
      }
      if (visionChoice.differsFromSelection) {
        // The person chose this model explicitly: say what it lacks and offer alternatives; never swap it silently.
        throw new Error(`${model} can't see images, so this message was not sent. Vision-capable models you have installed: ${visionModels.join(', ')}. Pick one of them, or send the message without the image.`);
      }
      model = visionChoice.model;
      // Only explain a choice the person did not make themselves.
      this.modelNote = isAutoModel ? visionChoice.reason : null;
    }
    const attachmentIds: string[] = [];
    for (const item of staged) {
      let stream: fs.ReadStream | null = null;
      try {
        const record = await client.createAttachment(conversationId, { originalName: item.name, declaredMimeType: item.mimeType, kind: item.kind, byteSize: item.byteSize });
        stream = fs.createReadStream(item.filePath);
        // The upload attaches its own listener; this one only keeps a late error from a destroyed stream from crashing the host.
        stream.on('error', () => undefined);
        const uploaded = await client.uploadAttachmentBytes(record.id, stream, item.byteSize);
        if (uploaded.status !== 'ready') throw new Error(uploaded.errorMessageRedacted ?? 'Core did not accept the file');
        attachmentIds.push(uploaded.id);
        if (item.kind === 'document') this.recordDocumentActivity(conversationId, item, uploaded);
      } catch (err) {
        throw new Error(`Could not attach "${item.name}": ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        // An early failure must not leave a half-open handle that errors later when the staged file is removed.
        stream?.destroy();
      }
    }
    const visionEvidence = visionChoice
      ? visionSelectionEvidence({ mode: requestedMode, model, reason: visionChoice.reason, userOverrode: visionChoice.differsFromSelection || !isAutoModel })
      : null;
    const submission = await client.submit({
      currentMessage: text,
      ...(this.selectedAgentId ? { agentId: this.selectedAgentId } : {}),
      // A voice turn's text is a speech transcript: Core tells the model so it asks about a misheard word.
      ...(voiceTurnId ? { inputModality: 'voice' as const } : {}),
      // Build 260: the Jarvis butler persona, when the owner switched it on (tone only; Core freezes it).
      ...(this.replyPersona() === 'butler' ? { replyPersona: 'butler' as const } : {}),
      ...this.uiSurfaceField(clientOrigin),
      requestedMode,
      conversationId,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(isAutoModel && !visionChoice
        ? { autoSelectModel: true }
        : { requestedProvider: selectedProvider, requestedModel: model }),
      workspaceRoot: this.folder ?? undefined,
      hasWorkspace: hasFolder,
      gitCapable: hasFolder ? fs.existsSync(path.join(this.folder!, '.git')) : false,
      ...(chatWithoutRepo && worker !== 'hermes'
        ? (internetOff ? { toolPermissionPolicy: { internet: 'off' as const } } : {})
        : {
            toolPermissionPolicy: {
              ...(internetOff ? { internet: 'off' as const } : {}),
              profile: resolvedWorker.profile,
              worker,
              // What the person allowed in this folder; Core freezes it with the request and enforces 'read'.
              ...(hasFolder ? { workspaceAccess: this.workspaceAccess } : {}),
            },
          }),
      ...(visionEvidence ? { modelSelection: visionEvidence } : {}),
      ...(!isAutoModel && !visionEvidence ? { modelSelection: {
        requiredCapabilities: {
          readOnlyExplanation: true,
          repositoryExploration: hasFolder,
          toolCalling: hasFolder,
          fileModification: hasFolder && workerOption.mode === 'mutation',
          codingComplexity: 'low',
          contextRequirement: hasFolder ? 'medium' : 'small',
          vision: false,
          validationAndRepair: true,
          ...(worker === 'hermes' ? { engine: 'hermes', specialist: true } : worker === 'opencode' ? { engine: 'opencode' } : {}),
        },
        selectedProvider,
        selectedModel: model,
        routingPolicy: useCloud ? 'explicit-cloud' : useOpenRouter ? 'explicit-openrouter' : 'local-only',
        ...(useOpenRouter ? { spendCapUsd: openRouterSelection!.maxUsd } : {}),
        ...(useCloud ? { cloudSpend: { mode: 'FREE_ONLY' as const, modelFreeness: 'free' as const }, cloudChatApproved: true, cloudChatSource: 'picked_before_chat' as const } : {}),
        selectionReason: useCloud
          ? `Operator picked the free cloud model ${selectedProvider} ${model} before the chat; the whole chat runs on it`
          : useOpenRouter
            ? 'Operator explicitly selected OpenRouter for this submit'
            : `Operator explicitly selected local model ${model} (${this.provider!.source}); no substitution`,
        suitabilitySummary: useCloud
          ? `Using ${selectedProvider} ${model} (free, cloud): this chat's messages, and files you attach to them, go to ${selectedProvider}. Your other files, email, calendar and memory stay on this PC; tools that read them are off in this chat. No local fallback.`
          : useOpenRouter
            ? `Using OpenRouter ${model} with a $${openRouterSelection!.maxUsd} cap. No fallback.`
            : `Using local ${model}. Cloud fallback is disabled.`,
        // Any explicit (non-Auto) selection is the operator's choice, local Ollama included: Core must never reroute or substitute it.
        userOverrode: true,
        candidates: [{
          provider: selectedProvider,
          model,
          available: true,
          capable: true,
          costRank: 1,
          rejectionReasons: [],
        }],
        escalationCandidates: [],
      }} : {}),
    });

    this.active = {
      attemptId: submission.attempt.id,
      requestId: submission.request.id,
      conversationId,
      goal: text,
      tokenBuffer: '',
      terminal: false,
      voiceTurnId,
      firstTokenLogged: false,
      clientOrigin,
      startedAt: nowIso(),
    };
    this.cockpitEvents = [];
    this.approvedApproval = null;
    this.activeWorker = worker;
    this.activeProvider = useCloud ? 'cloud' : useOpenRouter ? 'openrouter' : 'ollama';
    // The `model_selection_decided` runtime event is broadcast by Core before
    // the /v1/submit HTTP response is sent, so it can reach this session's
    // WebSocket listener before `this.active` above is assigned and be
    // dropped by the attempt-scoping guard in handleRuntimeEvent. Read the
    // actually-routed model directly off the submit response instead of
    // depending on that event to arrive after the fact.
    // Core accepted the message together with its files: the staged copies are no longer needed.
    this.attachmentStaging.release(staged);
    this.activeModel = isAutoModel && !visionChoice ? (submission.modelSelection?.selectedModel ?? null) : model;
    this.activeContextEnvelope = typeof submission.modelSelection?.contextWindowTokens === 'number' ? submission.modelSelection.contextWindowTokens : null;
    this.activeSpendCapUsd = useOpenRouter ? openRouterSelection!.maxUsd : null;
    this.missionStartedAt = nowIso();
    if (voiceTurnId) {
      // Correlates the renderer's per-turn voice telemetry with Core's own
      // requestId/attemptId (which already show up on the event stream) —
      // log them together here rather than inventing a second durable id.
      this.options.log?.(
        `[voice] turn=${voiceTurnId} stage=transcript_submitted requestId=${submission.request.id} attemptId=${submission.attempt.id}`,
      );
    }
    this.recordEvidence({
      type: 'submit',
      worker,
      profile: resolvedWorker.profile,
      requestId: submission.request.id,
      attemptId: submission.attempt.id,
      model,
      folder: this.folder,
      goal: text,
    });
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: submission.attempt.id,
      requestId: submission.request.id,
      summary: `Submitted ${submission.attempt.id} on ${model}`,
    });
    if (voiceTurnId) {
      this.options.log?.(
        `[voice] turn=${voiceTurnId} stage=execute_dispatched requestId=${submission.request.id} attemptId=${submission.attempt.id}`,
      );
    }
    await client.executeAttempt(submission.attempt.id, {
      workingDirectory: this.folder ?? undefined,
    });
    if (voiceTurnId) {
      this.options.log?.(
        `[voice] turn=${voiceTurnId} stage=execute_acked requestId=${submission.request.id} attemptId=${submission.attempt.id}`,
      );
    }
    return { requestId: submission.request.id, attemptId: submission.attempt.id, model };
  }

  async continueFailedTask(
    predecessorAttemptId: string,
    guidance: string,
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    const predecessorId = predecessorAttemptId.trim();
    const retryGuidance = guidance.trim();
    if (!predecessorId) throw new Error('predecessor attempt id is required');
    if (!retryGuidance) throw new Error('retry guidance is required');
    if (!this.folder) throw new Error('select a repository before continuing');
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    const client = this.requireClient();
    this.refreshProvider();
    await this.refreshModelAvailability();
    if (this.modelAvailable !== true) {
      throw new Error(this.localModelUnavailableMessage());
    }
    const scope = describeDesktopTaskScope(this.folder);
    if (!scope) throw new Error('select a repository before continuing');
    this.taskScope = authorizeDesktopTaskScope(scope);
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Authorized task scope for ${this.taskScope.repository}; delivery ${this.taskScope.deliveryDestination}`,
    });
    const predecessor = await client.getAttempt(predecessorId);
    const request = await client.getRequest(predecessor.requestId);
    if (!request.conversationId) throw new Error('predecessor request has no conversation');
    const successor = await client.retryAttempt(predecessorId, {
      strategy: 'with_guidance',
      guidance: retryGuidance,
    });
    const context = await client.getAttemptContext(successor.id);
    const model = this.provider!.model;
    this.active = {
      attemptId: successor.id,
      requestId: successor.requestId,
      conversationId: request.conversationId,
      goal: context.taskInput,
      tokenBuffer: '',
      terminal: false,
    };
    this.cockpitEvents = [];
    this.approvedApproval = null;
    this.missionStartedAt = nowIso();
    this.recordEvidence({
      type: 'continue',
      predecessorAttemptId: predecessorId,
      requestId: successor.requestId,
      attemptId: successor.id,
      model,
      folder: this.folder,
    });
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: successor.id,
      requestId: successor.requestId,
      summary: `Continued ${predecessorId} as ${successor.id}`,
    });
    await client.executeAttempt(successor.id, { workingDirectory: this.folder });
    return { requestId: successor.requestId, attemptId: successor.id, model };
  }

  /**
   * Requests a stop, then waits (bounded) for Core to confirm it.
   *
   * The Stop button used to show "Stopping…" forever when the Core accepted the
   * cancel request but never settled the attempt. The request is only intent —
   * the authoritative state is the attempt's persisted terminal state, and this
   * reports the difference honestly instead of pretending the task stopped.
   */
  async cancel(): Promise<void> {
    const active = this.active;
    if (!active || active.terminal) throw new Error('no running task to cancel');
    this.pending = undefined;
    // Re-run M11: a chat image turn has a host-side id that Core does not know; stop it here (and any running
    // capability action), so Stop always ends it.
    if (active.attemptId.startsWith('image_att_')) {
      this.pendingImageApproval = null;
      // Ended before Core is told: what the stopped call still answers belongs to no turn any more.
      active.terminal = true;
      try { await this.cancelImageGeneration(); } catch { /* nothing running in Core yet */ }
      this.activeImageAttemptId = null;
      this.lastTurnOutcome = 'cancelled';
      this.turnOutcomeKind = null;
      this.emit({ kind: 'result', at: nowIso(), attemptId: active.attemptId, summary: 'Image Generation Studio', text: 'Image request stopped — nothing was generated.' });
      this.drainSubmissionQueue();
      return;
    }
    await this.requireClient().cancelAttempt(active.attemptId);
    this.recordEvidence({ type: 'cancel-requested', attemptId: active.attemptId, requestId: active.requestId });
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: active.attemptId,
      requestId: active.requestId,
      summary: `Cancel requested for ${active.attemptId}`,
    });

    const deadline = Date.now() + (this.options.cancelConfirmTimeoutMs ?? CANCEL_CONFIRM_TIMEOUT_MS);
    while (Date.now() < deadline && this.active === active && !active.terminal) {
      await sleep(100);
    }
    if (active.terminal) return; // Core confirmed the real terminal state (cancelled or completed).
    // Build 326: this is a status, not a failure. An 'error' with an attempt id ends the run on screen, but the task
    // may still stop (or finish) and report its real outcome later.
    this.emit({
      kind: 'status',
      eventType: 'stop_unconfirmed',
      at: nowIso(),
      attemptId: active.attemptId,
      requestId: active.requestId,
      summary:
        'Stop was requested, but the running task has not confirmed it stopped yet. '
        + 'It may still be finishing; press Stop again if it keeps going.',
      clientOrigin: active.clientOrigin,
    });
  }

  /** True while a task this session started has not reached a terminal outcome. */
  isBusy(): boolean {
    return Boolean(this.active && !this.active.terminal);
  }

  /** Phase 0 workspace isolation: what host/workspaceRouting.ts needs to place a message in the right conversation. */
  workspaceState(): { selected: string | null; busy: boolean; running: string | null } {
    const busy = this.isBusy();
    return { selected: this.selectedConversationId, busy, running: busy ? this.active?.conversationId ?? null : null };
  }

  /** The last message sent at once because of an open care: a second Enter is not a second turn. */
  private lastCareSend: { text: string; at: number } | null = null;

  /**
   * Composer send while work is running. Stop wording acts immediately (never behind queued work);
   * anything else is persisted in Core's command queue — it survives a restart and never replays
   * after a Stop without a fresh confirmation.
   */
  async sendWhileRunning(goal: string, chat?: string): Promise<DesktopSubmitResult> {
    let text = goal.trim();
    if (!text) throw new Error('task text is required');
    const active = this.active;
    if (!active || active.terminal) throw new Error('no running task');
    // Written in another chat than the one that works: nothing for the running task. It was given to the task all the same, and answered there.
    const here = chat ?? this.selectedConversationId;
    const elsewhere = !isPlaceholderConversationId(active.conversationId) && here !== active.conversationId;
    if (isStopIntent(text)) {
      await this.cancel();
      return { requestId: active.requestId, attemptId: active.attemptId, model: this.activeModel ?? '', routed: 'stopped' };
    }
    const openCard = elsewhere ? undefined : this.pending?.envelope.approvalId; const word = openCard ? wordForCard(text) : null;
    if (openCard && word) {
      if (word === 'no') await this.resolveAssistantApproval(openCard, 'rejected');
      return { requestId: active.requestId, attemptId: active.attemptId, model: this.activeModel ?? '', routed: word === 'no' ? 'card_declined' : 'card_waits' };
    }
    // An identical resend (double-click, repeated Enter) must not start or queue a second expensive job.
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    const waiting = [...(this.commandQueue.confirming ? [this.commandQueue.confirming] : []), ...this.commandQueue.waiting];
    // A message sent at once as a turn of its own is neither the running task nor in the queue: remembered here for a few seconds.
    const justSent = this.lastCareSend && this.lastCareSend.text === norm(text) && Date.now() - this.lastCareSend.at < CARE_RESEND_MS;
    const duplicate = justSent || (!elsewhere && norm(active.goal) === norm(text)) || waiting.some((q) => norm(q.instruction) === norm(text));
    if (duplicate) {
      this.emit({ kind: 'status', at: nowIso(), summary: 'Ignored a duplicate of a request that is already running or queued', eventType: 'composer_duplicate_ignored' });
      return { requestId: active.requestId, attemptId: active.attemptId, model: this.activeModel ?? '', routed: 'duplicate' };
    }
    // Somebody who says that they want to die, or who answers Pandesh's own question about how they are, never waits behind a running task,
    // whatever model that runs on. Files that are staged stay where they are.
    if (saysItOutright(text) || (here && await this.requireClient().careOpen(here).catch(() => false))) {
      this.lastCareSend = { text: norm(text), at: Date.now() };
      return this.submitSideQuestion(text, active, this.canAnswerAlongside() ? undefined : AUTO_PRIMARY_MODEL, await this.chatFor(here, text));
    }
    if (this.attachmentStaging.list().length > 0) {
      throw new Error('Files cannot be queued behind running work. Stop the task or wait for it to finish, then send them.');
    }
    // What the person typed decides: adjust the running task, ask something alongside it, or start something after it.
    const route = routeSendWhileRunning(text);
    const target = await this.chatFor(here, text);
    if (elsewhere) {
      if (route !== 'queue' && this.canAnswerAlongside()) return this.submitSideQuestion(text, active, undefined, target);
    } else if (route === 'correct') {
      const corrected = await this.applyCorrection(text, active);
      if (corrected) return corrected;
      // The run cannot take the correction (not on the live agent, or it just finished): it is queued with the
      // original wording attached, never dropped, and the person is told it was queued.
      text = `${active.goal}
[Correction from the user — replaces the earlier wording: ${text}]`;
    } else if (route === 'steer') {
      const steered = await this.requireClient().steerAttempt(active.attemptId, text);
      if (steered.accepted) {
        this.emit({ kind: 'status', at: nowIso(), summary: `Added to the running task: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`, eventType: 'composer_instruction_steered' });
        return { requestId: active.requestId, attemptId: active.attemptId, model: this.activeModel ?? '', routed: 'steered' };
      }
      // The run cannot take it (not on the live agent, or it just finished): fall through to the queue, never drop it.
    } else if (route === 'side_question' && this.canAnswerAlongside()) {
      return this.submitSideQuestion(text, active);
    }
    const item = await this.requireClient().enqueueCommand({ instruction: text, source: 'text' });
    this.queuedChats().set(String(item.id), target); writeQueuedChats(this.dataDir, this.queuedChats());
    await this.refreshCommandQueue();
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Queued behind the running task: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`,
      eventType: 'composer_instruction_queued',
    });
    return { requestId: '', attemptId: '', model: this.activeModel ?? '', routed: 'queued', commandId: String(item.id) };
  }

  /** The chat each waiting message was written in: it starts there, whatever is open by then, also after a restart. */
  private queuedIn: Map<string, string> | null = null;
  private queuedChats(): Map<string, string> { return (this.queuedIn ??= readQueuedChats(this.dataDir)); }

  /** The chat itself, or for a new one the chat that begins with these words. */
  private async chatFor(id: string | null, text: string): Promise<string> {
    if (id) return id;
    const made = await this.requireClient().createConversation({ mode: 'baat_kar', title: text.slice(0, 80) });
    this.selectedConversationId = made.id;
    writeSelectedConversation(this.dataDir, made.id);
    return made.id;
  }

  /**
   * An explicit correction of the latest request ("No wait, make it for RTX 5090").
   *
   * The latest request is the one being corrected: if one is still waiting in the queue it is edited in place (same
   * durable queue item, new revision, any pending confirmation invalidated); otherwise the running task gets the
   * correction through Core, which restarts a run that has not acted yet and steers one that has, so no tool action
   * is ever repeated. Returns null when the run cannot take it, so the caller queues it rather than losing it.
   */
  private async applyCorrection(text: string, active: ActiveTurn): Promise<DesktopSubmitResult | null> {
    const client = this.requireClient();
    const pending = this.commandQueue.waiting[this.commandQueue.waiting.length - 1] ?? this.commandQueue.confirming;
    if (pending) {
      const instruction = `${pending.instruction}
[Correction from the user — replaces the earlier wording: ${text}]`;
      await client.editCommandQueueItem(String(pending.id), { instruction });
      await this.refreshCommandQueue();
      this.emit({ kind: 'status', at: nowIso(), summary: `Corrected the queued request: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`, eventType: 'composer_queued_corrected' });
      return { requestId: '', attemptId: '', model: this.activeModel ?? '', routed: 'corrected_queued', commandId: String(pending.id) };
    }
    const steered = await client.steerAttempt(active.attemptId, text, { correction: true });
    if (!steered.accepted) return null;
    const restarted = steered.mode === 'superseded';
    if (restarted) active.tokenBuffer = ''; // the draft answered the old wording
    active.goal = `${active.goal} — corrected: ${text}`;
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: active.attemptId,
      requestId: active.requestId,
      summary: restarted
        ? `Corrected before it answered: the task restarts on "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`
        : `Corrected while working: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`,
      eventType: restarted ? 'composer_request_restarted' : 'composer_request_corrected',
    });
    return { requestId: active.requestId, attemptId: active.attemptId, model: this.activeModel ?? '', routed: restarted ? 'corrected_restarted' : 'corrected_steered' };
  }

  /** A side question is answered by the same local model, in the same conversation. Cloud and OpenRouter stay single-lane. */
  private canAnswerAlongside(): boolean {
    return (this.activeProvider === 'ollama' || this.activeProvider === null) && Boolean(this.activeModel) && this.activeModel !== AUTO_MODEL;
  }

  /**
   * An unrelated quick question asked while a task works. It becomes its own plain-chat attempt in the SAME
   * conversation, so the answer lands in the thread; Core's interactive lane makes the background task yield to it
   * at its next model/tool boundary. The running task is not touched: not stopped, not restarted, not re-queued.
   * The host's single "active" slot stays with the long task, so Stop and the task card keep meaning that task.
   */
  private async submitSideQuestion(text: string, active: ActiveTurn, localModel?: string, conversationId = active.conversationId): Promise<DesktopSubmitResult> {
    const client = this.requireClient();
    const model = localModel ?? this.activeModel as string;
    const submission = await client.submit({
      currentMessage: text,
      ...(this.selectedAgentId ? { agentId: this.selectedAgentId } : {}),
      // A side question typed while a task works can still open a place; the task keeps running.
      ...this.uiSurfaceField(active.clientOrigin ?? 'desktop'),
      ...(this.replyPersona() === 'butler' ? { replyPersona: 'butler' as const } : {}),
      requestedMode: 'baat_kar',
      conversationId,
      requestedProvider: 'ollama',
      requestedModel: model,
      ...(this.internetOn() ? {} : { toolPermissionPolicy: { internet: 'off' as const } }),
      workspaceRoot: undefined,
      hasWorkspace: false,
      gitCapable: false,
      modelSelection: {
        requiredCapabilities: {
          readOnlyExplanation: true,
          repositoryExploration: false,
          toolCalling: true,
          fileModification: false,
          codingComplexity: 'low',
          contextRequirement: 'small',
          vision: false,
          validationAndRepair: false,
        },
        selectedProvider: 'ollama',
        selectedModel: model,
        routingPolicy: 'local-only',
        selectionReason: 'Quick question asked while a task is working: same local model, answered alongside it',
        suitabilitySummary: `Using local ${model}. Cloud fallback is disabled.`,
        userOverrode: this.operatorSelectedModel !== AUTO_MODEL,
        candidates: [{ provider: 'ollama', model, available: true, capable: true, costRank: 1, rejectionReasons: [] }],
        escalationCandidates: [],
      },
    });
    await client.executeAttempt(submission.attempt.id, {});
    this.emit({
      kind: 'status',
      at: nowIso(),
      attemptId: submission.attempt.id,
      requestId: submission.request.id,
      summary: `Answering alongside the running task: "${text.slice(0, 50)}${text.length > 50 ? '…' : ''}"`,
      eventType: 'composer_side_question',
    });
    return { requestId: submission.request.id, attemptId: submission.attempt.id, model, routed: 'side_question' };
  }

  /** Stop one task by attempt id: the running one through the normal path, any other straight through Core. */
  async cancelTask(attemptId: string): Promise<{ requested: boolean }> {
    if (!attemptId) throw new Error('attempt id is required');
    if (this.active && !this.active.terminal && this.active.attemptId === attemptId) {
      await this.cancel();
      return { requested: true };
    }
    await this.requireClient().cancelAttempt(attemptId);
    this.recordEvidence({ type: 'cancel-requested', attemptId, requestId: '' });
    return { requested: true };
  }

  /** First-run setup: Core's readiness for the model, folder and speech state the app has now, plus whether setup was completed. */
  async getSetupReadiness(): Promise<{ readiness: Record<string, unknown>; setupCompletedAt: string | null; isNewProfile: boolean }> {
    const readiness = await this.requireClient().getSetupReadiness({
      model: this.operatorSelectedModel ?? null,
      workspace: this.folder,
      voice: this.localSpeechResponse?.blocker === '' ? 'ready' : this.localSpeechResponse ? 'missing' : 'unknown',
    });
    // Decided once per start, from the first call (the app's own start): later choices and chats must not flip it.
    if (this.newProfile === null) {
      let conversationCount = 0;
      try { conversationCount = (await this.listConversations(true)).length; } catch { conversationCount = 1; /* cannot tell: treat as existing */ }
      this.newProfile = isNewProfile({ selectedModelAtStart: this.selectedModelAtStart, conversationCount });
    }
    let setupCompletedAt = readHostPreferences(this.dataDir).setupCompletedAt;
    const usable = Boolean((readiness as { model?: { usable?: boolean } }).model?.usable);
    if (shouldMigrateSetup({ modelUsable: usable, setupCompletedAt, newProfile: this.newProfile })) {
      setupCompletedAt = writeHostPreferences(this.dataDir, { setupCompletedAt: migrationStamp() }).setupCompletedAt;
    }
    return { readiness, setupCompletedAt, isNewProfile: this.newProfile };
  }

  /** First-run setup: engine connection, starter models and download, through Core's host-only routes. */
  /** Setup Doctor findings (read-only, host-only Core route). */
  async setupDiagnosis(): Promise<{ findings: unknown[]; tools: unknown[]; hardware: Record<string, unknown> }> {
    return await this.requireClient().setupCall<{ findings: unknown[]; tools: unknown[]; hardware: Record<string, unknown> }>('/v1/setup/diagnosis', 'GET');
  }

  async setupCall(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<unknown> {
    if (!/^\/v1\/setup\/[a-z/-]+(\?[A-Za-z0-9=&.]*)?$/.test(path)) throw new Error('not a setup call');
    return this.requireClient().setupCall(path, method, body);
  }

  async getAttemptJudgement(attemptId: string): Promise<unknown> { return this.requireClient().getAttemptJudgement(String(attemptId)); }

  /** Creates `Documents\Pandesh` (a fixed path under the user's own profile; no input) and returns it, for the setup wizard. */
  createDefaultWorkspaceFolder(): string {
    const dir = path.join(os.homedir(), 'Documents', 'Pandesh');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Records that setup was finished or skipped (`done`), or clears it so the wizard opens again. */
  markSetupComplete(done: boolean): { setupCompletedAt: string | null } {
    return { setupCompletedAt: writeHostPreferences(this.dataDir, { setupCompletedAt: done ? new Date().toISOString() : null }).setupCompletedAt };
  }

  /** Build 249: Home's System panel, read from Core as is (Core composes it; the host adds nothing). */
  async getDashboard(): Promise<Record<string, unknown>> {
    return this.requireClient().getDashboard();
  }

  /** Tasks screen rows from Core's durable records (identical after a reconnect or restart) plus waiting instructions. */
  async getTaskOverview(): Promise<{ tasks: unknown[]; queued: CommandQueueItemView[] }> {
    const client = this.requireClient();
    const [{ tasks }, queue] = await Promise.all([client.getTaskOverview(30), this.refreshCommandQueue()]);
    const queued = [...(queue.confirming ? [queue.confirming] : []), ...queue.waiting];
    // Only an attempt a worker still holds is live. A persisted `running` status
    // on its own is a leftover from a worker that is gone — probing Ollama for
    // it would describe a model that is not actually serving this task.
    const live = tasks.filter((t) => t.live === true);
    // What the model is physically doing: is it resident in Ollama (or will this call reload it), is it streaming.
    const resident = live.length ? await this.probeOllamaResidency() : null;
    const withTelemetry = tasks.map((t) => {
      if (!live.includes(t)) return t;
      const stat = this.tokenStats.get(t.attemptId);
      const loaded = t.provider === 'ollama' && t.model && resident ? resident.find((m) => m.name === t.model) : undefined;
      const windowMs = stat && stat.lastAt > stat.firstAt ? stat.lastAt - stat.firstAt : 0;
      return {
        ...t,
        telemetry: {
          modelResident: t.provider === 'ollama' && resident ? Boolean(loaded) : null,
          gpuPercent: loaded && loaded.size > 0 ? Math.round((loaded.sizeVram / loaded.size) * 100) : null,
          contextLength: loaded?.contextLength ?? null,
          unloadsAt: loaded?.expiresAt ?? null,
          streamedChunks: stat?.chunks ?? 0,
          firstTokenAt: stat ? new Date(stat.firstAt).toISOString() : null,
          lastTokenAt: stat ? new Date(stat.lastAt).toISOString() : null,
          chunksPerSecond: stat && windowMs > 500 ? Math.round((stat.chunks / (windowMs / 1000)) * 10) / 10 : null,
        },
      };
    });
    return { tasks: withTelemetry, queued };
  }

  /**
   * Pandesh's brief — the context-aware Home items and the Today briefing.
   *
   * `external` additionally reads the live calendar and mailbox through Core's
   * connector adapters (behind the same read-permission gate the agent loop
   * uses). A service that is not connected is reported as not connected.
   */
  async getAssistantBrief(options: { external?: boolean } = {}): Promise<DesktopAssistantBrief> {
    const client = this.requireClient();
    const { brief, markdown } = await client.getAssistantBrief(options.external === true);
    return {
      generatedAt: brief.generatedAt,
      timezone: brief.timezone,
      home: brief.home,
      today: brief.today,
      services: brief.services,
      markdown,
    };
  }

  /**
   * The Household panel's actions. Each name maps to one fixed Core route (core/api/householdRoutes.ts); the renderer
   * can name an action and its ids, never a path, so the panel cannot reach any other Core API.
   */
  async household(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (action === 'roomLead') return this.setRoomLead(args.connected !== false);
    const client = this.requireClient();
    // P7 job receipts (core/runtime/turnReceipt.ts): read, re-run checks, and the one sanitized report.
    if (action === 'receiptList') return client.listConversationReceipts(String(args.id ?? ''));
    if (action === 'receiptGet') return client.getAttemptReceipt(String(args.id ?? ''));
    if (action === 'receiptRecheck') return client.recheckAttemptReceipt(String(args.id ?? ''));
    if (action === 'receiptUndo') return client.undoAttemptFile(String(args.id ?? ''), String(args.undoId ?? ''));
    if (action === 'receiptReport') return client.getAttemptReceiptReport(String(args.id ?? ''));
    const id = encodeURIComponent(String(args.id ?? ''));
    const routes: Record<string, { path: string; method?: 'POST'; body?: Record<string, unknown> }> = {
      overview: { path: '/v1/household/overview' },
      capabilities: { path: `/v1/household/capabilities${args.refresh ? '?refresh=1' : ''}` },
      propose: { path: '/v1/household/organization/plans', method: 'POST', body: { roots: args.roots, targetBase: args.targetBase, inspectContents: args.inspectContents === true } },
      plan: { path: `/v1/household/organization/plans/${id}` },
      apply: { path: `/v1/household/organization/plans/${id}/apply`, method: 'POST', body: { digest: args.digest, saveRules: args.saveRules === true, includeUnits: args.includeUnits === true, archiveDuplicates: args.archiveDuplicates === true } },
      undo: { path: `/v1/household/organization/plans/${id}/undo`, method: 'POST', body: {} },
      routine: { path: `/v1/household/routines/${id}/${['run', 'pause', 'resume', 'cancel'].includes(String(args.op)) ? String(args.op) : 'invalid'}`, method: 'POST', body: {} },
      obligation: { path: `/v1/household/obligations/${id}/${['confirm', 'resolve', 'dismiss', 'reopen'].includes(String(args.op)) ? String(args.op) : 'invalid'}`, method: 'POST', body: { resolution: args.resolution } },
      companionSettings: { path: '/v1/household/companion/settings', method: 'POST', body: { enabled: args.enabled, bind: args.bind } },
      pairingCode: { path: '/v1/household/companion/pairing-code', method: 'POST', body: {} },
      revokeDevice: { path: `/v1/household/companion/devices/${id}/revoke`, method: 'POST', body: {} },
      sendBriefing: { path: '/v1/household/companion/briefing', method: 'POST', body: {} },
      allowDocumentReading: { path: '/v1/household/document-reading', method: 'POST', body: { folder: args.folder } },
      revokeDocumentReading: { path: `/v1/household/document-reading/${id}/revoke`, method: 'POST', body: {} },
      // Software & Services (read-only): inventory, update discovery, check settings.
      softwareInventory: { path: `/v1/software/inventory${args.refresh ? '?refresh=1' : ''}` },
      softwareUpdates: { path: '/v1/software/updates' },
      softwareCheckUpdates: { path: '/v1/software/updates/check', method: 'POST', body: {} },
      toolHub: { path: '/v1/tools/hub' },
      capabilityExplorer: { path: `/v1/tools/explorer?${new URLSearchParams({ ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}), ...(args.cloud === true ? { cloud: '1' } : {}) }).toString()}` },
      processes: { path: '/v1/processes' },
      // Project Ports: configured workloads' folder/port/listener/status, Start/Stop, Change Port (core/api/projectPortsRoutes.ts).
      projectPorts: { path: '/v1/project-ports' },
      projectPortConfigure: { path: '/v1/project-ports', method: 'POST', body: { id: args.id, label: args.label, folder: args.folder, kind: args.kind, preferredPort: args.preferredPort, launchCommand: args.launchCommand, launchConfig: args.launchConfig } },
      projectPortRemove: { path: `/v1/project-ports/${id}/remove`, method: 'POST', body: {} },
      projectPortStart: { path: `/v1/project-ports/${id}/start`, method: 'POST', body: {} },
      projectPortStop: { path: `/v1/project-ports/${id}/stop`, method: 'POST', body: {} },
      projectPortPreviewChange: { path: `/v1/project-ports/${id}/change-port/preview`, method: 'POST', body: { port: args.port } },
      projectPortApplyChange: { path: `/v1/project-ports/${id}/change-port/apply`, method: 'POST', body: { port: args.port } },
      projects: { path: '/v1/projects' },
      project: { path: `/v1/projects/${id}` },
      wishes: { path: '/v1/wishes' },
      wish: { path: `/v1/wishes/${id}` },
      wishBusiness: { path: '/v1/wishes/business' },
      socialDrafts: { path: '/v1/social/drafts' },
      socialCreate: { path: '/v1/social/drafts', method: 'POST', body: { channel: args.channel, text: args.text } },
      socialDecide: { path: `/v1/social/drafts/${id}/decide`, method: 'POST', body: { decision: args.decision, note: args.note, text: args.text } },
      chatFromHere: { path: `/v1/conversations/${id}/branch`, method: 'POST', body: { branchPointMessageId: args.after } },
      brainStatus: { path: '/v1/knowledge/status' },
      brainReindex: { path: '/v1/knowledge/reindex', method: 'POST', body: {} },
      brainSearch: { path: `/v1/knowledge/search?q=${encodeURIComponent(String(args.q ?? ''))}${args.types ? `&types=${encodeURIComponent(String(args.types))}` : ''}` },
      brainItem: { path: `/v1/knowledge/items/${encodeURIComponent(String(args.type ?? ''))}/${id}` },
      brainTimeline: { path: `/v1/knowledge/timeline${args.types ? `?types=${encodeURIComponent(String(args.types))}` : ''}` },
      brainGraph: { path: `/v1/knowledge/graph${args.focusType ? `?focusType=${encodeURIComponent(String(args.focusType))}&focusId=${id}&hops=${Number(args.hops) || 1}` : ''}` },
      openItems: { path: '/v1/open-items' },
      itemsClose: { path: '/v1/open-items/close', method: 'POST', body: { ids: args.ids, how: args.how } },
      // Build 285: the Stage galaxy of real things (core/runtime/stageGalaxy.ts).
      stageGalaxy: { path: `/v1/stage/galaxy${args.refresh ? '?refresh=1' : ''}` },
      brainImpact: { path: `/v1/knowledge/facts/${id}/impact` },
      brainForget: { path: `/v1/knowledge/facts/${id}/forget`, method: 'POST', body: {} },
      brainCorrect: { path: `/v1/knowledge/facts/${id}/correct`, method: 'POST', body: { value: args.value } },
      connectors: { path: '/v1/connectors' },
      toolTest: { path: '/v1/tools/test', method: 'POST', body: {} },
      agents: { path: '/v1/agents' },
      // Missions: background objectives with specialist steps (core/api/missionRoutes.ts).
      missions: { path: '/v1/missions?limit=12' },
      bridgeActivity: { path: '/v1/bridge/activity' },
      // External-agent approval: the card in the Missions dock. Only these three fixed routes; the window names a task and a decision, never a path.
      bridgeApprovals: { path: '/v1/bridge/approvals' },
      bridgeApprove: { path: `/v1/bridge/tasks/${id}/approval`, method: 'POST', body: { requestId: String(args.requestId ?? ''), decision: args.decision === 'approve' ? 'approve' : 'refuse', confidentialOverride: args.confidentialOverride === true } },
      bridgeAudit: { path: `/v1/bridge/tasks/${id}/audit` },
      // One relayed task with the worker's full event log (Core keeps it; it never goes to a paired client).
      bridgeTask: { path: `/v1/bridge/tasks/${id}` },
      // Agent controls on a worker panel: the same Core lifecycle a paired client uses (pause/resume only for Kandev workers).
      bridgeCancel: { path: `/v1/bridge/tasks/${id}/cancel`, method: 'POST', body: {} },
      bridgePause: { path: `/v1/bridge/tasks/${id}/pause`, method: 'POST', body: {} },
      bridgeResume: { path: `/v1/bridge/tasks/${id}/resume`, method: 'POST', body: {} },
      // A5: the owner approves a reviewed change, then (separately) brings it into the checkout as a new branch.
      bridgeApproveChange: { path: `/v1/bridge/tasks/${id}/approve-change`, method: 'POST', body: {} },
      bridgeRejectChange: { path: `/v1/bridge/tasks/${id}/reject-change`, method: 'POST', body: {} },
      bridgeDeliver: { path: `/v1/bridge/tasks/${id}/deliver`, method: 'POST', body: {} },
      bridgeDiff: { path: `/v1/bridge/tasks/${id}/diff` },
      // Build 273 Room: the app always speaks as the owner (Core decides identity from the host transport, never from this body).
      room: { path: `/v1/room?after=${Number.isFinite(Number(args.after)) ? Number(args.after) : 0}` },
      roomPost: { path: '/v1/room/messages', method: 'POST', body: { body: args.body, clientRequestId: args.clientRequestId, ...(args.replyTo ? { replyTo: args.replyTo } : {}) } },
      roomPropose: { path: '/v1/room/tasks', method: 'POST', body: { title: args.title, detail: args.detail, clientRequestId: args.clientRequestId } },
      roomAssign: { path: `/v1/room/tasks/${id}/assign`, method: 'POST', body: { agent: args.agent, intent: args.intent } },
      roomAccept: { path: `/v1/room/tasks/${id}/accept`, method: 'POST', body: {} },
      roomPause: { path: '/v1/room/pause', method: 'POST', body: { paused: args.paused === true } },
      // A worker action held for a person (Kandev permission). Core accepts this only over the host transport.
      // Worker tasks that failed or wait for review, for the task screen's "Needs you" column, and the retry Core already offers.
      workerAttention: { path: '/v1/dev-stories/needs-attention' },
      devStoryRetry: { path: `/v1/dev-stories/${encodeURIComponent(String(args.storyId ?? ''))}/retry`, method: 'POST', body: {} },
      devStoryClose: { path: `/v1/dev-stories/${encodeURIComponent(String(args.storyId ?? ''))}/close`, method: 'POST', body: {} },
      devStoryPermission: { path: `/v1/dev-stories/${encodeURIComponent(String(args.storyId ?? ''))}/permissions/${encodeURIComponent(String(args.pendingId ?? ''))}`, method: 'POST', body: { allow: args.allow === true, via: 'window' } },
      mission: { path: `/v1/missions/${id}` },
      missionReceipt: { path: `/v1/missions/${id}/receipt` },
      missionCancel: { path: `/v1/missions/${id}/cancel`, method: 'POST', body: {} },
      missionPause: { path: `/v1/missions/${id}/pause`, method: 'POST', body: {} },
      missionContinue: { path: `/v1/missions/${id}/continue`, method: 'POST', body: {} },
      agent: { path: `/v1/agents/${id}` },
      agentUpdate: { path: `/v1/agents/${id}/update`, method: 'POST', body: { enabled: args.enabled, modelPolicy: args.modelPolicy, toolDenylist: args.toolDenylist, alwaysAsk: args.alwaysAsk } },
      agentDelegate: { path: '/v1/agents/delegate', method: 'POST', body: { parentAttemptId: args.parentAttemptId, toAgentId: args.toAgentId, brief: args.brief, grant: args.grant, workspaceRoot: this.folder ?? null } },
      radar: { path: '/v1/radar' },
      radarScan: { path: '/v1/radar/scan', method: 'POST', body: {} },
      radarDecide: { path: `/v1/radar/findings/${id}/decision`, method: 'POST', body: { action: args.action, note: args.note } },
      radarSchedule: { path: '/v1/radar/schedule', method: 'POST', body: { enabled: args.enabled } },
      revenue: { path: '/v1/revenue' },
      revenueDecide: { path: `/v1/revenue/${encodeURIComponent(String(args.track ?? ''))}/drafts/${id}/decide`, method: 'POST', body: { decision: args.decision, note: args.note } },
      revenueOutcome: { path: `/v1/revenue/${encodeURIComponent(String(args.track ?? ''))}/outcomes`, method: 'POST', body: { kind: args.kind, leadId: args.leadId, amountEur: args.amountEur, evidence: args.evidence } },
      softwareSettings: { path: '/v1/software/settings', method: 'POST', body: { periodicEnabled: args.periodicEnabled, intervalHours: args.intervalHours } },
      // Mail Hub (core/api/mailRoutes.ts): read-only; nothing here sends, moves, deletes or marks mail.
      mailStatus: { path: '/v1/mail/status' },
      mailDiscover: { path: '/v1/mail/discover', method: 'POST', body: {} },
      mailAuthorize: { path: '/v1/mail/accounts/authorize', method: 'POST', body: { storeId: args.storeId, enabled: args.enabled } },
      mailSync: { path: '/v1/mail/sync', method: 'POST', body: { storeId: args.storeId } },
      mailOverview: { path: '/v1/mail/overview' },
      mailMessages: { path: `/v1/mail/messages?${new URLSearchParams(Object.entries({ store: args.store, category: args.category, unread: args.unread ? '1' : '', needsReply: args.needsReply ? '1' : '', q: args.q, limit: args.limit, offset: args.offset }).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()}` },
      mailMessage: { path: `/v1/mail/messages/${encodeURIComponent(String(args.id ?? ''))}` },
      mailActivity: { path: '/v1/mail/activity' },
      mailSettings: { path: '/v1/mail/settings', method: 'POST', body: (args.settings ?? {}) as Record<string, unknown> },
      mailClear: { path: '/v1/mail/clear', method: 'POST', body: { storeId: args.storeId } },
      mailInboxAssistant: { path: '/v1/mail/inbox-assistant', method: 'POST', body: { enabled: args.enabled } },
      mailAsk: { path: '/v1/mail/ask', method: 'POST', body: { question: args.question } },
      mailAskStatus: { path: '/v1/mail/ask' },
      // My Bots and Automations (core/api/botRoutes.ts). A Bot only reads and reports; nothing here lets one act.
      bots: { path: `/v1/bots${args.refresh ? '?refresh=1' : ''}` },
      bot: { path: `/v1/bots/${id}` },
      botCreate: { path: '/v1/bots', method: 'POST', body: { name: args.name, responsibility: args.responsibility, instructions: args.instructions, sources: args.sources, model: args.model, repoPath: args.repoPath } },
      botsStandard: { path: '/v1/bots/standard', method: 'POST', body: { only: args.only, repoPath: args.repoPath } },
      botUpdate: { path: `/v1/bots/${id}`, method: 'POST', body: { status: args.status, name: args.name, responsibility: args.responsibility, instructions: args.instructions, model: args.model, sources: args.sources, ...('repoPath' in args ? { repoPath: args.repoPath } : {}) } },
      botRemove: { path: `/v1/bots/${id}/remove`, method: 'POST', body: {} },
      botRun: { path: `/v1/bots/${id}/run`, method: 'POST', body: { question: args.question } },
      botRoutineAdd: { path: `/v1/bots/${id}/routines`, method: 'POST', body: { title: args.title, dailyTime: args.dailyTime, everyDays: args.everyDays, weekdays: args.weekdays, enabled: args.enabled } },
      botRoutineRemove: { path: `/v1/bots/routines/${id}/remove`, method: 'POST', body: {} },
      automations: { path: '/v1/automations' },
      automationUpdate: { path: `/v1/automations/${id}`, method: 'POST', body: { enabled: args.enabled, dailyTime: args.dailyTime } },
    };
    if (action === 'selectAgent') {
      this.selectedAgentId = typeof args.agentId === 'string' && args.agentId && args.agentId !== 'chief' ? args.agentId : null;
      return { selectedAgentId: this.selectedAgentId };
    }
    const route = routes[action];
    if (!route) throw new Error(`unknown household action ${action}`);
    return client.requestAsHost(route.path, route.method ? { method: route.method, body: route.body } : {});
  }

  /**
   * Build 277: the owner connects (or disconnects) the lead Claude Code to the Room. Core's token is written to `room-lead.json` in
   * Pandesh's own data folder (the same per-user folder as the host's own tokens) and never reaches the window; the lead's helper
   * (scripts/room/lead.mjs) reads it there. Disconnect revokes the pairing in Core and deletes the file.
   */
  /**
   * Build 287: the local path a Stage star opens. Core answers only for an item of the galaxy it built (a folder under the
   * roots, a Start-menu shortcut) that still exists; the window sends an id, never a path.
   */
  async galaxyOpenPath(id: string): Promise<string> {
    if (!/^(dir|app):[^\0]{1,600}$/.test(id)) throw new Error('Only a folder or app on the Stage can be opened here.');
    const r = await this.requireClient().requestAsHost(`/v1/stage/galaxy/open-target?id=${encodeURIComponent(id)}`) as { path?: string; kind?: string };
    if (!r?.path || !fs.existsSync(r.path)) throw new Error('That folder or app no longer exists.');
    return r.path;
  }

  private async setRoomLead(connected: boolean): Promise<{ lead: { connected: boolean; lastSeenAt: string | null } }> {
    const file = path.join(this.dataDir, 'room-lead.json');
    const r = await this.requireClient().requestAsHost('/v1/room/lead', { method: 'POST', body: { connected } }) as { lead: { connected: boolean; lastSeenAt: string | null }; token?: string };
    if (connected && r.token) fs.writeFileSync(file, JSON.stringify({ pairingToken: r.token, createdAt: new Date().toISOString() }), { mode: 0o600 });
    if (!connected) fs.rmSync(file, { force: true });
    return { lead: r.lead };
  }

  /** Personal apps (core/runtime/personalApps.ts): the window lists, reads and edits them through Core's host-only routes. */
  async appsList(): Promise<unknown> { return this.requireClient().appsList(); }
  async appGet(appId: string): Promise<unknown> { return this.requireClient().appGet(appId); }
  /**
   * Spell Forge from the Spells capsule. The action set is fixed; ids and run ids are checked here and paths only come from
   * the host's own folder picker (main.ts). A refused activation or a halted run is a plain result for the page to show.
   */
  /** Proofs and Watches from their panel capsules: fixed actions, ids checked here; folders come only from the host picker. */
  async panelCall(area: 'proofs' | 'watches' | 'fusion' | 'multiverse' | 'decisions', action: string, args: Record<string, unknown>): Promise<unknown> {
    const c = this.requireClient();
    const enc = (s: string) => encodeURIComponent(s);
    const id = typeof args.id === 'string' && /^(?:proof|watch)_[a-z0-9-]{1,40}$/.test(args.id) ? args.id : null;
    try {
      if (area === 'multiverse') {
        if (action === 'list') return await c.panelRequest('multiverse', '');
        const mv = typeof args.id === 'string' && /^mv_[a-z0-9-]{1,40}$/.test(args.id) ? args.id : null;
        if (!mv) throw new Error('not a preview id');
        if (action === 'get') return await c.panelRequest('multiverse', `/${enc(mv)}`);
        if (action === 'commit') return await c.panelRequest('multiverse', `/${enc(mv)}/commit`, { branch: String(args.branch ?? '') });
        if (action === 'rollback') return await c.panelRequest('multiverse', `/${enc(mv)}/rollback`, {});
        throw new Error('unknown action');
      }
      if (area === 'decisions') {
        if (action === 'list') return await c.panelRequest('decisions', typeof args.q === 'string' && args.q.trim() ? `?q=${enc(args.q.trim().slice(0, 200))}` : '');
        const dec = typeof args.id === 'string' && /^dec_[a-z0-9-]{1,40}$/.test(args.id) ? args.id : null;
        if (!dec) throw new Error('not a decision id');
        if (action === 'exclude') return await c.panelRequest('decisions', `/${enc(dec)}/excluded`, { excluded: args.excluded === true });
        if (action === 'correct') return await c.panelRequest('decisions', `/${enc(dec)}/correct`, { chose: args.chose, why: args.why });
        if (action === 'delete') return await c.panelRequest('decisions', `/${enc(dec)}`, undefined, 'DELETE');
        throw new Error('unknown action');
      }
      if (area === 'fusion') {
        if (action === 'list') return await c.panelRequest('fusion', '/links');
        // Drag-and-drop in an app capsule: the same Core createLink as the connect_apps tool. The renderer asks the person first (the confirmation card names source, destination and replaced rows); Core still refuses bad types, loops and stale ids.
        if (action === 'create') {
          const t = (x: unknown): { appId: string; table: string } => { const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>; return { appId: String(o.appId ?? '').slice(0, 40), table: String(o.table ?? '').slice(0, 80) }; };
          const map: Record<string, string> = {};
          for (const [d, v] of Object.entries(args.map && typeof args.map === 'object' ? args.map as Record<string, unknown> : {}).slice(0, 100)) map[d.slice(0, 80)] = String(v).slice(0, 80);
          try { return await c.panelRequest('fusion', '/links', { from: t(args.from), to: t(args.to), map, ...(typeof args.label === 'string' ? { label: args.label.slice(0, 80) } : {}) }); } catch (e) { const errs = (e as { details?: { errors?: unknown } }).details?.errors; throw new Error(Array.isArray(errs) && errs.length ? `errors: [${errs.map(String).join('; ')}]` : (e as Error).message); }
        }
        if (action === 'unlink' && typeof args.id === 'string' && /^link_[a-z0-9-]{1,40}$/.test(args.id)) return await c.panelRequest('fusion', `/links/${enc(args.id)}`, undefined, 'DELETE');
        throw new Error('unknown action');
      }
      if (area === 'proofs') {
        if (action === 'list') return await c.panelRequest('proofs', '');
        if (!id) throw new Error('not a proof id');
        if (action === 'get') return await c.panelRequest('proofs', `/${enc(id)}`);
        if (action === 'recheck') return await c.panelRequest('proofs', `/${enc(id)}/recheck`, {});
      } else {
        if (action === 'list') return await c.panelRequest('watches', '');
        if (action === 'create') return await c.panelRequest('watches', '', { folder: args.folder, label: args.label, extensions: args.extensions, expiresInDays: args.expiresInDays, cooldownMinutes: args.cooldownMinutes, suggestSpellId: args.suggestSpellId });
        if (action === 'policy') return await c.panelRequest('watches', '/policy', { quietStart: args.quietStart, quietEnd: args.quietEnd, presentation: args.presentation, dailyBudget: args.dailyBudget });
        if (!id) throw new Error('not a watch id');
        if (action === 'enabled') return await c.panelRequest('watches', `/${enc(id)}/enabled`, { enabled: args.enabled === true });
        if (action === 'feedback') return await c.panelRequest('watches', `/${enc(id)}/feedback`, { useful: args.useful === true });
        if (action === 'delete') return await c.panelRequest('watches', `/${enc(id)}`, undefined, 'DELETE');
      }
    } catch (err) {
      if (err instanceof CoreApiError && (err.code === 'invalid_request' || err.code === 'not_found')) return { ok: false, message: err.message };
      throw err;
    }
    throw new Error('unknown action');
  }

  async spellCall(action: string, args: Record<string, unknown>): Promise<unknown> {
    const id = typeof args.id === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(args.id) ? args.id : null;
    const c = this.requireClient();
    const enc = (s: string) => encodeURIComponent(s);
    try {
      if (action === 'list') return await c.spellRequest('');
      if (!id) throw new Error('not a spell id');
      if (action === 'get') return await c.spellRequest(`/${enc(id)}`);
      if (action === 'activate') return { ok: true, ...(await c.spellRequest(`/${enc(id)}/activate`, { version: Number(args.version) }) as object) };
      if (action === 'deactivate') return await c.spellRequest(`/${enc(id)}/deactivate`, {});
      if (action === 'undo') {
        if (typeof args.runId !== 'string' || !/^run_[a-z0-9-]{1,40}$/.test(args.runId)) throw new Error('not a run id');
        return await c.spellRequest(`/${enc(id)}/runs/${enc(args.runId)}/undo`, {});
      }
      if (action === 'preview' || action === 'run') {
        const source = typeof args.source === 'string' ? args.source : '';
        const output = typeof args.output === 'string' && args.output ? args.output : source;
        return await c.spellRequest(`/${enc(id)}/${action}`, { source, output });
      }
    } catch (err) {
      if (err instanceof CoreApiError && (err.code === 'invalid_request' || err.code === 'not_found')) return { ok: false, message: err.message };
      throw err;
    }
    throw new Error('unknown spell action');
  }
  /** A stale revision or a refused row comes back as a plain result for the page to show; anything else is a real error. */
  async appUpdateRows(appId: string, table: string, rows: unknown[], expectedRevision: number): Promise<unknown> {
    try {
      return { ok: true, app: await this.requireClient().appUpdateRows(appId, table, rows, expectedRevision) };
    } catch (err) {
      if (err instanceof CoreApiError && err.code === 'revision_mismatch') return { ok: false, stale: true, message: err.message, current: err.details?.current ?? null };
      if (err instanceof CoreApiError && err.code === 'invalid_request') return { ok: false, stale: false, message: err.message, errors: Array.isArray(err.details?.errors) ? err.details!.errors : [] };
      throw err;
    }
  }

  /**
   * The Skills section's allowlisted actions (host-only Core routes; nothing here grants a permission).
   * catalog | inspect {id} | action {id, action: enable|disable|promote|demote|delete|export} | restore {recycleId} | setMode {mode} | shared | share {agent, name, what: import|give|take-back}
   */
  async skills(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const client = this.requireClient();
    const id = String(args.id ?? '');
    switch (action) {
      case 'catalog': return client.skillsCatalog();
      case 'inspect': return client.skillInspect(id);
      case 'action': {
        const what = String(args.action ?? '');
        if (!['enable', 'disable', 'promote', 'demote', 'delete', 'export'].includes(what)) throw new Error(`unknown skill action "${what}"`);
        return client.skillAction(id, what);
      }
      case 'restore': return client.skillRestore(String(args.recycleId ?? ''));
      case 'setMode': return client.skillsSetMode(String(args.mode ?? ''));
      case 'shared': return client.skillsShared();
      case 'share': {
        const what = args.what;
        if (what !== 'import' && what !== 'give' && what !== 'take-back') throw new Error(`unknown sharing action "${String(what)}"`);
        return client.skillShare(String(args.agent ?? ''), String(args.name ?? ''), what);
      }
      default: throw new Error(`unknown skills action "${action}"`);
    }
  }

  // ---- skill commands (spoken or typed; see skillCommands.ts and skillCommandRunner.ts) ----------------------------------

  private readonly skillRunner = new SkillCommandRunner({
    client: () => this.requireClient() as unknown as SkillClient,
    conversationId: () => this.selectedConversationId ?? this.voiceConversationId ?? null,
    openSkills: (filter) => this.emit({ kind: 'open_skills', at: nowIso(), summary: filter === 'today' ? 'Opening Skills: learned today' : 'Opening Skills', skillsFilter: filter }),
  });

  /** While a skill question is open (2 minutes), "yes", "no" or a pick from the list answers it; anything else drops the question. */
  private skillAnswer(text: string): JarvisCommand | null {
    const answer = this.skillRunner.answerFor(text);
    return answer ? { kind: 'skill', command: answer } : null;
  }

  /** Standing write permission: folder routines and their grant state (host-only Core routes). */
  async listRoutineWriteGrants(): Promise<unknown> { return this.requireClient().routineWriteGrants(); }
  /** The owner pressed Grant after seeing the folder, operation and limits: Core freezes exactly that. */
  async grantRoutineWrite(taskId: string, limits?: Record<string, number>): Promise<unknown> { return this.requireClient().grantRoutineWrite(taskId, limits); }
  async revokeRoutineWrite(taskId: string): Promise<unknown> { return this.requireClient().revokeRoutineWrite(taskId); }

  /** The configured daily brief routine, or null when it was never set up. */
  async getDailyBriefRoutine(): Promise<DesktopDailyBriefRoutine | null> {
    const client = this.requireClient();
    const { routine } = await client.getDailyBriefRoutine();
    return routine ? mapDailyBriefRoutine(routine) : null;
  }

  /** Creates, reschedules, enables or disables the daily brief routine. */
  async configureDailyBriefRoutine(input: {
    dailyTime: string;
    timezone?: string;
    enabled?: boolean;
  }): Promise<DesktopDailyBriefRoutine | null> {
    const client = this.requireClient();
    const { routine } = await client.configureDailyBriefRoutine(input);
    return routine ? mapDailyBriefRoutine(routine) : null;
  }

  /**
   * Answers a pending approval from a visible card — including a Home card
   * for a turn that is not the active one.
   *
   * When the approval belongs to the turn that is running here, the normal
   * pending path is used so the attempt loop resumes exactly as it would from
   * the inline approval card. Otherwise Core resolves it against the stored
   * approval envelope, which can never be widened.
   */
  async resolveAssistantApproval(
    approvalId: string,
    resolution: DesktopApprovalResolution,
  ): Promise<{ status: string }> {
    const active = this.pending?.envelope.approvalId === approvalId;
    if (active) {
      await this.resolvePending(approvalId, resolution);
      return { status: resolution };
    }
    const client = this.requireClient();
    const resolved = await client.resolveAssistantApproval(approvalId, resolution);
    if (resolved.resumedAttemptId && this.active) {
      this.active.attemptId = resolved.resumedAttemptId;
      this.active.terminal = false;
    }
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Core approval ${resolution} (${approvalId})`,
    });
    return { status: resolved.status };
  }

  /**
   * Resumes a task the Core itself says can be retried safely.
   *
   * The retry is Core's own `retryAttempt` — the same linked attempt the
   * Tasks screen offers — so nothing is invented here. If Core refuses, the
   * refusal is shown verbatim.
   */
  async resumeTask(attemptId: string): Promise<{ attemptId: string; requestId: string }> {
    // The owner pressed Resume (nothing resumes on its own). Core builds the successor from its own record of what the
    // interrupted attempt did and refuses to repeat a finished action; every approval applies again.
    const { attempt } = await this.requireClient().resumeAttempt(attemptId.trim());
    return { attemptId: attempt.id, requestId: attempt.requestId };
  }

  private async probeOllamaResidency(): Promise<Array<{ name: string; size: number; sizeVram: number; contextLength: number | null; expiresAt: string | null }> | null> {
    try {
      const base = this.provider?.apiBase ?? defaultOllamaUrl();
      const res = await fetch(new URL('/api/ps', base), { signal: AbortSignal.timeout(1500) });
      const body = await res.json() as { models?: Array<Record<string, unknown>> };
      return (body.models ?? []).map((m) => ({
        name: String(m.name ?? m.model ?? ''),
        size: Number(m.size ?? 0),
        sizeVram: Number(m.size_vram ?? 0),
        contextLength: typeof m.context_length === 'number' ? m.context_length : null,
        expiresAt: typeof m.expires_at === 'string' ? m.expires_at : null,
      }));
    } catch {
      return null; // unknown, not "not loaded"
    }
  }

  async resolvePending(approvalId: string, resolution: DesktopApprovalResolution, options: { rememberFolder?: boolean } = {}): Promise<void> {
    if (!this.pending || this.pending.envelope.approvalId !== approvalId) {
      const convId = this.selectedConversationId ?? this.active?.conversationId;
      if (convId) {
        const snap = await this.requireClient().listCapabilityActions(convId);
        const match = snap.actions.find((a) => a.approvalId === approvalId && a.actionable);
        if (match) {
          this.pending = {
            card: toDesktopApprovalCard(match, convId),
            envelope: toApprovalEnvelope(match),
          };
        }
      }
    }
    const pending = requireMatchingPending(this.pending?.envelope ?? null, approvalId);
    const payload = toCapabilityResolveInput(pending, resolution);
    const held = this.pending;
    this.pending = undefined;
    try {
      const resolved = await this.requireClient().resolveCapabilityApproval(payload.approvalId, {
        resolution: payload.resolution,
        attemptId: payload.attemptId,
        expectedAttemptRevision: payload.expectedAttemptRevision,
        expectedAttemptStatus: payload.expectedAttemptStatus,
        requestedActionDigest: payload.requestedActionDigest,
        frozenContextHash: payload.frozenContextHash,
        // Build 247: the explicit "Always allow reading this folder (90 days)" choice; Core honours it only on folder-read cards.
        ...(options.rememberFolder && payload.resolution === 'approved' && held?.card.toolName === 'request_search_permission' ? { remember: 'folder_read_90d' as const } : {}),
      });
      this.recordEvidence({
        type: 'approval-resolved',
        approvalId: payload.approvalId,
        resolution: payload.resolution,
        resumedAttemptId: resolved.resumedAttemptId,
      });
      if (payload.resolution === 'approved' && held
        && (!this.approvedApproval || held.card.toolName === 'authorize_mission')) this.approvedApproval = held.card;
      if (payload.resolution === 'approved' && resolved.resumedAttemptId && this.active) {
        this.active.attemptId = resolved.resumedAttemptId;
        this.active.terminal = false;
      }
      this.emit({
        kind: 'status',
        at: nowIso(),
        attemptId: this.active?.attemptId,
        requestId: this.active?.requestId,
        summary: `Core approval ${payload.resolution}${resolved.resumedAttemptId ? `; resumed ${resolved.resumedAttemptId}` : ''}`,
      });
      if (payload.resolution === 'rejected' && this.active && !this.active.terminal) {
        // A rejection refuses one action; it does not end the attempt. Pi's in-loop approvals (run_checks, printing,
        // connectors) keep running, tell the model "not done", and write the reply. Ending the turn here showed a false
        // "cancelled", dropped that reply, and let the next message start while this attempt was still live — so the
        // next turn saw the declined request unanswered and proposed it again. Core's own terminal event finishes the
        // turn; finish here only if Core has already settled the attempt.
        const attemptId = this.active.attemptId;
        const current = await this.client?.getAttempt(attemptId).catch(() => undefined);
        if (current && ['completed', 'failed', 'cancelled'].includes(current.status) && this.active?.attemptId === attemptId && !this.active.terminal) {
          await this.finishTurn(current.status === 'completed' ? 'completed' : current.status === 'failed' ? 'failed' : 'cancelled', current.status === 'failed' ? 'Action rejected by user' : undefined);
        }
      }
    } catch (err) {
      this.pending = held;
      throw err;
    }
  }

  /**
   * Gracefully shuts down active turns, disconnects clients, and sends an
   * authenticated shutdown request to the child Core process, waiting for it
   * to terminate cleanly so installed binaries and file handles are released.
   */
  async shutdown(options?: { timeoutMs?: number; intent?: CoreShutdownIntent }): Promise<void> {
    // Core's own shutdown gives work in flight up to 30 s, settles what is left (5 s to unwind), then closes: wait longer.
    const timeoutMs = options?.timeoutMs ?? CORE_SHUTDOWN_WAIT_MS;

    // 1. Build 236 (decision 6): the active attempt is NOT cancelled here. A cancellation is the user's Stop; a shutdown
    //    is not. Core's shutdown settles it as "Interrupted:" (its open tool calls unknown), which can be resumed.
    if (this.active?.attemptId) this.options.log?.(`Active attempt ${this.active.attemptId} is left to Core's shutdown (settled as interrupted, resumable)`);

    // 2. Authenticated shutdown of THIS profile's Core. core.json and
    //    core.token are plain files: a copied profile carries both, and
    //    "the record points there and the token works" would stop the ORIGINAL
    //    profile's Core (Build 160 rehearsal incident). Only a Core that
    //    proves it serves this data directory is asked to stop.
    const ownership = await probeOwnedCore({ dataDir: this.dataDir, token: this.token, timeoutMs: 2_000 });
    if (ownership.state === 'foreign') {
      this.options.log?.(
        `core.json names Core ${ownership.info.instanceId} on port ${ownership.record.port}, which serves another profile; leaving it running`,
      );
      discardForeignDiscoveryRecord(this.dataDir, ownership.record);
    } else if (ownership.state === 'unauthenticated') {
      this.options.log?.(
        `The Core on port ${ownership.record.port} rejected this profile's token; it cannot be proven to be ours, so it is left running`,
      );
    } else if (ownership.state !== 'absent') {
      const coreRecord = ownership.record;
      if (ownership.state === 'owned') {
        try {
          const answered = noteCoreShutdownRequest(coreRecord.pid, ownership.info.instanceId);
          this.options.log?.(
            `Requesting authenticated Core shutdown at port ${coreRecord.port} (instance=${ownership.info.instanceId}, intent=${options?.intent ?? 'unknown'})`,
          );
          const res = await fetch(`${ownership.baseUrl}/v1/core/shutdown`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.token}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': `shutdown-desktop-${Date.now()}`,
              'X-Client-Id': this.clientId,
            },
            // Core refuses (409) a shutdown that names another instance or profile.
            body: JSON.stringify(shutdownRequestBody(ownership.info, this.dataDir, options?.intent ?? 'unknown')),
          });
          const accepted = res.ok || res.status === 202;
          answered(accepted);
          if (!accepted) this.options.log?.(`Core refused the shutdown request (HTTP ${res.status})`);
        } catch (err) {
          this.options.log?.(`Core shutdown request error: ${(err as Error).message}`);
        }
      } else {
        this.options.log?.(`Core recorded on port ${coreRecord.port} is not answering; checking whether its process is still running`);
      }

      // Wait for the Core process to exit.
      const pidAlive = (pid: number) => {
        if (!Number.isInteger(pid) || pid <= 0) return false;
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && pidAlive(coreRecord.pid)) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (!pidAlive(coreRecord.pid)) this.options.log?.(`Verified Core process ${coreRecord.pid} has exited`);

      // If still alive after timeout, ask the PortProcessManager for verified owned cleanup.
      // The ownership boundary verifies provenance recorded by THIS profile,
      // creation time and executable path before terminating anything; an
      // unproven target — including one named only by a copied ledger — is
      // refused, so this can never close an unrelated application or another
      // profile's Core.
      if (pidAlive(coreRecord.pid)) {
        try {
          this.options.log?.(`Core process ${coreRecord.pid} did not exit within ${timeoutMs}ms; checking owned service cleanup`);
          const portManager = createPortProcessManager({ dataDir: this.dataDir });
          const stopped = await portManager.stopOwned('karkeDikha-core');
          if (!stopped.stopped) {
            this.options.log?.(`Owned Core cleanup refused or failed: ${stopped.reason ?? 'unknown reason'}`);
          }
        } catch (err) {
          this.options.log?.(`Owned Core cleanup error: ${(err as Error).message}`);
        }
      }

      // A force-stopped Core never runs its exit hook, so its headless Edge
      // would outlive it. Core's own reaper kills only browsers whose launcher
      // Core is dead and whose real browser process still owns its recorded
      // managed profile.
      try {
        const reaped = reapOrphanedBrowsers(this.dataDir);
        if (reaped.reaped > 0) this.options.log?.(`Reaped ${reaped.reaped} browser process(es) left by the stopped Core`);
      } catch (err) {
        this.options.log?.(`Browser reap after Core shutdown failed: ${(err as Error).message}`);
      }
    }

    // 3. Regular cleanup of session timers and client
    this.dispose();
  }

  dispose(): void {
    if (this.queueOfferTimer) {
      clearInterval(this.queueOfferTimer);
      this.queueOfferTimer = null;
    }
    if (this.notificationTimer) {
      clearInterval(this.notificationTimer);
      this.notificationTimer = null;
    }
    if (this.cloudCatalogRetry) {
      clearTimeout(this.cloudCatalogRetry);
      this.cloudCatalogRetry = null;
    }
    if (this.firstStartRetryTimer) {
      clearTimeout(this.firstStartRetryTimer);
      this.firstStartRetryTimer = null;
    }
    this.reminderScheduler?.dispose();
    this.reminderScheduler = null;
    this.timerManager?.dispose();
    // The wake-word worker is a child process: it stops with the session, not only when the wake word is turned off.
    // Audio still queued after this must not start a new one, and an engine still starting is dropped when it arrives.
    this.wakeEpoch += 1;
    this.wakeEnabled = false;
    this.wakeEngine?.dispose();
    this.wakeEngine = null;
    void this.pocketTts?.dispose();
    void this.kokoroTts?.stop();
    this.kokoroTts = null;
    this.pocketTts = null;
    this.client?.dispose();
    this.client = undefined;
  }

  private notificationTimer: NodeJS.Timeout | null = null;
  private notificationDrainRunning = false;

  /**
   * Registers this host's notification channel with Core and delivers whatever is waiting in the outbox. Runs at start
   * (so anything queued while the app was closed is shown now), on every new outbox row, and on a short heartbeat that
   * also keeps the channel registration fresh. Each row is reported back as delivered or failed, never assumed.
   */
  private startNotificationDelivery(): void {
    if (!this.options.deliverNotification) return;
    if (this.notificationTimer) clearInterval(this.notificationTimer);
    void this.drainNotifications();
    this.notificationTimer = setInterval(() => void this.drainNotifications(), 30_000);
  }

  /** What the phone server needs to carry the chat's questions to the app on the phone. */
  async reportPhones(phones: Array<{ id: string; name: string; can: string[] }>): Promise<void> { await this.client?.reportPhones(phones); }
  async takePhoneAsks(waitMs: number): Promise<Array<{ id: string; phone: string; what: string; args: Record<string, unknown> }>> { if (!this.client) throw new Error('Core is not connected'); return this.client.takePhoneAsks(waitMs); }
  async answerPhoneAsk(answer: { id: string; phone: string; ok: boolean; result?: unknown; error?: string }): Promise<boolean> { return (await this.client?.answerPhoneAsk(answer)) ?? false; }

  async drainNotifications(): Promise<{ delivered: number; failed: number }> {
    const result = { delivered: 0, failed: 0 };
    const deliver = this.options.deliverNotification;
    if (!deliver || this.notificationDrainRunning || !this.client) return result;
    this.notificationDrainRunning = true;
    try {
      const channel = this.options.notificationChannel?.() ?? { supported: true, detail: 'Windows desktop notification' };
      await this.client.registerNotificationChannel({ channel: 'desktop', supported: channel.supported, detail: channel.detail });
      const { deliverable } = await this.client.getNotifications();
      for (const item of deliverable) {
        if (shouldSkipToast(item.kind, this.options.windowAttended?.() === true)) {
          await this.client.reportNotificationDelivery(item.id, { status: 'skipped', via: 'window_focused', error: 'the Pandesh window was in front, so the approval card was already on screen' });
          this.options.log?.(`notification ${item.id} (${item.kind}) skipped: window in front`);
          continue;
        }
        try { this.options.alertPhones?.({ id: item.id, title: item.title, body: item.body, createdAt: item.createdAt, asks: item.kind === 'approval_needed' }); } catch { /* the notice on this PC comes in any case */ }
        let report: { ok: boolean; via: string; error?: string };
        try {
          report = channel.supported ? await deliver({ id: item.id, kind: item.kind, title: item.title, body: item.body }) : { ok: false, via: 'none', error: 'desktop notifications are not supported on this system' };
        } catch (err) {
          report = { ok: false, via: 'desktop', error: (err as Error).message };
        }
        await this.client.reportNotificationDelivery(item.id, report.ok ? { status: 'delivered', via: report.via } : { status: 'failed', via: report.via, error: report.error ?? 'delivery failed' });
        if (report.ok) result.delivered += 1; else result.failed += 1;
        this.options.log?.(`notification ${item.id} (${item.kind}) ${report.ok ? 'delivered' : 'failed'} via ${report.via}${report.error ? `: ${report.error}` : ''}`);
      }
    } catch (err) {
      this.options.log?.(`notification drain failed: ${(err as Error).message}`);
    } finally {
      this.notificationDrainRunning = false;
    }
    return result;
  }

  /** Queues one real test notification and delivers it now. Returns the recorded outcome, not an assumption. */
  async sendTestNotification(): Promise<{ queued: boolean; delivered: number; failed: number; capability: Record<string, unknown> }> {
    const client = this.requireClient();
    const queued = await client.enqueueTestNotification();
    const outcome = await this.drainNotifications();
    return { queued: true, ...outcome, capability: queued.capability };
  }

  async refreshEverydayTools(): Promise<EverydayToolsSnapshot> {
    const client = this.requireClient();
    const timezone = hostTimezone();
    const [{ notes }, { reminders, due }, connectorsResult] = await Promise.all([
      client.listEverydayNotes(),
      client.listEverydayReminders('open'),
      // Jarvis Connector Foundation: live Core state for the catalog
      // (requirement #7). A failed fetch falls back to the honest static
      // defaults rather than blocking the whole Everyday Tools refresh.
      client.listConnectors().catch(() => ({ connectors: [] })),
    ]);
    this.setGoogleCoreAccess(connectorsResult.connectors);
    this.everydayTools = {
      timezone,
      alertsWhileClosed: true,
      alertsWhileClosedDetail:
        'Desktop alerts fire while Pandesh is running (window visible or hidden in the tray). Alerts do not fire after Quit, while the computer is asleep, or while the computer is off.',
      catalog: everydayToolCatalog(connectorsResult.connectors),
      notes: notes.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      })),
      reminders: reminders.map(mapReminderView),
      dueReminders: due.map(mapReminderView),
      activeTimers: this.timerManager ? this.timerManager.listActiveTimers() : [],
    };
    this.reminderScheduler?.sync(
      this.everydayTools.reminders
        .filter((r) => r.status === 'scheduled')
        .map((r) => ({
          id: r.id,
          title: r.title,
          body: r.body,
          dueAt: r.dueAt,
          status: r.status,
          notifiedAt: r.notifiedAt,
        })),
    );
    return this.everydayTools;
  }

  /**
   * After sleep/resume or host restart: refresh Core state, surface overdue
   * items in Today, and fire at-most-once alerts only for still-scheduled dues.
   */
  async reconcileRemindersAfterResume(reason: 'startup' | 'resume' = 'resume'): Promise<EverydayToolsSnapshot> {
    const tools = await this.refreshEverydayTools();
    const dueScheduled = tools.reminders.filter((r) => r.status === 'scheduled' && r.overdue);
    for (const reminder of dueScheduled) {
      // Scheduler sync already arms delay=0 timers; force an immediate pass by
      // re-syncing. Duplicate delivery is prevented by mark-before-notify.
      this.options.log?.(`reconcile overdue reminder (${reason}): ${reminder.id}`);
    }
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Reminders reconciled after ${reason}: ${tools.dueReminders.length} due`,
      eventType: 'everyday_reminders_reconciled',
    });
    return tools;
  }

  openReminderFromNotification(reminderId: string): void {
    this.options.onReminderNotificationClick?.(reminderId);
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Open reminder ${reminderId}`,
      eventType: 'everyday_reminder_open',
      text: reminderId,
    });
  }

  async refreshCommandQueue(): Promise<CommandQueueSnapshot> {
    const client = this.requireClient();
    const snap = await client.getCommandQueue();
    this.commandQueue = {
      active: snap.active ? mapCommandView(snap.active) : null,
      confirming: snap.confirming ? mapCommandView(snap.confirming) : null,
      waiting: (snap.waiting ?? []).map(mapCommandView),
      recentTerminal: (snap.recentTerminal ?? []).map(mapCommandView),
    };
    const confirming = this.commandQueue.confirming;
    if (confirming?.confirmationToken) {
      const key = `${confirming.id}:${confirming.revision}:${confirming.confirmationToken}`;
      if (key !== this.lastQueueConfirmNotifyKey) {
        this.lastQueueConfirmNotifyKey = key;
        this.emit({
          kind: 'status',
          at: nowIso(),
          summary: `Command awaiting confirmation: ${confirming.title}`,
          eventType: 'command_queue_confirm',
          text: confirming.id,
        });
        if (this.options.notifyQueueConfirm) {
          await this.options.notifyQueueConfirm({
            id: confirming.id,
            title: confirming.title,
            instruction: confirming.instruction,
            token: confirming.confirmationToken,
            revision: confirming.revision,
          });
        }
      }
    } else {
      this.lastQueueConfirmNotifyKey = null;
    }
    return this.commandQueue;
  }

  openQueueConfirmFromNotification(commandId: string): void {
    this.options.onQueueConfirmNotificationClick?.(commandId);
    this.emit({
      kind: 'status',
      at: nowIso(),
      summary: `Open queue confirmation ${commandId}`,
      eventType: 'command_queue_open',
      text: commandId,
    });
  }

  private scheduleQueueOffer(): void {
    if (this.queueOfferTimer) return;
    this.queueOfferTimer = setInterval(() => {
      void this.offerNextQueuedCommand().catch((err) => {
        this.options.log?.(`queue offer failed: ${(err as Error).message}`);
      });
    }, 2_500);
    this.queueOfferTimer.unref?.();
  }

  async offerNextQueuedCommand(): Promise<DesktopSnapshot> {
    if (this.executingQueuedCommandId || (this.active && !this.active.terminal)) {
      return this.snapshot();
    }
    await this.requireClient().offerNextCommandConfirmation();
    await this.refreshCommandQueue();
    return this.snapshot();
  }

  async enqueueUserCommand(instruction: string, source: 'text' | 'voice' | 'ui' = 'text'): Promise<DesktopSnapshot> {
    await this.requireClient().enqueueCommand({ instruction, source });
    await this.refreshCommandQueue();
    await this.offerNextQueuedCommand();
    return this.snapshot();
  }

  async confirmQueuedCommandRun(id: string, token: string, revision: number): Promise<DesktopSnapshot> {
    const client = this.requireClient();
    const item = await client.confirmCommandRun(id, token, revision);
    this.executingQueuedCommandId = String(item.id);
    await this.refreshCommandQueue();
    try {
      const instruction = String(item.instruction ?? '');
      const chat = this.queuedChats().get(String(item.id)); if (this.queuedChats().delete(String(item.id))) writeQueuedChats(this.dataDir, this.queuedChats());
      const result = await (chat ? this.submitTask(instruction, undefined, undefined, 'desktop', undefined, chat) : this.submitTask(instruction));
      // Long coding jobs legitimately run for hours; the wait ends when the turn reaches a real terminal outcome.
      const deadline = Date.now() + 6 * 60 * 60_000;
      while (this.active && !this.active.terminal && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (this.active && !this.active.terminal) {
        throw new Error('queued command timed out before terminal outcome');
      }
      if (this.lastTurnOutcome === 'failed' || this.lastTurnOutcome === 'cancelled') {
        throw new Error(`queued command ended as ${this.lastTurnOutcome}`);
      }
      await client.completeCommandQueueItem(String(item.id), {
        outcome: 'executed',
        attemptId: result.attemptId,
        requestId: result.requestId,
      });
    } catch (err) {
      await client.failCommandQueueItem(String(item.id), (err as Error).message).catch(() => undefined);
      throw err;
    } finally {
      this.executingQueuedCommandId = null;
      await this.refreshCommandQueue();
      void this.advanceComposerQueue().catch((err) => this.options.log?.(`queue advance failed: ${(err as Error).message}`));
    }
    return this.snapshot();
  }

  /**
   * After a turn ends: instructions the person typed into the composer while work was running continue in order,
   * but only after a completed or failed turn. After a Stop nothing starts by itself — the next item is only
   * offered for confirmation, like every other queued command.
   */
  async advanceComposerQueue(): Promise<void> {
    if (this.executingQueuedCommandId || (this.active && !this.active.terminal)) return;
    const client = this.requireClient();
    const { item } = await client.offerNextCommandConfirmation();
    await this.refreshCommandQueue();
    if (!item || item.status !== 'confirming' || item.source !== 'text' || this.lastTurnOutcome === 'cancelled') return;
    void this.confirmQueuedCommandRun(String(item.id), String(item.confirmationToken), Number(item.revision))
      .catch((err) => this.options.log?.(`queued instruction failed: ${(err as Error).message}`));
  }

  async skipQueuedCommand(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().skipCommandQueueItem(id);
    await this.refreshCommandQueue();
    await this.offerNextQueuedCommand();
    return this.snapshot();
  }

  async postponeQueuedCommand(id: string, untilIso: string): Promise<DesktopSnapshot> {
    await this.requireClient().postponeCommandQueueItem(id, untilIso);
    await this.refreshCommandQueue();
    await this.offerNextQueuedCommand();
    return this.snapshot();
  }

  async editQueuedCommand(id: string, instruction: string): Promise<DesktopSnapshot> {
    await this.requireClient().editCommandQueueItem(id, { instruction });
    await this.refreshCommandQueue();
    await this.offerNextQueuedCommand();
    return this.snapshot();
  }

  async removeQueuedCommand(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().removeCommandQueueItem(id);
    await this.refreshCommandQueue();
    await this.offerNextQueuedCommand();
    return this.snapshot();
  }

  async reorderQueuedCommand(id: string, ordinal: number): Promise<DesktopSnapshot> {
    await this.requireClient().reorderCommandQueueItem(id, ordinal);
    await this.refreshCommandQueue();
    return this.snapshot();
  }

  async createNote(input: { title?: string; body: string }): Promise<DesktopSnapshot> {
    await this.requireClient().createEverydayNote(input);
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  async updateNote(id: string, input: { title?: string; body?: string }): Promise<DesktopSnapshot> {
    await this.requireClient().updateEverydayNote(id, input);
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  async deleteNote(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().deleteEverydayNote(id);
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  async createReminder(input: { title: string; body?: string; dueAt: string; timezone?: string }): Promise<DesktopSnapshot> {
    await this.requireClient().createEverydayReminder({
      ...input,
      timezone: input.timezone ?? hostTimezone(),
    });
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  async completeReminder(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().completeEverydayReminder(id);
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  async cancelReminder(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().cancelEverydayReminder(id);
    await this.refreshEverydayTools();
    return this.snapshot();
  }

  // --- Jarvis Conversations rail (Checkpoint 1) ---
  // Reuses Core's existing conversation ledger end to end: no second
  // Desktop database, no renderer-owned transcript. `selectedConversationId`
  // is the only Desktop-side state, and it is just a pointer persisted to
  // `selected-conversation.json` (see desktopConversationSelection.ts).

  async listConversations(includeArchived = false): Promise<ConversationRailEntryView[]> {
    const { conversations } = await this.requireClient().listConversations({ includeArchived });
    return conversations.map((entry) => ({
      id: entry.id,
      title: entry.title,
      preview: entry.preview,
      state: entry.state,
      repositoryName: entry.repositoryName,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      archivedAt: entry.archivedAt,
      pinnedAt: entry.pinnedAt,
    }));
  }

  async openConversation(conversationId: string, select = true): Promise<ConversationOpenResult> {
    const client = this.requireClient();
    const [conversation, messagesResult, exportedResult] = await Promise.all([
      client.getConversation(conversationId),
      client.listMessages(conversationId, { limit: 2000 }),
      client.exportConversation(conversationId, 'json'),
    ]);
    // A passive transcript refresh (select=false) only reads: it must never
    // re-select a conversation the person has already navigated away from.
    if (select) {
      this.discardPendingPermission('another conversation was opened');
      this.selectedConversationId = conversationId;
      writeSelectedConversation(this.dataDir, conversationId);
      // A different conversation's restored (never-resolved) media approval
      // must not follow the user into this one.
      if (this.pendingImageApproval && this.pendingImageApproval.correlationId !== conversationId) {
        this.pendingImageApproval = null;
        this.activeImageAttemptId = null;
      }
      if (this.pending && this.active?.conversationId && this.active.conversationId !== conversationId) {
        this.pending = undefined;
      }
      await this.restorePendingApproval(conversationId);
      await this.restorePendingMediaApproval(conversationId);
    }
    const rail = (await this.listConversations(true)).find((entry) => entry.id === conversationId) ?? {
      id: conversation.id,
      title: conversation.title,
      preview: null,
      state: 'active' as const,
      repositoryName: null,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      archivedAt: conversation.archivedAt,
      pinnedAt: conversation.pinnedAt,
    };
    const exported = exportedResult.format === 'json' ? exportedResult.content : null;
    if (!exported) throw new Error('Core returned an invalid conversation export');
    // Attachment chips are a nicety: an older Core (or a hiccup) must never stop a conversation from opening.
    const attachmentsByMessage = await Promise.resolve()
      .then(() => client.listConversationMessageAttachments(conversationId))
      .then((r) => r.byMessage)
      .catch(() => ({} as Record<string, never[]>));
    const workingState = this.folder
      ? await client.getConversationWorkingState(conversationId, conversationWorkspaceIdentity(this.folder))
      : null;
    return {
      conversation: rail,
      // Defense-in-depth only: production code never persists 'system'/'tool'
      // roles into conversation_messages (see core/domain/submission.ts,
      // core/runtime/executor.ts) — model/tool events live in the separate
      // event stream, never in this durable transcript.
      messages: messagesResult.messages
        .filter((message) => message.role === 'user' || message.role === 'assistant' || message.role === 'system')
        .map((message) => ({
          id: message.id,
          role: message.role as 'user' | 'assistant' | 'system',
          content: message.content,
          createdAt: message.createdAt,
          model: message.model ?? null,
          provider: message.provider ?? null,
          diagnostics: (message.diagnostics as any) ?? null,
          ...(message.choices?.length ? { choices: message.choices } : {}),
          attachments: ((attachmentsByMessage as Record<string, Array<{ id: string; originalName: string; kind: string; byteSize: number; deletedAt: string | null }>>)[message.id] ?? [])
            .filter((a) => !a.deletedAt)
            .map((a) => ({ id: a.id, name: a.originalName, kind: a.kind as 'text' | 'image' | 'document' | 'audio', byteSize: a.byteSize })),
        })),
      context: buildConversationContextView({
        exported,
        workingState,
        repositoryName: rail.repositoryName,
        workspaceSelected: Boolean(this.folder),
      }),
    };
  }

  async exportConversationMarkdown(conversationId: string): Promise<{ title: string; content: string }> {
    const client = this.requireClient();
    const [conversation, exported] = await Promise.all([
      client.getConversation(conversationId),
      client.exportConversation(conversationId, 'markdown'),
    ]);
    if (exported.format !== 'markdown') throw new Error('Core returned an invalid conversation export');
    return { title: conversation.title?.trim() || 'Pandesh conversation', content: exported.content };
  }

  // --- Chat permission mode (Ask / Auto / Plan Only). Core stores and enforces it; the host only relays the choice. ---
  private permission: DesktopPermissionState = { conversationId: null, mode: 'ask', authorizations: [], categories: {}, pending: false };
  /**
   * A mode chosen before the conversation exists; applied right after the next chat submit creates it, before Core
   * freezes the turn. It is bound to the workspace selected when the user chose it: if the folder differs by then it is
   * not applied, and any other way of leaving the blank conversation discards it, so nothing inherits it silently.
   */
  private pendingPermission: { mode: DesktopPermissionMode; grant?: DesktopPermissionGrant; workspaceRoot: string | null } | null = null;

  private discardPendingPermission(why: string): void {
    if (!this.pendingPermission) return;
    const mode = this.pendingPermission.mode;
    this.pendingPermission = null;
    this.permission = { ...this.permission, mode: 'ask', pending: false, pendingWorkspaceRoot: null };
    this.emit({ kind: 'status', at: nowIso(), summary: `The ${mode} mode you chose was not applied (${why}); choose it again for this conversation` });
  }

  /** Applies the parked mode to the conversation the chat submit just created, if it still matches what was chosen. */
  private async applyPendingPermission(conversationId: string): Promise<void> {
    const pending = this.pendingPermission;
    if (!pending) return;
    this.pendingPermission = null;
    if (pending.grant && !sameFolder(pending.workspaceRoot, this.folder)) {
      this.emit({ kind: 'status', at: nowIso(), summary: `Auto was not applied: you chose it for ${pending.workspaceRoot ?? 'no workspace'}, but the workspace is now ${this.folder ?? 'none'}. This conversation stays in Ask.` });
      return;
    }
    await this.applyPermission(conversationId, pending.mode, pending.grant, pending.workspaceRoot);
  }

  /**
   * Bounded retry bookkeeping for permission lookups, per conversation ('' = no conversation yet). A failed lookup, or one
   * that brought no category catalogue, waits 4 s before the next try, and a minute from the third failure on: a broken
   * Core is never polled in a loop, and the next time the app reads its state after that wait it tries again.
   */
  private permissionLookupFailures = new Map<string, { count: number; lastAt: number }>();
  private permissionRefresh: Promise<void> | null = null;
  private permissionRefreshQueued: Promise<void> | null = null;
  private notePermissionFailure(key: string): void {
    this.permissionLookupFailures.set(key, { count: (this.permissionLookupFailures.get(key)?.count ?? 0) + 1, lastAt: Date.now() });
  }
  /** The mode the running (or resumed) turn was frozen with, read once from Core's own request record. */
  private activeModeCache: { attemptId: string; mode: DesktopPermissionMode } | null = null;
  private activeModeFetchFor: string | null = null;

  private activeTurnMode(): DesktopPermissionMode | null {
    const active = this.active;
    if (!active || active.terminal) return null;
    if (this.activeModeCache?.attemptId === active.attemptId) return this.activeModeCache.mode;
    if (this.client && this.activeModeFetchFor !== active.attemptId) {
      this.activeModeFetchFor = active.attemptId;
      const client = this.client;
      // Never throws into snapshot(): a missing or failing lookup only leaves the mode unknown.
      void Promise.resolve().then(() => client.getRequest(active.requestId)).then((request) => {
        this.activeModeCache = { attemptId: active.attemptId, mode: frozenModeOf(request as { toolPermissionPolicy?: Record<string, unknown> }) };
        this.emit({ kind: 'status', at: nowIso(), attemptId: active.attemptId, summary: `This task runs in ${this.activeModeCache.mode} mode (fixed when it started)` });
      }).catch(() => undefined);
    }
    return null;
  }

  /**
   * Plan only means nothing is created, changed or run. The host's own shortcuts that act on a message without a Core
   * turn (notes, reminders, the command queue, timers, image generation) would bypass that, so for a Plan only
   * conversation they are skipped and the message goes to Core, which freezes Plan only on the turn and plans instead.
   * The mode is read from Core for the conversation the message goes to, not from the snapshot.
   */
  private async planOnlyForNextMessage(): Promise<boolean> {
    const conversationId = this.selectedConversationId ?? this.voiceConversationId;
    if (!conversationId) return this.pendingPermission?.mode === 'plan';
    try {
      return (await this.requireClient().getConversationPermission(conversationId)).mode === 'plan';
    } catch {
      return this.permission.conversationId === conversationId && this.permission.mode === 'plan';
    }
  }

  /** The permission shown for the selected conversation; a changed selection triggers one refresh from Core. */
  private permissionFor(conversationId: string | null): DesktopPermissionState {
    const snapshot = { ...this.permission, activeTurnMode: this.activeTurnMode() };
    if (!this.client) return snapshot;
    if (this.permissionRefresh) return snapshot;
    const failure = this.permissionLookupFailures.get(conversationId ?? '');
    if (failure && Date.now() - failure.lastAt < (failure.count >= 3 ? 60_000 : 4_000)) return snapshot;
    // Refresh when the conversation changes, or when the category catalogue is still empty — the folder endpoint
    // serves the catalogue even without a conversation, so the Auto panel cannot stick on "not reported yet".
    const conversationChanged = conversationId !== this.permission.conversationId;
    const categoriesEmpty = Object.keys(this.permission.categories ?? {}).length === 0;
    if (conversationChanged || categoriesEmpty) {
      void this.refreshPermission().catch((err) => {
        this.options.log?.(`permission lookup failed for ${conversationId || '(no conversation)'}: ${(err as Error).message}`);
      });
    }
    return snapshot;
  }

  async refreshPermission(): Promise<void> {
    // One read at a time. A request that arrives during a read gets a fresh read after it: skipping it would leave the
    // app showing the old mode after the person changed it.
    if (this.permissionRefresh) {
      this.permissionRefreshQueued ??= this.permissionRefresh.catch(() => undefined).then(() => {
        this.permissionRefreshQueued = null;
        return this.refreshPermission();
      });
      return this.permissionRefreshQueued;
    }
    const target = this.selectedConversationId;
    const key = target ?? '';
    // Another conversation was opened during the read: its answer is not for the one on screen, so that one is read now.
    const movedOn = () => this.selectedConversationId !== target;
    const read = this.readPermission(target);
    this.permissionRefresh = read;
    try {
      await read;
    } catch (err) {
      this.notePermissionFailure(key);
      if (!movedOn()) throw err;
    } finally {
      this.permissionRefresh = null;
    }
    if (movedOn()) return this.refreshPermission();
    if (Object.keys(this.permission.categories ?? {}).length === 0) this.notePermissionFailure(key);
    else this.permissionLookupFailures.delete(key);
    this.emit({ kind: 'status', at: nowIso(), summary: `Permission mode: ${this.permission.mode}` });
  }

  /** Reads and shows the permission of `conversationId`, unless another conversation was opened meanwhile. */
  private async readPermission(conversationId: string | null): Promise<void> {
    // The folder endpoint is conversation-independent and carries the category catalogue, so even a fresh chat
    // without a Core conversation yet can render what Auto may cover.
    const scoped = this.client && typeof this.client.getFolderPermissions === 'function'
      ? await this.client.getFolderPermissions().catch(() => null)
      : null;
    if (this.selectedConversationId !== conversationId) return;
    if (!conversationId || !this.client) {
      this.permission = {
        conversationId: null,
        mode: this.pendingPermission?.mode ?? 'ask',
        authorizations: [],
        categories: scoped?.categories ?? this.permission.categories,
        pending: Boolean(this.pendingPermission),
        pendingWorkspaceRoot: this.pendingPermission?.grant ? this.pendingPermission.workspaceRoot : null,
      };
    } else {
      const state = await this.client.getConversationPermission(conversationId);
      if (this.selectedConversationId !== conversationId) return;
      this.permission = {
        conversationId,
        mode: state.mode,
        authorizations: state.authorizations.filter((a) => a.active).map((a) => ({
          id: a.id, categories: a.categories, workspaceRoot: a.workspaceRoot, expiresAt: a.expiresAt, pinnedScripts: Object.keys(a.pins?.npmScripts ?? {}),
        })),
        categories: state.categories,
        folderGrants: (state.folderGrants ?? []).map((g) => ({ id: g.id, folder: g.folder, expiresAt: g.expiresAt })),
        pending: false,
      };
    }
    // Build 262: Auto folders and "Search this PC" hold in every chat, with or without a conversation.
    if (scoped) {
      this.permission = {
        ...this.permission,
        autoFolders: scoped.autoFolders.filter((g) => g.folder).map((g) => ({ id: g.id, folder: g.folder as string })),
        readPc: scoped.readPc,
        fullAccess: scoped.fullAccess === true,
      };
    }
  }

  /** Build 262: Auto on the current workspace folder (on: a person's choice in the app; Core refuses anyone else). */
  async setFolderAuto(on: boolean): Promise<DesktopSnapshot> {
    if (!this.folder) throw new Error('Choose a folder first.');
    if (on && this.workspaceAccess === 'read') throw new Error('This folder is read-only. Allow writing first, then turn on Auto.');
    await this.requireClient().setFolderAuto(this.folder, on);
    await this.refreshPermission();
    return this.snapshot();
  }

  private folderAutoMigrationDeps(): MigrationDeps {
    const client = this.requireClient();
    return {
      dataDir: this.dataDir,
      isStopped: async () => (await client.getStopState()).active,
      autoFolders: async () => (await client.getFolderPermissions()).autoFolders.flatMap((g) => (g.folder ? [g.folder] : [])),
      refusal: (folder) => folderAutoRefusal(folder),
      turnOn: (folder) => client.setFolderAuto(folder, true),
    };
  }

  /** The folders to list on the one-time "turn on Auto" card, or null when there is nothing to show (see folderAutoMigration.ts). */
  async folderAutoMigrationPlan(): Promise<{ folders: string[] } | null> {
    if (!this.client) return null;
    return planMigration(this.folderAutoMigrationDeps());
  }

  /** The person's answer to that card. "Turn on" uses the same person-verified route as the folder menu, once per folder. */
  async answerFolderAutoMigration(turnOn: boolean): Promise<{ turnedOn: string[]; failed: Array<{ folder: string; error: string }>; snapshot: DesktopSnapshot }> {
    const result = await answerMigration(this.folderAutoMigrationDeps(), turnOn);
    if (result.turnedOn.length > 0) await this.refreshPermission();
    return { ...result, snapshot: this.snapshot() };
  }

  async setReadPc(on: boolean): Promise<DesktopSnapshot> {
    await this.requireClient().setReadPc(on);
    await this.refreshPermission();
    return this.snapshot();
  }

  /** Full Access: ordinary work on this PC without cards, for the person's own messages on a local model, until turned off. */
  async setFullAccess(on: boolean): Promise<DesktopSnapshot> {
    await this.requireClient().setFullAccess(on);
    await this.refreshPermission();
    return this.snapshot();
  }

  /** Sets the mode for the conversation's next turns, and in Auto records the standing authorization the user granted. */
  async setPermissionMode(mode: DesktopPermissionMode, grant?: DesktopPermissionGrant): Promise<DesktopSnapshot> {
    if (mode === 'auto' && (!grant || grant.categories.length === 0)) throw new Error('Auto needs at least one thing you authorize and an expiry.');
    const conversationId = this.selectedConversationId;
    if (!conversationId) {
      this.pendingPermission = { mode, ...(grant ? { grant } : {}), workspaceRoot: this.folder };
    } else {
      await this.applyPermission(conversationId, mode, grant);
    }
    await this.refreshPermission();
    return this.snapshot();
  }

  async revokeAuthorization(id: string): Promise<DesktopSnapshot> {
    await this.requireClient().revokeStandingAuthorization(id, 'revoked by the user in Pandesh');
    await this.refreshPermission();
    return this.snapshot();
  }

  /** `workspaceRoot` is the folder selected when the user issued the grant; the grant is bound to it, never to a later one. */
  private async applyPermission(conversationId: string, mode: DesktopPermissionMode, grant?: DesktopPermissionGrant, workspaceRoot: string | null = this.folder): Promise<void> {
    const client = this.requireClient();
    if (!(mode === 'auto' && grant)) {
      await client.setConversationPermissionMode(conversationId, mode);
      return;
    }
    // A grant Core refuses (an unknown category, more than 24 hours) must not leave the conversation switched to Auto.
    const previous = (await client.getConversationPermission(conversationId).catch(() => null))?.mode ?? 'ask';
    await client.setConversationPermissionMode(conversationId, 'auto');
    try {
      await client.grantStandingAuthorization(conversationId, { categories: grant.categories, workspaceRoot, expiresInMinutes: grant.expiresInMinutes, ...(grant.windowTitle ? { windowTitle: grant.windowTitle } : {}) });
    } catch (err) {
      if (previous !== 'auto') await client.setConversationPermissionMode(conversationId, previous).catch(() => undefined);
      throw err;
    }
  }

  /** Clears the selection so the next submit lazily creates a brand-new Core
   * conversation — never inherits the previous objective or context. */
  async newConversation(): Promise<void> {
    this.discardPendingPermission('a new conversation was started');
    this.voiceConversationId = null;
    this.selectedConversationId = null;
    this.lastWeatherLocation = null;
    this.awaitingWeatherLocation = false;
    clearSelectedConversation(this.dataDir);
  }

  async renameConversation(conversationId: string, title: string): Promise<ConversationRailEntryView[]> {
    await this.requireClient().renameConversation(conversationId, title);
    return this.listConversations();
  }

  async pinConversation(conversationId: string): Promise<ConversationRailEntryView[]> {
    await this.requireClient().pinConversation(conversationId);
    return this.listConversations();
  }

  async unpinConversation(conversationId: string): Promise<ConversationRailEntryView[]> {
    await this.requireClient().unpinConversation(conversationId);
    return this.listConversations();
  }

  async archiveConversation(conversationId: string): Promise<ConversationRailEntryView[]> {
    await this.requireClient().archiveConversation(conversationId);
    return this.listConversations(true);
  }

  async unarchiveConversation(conversationId: string): Promise<ConversationRailEntryView[]> {
    await this.requireClient().unarchiveConversation(conversationId);
    return this.listConversations(true);
  }

  async searchConversations(query: string): Promise<ConversationSearchResultView[]> {
    const { results } = await this.requireClient().searchConversations(query);
    return results.map(({ branch: _branch, ...rest }) => rest);
  }

  private projectArtifact(record: import('../../../../core/shared/wireTypes').ArtifactRecord): DesktopArtifactView {
    return {
      id: record.id, conversationId: record.conversationId, kind: record.kind,
      title: record.title, mimeType: record.mimeType, fileName: path.basename(record.absolutePath),
      byteSize: record.byteSize, source: record.source, createdAt: record.createdAt,
      availability: record.availability,
    };
  }

  async getDevStories(): Promise<Awaited<ReturnType<CoreClient['getDevStories']>>> {
    return this.requireClient().getDevStories();
  }

  async decideDevStoryPermission(storyId: string, pendingId: string, allow: boolean, via: 'window' | 'phone' = 'window'): Promise<{ ok: boolean }> {
    return this.requireClient().decideDevStoryPermission(storyId, pendingId, allow, via);
  }

  async stopAllDevStories(): Promise<Awaited<ReturnType<CoreClient['stopAllDevStories']>>> {
    return this.requireClient().stopAllDevStories();
  }

  /** Stop-all (B-06): Core's persisted state, read as is. */
  async getStopState(): Promise<StopState> {
    return this.requireClient().getStopState();
  }

  /**
   * Stop everything: Core's SAFE_MODE (halts consequential dispatch, cancels running attempts, kills tracked children, pauses
   * every timed loop until resumed), then the turn this window is showing and the development workers. The Core call comes
   * first and is the only step that must succeed; the rest are best effort, each already covered by Core's cancellation.
   */
  async stopEverything(): Promise<StopState> {
    const client = this.requireClient();
    // Retried while Core does not answer (a stall, a reset); an answer, even a refusal, is final. A plain failure if it never does.
    await callUntilCoreAnswers(() => client.stopEverything(), {
      what: 'Stop everything',
      onRetry: (attempt, error) => this.emit({ kind: 'status', at: nowIso(), summary: `Stop everything: Core did not answer (${error instanceof Error ? error.message : String(error)}); trying again (${attempt})`, eventType: 'stop_everything_retry' }),
    });
    try { if (this.active && !this.active.terminal) await this.cancel(); } catch { /* Core already cancelled it */ }
    try { await client.stopAllDevStories(); } catch { /* the development workers are optional */ }
    return client.getStopState();
  }

  /**
   * The user's global hotkeys. Stop reuses the chat Stop path (cancel() -> Core cancel route -> the call's AbortSignal) and
   * first tells Core's operator control, which ends a running operate_* / desktop_act call at its step and releases held
   * modifier keys. It stops only Pandesh's own work. Pause/Resume change Core's pause state.
   */
  async operatorControl(op: 'stop' | 'pause' | 'resume'): Promise<{ paused: boolean }> {
    const client = this.requireClient();
    const state = await client.operatorControl(op);
    if (op === 'stop') { try { if (this.active && !this.active.terminal) await this.cancel(); } catch { /* nothing running, or Core already cancelled it */ } }
    return { paused: state.paused };
  }

  async resumeEverything(): Promise<StopState> {
    const client = this.requireClient();
    await client.resumeEverything();
    return client.getStopState();
  }

  async approveDevStoryReview(storyId: string): Promise<{ ok: boolean }> {
    return this.requireClient().approveDevStoryReview(storyId);
  }

  async verifyExistingDevStory(storyId: string): Promise<{ outcome: string; status: string; commit: string | null; reason: string | null }> {
    return this.requireClient().verifyExistingDevStory(storyId);
  }

  async retryDevStory(storyId: string): Promise<{ ok: boolean }> {
    return this.requireClient().retryDevStory(storyId);
  }

  async getDevStory(storyId: string): Promise<Awaited<ReturnType<CoreClient['getDevStory']>>> {
    return this.requireClient().getDevStory(storyId);
  }

  async confirmDeviceVerification(storyId: string, ok: boolean, note?: string): Promise<{ ok: boolean }> {
    return this.requireClient().confirmDeviceVerification(storyId, ok, note);
  }

  // ------------------------------------------------------------------ Workshop (core/shared/workshop)

  async listWorkshops(conversationId: string | null, scope?: 'recent'): Promise<DesktopWorkshopSummary[]> {
    const result = await this.durableReadClient().listWorkshops(scope === 'recent' ? { scope } : { conversationId });
    return result.workshops;
  }

  /** One version's content, from the hash-verified file Core recorded, validated again before the window sees it. */
  async loadWorkshopVersion(artifactId: string): Promise<DesktopWorkshopContent> {
    const { record, bytes } = await this.verifiedArtifact(artifactId);
    const meta = workshopMetaOf(record);
    if (!meta) throw new Error('This file is not part of a workshop');
    if (meta.type === '3d') {
      const parsed = parseSceneFile(bytes.toString('utf8'));
      if (!parsed.ok) throw new Error(`The scene could not be read: ${parsed.errors.join('; ')}`);
      return { type: '3d', artifactId: record.id, scene: parsed.value };
    }
    if (meta.type === 'image') {
      if (record.byteSize > 24 * 1024 * 1024) throw new Error('Image is too large for an in-app preview');
      return { type: 'image', artifactId: record.id, dataUrl: `data:${record.mimeType};base64,${bytes.toString('base64')}` };
    }
    if (meta.type === 'video') {
      const recipe = parseVideoRecipe(meta.recipe);
      return { type: 'video', artifactId: record.id, fileUrl: pathToFileURL(record.absolutePath).toString(), recipe: recipe.ok ? recipe.value : null };
    }
    if (meta.type === 'design') return { type: 'design', artifactId: record.id, html: bytes.toString('utf8') };
    const simulation = parseSimulationFile(bytes.toString('utf8'));
    if (!simulation.ok) throw new Error(`The simulation could not be read: ${simulation.errors.join('; ')}`);
    return { type: 'simulation', artifactId: record.id, spec: simulation.value };
  }

  /** Tells Core what the Workshop shows in this conversation, so "it" in chat means the thing on screen. */
  async focusWorkshop(conversationId: string, workshopId: string | null, artifactId: string | null, open: boolean): Promise<{ recorded: boolean }> {
    if (!/^conv_[\w-]+$/.test(conversationId)) return { recorded: false };
    await this.requireClient().focusWorkshop(conversationId, { workshopId, artifactId, open });
    return { recorded: true };
  }

  async confirmWorkshopCommand(commandId: string, ok: boolean, detail?: string, state?: Record<string, unknown>): Promise<{ recorded: boolean }> {
    if (!/^wscmd_[\w-]+$/.test(commandId)) throw new Error('unknown workshop command');
    return this.requireClient().confirmWorkshopCommand(commandId, { ok, ...(detail ? { detail } : {}), ...(state ? { state } : {}) });
  }

  /** An edit made with the Workshop's own controls: Core applies it to the current version and keeps both. */
  async saveWorkshopEdit(workshopId: string, parentArtifactId: string, conversationId: string | null, change: unknown): Promise<{ artifactId: string }> {
    // 3D: a list of component edits. Simulation: { set } and/or { adjust } parameter changes.
    const payload = Array.isArray(change)
      ? { edits: change }
      : change && typeof change === 'object'
        ? { set: (change as { set?: Record<string, unknown> }).set, adjust: (change as { adjust?: Record<string, unknown> }).adjust }
        : { edits: [] };
    const result = await this.requireClient().saveWorkshopVersion(workshopId, { conversationId, parentArtifactId, ...payload });
    return { artifactId: result.artifact.id };
  }

  /** A GLB the window built with Babylon.js: staged here, verified and kept by Core, staging removed either way. */
  async exportWorkshopGlb(workshopId: string, sourceArtifactId: string, conversationId: string | null, bytes: Uint8Array, expectedNodes: string[]): Promise<{ verified: boolean; artifactId: string | null; checks: string[]; byteSize: number }> {
    if (bytes.byteLength < 20 || bytes.byteLength > 64 * 1024 * 1024) throw new Error('the export is empty or larger than 64 MB');
    const dir = path.join(this.dataDir, 'workshop-staging');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.glb`);
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    try {
      const result = await this.requireClient().exportWorkshop(workshopId, { conversationId, sourceArtifactId, format: 'glb', stagedPath: file, expectedNodes: expectedNodes.slice(0, 64), engine: 'Babylon.js 9.32.1 glTF serializer' });
      return { verified: result.verified, artifactId: result.artifact?.id ?? null, checks: result.checks ?? [], byteSize: bytes.byteLength };
    } finally {
      try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
    }
  }

  /**
   * The picture a 3D scene page rendered of itself inside the sandboxed preview, saved so Core can have it looked at by a
   * vision model on this PC. It is a check, not a result: it is not registered as an artifact and is replaced per view.
   */
  async saveSceneShot(artifactId: string, dataUrl: string, view: string | null): Promise<{ path: string; bytes: number }> {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(artifactId)) throw new Error('not an artifact id');
    const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) throw new Error('the picture must be a JPEG or PNG data URL');
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.byteLength < 200 || bytes.byteLength > 8 * 1024 * 1024) throw new Error('the picture is empty or larger than 8 MB');
    const dir = path.join(this.dataDir, 'workshop-shots');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${artifactId}-${(view ?? 'view').replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'view'}.${match[1] === 'png' ? 'png' : 'jpg'}`;
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return { path: file, bytes: bytes.byteLength };
  }

  async listArtifacts(conversationId?: string): Promise<DesktopArtifactView[]> {
    const result = await this.durableReadClient().listArtifacts(conversationId);
    // A page screenshot is a preview of work in the workspace, not a result.
    return result.artifacts
      .filter((record) => record.source !== BROWSER_SCREENSHOT_SOURCE)
      .map((record) => this.projectArtifact(record));
  }

  private async verifiedArtifact(id: string): Promise<{ record: import('../../../../core/shared/wireTypes').ArtifactRecord; bytes: Buffer }> {
    const record = await this.durableReadClient().getArtifact(id);
    if (record.availability !== 'ready') throw new Error(`Artifact is ${record.availability}`);
    const bytes = fs.readFileSync(record.absolutePath);
    if (bytes.length !== record.byteSize || crypto.createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
      throw new Error('Artifact changed after Core recorded it');
    }
    return { record, bytes };
  }

  async loadArtifactPreview(id: string): Promise<DesktopArtifactPreview> {
    const { record, bytes } = await this.verifiedArtifact(id);
    if (record.kind === 'video' && record.mimeType.startsWith('video/')) {
      return { artifact: this.projectArtifact(record), dataUrl: '', fileUrl: pathToFileURL(record.absolutePath).toString() };
    }
    if (record.kind !== 'image' || !record.mimeType.startsWith('image/')) throw new Error('Preview is available for images and videos only');
    if (record.byteSize > 12 * 1024 * 1024) throw new Error('Image is too large for an in-app preview');
    return { artifact: this.projectArtifact(record), dataUrl: `data:${record.mimeType};base64,${bytes.toString('base64')}` };
  }

  /**
   * A document the person attached: Core's real extraction (or its honest
   * failure) becomes a workspace activity, and a private copy is kept so the
   * original can be opened in its own app later.
   */
  private recordDocumentActivity(
    conversationId: string,
    item: { name: string; filePath: string },
    uploaded: import('../../../../core/shared/wireTypes').AttachmentRecord,
  ): void {
    const id = `doc-${uploaded.id}`;
    try {
      const ext = path.extname(item.name).toLowerCase();
      const dir = path.join(this.dataDir, 'workspace-activity', 'documents');
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(item.filePath, path.join(dir, `${id}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin'}`));
    } catch (err) {
      this.options.log?.(`document copy for the workspace failed: ${(err as Error).message}`);
    }
    const extraction = uploaded.extraction;
    const text = extraction?.sections.map((section) => section.text).join('\n').trim() ?? '';
    const pages = extraction?.pageCount ? `${extraction.pageCount} page${extraction.pageCount === 1 ? '' : 's'}` : '';
    this.workspaceActivity.begin({ id, conversationId, taskId: null, capability: 'attach_document', title: `Opened ${item.name}`, kind: 'document' });
    this.workspaceActivity.settle(id, text ? 'completed' : 'failed', {
      preview: { kind: 'document', title: item.name, ...(text ? { excerpt: text } : {}) },
      detail: text
        ? [pages, `${text.length.toLocaleString('en-US')} characters extracted locally`].filter(Boolean).join(' · ')
        : `No text could be extracted (${uploaded.localProcessingCapability}).`,
    });
  }

  /** Activities for the conversations the window can show: the selected one and the running one. */
  private workspaceActivitiesForView(): DesktopWorkspaceActivity[] {
    const ids = [...new Set([this.selectedConversationId, this.active?.conversationId].filter((id): id is string => Boolean(id)))];
    return ids.flatMap((id) => this.workspaceActivity.list(id));
  }

  /** The private copy of a document the person attached, for opening it in its own app. */
  activityDocumentPath(activityId: string): string {
    if (!/^doc-[\w-]{1,80}$/.test(activityId)) throw new Error('Unknown document');
    const dir = path.join(this.dataDir, 'workspace-activity', 'documents');
    const name = fs.existsSync(dir) ? fs.readdirSync(dir).find((entry) => entry.startsWith(`${activityId}.`)) : undefined;
    if (!name) throw new Error('The original document is no longer available');
    const file = path.join(dir, name);
    if (path.relative(dir, file).startsWith('..')) throw new Error('Unknown document');
    return file;
  }

  async artifactPath(id: string): Promise<string> {
    return (await this.verifiedArtifact(id)).record.absolutePath;
  }

  async getArtifactContent(id: string): Promise<{ kind: string; mimeType: string; bytes: Buffer; title: string }> {
    const { record, bytes } = await this.verifiedArtifact(id);
    return { kind: record.kind, mimeType: record.mimeType, bytes, title: record.title };
  }

  async saveArtifactCopy(id: string, destinationPath: string): Promise<void> {
    const { bytes } = await this.verifiedArtifact(id);
    fs.writeFileSync(destinationPath, bytes);
  }

  /** Deep-link into the standalone Studio app with this artifact's prompt
   * prefilled. Reuses Studio's own generation UI/gallery rather than
   * duplicating it in Jarvis. */
  async imageStudioAppUrlForPrompt(id: string): Promise<string> {
    const { record } = await this.verifiedArtifact(id);
    const url = new URL(IMAGE_STUDIO_APP_URL);
    const prompt = typeof record.metadata.prompt === 'string' ? record.metadata.prompt : record.title;
    if (prompt) url.searchParams.set('prompt', prompt);
    return url.toString();
  }

  /** Deep-link into Studio with this artifact preselected as its image-to-image
   * reference. The file already lives in Studio's own output/gallery folder
   * (Core reads generated images from there), so no upload is needed. */
  async imageStudioAppUrlForReference(id: string): Promise<string> {
    const { record } = await this.verifiedArtifact(id);
    const url = new URL(IMAGE_STUDIO_APP_URL);
    url.searchParams.set('ref', path.basename(record.absolutePath));
    return url.toString();
  }

  async probeImageStudio(): Promise<DesktopImageStudioStatus> {
    return { ...(await (this.options.probeImageStudio?.() ?? probeImageStudioServices())) };
  }

  /** Reuses the currently-selected/voice conversation, or lazily creates one
   * titled for this capability call — shared by any directly-dispatched
   * (non-attempt-loop) capability that needs a conversation to attach its
   * approval/result to, not just images. */
  private async ensureCapabilityConversation(title: string): Promise<string> {
    let conversationId = this.selectedConversationId ?? this.voiceConversationId;
    if (!conversationId) {
      const conversation = await this.requireClient().createConversation({
        mode: 'baat_kar',
        title: title.slice(0, 70),
      });
      conversationId = conversation.id;
      this.discardPendingPermission('this conversation was started outside the chat composer');
      this.voiceConversationId = conversationId;
      this.selectedConversationId = conversationId;
      writeSelectedConversation(this.dataDir, conversationId);
    }
    return conversationId;
  }

  /** True when the current active turn is the chat image request that is
   * waiting on this image approval (its id is a host-side image_att_* id,
   * not the Core attempt id), so finishing the approval finishes the turn. */
  private isImageTurnFor(coreAttemptId: string): boolean {
    if (!this.active || this.active.terminal) return false;
    return this.active.attemptId === coreAttemptId || this.active.attemptId.startsWith('image_att_');
  }

  /** Records a capability turn in the Core conversation so it survives
   * restarts and shows on every client; never fails the capability itself. */
  private async recordConversationMessage(conversationId: string, role: 'user' | 'assistant', content: string): Promise<void> {
    try {
      await this.requireClient().appendMessage(conversationId, { role, content });
    } catch (err) {
      this.options.log?.(`conversation record failed: ${(err as Error).message}`);
    }
  }

  async generateImage(input: Record<string, unknown>, toolName: MediaTool = 'image_generate'): Promise<DesktopImageGenerationResult> {
    const prompt = typeof input.prompt === 'string' ? input.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!prompt) return { outcome: 'failed', reason: 'Enter an image prompt first' };
    const correlationId = await this.ensureCapabilityConversation(`Image: ${prompt}`);
    const arguments_ = { ...input, prompt };
    // With Full Access or an Auto folder a changed copy is made at once, inside this one call: Stop has to know what runs.
    const watching = isPictureEdit(toolName) ? this.watchPictureEdit(correlationId, toolName) : null;
    let result: CapabilityDispatchResult;
    try {
      result = await this.requireClient().dispatchCapability({
        correlationId,
        toolName,
        arguments: arguments_,
        cwd: this.pictureFolder(),
        ...this.readOnlyFolder(),
      });
    } finally { watching?.(); }
    this.activeImageAttemptId = result.outcome === 'approval_required' || !isPictureEdit(toolName) ? result.attemptId : null;
    if (result.outcome === 'approval_required') {
      this.pendingImageApproval = { arguments: arguments_, approval: result.approval, correlationId, toolName };
      this.emit({ kind: 'status', at: nowIso(), summary: 'Image ready for your approval', eventType: 'image_generation_needs_input' });
    }
    return toImageGenerationResult(result);
  }

  private readOnlyFolder(): { readOnlyFolder?: string } { return this.folder && this.workspaceAccess !== 'read_write' ? { readOnlyFolder: this.folder } : {}; }

  /** Until the returned function is called: finds the running picture change in Core, so that Stop reaches it, and says that it runs. */
  private watchPictureEdit(correlationId: string, toolName: MediaTool): () => void {
    let over = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      try {
        const running = (await this.requireClient().listCapabilityActions(correlationId)).actions.find((a) => a.toolName === toolName && a.invocation?.status === 'pending');
        if (over) return;
        if (running) {
          this.activeImageAttemptId = running.attemptId;
          this.emit({ kind: 'status', at: nowIso(), summary: 'Changing the picture on this PC…', eventType: 'image_generation_running' });
          return;
        }
      } catch { /* asked again */ }
      if (!over) { timer = setTimeout(() => { void look(); }, 1000); timer.unref?.(); }
    };
    timer = setTimeout(() => { void look(); }, 700); timer.unref?.();
    return () => { over = true; clearTimeout(timer); };
  }

  /** Where a finished picture may be saved: the open folder, unless Pandesh may only read it. */
  private pictureFolder(): string { return this.folder && this.workspaceAccess === 'read_write' ? this.folder : this.dataDir; }

  async resolveImageApproval(approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopImageGenerationResult> {
    const held = this.pendingImageApproval;
    if (!held || held.approval.id !== approvalId) throw new Error('no matching pending image approval');
    this.pendingImageApproval = null;
    const client = this.requireClient();
    try {
      await client.resolveCapabilityApproval(approvalId, {
        resolution,
        attemptId: held.approval.attemptId,
        expectedAttemptRevision: held.approval.expectedAttemptRevision,
        expectedAttemptStatus: held.approval.expectedAttemptStatus,
        requestedActionDigest: held.approval.requestedActionDigest,
        frozenContextHash: held.approval.frozenContextHash,
      });
    } catch (error) {
      // Re-run M11: the approval could not be recorded (e.g. it had expired). Nothing was generated; end the image turn
      // truthfully instead of leaving the window on "Waiting for your approval" with no card.
      const reason = compactCapabilityFailure(error);
      this.activeImageAttemptId = null;
      await this.recordConversationMessage(held.correlationId, 'assistant', `Image not generated: your answer could not be recorded (${reason}). Ask again to retry.`);
      if (this.isImageTurnFor(held.approval.attemptId)) {
        this.active!.terminal = true;
        this.lastTurnOutcome = 'failed';
        this.turnOutcomeKind = 'failed';
        this.drainSubmissionQueue();
      }
      this.emit({ kind: 'status', at: nowIso(), summary: reason, eventType: 'image_generation_failed' });
      return { outcome: 'failed', attemptId: held.approval.attemptId, reason };
    }
    if (resolution === 'rejected') {
      this.activeImageAttemptId = null;
      await this.recordConversationMessage(held.correlationId, 'assistant', 'Image request cancelled — nothing was generated.');
      if (this.isImageTurnFor(held.approval.attemptId)) {
        this.active!.terminal = true;
        this.lastTurnOutcome = 'cancelled';
        this.turnOutcomeKind = null;
        this.emit({ kind: 'result', at: nowIso(), attemptId: this.active!.attemptId, summary: 'Image Generation Studio', text: 'Image request cancelled — nothing was generated.' });
        this.drainSubmissionQueue();
      }
      return { outcome: 'denied', attemptId: held.approval.attemptId, reason: 'rejected by operator' };
    }
    const ensure = this.options.ensureImageStudio
      ?? ((onStatus?: (text: string) => void) => ensureImageStudioServices({}, onStatus));
    const activityId = `host-${held.approval.id}`;
    try {
      const edit = isPictureEdit(held.toolName);
      // A change of a picture needs ComfyUI only, and Core starts that itself.
      if (!edit) await ensure((summary) => this.emit({ kind: 'status', at: nowIso(), summary, eventType: 'image_generation_startup' }));
      // Shown as running only now: after the person approved and the local
      // Studio is up, when the generation is really starting.
      this.workspaceActivity.begin({
        id: activityId,
        conversationId: held.correlationId,
        taskId: held.approval.attemptId,
        capability: held.toolName ?? 'image_generate',
        title: activityTitle(held.toolName ?? 'image_generate', held.arguments),
      });
      this.emit({ kind: 'status', at: nowIso(), summary: held.toolName === 'video_generate' ? 'Generating video locally (a few minutes)…' : edit ? 'Changing the picture on this PC…' : 'Generating image locally…', eventType: 'image_generation_running' });
      const result = await client.dispatchCapability({
        correlationId: held.correlationId,
        toolName: held.toolName ?? 'image_generate',
        arguments: held.arguments,
        cwd: this.pictureFolder(),
        ...this.readOnlyFolder(),
      });
      const view = toImageGenerationResult(result);
      this.workspaceActivity.settle(activityId, view.outcome === 'executed' ? 'completed' : 'failed', view.outcome === 'executed'
        ? {
          preview: (result.outcome === 'executed' ? result.toolInvocation.evidence?.['activity'] : undefined)
            ?? { kind: held.toolName === 'video_generate' ? 'video' : 'image', title: String(held.arguments.prompt ?? ''), artifactIds: view.artifactIds },
        }
        : { detail: 'reason' in view ? view.reason : `Generation ${view.outcome}` });
      const promptText = String(held.arguments.prompt ?? 'image');
      await this.recordConversationMessage(held.correlationId, 'assistant', view.outcome === 'executed'
        ? edit ? [...view.artifactIds.map((id) => `![${promptText.replace(/[[\]]/g, '')}](artifact:${id})`), '', view.message].join('\n') : [held.toolName === 'video_generate' ? 'Here is your video (LTX-Video, generated locally):' : `Here ${view.artifactIds.length > 1 ? `are your ${view.artifactIds.length} images` : 'is your image'} (${String(held.arguments.checkpoint ?? 'local model')}):`, '', ...view.artifactIds.map((id) => `![${promptText.replace(/[[\]]/g, '')}](artifact:${id})`), '', view.message].join('\n')
        : edit && 'reason' in view ? view.reason : `Image generation did not complete: ${'reason' in view ? view.reason : view.outcome}`);
      if (this.isImageTurnFor(held.approval.attemptId)) {
        this.active!.terminal = true;
        this.lastTurnOutcome = view.outcome === 'executed' ? 'completed' : 'failed';
        this.turnOutcomeKind = view.outcome === 'executed' ? 'answered' : 'failed';
        this.drainSubmissionQueue();
      }
      this.emit({
        kind: 'status', at: nowIso(),
        summary: view.outcome === 'executed' ? 'Image generated · shown in the conversation' : `Image generation ${view.outcome}`,
        eventType: view.outcome === 'executed' ? 'image_generation_completed' : 'image_generation_failed',
      });
      return view;
    } catch (error) {
      const reason = compactCapabilityFailure(error);
      this.workspaceActivity.settle(activityId, 'failed', { detail: reason });
      if (this.isImageTurnFor(held.approval.attemptId)) {
        this.active!.terminal = true;
        this.lastTurnOutcome = 'failed';
        this.turnOutcomeKind = 'failed';
        this.drainSubmissionQueue();
      }
      this.emit({ kind: 'status', at: nowIso(), summary: reason, eventType: 'image_generation_failed' });
      return { outcome: 'failed', attemptId: held.approval.attemptId, reason };
    } finally {
      this.activeImageAttemptId = null;
    }
  }

  /**
   * Read-only: does this conversation have an approval waiting? Used by a task capsule's state chip. Unlike
   * openConversation/restorePendingApproval it never touches this.pending, the selection, the active attempt or any event.
   */
  async pendingApprovalFor(conversationId: string | null): Promise<{ pending: boolean; approvalId?: string; toolName?: string; summary?: string }> {
    if (!conversationId) return { pending: false };
    try {
      const snapshot = await this.requireClient().listCapabilityActions(conversationId);
      const selected = selectActionableApproval(snapshot.actions);
      if (!selected) return { pending: false };
      return { pending: true, approvalId: selected.approvalId, toolName: selected.toolName, summary: toDesktopApprovalCard(selected, conversationId).scope };
    } catch {
      return { pending: false };
    }
  }

  /**
   * Rehydrates an actionable capability approval across app reloads, Core
   * restarts, and desktop reconnections. Read-only: never creates an attempt or
   * approval. Reconstructs this.pending so inline and host approval resolution
   * match the durable Core gate without needing a resubmission.
   */
  private async restorePendingApproval(conversationId: string | null): Promise<void> {
    if (!conversationId) return;
    try {
      const client = this.requireClient();
      const snapshot = await client.listCapabilityActions(conversationId);
      const selected = selectActionableApproval(snapshot.actions);
      if (selected) {
        this.pending = {
          card: toDesktopApprovalCard(selected, conversationId),
          envelope: toApprovalEnvelope(selected),
        };
        if (!this.active || this.active.terminal) {
          this.active = {
            attemptId: selected.attemptId,
            requestId: `restored_${selected.approvalId}`,
            conversationId,
            goal: selected.toolName,
            tokenBuffer: '',
            terminal: false,
          };
        }
        this.emit({
          kind: 'approval',
          at: nowIso(),
          attemptId: selected.attemptId,
          requestId: this.active.requestId,
          summary: `Waiting for ${this.pending.card.gate} approval: ${this.pending.card.scope}`,
        });
      } else if (this.active?.terminal && this.pending) {
        this.pending = undefined;
      }
    } catch (err) {
      this.options.log?.(`pending approval restore failed: ${(err as Error).message}`);
    }
  }

  /**
   * Rehydrates an image/video approval that survived a restart from Core's
   * durable state. Read-only: never creates an attempt/approval and never
   * approves anything. Only approvals that are still pending, have no tool
   * invocation yet, and whose anchor attempt is still waiting_for_approval are
   * restored; legacy orphans on terminal attempts stay hidden because Core
   * would reject their resolution. Keeps the original approval identity.
   */
  private async restorePendingMediaApproval(conversationId: string | null): Promise<void> {
    if (!conversationId || this.pendingImageApproval) return;
    if (this.active && !this.active.terminal) return;
    try {
      const snapshot = await this.requireClient().listCapabilityActions(conversationId);
      const entry = snapshot.actions
        .filter((a) => a.actionable && a.status === 'pending'
          && a.expectedAttemptStatus === 'waiting_for_approval'
          && MEDIA_TOOLS.includes(a.toolName))
        .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
        .pop();
      if (!entry) return;
      this.pendingImageApproval = {
        arguments: entry.arguments,
        correlationId: conversationId,
        toolName: entry.toolName as MediaTool,
        approval: {
          id: entry.approvalId,
          attemptId: entry.attemptId,
          kind: entry.kind,
          status: entry.status,
          requestedAt: entry.requestedAt,
          resolvedAt: entry.resolvedAt,
          resolution: entry.resolution,
          summary: { toolName: entry.toolName, arguments: entry.arguments },
          presentation: entry.presentation,
          claimOwner: null,
          claimExpiresAt: null,
          envelopeVersion: 1,
          expectedAttemptRevision: entry.expectedAttemptRevision,
          expectedAttemptStatus: entry.expectedAttemptStatus,
          requestedActionDigest: entry.requestedActionDigest,
          frozenContextHash: entry.frozenContextHash,
          revision: entry.revision,
        },
      };
      this.activeImageAttemptId = entry.attemptId;
      this.emit({ kind: 'status', at: nowIso(), summary: 'Restored a pending media approval from before the restart', eventType: 'image_generation_needs_input' });
    } catch (err) {
      this.options.log?.(`pending media approval restore failed: ${(err as Error).message}`);
    }
  }

  async cancelImageGeneration(): Promise<void> {
    if (!this.activeImageAttemptId) return;
    await this.requireClient().cancelCapabilityAction(this.activeImageAttemptId);
    this.activeImageAttemptId = null;
    this.pendingImageApproval = null;
  }

  /** Mirrors generateImage()/resolveImageApproval() for the get_weather
   * capability: weather is an external network call, so — like web
   * research — it is always approval-gated, never auto-run, regardless of
   * how harmless the data itself is. */
  async getWeather(location: string): Promise<DesktopWeatherResult> {
    const trimmed = location.replace(/\s+/g, ' ').trim();
    if (!trimmed) return { outcome: 'failed', reason: 'A location is required' };
    const correlationId = await this.ensureCapabilityConversation(`Weather: ${trimmed}`);
    const arguments_ = { location: trimmed };
    const result = await this.requireClient().dispatchCapability({
      correlationId,
      toolName: 'get_weather',
      arguments: arguments_,
      cwd: this.folder ?? this.dataDir,
    });
    this.activeWeatherAttemptId = result.attemptId;
    if (result.outcome === 'approval_required') {
      this.pendingWeatherApproval = { arguments: arguments_, approval: result.approval, correlationId };
      this.emit({ kind: 'status', at: nowIso(), summary: 'Weather lookup ready for your approval', eventType: 'weather_needs_input' });
    }
    return toWeatherResult(result);
  }

  async resolveWeatherApproval(approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopWeatherResult> {
    const held = this.pendingWeatherApproval;
    if (!held || held.approval.id !== approvalId) throw new Error('no matching pending weather approval');
    this.pendingWeatherApproval = null;
    const client = this.requireClient();
    await client.resolveCapabilityApproval(approvalId, {
      resolution,
      attemptId: held.approval.attemptId,
      expectedAttemptRevision: held.approval.expectedAttemptRevision,
      expectedAttemptStatus: held.approval.expectedAttemptStatus,
      requestedActionDigest: held.approval.requestedActionDigest,
      frozenContextHash: held.approval.frozenContextHash,
    });
    if (resolution === 'rejected') {
      this.activeWeatherAttemptId = null;
      return { outcome: 'denied', attemptId: held.approval.attemptId, reason: 'rejected by operator' };
    }
    try {
      const result = await client.dispatchCapability({
        correlationId: held.correlationId,
        toolName: 'get_weather',
        arguments: held.arguments,
        cwd: this.folder ?? this.dataDir,
      });
      const view = toWeatherResult(result);
      if (view.outcome === 'executed') {
        // Surfaced as a normal answer in the conversation, the same way
        // Everyday Tools intents report their result — weather has no
        // separate gallery/tab of its own to redirect to.
        this.emit({
          kind: 'result', at: nowIso(),
          attemptId: this.active?.attemptId, requestId: this.active?.requestId,
          summary: 'Weather', text: view.message,
        });
      } else {
        this.emit({ kind: 'status', at: nowIso(), summary: `Weather lookup ${view.outcome}`, eventType: 'weather_failed' });
      }
      return view;
    } catch (error) {
      const reason = compactCapabilityFailure(error);
      this.emit({ kind: 'status', at: nowIso(), summary: reason, eventType: 'weather_failed' });
      return { outcome: 'failed', attemptId: held.approval.attemptId, reason };
    } finally {
      this.activeWeatherAttemptId = null;
    }
  }

  async cancelWeatherLookup(): Promise<void> {
    if (!this.activeWeatherAttemptId) return;
    await this.requireClient().cancelCapabilityAction(this.activeWeatherAttemptId);
    this.activeWeatherAttemptId = null;
    this.pendingWeatherApproval = null;
  }

  /** Start Core-governed research. This only creates the pending network
   * approval; no provider request occurs until the exact digest is approved. */
  async startWebResearch(query: string): Promise<DesktopResearchApprovalView> {
    const normalized = query.replace(/\s+/g, ' ').trim();
    if (!normalized) throw new Error('Enter a research question first');
    const client = this.requireClient();
    let conversationId = this.selectedConversationId ?? this.voiceConversationId;
    if (!conversationId) {
      const conversation = await client.createConversation({
        mode: 'baat_kar',
        title: normalized.slice(0, 80),
      });
      conversationId = conversation.id;
      this.discardPendingPermission('this conversation was started outside the chat composer');
      this.voiceConversationId = conversationId;
      this.selectedConversationId = conversationId;
      writeSelectedConversation(this.dataDir, conversationId);
    }
    const { session, approval } = await client.createResearch(conversationId, normalized);
    return {
      researchId: session.id,
      conversationId,
      approvalId: approval.id,
      requestedActionDigest: approval.requestedActionDigest,
      provider: approval.summary.provider,
      queryPreview: approval.summary.queryPreview,
      maxSources: approval.summary.maxSources,
    };
  }

  async resolveWebResearch(input: DesktopResearchApprovalView, resolution: 'approved' | 'rejected'): Promise<DesktopResearchResultView> {
    await this.requireClient().resolveResearch(input.researchId, {
      approvalId: input.approvalId,
      requestedActionDigest: input.requestedActionDigest,
      resolution,
    });
    return this.getWebResearch(input.researchId);
  }

  async getWebResearch(researchId: string): Promise<DesktopResearchResultView> {
    const client = this.requireClient();
    const { session, sources } = await client.getResearch(researchId);
    const { messages } = await client.listMessages(session.conversationId, { limit: 2000 });
    const origin = messages.find((message) => message.id === session.originatingUserMessageId);
    const answer = origin
      ? messages.filter((message) => message.seq > origin.seq && message.role === 'assistant').at(-1)?.content ?? null
      : null;
    return {
      researchId: session.id,
      conversationId: session.conversationId,
      query: session.normalizedQuery,
      state: session.state,
      answer,
      failureClassification: session.failureClassification,
      sources: sources.map((source) => ({
        rank: source.resultRank,
        title: source.title?.trim() || 'Untitled source',
        url: source.finalUrl ?? (source.status === 'fetched' ? source.normalizedUrl : null),
        status: source.status,
      })),
    };
  }

  /**
   * "What's on my plate today?" — answered from real sources, without a model
   * call.
   *
   * The brief comes straight from Core: pending approvals, running and
   * interrupted work, completed results, and — when they are connected —
   * today's calendar and the unread inbox. A service that is not connected is
   * reported as not connected. The answer is written into the Core
   * conversation, so it survives a restart and stays discoverable from the
   * rail.
   */
  private async handleAssistantBriefIntent(
    text: string,
    clientOrigin: 'desktop' | 'mobile' = 'desktop',
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    const client = this.requireClient();
    this.interactionMode = 'chat';
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    this.taskScope = null;
    const requestId = `brief_req_${Date.now()}`;
    const attemptId = `brief_att_${Date.now()}`;
    const conversationId = await this.ensureCapabilityConversation('Today');
    this.active = {
      attemptId,
      requestId,
      conversationId,
      goal: text,
      tokenBuffer: '',
      terminal: false,
      clientOrigin,
      startedAt: nowIso(),
    };
    this.cockpitEvents = [];
    this.emit({
      kind: 'status',
      at: nowIso(),
      requestId,
      attemptId,
      summary: 'Reading your brief from Core',
      clientOrigin,
    });
    try {
      const brief = await this.getAssistantBrief({ external: true });
      await this.recordConversationMessage(conversationId, 'user', text);
      await this.recordConversationMessage(conversationId, 'assistant', brief.markdown);
      this.active.terminal = true;
      this.lastTurnOutcome = 'completed';
      this.turnOutcomeKind = 'answered';
      this.emit({
        kind: 'result',
        at: nowIso(),
        requestId,
        attemptId,
        summary: 'Your brief',
        text: brief.markdown,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      return { requestId, attemptId, model: 'assistant-brief' };
    } catch (err) {
      this.active.terminal = true;
      this.lastTurnOutcome = 'failed';
      this.turnOutcomeKind = 'failed';
      this.emit({
        kind: 'error',
        at: nowIso(),
        requestId,
        attemptId,
        summary: (err as Error).message,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      throw err;
    }
  }

  private async handleEverydayIntent(
    text: string,
    intent: NonNullable<ReturnType<typeof parseEverydayIntent>>,
    clientOrigin: 'desktop' | 'mobile' = 'desktop',
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    const client = this.requireClient();
    this.interactionMode = 'chat';
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    this.taskScope = null;
    const requestId = `everyday_req_${Date.now()}`;
    const attemptId = `everyday_att_${Date.now()}`;
    const conversationId = await this.ensureCapabilityConversation('Everyday');
    await this.recordConversationMessage(conversationId, 'user', text);
    this.active = {
      attemptId,
      requestId,
      conversationId,
      goal: text,
      tokenBuffer: '',
      terminal: false,
      clientOrigin,
      startedAt: nowIso(),
    };
    this.cockpitEvents = [];
    this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary: 'Everyday Tools (no repository required)', clientOrigin });

    let reply = '';
    try {
      if (
        intent.kind === 'start_timer' ||
        intent.kind === 'stop_timer' ||
        intent.kind === 'pause_timer' ||
        intent.kind === 'resume_timer' ||
        intent.kind === 'query_timer'
      ) {
        reply = this.processTimerIntent(intent, conversationId);
      } else if (intent.kind === 'remember_note') {
        const note = await client.createEverydayNote({ body: intent.body });
        reply = `Saved note: ${note.body}`;
      } else if (intent.kind === 'find_notes') {
        const { notes } = await client.listEverydayNotes(intent.query);
        reply = notes.length === 0
          ? `I could not find notes matching “${intent.query}”.`
          : `Found ${notes.length} note${notes.length === 1 ? '' : 's'}:\n${notes.map((n) => `• ${n.body}`).join('\n')}`;
      } else if (intent.kind === 'create_reminder') {
        const timezone = hostTimezone();
        const reminder = await client.createEverydayReminder({
          title: intent.title,
          dueAt: intent.dueAt,
          timezone,
        }) as { dueAt: string; title: string };
        const local = formatLocalInstant(reminder.dueAt, timezone);
        reply = `Reminder set for ${intent.relativeLabel} (${local}, ${timezone}): ${reminder.title}. Desktop alert will fire if Pandesh is still running.`;
      } else if (intent.kind === 'queue_add') {
        await client.enqueueCommand({ instruction: intent.instruction, source: 'text' });
        await this.refreshCommandQueue();
        await this.offerNextQueuedCommand();
        reply = `Added to queue: ${intent.instruction}. I will ask for fresh confirmation before it runs.`;
      } else if (intent.kind === 'list_reminders') {
        const { reminders } = await client.listEverydayReminders('open');
        reply = reminders.length === 0
          ? 'You have no open reminders.'
          : `Open reminders:\n${reminders.map((r) => {
            const title = String(r.title ?? '');
            const dueAt = String(r.dueAt ?? '');
            const tz = String(r.timezone ?? hostTimezone());
            const overdue = r.overdue ? ' (overdue)' : '';
            return `• ${title} — ${formatLocalInstant(dueAt, tz)}${overdue}`;
          }).join('\n')}`;
      } else if (intent.kind === 'complete_reminder' || intent.kind === 'cancel_reminder') {
        const { reminders } = await client.listEverydayReminders('open');
        const q = intent.query.toLowerCase();
        const match = reminders.find((r) => String(r.title ?? '').toLowerCase().includes(q)
          || String(r.id ?? '').toLowerCase() === q);
        if (!match) {
          reply = `No open reminder matched “${intent.query}”.`;
        } else if (intent.kind === 'complete_reminder') {
          await client.completeEverydayReminder(String(match.id));
          reply = `Completed reminder: ${String(match.title)}`;
        } else {
          await client.cancelEverydayReminder(String(match.id));
          reply = `Cancelled reminder: ${String(match.title)}`;
        }
      }
      await this.refreshEverydayTools();
      await this.recordConversationMessage(conversationId, 'assistant', reply);
      this.active.terminal = true;
      this.lastTurnOutcome = 'completed';
      this.turnOutcomeKind = 'answered';
      this.emit({
        kind: 'result',
        at: nowIso(),
        requestId,
        attemptId,
        summary: 'Everyday Tools result',
        text: reply,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      return { requestId, attemptId, model: 'everyday-tools' };
    } catch (err) {
      await this.recordConversationMessage(conversationId, 'assistant', `That did not complete: ${(err as Error).message}`);
      this.active.terminal = true;
      this.lastTurnOutcome = 'failed';
      this.turnOutcomeKind = 'failed';
      this.emit({
        kind: 'error',
        at: nowIso(),
        requestId,
        attemptId,
        summary: (err as Error).message,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      throw err;
    }
  }

  private processTimerIntent(
    intent: NonNullable<ReturnType<typeof parseEverydayIntent>>,
    conversationId?: string | null,
  ): string {
    if (intent.kind === 'start_timer') {
      const durationMs = 'durationMs' in intent && typeof intent.durationMs === 'number'
        ? intent.durationMs
        : (intent as any).durationSeconds
        ? (intent as any).durationSeconds * 1000
        : 0;
      const res = this.timerManager.startTimer(
        durationMs,
        intent.label || '',
        conversationId,
      );
      if ('secondary' in intent && intent.secondary) {
        const secRes = this.timerManager.startTimer(
          intent.secondary.durationMs,
          intent.secondary.label,
          conversationId,
        );
        return `${res.message} ${secRes.message}`;
      }
      return res.message;
    }
    // Compound commands ("pause the tea timer and cancel the pasta timer") run every action in order;
    // each reply line is the timer manager's own result, so nothing is claimed that did not happen.
    const actions = [intent, ...(('also' in intent && intent.also) ? intent.also : [])];
    return actions.map((action) => this.processTimerAction(action)).join('\n');
  }

  private processTimerAction(action: { kind: string; target?: string; query?: string }): string {
    const target = action.target ?? action.query;
    if (action.kind === 'stop_timer') return this.timerManager.stopTimer(target).message;
    if (action.kind === 'pause_timer') return this.timerManager.pauseTimer(target).message;
    if (action.kind === 'resume_timer') return this.timerManager.resumeTimer(target).message;
    if (action.kind === 'query_timer') {
      const active = this.timerManager.listActiveTimers();
      // No specific timer named and several are active: report each one, not just the latest.
      if (!target && active.length > 1) return active.map((timer) => this.timerManager.queryTimer(`id:${timer.id}`).message).join('\n');
      return this.timerManager.queryTimer(target).message;
    }
    return 'Timer command not recognized.';
  }

  private async handleTimerIntentDirect(
    text: string,
    intent: NonNullable<ReturnType<typeof parseEverydayIntent>>,
    clientOrigin: 'desktop' | 'mobile' = 'desktop',
  ): Promise<{ requestId: string; attemptId: string; model: string }> {
    const requestId = `timer_req_${Date.now()}`;
    const attemptId = `timer_att_${Date.now()}`;
    let conversationId = this.selectedConversationId;
    if (!conversationId) {
      try {
        conversationId = await this.ensureCapabilityConversation('Everyday');
      } catch { /* use fallback or null */ }
    }
    if (conversationId) {
      await this.recordConversationMessage(conversationId, 'user', text);
    }
    const reply = this.processTimerIntent(intent, conversationId);
    if (conversationId) {
      await this.recordConversationMessage(conversationId, 'assistant', reply);
    }
    await this.refreshEverydayTools();
    this.emit({
      kind: 'result',
      at: nowIso(),
      requestId,
      attemptId,
      summary: 'Timer',
      text: reply,
      clientOrigin,
    });
    return { requestId, attemptId, model: 'everyday-timer' };
  }

  /** A chat message phrased as an image request ("generate an image of…")
   * is routed to the same governed image_generate capability the Image
   * Studio panel uses — same exact-approval card, same Core artifact, same
   * gallery — rather than the general model tool-calling loop, which cannot
   * offer that per-request precision. See `detectImageGenerationIntent`. */
  /** Decides whether a chat message is a media request: a new image, an edit
   * or variations of the conversation's latest image, a text-to-video clip,
   * or animating the latest image. */
  private async planMediaRequest(text: string, staged: StagedForSend[] = []): Promise<MediaPlan | null> {
    // A video to be produced (script, narration, subtitles, music, a platform package) is the lead's work, not one render.
    if (isVideoProductionRequest(text) && /\b(?:videos?|clips?|movies?|films?|shorts?|reels?)\b/i.test(text)) return null;
    const followUp = detectImageFollowUp(text);
    const videoAsk = detectVideoGenerationIntent(text);
    const attachedImage = staged.find((item) => item.kind === 'image');
    // A change of a picture that is there comes first: "make the mug in this photo blue" is no new picture.
    const canWrite = this.workspaceAccess === 'read_write';
    const last = !attachedImage && pictureEdit(text, true) ? await this.lastPicture() : null;
    const edit = planPictureEdit(text, { attachedName: attachedImage?.name, folder: this.folder, canWrite, lastImageId: last?.id, lastImageName: last?.title, lastImagePrompt: String(last?.metadata?.prompt ?? last?.title ?? '') });
    if (edit === 'ask_in_chat') return null;
    if (edit) return { toolName: edit.toolName, label: edit.label, prompt: edit.prompt, arguments: edit.arguments, ...(attachedImage ? { attachedImage } : {}) };
    if (attachedImage && followUp) {
      // "Make the sky purple" with a picture attached: that picture is the one to edit.
      const original = attachedImage.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      if (followUp.kind === 'animate') {
        return { toolName: 'video_generate', label: 'an animation of your image', prompt: `${original}, gentle cinematic camera movement`, arguments: { seconds: 4 }, attachedImage };
      }
      if (followUp.kind === 'variations') {
        return { toolName: 'image_generate', label: `${followUp.count} variations of your image`, prompt: original, arguments: { denoise: 0.5, outputCount: followUp.count }, attachedImage };
      }
      const sceneChange = /\b(background|scene|season|weather|sky)\b/i.test(text);
      return { toolName: 'image_generate', label: 'an edited version of your image', prompt: composeEditPrompt(original, text), arguments: { denoise: sceneChange ? 0.78 : 0.6, outputCount: 1 }, attachedImage };
    }
    const lastImage = followUp ? await this.lastPicture() : null;
    if (lastImage && followUp) {
      const original = String(lastImage.metadata?.prompt ?? lastImage.title);
      const checkpoint = typeof lastImage.metadata?.checkpoint === 'string' ? lastImage.metadata.checkpoint : '';
      if (followUp.kind === 'animate') {
        return { toolName: 'video_generate', label: 'an animation of your image', prompt: `${original}, gentle cinematic camera movement`, arguments: { startArtifactId: lastImage.id, seconds: 4 } };
      }
      if (followUp.kind === 'variations') {
        return { toolName: 'image_generate', label: `${followUp.count} variations of your image`, prompt: original, checkpoint, arguments: { referenceArtifactId: lastImage.id, denoise: 0.5, outputCount: followUp.count } };
      }
      // Background/scene swaps need more freedom than small touch-ups.
      const sceneChange = /\b(background|scene|season|weather|sky)\b/i.test(text);
      return { toolName: 'image_generate', label: 'an edited version of your image', prompt: composeEditPrompt(original, text), checkpoint, arguments: { referenceArtifactId: lastImage.id, denoise: sceneChange ? 0.78 : 0.6, outputCount: 1 } };
    }
    if (videoAsk) return { toolName: 'video_generate', label: 'a short video', prompt: extractVideoPrompt(text), arguments: { seconds: 4 } };
    const german = staged.length === 0 ? germanPicture(text) : null;
    if (german || detectImageGenerationIntent(text)) {
      const prompt = german?.prompt ?? extractImageGenerationPrompt(text);
      return { toolName: 'image_generate', label: 'an image', prompt, arguments: newPictureArguments(text, prompt, { folder: this.folder, canWrite, count: german?.count }) };
    }
    return null;
  }

  /** The newest picture of the open conversation, or null. */
  private async lastPicture(): Promise<import('../../../../core/shared/wireTypes').ArtifactRecord | null> {
    if (!this.selectedConversationId || !this.client || this.coreState !== 'connected') return null;
    try {
      const { artifacts } = await this.client.listArtifacts(this.selectedConversationId);
      return artifacts.filter((a) => a.kind === 'image' && a.availability === 'ready').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
    } catch { return null; /* no reference: treat as a fresh request */ }
  }

  private async handleImageGenerationIntent(text: string, clientOrigin: 'desktop' | 'mobile' = 'desktop', plan?: MediaPlan): Promise<{ requestId: string; attemptId: string; model: string }> {
    const media: MediaPlan = plan ?? { toolName: 'image_generate', label: 'an image', prompt: extractImageGenerationPrompt(text), arguments: { outputCount: 1 } };
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    this.interactionMode = 'chat';
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    this.taskScope = null;
    const requestId = `image_req_${Date.now()}`;
    const attemptId = `image_att_${Date.now()}`;
    this.active = {
      attemptId,
      requestId,
      conversationId: this.voiceConversationId ?? `${PLACEHOLDER_CONVERSATION_PREFIX}${Date.now()}`,
      goal: text,
      tokenBuffer: '',
      terminal: false,
      clientOrigin,
    };
    this.cockpitEvents = [];
    this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary: 'Routing to Image Generation Studio (no repository required)', clientOrigin });

    let reply = '';
    try {
      const prompt = media.prompt;
      const isVideo = media.toolName === 'video_generate';
      const conversationId = await this.ensureCapabilityConversation(`${isVideo ? 'Video' : 'Image'}: ${prompt}`);
      this.active.conversationId = conversationId;
      await this.recordConversationMessage(conversationId, 'user', text);
      if (media.attachedImage) {
        // Register the attached picture as a durable artifact so Image Studio can use it as the reference.
        const keepDir = path.join(this.dataDir, 'attachment-references');
        fs.mkdirSync(keepDir, { recursive: true });
        const keepPath = path.join(keepDir, `${Date.now()}-${media.attachedImage.name}`);
        fs.copyFileSync(media.attachedImage.filePath, keepPath);
        const reference = await this.requireClient().registerArtifact({
          conversationId, kind: 'image', title: media.attachedImage.name, mimeType: media.attachedImage.mimeType, absolutePath: keepPath, source: 'user_attachment',
        });
        media.arguments = { ...media.arguments, ...(media.toolName === 'video_generate' ? { startArtifactId: reference.id } : isPictureEdit(media.toolName) ? { picture: reference.id } : { referenceArtifactId: reference.id }) };
      }
      if (isPictureEdit(media.toolName)) {
        // Core refuses what it must not do before any card, and starts ComfyUI itself when the card is approved.
        const planned = await this.generateImage({ prompt: media.prompt, ...media.arguments }, media.toolName);
        reply = planned.outcome === 'approval_required' ? editReadyText(media.label, media.prompt, text) : planned.outcome === 'executed' ? [...planned.artifactIds.map((id) => `![${media.prompt.replace(/[[\]]/g, '')}](artifact:${id})`), '', planned.message].join('\n') : planned.reason.replace(/ Nothing was done and no approval was asked\.$/, '');
        // Stopped meanwhile: Stop has already said so, and another turn may be running.
        if (!this.active || this.active.attemptId !== attemptId || this.active.terminal) return { requestId, attemptId: planned.attemptId ?? attemptId, model: 'image-studio' };
        await this.recordConversationMessage(conversationId, 'assistant', reply);
        const waiting = planned.outcome === 'approval_required';
        if (!waiting) { this.active.terminal = true; this.lastTurnOutcome = 'completed'; this.turnOutcomeKind = 'answered'; }
        this.emit({ kind: waiting ? 'approval' : 'result', at: nowIso(), requestId, attemptId, summary: reply, text: reply, clientOrigin });
        if (!waiting) this.drainSubmissionQueue();
        return { requestId, attemptId: planned.attemptId ?? attemptId, model: 'image-studio' };
      }
      let status = await this.probeImageStudio();
      if (!status.studio || !status.comfyui) {
        // Start the local studio on demand instead of asking the user to.
        const ensure = this.options.ensureImageStudio
          ?? ((onStatus?: (text: string) => void) => ensureImageStudioServices({}, onStatus));
        this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary: 'Starting the local Image Studio (first image after startup takes a minute)…', eventType: 'image_generation_startup', clientOrigin });
        await ensure((summary) => this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary, eventType: 'image_generation_startup', clientOrigin }));
        status = await this.probeImageStudio();
      }
      const checkpoint = isVideo ? 'ltx-video' : (media.checkpoint || selectImageCheckpoint(prompt, status.checkpoints));
      if (!checkpoint) {
        throw new Error(status.studio && status.comfyui
          ? 'Image Studio is running but reports no image model (checkpoint). Add a checkpoint in ComfyUI\'s models/checkpoints folder, then ask again.'
          : `Image Studio could not be started: ${status.detail}.`);
      }
      // A still image gets a concrete visual description from the Studio's local optimizer before the card is raised.
      const optimized = isVideo || media.arguments.referenceArtifactId
        ? { prompt, negativePrompt: null, optimized: false }
        : this.options.optimizeImagePrompt
          ? await this.options.optimizeImagePrompt(prompt)
          // A stubbed Studio (tests) has no real optimizer behind it.
          : this.options.probeImageStudio ? { prompt, negativePrompt: null, optimized: false } : await optimizeImagePrompt(prompt);
      const drawPrompt = optimized.prompt;
      const result = await this.generateImage(isVideo
        ? { prompt, ...media.arguments }
        : { prompt: drawPrompt, ...(optimized.negativePrompt ? { negativePrompt: optimized.negativePrompt } : {}), checkpoint, width: 1024, height: 1024, steps: 20, ...media.arguments }, media.toolName);
      if (result.outcome === 'approval_required') {
        reply = isVideo
          ? `I've prepared ${media.label} — prompt: "${prompt}" (about ${Number(media.arguments.seconds ?? 4)} s, LTX-Video). Approve it in the card below; it runs on this PC's GPU and takes a few minutes.`
          : optimized.optimized
            ? `I've prepared ${media.label} of "${prompt}". To get a faithful picture I described it in detail for the image model (written on this PC): "${drawPrompt}". Checkpoint: ${checkpoint}. Approve it in the card below to start; it runs on this PC's GPU.`
            : `I've prepared ${media.label} — prompt: "${prompt}", checkpoint: ${checkpoint}. Approve it in the card below to start; it runs on this PC's GPU.`;
        await this.recordConversationMessage(conversationId, 'assistant', reply);
        // Keep active.terminal = false while awaiting approval so the task is truthfully represented
        this.emit({ kind: 'approval', at: nowIso(), requestId, attemptId, summary: reply, text: reply, clientOrigin });
        return { requestId, attemptId: result.attemptId ?? attemptId, model: 'image-studio' };
      } else if (result.outcome === 'executed') {
        reply = result.message;
      } else {
        reply = result.reason;
      }
      this.active.terminal = true;
      const failed = result.outcome === 'failed' || result.outcome === 'unavailable' || result.outcome === 'denied';
      this.lastTurnOutcome = failed ? 'failed' : 'completed';
      this.turnOutcomeKind = failed ? 'failed' : 'answered';
      this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Image Generation Studio', text: reply, clientOrigin });
      this.drainSubmissionQueue();
      return { requestId, attemptId: result.attemptId ?? attemptId, model: 'image-studio' };
    } catch (err) {
      this.active.terminal = true;
      this.lastTurnOutcome = 'failed';
      this.turnOutcomeKind = 'failed';
      // Show the actual reason in the conversation, not just a "Failed" label.
      const failureText = `I couldn't generate the image: ${(err as Error).message}`;
      if (!isPlaceholderConversationId(this.active.conversationId)) await this.recordConversationMessage(this.active.conversationId, 'assistant', failureText);
      this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Image Generation Studio', text: failureText, clientOrigin });
      this.emit({
        kind: 'error',
        at: nowIso(),
        requestId,
        attemptId,
        summary: (err as Error).message,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      throw err;
    }
  }

  /** Mirrors handleImageGenerationIntent for a weather question, since plain
   * chat has no tool access at all — see detectWeatherIntent. Approval shows
   * inline in the main chat/approval panel (get_weather has no gallery/tab
   * of its own to redirect to the way images do). */
  /** Build 260: carry out a model, voice or persona command and confirm it in the reply (the change is read back). */
  private async handleJarvisCommand(text: string, command: JarvisCommand, clientOrigin: 'desktop' | 'mobile'): Promise<{ requestId: string; attemptId: string; model: string }> {
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    this.interactionMode = 'chat';
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    this.taskScope = null;
    const requestId = `jarvis_req_${Date.now()}`;
    const attemptId = `jarvis_att_${Date.now()}`;
    const conversationId = await this.ensureCapabilityConversation('Settings');
    await this.recordConversationMessage(conversationId, 'user', text);
    this.active = { attemptId, requestId, conversationId, goal: text, tokenBuffer: '', terminal: false, clientOrigin, startedAt: nowIso() };
    this.cockpitEvents = [];
    let reply: string;
    let failed = false;
    try {
      reply = await this.runJarvisCommand(command);
    } catch (err) {
      failed = true;
      const why = err instanceof Error ? err.message : String(err);
      reply = jarvisReply(this.replyPersona(), `Not changed: ${why}`, `I'm afraid that didn't take, sir: ${why}`);
    }
    await this.recordConversationMessage(conversationId, 'assistant', reply);
    this.active.terminal = true;
    this.lastTurnOutcome = failed ? 'failed' : 'completed';
    this.turnOutcomeKind = failed ? 'failed' : 'answered';
    this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Settings', text: reply, clientOrigin });
    this.drainSubmissionQueue();
    return { requestId, attemptId, model: 'settings' };
  }

  private async runJarvisCommand(command: JarvisCommand): Promise<string> {
    if (command.kind === 'skill') return this.skillRunner.run(command.command);
    if (command.kind === 'persona') {
      this.setVoiceSettings({ persona: command.on ? 'butler' : 'standard' });
      const now = this.replyPersona();
      if ((now === 'butler') !== command.on) throw new Error('the persona setting did not save');
      return command.on
        ? 'Jarvis mode is on, sir. Same facts, considerably better manners.'
        : 'Jarvis mode is off. Back to my normal way of talking.';
    }
    if (command.kind === 'normal_voice') {
      const settings = this.setVoiceSettings({ engine: 'piper' });
      if (settings.engine !== 'piper') throw new Error('the voice setting did not save');
      return jarvisReply(this.replyPersona(), 'Back to my normal voice (Piper).', 'Back to my usual voice, sir (Piper). Reliable, if a touch understated.');
    }
    if (command.kind === 'restart_voice_studio') {
      if (!command.restart) {
        const r = await this.voiceStudioService.ensure('asked to start');
        if (!r.ok) throw new Error(this.voiceStudioService.getStatus().detail || 'Voice Studio did not start');
        this.voiceStudioFailedAt = 0; this.voiceStudioReachable = true;
        if (this.ttsPreference() === 'voicestudio') this.warmVoiceStudio('asked to start');
        return r.started
          ? jarvisReply(this.replyPersona(), 'Voice Studio was not running; I started it and it is answering.', 'Voice Studio is up and running, sir.')
          : jarvisReply(this.replyPersona(), 'Voice Studio is already running.', 'Voice Studio was already up, sir. Eager as ever.');
      }
      const settings = await this.restartVoiceStudio();
      const s = settings.voiceStudioService;
      if (s.state !== 'ready') throw new Error(s.detail || 'Voice Studio did not come back');
      return jarvisReply(this.replyPersona(), 'Voice Studio restarted and is answering.', 'Voice Studio is back on its feet, sir.');
    }
    if (command.kind === 'switch_voice') {
      // Build 291: Kokoro's British voices by name ("switch your voice to Lewis", "use the Kokoro voice").
      const kokoro = /^kokoro$/.test(command.voice) ? 'bm_lewis' : KOKORO_BRITISH_VOICES.find((v) => v.slice(3) === command.voice.replace(/^kokoro\s+/, '').trim());
      if (kokoro) {
        const blocker = probeKokoro(this.kokoroPaths()).blocker;
        if (blocker) throw new Error(`Kokoro cannot run on this PC: ${blocker}`);
        const settings = this.setVoiceSettings({ engine: 'kokoro', kokoroVoice: kokoro });
        if (settings.engine !== 'kokoro' || settings.kokoroVoice !== kokoro) throw new Error('the voice setting did not save');
        const name = kokoro.slice(3).replace(/^./, (c) => c.toUpperCase());
        return jarvisReply(this.replyPersona(), `Voice switched to ${name} (Kokoro, on the processor).`, `Voice switched to ${name}, sir. Rather more British, I think you'll find.`);
      }
      const config = voiceStudioConfigFromEnv(process.env, null);
      const voices = await listVoiceStudioVoices(config);
      if (voices === null) {
        throw new Error(`Voice Studio is not answering at ${config.baseUrl}, so I kept the current voice. Start Voice Studio and ask again.`);
      }
      const wantsDefault = /^(?:voice studio|default studio|studio)$/.test(command.voice);
      const match = wantsDefault ? null : resolveVoiceName(command.voice, voices);
      if (!wantsDefault && !match) {
        const known = voices.length > 0 ? `Voices I have: ${voices.slice(0, 12).join(', ')}.` : 'Voice Studio has no saved voices yet.';
        throw new Error(`there is no Voice Studio voice called "${command.voice}". ${known}`);
      }
      const settings = this.setVoiceSettings({ engine: 'voicestudio', voiceStudioVoice: match });
      if (settings.engine !== 'voicestudio' || settings.voiceStudioVoice !== match) throw new Error('the voice setting did not save');
      const name = match ?? "Voice Studio's default voice";
      return jarvisReply(this.replyPersona(), `Voice switched to ${name} (Voice Studio).`, `Voice switched to ${name}, sir. I trust it suits.`);
    }
    // Model: one service (Core), across every engine. Confirmed only after Core says the model is ready.
    if (command.kind === 'model_status') return this.modelFlow.describe();
    if (command.kind === 'resource_status') return this.modelFlow.describeResources();
    if (command.kind === 'model_restore') { const said = await this.modelFlow.restorePrevious(); return jarvisReply(this.replyPersona(), said, said); }
    if (command.kind === 'model_answer') {
      const spoken = await this.modelFlow.answer(command.text);
      return spoken ?? 'Okay, I left the model as it was.';
    }
    if (command.kind !== 'switch_model') throw new Error('that command is not a model command');
    if (command.target === 'local') {
      await this.selectModel(AUTO_MODEL, 'voice');
      if (this.operatorSelectedModel !== AUTO_MODEL) throw new Error('the model choice did not save');
      return jarvisReply(this.replyPersona(), 'Switched to my local brain (Auto: a model on this PC for each message).', 'Switched to my local brain, sir (Auto: a model on this PC for each message). Your next question goes there.');
    }
    const said = await this.modelFlow.switchTo(command.query);
    return jarvisReply(this.replyPersona(), said, `${said}`);
  }

  private async handleWeatherIntent(text: string, clientOrigin: 'desktop' | 'mobile' = 'desktop'): Promise<{ requestId: string; attemptId: string; model: string }> {
    if (this.active && !this.active.terminal) throw new Error('a task is already running');
    this.interactionMode = 'chat';
    this.lastTurnOutcome = null;
    this.turnOutcomeKind = null;
    this.blockedReason = null;
    this.taskScope = null;
    const requestId = `weather_req_${Date.now()}`;
    const attemptId = `weather_att_${Date.now()}`;
    // The turn belongs to the conversation the person is in, and is written to it: a reply that only exists as a live
    // event disappears the next time the thread is re-read from Core.
    const conversationId = await this.ensureCapabilityConversation('Weather');
    await this.recordConversationMessage(conversationId, 'user', text);
    this.active = {
      attemptId,
      requestId,
      conversationId,
      goal: text,
      tokenBuffer: '',
      terminal: false,
      clientOrigin,
      startedAt: nowIso(),
    };
    this.cockpitEvents = [];
    this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary: 'Looking up weather (no repository required)', clientOrigin });

    let reply = '';
    try {
      const comp = extractWeatherComparison(text);
      if (comp) {
        this.emit({ kind: 'status', at: nowIso(), requestId, attemptId, summary: `Looking up weather for ${comp.locationA} and ${comp.locationB}`, clientOrigin });
        const [resA, resB] = await Promise.all([
          this.getWeather(comp.locationA),
          this.getWeather(comp.locationB),
        ]);
        if (resA.outcome === 'approval_required' || resB.outcome === 'approval_required') {
          reply = `I've prepared weather lookups for "${comp.locationA}" and "${comp.locationB}". Approve below to view the comparison.`;
          await this.recordConversationMessage(this.active.conversationId, 'assistant', reply);
          this.emit({ kind: 'approval', at: nowIso(), requestId, attemptId, summary: reply, text: reply, clientOrigin });
          return { requestId, attemptId: resA.attemptId ?? resB.attemptId ?? attemptId, model: 'weather' };
        }
        const textA = resA.outcome === 'executed' ? resA.message : (resA.reason || 'Failed to fetch weather');
        const textB = resB.outcome === 'executed' ? resB.message : (resB.reason || 'Failed to fetch weather');
        reply = `**Weather Comparison:**\n\n• **${comp.locationA}**:\n${textA}\n\n• **${comp.locationB}**:\n${textB}`;
        await this.recordConversationMessage(conversationId, 'assistant', reply);
        this.active.terminal = true;
        const failed = resA.outcome === 'failed' && resB.outcome === 'failed';
        this.lastTurnOutcome = failed ? 'failed' : 'completed';
        this.turnOutcomeKind = failed ? 'failed' : 'answered';
        this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Weather comparison', text: reply, clientOrigin });
        this.drainSubmissionQueue();
        return { requestId, attemptId: resA.attemptId ?? resB.attemptId ?? attemptId, model: 'weather' };
      }

      // A bare follow-up ("will it rain?" right after "weather in Ulm?")
      // has no place name of its own — reuse the last location resolved
      // in this conversation rather than making the user repeat it, the
      // same way a human would infer it from context.
      const explicitLocation = extractWeatherLocation(text);
      const location = explicitLocation ?? this.lastWeatherLocation;
      if (!location) {
        // Missing a place name is an ordinary conversational turn, not a
        // failure — asking the user to clarify must not throw. A thrown
        // error here previously surfaced as a raw
        // "Error invoking remote method 'desktop:submitTask'" IPC failure
        // instead of a normal spoken/answered reply.
        reply = 'Which location? Ask again with a place name, e.g. "what is the weather in Ulm".';
        await this.recordConversationMessage(conversationId, 'assistant', reply);
        this.active.terminal = true;
        this.lastTurnOutcome = 'completed';
        this.turnOutcomeKind = 'answered';
        this.awaitingWeatherLocation = true;
        this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Weather', text: reply, clientOrigin });
        this.drainSubmissionQueue();
        return { requestId, attemptId, model: 'weather' };
      }
      this.awaitingWeatherLocation = false;
      this.lastWeatherLocation = location;
      const result = await this.getWeather(location);
      if (result.outcome === 'approval_required') {
        reply = `I've prepared a weather lookup for "${location}". Approve it below to get the answer.`;
        await this.recordConversationMessage(this.active.conversationId, 'assistant', reply);
        this.emit({ kind: 'approval', at: nowIso(), requestId, attemptId, summary: reply, text: reply, clientOrigin });
        return { requestId, attemptId: result.attemptId ?? attemptId, model: 'weather' };
      } else if (result.outcome === 'executed') {
        reply = result.message;
      } else {
        reply = result.reason ? `I could not get the weather: ${result.reason}` : 'I could not get the weather.';
        if (result.reason?.includes('ambiguous') || result.reason?.includes('clarify')) {
          this.awaitingWeatherLocation = true;
          this.lastWeatherLocation = null;
        }
      }
      await this.recordConversationMessage(conversationId, 'assistant', reply);
      this.active.terminal = true;
      const failed = result.outcome === 'failed' || result.outcome === 'unavailable' || result.outcome === 'denied';
      this.lastTurnOutcome = failed ? 'failed' : 'completed';
      this.turnOutcomeKind = failed ? 'failed' : 'answered';
      this.emit({ kind: 'result', at: nowIso(), requestId, attemptId, summary: 'Weather', text: reply, clientOrigin });
      this.drainSubmissionQueue();
      return { requestId, attemptId: result.attemptId ?? attemptId, model: 'weather' };
    } catch (err) {
      await this.recordConversationMessage(conversationId, 'assistant', `I could not get the weather: ${(err as Error).message}`);
      this.active.terminal = true;
      this.lastTurnOutcome = 'failed';
      this.turnOutcomeKind = 'failed';
      this.emit({
        kind: 'error',
        at: nowIso(),
        requestId,
        attemptId,
        summary: (err as Error).message,
        clientOrigin,
      });
      this.drainSubmissionQueue();
      throw err;
    }
  }

  private requireClient(): CoreClient {
    if (!this.client || this.coreState !== 'connected') {
      throw new Error(this.coreDetail ?? 'Core is not connected');
    }
    return this.client;
  }

  /**
   * The Core client for a DURABLE READ.
   *
   * `requireClient` refuses every call while the live event stream is not in
   * the 'connected' state. That is the right rule for an action: a mutation
   * must not start against a Core whose channel is flapping. A durable read
   * is different — the HTTP request itself proves the Core answers, and the
   * answer is verified (an artifact's recorded digest is checked against the
   * bytes on disk before they are handed out).
   *
   * Refusing such a read because the *stream* was momentarily reconnecting
   * turned a reachable artifact into a permanent "Core is not connected"
   * error in the workspace panel right after a restart — the very moment the
   * person looks for the image or video they just made.
   */
  private durableReadClient(): CoreClient {
    if (!this.client) throw new Error(this.coreDetail ?? 'Core is not connected');
    return this.client;
  }

  private refreshProvider(): void {
    this.provider = resolveDesktopProviderConfig({
      selectedWorkspaceRoot: this.folder,
      productRoot: this.options.productRoot,
      selectedModelOverride: this.operatorSelectedModel === AUTO_MODEL ? null : this.operatorSelectedModel,
    });
  }

  /** Soft refresh used when listing models before a selection exists. */
  private refreshProviderSoft(): void {
    try {
      this.refreshProvider();
    } catch {
      this.provider = {
        providerType: 'ollama',
        apiBase: defaultOllamaUrl().replace(/\/$/, ''),
        model: this.operatorSelectedModel === AUTO_MODEL ? '' : this.operatorSelectedModel ?? '',
        routingPolicy: 'local-only',
        source: 'unset',
      };
    }
  }

  private modelServerUnreachableMessage(apiBase: string): string {
    return noEngineMessage(apiBase);
  }

  private localModelUnavailableMessage(): string {
    // Build 251: a model on another local engine is judged by Core, not by Ollama's list.
    if (this.provider?.model?.includes('#')) return this.coreDetail || `${this.provider.model} cannot be used right now`;
    if (this.modelServerReachable === false) return this.modelServerUnreachableMessage(this.provider?.apiBase ?? defaultOllamaUrl());
    return modelMissingMessage(this.provider?.model ?? 'unset');
  }

  /** Build 326: the model-availability probe's own note on the health card, so a later success can take back exactly that note. */
  private modelProbeDetail: string | undefined;
  private setModelProbeDetail(detail: string): void {
    this.modelProbeDetail = detail;
    this.coreDetail = coreDetailWithModelNote(this.coreState, this.coreDetail, detail);
  }
  private clearModelProbeDetail(): void {
    if (this.modelProbeDetail !== undefined && this.coreDetail === this.modelProbeDetail) this.coreDetail = undefined;
    this.modelProbeDetail = undefined;
  }

  private async refreshModelAvailability(): Promise<void> {
    if (this.operatorSelectedModel === AUTO_MODEL) {
      this.refreshProviderSoft();
      this.modelAvailable = null;
      return;
    }
    try {
      this.refreshProvider();
    } catch (err) {
      this.modelAvailable = false;
      this.provider = undefined;
      this.setModelProbeDetail((err as Error).message);
      return;
    }
    if (!this.provider?.model) {
      this.modelAvailable = false;
      return;
    }
    // Build 251 (production 2026-12-02: "configured local model 'llama-swap#llamacpp-gpu-inkling-2-mini' is not installed
    // in Ollama"): a model on another local engine is never in Ollama's list. Core's verdict decides, as for the menu.
    if (this.provider.model.includes('#')) {
      const refused = await this.coreRefusesModel(this.provider.model);
      this.modelAvailable = !refused;
      if (refused) {
        this.setModelProbeDetail(refused);
        this.emit({ kind: 'error', at: nowIso(), summary: refused });
      } else this.clearModelProbeDetail();
      return;
    }
    try {
      await assertLocalModelInstalled(this.provider.apiBase, this.provider.model);
      this.modelAvailable = true;
      this.modelServerReachable = true;
      this.clearModelProbeDetail();
    } catch (err) {
      this.modelAvailable = false;
      if (/Ollama is unreachable/i.test((err as Error).message)) {
        // D8: an unreachable server is not a missing model.
        this.modelServerReachable = false;
        const detail = this.modelServerUnreachableMessage(this.provider.apiBase);
        this.setModelProbeDetail(detail);
        this.emit({ kind: 'error', at: nowIso(), summary: detail });
        return;
      }
      this.modelServerReachable = true;
      // Fail closed, never silently substitute another model — the operator's
      // explicit selection was removed from Ollama since it was chosen.
      const detail = `Selected model '${this.provider.model}' is not installed. Select an installed model.`;
      this.setModelProbeDetail(detail);
      this.emit({ kind: 'error', at: nowIso(), summary: detail });
    }
  }

  private handleToken(frame: RuntimeTokenFrame): void {
    if (!this.active || this.active.terminal || this.active.attemptId !== frame.attemptId) return;
    if (!this.active.firstTokenLogged) {
      this.active.firstTokenLogged = true;
      const turnTag = this.active.voiceTurnId ? ` turn=${this.active.voiceTurnId}` : '';
      this.options.log?.(
        `[voice]${turnTag} stage=first_token requestId=${this.active.requestId} attemptId=${frame.attemptId}`,
      );
    }
    this.active.tokenBuffer += frame.delta;
    const now = Date.now();
    const stat = this.tokenStats.get(frame.attemptId);
    if (stat) { stat.lastAt = now; stat.chunks += 1; } else {
      if (this.tokenStats.size > 40) this.tokenStats.delete(this.tokenStats.keys().next().value as string);
      this.tokenStats.set(frame.attemptId, { firstAt: now, lastAt: now, chunks: 1 });
    }
    this.emit({
      kind: 'token',
      at: nowIso(),
      attemptId: frame.attemptId,
      ...(isPlaceholderConversationId(this.active.conversationId) ? {} : { conversationId: this.active.conversationId }),
      summary: 'token',
      text: frame.delta,
    });
  }

  /** Which Pandesh window sends this message, so Core lets the assistant open places in it; or that it came from the phone. */
  private uiSurfaceField(clientOrigin: 'desktop' | 'mobile' = 'desktop'): { uiSurface?: 'v2' | 'classic'; clientOrigin?: 'mobile' } {
    if (clientOrigin === 'mobile') return { clientOrigin };
    const surface = clientOrigin === 'desktop' ? (this.options.uiSurface?.() ?? null) : null;
    return surface ? { uiSurface: surface } : {};
  }

  /** The window's answer to a navigate_to request, passed to Core, which only then lets the assistant say it is open. */
  async confirmNavigation(navigationId: string, ok: boolean, detail?: string, surface?: 'v2' | 'classic'): Promise<{ recorded: boolean }> {
    if (!/^uinav_[\w-]+$/.test(navigationId)) throw new Error('unknown navigation');
    return this.requireClient().confirmUiNavigation(navigationId, { ok, ...(detail ? { detail } : {}), ...(surface ? { surface } : {}) });
  }

  private async handleRuntimeEvent(event: RuntimeEventRecord): Promise<void> {
    // Free-cloud rate-limit fallback: say in the live activity view which provider took over, and why.
    if (event.eventType === 'cloud_provider_switched') {
      const m = (event.metadata ?? {}) as Record<string, unknown>;
      this.emit({ kind: 'status', at: event.createdAt, attemptId: typeof m.attemptId === 'string' ? m.attemptId : undefined, summary: `Switched cloud model: ${String(m.from ?? '?')} → ${String(m.to ?? '?')} (${String(m.reason ?? 'rate-limited')})` });
      if (typeof m.to === 'string' && m.to.includes('::')) this.activeModel = m.to.slice(m.to.indexOf('::') + 2);
      return;
    }
    // navigate_to: Core asks this window to open a registered place. It changes only what the window shows, so it is
    // passed on whatever task is running; the window confirms back through confirmNavigation.
    if (event.domain === 'ui_navigation' && event.eventType === 'ui_navigation_requested') {
      // Core re-sends earlier runtime events when the host connects. A replayed request must never move the window:
      // only one whose turn can still be waiting for the answer (Core waits 5 s) is acted on.
      if (!(Date.now() - Date.parse(event.createdAt) <= NAVIGATION_FRESH_MS)) return;
      const m = (event.metadata ?? {}) as Record<string, unknown>;
      this.emit({
        kind: 'navigate',
        at: event.createdAt,
        summary: `Opening ${String(m.label ?? 'a place')} in this window`,
        attemptId: typeof m.attemptId === 'string' ? m.attemptId : undefined,
        navigation: { id: event.entityId, destination: String(m.destination ?? ''), target: String(m.target ?? ''), label: String(m.label ?? ''), surface: m.surface === 'classic' ? 'classic' : 'v2' },
      });
      return;
    }
    // The Workshop: a view command is passed to the window like navigate_to (fresh requests only, each once: a
    // replayed export must never run twice); progress and new versions tell the window to refresh what it shows.
    if (event.domain === 'workshop') {
      const m = (event.metadata ?? {}) as Record<string, unknown>;
      if (event.eventType === 'workshop_command_requested') {
        if (!(Date.now() - Date.parse(event.createdAt) <= WORKSHOP_COMMAND_FRESH_MS)) return;
        if (this.handledWorkshopCommands.has(event.entityId)) return;
        this.handledWorkshopCommands.add(event.entityId);
        if (this.handledWorkshopCommands.size > 500) this.handledWorkshopCommands.delete(this.handledWorkshopCommands.values().next().value as string);
        const action = String(m.action ?? '');
        if (!isWorkshopViewAction(action) && action !== 'export' && action !== 'inspect') return;
        this.emit({
          kind: 'workshop_command',
          at: event.createdAt,
          summary: `Studio: ${action.replace(/_/g, ' ')}`,
          attemptId: typeof m.attemptId === 'string' ? m.attemptId : undefined,
          workshopCommand: {
            id: event.entityId,
            workshopId: String(m.workshopId ?? ''),
            artifactId: typeof m.artifactId === 'string' ? m.artifactId : null,
            action: action as never,
            args: m.args && typeof m.args === 'object' && !Array.isArray(m.args) ? m.args as Record<string, unknown> : {},
            conversationId: typeof m.conversationId === 'string' ? m.conversationId : null,
          },
        });
        return;
      }
      if (event.eventType === 'workshop_progress') {
        this.emit({
          kind: 'workshop_progress',
          at: event.createdAt,
          summary: String(m.stage ?? ''),
          conversationId: typeof m.conversationId === 'string' ? m.conversationId : undefined,
          workshop: { workshopId: typeof m.workshopId === 'string' ? m.workshopId : null, stage: String(m.stage ?? ''), ...(typeof m.index === 'number' ? { index: m.index } : {}), ...(typeof m.total === 'number' ? { total: m.total } : {}) },
        });
      }
      return;
    }
    if (event.domain === 'conversation' && event.eventType === 'artifact_registered') {
      const m = (event.metadata ?? {}) as Record<string, unknown>;
      if (m.source === 'workshop' || m.kind === 'image' || m.kind === 'video') {
        this.emit({ kind: 'workshop_changed', at: event.createdAt, summary: 'workshop version added', conversationId: event.entityId.startsWith('conv_') ? event.entityId : undefined, workshop: { workshopId: null, artifactId: typeof m.artifactId === 'string' ? m.artifactId : null } });
      }
    }
    // Core decided an action under the turn's permission mode: show who authorized it, never as the user's click.
    if (event.domain === 'attempt' && (event.eventType === 'permission_auto_authorized' || event.eventType === 'permission_mode_blocked')
      && this.active && this.active.attemptId === event.entityId) {
      const m = (event.metadata ?? {}) as Record<string, unknown>;
      this.emit({
        kind: 'status',
        at: event.createdAt,
        attemptId: event.entityId,
        summary: event.eventType === 'permission_auto_authorized'
          ? `Auto: ${String(m.toolName)} authorized by standing authorization ${String(m.authorizationId)} (${String(m.category)}) — no prompt`
          : `Plan Only: ${String(m.toolName)} was not run; nothing was changed`,
      });
      return;
    }
    if (event.domain === 'authorization' || (event.domain === 'conversation' && event.eventType === 'permission_mode_changed')) {
      void this.refreshPermission().catch((err) => this.options.log?.(`permission lookup failed: ${(err as Error).message}`));
      return;
    }
    if (event.domain === 'approval' && (event.eventType === 'approval_requested' || event.eventType === 'approval_resolved' || event.eventType === 'approval_superseded' || event.eventType === 'approval_expired')) {
      // A pending approval changed somewhere (this turn or another surface).
      // Home must re-read Core so the card appears and disappears truthfully.
      // Who decided is a fact Core already recorded on the event; show it instead of "answered".
      const meta = (event.metadata ?? {}) as Record<string, unknown>;
      const decision = event.eventType !== 'approval_resolved' ? undefined
        : meta.policyDecision === 'auto_authorize' ? 'standing_rule' as const
        : meta.resolution === 'approved' || meta.policyDecision === 'approved' ? 'approved' as const : 'denied' as const;
      this.emit({
        kind: 'assistant_approval_changed',
        at: event.createdAt,
        summary: event.eventType,
        ...(typeof meta.toolName === 'string' ? { toolName: meta.toolName } : {}),
        ...(decision ? { detail: { decision } } : {}),
      });
      // The turn that is running here still has to update its own card below:
      // an expired request must stop being actionable on screen too, and the
      // operator must be told that nothing was approved. Only when there is no
      // live turn is there nothing else to do.
      if (!this.active || this.active.terminal) return;
      // A specialist agent this turn delegated to asks inside its own task; its card belongs here, where the
      // delegating turn is waiting (Core lists delegated children's approvals under this conversation).
      // Build 326: a new request also replaces a card that is no longer actionable (superseded/expired/decided
      // elsewhere, or whose own event was missed); a card that is still pending and actionable is never replaced.
      if (event.eventType === 'approval_requested') {
        if (!this.pending) void this.loadPendingApproval();
        else if (this.pending.envelope.approvalId !== event.entityId) void this.replacePendingIfStale();
      }
    }
    // The worker that was waiting for this turn's answer is gone (Core restarted). The turn is interrupted, not
    // running: it must stop holding the active slot, or every later message would queue behind a ghost.
    if (event.domain === 'attempt' && event.eventType === 'attempt_approval_orphaned'
      && this.active && !this.active.terminal && this.active.attemptId === event.entityId) {
      this.active.terminal = true;
      this.lastTurnOutcome = 'failed';
      this.turnOutcomeKind = 'failed';
      this.pending = undefined;
      this.emit({
        kind: 'status',
        at: event.createdAt,
        attemptId: event.entityId,
        summary: 'This task was interrupted when Core restarted. It is not running. Resume it from Tasks to be asked again.',
      });
      this.drainSubmissionQueue();
      return;
    }
    if (event.domain === 'notification' && event.eventType === 'notification_enqueued') {
      void this.drainNotifications();
      return;
    }
    if (event.domain === 'assistant_routine' && event.eventType === 'daily_brief_delivered') {
      // Pandesh's daily routine fired. The brief itself is a durable Core
      // message in its own conversation; the host only announces it so the
      // renderer refetches and the operator gets one notification.
      this.emit({
        kind: 'conversation_message',
        at: event.createdAt,
        conversationId: String(event.metadata?.['conversationId'] ?? ''),
        domain: event.domain,
        eventType: event.eventType,
        summary: String(event.metadata?.['title'] ?? 'Your daily brief is ready'),
        text: String(event.metadata?.['body'] ?? ''),
      });
      return;
    }
    // An answer Core stored for a side question (or any reply) while a task is working must reach the open chat now,
    // not only after the task ends. The running task keeps its own card and live reply.
    if (event.domain === 'conversation' && event.eventType === 'message_appended' && this.active && !this.active.terminal
      && event.entityId === this.active.conversationId && event.metadata?.['role'] === 'assistant') {
      this.emit({ kind: 'conversation_message', at: event.createdAt, conversationId: event.entityId, domain: event.domain, eventType: event.eventType, messageRole: 'assistant', summary: 'message appended' });
    }
    if (event.domain === 'conversation' && event.eventType === 'message_appended' && !(this.active && !this.active.terminal)) {
      // A message Core posted on its own (development-story progress/final report): let the open chat refetch.
      this.emit({ kind: 'conversation_message', at: event.createdAt, conversationId: event.entityId, domain: event.domain, eventType: event.eventType, summary: 'message appended' });
      return;
    }
    if (event.domain === 'background_task' && event.eventType === 'background_task_completed') {
      this.emit({
        kind: 'activity',
        at: event.createdAt,
        eventType: event.eventType,
        domain: event.domain,
        summary: String(event.metadata?.['summary'] ?? 'Background task completed'),
        title: String(event.metadata?.['title'] ?? 'Task Completed'),
        text: String(event.metadata?.['text'] ?? ''),
        metadata: event.metadata,
      } as any);
      return;
    }
    const attemptId = event.domain === 'attempt' || event.domain === 'execution_quality'
      ? event.entityId
      : String(event.metadata?.['attemptId'] ?? '');
    if (!this.active || this.active.terminal) return;
    if (attemptId && attemptId !== this.active.attemptId) return;
    if (!attemptId && (event.domain === 'model_invocation' || event.domain === 'tool_invocation')) return;

    if (event.eventType === 'model_selection_decided') {
      if (typeof event.metadata?.['selectedModel'] === 'string') this.activeModel = String(event.metadata['selectedModel']);
      if (typeof event.metadata?.['contextWindowTokens'] === 'number') this.activeContextEnvelope = Number(event.metadata['contextWindowTokens']);
    }

    if (event.domain === 'tool_invocation') {
      const toolName = String(event.metadata?.['toolName'] ?? 'unknown_tool');
      const status = String(event.metadata?.['status'] ?? 'completed');
      const output = toolOutput(event.metadata);
      const summary = event.eventType === 'tool_invocation_started'
        ? `tool start: ${toolName} ${summarizeArgs(event.metadata?.['argsSummary'])}`
        : `tool ${status}: ${toolName}${output ? ` ${output}` : ''}`;
      this.emit({
        kind: 'activity',
        at: event.createdAt,
        attemptId: this.active.attemptId,
        requestId: this.active.requestId,
        eventType: event.eventType,
        domain: event.domain,
        toolName,
        invocationId: event.entityId,
        invocationStatus: status,
        toolArgs: event.metadata?.['argsSummary'] as Record<string, unknown> | undefined,
        check: toolCheck(event.metadata),
        activity: toolActivity(event.metadata),
        summary,
      });
      this.recordEvidence({ type: 'runtime-event', event });
      return;
    }

    if (event.domain === 'model_invocation') {
      this.emit({
        kind: 'activity',
        at: event.createdAt,
        attemptId: this.active.attemptId,
        requestId: this.active.requestId,
        eventType: event.eventType,
        domain: event.domain,
        summary: `${event.domain}:${event.eventType}`,
        invocationId: event.entityId,
        invocationStatus: String(event.metadata?.['status'] ?? ''),
        promptTokens: asFiniteNumber(event.metadata?.['promptTokens']),
        completionTokens: asFiniteNumber(event.metadata?.['completionTokens']),
        generationMs: asFiniteNumber(event.metadata?.['generationMs']),
        durationMs: asFiniteNumber(event.metadata?.['durationMs']),
        costUsd: asFiniteNumber(event.metadata?.['costUsd']),
      });
      this.recordEvidence({ type: 'runtime-event', event });
      return;
    }

    if (event.eventType === 'approval_expired' && this.pending?.envelope.approvalId === event.entityId) {
      // Nobody answered the approval request, so Core retired it. The card must
      // not stay on screen as if it were still actionable, and the truth is
      // that nothing was approved — not that the user refused.
      this.pending = undefined;
      this.emit({
        kind: 'status',
        at: nowIso(),
        attemptId: this.active.attemptId,
        requestId: this.active.requestId,
        summary: 'The approval request expired without an answer. Nothing was approved.',
      });
      return;
    }

    if (event.eventType === 'approval_superseded' && this.pending?.envelope.approvalId === event.entityId) {
      // Build 326: a newer request replaced this card. It must not stay on screen (its click would be refused
      // and the card put back, hiding the real one); the new card loads on its own approval_requested event.
      this.pending = undefined;
      this.emit({
        kind: 'status',
        at: nowIso(),
        attemptId: this.active.attemptId,
        requestId: this.active.requestId,
        summary: 'The approval request was replaced by a newer request. Nothing was approved.',
      });
      return;
    }

    if (event.domain !== 'attempt') {
      this.emit({
        kind: 'activity',
        at: event.createdAt,
        attemptId: this.active.attemptId,
        requestId: this.active.requestId,
        eventType: event.eventType,
        domain: event.domain,
        detail: liveActivityDetail(event.metadata),
        summary: `${event.domain}:${event.eventType}`,
      });
      this.recordEvidence({ type: 'runtime-event', event });
      return;
    }

    this.emit({
      kind: 'activity',
      at: event.createdAt,
      attemptId: this.active.attemptId,
      requestId: this.active.requestId,
      eventType: event.eventType,
      domain: event.domain,
      detail: liveActivityDetail(event.metadata),
      summary: `attempt ${event.eventType}${event.metadata?.['to'] ? ` → ${String(event.metadata['to'])}` : ''}`,
    });
    this.recordEvidence({ type: 'runtime-event', event });

    if (event.eventType === 'attempt_transitioned' && event.metadata?.['to'] === 'waiting_for_approval') {
      await this.loadPendingApproval();
      return;
    }
    if (event.eventType === 'attempt_transitioned' && event.metadata?.['to'] === 'completed') {
      await this.finishTurn('completed');
    } else if (event.eventType === 'attempt_failed') {
      await this.finishTurn('failed', String(event.metadata?.['failureReason'] ?? 'execution failed'));
    } else if (event.eventType === 'attempt_cancelled') {
      await this.finishTurn('cancelled');
    }
  }

  /** Build 326: drop the held card only when Core no longer lists it as pending and actionable, then load the new one. */
  private async replacePendingIfStale(): Promise<void> {
    const held = this.pending;
    const active = this.active;
    if (!held || !active || active.terminal) return;
    try {
      const snapshot = await this.requireClient().listCapabilityActions(active.conversationId);
      const mine = snapshot.actions.find((action) => action.approvalId === held.envelope.approvalId);
      if (mine && mine.actionable && mine.status === 'pending') return;
    } catch { return; /* cannot tell: keep the held card */ }
    if (this.pending !== held) return;
    this.pending = undefined;
    await this.loadPendingApproval();
  }

  private async loadPendingApproval(): Promise<void> {
    const active = this.active;
    if (!active || active.terminal) return;
    const client = this.requireClient();
    let selected = null as ReturnType<typeof selectActionableApproval>;
    for (let attempt = 0; attempt < 15; attempt++) {
      const snapshot = await client.listCapabilityActions(active.conversationId);
      selected = snapshot.actions.find((action) => action.actionable && action.status === 'pending' && action.attemptId === active.attemptId)
        ?? selectActionableApproval(snapshot.actions);
      if (selected) break;
      await sleep(60);
    }
    if (!selected) {
      // An approval answered without the person (an Auto folder resolves it in the same moment it is requested) leaves no
      // pending gate, and the attempt has already moved on: nothing was interrupted. Scratch check of PR #242: a completed
      // "npm install" turn showed "Interrupted - the approval this task was waiting for no longer exists".
      try {
        const attempt = await client.getAttempt(active.attemptId);
        if (attempt.status !== 'waiting_for_approval') return;
      } catch { /* Core did not answer: report the missing gate below */ }
      this.emit({
        kind: 'error',
        at: nowIso(),
        attemptId: active.attemptId,
        requestId: active.requestId,
        summary: 'waiting for approval but Core has no actionable gate',
      });
      return;
    }
    this.pending = {
      card: toDesktopApprovalCard(selected, active.conversationId),
      envelope: toApprovalEnvelope(selected),
    };
    this.recordEvidence({
      type: 'pending-approval',
      approvalId: this.pending.card.approvalId,
      gate: this.pending.card.gate,
      toolName: this.pending.card.toolName,
      scope: this.pending.card.scope,
      requestedActionDigest: this.pending.envelope.requestedActionDigest,
      frozenContextHash: this.pending.envelope.frozenContextHash,
    });
    this.emit({
      kind: 'approval',
      at: nowIso(),
      attemptId: active.attemptId,
      requestId: active.requestId,
      summary: `Waiting for ${this.pending.card.gate} approval: ${this.pending.card.scope}`,
    });
  }

  private async attemptChangedFiles(active: { attemptId: string; requestId: string; conversationId: string }): Promise<boolean> {
    const cockpit = projectMissionCockpit(this.cockpitEvents, {
      requestId: active.requestId, attemptId: active.attemptId, running: false, terminal: true,
      pendingApproval: null, approvedApproval: this.approvedApproval, startedAt: this.missionStartedAt, nowMs: Date.now(),
    } as Parameters<typeof projectMissionCockpit>[1]);
    if ((cockpit.filesChanged?.length ?? 0) > 0) return true;
    try {
      const { artifacts } = await this.requireClient().listArtifacts(active.conversationId);
      return artifacts.some((artifact) => artifact.attemptId === active.attemptId && artifact.kind === 'file');
    } catch {
      return true; // cannot verify: keep the engine's own classification
    }
  }

  private async finishTurn(outcome: 'completed' | 'failed' | 'cancelled', detail?: string): Promise<void> {
    const active = this.active;
    if (!active || active.terminal) return;
    active.terminal = true;
    this.lastTurnOutcome = outcome;
    // D8: a failed local turn may mean Ollama went away; re-probe so the header
    // stops saying "Connected" when it is not (best effort, never blocks).
    if (outcome !== 'completed' && this.selectedInferenceProvider !== 'cloud') void this.refreshInstalledModels().catch(() => undefined);
    this.turnOutcomeKind = classifyTurnOutcomeKind({ outcome, mode: this.interactionMode });
    // "Repository updated" only with evidence that files changed in this
    // attempt (cockpit-observed paths or file artifacts) — a Q&A answered by
    // a mutation-capable engine is still just an answer.
    if (this.turnOutcomeKind === 'workspace_changed' && !(await this.attemptChangedFiles(active))) {
      this.turnOutcomeKind = 'answered';
    }
    this.pending = undefined;
    if (outcome === 'completed') {
      const content = await this.fetchAssistant(active.conversationId, active.tokenBuffer, active.startedAt);
      this.recordEvidence({ type: 'completed', attemptId: active.attemptId, requestId: active.requestId, content });
      this.emit({
        kind: 'result',
        at: nowIso(),
        attemptId: active.attemptId,
        requestId: active.requestId,
        summary: this.interactionMode === 'chat' ? 'Reply from Core conversation' : 'Final answer from Core conversation',
        text: content,
        clientOrigin: active.clientOrigin,
      });
      this.drainSubmissionQueue();
      this.afterTurnAdvance();
      return;
    }
    if (outcome === 'cancelled') {
      this.recordEvidence({ type: 'cancelled', attemptId: active.attemptId, requestId: active.requestId });
      this.emit({
        kind: 'cancelled',
        at: nowIso(),
        attemptId: active.attemptId,
        requestId: active.requestId,
        summary: 'Attempt cancelled by Core',
        clientOrigin: active.clientOrigin,
      });
      this.drainSubmissionQueue();
      this.afterTurnAdvance();
      return;
    }
    this.recordEvidence({ type: 'failed', attemptId: active.attemptId, requestId: active.requestId, detail });
    this.emit({
      kind: 'error',
      at: nowIso(),
      attemptId: active.attemptId,
      requestId: active.requestId,
      summary: detail ?? 'execution failed',
      clientOrigin: active.clientOrigin,
    });
    this.drainSubmissionQueue();
    this.afterTurnAdvance();
  }

  private afterTurnAdvance(): void {
    if (this.executingQueuedCommandId) return; // the queued run's own completion advances the queue
    setImmediate(() => {
      void this.advanceComposerQueue().catch((err) => this.options.log?.(`queue advance failed: ${(err as Error).message}`));
    });
  }

  private drainSubmissionQueue(): void {
    if (this.submissionQueue.length === 0) return;
    const next = this.submissionQueue.shift()!;
    setImmediate(async () => {
      try {
        const res = await this.submitTask(next.goal, next.workerId, next.voiceTurnId, next.clientOrigin, next.staged);
        next.resolve(res);
      } catch (err) {
        next.reject(err);
      }
    });
  }

  async getActiveConversationMessages(): Promise<Array<{ id: string; role: string; content: string; createdAt: string; model?: string; choices?: string[] }>> {
    const convId = this.selectedConversationId ?? this.voiceConversationId;
    if (!convId) return [];
    try {
      const client = this.requireClient();
      const res = await client.listMessages(convId, { limit: 200 });
      return (res.messages || []).map((m: any) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt,
        model: m.model,
        ...(m.choices?.length ? { choices: m.choices } : {}),
      }));
    } catch {
      return [];
    }
  }

  private async fetchAssistant(conversationId: string, fallback: string, afterTimestamp?: string): Promise<string> {
    try {
      const { messages } = await this.requireClient().listMessages(conversationId);
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.role === 'assistant' && msg.content.trim()) {
          // Never pick an internal truncation marker
          if (/^\s*\[(?:earlier message )?truncated\]\s*$/i.test(msg.content.trim())) continue;
          if (afterTimestamp && msg.createdAt && msg.createdAt < afterTimestamp) continue;
          return msg.content;
        }
      }
    } catch (err) {
      this.options.log?.(`failed to fetch durable assistant message: ${(err as Error).message}`);
    }
    return fallback;
  }

  private emit(event: DesktopActivityEvent): void {
    if (this.active && event.kind !== 'token' && event.summary !== 'token') {
      if (event.attemptId === this.active.attemptId) {
        this.cockpitEvents.push(event);
      }
    }
    if (event.kind !== 'token') {
      const conversationId = this.active && event.attemptId === this.active.attemptId
        ? this.active.conversationId
        : event.conversationId ?? null;
      this.workspaceActivity.observe(event, conversationId);
    }
    for (const listener of this.listeners) listener(event);
  }

  private recordEvidence(entry: Record<string, unknown>): void {
    const file = this.options.evidenceLogPath;
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: nowIso(), ...entry })}\n`, 'utf8');
  }
}

function emptyCommandQueueSnapshot(): CommandQueueSnapshot {
  return { active: null, confirming: null, waiting: [], recentTerminal: [] };
}

function mapCommandView(raw: Record<string, unknown>): CommandQueueItemView {
  return {
    id: String(raw.id ?? ''),
    ordinal: Number(raw.ordinal ?? 0),
    status: String(raw.status ?? 'waiting'),
    title: String(raw.title ?? ''),
    instruction: String(raw.instruction ?? ''),
    revision: Number(raw.revision ?? 1),
    confirmationToken: raw.confirmationToken == null ? null : String(raw.confirmationToken),
    confirmationExpiresAt: raw.confirmationExpiresAt == null ? null : String(raw.confirmationExpiresAt),
    dependsOnId: raw.dependsOnId == null ? null : String(raw.dependsOnId),
    outcome: raw.outcome == null ? null : String(raw.outcome),
    lastError: raw.lastError == null ? null : String(raw.lastError),
    postponedUntil: raw.postponedUntil == null ? null : String(raw.postponedUntil),
  };
}

function emptyWakeDiagnostics(): DesktopWakeDiagnostics {
  return {
    engineReady: false,
    captureActive: false,
    captureError: '',
    contextSampleRate: null,
    trackLabel: '',
    micRms: 0,
    framesReceived: 0,
    lastScore: 0,
    peakScore: 0,
    lastScoreAt: null,
    lastDetectedAt: null,
    lastDetectedScore: null,
    threshold: WAKE_SCORE_THRESHOLD,
    thresholdCrossings: 0,
    approachCount: 0,
    framesSinceReset: 0,
    readyForDetect: false,
    wakeDetectMs: null,
    lastInferenceMs: null,
    monitorStartedAt: null,
    recentScores: [],
  };
}

/** Narrows Core's full `CapabilityDispatchResult` (which carries whole
 * `ApprovalRecord`/`ToolInvocationRecord` objects — attempt ids, revisions,
 * digests) down to exactly what the Gmail renderer surface needs, so nothing
 * beyond a bounded, already-safe `output`/`presentation` string ever crosses
 * the IPC boundary. */
function toGmailActionResultView(result: CapabilityDispatchResult): DesktopGmailActionResult {
  switch (result.outcome) {
    case 'executed': {
      const output = result.toolInvocation.evidence?.output;
      return { outcome: 'executed', output: typeof output === 'string' ? output : JSON.stringify(output ?? '') };
    }
    case 'approval_required':
      return { outcome: 'approval_required', approvalId: result.approval.id, presentation: result.approval.presentation };
    case 'denied':
      return { outcome: 'denied', reason: result.reason };
    case 'unavailable':
      return { outcome: 'unavailable', reason: result.reason };
    case 'unknown_tool':
      return { outcome: 'unknown_tool' };
  }
}

function toImageGenerationResult(result: CapabilityDispatchResult): DesktopImageGenerationResult {
  switch (result.outcome) {
    case 'approval_required':
      return {
        outcome: 'approval_required', attemptId: result.attemptId,
        approvalId: result.approval.id, presentation: result.approval.presentation,
      };
    case 'executed': {
      const output = result.toolInvocation.evidence?.output;
      if (result.toolInvocation.status !== 'succeeded') {
        return { outcome: 'failed', attemptId: result.attemptId, reason: typeof output === 'string' ? output : 'Image generation failed' };
      }
      try {
        const parsed = JSON.parse(String(output ?? '{}')) as { artifactIds?: unknown; message?: unknown };
        const artifactIds = Array.isArray(parsed.artifactIds) ? parsed.artifactIds.filter((id): id is string => typeof id === 'string') : [];
        if (artifactIds.length === 0) return { outcome: 'failed', attemptId: result.attemptId, reason: 'Image generation returned no verified artifact' };
        return { outcome: 'executed', attemptId: result.attemptId, artifactIds, message: String(parsed.message ?? 'Image ready') };
      } catch {
        return { outcome: 'failed', attemptId: result.attemptId, reason: 'Image generation returned invalid evidence' };
      }
    }
    case 'denied': return { outcome: 'denied', attemptId: result.attemptId, reason: result.reason };
    case 'unavailable': return { outcome: 'unavailable', attemptId: result.attemptId, reason: result.reason };
    case 'unknown_tool': return { outcome: 'unavailable', attemptId: result.attemptId, reason: 'Image generation is unavailable in the running Core' };
  }
}

function toWeatherResult(result: CapabilityDispatchResult): DesktopWeatherResult {
  switch (result.outcome) {
    case 'approval_required':
      return {
        outcome: 'approval_required', attemptId: result.attemptId,
        approvalId: result.approval.id, presentation: result.approval.presentation,
      };
    case 'executed': {
      const output = result.toolInvocation.evidence?.output;
      if (result.toolInvocation.status !== 'succeeded') {
        return { outcome: 'failed', attemptId: result.attemptId, reason: typeof output === 'string' ? output : 'Weather lookup failed' };
      }
      return { outcome: 'executed', attemptId: result.attemptId, message: typeof output === 'string' ? output : 'Weather retrieved' };
    }
    case 'denied': return { outcome: 'denied', attemptId: result.attemptId, reason: result.reason };
    case 'unavailable': return { outcome: 'unavailable', attemptId: result.attemptId, reason: result.reason };
    case 'unknown_tool': return { outcome: 'unavailable', attemptId: result.attemptId, reason: 'Weather is unavailable in the running Core' };
  }
}

function compactCapabilityFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const compact = raw.replace(/\s+/g, ' ').trim() || 'Image generation failed';
  return compact.length > 500 ? `${compact.slice(0, 500)}…` : compact;
}

function emptyEverydayToolsSnapshot(): EverydayToolsSnapshot {
  return {
    timezone: hostTimezone(),
    alertsWhileClosed: true,
    alertsWhileClosedDetail:
      'Desktop alerts fire while Pandesh is running (window visible or hidden in the tray). Alerts do not fire after Quit, while the computer is asleep, or while the computer is off.',
    catalog: everydayToolCatalog(),
    notes: [],
    reminders: [],
    dueReminders: [],
    activeTimers: [],
  };
}

function mapReminderView(raw: Record<string, unknown>): EverydayToolsSnapshot['reminders'][number] {  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? ''),
    body: String(raw.body ?? ''),
    dueAt: String(raw.dueAt ?? ''),
    timezone: String(raw.timezone ?? 'UTC'),
    status: String(raw.status ?? 'scheduled') as EverydayToolsSnapshot['reminders'][number]['status'],
    notifiedAt: raw.notifiedAt == null ? null : String(raw.notifiedAt),
    overdue: Boolean(raw.overdue),
    overdueExplanation: raw.overdueExplanation == null ? null : String(raw.overdueExplanation),
  };
}

/** Core's daily-brief routine, narrowed to what the renderer needs. */
function mapDailyBriefRoutine(routine: {
  id: string;
  enabled: boolean;
  dailyTime: string;
  timezone: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  conversationId: string | null;
}): DesktopDailyBriefRoutine {
  return {
    id: routine.id,
    enabled: routine.enabled,
    dailyTime: routine.dailyTime,
    timezone: routine.timezone,
    nextRunAt: routine.nextRunAt,
    lastRunAt: routine.lastRunAt,
    conversationId: routine.conversationId,
  };
}

/** Cloud selection value meaning "Core's router picks the best approved free model per send". */
export const AUTO_FREE_CLOUD = 'auto::free';

function defaultDesktopDataDir(): string {  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'KarkeDikha', 'desktop');
  }
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg && xdg.trim()) return path.join(xdg, 'karkedikha', 'desktop');
  return path.join(os.homedir(), '.local', 'share', 'karkedikha', 'desktop');
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The version of the Core bundle this build ships, read from the packaged
 * app's own manifest. It is what the launcher compares against the running
 * Core to decide whether it must be replaced.
 */
function resolveBundledCoreVersion(productRoot: string): string {
  try {
    const pkgPath = path.join(productRoot, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // ignore
  }
  return '0.1.1';
}

function mapCoreState(state: string): DesktopSnapshot['coreState'] {  if (
    state === 'starting' ||
    state === 'connected' ||
    state === 'reconnecting' ||
    state === 'disconnected' ||
    state === 'unavailable' ||
    state === 'authentication_failed' ||
    state === 'incompatible' ||
    state === 'database_failed' ||
    state === 'start_failed'
  ) {
    return state;
  }
  return 'unavailable';
}

function summarizeArgs(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function toolOutput(metadata: Record<string, unknown> | undefined): string {
  if (!metadata) return '';
  const evidence = metadata['evidence'];
  const raw = typeof evidence === 'object' && evidence
    ? (evidence as Record<string, unknown>)['output']
    : metadata['output'];
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const compact = raw.replace(/\s+/g, ' ').trim();
  return compact.length > 240 ? `${compact.slice(0, 240)}…` : compact;
}

/** The bounded preview the tool published: relayed on a governed call's
 * completion, or inside a direct call's evidence. */
/** The content-free facts of a live-activity event: numbers, a phase name, a clipped Core reason. Nothing else is copied. */
export function liveActivityDetail(metadata: Record<string, unknown> | undefined): DesktopActivityEvent['detail'] {
  if (!metadata) return undefined;
  const out: NonNullable<DesktopActivityEvent['detail']> = {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const word = (v: unknown) => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : undefined);
  if (num(metadata['pass']) !== undefined) out.pass = num(metadata['pass']);
  if (word(metadata['phase'])) out.phase = word(metadata['phase']);
  if (num(metadata['toolCalls']) !== undefined) out.toolCalls = num(metadata['toolCalls']);
  if (num(metadata['textChars']) !== undefined) out.textChars = num(metadata['textChars']);
  if (typeof metadata['reasoned'] === 'boolean') out.reasoned = metadata['reasoned'];
  if (typeof metadata['ok'] === 'boolean') out.ok = metadata['ok'];
  if (num(metadata['durationMs']) !== undefined) out.durationMs = num(metadata['durationMs']);
  if (word(metadata['kind'])) out.kind = word(metadata['kind']);
  if (word(metadata['to'])) out.to = word(metadata['to']);
  const reason = metadata['failureReason'] ?? metadata['reason'];
  if (typeof reason === 'string' && reason.trim()) out.reason = reason.replace(/\s+/g, ' ').trim().slice(0, 240);
  const label = toolStepLabel(metadata['toolName'], metadata['argsSummary']);
  if (label) out.label = label;
  // Harness slice (Build 257): the plan the assistant wrote for the person — its own short step phrases, bounded.
  if (Array.isArray(metadata['plan'])) {
    const plan = (metadata['plan'] as unknown[]).slice(0, 10).flatMap((raw) => {
      const item = raw as { content?: unknown; status?: unknown };
      const content = typeof item?.content === 'string' ? item.content.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const status = item?.status === 'completed' || item?.status === 'in_progress' ? item.status : 'pending';
      return content ? [{ content, status: status as 'pending' | 'in_progress' | 'completed' }] : [];
    });
    if (plan.length) out.plan = plan;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Build 248: what a running tool step does, in a few words, from a whitelist of argument fields (search term, file or
 * folder NAME, line range). Never file contents or full paths; anything else keeps the tool's name.
 */
export function toolStepLabel(toolName: unknown, args: unknown): string | undefined {
  // Build 248 review: search terms and file names reach the UI, so they go through the credential redaction.
  const label = rawToolStepLabel(toolName, args);
  return label === undefined ? undefined : redactSecrets(label);
}
function rawToolStepLabel(toolName: unknown, args: unknown): string | undefined {
  if (typeof toolName !== 'string' || !args || typeof args !== 'object') return undefined;
  const a = args as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim() : undefined);
  const q = (v: unknown) => { const s = str(v); return s ? `"${s.length > 50 ? `${s.slice(0, 50)}…` : s}"` : undefined; };
  const base = (v: unknown) => { const s = str(v); return s ? s.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : undefined; };
  const where = (v: unknown) => { const list = Array.isArray(v) ? v : []; const names = list.map(base).filter(Boolean).slice(0, 2); return names.length ? ` in ${names.join(', ')}` : ''; };
  switch (toolName) {
    case 'search_content': return q(a.pattern) ? `Searching inside files for ${q(a.pattern)}${where(a.searchRoots)}` : undefined;
    case 'find_files': return q(a.pattern) ? `Finding files ${q(a.pattern)}${where(a.searchRoots)}` : undefined;
    case 'search_files': return q(a.query) ? `Looking for files named ${q(a.query)}${where(a.searchRoots)}` : undefined;
    case 'read_file': {
      if (Array.isArray(a.files)) return `Reading ${a.files.length} files`;
      const f = base(a.filePath ?? a.path);
      if (!f) return undefined;
      const range = typeof a.startLine === 'number' ? ` (lines ${a.startLine}${typeof a.endLine === 'number' ? `-${a.endLine}` : ''})` : '';
      return `Reading ${f}${range}`;
    }
    case 'list_directory': { const d = base(a.dirPath ?? a.path); return d ? `Listing ${d}` : undefined; }
    case 'write_file': { const f = base(a.filePath ?? a.path); return f ? `Writing ${f}` : undefined; }
    case 'web_research': return q(a.query) ? `Searching the web for ${q(a.query)}` : undefined;
    default: return undefined;
  }
}

function toolActivity(metadata: Record<string, unknown> | undefined): DesktopActivityEvent['activity'] {
  const evidence = metadata?.['evidence'];
  const raw = metadata?.['activity']
    ?? (typeof evidence === 'object' && evidence ? (evidence as Record<string, unknown>)['activity'] : undefined);
  return sanitizeToolActivity(raw);
}

/** Core's structured check evidence, when this event carries it. Records
 * written before Core persisted it simply have none. */
function toolCheck(metadata: Record<string, unknown> | undefined): DesktopActivityEvent['check'] {
  const evidence = metadata?.['evidence'];
  const check = typeof evidence === 'object' && evidence
    ? (evidence as Record<string, unknown>)['check']
    : undefined;
  if (!check || typeof check !== 'object') return undefined;
  const kind = (check as Record<string, unknown>)['kind'];
  const status = (check as Record<string, unknown>)['status'];
  if (typeof kind !== 'string' || typeof status !== 'string') return undefined;
  return check as DesktopActivityEvent['check'];
}

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLocalCoreWorker(workerId: string): boolean {
  return workerId === 'local-core';
}

/** Whether two workspace selections name the same folder (null means no workspace). */
function sameFolder(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}
