/**
 * What the one-button setup is doing right now, said exactly (owner 2026-12-22: "more telemetry, verbose, what exactly it is
 * doing, and a progress bar"). Plain data and functions; EasySetup.tsx feeds it and shows it.
 *
 * Honesty: the bar moves only on something measured, a finished step or downloaded bytes. A step that reports no
 * progress of its own (an install, a model that thinks) shows the time it has taken, never an invented percentage.
 */
import { FIRST_NOTE_FILE, type DownloadStatus } from '../firstRunModel';
import { gbText, type EasyAction, type EasyConsent, type EasyWorld } from './easyPlan';

export type StepId = 'connect' | 'program' | 'brain' | 'folder' | 'note';
export interface SetupStep { id: StepId; label: string; state: 'todo' | 'now' | 'done'; startedAt: number | null; endedAt: number | null; now: string }
export interface Telemetry { startedAt: number; steps: SetupStep[]; log: Array<{ at: number; text: string }>; /** 0..1 of the running step, only where it is measured. */ part: number | null; samples: Array<[number, number]> }

const LABELS: Record<StepId, string> = { connect: 'Connect to the program on this PC', program: 'Install the program that runs my brain', brain: 'Get my brain ready', folder: 'Set up your Pandesh folder', note: 'Write a test note and check it' };
const MAX_LOG = 200;

export function newTelemetry(c: EasyConsent, now: number): Telemetry {
  const ids: StepId[] = [...(c.connect ? ['connect' as const] : []), ...(c.cardId ? ['program' as const] : []), 'brain', ...(c.folder ? ['folder' as const] : []), 'note'];
  return { startedAt: now, steps: ids.map((id) => ({ id, label: LABELS[id], state: 'todo', startedAt: null, endedAt: null, now: '' })), log: [], part: null, samples: [] };
}

export function stepOf(a: EasyAction): StepId | null {
  switch (a.kind) {
    case 'connect': return 'connect';
    case 'decide': return 'program';
    case 'download': case 'select': return 'brain';
    case 'folder': return 'folder';
    case 'first_task': return 'note';
    case 'wait': return a.what === 'install' || a.what === 'program' ? 'program' : 'brain';
    default: return null;
  }
}

const say = (t: Telemetry, now: number, text: string): Telemetry => (text && t.log[t.log.length - 1]?.text !== text ? { ...t, log: [...t.log, { at: now, text }].slice(-MAX_LOG) } : t);

/** This step runs now and does this; every step before it is over. */
export function onStep(t: Telemetry, id: StepId, text: string, now: number, logText = text): Telemetry {
  const at = t.steps.findIndex((s) => s.id === id); if (at < 0) return say(t, now, logText);
  const begins = t.steps[at].state !== 'now';
  const steps = t.steps.map((s, i): SetupStep => {
    if (i < at && s.state !== 'done') return { ...s, state: 'done', startedAt: s.startedAt ?? now, endedAt: now, now: '' };
    if (i === at) return { ...s, state: 'now', startedAt: s.startedAt ?? now, endedAt: null, now: text };
    return s;
  });
  return say({ ...t, steps, ...(begins ? { part: null, samples: [] } : {}) }, now, logText);
}
export function allDone(t: Telemetry, now: number): Telemetry {
  return say({ ...t, part: null, steps: t.steps.map((s) => (s.state === 'done' ? s : { ...s, state: 'done', startedAt: s.startedAt ?? now, endedAt: now, now: '' })) }, now, 'Everything is ready.');
}

/** Bytes per second over the last seconds, or null before there is enough to say. */
export function speedOf(samples: Telemetry['samples']): number | null {
  const a = samples[0]; const b = samples[samples.length - 1];
  return a && b && b[0] - a[0] >= 2500 && b[1] > a[1] ? ((b[1] - a[1]) * 1000) / (b[0] - a[0]) : null;
}
export const lasting = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };

