/**
 * ProgressGuard: one small pure module that ends a Pi turn that is going round in circles (directive Priority 1, step C).
 * It replaces the legacy-only loop guards (identicalFailureTracker, loopProgress, completionGate's exploration budget) with
 * the part of them production still needs, without their loop coupling. The engine feeds it every tool call, before and after
 * it runs; the guard answers with what to do. It decides from tool-call signatures and what changed (a write bumps the
 * revision), never from reply wording.
 *
 *  1. Identical failure: the same tool with the same normalized arguments failing 3 times ends the turn
 *     (a repeat Pi refused without running counts as another failure of it).
 *  2. No progress: calls that repeat an earlier signature with nothing changed since (same read, same command): the 3rd in a
 *     row is refused with "you are repeating; change approach or answer", the 6th ends the turn. A call with a new signature,
 *     or any write, starts the count again.
 *  3. Exploration: read-only calls that add nothing stop the turn at 16 (configurable: KARKEDIKHA_EXPLORATION_LIMIT or the
 *     option); a note to the model comes halfway. A successful read of a NEW target (a path, URL, query or id not used before in
 *     this turn, by normalized arguments) is progress and does not advance the count, so reading 30 different files is fine.
 *     The count advances for a read of the same target again, a read that failed, and any read that adds nothing. Writes and
 *     plan/task records reset it. Endless reading of new things is bounded by the step ceilings (30 model / 80 tool calls).
 *
 * Memory is bounded (a fixed number of signatures), there are no timers and no I/O: an idle guard writes nothing.
 */

export type ProgressGuardCause = 'progress_guard_identical_failure' | 'progress_guard_no_progress' | 'progress_guard_exploration' | 'progress_guard_step_ceiling';

export interface GuardStop { cause: ProgressGuardCause; reason: string }

export interface GuardVerdict {
  /** End the turn now: block this call and stop asking the model. */
  stop?: GuardStop;
  /** Do not run this call; tell the model this instead (no new information would come of it). */
  refuse?: string;
  /** Append this to the result of the call that just ran. */
  note?: string;
}

export interface ProgressGuardOptions {
  identicalFailureLimit?: number;
  noProgressNudgeAt?: number;
  noProgressStopAt?: number;
  explorationLimit?: number;
  /** Tool that only looks (reads, lists, searches). */
  isReadOnly: (tool: string) => boolean;
  /** Tool whose success changes something (a write, a move, a sent message). Bumps the revision. */
  isMutation: (tool: string) => boolean;
  /** Most distinct signatures remembered (bounded memory). */
  maxSignatures?: number;
}

export const DEFAULT_EXPLORATION_LIMIT = 16;

/** Tools that are neither exploration nor progress: asking for more tools, arithmetic, the clock. */
const NEUTRAL_TOOL = /^(?:request_tools|calculate|resolve_time|get_system_info)$/;
/** Tools by which the model keeps its plan or task record up to date: visible progress, not silent exploration. */
const PROGRESS_RECORD_TOOL = /^(?:update_plan|declare_execution_plan|update_task_outcome)$/;

/** The same call, however it was spelled: sorted keys, trimmed and whitespace-collapsed strings. */
export function normalizedSignature(tool: string, args: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === 'string') return v.trim().replace(/\s+/g, ' ');
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, norm(x)]));
    return v;
  };
  return `${tool.toLowerCase()}:${JSON.stringify(norm(args ?? {}))}`;
}

