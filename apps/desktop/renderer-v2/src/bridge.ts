/**
 * The only way the v2 renderer reaches Pandesh: the existing preload bridge
 * (`window.desktop`, apps/desktop/src/preload.ts). No network access. Types are
 * the subset of apps/desktop/src/ipc.ts the v2 surfaces read.
 */
import { useEffect, useRef, useState } from 'react';
import type { PermissionMode, PermissionState } from './composerModel';
import type { GmailStatus } from './googleModel';
import type { FolderCheck, FolderMention, RecentWorkspace, WorkspaceAccess, WorkspaceView } from './folderModel';
import type { WorkshopCommand, WorkshopSummary } from '../../../../core/shared/workshop/model';
import type { Scene3D } from '../../../../core/shared/workshop/scene3d';
import type { SelectionRef } from '../../../../core/shared/selectionRef';
import type { AvatarPropFiles } from './avatar/propModel';
import type { AppData, AppSpec } from '../../../../core/shared/appSpec';
import type { SimulationSpec } from '../../../../core/shared/workshop/simulation';
import type { VideoRecipe } from '../../../../core/shared/workshop/video';

export type { WorkshopSummary, WorkshopCommand };
/** One workshop version's content, verified and re-validated by the host before the window sees it. */
export type WorkshopContent =
  | { type: '3d'; artifactId: string; scene: Scene3D }
  | { type: 'image'; artifactId: string; dataUrl: string }
  | { type: 'video'; artifactId: string; fileUrl: string; recipe: VideoRecipe | null }
  | { type: 'design'; artifactId: string; html: string }
  | { type: 'simulation'; artifactId: string; spec: SimulationSpec };
export type WorkshopCommandEvent = WorkshopCommand & { conversationId: string | null };

export type ApprovalResolution = 'approved' | 'rejected';

export interface StopStateView { active: boolean; reason: string | null; activatedAt: string | null; activatedBy: string | null }
export interface ApprovalCard { approvalId: string; gate: string; toolName: string; scope: string; paths: string[]; detail: string; conversationId?: string }

export interface ArtifactView { id: string; conversationId: string | null; kind: 'image' | 'video' | 'document' | 'file'; title: string; mimeType: string; fileName: string; byteSize: number; source: string; createdAt: string; availability: 'ready' | 'missing' | 'changed' | 'unreadable' }
export interface ToolPreview { kind: string; personalApp?: { appId: string; title: string }; spell?: { spellId: string; title: string }; proof?: { proofId: string; title: string }; title?: string; url?: string; path?: string; artifactIds?: string[]; excerpt?: string; diff?: string; command?: string; exitCode?: number | null; timedOut?: boolean; durationMs?: number; tests?: { passed?: number; failed?: number; skipped?: number; total?: number; line: string }; items?: Array<{ title: string; meta?: string; ref?: { kind: 'drive' | 'mail' | 'event'; id: string; link?: string } }> }
export interface WorkspaceActivity { id: string; conversationId: string | null; taskId: string | null; capability?: string; kind?: string; title?: string; state: 'running' | 'completed' | 'failed' | 'cancelled'; startedAt?: string; endedAt?: string | null; detail?: string | null; preview?: ToolPreview | null; [k: string]: unknown }

export interface VoiceSettings {
  engine: 'piper' | 'pocket' | 'voicestudio' | 'kokoro';
  /** Build 291: Kokoro (CPU, British voices). */
  kokoroVoice: string;
  kokoroVoices: string[];
  kokoroBlocker: string;
  speechRate: number;
  voiceStudioService: { state: 'unknown' | 'ready' | 'starting' | 'not_registered' | 'failed'; detail: string; registered: boolean; home: string | null };
  voiceStudioVoice: string | null;
  voiceStudioReachable: boolean | null;
  voiceStudioUrl: string;
  persona: 'standard' | 'butler';
  lastSpokenEngine: string | null;
}

export interface AttemptJudgement { status: string; resultStatus?: string; resultReason?: string | null; outcome?: { state: string; cause: string | null; reason: string | null } }

