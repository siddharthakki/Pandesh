/**
 * First-run wizard (Priority 6), as plain functions over Core's GET /v1/setup/readiness (core/runtime/setup/firstRunProbe.ts).
 * Nothing here picks a model by itself: "Use <model> on <engine>" hands Core's own ref to the existing selectModel call.
 * Types are mirrored (not imported) so the renderer does not pull Core code in.
 */
export type Verdict = 'ready' | 'partially_ready' | 'not_ready';
export type FixAction = 'start_engine' | 'get_engine' | 'connect_engine' | 'choose_model' | 'pick_workspace' | 'free_disk' | 'set_up_computer_control' | 'set_up_voice';

export interface SetupReadiness {
  at: string;
  verdict: Verdict;
  hardware: {
    gpu: { vendor: string; name: string | null; vramMb: number | null };
    ramTotalMb: number; ramFreeMb: number; diskFreeBytes: number | null; cpuLogicalCores: number; cpuOnly: boolean;
  };
  engines: Array<{ id: string; label: string; baseUrl: string; reachable: boolean; timedOut: boolean; models: string[]; registered: boolean; kind?: string }>;
  tools?: Array<{ id: string; label: string; state: 'running' | 'installed' }>;
  installedEngines?: Array<{ id: string; label: string }>;
  usableModels: Array<{ ref: string; engine: string; engineLabel: string; model: string; note?: string }>;
  model: { selected: string | null; usable: boolean; auto: boolean };
  workspace: { folder: string | null; exists: boolean; suggested: string; suggestedExists?: boolean };
  computerControl: { driverFound: boolean };
  voice: { state: 'ready' | 'missing' | 'unknown' };
  items: Array<{ id: string; severity: 'blocker' | 'advice'; title: string; detail: string; fix: FixAction }>;
}

export type StepId = 'pc' | 'engine' | 'starter' | 'workspace' | 'ready' | 'try';
export const STEPS: ReadonlyArray<{ id: StepId; label: string }> = [
  { id: 'pc', label: 'This PC' }, { id: 'engine', label: 'Model engine' }, { id: 'starter', label: 'Get a starter model' }, { id: 'workspace', label: 'Workspace and privacy' }, { id: 'ready', label: 'Ready check' }, { id: 'try', label: 'Try it' },
];

/**
 * Opens on start for a brand-new profile that has not done setup, and when no model on this PC can answer. A working existing install is
 * never interrupted: after the restart of 25 Dec 2026 the owner, set up for days, got the setup again because the engine was not up yet in
 * that second. So with another model there it stays closed, and "nothing there at all" must still hold after SETTLE_MS.
 */
export function shouldShowWizard(r: SetupReadiness | null, setupCompletedAt: string | null, isNewProfile: boolean): boolean {
  if (!r) return false;
  if (setupCompletedAt === null && isNewProfile) return true;
  return !r.model.usable && r.usableModels.length === 0;
}

/** How long engines may take to come up after the start of the PC or of the app. */
export const SETTLE_MS = [15_000, 30_000, 45_000];
/** True when the first look may be too early: the setup was done before, only the model does not answer yet. */
export function lookAgainFirst(setupCompletedAt: string | null, isNewProfile: boolean): boolean { return setupCompletedAt !== null || !isNewProfile; }

/** An existing profile whose model does not work goes straight to the engine step; everyone else starts with This PC. */
export function initialStep(r: SetupReadiness | null, isNewProfile: boolean): StepId {
  return r && !r.model.usable && !isNewProfile ? 'engine' : 'pc';
}

export function nextStep(step: StepId): StepId { const i = STEPS.findIndex((s) => s.id === step); return STEPS[Math.min(i + 1, STEPS.length - 1)].id; }
export function prevStep(step: StepId): StepId { const i = STEPS.findIndex((s) => s.id === step); return STEPS[Math.max(i - 1, 0)].id; }

const VENDOR: Record<string, string> = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple', other: '' };

