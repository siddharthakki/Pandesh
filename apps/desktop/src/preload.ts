import { contextBridge, ipcRenderer } from 'electron';
import {
  DESKTOP_CHANNELS,
  type DesktopActivityEvent,
  type DesktopAppMetadata,
  type DesktopApprovalResolution,
  type DesktopOpenRouterKeyResult,
  type DesktopGmailStatus,
  type DesktopPermissionGrant,
  type DesktopPermissionMode,
  type DesktopGmailActionResult,
  type DesktopSnapshot,
  type DesktopFreeModelsState,
  type DesktopSpeakResult,
  type DesktopSubmitResult,
  type DesktopTranscribeResult,
  type DesktopHostTelemetry,
  type ConversationRailEntryView,
  type ConversationOpenResult,
  type ConversationSearchResultView,
  type ConversationExportResult,
  type DesktopResearchApprovalView,
  type DesktopResearchResultView,
  type DesktopArtifactView,
  type DesktopArtifactPreview,
  type DesktopWorkshopContent,
  type DesktopWorkshopSummary,
  type DesktopImageGenerationResult,
  type DesktopImageStudioStatus,
  type DesktopWeatherResult,
  type MobilePairingView,
  type ChatgptConnectorView,
  type MobileAccessMode,
  type DesktopAssistantBrief,
  type DesktopDailyBriefRoutine,
  type DesktopCloudPublicTextPreview,
  type DesktopCloudState,
  type DesktopUpdateStartResult,
  type DesktopUpdateStatus,
  type DesktopFolderCheck,
  type DesktopFolderAutoMigrationAnswer,
  type DesktopFolderMention,
  type DesktopWorkspaceAccess,
} from './ipc';