export interface Snapshot {
  coreState: string;
  coreDetail?: string;
  model: string | null;
  modelIsAuto: boolean;
  /** Build 242: Core's measured-routing mode; Auto reads "measured" only for 'on'. */
  autoRouting?: 'off' | 'shadow' | 'on';
  modelServerReachable?: boolean | null;
  provider: string;
  selectedInferenceProvider: string;
  attemptId: string | null;
  running: boolean;
  awaitingApproval: boolean;
  pendingApproval: ApprovalCard | null;
  pendingImageApproval?: { approvalId: string; presentation: Record<string, unknown> | null; request?: { prompt: string; toolName?: string } } | null;
  pendingWeatherApproval?: { approvalId: string; presentation: Record<string, unknown> | null } | null;
  internetOn?: boolean;
  workspaceActivities: WorkspaceActivity[];
  lastTurnOutcome: 'completed' | 'failed' | 'cancelled' | null;
  turnOutcomeKind: string | null;
  blockedReason: string | null;
  selectedConversationId: string | null;
  /** Phase 0: which window last chose the selected conversation; the other window keeps showing its own. */
  selectedBy?: 'main' | 'companion' | `capsule:${string}`;
  selectedAgentId?: string | null;
  activeConversationId: string | null;
  contextEnvelope?: number | null;
  speaking: boolean;
  voiceMode: boolean;
  localSpeech?: { state?: string; ready?: boolean; detail?: string; [k: string]: unknown };
  /** Spoken-reply engine readiness (host probe). */
  localSpeechResponse?: { capability: string; engine: string | null; blocker: string; voices: string[] };
  /** Build 260: spoken-reply engine, Voice Studio voice and reply persona. */
  voiceSettings?: VoiceSettings;
  /** Installed Ollama model names for the model menu. */
  installedModels?: string[];
  /** Free cloud providers (off by default); `selectedModel` is `<provider>::<model>`. */
  cloud?: {
    selectedModel?: string | null;
    providers?: Array<{ id: string; displayName?: string; enabled?: boolean; configured?: boolean; privacyWarning?: string | null }>;
    listings?: Record<string, { pool?: Array<{ id: string; displayName?: string; vision?: boolean | 'unknown'; tools?: boolean | 'unknown' }> }>;
    [k: string]: unknown;
  } | null;
  /** The selected workspace folder, if any (Auto's workspace categories are bound to it). */
  folder?: string | null;
  /** The workspace folder with what Pandesh may do there (read only, or read and write). */
  workspace?: WorkspaceView | null;
  /** Folders used before, newest first, with the access last chosen for each. */
  recentWorkspaces?: RecentWorkspace[];
  /** Ask / Auto / Plan only for the selected conversation (or the next new one). Core stores and enforces it. */
  permission?: PermissionState;
  /** Google (Gmail, Calendar) connection status, non-secret. */
  gmail?: GmailStatus;
  /** Everyday Tools catalog: Calendar counts as connected only when Core verified it with a live read. */
  everydayTools?: { catalog?: Array<{ id: string; connectorState?: string; availability?: string }>; [k: string]: unknown };
  modelNote?: string | null;
  /** Files waiting in the composer for the next message (host-staged; no paths). */
  stagedAttachments?: Array<{ id: string; name: string; byteSize: number; kind: 'text' | 'image' | 'document' | 'audio'; mimeType?: string }>;
  /** openWakeWord readiness and the enable / mute preference (the host detects; the page feeds it microphone frames). */
  wakeWord?: WakeWordStatus;
  /** What the host's detector has received (frames, warm-up, capture errors). */
  wakeDiagnostics?: WakeDiagnostics;
  speechInterrupt?: { buttonStop?: boolean; spokenBargeIn?: boolean; spokenBargeInBlocker?: string };
}

export interface WakeWordStatus { capability: string; engine?: string | null; blocker?: string; phrase?: string; enabled: boolean; muted: boolean }
export interface WakeDiagnostics { engineReady?: boolean; captureActive?: boolean; captureError?: string; framesReceived?: number; readyForDetect?: boolean; [k: string]: unknown }
export interface WakeCaptureMeta { captureActive?: boolean; captureError?: string; rms?: number; sampleRate?: number; contextSampleRate?: number; framesEmitted?: number; trackLabel?: string }
/** Host voice events: wake_detected, wake_state, wake_score, speaking, speak_stopped, speak_finished, speak_failed. */
export interface VoiceEvent { kind: string; score?: number; wakeDetectMs?: number | null; inferenceMs?: number; framesReceived?: number; enabled?: boolean; muted?: boolean; [k: string]: unknown }