/** An honest note on speed. A PC without a usable graphics card is a normal case, not a failure. */
export function speedNote(r: SetupReadiness): string {
  const h = r.hardware;
  if (!h.cpuOnly) {
    const v = h.gpu.vramMb ?? 0;
    return v >= 16 * 1024 ? 'Your graphics card can run good-sized models quickly.' : 'Your graphics card helps, but its memory limits how large a model runs quickly. Smaller models will feel fast.';
  }
  const vendor = VENDOR[h.gpu.vendor];
  const gpu = h.gpu.name ? `${vendor ? `${vendor} ` : ''}graphics card` : 'graphics card';
  return `Pandesh will run the model on your processor${h.gpu.name ? `, because it cannot count on your ${gpu} for this` : ''}. That works, but it is slow: expect a reply to take from several seconds to a minute or more, and use a small model (a few billion parameters) for the best experience. Nothing is wrong with your PC.`;
}

export interface EngineSummary { text: string; tone: 'ok' | 'warn' | 'quiet' }
export function engineSummaries(r: SetupReadiness): EngineSummary[] {
  return r.engines.filter((e) => e.reachable).map((e) => {
    const n = e.models.length;
    const base = `${e.label} is running with ${n} model${n === 1 ? '' : 's'}`;
    return e.registered ? { text: base, tone: n ? 'ok' as const : 'warn' as const } : { text: `${base}, but Pandesh is not connected to it yet`, tone: 'warn' as const };
  });
}

export interface ModelOffer { ref: string; label: string; note?: string }
/** "Use <model> on <engine>" buttons: Core's own refs, so the existing selection API accepts them. Largest-first is not guessed; Core's order stands. */
export function modelOffers(r: SetupReadiness, limit = 4): ModelOffer[] {
  return r.usableModels.slice(0, limit).map((m) => ({ ref: m.ref, label: `Use ${m.model} on ${m.engineLabel}`, ...(m.note ? { note: m.note } : {}) }));
}

/** What to show when nothing usable was found and Setup Doctor could not say more: two plain options. */
export function noEngineHelp(r: SetupReadiness): { title: string; options: Array<{ title: string; text: string }> } | null {
  if (r.usableModels.length > 0) return null;
  const running = r.engines.filter((e) => e.reachable);
  if (running.length > 0 && running.every((e) => !e.registered)) {
    return { title: 'An engine is running, but Pandesh is not connected to it yet.', options: [{ title: 'Connect it', text: `Pandesh found ${running.map((e) => e.label).join(', ')} on this PC. Connecting an engine that is not set up yet is not part of this wizard version; the help page explains how.` }] };
  }
  return {
    title: 'Pandesh did not find a model engine on this PC.',
    options: [
      { title: 'Option 1: use an engine you already have', text: 'If you use Ollama, LM Studio, llama.cpp, Jan or a similar program, start it and add a chat model to it, then choose "Check again".' },
      { title: 'Option 2: get an engine', text: 'Install one engine and one small chat model. Pandesh does not install anything unless you approve it: the help page lists the choices, including ones for PCs without a graphics card.' },
    ],
  };
}
export const SETUP_HELP_URL = 'https://pandesh.app/help/set-up-a-model-engine';

export const PRIVACY_POINTS: readonly string[] = [
  'Everything stays on this PC. Your messages and files are not sent anywhere.',
  'Phone access is off until you turn it on in Settings.',
  'Cloud models are off until you turn one on, and Pandesh asks first.',
];

/** The ready check: one row per problem, plus a row for what is fine. */
export function readyRows(r: SetupReadiness): Array<{ id: string; ok: boolean; title: string; detail: string; blocker: boolean }> {
  const rows = r.items.map((i) => ({ id: i.id, ok: false, title: i.title, detail: i.detail, blocker: i.severity === 'blocker' }));
  if (r.model.usable) rows.unshift({ id: 'model_ok', ok: true, title: 'A model is chosen', detail: r.model.auto ? 'Auto picks a model for each task.' : `Pandesh will use ${r.model.selected}.`, blocker: false });
  return rows;
}

export function verdictText(v: Verdict): string {
  return v === 'ready' ? 'Everything is ready.' : v === 'partially_ready' ? 'You can start. A few extras are not set up.' : 'Pandesh cannot answer yet: a model is missing.';
}