const desktopApi = {
  getSnapshot: (): Promise<DesktopSnapshot | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.getSnapshot),
  getAppMetadata: (): Promise<DesktopAppMetadata> => ipcRenderer.invoke(DESKTOP_CHANNELS.getAppMetadata),
  getDiagnosticsReport: (): Promise<string> => ipcRenderer.invoke(DESKTOP_CHANNELS.getDiagnosticsReport),
  pickFolder: (): Promise<DesktopSnapshot | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.pickFolder),
  setFolder: (folder: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setFolder, folder),
  clearFolder: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.clearFolder),
  /** The native folder dialog: returns the chosen folder (or null) and changes nothing. */
  chooseFolder: (options?: { title?: string; purpose?: 'workspace' | 'second_brain' }): Promise<{ folder: string } | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.chooseFolder, options ?? {}),
  checkWorkspaceFolder: (folder: string): Promise<DesktopFolderCheck> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.checkWorkspaceFolder, folder),
  useWorkspace: (folder: string, access: { read: boolean; write: boolean }, source: 'picker' | 'chat' | 'recent'): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.useWorkspace, folder, access, source),
  setWorkspaceAccess: (access: DesktopWorkspaceAccess): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setWorkspaceAccess, access),
  inspectFolderMention: (text: string): Promise<DesktopFolderMention | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.inspectFolderMention, text),
  /** Takes back this window's message while it waits for another chat's task. */
  takeBackSend: (): Promise<boolean> => ipcRenderer.invoke(DESKTOP_CHANNELS.takeBackSend),
  submitTask: (goal: string, worker?: string, voiceTurnId?: string, cloudApproved?: boolean, conversationId?: string | null): Promise<DesktopSubmitResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.submitTask, goal, worker, voiceTurnId, cloudApproved, conversationId),
  selectWorker: (worker: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.selectWorker, worker),
  selectProvider: (provider: 'ollama' | 'openrouter'): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.selectProvider, provider),
  refreshCloudCatalog: (): Promise<DesktopCloudState> => ipcRenderer.invoke(DESKTOP_CHANNELS.refreshCloudCatalog),
  setCloudProviderKey: (providerId: string, apiKey: string, baseUrl?: string): Promise<DesktopCloudState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setCloudProviderKey, providerId, apiKey, baseUrl),
  clearCloudProviderKey: (providerId: string): Promise<DesktopCloudState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.clearCloudProviderKey, providerId),
  setCloudProviderEnabled: (providerId: string, enabled: boolean): Promise<DesktopCloudState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setCloudProviderEnabled, providerId, enabled),
  discoverCloudModels: (providerId: string): Promise<DesktopCloudState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.discoverCloudModels, providerId),
  testCloudProvider: (providerId: string, model: string): Promise<DesktopCloudState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.testCloudProvider, providerId, model),
  selectCloudModel: (encoded: string | null): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.selectCloudModel, encoded),
  setCloudLocalFallback: (enabled: boolean): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setCloudLocalFallback, enabled),
  previewCloudPublicText: (text: string): Promise<DesktopCloudPublicTextPreview> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.previewCloudPublicText, text),
  getFreeModels: (): Promise<DesktopFreeModelsState> => ipcRenderer.invoke(DESKTOP_CHANNELS.getFreeModels),
  refreshFreeModels: (): Promise<DesktopFreeModelsState> => ipcRenderer.invoke(DESKTOP_CHANNELS.refreshFreeModels),
  setFreeModelPreferences: (prefs: { autoProviders?: string[]; disabledProviders?: string[]; preferredOrder?: string[]; fallbackOnRateLimit?: boolean }): Promise<DesktopFreeModelsState> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setFreeModelPreferences, prefs),
  setFreeModelSchedule: (enabled: boolean): Promise<DesktopFreeModelsState> => ipcRenderer.invoke(DESKTOP_CHANNELS.setFreeModelSchedule, enabled),
  testProviderKey: (providerId: string): Promise<DesktopFreeModelsState> => ipcRenderer.invoke(DESKTOP_CHANNELS.testProviderKey, providerId),
  qualifyFreeModel: (providerId: string, model: string): Promise<DesktopFreeModelsState> => ipcRenderer.invoke(DESKTOP_CHANNELS.qualifyFreeModel, providerId, model),
  migrateLegacyKeys: (providerIds: string[]): Promise<{ results: Array<{ provider: string; migrated: boolean; reason?: string }>; state: DesktopFreeModelsState }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.migrateLegacyKeys, providerIds),
  exportCredentialBackup: (passphrase: string, providerIds: string[]): Promise<{ file: string; providers: string[] } | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.exportCredentialBackup, passphrase, providerIds),
  inspectCredentialBackup: (file: string | null, passphrase: string): Promise<{ file: string; providers: string[] } | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.inspectCredentialBackup, file, passphrase),
  restoreCredentialBackup: (file: string, passphrase: string, providerIds: string[]): Promise<{ restored: string[]; skipped: string[]; state: DesktopFreeModelsState }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.restoreCredentialBackup, file, passphrase, providerIds),
  listModels: (): Promise<string[]> => ipcRenderer.invoke(DESKTOP_CHANNELS.listModels),
  selectModel: (model: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.selectModel, model),
  continueTask: (predecessorAttemptId: string, guidance: string): Promise<DesktopSubmitResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.continueTask, predecessorAttemptId, guidance),
  cancel: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.cancel),
  resolveApproval: (approvalId: string, resolution: DesktopApprovalResolution, options?: { rememberFolder?: boolean }): Promise<void> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resolveApproval, approvalId, resolution, options),
  setOpenRouterApiKey: (apiKey: string): Promise<DesktopOpenRouterKeyResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setOpenRouterApiKey, apiKey),
  clearOpenRouterApiKey: (): Promise<DesktopOpenRouterKeyResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.clearOpenRouterApiKey),
  transcribeUtterance: (wavBase64: string, voiceTurnId?: string): Promise<DesktopTranscribeResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.transcribeUtterance, wavBase64, voiceTurnId),
  getHostTelemetry: (): Promise<DesktopHostTelemetry> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getHostTelemetry),
  setWakeWordEnabled: (enabled: boolean): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setWakeWordEnabled, enabled),
  setWakeWordMuted: (muted: boolean): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setWakeWordMuted, muted),
  reportWakeCapture: (meta: Record<string, unknown>): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.reportWakeCapture, meta),
  pushWakeAudio: (
    pcmBase64: string,
    meta?: Record<string, unknown>,
  ): Promise<{ score: number; detected: boolean; diagnostics?: Record<string, unknown> }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.pushWakeAudio, pcmBase64, meta),
  setVoiceMode: (enabled: boolean): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setVoiceMode, enabled),
  speakText: (text: string): Promise<DesktopSpeakResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.speakText, text),
  stopSpeaking: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.stopSpeaking),
  setVoiceSettings: (patch: { engine?: string; voiceStudioVoice?: string | null; persona?: string; kokoroVoice?: string; speechRate?: number }): Promise<unknown> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setVoiceSettings, patch),
  setUpVoiceStudio: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.voiceStudioSetup),
  restartVoiceStudio: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.voiceStudioRestart),
  previewVoice: (input: { engine?: string; voice?: string; text?: string }): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.previewVoice, input),
  markPlaybackFinished: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.markPlaybackFinished),
  refreshEverydayTools: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.refreshEverydayTools),
  createNote: (input: { title?: string; body: string }): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.createNote, input),
  updateNote: (id: string, input: { title?: string; body?: string }): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.updateNote, id, input),
  deleteNote: (id: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.deleteNote, id),
  createReminder: (input: { title: string; body?: string; dueAt: string; timezone?: string }): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.createReminder, input),
  completeReminder: (id: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.completeReminder, id),
  cancelReminder: (id: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.cancelReminder, id),
  refreshCommandQueue: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.refreshCommandQueue),
  enqueueCommand: (instruction: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.enqueueCommand, instruction),
  offerNextCommand: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.offerNextCommand),
  confirmCommandRun: (id: string, token: string, revision: number): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.confirmCommandRun, id, token, revision),
  skipCommand: (id: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.skipCommand, id),
  postponeCommand: (id: string, untilIso: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.postponeCommand, id, untilIso),
  editQueuedCommand: (id: string, instruction: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.editQueuedCommand, id, instruction),
  removeQueuedCommand: (id: string): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.removeQueuedCommand, id),
  reorderQueuedCommand: (id: string, ordinal: number): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.reorderQueuedCommand, id, ordinal),
  connectGmail: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.connectGmail),
  disconnectGmail: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.disconnectGmail),
  dispatchGmailAction: (toolName: string, args: Record<string, unknown>): Promise<DesktopGmailActionResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.dispatchGmailAction, toolName, args),
  resolveGmailApproval: (approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopGmailActionResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resolveGmailApproval, approvalId, resolution),
  summarizeGmailThread: (messages: Array<{ from: string; subject: string; date: string; bodyText: string }>): Promise<{ summary: string }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.summarizeGmailThread, messages),
  retryGmailProbe: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.retryGmailProbe),
  /** Ask / Auto / Plan Only for this conversation's next turns. Auto needs the scope and expiry the user granted. */
  setPermissionMode: (mode: DesktopPermissionMode, grant?: DesktopPermissionGrant): Promise<DesktopSnapshot> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setPermissionMode, mode, grant),
  setInternet: (on: boolean): Promise<DesktopSnapshot> => ipcRenderer.invoke(DESKTOP_CHANNELS.setInternet, on),
  revokeAuthorization: (id: string): Promise<DesktopSnapshot> => ipcRenderer.invoke(DESKTOP_CHANNELS.revokeAuthorization, id),
  setFolderAuto: (on: boolean): Promise<DesktopSnapshot> => ipcRenderer.invoke(DESKTOP_CHANNELS.setFolderAuto, on),
  folderAutoMigrationPlan: (): Promise<{ folders: string[] } | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.folderAutoMigrationPlan),
  answerFolderAutoMigration: (turnOn: boolean): Promise<DesktopFolderAutoMigrationAnswer> => ipcRenderer.invoke(DESKTOP_CHANNELS.answerFolderAutoMigration, turnOn),
  setReadPc: (on: boolean): Promise<DesktopSnapshot> => ipcRenderer.invoke(DESKTOP_CHANNELS.setReadPc, on),
  setFullAccess: (on: boolean): Promise<DesktopSnapshot> => ipcRenderer.invoke(DESKTOP_CHANNELS.setFullAccess, on),
  /** Tells Core whether this window opened the place the assistant asked for (navigate_to). */
  confirmNavigation: (navigationId: string, ok: boolean, detail?: string, surface?: 'v2' | 'classic'): Promise<{ recorded: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.confirmNavigation, navigationId, ok, detail, surface),
  allowInboxOrganization: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.allowInboxOrganization),
  allowGoogleAccess: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.allowGoogleAccess),
  saveGoogleOAuthClient: (clientId: string, clientSecret: string): Promise<DesktopGmailStatus> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.saveGoogleOAuthClient, clientId, clientSecret),
  clearGoogleOAuthClient: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.clearGoogleOAuthClient),
  cancelGoogleConnect: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.cancelGoogleConnect),
  addGoogleAccount: (): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.addGoogleAccount),
  enableGoogleServices: (accountEmail: string, services: Array<'drive' | 'tasks'>): Promise<{ status: DesktopGmailStatus; enabled: Array<'drive' | 'tasks'>; declined: Array<'drive' | 'tasks'>; lost: string[] }> => ipcRenderer.invoke(DESKTOP_CHANNELS.enableGoogleServices, accountEmail, services),
  renameGoogleAccount: (accountEmail: string, label: string): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.renameGoogleAccount, accountEmail, label),
  removeGoogleAccount: (accountEmail: string): Promise<DesktopGmailStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.removeGoogleAccount, accountEmail),
  importGoogleOAuthClientFile: (): Promise<{ cancelled: boolean; status?: DesktopGmailStatus }> => ipcRenderer.invoke(DESKTOP_CHANNELS.importGoogleOAuthClientFile),
  pickAttachments: (): Promise<{ cancelled: boolean; errors: string[] }> => ipcRenderer.invoke(DESKTOP_CHANNELS.pickAttachments),
  stageAttachmentBytes: (name: string, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(DESKTOP_CHANNELS.stageAttachmentBytes, name, bytes),
  removeAttachment: (id: string): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.removeAttachment, id),
  listConversations: (includeArchived?: boolean): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.listConversations, includeArchived),
  openConversation: (conversationId: string, select?: boolean): Promise<ConversationOpenResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openConversation, conversationId, select),
  newConversation: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.newConversation),
  renameConversation: (conversationId: string, title: string): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.renameConversation, conversationId, title),
  pinConversation: (conversationId: string): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.pinConversation, conversationId),
  unpinConversation: (conversationId: string): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.unpinConversation, conversationId),
  archiveConversation: (conversationId: string): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.archiveConversation, conversationId),
  unarchiveConversation: (conversationId: string): Promise<ConversationRailEntryView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.unarchiveConversation, conversationId),
  searchConversations: (query: string): Promise<ConversationSearchResultView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.searchConversations, query),
  exportConversation: (conversationId: string): Promise<ConversationExportResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.exportConversation, conversationId),
  startWebResearch: (query: string): Promise<DesktopResearchApprovalView> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.startWebResearch, query),
  resolveWebResearch: (approval: DesktopResearchApprovalView, resolution: DesktopApprovalResolution): Promise<DesktopResearchResultView> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resolveWebResearch, approval, resolution),
  getWebResearch: (researchId: string): Promise<DesktopResearchResultView> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getWebResearch, researchId),
  openExternalUrl: (url: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openExternalUrl, url),
  openWorkspaceFolder: (): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openWorkspaceFolder),
  openGalaxyItem: (id: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openGalaxyItem, id),
  openWorkspaceFile: (relativePath: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openWorkspaceFile, relativePath),
  listArtifacts: (conversationId?: string): Promise<DesktopArtifactView[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.listArtifacts, conversationId),
  /** Build 249: Home's System panel. */
  getSetupReadiness: (): Promise<{ readiness: Record<string, unknown>; setupCompletedAt: string | null; isNewProfile: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getSetupReadiness),
  /** Setup Doctor: what is missing on this PC and a safe fix for each (read-only; Core's GET /v1/setup/diagnosis). */
  setupDiagnosis: (): Promise<{ findings: unknown[]; tools: unknown[]; hardware: Record<string, unknown> }> => ipcRenderer.invoke(DESKTOP_CHANNELS.setupDiagnosis),
  setupCall: (path: string, method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.setupCall, path, method, body),
  getAttemptJudgement: (attemptId: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.getAttemptJudgement, attemptId),
  createDefaultWorkspaceFolder: (): Promise<string> => ipcRenderer.invoke(DESKTOP_CHANNELS.createDefaultWorkspaceFolder),
  markSetupComplete: (done: boolean): Promise<{ setupCompletedAt: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.markSetupComplete, done),
  saveDiagnostics: (): Promise<{ saved: boolean; path?: string }> => ipcRenderer.invoke(DESKTOP_CHANNELS.saveDiagnostics),
  getDashboard: (): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getDashboard),
  getTaskOverview: (): Promise<{ tasks: Array<Record<string, any>>; queued: Array<Record<string, any>> }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getTaskOverview),
  cancelTask: (attemptId: string): Promise<{ requested: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.cancelTask, attemptId),
  /** Pandesh: the context-aware Home brief and the Today briefing. */
  getAssistantBrief: (options?: { external?: boolean }): Promise<DesktopAssistantBrief> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getAssistantBrief, options ?? {}),
  /** The Household panel: one allowlisted action (see DesktopSession.household). */
  household: (action: string, args?: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.household, action, args ?? {}),
  /** The Skills section: one allowlisted action (see DesktopSession.skills). */
  skills: (action: string, args?: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.skills, action, args ?? {}),
  listRoutineWriteGrants: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.listRoutineWriteGrants),
  grantRoutineWrite: (taskId: string, limits?: Record<string, number>): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.grantRoutineWrite, taskId, limits),
  revokeRoutineWrite: (taskId: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.revokeRoutineWrite, taskId),
  getDailyBriefRoutine: (): Promise<DesktopDailyBriefRoutine | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getDailyBriefRoutine),
  configureDailyBriefRoutine: (input: { dailyTime: string; timezone?: string; enabled?: boolean }): Promise<DesktopDailyBriefRoutine | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.configureDailyBriefRoutine, input),
  resolveAssistantApproval: (approvalId: string, resolution: DesktopApprovalResolution): Promise<{ status: string }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resolveAssistantApproval, approvalId, resolution),
  resumeTask: (attemptId: string): Promise<{ attemptId: string; requestId: string }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resumeTask, attemptId),
  /** Reconnect to the local Core on the operator's request. */
  retryCoreConnection: (): Promise<DesktopSnapshot | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.retryCoreConnection),
  getDevStories: (): Promise<{ available: boolean; counts: Record<string, number>; stories: Array<Record<string, unknown>> }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getDevStories),
  decideDevStoryPermission: (storyId: string, pendingId: string, allow: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.decideDevStoryPermission, storyId, pendingId, allow),
  getOperatorHotkeys: (): Promise<{ stop: { label: string; registered: boolean; error?: string }; pause: { label: string; registered: boolean; error?: string }; paused: boolean } | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getOperatorHotkeys),
  getStopState: (): Promise<{ active: boolean; reason: string | null; activatedAt: string | null; activatedBy: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getStopState),
  stopEverything: (): Promise<{ active: boolean; reason: string | null; activatedAt: string | null; activatedBy: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.stopEverything),
  resumeEverything: (): Promise<{ active: boolean; reason: string | null; activatedAt: string | null; activatedBy: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.resumeEverything),
  stopAllDevStories: (): Promise<{ stopped: string[]; stillRunning: string[]; kandevAvailable: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.stopAllDevStories),
  verifyExistingDevStory: (storyId: string): Promise<{ outcome: string; status: string; commit: string | null; reason: string | null }> => ipcRenderer.invoke(DESKTOP_CHANNELS.verifyExistingDevStory, storyId),
  retryDevStory: (storyId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke(DESKTOP_CHANNELS.retryDevStory, storyId),
  approveDevStoryReview: (storyId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke(DESKTOP_CHANNELS.approveDevStoryReview, storyId),
  confirmDeviceVerification: (storyId: string, ok: boolean, note?: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.confirmDeviceVerification, storyId, ok, note),
  loadArtifactPreview: (artifactId: string): Promise<DesktopArtifactPreview> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.loadArtifactPreview, artifactId),
  openArtifactFolder: (artifactId: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openArtifactFolder, artifactId),
  openArtifactFile: (artifactId: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openArtifactFile, artifactId),
  openActivityDocument: (activityId: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openActivityDocument, activityId),
  saveArtifactCopy: (artifactId: string): Promise<{ saved: boolean; path: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.saveArtifactCopy, artifactId),
  listWorkshops: (conversationId?: string | null, scope?: 'recent'): Promise<DesktopWorkshopSummary[]> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.listWorkshops, conversationId ?? null, scope),
  loadWorkshopVersion: (artifactId: string): Promise<DesktopWorkshopContent> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.loadWorkshopVersion, artifactId),
  focusWorkshop: (conversationId: string, workshopId: string | null, artifactId: string | null, open: boolean): Promise<{ recorded: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.focusWorkshop, conversationId, workshopId, artifactId, open),
  confirmWorkshopCommand: (commandId: string, ok: boolean, detail?: string, state?: Record<string, unknown>): Promise<{ recorded: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.confirmWorkshopCommand, commandId, ok, detail, state),
  saveWorkshopEdit: (workshopId: string, parentArtifactId: string, conversationId: string | null, edits: unknown): Promise<{ artifactId: string }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.saveWorkshopEdit, workshopId, parentArtifactId, conversationId, edits),
  exportWorkshopGlb: (workshopId: string, sourceArtifactId: string, conversationId: string | null, bytes: Uint8Array, expectedNodes: string[]): Promise<{ verified: boolean; artifactId: string | null; checks: string[]; byteSize: number }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.exportWorkshopGlb, workshopId, sourceArtifactId, conversationId, bytes, expectedNodes),
  saveWorkshopFile: (artifactId: string): Promise<{ saved: boolean; path: string | null }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.saveWorkshopFile, artifactId),
  designPreview: (artifactId: string): Promise<{ url: string; nonce: string; expiresAt: string; warnings: string[] }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.designPreview, artifactId),
  saveSceneShot: (artifactId: string, dataUrl: string, view: string | null): Promise<{ path: string; bytes: number }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.saveSceneShot, artifactId, dataUrl, view),
  openArtifactInStudio: (artifactId: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.openArtifactInStudio, artifactId),
  useArtifactAsReference: (artifactId: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.useArtifactAsReference, artifactId),
  getMobilePairing: (): Promise<MobilePairingView> => ipcRenderer.invoke(DESKTOP_CHANNELS.getMobilePairing),
  rotateMobilePairingCode: (): Promise<MobilePairingView> => ipcRenderer.invoke(DESKTOP_CHANNELS.rotateMobilePairingCode),
  forgetMobileDevice: (id: string): Promise<MobilePairingView> => ipcRenderer.invoke(DESKTOP_CHANNELS.forgetMobileDevice, id),
  setMobileAccess: (mode: MobileAccessMode): Promise<MobilePairingView> => ipcRenderer.invoke(DESKTOP_CHANNELS.setMobileAccess, mode),
  resumeMobilePairing: (): Promise<MobilePairingView> => ipcRenderer.invoke(DESKTOP_CHANNELS.resumeMobilePairing),
  getChatgptConnector: (): Promise<ChatgptConnectorView> => ipcRenderer.invoke(DESKTOP_CHANNELS.getChatgptConnector),
  setChatgptConnectorKey: (key: string): Promise<ChatgptConnectorView> => ipcRenderer.invoke(DESKTOP_CHANNELS.setChatgptConnectorKey, key),
  clearChatgptConnectorKey: (): Promise<ChatgptConnectorView> => ipcRenderer.invoke(DESKTOP_CHANNELS.clearChatgptConnectorKey),
  setChatgptConnectorSetup: (setup: { tunnelId?: string; clientPath?: string; gatewayPath?: string }): Promise<ChatgptConnectorView> => ipcRenderer.invoke(DESKTOP_CHANNELS.setChatgptConnectorSetup, setup),
  setChatgptConnectorEnabled: (enabled: boolean): Promise<ChatgptConnectorView> => ipcRenderer.invoke(DESKTOP_CHANNELS.setChatgptConnectorEnabled, enabled),
  chatgptConnectorPairingCode: (): Promise<{ code: string; expiresAt: string }> => ipcRenderer.invoke(DESKTOP_CHANNELS.chatgptConnectorPairingCode),
  disconnectChatgptConnector: (): Promise<{ revoked: number; errors: number; view: ChatgptConnectorView }> => ipcRenderer.invoke(DESKTOP_CHANNELS.disconnectChatgptConnector),
  probeImageStudio: (): Promise<DesktopImageStudioStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.probeImageStudio),
  generateImage: (input: Record<string, unknown>): Promise<DesktopImageGenerationResult> => ipcRenderer.invoke(DESKTOP_CHANNELS.generateImage, input),
  resolveImageApproval: (approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopImageGenerationResult> => ipcRenderer.invoke(DESKTOP_CHANNELS.resolveImageApproval, approvalId, resolution),
  cancelImageGeneration: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.cancelImageGeneration),
  resolveWeatherApproval: (approvalId: string, resolution: DesktopApprovalResolution): Promise<DesktopWeatherResult> => ipcRenderer.invoke(DESKTOP_CHANNELS.resolveWeatherApproval, approvalId, resolution),
  cancelWeatherLookup: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.cancelWeatherLookup),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.minimizeWindow),
  maximizeWindow: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.maximizeWindow),
  closeWindow: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.closeWindow),
  copyToClipboard: (text: string, html?: string): Promise<{ copied: boolean }> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.copyToClipboard, text, html),
  quitApp: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.quitApp),
  getUpdateStatus: (): Promise<DesktopUpdateStatus> => ipcRenderer.invoke(DESKTOP_CHANNELS.getUpdateStatus),
  startUpdate: (testPackagePath?: string): Promise<DesktopUpdateStartResult> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.startUpdate, testPackagePath),
  acknowledgeUpdateResult: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.acknowledgeUpdateResult),
  listAvatars: (): Promise<Array<{ id: string; label: string; clipSet: 'allanims' | 'core20'; bytes: number }>> => ipcRenderer.invoke(DESKTOP_CHANNELS.listAvatars),
  loadAvatar: (id: string, purpose?: 'stage' | 'companion'): Promise<Uint8Array | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.loadAvatar, id, purpose),
  loadAvatarProp: (id: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.loadAvatarProp, id),
  reportVoiceState: (state: string, source?: string): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.reportVoiceState, state, source),
  companionGetState: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionGetState),
  companionSetPanel: (open: boolean): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionSetPanel, open),
  companionDrag: (dx: number, dy: number): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionDrag, dx, dy),
  companionDrop: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionDrop),
  companionSetIgnoreMouse: (ignore: boolean): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionSetIgnoreMouse, ignore),
  companionSetBusy: (busy: boolean): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionSetBusy, busy),
  companionMenu: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionMenu),
  companionHintDismissed: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionHintDismissed),
  companionOpenMain: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.companionOpenMain),
  onCompanionState: (listener: (view: unknown) => void): (() => void) => {
    const wrapped = (_event: unknown, view: unknown) => listener(view);
    ipcRenderer.on(DESKTOP_CHANNELS.companionState, wrapped);
    return () => { ipcRenderer.removeListener(DESKTOP_CHANNELS.companionState, wrapped); };
  },
  capsuleOpen: (conversationId: string | null): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleOpen, conversationId),
  capsuleGetState: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleGetState),
  capsuleMinimize: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleMinimize),
  capsuleExpand: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleExpand),
  capsuleClose: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleClose),
  capsuleSetConversation: (conversationId: string | null, title: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleSetConversation, conversationId, title),
  capsulePendingApproval: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsulePendingApproval),
  capsuleOpenMain: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleOpenMain),
  wandCapture: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.wandCapture),
  capsuleStageSelection: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleStageSelection),
  capsuleRemoveSelection: (refId?: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleRemoveSelection, refId),
  capsuleOpenApp: (appId: string): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleOpenApp, appId),
  capsuleOpenSpells: (): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleOpenSpells),
  /** Spell Forge (owner side): one fixed set of actions, checked again by the host. */
  spellCall: (action: 'list' | 'get' | 'activate' | 'deactivate' | 'preview' | 'run' | 'undo', args: Record<string, unknown> = {}): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.spellCall, action, args),
  spellPickFolder: (): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.spellPickFolder),
  /** A role panda's portrait (data URL) for a task window; only lineup ids 21-30. */
  loadPortrait: (id: string): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.loadPortrait, id),
  capsuleOpenPanel: (panel: 'spells' | 'proofs' | 'watches' | 'multiverse' | 'decisions' | 'observer'): Promise<string | null> => ipcRenderer.invoke(DESKTOP_CHANNELS.capsuleOpenPanel, panel),
  /** Proofs and Watches (owner side): one fixed set of actions per area, checked again by the host. */
  panelCall: (area: 'proofs' | 'watches' | 'fusion' | 'multiverse' | 'decisions' | 'observer', action: string, args: Record<string, unknown> = {}): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.panelCall, area, action, args),
  appsList: (): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.appsList),
  appGet: (appId: string): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.appGet, appId),
  appUpdateRows: (appId: string, table: string, rows: unknown[], expectedRevision: number): Promise<unknown> => ipcRenderer.invoke(DESKTOP_CHANNELS.appUpdateRows, appId, table, rows, expectedRevision),
  onCapsuleState: (listener: (view: unknown) => void): (() => void) => {
    const wrapped = (_event: unknown, view: unknown) => listener(view);
    ipcRenderer.on(DESKTOP_CHANNELS.capsuleState, wrapped);
    return () => { ipcRenderer.removeListener(DESKTOP_CHANNELS.capsuleState, wrapped); };
  },
  onEvent: (listener: (event: DesktopActivityEvent) => void): (() => void) => {
    const wrapped = (_event: unknown, payload: DesktopActivityEvent) => listener(payload);
    ipcRenderer.on(DESKTOP_CHANNELS.event, wrapped);
    return () => ipcRenderer.removeListener(DESKTOP_CHANNELS.event, wrapped);
  },
  onVoiceEvent: (listener: (event: Record<string, unknown>) => void): (() => void) => {
    const wrapped = (_event: unknown, payload: Record<string, unknown>) => listener(payload);
    ipcRenderer.on(DESKTOP_CHANNELS.voiceEvent, wrapped);
    return () => ipcRenderer.removeListener(DESKTOP_CHANNELS.voiceEvent, wrapped);
  },
};

contextBridge.exposeInMainWorld('karkedikhaDesktop', desktopApi);
contextBridge.exposeInMainWorld('desktop', desktopApi);
