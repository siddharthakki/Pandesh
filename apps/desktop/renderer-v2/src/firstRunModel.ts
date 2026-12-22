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
  engines: Array<{ id: string; label: string; baseUrl: string; reachable: boolean; timedOut: boolean; models: string[]; registered: boolean }>;
  usableModels: Array<{ ref: string; engine: string; engineLabel: string; model: string; note?: string }>;
  model: { selected: string | null; usable: boolean; auto: boolean };
  workspace: { folder: string | null; exists: boolean; suggested: string };
  computerControl: { driverFound: boolean };
  voice: { state: 'ready' | 'missing' | 'unknown' };
  items: Array<{ id: string; severity: 'blocker' | 'advice'; title: string; detail: string; fix: FixAction }>;
}

export type StepId = 'pc' | 'engine' | 'starter' | 'workspace' | 'ready' | 'try';
export const STEPS: ReadonlyArray<{ id: StepId; label: string }> = [
  { id: 'pc', label: 'This PC' }, { id: 'engine', label: 'Model engine' }, { id: 'starter', label: 'Get a starter model' }, { id: 'workspace', label: 'Workspace and privacy' }, { id: 'ready', label: 'Ready check' }, { id: 'try', label: 'Try it' },
];

/** Opens on start when no usable model is chosen, or a brand-new profile has not done setup. A working existing install is never interrupted. */
export function shouldShowWizard(r: SetupReadiness | null, setupCompletedAt: string | null, isNewProfile: boolean): boolean {
  if (!r) return false;
  return !r.model.usable || (setupCompletedAt === null && isNewProfile);
}

/** An existing profile whose model does not work goes straight to the engine step; everyone else starts with This PC. */
export function initialStep(r: SetupReadiness | null, isNewProfile: boolean): StepId {
  return r && !r.model.usable && !isNewProfile ? 'engine' : 'pc';
}

export function nextStep(step: StepId): StepId { const i = STEPS.findIndex((s) => s.id === step); return STEPS[Math.min(i + 1, STEPS.length - 1)].id; }
export function prevStep(step: StepId): StepId { const i = STEPS.findIndex((s) => s.id === step); return STEPS[Math.max(i - 1, 0)].id; }

const gb = (mb: number) => `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB`;
const VENDOR: Record<string, string> = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple', other: '' };

/** The hardware lines for "This PC". Missing facts are said to be unknown, never guessed. */
export function hardwareLines(r: SetupReadiness): string[] {
  const h = r.hardware;
  const lines: string[] = [];
  if (h.gpu.name) lines.push(`Graphics: ${h.gpu.name}${h.gpu.vramMb ? `, ${gb(h.gpu.vramMb)} video memory` : ''}`);
  else lines.push(h.gpu.vendor === 'unknown' ? 'Graphics: could not be read' : 'Graphics: no dedicated graphics card found');
  lines.push(`Memory: ${gb(h.ramTotalMb)} (${gb(h.ramFreeMb)} free right now)`);
  lines.push(`Processor: ${h.cpuLogicalCores} threads`);
  lines.push(h.diskFreeBytes === null ? 'Free disk space: could not be read' : `Free disk space: ${gb(h.diskFreeBytes / 1048576)}`);
  return lines;
}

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

/** What to show when nothing usable was found: two plain options, nothing is installed by the wizard. */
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
      { title: 'Option 2: get an engine', text: 'Install one engine and one small chat model. Pandesh does not install anything in this step: the help page lists the choices, including ones for PCs without a graphics card.' },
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
 * nothing is duplicated here). The renderer never runs an install: a finding with `needsApproval` is shown as the exact
 * command with a Copy button, and Pandesh installs through its governed pc_install_utility flow only after approval in chat.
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

/** The "Install Ollama" offer: present only when Core found no engine (finding `no_engine`) and gave a command (winget exists). */
export function engineInstallOffer(findings: readonly SetupFinding[]): { label: string; command: string; text: string } | null {
  const f = findings.find((x) => x.id === 'no_engine');
  if (!f || f.fix?.kind !== 'command') return null;
  return { label: 'Install Ollama', command: commandOf(f.fix.text), text: f.fix.text };
}

/** The pull suggestion for this PC (finding `model_recommendation`), or null. */
export function modelPullSuggestion(findings: readonly SetupFinding[]): { label: string; why: string; command: string } | null {
  const f = findings.find((x) => x.id === 'model_recommendation');
  if (!f || f.fix?.kind !== 'command') return null;
  return { label: f.what, why: f.why, command: commandOf(f.fix.text) };
}

/** Engines that answer but that Pandesh is not connected to yet: each gets a "Use this engine" button. */
export function connectableEngines(r: SetupReadiness): Array<{ id: string; label: string; baseUrl: string; models: number }> {
  return r.engines.filter((e) => e.reachable && !e.registered).map((e) => ({ id: e.id, label: e.label, baseUrl: e.baseUrl, models: e.models.length }));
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
  if (j?.outcome?.state === 'awaiting_approval') return { kind: 'waiting_approval', text: 'Pandesh is waiting for your OK in the chat. Close this window, answer there, then open "Set up Pandesh again" to see the result.' };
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
