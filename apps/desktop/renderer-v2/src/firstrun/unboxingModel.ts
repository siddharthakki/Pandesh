/**
 * The first run as an unboxing, in plain functions: which act is on, what the scan may show, which steps are really done,
 * and the next step for each thing that can go wrong. The wizard's own logic stays in ../firstRunModel.ts; this file only
 * stages it, so there is one onboarding engine.
 *
 * Honesty: a scan row is a fact the probe returned, or says it could not be read. A milestone is done only when Core's
 * readiness (or Core's judgement of the first task) says so; no timer and no click ever completes one.
 */
import { type DownloadStatus, type FirstTaskView, type SetupFinding, type SetupReadiness, type StepId } from '../firstRunModel';

// ---- Acts ----

export type Act = 'awakening' | 'discovery' | 'magic' | 'handover';

/** The intro plays for a fresh start only. An existing profile sent straight to a step (its model stopped working) is not made to watch it. */
export function openingAct(startStep: StepId): Act { return startStep === 'pc' ? 'awakening' : 'magic'; }
export function actFor(step: StepId): Act { return step === 'pc' ? 'discovery' : 'magic'; }

/** When each beat of the awakening lands (ms). The words are on screen from `speak`; after `end` nothing moves on by itself. */
export const AWAKENING = { word: 500, panda: 1900, speak: 3300, end: 5600 } as const;
export type Beat = 'dark' | 'word' | 'panda' | 'speak' | 'end';
export function beatAt(ms: number, motion: Motion): Beat {
  if (motion === 'still' || ms >= AWAKENING.end) return 'end';
  if (ms >= AWAKENING.speak) return 'speak';
  if (ms >= AWAKENING.panda) return 'panda';
  return ms >= AWAKENING.word ? 'word' : 'dark';
}
export const BEATS: readonly Beat[] = ['dark', 'word', 'panda', 'speak', 'end'];
export const reached = (now: Beat, beat: Beat): boolean => BEATS.indexOf(now) >= BEATS.indexOf(beat);

export const INTRODUCTION = {
  hello: 'Hi, I’m Pandesh.',
  line: 'I live on this PC, not in a cloud. Give me a minute and we’ll set me up together.',
} as const;

// ---- Motion ----

/** full: everything. light: fewer particles, fewer frames. still: nothing moves; states change at once. */
export type Motion = 'full' | 'light' | 'still';
export interface MotionFacts { reduced: boolean; cores?: number; memoryGb?: number; saved?: string | null }
/** The system's "reduce motion" always wins over a saved choice for more motion. */
export function motionFor(f: MotionFacts): Motion {
  if (f.reduced || f.saved === 'still') return 'still';
  if (f.saved === 'light') return 'light';
  return (f.cores !== undefined && f.cores <= 4) || (f.memoryGb !== undefined && f.memoryGb <= 4) ? 'light' : 'full';
}
/** Frames that really took too long on this PC: the median of a full sample over 30 ms (under about 33 fps). */
export function tooSlow(frameMs: readonly number[], sample = 50): boolean {
  if (frameMs.length < sample) return false;
  const s = [...frameMs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] > 30;
}

// ---- Act 2: the scan ----

export interface ScanRow { id: 'gpu' | 'memory' | 'cpu' | 'disk' | 'engines' | 'tools'; label: string; value: string; detail: string; tone: 'found' | 'absent' | 'unknown' }
export const SCAN_LABELS: ReadonlyArray<{ id: ScanRow['id']; label: string }> = [
  { id: 'gpu', label: 'Graphics' }, { id: 'memory', label: 'Memory' }, { id: 'cpu', label: 'Processor' }, { id: 'disk', label: 'Free space' }, { id: 'engines', label: 'AI helpers' }, { id: 'tools', label: 'Creative tools' },
];
const brains = (n: number) => `${n} brain${n === 1 ? '' : 's'} to think with`;
function toolsRow(r: SetupReadiness): ScanRow {
  const tools = r.tools ?? [];
  return tools.length
    ? { id: 'tools', label: 'Creative tools', value: tools.map((t) => t.label).join(', '), detail: 'I can work with these', tone: 'found' }
    : { id: 'tools', label: 'Creative tools', value: 'None yet', detail: 'That is fine: we can add some whenever you like', tone: 'absent' };
}
const gb = (mb: number) => `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB`;