function envLimit(): number | undefined {
  const n = Number(process.env.KARKEDIKHA_EXPLORATION_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export class ProgressGuard {
  private readonly o: Required<Omit<ProgressGuardOptions, 'isReadOnly' | 'isMutation'>> & Pick<ProgressGuardOptions, 'isReadOnly' | 'isMutation'>;
  /** Signature -> times seen at the current revision. */
  private seen = new Map<string, number>();
  /** Signature -> times it failed (or was refused as a repeat of a failure) at the current revision. */
  private failures = new Map<string, number>();
  private revision = 0;
  private repeatStreak = 0;
  private nudged = false;
  /** Signatures first seen by before() whose result has not been reported yet: a success on one is a read of a new target. */
  private fresh = new Set<string>();
  private exploration = 0;
  private explorationNoted = false;
  private stopped: GuardStop | null = null;

  constructor(options: ProgressGuardOptions) {
    this.o = {
      identicalFailureLimit: options.identicalFailureLimit ?? 3,
      noProgressNudgeAt: options.noProgressNudgeAt ?? 3,
      noProgressStopAt: options.noProgressStopAt ?? 6,
      explorationLimit: options.explorationLimit ?? envLimit() ?? DEFAULT_EXPLORATION_LIMIT,
      maxSignatures: options.maxSignatures ?? 256,
      isReadOnly: options.isReadOnly,
      isMutation: options.isMutation,
    };
  }

  get stop(): GuardStop | null { return this.stopped; }
  get currentRevision(): number { return this.revision; }

  private end(stop: GuardStop): GuardVerdict { this.stopped ??= stop; return { stop: this.stopped }; }

  private remember(map: Map<string, number>, sig: string): number {
    const n = (map.get(sig) ?? 0) + 1;
    map.delete(sig); // re-insert: Map order is the recency order, the oldest goes first
    map.set(sig, n);
    while (map.size > this.o.maxSignatures) map.delete(map.keys().next().value as string);
    return n;
  }

  /** Before a call runs (also for a call another guard is about to refuse). */
  before(tool: string, args: unknown): GuardVerdict {
    if (this.stopped) return { refuse: `Not run: this turn was stopped (${this.stopped.reason}).` };
    if (NEUTRAL_TOOL.test(tool) || PROGRESS_RECORD_TOOL.test(tool)) return {};
    const sig = normalizedSignature(tool, args);
    const failed = this.failures.get(sig);
    if (failed !== undefined) {
      const n = this.remember(this.failures, sig);
      if (n >= this.o.identicalFailureLimit) return this.end({ cause: 'progress_guard_identical_failure', reason: `${tool} failed ${n} times with the same arguments` });
    }
    if (!this.seen.has(sig)) {
      this.remember(this.seen, sig);
      this.fresh.add(sig);
      if (this.fresh.size > this.o.maxSignatures) this.fresh.delete(this.fresh.values().next().value as string);
      this.repeatStreak = 0;
      this.nudged = false;
      return {};
    }
    this.remember(this.seen, sig);
    this.repeatStreak += 1;
    if (this.repeatStreak >= this.o.noProgressStopAt) return this.end({ cause: 'progress_guard_no_progress', reason: `the same call (${tool}) was repeated ${this.repeatStreak} times with nothing changed` });
    if (this.repeatStreak >= this.o.noProgressNudgeAt && !this.nudged) {
      this.nudged = true;
      return { refuse: `Not run: you are repeating the same ${tool} call and nothing has changed since it last ran, so it would tell you nothing new. Change your approach (a different tool, different arguments) or answer the user with what you have.` };
    }
    return {};
  }

  /** After a call ran (a call refused before it ran does not reach here). */
  after(tool: string, args: unknown, result: { failed: boolean }): GuardVerdict {
    if (this.stopped) return { stop: this.stopped };
    if (NEUTRAL_TOOL.test(tool)) return {};
    if (PROGRESS_RECORD_TOOL.test(tool)) { this.exploration = 0; this.explorationNoted = false; return {}; }
    const sig = normalizedSignature(tool, args);
    const isNew = this.fresh.delete(sig);
    if (result.failed) {
      const n = this.remember(this.failures, sig);
      if (n >= this.o.identicalFailureLimit) return this.end({ cause: 'progress_guard_identical_failure', reason: `${tool} failed ${n} times with the same arguments` });
      // A failed read adds nothing.
      return this.o.isReadOnly(tool) ? this.explored(tool) : {};
    }
    if (this.o.isMutation(tool)) {
      // Something changed: what was seen or failed before says nothing about the same call now.
      this.revision += 1;
      this.seen.clear();
      this.fresh.clear();
      this.failures.clear();
      this.repeatStreak = 0;
      this.nudged = false;
      this.exploration = 0;
      this.explorationNoted = false;
      return {};
    }
    if (!this.o.isReadOnly(tool)) return {};
    // A successful read of a new target is progress: it does not advance the count.
    if (isNew) return {};
    return this.explored(tool);
  }

  private explored(_tool: string): GuardVerdict {
    this.exploration += 1;
    if (this.exploration >= this.o.explorationLimit) return this.end({ cause: 'progress_guard_exploration', reason: `${this.exploration} read-only calls added nothing new and nothing was changed` });
    if (this.exploration >= Math.ceil(this.o.explorationLimit / 2) && !this.explorationNoted) {
      this.explorationNoted = true;
      return { note: `Pandesh: ${this.exploration} lookups have run without anything being changed or answered. Decide now: make the change, update your plan, or answer the user with what you found. The turn ends at ${this.o.explorationLimit} lookups.` };
    }
    return {};
  }
}
