/**
 * Build 263 "Simple Pandesh", slice 2: one live line for a running task, in plain words.
 *
 * Before, the chat showed a label, a technical sub-line ("pass 1 · no output from the model yet in this pass",
 * "Step reported by Core · …") and the whole plan checklist at once. Now one line says what is happening: the plan step
 * in progress (when there is a plan) with "step 2 of 3", otherwise a plain phase. The technical detail stays in the
 * Activity panel. Pure, so the chat and the tests share it.
 */
import type { PlanStep, RunState } from './runModel';

export interface LiveLine {
  /** What is happening, in plain words. */
  text: string;
  /** "step 2 of 3" when the task has a plan. */
  progress: string | null;
  /** True when nothing has been heard for a long time: the line says so instead of looking busy. */
  quietTooLong: boolean;
}

const PLAIN: Record<string, string> = {
  starting: 'Starting',
  preparing: 'Getting ready',
  loading: 'Loading the model',
  waiting: 'Thinking',
  reasoning: 'Thinking',
  selecting_tool: 'Working',
  tool: 'Working',
  writing: 'Writing the reply',
  approval: 'Waiting for your OK',
  verifying: 'Checking the result',
  completed: 'Done',
  failed: 'Did not finish',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
};

/** How long without any signal before the line admits it is waiting (matches runModel's stall thresholds roughly). */
const QUIET_MS = 120_000;

export function liveLine(input: {
  run: Pick<RunState, 'phase' | 'lastSignalAt'> | null;
  plan?: PlanStep[] | undefined;
  /** A step Core reported by name (activity row title), used when there is no plan. */
  stepTitle?: string | null;
  awaitingApproval?: boolean;
  hasText?: boolean;
  now: number;
}): LiveLine {
  const plan = input.plan ?? [];
  const current = plan.find((p) => p.status === 'in_progress');
  const done = plan.filter((p) => p.status === 'completed').length;
  const progress = plan.length > 1 ? `step ${Math.min(plan.length, current ? done + 1 : done)} of ${plan.length}` : null;
  const quietTooLong = Boolean(input.run && input.now - input.run.lastSignalAt > QUIET_MS);
  let text: string;
  if (input.awaitingApproval) text = 'Waiting for your OK';
  else if (current) text = current.content;
  else if (input.stepTitle) text = input.stepTitle;
  else if (input.run) text = PLAIN[input.run.phase] ?? 'Working';
  else text = input.hasText ? 'Writing the reply' : 'Starting';
  if (quietTooLong && !input.awaitingApproval) text = `${text} · no news for ${Math.round((input.now - input.run!.lastSignalAt) / 60_000)} min`;
  return { text, progress, quietTooLong };
}