export function scanRows(r: SetupReadiness): ScanRow[] {
  const h = r.hardware;
  const running = r.engines.filter((e) => e.reachable);
  const slow = r.engines.filter((e) => !e.reachable && e.timedOut);
  const models = running.reduce((n, e) => n + e.models.length, 0);
  const closed = r.installedEngines ?? [];
  return [
    h.gpu.name
      ? { id: 'gpu', label: 'Graphics', value: h.gpu.name, detail: h.gpu.vramMb ? `${gb(h.gpu.vramMb)} video memory` : 'Video memory could not be read', tone: 'found' }
      : h.gpu.vendor === 'unknown'
        ? { id: 'gpu', label: 'Graphics', value: 'Could not be read', detail: 'Pandesh will plan without it', tone: 'unknown' }
        : { id: 'gpu', label: 'Graphics', value: 'No graphics card found', detail: 'That is fine: I can still think, only more slowly', tone: 'absent' },
    { id: 'memory', label: 'Memory', value: gb(h.ramTotalMb), detail: `${gb(h.ramFreeMb)} free right now`, tone: 'found' },
    { id: 'cpu', label: 'Processor', value: `${h.cpuLogicalCores} things at once`, detail: h.cpuOnly ? 'This is where my thinking will happen' : 'Helps the graphics card', tone: 'found' },
    h.diskFreeBytes === null
      ? { id: 'disk', label: 'Free space', value: 'Could not be read', detail: 'It is checked again before any download', tone: 'unknown' }
      : { id: 'disk', label: 'Free space', value: gb(h.diskFreeBytes / 1048576), detail: 'On the drive Pandesh uses', tone: 'found' },
    running.length
      ? { id: 'engines', label: 'AI helpers', value: running.map((e) => e.label).join(', '), detail: `Running, with ${brains(models)}`, tone: 'found' }
      : slow.length
        ? { id: 'engines', label: 'AI helpers', value: `${slow.map((e) => e.label).join(', ')} did not answer in time`, detail: 'It may be busy. Scan again in a moment', tone: 'unknown' }
        : closed.length
          ? { id: 'engines', label: 'AI helpers', value: closed.map((e) => e.label).join(', '), detail: 'Here, but not open', tone: 'found' }
          : { id: 'engines', label: 'AI helpers', value: 'None yet', detail: 'We will sort that out next', tone: 'absent' },
    toolsRow(r),
  ];
}

/** The panda's line under the scan, in everyday words (the step-by-step wizard has the longer note). */
export function scanVerdict(r: SetupReadiness): string {
  if (!r.hardware.cpuOnly) return 'Your graphics card will help me think quickly.';
  return 'I will think on your processor. That works, but a reply can take a while. Nothing is wrong with your PC.';
}

/** One sentence with everything the scan shows, for a screen reader (the rows appear one after another only for the eye). */
export function scanAnnouncement(r: SetupReadiness): string { return `Scan finished. ${scanRows(r).map((x) => `${x.label}: ${x.value}, ${x.detail}`).join('. ')}.`; }

// ---- Act 3: milestones ----

export type MilestoneId = 'engine' | 'model' | 'workspace' | 'first_task';
export interface Milestone { id: MilestoneId; label: string; done: boolean }
export const MILESTONE_ORDER: readonly MilestoneId[] = ['engine', 'model', 'workspace', 'first_task'];

/** `plain`: the labels for someone who never heard of an engine or a model (the scan and the one-button path). */
export function milestones(r: SetupReadiness | null, task: FirstTaskView | null, plain = false): Milestone[] {
  return [
    { id: 'engine', label: plain ? 'Helper' : 'Engine', done: Boolean(r?.engines.some((e) => e.reachable && e.registered)) },
    { id: 'model', label: plain ? 'Brain' : 'Model', done: Boolean(r?.model.usable) },
    { id: 'workspace', label: 'Folder', done: Boolean(r?.workspace.folder && r.workspace.exists) },
    { id: 'first_task', label: 'First task', done: task?.kind === 'verified' },
  ];
}

/** What became true since the last look. The first look (prev null) is what this PC already had: lit, but no spell is cast for it. */
export function newlyDone(prev: readonly Milestone[] | null, next: readonly Milestone[]): MilestoneId[] {
  if (!prev) return [];
  const before = new Set(prev.filter((m) => m.done).map((m) => m.id));
  return next.filter((m) => m.done && !before.has(m.id)).map((m) => m.id);
}

export const CELEBRATION: Record<MilestoneId, string> = {
  engine: 'The engine is running and connected.',
  model: 'A model is ready to think with.',
  workspace: 'Your folder is set.',
  first_task: 'First task done and checked.',
};

// ---- The drama ----

/** What is really being worked on now: a spell runs exactly as long as this is not null. `percent` only where the work reports one. */
export interface Quest { id: MilestoneId; percent: number | null }
export function questOf(o: { quick: MilestoneId | null; install: InstallStatus | null; download: DownloadStatus | null; task: FirstTaskView | null }): Quest | null {
  if (o.task?.kind === 'running') return { id: 'first_task', percent: null };
  if (o.install?.state === 'running') return { id: 'engine', percent: null };
  if (o.download?.state === 'running') return { id: 'model', percent: o.download.percent };
  return o.quick ? { id: o.quick, percent: null } : null;
}
/** The quarter a real percentage has passed (0 to 3): each new one is worth a wave of the wand. */
export const quarterOf = (percent: number | null): number => (percent === null ? 0 : Math.min(3, Math.floor(percent / 25)));

/** From the wand going up to its light leaving (ms): the length of the raise clip plus the first beat of the cast. */
export const CAST_LEAVES_MS = 1400;
/** How often he casts again while something long is running. */
export const CHANNEL_EVERY_MS = 6500;
export const PAYOFF_MS = 4400;

