/**
 * Build 278: where a worker task's time went, from the bridge checkpoints Core already records (no new measurement, no guess).
 *
 *   waiting for you  the approval card was open (first "Waiting for your approval" until the decision)
 *   queue            from received to "Starting <worker>", minus the time the card waited for you
 *   start            from "Starting" until the worker reports "Working." (session start, a free worker slot)
 *   answer           from "Working." until "Verifying" (the model loading and thinking: Pandesh cannot tell those apart for an
 *                    external worker, so they are one phase and named as such)
 *   check            Pandesh's own verification, until the task finished
 *
 * A phase that has not started is absent; the phase in progress is `current`, timed up to `now`.
 */
export interface BridgeCheckpointLike { status: string; detail: string | null; createdAt: string }
export type TimingPhase = 'waiting_for_you' | 'queue' | 'start' | 'answer' | 'check';
export interface BridgeTiming {
  phases: Partial<Record<TimingPhase, number>>;
  current: TimingPhase | null;
  totalMs: number;
  finished: boolean;
}

export const PHASE_LABEL: Record<TimingPhase, string> = {
  waiting_for_you: 'waiting for you', queue: 'queue', start: 'start', answer: 'answer (model load + thinking)', check: 'check',
};

const FINAL = new Set(['completed', 'failed', 'cancelled', 'needs_attention']);
const ms = (iso: string) => Date.parse(iso);

export function bridgeTiming(checkpoints: BridgeCheckpointLike[], now = Date.now()): BridgeTiming | null {
  const cps = checkpoints.filter(c => Number.isFinite(ms(c.createdAt)));
  if (!cps.length) return null;
  const t0 = ms(cps[0]!.createdAt);
  const find = (pred: (c: BridgeCheckpointLike) => boolean, from = 0): number => {
    for (let i = from; i < cps.length; i++) if (pred(cps[i]!)) return i;
    return -1;
  };
  const at = (pred: (c: BridgeCheckpointLike) => boolean, from = 0): number | null => { const i = find(pred, from); return i < 0 ? null : ms(cps[i]!.createdAt); };
  const end = at(c => FINAL.has(c.status));
  const stop = end ?? now;
  const askedIdx = find(c => c.status === 'awaiting_approval' || /waiting for your approval/i.test(c.detail ?? ''));
  const askedAt = askedIdx < 0 ? null : ms(cps[askedIdx]!.createdAt);
  const decidedAt = askedIdx < 0 ? null : at(c => /\b(approved|declined|not allowed|refused|expired)\b/i.test(c.detail ?? '') || c.status === 'dispatching' || FINAL.has(c.status), askedIdx + 1);
  const startingAt = at(c => c.status === 'dispatching');
  const workingAt = at(c => c.status === 'running' && /^working\.?$/i.test((c.detail ?? '').trim()));
  const verifyingAt = at(c => c.status === 'verifying');

  const phases: BridgeTiming['phases'] = {};
  let current: TimingPhase | null = null;
  const span = (from: number | null, to: number | null) => (from === null ? null : Math.max(0, (to ?? stop) - from));

  const waited = askedAt === null ? 0 : span(askedAt, decidedAt)!;
  if (askedAt !== null) { phases.waiting_for_you = waited; if (decidedAt === null && end === null) current = 'waiting_for_you'; }
  if (current === null) {
    phases.queue = Math.max(0, span(t0, startingAt)! - waited);
    if (startingAt === null) { if (end === null) current = 'queue'; }
    else {
      phases.start = span(startingAt, workingAt ?? verifyingAt)!;
      if (workingAt === null && verifyingAt === null) { if (end === null) current = 'start'; }
      else {
        if (workingAt !== null) phases.answer = span(workingAt, verifyingAt)!;
        if (verifyingAt === null) { if (end === null) current = 'answer'; }
        else { phases.check = span(verifyingAt, end)!; if (end === null) current = 'check'; }
      }
    }
  }
  return { phases, current, totalMs: stop - t0, finished: end !== null };
}

const secs = (n: number) => (n < 950 ? '<1 s' : n < 90_000 ? `${Math.round(n / 1000)} s` : `${Math.floor(n / 60_000)} min ${Math.round((n % 60_000) / 1000)} s`);

/** "39 s: waiting for you 24 s · queue 8 s · start 4 s · answer (model load + thinking) 15 s · check 7 s" */
export function timingLine(t: BridgeTiming): string {
  const order: TimingPhase[] = ['waiting_for_you', 'queue', 'start', 'answer', 'check'];
  const parts = order.filter(p => t.phases[p] !== undefined).map(p => `${PHASE_LABEL[p]} ${secs(t.phases[p]!)}${t.current === p ? ' so far' : ''}`);
  return `${secs(t.totalMs)}: ${parts.join(' · ')}`;
}