export interface TranscriptMessage { id: string; role: 'user' | 'assistant' | 'system'; content: string; createdAt: string; model?: string | null; provider?: string | null; attachments?: Array<{ id: string; name: string; kind: 'text' | 'image' | 'document' | 'audio'; byteSize: number }>; /** Likely answers to the question the last message ends with. */ choices?: string[] }
export interface ConversationEntry { id: string; title: string | null; preview: string | null; state: string; updatedAt: string; archivedAt: string | null; pinnedAt: string | null }
export interface ActivityEvent {
  kind: string; at: string; conversationId?: string; messageRole?: string; attemptId?: string; eventType?: string; toolName?: string; summary: string; text?: string;
  /** For `navigate`: the place the assistant asked this window to open (navigate_to). */
  navigation?: { id: string; destination: string; target: string; label: string; surface: 'v2' | 'classic' };
  /** For `open_skills`: the filter the host asked the Skills section to show ("today"). */
  skillsFilter?: string;
  /** For `workshop_command`: a view command Core asked the Workshop to carry out (confirm with confirmWorkshopCommand). */
  workshopCommand?: WorkshopCommandEvent;
  /** For `workshop_changed` / `workshop_progress`: which workshop, and the real stage reported. */
  workshop?: { workshopId: string | null; artifactId?: string | null; stage?: string; index?: number; total?: number };
}
export interface TaskRow {
  attemptId: string; requestId: string; conversationId: string | null; kind: string; status: string; title: string;
  provider: string | null; model: string | null; worker: string; activity: string; createdAt: string; startedAt: string | null;
  completedAt: string | null; elapsedMs: number; lastEventAt: string | null; lastEventType: string | null; cancelRequestedAt: string | null;
  failureReason: string | null; cancellable: boolean; live: boolean; leaseExpiresAt: string | null; interrupted: boolean;
  resultStatus?: string; resumable?: boolean;
  /** P7: the job receipt's state and one line (chat tasks too); absent for a plain answer. */
  receipt?: { state: string; line: string };
}
export interface QueuedCommand { id: string; instruction?: string; title?: string; state?: string; [k: string]: unknown }
export interface BriefAction { kind: string; label: string; approvalId?: string; attemptId?: string; conversationId?: string; artifactId?: string }
export interface BriefItem { id: string; kind: string; stance: string; title: string; detail: string; state: string; at: string; source: { kind: string; label: string; checkedAt: string }; actions: BriefAction[] }
export interface Brief { generatedAt: string; home: BriefItem[] }

/** ChatGPT connector as the host reports it (ipc.ts ChatgptConnectorView). Never the tunnel key. */
export interface ChatgptConnectorView { state: 'off' | 'needs-setup' | 'needs-key' | 'starting' | 'running' | 'degraded' | 'failed'; detail: string; enabled: boolean; keyConfigured: boolean; keyHint: string | null; tunnelId: string; clientPath: string; gatewayPath: string; tunnelReachable: boolean; activePairings: number; lastError: string | null; lastFailure: { at: string; message: string } | null; core: { reachable: boolean; port: number | null; profile: string; production: boolean; build: string | null }; recentLog: string[]; gatewaySource: 'packaged-verified' | 'development-path' | 'tampered' | 'missing' }

/** Who can reach Pandesh Mobile (ipc.ts MobileAccessMode). */
export type MobileAccess = 'off' | 'lan' | 'tailscale';
export interface MobileDevice { id: string; name: string; pairedAt: string; lastSeenAt: string | null; connected: boolean }
/** Phone pairing as the host reports it (ipc.ts MobilePairingView). Never a session token. */
export interface MobilePairing {
  code: string;
  codeExpiresAt: string | null;
  port: number;
  ip: string;
  url: string;
  secureUrl: string | null;
  secure: { state: 'ready' | 'not-installed' | 'not-running' | 'not-serving' | 'funnel' | 'error' | 'unchecked'; url: string | null; detail: string; forwards?: number[] };
  localUrl: string;
  access: MobileAccess;
  pairedCount: number;
  connectedClients: number;
  listening: boolean;
  devices: MobileDevice[];
  pairingPausedUntil: string | null;
}


/** Free-model registry as the host returns it (no key values anywhere). */
export interface RegistryModelView { key: string; modelId: string; sources: string[]; status: string; statusReasons: string[]; limits: { contextTokens?: number; outputTokens?: number } }
export interface RegistryProviderView {
  id: string; displayName: string; hasAdapter: boolean; status: string; statusReasons: string[]; conflicts: string[];
  sources: Array<{ source: string; key: string; lastVerified?: string }>; requiresKey: boolean; keyUrl?: string; docsUrl?: string;
  training: string; freeKind: string; models: RegistryModelView[];
  health: { checkedAt: string; ok: boolean; errorClass: string | null; latencyMs: number; freeModels: number } | null;
}
export interface QualificationView {
  providerId: string; modelId: string; modelVersion?: string; suiteVersion: string; ranAt: string;
  capabilities: Record<string, boolean>; results: Array<{ id: string; outcome: string; latencyMs: number; detail: string }>;
}
export interface FreeModelsState {
  registry: {
    generatedAt: string | null;
    counts: { providers: number; models: number; modelsByStatus: Record<string, number> };
    lastReport: { summary: string; errors: string[] } | null;
    preferences: { autoProviders: string[]; disabledProviders: string[]; preferredOrder: string[]; fallbackOnRateLimit: boolean };
    exhaustedProviders: string[];
    providers: RegistryProviderView[];
    qualifications: QualificationView[];
    sources: Array<{ name: string; license: string; repository: string; fetch: { fetchedAt: string; carriedOver: boolean; error?: string } | null }>;
    unimportedSources: Array<{ name: string; license: string; reason: string }>;
    schedule: { enabled: boolean; dailyTime: string } | null;
  };
  credentials: { backend: string; status: Record<string, { configured: boolean; source: string | null; hint: string | null }>; legacyOnly: string[] };
}