/** Voice from the host's own check is already in `voice`; an unknown state shows nothing. */
export function canFinish(r: SetupReadiness | null): boolean { return Boolean(r && r.model.usable); }

// ---- Phase 2: connect an engine, starter models, first verified task ----

/**
 * Setup Doctor findings (mirrored from core/runtime/setup/setupDoctor.ts, which owns the Ollama entry and the model tiers;
 * nothing is duplicated here). The renderer never runs an install: the recommended engine goes through Core's install card
 * (core/runtime/setup/engineInstall.ts); any other finding is shown as the exact command with a Copy button.
 */
export interface SetupFinding {
  id: string; severity: 'blocker' | 'advice' | 'info'; what: string; why: string;
  fix: { kind: 'command' | 'download' | 'action'; text: string } | null; needsApproval: boolean;
}
export interface FindingRow {
  id: string; severity: SetupFinding['severity']; what: string; why: string; fixText: string | null;
  /** The shell command to copy (first line of a `command` fix, minus the trailing explanation), else null. */
  copyCommand: string | null; needsApproval: boolean;
}

const SEVERITY_ORDER = { blocker: 0, advice: 1, info: 2 } as const;

/** Blockers first, then advice, then info; stable within a group. Pure. */
export function findingRows(findings: readonly SetupFinding[]): FindingRow[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_ORDER[a.f.severity] - SEVERITY_ORDER[b.f.severity] || a.i - b.i)
    .map(({ f }) => ({
      id: f.id, severity: f.severity, what: f.what, why: f.why, fixText: f.fix?.text ?? null,
      copyCommand: f.fix?.kind === 'command' ? commandOf(f.fix.text) : null, needsApproval: f.needsApproval,
    }));
}