function onDownload(t: Telemetry, d: DownloadStatus, now: number): Telemetry {
  const samples = [...t.samples, [now, d.completedBytes] as [number, number]].filter(([at]) => now - at <= 12_000);
  const speed = speedOf(samples); const total = d.totalBytes;
  const left = speed && total > d.completedBytes ? ` · ${(speed / 1024 ** 2).toFixed(1)} MB/s · about ${lasting(((total - d.completedBytes) / speed) * 1000)} left` : '';
  const quarter = total ? Math.floor((d.completedBytes / total) * 4) * 25 : 0;
  const next = onStep(t, 'brain', `Downloading ${d.model}: ${gbText(d.completedBytes)} of ${gbText(total)}${left}`, now, quarter ? `Downloading ${d.model}: ${quarter}% is here` : `Downloading ${d.model} (${gbText(total)})`);
  return { ...next, samples, part: total ? Math.min(1, d.completedBytes / total) : null };
}

/** One look of the setup: what it decided to do, in exact words. */
export function onAction(t: Telemetry, a: EasyAction, w: EasyWorld, now: number): Telemetry {
  const id = stepOf(a); if (!id) return t;
  switch (a.kind) {
    case 'connect': return onStep(t, id, `Connecting to ${a.engine.label} at ${a.engine.baseUrl}`, now);
    case 'decide': return onStep(t, id, `Starting: ${w.install?.card?.command ?? 'the install'}`, now);
    case 'download': return onStep(t, id, `Asking for ${a.model}`, now);
    case 'select': return onStep(t, id, `Choosing ${w.r.usableModels.find((m) => m.ref === a.ref)?.model ?? a.ref}`, now);
    case 'folder': return onStep(t, id, `${w.r.workspace.suggestedExists ? 'Using' : 'Making'} ${w.r.workspace.suggested || 'the folder'}`, now);
    // From here the task's own events say more (onEvent); this only opens the step.
    case 'first_task': return t.steps.some((s) => s.id === 'note' && s.state === 'now') ? t : onStep(t, id, `Asking my brain to write ${FIRST_NOTE_FILE}`, now);
    case 'wait':
      if (a.what === 'download' && w.download) return onDownload(t, w.download, now);
      if (a.what === 'install') return onStep(t, id, `Windows is installing ${w.install?.card?.label ?? 'it'} (it does not say how far along it is)`, now);
      return a.what === 'program' ? onStep(t, id, 'Installed. Waiting for it to answer', now) : onStep(t, id, `${w.download?.model ?? 'The model'} is here. Waiting for it to be listed`, now);
    default: return t;
  }
}

export interface TaskEvent { kind: string; attemptId?: string; eventType?: string; toolName?: string; invocationStatus?: string; detail?: { phase?: string; to?: string } }
/** What an event of the test note's own task means, or null when it says nothing new to a person. */
export function eventText(e: TaskEvent): string | null {
  if (e.kind !== 'activity') return null;
  switch (e.eventType) {
    case 'model_loading_started': return 'Loading my brain into memory';
    case 'model_loading_finished': return 'My brain is loaded';
    case 'model_pass_started': return 'Reading the request';
    case 'model_pass_phase': return e.detail?.phase === 'reasoning' ? 'Thinking' : e.detail?.phase === 'selecting_tool' ? 'Choosing how to do it' : e.detail?.phase === 'writing' ? 'Writing the answer' : null;
    case 'tool_invocation_started': return e.toolName === 'write_file' ? `Writing ${FIRST_NOTE_FILE}` : `Using ${String(e.toolName ?? 'a tool').replace(/_/g, ' ')}`;
    case 'tool_invocation_completed': return e.toolName === 'write_file' ? (e.invocationStatus === 'succeeded' ? 'The note is written' : 'The note was not written') : null;
    case 'final_verification_recorded': return 'Reading the note back to check it';
    default: return null;
  }
}
export function onEvent(t: Telemetry, e: TaskEvent, attemptId: string | null, now: number): Telemetry {
  const text = attemptId && e.attemptId === attemptId ? eventText(e) : null;
  return text ? onStep(t, 'note', text, now) : t;
}

/** 0..100 of the whole setup: finished steps, plus the measured part of the one that runs. */
export function overall(t: Telemetry): number {
  const done = t.steps.filter((s) => s.state === 'done').length;
  return Math.round(((done + (t.steps.some((s) => s.state === 'now') ? t.part ?? 0 : 0)) / Math.max(1, t.steps.length)) * 100);
}
export const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8);