export interface AppMetadata { productName: string; version: string; buildNumber: number | null; buildKind: 'release' | 'development'; releaseChannel: string; commit: string | null; builtAt: string | null; coreVersion: string | null; coreVersionMismatch: boolean }
export interface UpdateStatus { available: boolean; installedRevision: number | null; version: string; lastResult: { status: 'success' | 'rolled_back' | 'aborted' | 'rollback_failed'; at: string; acknowledged: boolean; reason?: string; revision?: number; attemptedRevision?: number } | null }

export interface DesktopApi {
  getSnapshot(): Promise<Snapshot | null>;
  /** Phone pairing: the code and links, a new code, forget a phone, who may connect, resume paused pairing. */
  getMobilePairing(): Promise<MobilePairing>;
  rotateMobilePairingCode(): Promise<MobilePairing>;
  forgetMobileDevice(id: string): Promise<MobilePairing>;
  setMobileAccess(mode: MobileAccess): Promise<MobilePairing>;
  /** Build 260: spoken-reply engine, Voice Studio voice and reply persona. */
  setVoiceSettings(patch: { engine?: VoiceSettings['engine']; voiceStudioVoice?: string | null; persona?: VoiceSettings['persona']; kokoroVoice?: string; speechRate?: number }): Promise<VoiceSettings>;
  /** Build 291: one click lets Pandesh start Voice Studio; restart it; hear a voice before choosing it. */
  setUpVoiceStudio(): Promise<VoiceSettings>;
  restartVoiceStudio(): Promise<VoiceSettings>;
  previewVoice(input: { engine?: VoiceSettings['engine']; voice?: string; text?: string }): Promise<{ wavBase64: string; engine: string; synthesizeMs: number }>;
  resumeMobilePairing(): Promise<MobilePairing>;
  getChatgptConnector(): Promise<ChatgptConnectorView>;
  setChatgptConnectorKey(key: string): Promise<ChatgptConnectorView>;
  clearChatgptConnectorKey(): Promise<ChatgptConnectorView>;
  setChatgptConnectorSetup(setup: { tunnelId?: string; clientPath?: string; gatewayPath?: string }): Promise<ChatgptConnectorView>;
  setChatgptConnectorEnabled(enabled: boolean): Promise<ChatgptConnectorView>;
  chatgptConnectorPairingCode(): Promise<{ code: string; expiresAt: string }>;
  disconnectChatgptConnector(): Promise<{ revoked: number; errors: number; view: ChatgptConnectorView }>;
  /** `voiceTurnId` marks a message that was spoken (the transcript of a voice turn). */
  /** `conversationId` (Phase 0): the conversation the sending window shows (null: a new chat); the host puts the message there. */
  /** Takes back this window's message while it waits for another chat's task (host/sendLine.ts). */
  takeBackSend?(): Promise<boolean>;
  submitTask(goal: string, worker?: string, voiceTurnId?: string, cloudApproved?: boolean, conversationId?: string | null): Promise<{ attemptId: string; requestId: string; model: string; routed?: string }>;
  /** Composer attachments: the host opens the file dialog, stages dropped or pasted bytes, and removes a staged file. */
  pickAttachments(): Promise<{ cancelled: boolean; errors: string[] }>;
  stageAttachmentBytes(name: string, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }>;
  removeAttachment(id: string): Promise<void>;
  /** A local model name, `__auto__`, or `<provider>::<model>` for a free cloud model. */
  selectModel(model: string): Promise<Snapshot | null>;
  listModels(): Promise<string[]>;
  setPermissionMode(mode: PermissionMode, grant?: { categories: string[]; expiresInMinutes: number; windowTitle?: string }): Promise<Snapshot>;
  /** The globe next to the message box. Off: Core refuses everything online for the next messages. */
  setInternet?(on: boolean): Promise<Snapshot>;
  revokeAuthorization(id: string): Promise<Snapshot>;
  /** Build 262: Auto on the current workspace folder, and read-only "Search this PC". */
  setFolderAuto(on: boolean): Promise<Snapshot>;
  /** The one-time offer to turn Auto on for folders already authorized for reading and writing: null when there is nothing to show. */
  folderAutoMigrationPlan(): Promise<{ folders: string[] } | null>;
  answerFolderAutoMigration(turnOn: boolean): Promise<{ turnedOn: string[]; failed: Array<{ folder: string; error: string }>; snapshot: Snapshot }>;
  setReadPc(on: boolean): Promise<Snapshot>;
  setFullAccess(on: boolean): Promise<Snapshot>;
  /** Google: the same calls the Classic Google card makes. */
  connectGmail(): Promise<GmailStatus>;
  cancelGoogleConnect(): Promise<GmailStatus>;
  /** Build 258: several Google accounts. */
  addGoogleAccount(): Promise<GmailStatus>;
  /** Build 261: turn Drive/Tasks on for one account (a Google consent in the browser). */
  enableGoogleServices(accountEmail: string, services: Array<'drive' | 'tasks'>): Promise<{ status: GmailStatus; enabled: Array<'drive' | 'tasks'>; declined: Array<'drive' | 'tasks'>; lost: string[] }>;
  renameGoogleAccount(accountEmail: string, label: string): Promise<GmailStatus>;
  removeGoogleAccount(accountEmail: string): Promise<GmailStatus>;
  retryGmailProbe(): Promise<GmailStatus>;
  disconnectGmail(): Promise<GmailStatus>;
  allowInboxOrganization(): Promise<GmailStatus>;
  /** Grants Pandesh Gmail/Calendar access for the account that is already signed in (through the host). */
  allowGoogleAccess(): Promise<GmailStatus>;
  saveGoogleOAuthClient(clientId: string, clientSecret: string): Promise<GmailStatus>;
  clearGoogleOAuthClient(): Promise<GmailStatus>;
  importGoogleOAuthClientFile(): Promise<{ cancelled: boolean; status?: GmailStatus }>;
  /** Tells Core whether this window opened the place the assistant asked for (navigate_to). */
  confirmNavigation(navigationId: string, ok: boolean, detail?: string, surface?: 'v2' | 'classic'): Promise<{ recorded: boolean }>;
  cancel(): Promise<void>;
  cancelTask(attemptId: string): Promise<{ requested: boolean }>;
  /** Takes a waiting command out of the queue. */
  skipCommand(id: string): Promise<unknown>;
  /** Stop-all (B-06): Core's persisted "stopped by the owner" state, the owner's stop, and the owner's resume. */
  getStopState(): Promise<StopStateView>;
  /** The user's global Stop / Pause keys for PC operation: whether each is registered, and why not. Null before the host is ready. */
  getOperatorHotkeys(): Promise<{ stop: { label: string; registered: boolean; error?: string }; pause: { label: string; registered: boolean; error?: string }; paused: boolean } | null>;
  stopEverything(): Promise<StopStateView>;
  resumeEverything(): Promise<StopStateView>;
  resumeTask(attemptId: string): Promise<{ attemptId: string }>;
  resolveApproval(approvalId: string, resolution: ApprovalResolution, options?: { rememberFolder?: boolean }): Promise<void>;
  resolveAssistantApproval(approvalId: string, resolution: ApprovalResolution): Promise<{ status: string }>;
  resolveImageApproval(approvalId: string, resolution: ApprovalResolution): Promise<unknown>;
  resolveWeatherApproval(approvalId: string, resolution: ApprovalResolution): Promise<unknown>;
  listConversations(includeArchived?: boolean): Promise<ConversationEntry[]>;
  openConversation(id: string, select?: boolean): Promise<{ conversation: ConversationEntry; messages: TranscriptMessage[] }>;
  newConversation(): Promise<void>;
  /** Build 249: Home's System panel (systemModel.ts reads it). */
  getDashboard(): Promise<import('./systemModel').DashboardData>;
  /** First-run setup (firstRunModel.ts reads it): Core's readiness plus whether the person finished setup. */
  getSetupReadiness(): Promise<{ readiness: import('./firstRunModel').SetupReadiness; setupCompletedAt: string | null; isNewProfile: boolean }>;
  markSetupComplete(done: boolean): Promise<{ setupCompletedAt: string | null }>;
  /** Creates Documents\Pandesh and returns its path (the wizard's suggested workspace). */
  createDefaultWorkspaceFolder(): Promise<string>;
  /** First-run setup calls to Core's host-only /v1/setup/* routes (connect an engine, starter models, download). */
  /** Setup Doctor: findings (what is missing, why, fix), detected tools and hardware. Read-only. */
  setupDiagnosis(): Promise<{ findings: import('./firstRunModel').SetupFinding[]; tools: unknown[]; hardware: Record<string, unknown> }>;
  setupCall(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<unknown>;
  /** Core's judgement of an attempt (outcome.state === 'verified' is the only "done and checked"). */
  getAttemptJudgement(attemptId: string): Promise<AttemptJudgement>;
  /** Writes a sanitized diagnostics zip where the person chooses (nothing is sent anywhere). */
  saveDiagnostics(): Promise<{ saved: boolean; path?: string }>;
  getTaskOverview(): Promise<{ tasks: TaskRow[]; queued: QueuedCommand[] }>;
  getAssistantBrief(options?: { external?: boolean }): Promise<Brief>;
  retryCoreConnection(): Promise<Snapshot | null>;
  household(action: string, args?: Record<string, unknown>): Promise<unknown>;
  /** The Skills section: catalog, inspect, enable/disable, promote/demote, delete/restore, export, learning mode. */
  skills(action: string, args?: Record<string, unknown>): Promise<unknown>;
  openExternalUrl(url: string): Promise<{ opened: boolean }>;
  /** Writes text to the clipboard from the host. The app window grants pages no clipboard permission, so
   *  `navigator.clipboard` is refused there. */
  copyToClipboard?(text: string, html?: string): Promise<{ copied: boolean }>;
  listArtifacts(conversationId?: string): Promise<ArtifactView[]>;
  loadArtifactPreview(artifactId: string): Promise<{ artifact: ArtifactView; dataUrl: string; fileUrl?: string }>;
  openArtifactFile(artifactId: string): Promise<{ opened: boolean }>;
  openArtifactFolder(artifactId: string): Promise<{ opened: boolean }>;
  openWorkspaceFolder(): Promise<{ opened: boolean }>;
  /** Build 287: a local folder or app star (by galaxy id). */
  openGalaxyItem(id: string): Promise<{ opened: boolean }>;
  /** The native folder dialog only: the chosen folder, or null. Changes nothing. */
  chooseFolder(options?: { title?: string; purpose?: 'workspace' | 'second_brain' }): Promise<{ folder: string } | null>;
  /** Whether a folder can be the workspace, and what the person should know first. */
  checkWorkspaceFolder(folder: string): Promise<FolderCheck>;
  /** The person's answer on the folder card: this folder, with Read (required) and Write as ticked. */
  useWorkspace(folder: string, access: { read: boolean; write: boolean }, source: 'picker' | 'chat' | 'recent'): Promise<Snapshot | null>;
  setWorkspaceAccess(access: WorkspaceAccess): Promise<Snapshot | null>;
  clearFolder(): Promise<Snapshot | null>;
  /** A message that names a folder (not the workspace) by its full path, or null. */
  inspectFolderMention(text: string): Promise<FolderMention | null>;
  /** The Workshop (core/shared/workshop): every write goes to Core, which keeps every version. */
  listWorkshops(conversationId?: string | null, scope?: 'recent'): Promise<WorkshopSummary[]>;
  loadWorkshopVersion(artifactId: string): Promise<WorkshopContent>;
  focusWorkshop(conversationId: string, workshopId: string | null, artifactId: string | null, open: boolean): Promise<{ recorded: boolean }>;
  confirmWorkshopCommand(commandId: string, ok: boolean, detail?: string, state?: Record<string, unknown>): Promise<{ recorded: boolean }>;
  saveWorkshopEdit(workshopId: string, parentArtifactId: string, conversationId: string | null, change: unknown[] | { set?: Record<string, unknown>; adjust?: Record<string, unknown> }): Promise<{ artifactId: string }>;
  exportWorkshopGlb(workshopId: string, sourceArtifactId: string, conversationId: string | null, bytes: Uint8Array, expectedNodes: string[]): Promise<{ verified: boolean; artifactId: string | null; checks: string[]; byteSize: number }>;
  saveWorkshopFile(artifactId: string): Promise<{ saved: boolean; path: string | null }>;
  /** A short-lived pandesh-preview: URL for a Design page (served from memory, sandboxed, no network). */
  designPreview(artifactId: string): Promise<{ url: string; nonce: string; expiresAt: string; warnings: string[] }>;
  /** Saves the picture a 3D scene page rendered of itself, for the check of that scene. */
  saveSceneShot(artifactId: string, dataUrl: string, view: string | null): Promise<{ path: string; bytes: number }>;
  /** Settings → Diagnostics and Updates: the host's own reports (no credentials in either). */
  getAppMetadata(): Promise<AppMetadata>;
  getDiagnosticsReport(): Promise<string>;
  getUpdateStatus(): Promise<UpdateStatus>;
  /** Opens the host's file dialog for a Pandesh update package and verifies it before anything changes. */
  startUpdate(): Promise<{ status: 'cancelled' | 'rejected' | 'blocked' | 'unavailable' | 'applying'; message: string }>;
  acknowledgeUpdateResult(): Promise<void>;
  /** The panda avatars found in the owner's private avatar folder (none when it is missing). Absent outside the desktop app. */
  listAvatars?(): Promise<AvatarEntry[]>;
  /** One panda's GLB bytes by lineup number ("21"), or null. The desktop panda asks for its own trimmed model. */
  loadAvatar?(id: string, purpose?: 'stage' | 'companion'): Promise<Uint8Array | null>;
  /** What that panda holds (a small GLB, where it sits in the paw, clips made for it), or null: then he has nothing in his paw. */
  loadAvatarProp?(id: string): Promise<AvatarPropFiles | null>;
  /** This window's voice state, so the desktop panda can show listening and speaking. */
  reportVoiceState?(state: string, source?: string): Promise<void>;
  /** The desktop panda's own window (refused from any other window). */
  companionGetState?(): Promise<CompanionView | null>;
  companionSetPanel?(open: boolean): Promise<CompanionView>;
  companionDrag?(dx: number, dy: number): Promise<void>;
  companionDrop?(): Promise<CompanionView>;
  companionSetIgnoreMouse?(ignore: boolean): Promise<void>;
  companionSetBusy?(busy: boolean): Promise<void>;
  companionMenu?(): Promise<void>;
  companionOpenMain?(): Promise<void>;
  /** Bonus: dismiss the one-time drag-and-tap hint (the host persists it; the page calls this on first drag/tap or the ✕). */
  companionHintDismissed?(): Promise<void>;
  onCompanionState?(listener: (view: CompanionView) => void): () => void;
  /** Task Capsules (apps/desktop/src/host/capsuleWindows.ts): floating chat windows, one per conversation. capsuleOpen works from the main window, the panda and a capsule; the rest only from a capsule's own window. */
  capsuleOpen?(conversationId: string | null): Promise<string | null>;
  capsuleGetState?(): Promise<CapsuleView | null>;
  capsuleMinimize?(): Promise<CapsuleView | null>;
  capsuleExpand?(): Promise<CapsuleView | null>;
  capsuleClose?(): Promise<void>;
  capsuleSetConversation?(conversationId: string | null, title: string): Promise<CapsuleView | null>;
  /** Read-only: is an approval waiting in THIS capsule's conversation (the host looks the conversation up by sender)? */
  capsulePendingApproval?(): Promise<CapsulePendingApproval | null>;
  /** Brings the main window forward. Does not select anything; call openConversation(id, true) first from an explicit click. */
  capsuleOpenMain?(): Promise<void>;
  onCapsuleState?(listener: (view: CapsuleView) => void): () => void;
  /** Personal apps (core/runtime/personalApps.ts): open one in its own capsule (idempotent per app), list, read, and replace one table's rows against a revision. */
  capsuleOpenApp?(appId: string): Promise<string | null>;
  /** Spell Forge: the one Spells capsule, and its owner-side actions (host checks the sender and the picked folders). */
  capsuleOpenSpells?(): Promise<string | null>;
  spellCall?(action: 'list' | 'get' | 'activate' | 'deactivate' | 'preview' | 'run' | 'undo', args?: Record<string, unknown>): Promise<unknown>;
  spellPickFolder?(): Promise<string | null>;
  loadPortrait?(id: string): Promise<string | null>;
  capsuleOpenPanel?(panel: 'spells' | 'proofs' | 'watches' | 'multiverse' | 'decisions' | 'observer'): Promise<string | null>;
  panelCall?(area: 'proofs' | 'watches' | 'fusion' | 'multiverse' | 'decisions' | 'observer', action: string, args?: Record<string, unknown>): Promise<unknown>;
  appsList?(): Promise<{ apps: Array<{ id: string; title: string; updatedAt: string; revision: number }> }>;
  appGet?(appId: string): Promise<PersonalAppRecord>;
  appUpdateRows?(appId: string, table: string, rows: unknown[], expectedRevision: number): Promise<AppUpdateResult>;
  /** Magic Wand: the same action as Alt+Shift+W. It reads the app that is in front, so from a Pandesh window itself it only says so. */
  wandCapture?(): Promise<WandOutcome | null>;
  /** Capsule-only: attaches the files of this capsule's own stored selection (read by the host; the page names no path). */
  capsuleStageSelection?(): Promise<CapsuleStageResult | null>;
  /** Capsule-only: removes one chip (by its ref id) or, with no id, all of them. */
  capsuleRemoveSelection?(refId?: string): Promise<CapsuleView | null>;
  onEvent(listener: (event: ActivityEvent) => void): () => void;
  /** Free models and provider keys: keys go in, never come back out. */
  getFreeModels(): Promise<FreeModelsState>;
  refreshFreeModels(): Promise<FreeModelsState>;
  setFreeModelPreferences(prefs: { autoProviders?: string[]; disabledProviders?: string[]; preferredOrder?: string[]; fallbackOnRateLimit?: boolean }): Promise<FreeModelsState>;
  setFreeModelSchedule(enabled: boolean): Promise<FreeModelsState>;
  testProviderKey(providerId: string): Promise<FreeModelsState>;
  qualifyFreeModel(providerId: string, model: string): Promise<FreeModelsState>;
  setCloudProviderKey(providerId: string, apiKey: string, baseUrl?: string): Promise<unknown>;
  clearCloudProviderKey(providerId: string): Promise<unknown>;
  /** Switches a provider on or off without touching its stored key. Off: Core forgets the key until it is switched on again. */
  setCloudProviderEnabled(providerId: string, enabled: boolean): Promise<unknown>;
  migrateLegacyKeys(providerIds: string[]): Promise<{ results: Array<{ provider: string; migrated: boolean; reason?: string }>; state: FreeModelsState }>;
  exportCredentialBackup(passphrase: string, providerIds: string[]): Promise<{ file: string; providers: string[] } | null>;
  inspectCredentialBackup(file: string | null, passphrase: string): Promise<{ file: string; providers: string[] } | null>;
  restoreCredentialBackup(file: string, passphrase: string, providerIds: string[]): Promise<{ restored: string[]; skipped: string[]; state: FreeModelsState }>;
  setWakeWordEnabled(enabled: boolean): Promise<Snapshot | null>;
  setWakeWordMuted(muted: boolean): Promise<Snapshot | null>;
  /** Tells the host whether this page's wake microphone is open (and why not, when it failed). */
  reportWakeCapture(meta: WakeCaptureMeta): Promise<Snapshot | null>;
  /** One or more 16 kHz Int16 frames (base64) for the host's wake detector. */
  pushWakeAudio(pcmBase64: string, meta?: WakeCaptureMeta): Promise<{ score: number; detected: boolean; diagnostics?: WakeDiagnostics }>;
  onVoiceEvent?(listener: (event: VoiceEvent) => void): () => void;
}

export interface CapsulePendingApproval { pending: boolean; approvalId?: string; toolName?: string; summary?: string }
/** A task capsule as the host sees it (apps/desktop/src/host/capsuleWindows.ts). */
export interface CapsuleView { id: string; conversationId: string | null; title: string; mode: 'open' | 'pill'; appId?: string; panel?: 'spells' | 'proofs' | 'watches' | 'multiverse' | 'decisions' | 'observer'; selection?: SelectionRef[] }
export interface PersonalAppRecord { id: string; spec: AppSpec; data: AppData; updatedAt: string; revision: number }
export type AppUpdateResult = { ok: true; app: PersonalAppRecord } | { ok: false; stale: boolean; message: string; errors?: string[]; current?: PersonalAppRecord | null };
export interface CapsuleStageResult { attached: string[]; notes: string[] }
export interface WandOutcome { opened: string | null; reason?: string }

/** The desktop panda's window as the host sees it (apps/desktop/src/host/companionWindow.ts). */
export interface CompanionView {
  /** One-off gesture and short line from the host; each plays once per new nonce. */
  cue?: { name: 'wand_start' | 'wand' | 'wand_fail'; nonce: number };
  notice?: { text: string; nonce: number };
  shown: boolean; open: boolean; roam: boolean; walking: boolean; direction: -1 | 0 | 1; muted: boolean;
  /** The "needs you" chime is on: the page sounds a soft chime when he lands on 'waiting' (roadmap R4). */
  chime: boolean;
  /** He lives on the whole desktop: how he moves while walking, and the activity he does while Pandesh is idle. */
  life?: boolean; gait?: 'walk' | 'run' | 'climb' | 'fly'; act?: { clip: string; nonce: number };
  /** Panda size preset (roadmap R8): the host scales the panda box and the window to match. */
  size?: 'small' | 'normal' | 'large';
  /** Spoken reactions to taps (roadmap R8): on unless the owner turns it off; separate from `muted`. */
  tapVoice?: boolean;
  /** Focus / "do not disturb" (roadmap R12): the host suppresses spontaneous attention while a focus reason is active. */
  focusDnd?: boolean; focusActive?: boolean;
  /** Bonus: the one-time drag-and-tap hint was dismissed; the page shows the hint until this is true. */
  hintDismissed?: boolean;
  layout: { window: { x: number; y: number; width: number; height: number }; panda: { x: number; y: number }; panel: { x: number; y: number; width: number; height: number } | null; side: 'left' | 'right' | null; headroom: number } | null;
}

/** A panda avatar the host found (apps/desktop/src/host/avatarLibrary.ts). */
export interface AvatarEntry { id: string; label: string; clipSet: 'allanims' | 'core20'; bytes: number }

export const api: DesktopApi = (window as unknown as { desktop: DesktopApi }).desktop;

type Listener = (e: ActivityEvent) => void;
const listeners = new Set<Listener>();
let subscribed = false;
/** One bridge subscription fanned out to every surface. */
export function onDesktopEvent(fn: Listener): () => void {
  if (!subscribed && api) {
    subscribed = true;
    api.onEvent((e) => { for (const l of [...listeners]) { try { l(e); } catch (err) { console.error(err); } } });
  }
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Snapshot kept fresh by Core events (coalesced) plus a slow safety poll. */
export function useSnapshot(): { snapshot: Snapshot | null; error: string | null; refresh: () => void } {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const refresh = () => {
    if (pending.current) return;
    pending.current = true;
    setTimeout(async () => {
      pending.current = false;
      try { const s = await api.getSnapshot(); setSnapshot(s); setError(null); } catch (err) { setError(String((err as Error)?.message ?? err)); }
    }, 60);
  };
  useEffect(() => {
    refresh();
    const off = onDesktopEvent((e) => { if (e.kind !== 'token') refresh(); });
    const poll = setInterval(refresh, 5000);
    return () => { off(); clearInterval(poll); };
  }, []);
  return { snapshot, error, refresh };
}

export function errorText(err: unknown): string {
  const msg = String((err as Error)?.message ?? err ?? 'Unknown error');
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