/** `winget install ... (about 1 GB). Pandesh asks before installing.` -> `winget install ...`; `ollama pull x (recommended ...)` -> `ollama pull x`. */
export function commandOf(text: string): string { return text.replace(/\s+\(.*$/s, '').replace(/\.$/, '').trim(); }

/** Engines that answer but that Pandesh is not connected to yet: each gets a "Use this engine" button. */
export function connectableEngines(r: SetupReadiness): Array<{ id: string; label: string; baseUrl: string; models: number; kind?: string }> {
  return r.engines.filter((e) => e.reachable && !e.registered).map((e) => ({ id: e.id, label: e.label, baseUrl: e.baseUrl, models: e.models.length, ...(e.kind ? { kind: e.kind } : {}) }));
}

export interface ConnectResult { connected: boolean; changed: boolean; restartNeeded: boolean; reason?: string }
export function connectNotice(label: string, res: ConnectResult): { text: string; error?: boolean } {
  if (!res.connected) return { text: `Could not connect ${label}: ${res.reason ?? 'unknown reason'}.`, error: true };
  if (res.restartNeeded) return { text: `${label} is saved. Restart Pandesh to start using it.` };
  return { text: res.changed ? `Pandesh is now connected to ${label}.` : `Pandesh was already connected to ${label}.` };
}

export interface StarterModel { name: string; engine: string; sizeBytes: number; note: string }
export function starterQuery(r: SetupReadiness): string {
  const h = r.hardware;
  return `/v1/setup/starter-models?ramMb=${h.ramTotalMb}&cpuOnly=${h.cpuOnly ? 1 : 0}${h.gpu.vramMb ? `&vramMb=${h.gpu.vramMb}` : ''}`;
}
const gbText = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
export function starterLabel(m: StarterModel): string { return `Download ${m.name} (${gbText(m.sizeBytes)})`; }

/** Downloads are Ollama pulls: they need Ollama connected and running. */
export function canDownloadStarter(r: SetupReadiness): { ok: boolean; why?: string } {
  const ollama = r.engines.find((e) => e.id === 'ollama');
  return ollama?.reachable && ollama.registered ? { ok: true } : { ok: false, why: 'Downloading a starter model needs Ollama to be running. Start it (or get it from the help page), then choose "Check again".' };
}

export interface DownloadStatus { state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'; model: string | null; completedBytes: number; totalBytes: number; percent: number | null; message: string | null }
export function downloadText(d: DownloadStatus): string {
  switch (d.state) {
    case 'running': return `Downloading ${d.model}: ${d.percent ?? 0}% (${gbText(d.completedBytes)} of ${gbText(d.totalBytes)})`;
    case 'done': return `${d.model} is downloaded.`;
    case 'cancelled': return `Stopped. ${d.message ?? ''}`.trim();
    case 'interrupted': return `${d.message ?? 'The download was interrupted.'}`;
    case 'failed': return d.message ?? 'The download failed.';
    default: return '';
  }
}
export function downloadActions(d: DownloadStatus): { cancel: boolean; resume: boolean } {
  return { cancel: d.state === 'running', resume: (d.state === 'cancelled' || d.state === 'interrupted' || d.state === 'failed') && d.model !== null };
}

export const FIRST_NOTE_FILE = 'Pandesh-first-note.md';
/** The one real request the wizard sends through the normal chat path. */
export function firstTaskGoal(isoDate: string): string {
  return `Create a file named ${FIRST_NOTE_FILE} in my workspace folder. It should say "Pandesh is set up" and today's date, ${isoDate}. Then confirm it exists.`;
}

export interface Judgement { status: string; resultStatus?: string; outcome?: { state: string; cause: string | null; reason: string | null } }
export type FirstTaskView = { kind: 'running' | 'waiting_approval' | 'verified' | 'not_verified'; text: string };
/** "Done and checked" only when Core judged the attempt verified; anything else shows Core's own reason. */
export function judgeFirstTask(j: Judgement | null): FirstTaskView {
  if (j?.outcome?.state === 'verified') return { kind: 'verified', text: 'Done and checked. Pandesh created the note and verified it.' };
  // The status says it first: the turn stands still at the card and has no outcome yet (live 2026-12-22, the setup waited forever).
  if (j?.outcome?.state === 'awaiting_approval' || (!j?.outcome && j?.status === 'waiting_for_approval')) return { kind: 'waiting_approval', text: 'Pandesh is waiting for your OK in the chat. Close this window, answer there, then open "Set up Pandesh again" to see the result.' };
  if (j?.outcome) return { kind: 'not_verified', text: `Not checked: Pandesh judged this as "${j.outcome.state.replace(/_/g, ' ')}".${j.outcome.reason ? ` ${j.outcome.reason}` : ''}` };
  if (j && ['failed', 'cancelled', 'blocked'].includes(j.status)) return { kind: 'not_verified', text: `The request ended as "${j.status}" without a check.` };
  return { kind: 'running', text: 'Working on it…' };
}
export const FIRST_TASK_DONE_STATES = ['completed', 'failed', 'cancelled', 'blocked'];

/**
 * Roadmap R6 — progressive permissions in onboarding. The microphone is only asked for when the user runs the
 * voice check (the button triggers getUserMedia at that moment); screen control and computer use are never
 * requested during setup and get a one-line reason instead.
 */
export const DEFERRED_PERMISSIONS_NOTE = 'Screen control and computer use are not requested now — Pandesh will ask the first time you use them.';

export type MicCheckState = 'idle' | 'testing' | 'ok' | 'failed';

/** What the voice check says before any test, based on the readiness probe's own voice state. */
export function voiceCheckLine(state: SetupReadiness['voice']['state']): string {
  if (state === 'ready') return 'Voice is set up. You can test the microphone below.';
  if (state === 'missing') return 'No microphone has been found yet. Testing below checks whether one is available.';
  return 'Not sure yet whether voice will work. Testing below checks your microphone.';
}

/** Plain-words result of the microphone test; `problem` is the micProblem() text on failure. */
export function micCheckResultText(state: MicCheckState, problem?: string): string {
  if (state === 'testing') return 'Listening for a moment…';
  if (state === 'ok') return 'Microphone works. Pandesh can hear you.';
  if (state === 'failed') return `Microphone check failed — ${problem ?? 'it could not be opened'}.`;
  return '';
}