/** His lines. They carry the mood and never a fact: what is done, and how far, is said by CELEBRATION and the panel. */
export const LINES: Record<MilestoneId, { begin: string; during: readonly string[]; done: string }> = {
  engine: { begin: 'Engine… hear my call.', during: ['Stay with me…', 'Still casting…', 'Don’t look away now…'], done: 'It lives.' },
  model: { begin: 'And now… a mind.', during: ['Piece by piece…', 'Still casting…', 'Stay with me…'], done: 'I can think.' },
  workspace: { begin: 'A home for everything we make.', during: ['Almost…'], done: 'We have a home.' },
  first_task: { begin: 'Watch closely. This one is for you.', during: ['Concentrating…', 'Hold your breath…'], done: 'Our very first one.' },
};

/** The same moments, said without the technical words (the one-button path). */
export const PLAIN_CELEBRATION: Record<MilestoneId, string> = { ...CELEBRATION, engine: 'The program that runs my brain is ready.', model: 'My brain is ready.' };
export const PLAIN_LINES: typeof LINES = { ...LINES, engine: { ...LINES.engine, begin: 'Little helper… hear my call.' }, model: { ...LINES.model, begin: 'And now… a brain.' } };

/** Whether the step on screen has what it is for, so its button can say "Next" or, honestly, "Continue without this". */
export function stepSatisfied(step: StepId, r: SetupReadiness | null): boolean {
  if (!r) return false;
  switch (step) {
    case 'engine': return r.engines.some((e) => e.reachable && e.registered);
    case 'starter': return r.usableModels.length > 0;
    case 'workspace': return Boolean(r.workspace.folder && r.workspace.exists);
    default: return true;
  }
}

/** Someone who already has a model does not need the starter download: Next and Back pass over it (a link still opens it). */
export function skipsStarter(r: SetupReadiness | null): boolean { return Boolean(r && r.model.usable); }

// ---- The engine install (mirrored from core/runtime/setup/engineInstall.ts, which owns it) ----

export interface InstallCard { id: string; engine: string; label: string; description: string; packageId: string; source: string; size: string; command: string }
export interface InstallStatus {
  state: 'idle' | 'proposed' | 'running' | 'done' | 'failed' | 'declined' | 'cancelled' | 'interrupted';
  card: InstallCard | null; cause: string | null; message: string | null; startedAt: string | null; approvedAt: string | null;
}
export interface InstallReply { ok: boolean; reason?: string; status: InstallStatus; installed?: boolean }

export const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';
export type EngineRoute = 'install' | 'download_page' | 'start_it' | 'none';
/** The way forward Setup Doctor found: Pandesh can install it, only the web page can, or it is there and just not open. */
export function engineRoute(findings: readonly SetupFinding[]): EngineRoute {
  if (findings.some((f) => f.id === 'engine_not_running')) return 'start_it';
  const none = findings.find((f) => f.id === 'no_engine');
  if (!none) return 'none';
  return none.fix?.kind === 'command' ? 'install' : 'download_page';
}

/** Time since the install began: the only progress winget lets us state truthfully. */
export function installElapsed(startedAt: string | null, now: number): string {
  const s = startedAt ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000)) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---- Trouble: each one gets a next step ----

export interface Trouble { id: 'probe_failed' | 'offline' | 'install_failed' | 'download_failed'; title: string; next: string }
export function troublesFor(o: { step: StepId; online: boolean; probeError: string | null; install: InstallStatus | null; download: DownloadStatus | null }): Trouble[] {
  const out: Trouble[] = [];
  if (o.probeError) out.push({ id: 'probe_failed', title: 'I could not look at this PC just now.', next: `Choose "Scan again". If it keeps happening, restart Pandesh. (${o.probeError})` });
  if (!o.online && (o.step === 'engine' || o.step === 'starter')) out.push({ id: 'offline', title: 'This PC is offline.', next: 'Anything already on it still works. Downloads need a connection: reconnect, then carry on here.' });
  if (o.step === 'engine' && (o.install?.state === 'failed' || o.install?.state === 'interrupted')) out.push({ id: 'install_failed', title: 'The install did not finish.', next: o.install.message ?? 'Try again, or download it from ollama.com.' });
  if (o.step === 'starter' && (o.download?.state === 'failed' || o.download?.state === 'interrupted')) out.push({ id: 'download_failed', title: 'The model is not on this PC yet.', next: `${o.download.message ?? 'It did not finish.'} "Continue download" picks up where it stopped.` });
  return out;
}

// ---- Handover ----

/** Where to find Pandesh next. The desktop panda is mentioned only when his model is really on this PC. */
export function farewell(o: { ready: boolean; panda: boolean }): { title: string; text: string } {
  return {
    title: o.ready ? 'We’re ready.' : 'See you inside.',
    text: o.panda ? 'I’ll be on your desktop, and in the chat. If you don’t see me, call me from the Pandesh icon by the clock.' : 'I’ll be waiting in the chat.',
  };
}
export const HANDOVER_MS = 2600;
