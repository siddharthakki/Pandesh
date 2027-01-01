/**
 * What the Android app shows among its alerts while it is closed: the running job with a Stop button, and the question that waits with Yes and No.
 * It carries less than the page does: no tool names, no arguments, one short line of what a yes would touch.
 */
import * as crypto from 'node:crypto';
import type { PhoneDecisionKind, PhoneState } from './mobileState';

export interface AppLive {
  /** Stands for everything the person sees; the app sends it back, and only another one is an answer worth waking it for. */
  mark: string;
  running: boolean;
  attemptId: string | null;
  step: string | null;
  done: number;
  total: number;
  decision: { id: string; kind: PhoneDecisionKind; title: string; allow: string; about: string } | null;
}

/** An answer that waits at once; a new step is worth a few seconds of patience, or the phone would never sleep during a job. */
export const LIVE_SOON_MS = 200;
export const LIVE_STEP_MS = 5_000;

const line = (s: unknown, most: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, most);

export function appLive(state: Pick<PhoneState, 'running' | 'attemptId' | 'activity' | 'plan' | 'decision'>): AppLive {
  const plan = state.plan ?? []; const d = state.decision;
  const now = plan.find((s) => s.status === 'in_progress')?.content ?? state.activity?.title;
  const live = {
    running: state.running, attemptId: state.running ? state.attemptId : null, step: state.running && now ? line(now, 120) : null,
    done: state.running ? plan.filter((s) => s.status === 'completed').length : 0, total: state.running ? plan.length : 0,
    decision: d ? { id: d.approvalId, kind: d.kind, title: line(d.title, 100), allow: line(d.allowLabel, 40), about: line(d.rows.find(([k]) => k === 'Affects')?.[1] || d.detail || d.rows.find(([k]) => k === 'Why it asks')?.[1], 240) } : null,
  };
  return { mark: crypto.createHash('sha256').update(JSON.stringify(live)).digest('hex').slice(0, 16), ...live };
}

/** What changed that cannot wait: a question came or went, a job began or ended. */
export const liveUrgent = (a: AppLive | null, b: AppLive): boolean => !a || a.running !== b.running || a.decision?.id !== b.decision?.id;
