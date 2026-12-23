/**
 * Steps of one tool call (tool pipeline, point 5). A call that does several things records each of them before it begins and
 * after it ended. When the call breaks off, the same call sent again goes on with the steps that are still open; what is done
 * is not done twice. A step whose end was never recorded is looked at in the world first and never repeated blindly.
 *
 * Two ways to use it:
 *  - `runSteps(store, call, steps, signal)` when every step is a function;
 *  - `StepSheet.open(store, call, steps)` when the tool has its own loop: `skip(i)` / `began(i)` / `ended(i, end)` / `close()`.
 * Both end in a `StepReport`; `reportText` puts it in the one form every tool uses, what is done first.
 */
import * as crypto from 'node:crypto';
import type { CoreDatabase } from '../db/connection';
import { recordRuntimeEvent } from '../domain/runtimeEvents';

/** What a step came to. `unknown`: it began, and nobody can say whether it had its effect. */
export type StepState = 'done' | 'failed' | 'open' | 'unknown';
/** What the world shows about one step. */
export type Seen = 'happened' | 'not_happened' | 'unknown';

export interface StepSpec {
  /** What makes this step the same step in a later call: its action and arguments. */
  key: unknown;
  /** One line for the model and the person; no secrets. */
  label: string;
  /** `safe`: doing it again changes nothing and later steps rely on it (focus, select, open a menu, scroll): never skipped. */
  repeat?: 'safe';
  /** Looks whether the step had its effect. When a tool has one, the world decides, not the record. */
  look?: () => Seen | Promise<Seen>;
}
export type StepEnd =
  | { ok: true; note?: string }
  /** `happened`: 'unknown' when it may have had its effect all the same (a timeout, a stop in the middle). */
  | { ok: false; why: string; next?: string; happened?: 'no' | 'unknown' };
export interface RunnableStep extends StepSpec { run: (signal?: AbortSignal) => Promise<StepEnd> }

export interface StepCall {
  toolName: string;
  /** What the steps act on (a window, a file, a folder): the same steps on another target are another piece of work. */
  target: string;
}

export interface StepLine { label: string; state: StepState; note?: string; earlier?: boolean }
export interface StepReport { state: 'done' | 'partly' | 'not_done'; steps: StepLine[]; cause?: string; next?: string }

interface RecordedStep { id: string; state: StepState; note?: string }
/** The last piece of work of this tool on this target that did not get to its end. */
export interface OpenWork { runId: string; steps: RecordedStep[] }

export interface StepStore {
  /** The newest work of this call's scope, only when it did not finish. */
  unfinished(call: StepCall): OpenWork | null;
  begin(call: StepCall, runId: string, steps: Array<{ id: string; label: string }>): void;
  mark(call: StepCall, runId: string, index: number, id: string, state: StepState, note?: string): void;
  /** `finished`: nothing is left, so the same call from now on is new work. */
  end(call: StepCall, runId: string, finished: boolean): void;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digest = (value: unknown): string => crypto.createHash('sha256').update(canonical(value)).digest('hex').slice(0, 24);
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Step records in memory: for a tool without a database, and for tests. */
export class MemoryStepStore implements StepStore {
  private readonly works = new Map<string, OpenWork & { finished: boolean }>();
  private key(call: StepCall): string { return digest([call.toolName, call.target]); }
  unfinished(call: StepCall): OpenWork | null { const w = this.works.get(this.key(call)); return w && !w.finished ? w : null; }
  begin(call: StepCall, runId: string, steps: Array<{ id: string }>): void { this.works.set(this.key(call), { runId, finished: false, steps: steps.map((s) => ({ id: s.id, state: 'open' })) }); }
  mark(call: StepCall, runId: string, index: number, id: string, state: StepState, note?: string): void { const w = this.works.get(this.key(call)); if (w?.runId === runId) w.steps[index] = { id, state, note }; }
  end(call: StepCall, runId: string, finished: boolean): void { const w = this.works.get(this.key(call)); if (w?.runId === runId) w.finished = finished; }
}

/**
 * Step records in Core's event log, so that they outlive a restart. `attemptIds`: this attempt, then the ones it continues,
 * nearest first (`predecessorChain`).
 */
export class DbStepStore implements StepStore {
  constructor(private readonly db: CoreDatabase, private readonly attemptIds: readonly string[]) {}
  private entity(attemptId: string, call: StepCall): string { return `steps_${digest([attemptId, call.toolName, call.target])}`; }
  private record(call: StepCall, eventType: string, metadata: Record<string, unknown>): void {
    this.db.transaction(() => recordRuntimeEvent(this.db, { domain: 'tool_invocation', entityId: this.entity(this.attemptIds[0], call), eventType, actor: 'core', metadata }));
  }
  unfinished(call: StepCall): OpenWork | null {
    for (const attemptId of this.attemptIds) {
      const rows = this.db.all<{ eventType: string; metadata: string }>("SELECT eventType, metadata FROM runtime_events WHERE domain = 'tool_invocation' AND entityId = ? ORDER BY sequence DESC LIMIT 400", [this.entity(attemptId, call)]);
      if (!rows.length) continue;
      const marks = new Map<number, RecordedStep>();
      for (const row of rows) {
        const m = JSON.parse(row.metadata) as Record<string, unknown>;
        if (row.eventType === 'tool_steps_ended') { if (m.finished) return null; continue; }
        if (row.eventType === 'tool_step') { const i = Number(m.index); if (!marks.has(i)) marks.set(i, { id: String(m.id), state: m.state as StepState, ...(m.note ? { note: String(m.note) } : {}) }); continue; }
        if (row.eventType === 'tool_steps_begun') return { runId: String(m.runId), steps: (m.steps as string[]).map((id, i) => marks.get(i) ?? { id, state: 'open' }) };
      }
      return null;
    }
    return null;
  }
  begin(call: StepCall, runId: string, steps: Array<{ id: string; label: string }>): void { this.record(call, 'tool_steps_begun', { runId, toolName: call.toolName, attemptId: this.attemptIds[0], steps: steps.map((s) => s.id) }); }
  mark(call: StepCall, runId: string, index: number, id: string, state: StepState, note?: string): void { this.record(call, 'tool_step', { runId, index, id, state, ...(note ? { note: clip(note, 300) } : {}) }); }
  end(call: StepCall, runId: string, finished: boolean): void { this.record(call, 'tool_steps_ended', { runId, finished }); }
}

/** More steps than this in one call are not recorded one by one. */
const MAX_RECORDED_STEPS = 150;

export class StepSheet {
  private readonly lines: StepLine[];
  private cause?: string;
  private next?: string;
  private closed = false;
  private constructor(private readonly store: StepStore, private readonly call: StepCall, private readonly runId: string, private readonly ids: string[], private readonly steps: readonly StepSpec[], private readonly before: ReadonlyMap<number, RecordedStep>) {
    this.lines = steps.map((s) => ({ label: s.label, state: 'open' }));
  }

  /**
   * Begins a call, or goes on with the one that broke off. It goes on when the new call begins with every step that is
   * already done and has more to do: that is the same call sent again, also with the step that failed put right.
   */
  static open(store: StepStore, call: StepCall, steps: readonly StepSpec[], options: { /** The steps do not build on each other: each one counts by itself, in any order. */ independent?: boolean } = {}): StepSheet {
    const ids = steps.map((s) => digest(s.key));
    const last = steps.length <= MAX_RECORDED_STEPS ? store.unfinished(call) : null;
    const before = new Map<number, RecordedStep>();
    if (last && options.independent) {
      const known = new Map(last.steps.filter((s) => s.state === 'done' || s.state === 'unknown').map((s) => [s.id, s]));
      ids.forEach((id, i) => { const s = known.get(id); if (s) before.set(i, s); });
    } else if (last) {
      let settled = 0;
      while (settled < last.steps.length && (last.steps[settled].state === 'done' || last.steps[settled].state === 'unknown')) settled += 1;
      const open = last.steps.length > settled || last.steps.some((s) => s.state === 'unknown');
      // Only the part that is done, sent alone, is a new wish and not the call that broke off.
      const more = !open || ids.length > last.steps.slice(0, settled).filter((s) => s.state === 'done').length;
      if (settled > 0 && more && ids.length >= settled && last.steps.slice(0, settled).every((s, i) => s.id === ids[i])) last.steps.slice(0, settled).forEach((s, i) => before.set(i, s));
    }
    const runId = crypto.randomUUID();
    if (steps.length <= MAX_RECORDED_STEPS) {
      store.begin(call, runId, steps.map((s, i) => ({ id: ids[i], label: s.label })));
      // What the earlier call did stays on record in this one, so that a third try knows it as well.
      for (const [i, s] of before) store.mark(call, runId, i, ids[i], s.state, s.note);
    }
    return new StepSheet(store, call, runId, ids, steps, before);
  }

  /** True when a call that broke off is continued. */
  get continues(): boolean { return this.before.size > 0; }

  /** Whether step i is already done. 'stop': it began earlier and nobody can say what it did; the call ends here. */
  async skip(i: number): Promise<boolean | 'stop'> {
    const earlier = this.before.get(i);
    if (!earlier) return false;
    const step = this.steps[i];
    if (step.repeat === 'safe') return false;
    let seen: Seen = 'unknown';
    if (step.look) { try { seen = await step.look(); } catch { seen = 'unknown'; } }
    if (seen === 'not_happened') return false;
    if (seen === 'happened' || earlier.state === 'done') {
      this.lines[i] = { label: step.label, state: 'done', earlier: true, ...(earlier.note ? { note: earlier.note } : {}) };
      this.write(i, 'done', earlier.note);
      return true;
    }
    this.lines[i] = { label: step.label, state: 'unknown' };
    this.cause = `step ${i + 1} (${step.label}) began before the interruption and its end was not recorded`;
    this.next = 'look at what it did, then send only the steps that are still needed';
    return 'stop';
  }

  /** Before the step's first effect. A step that began and never ended is `unknown` from then on. */
  began(i: number): void { this.lines[i] = { label: this.steps[i].label, state: 'unknown' }; this.write(i, 'unknown'); }

  ended(i: number, end: StepEnd): void {
    if (end.ok) { this.lines[i] = { label: this.steps[i].label, state: 'done', ...(end.note ? { note: end.note } : {}) }; this.write(i, 'done', end.note); return; }
    const state: StepState = end.happened === 'unknown' ? 'unknown' : 'failed';
    this.lines[i] = { label: this.steps[i].label, state, note: end.why };
    this.cause = end.why; this.next = end.next;
    this.write(i, state, end.why);
  }

  /** Why the open steps were not begun (a "no" on the card, a stop). */
  blocked(cause: string, next?: string): void { this.cause = cause; this.next = next; }

  /** Ends the call and gives its report. Steps not begun are open. */
  close(): StepReport {
    const done = this.lines.filter((l) => l.state === 'done').length;
    const state = done === this.lines.length ? 'done' : done || this.lines.some((l) => l.state === 'unknown') ? 'partly' : 'not_done';
    if (!this.closed && this.ids.length <= MAX_RECORDED_STEPS) this.store.end(this.call, this.runId, state === 'done');
    this.closed = true;
    return { state, steps: this.lines, ...(this.cause && state !== 'done' ? { cause: this.cause } : {}), ...(this.next && state !== 'done' ? { next: this.next } : {}) };
  }

  private write(i: number, state: StepState, note?: string): void { if (this.ids.length <= MAX_RECORDED_STEPS) this.store.mark(this.call, this.runId, i, this.ids[i], state, note); }
}

/** Runs the steps in order and stops at the first that does not succeed. */
export async function runSteps(store: StepStore, call: StepCall, steps: readonly RunnableStep[], signal?: AbortSignal): Promise<StepReport> {
  const sheet = StepSheet.open(store, call, steps);
  for (let i = 0; i < steps.length; i += 1) {
    if (signal?.aborted) break;
    const skip = await sheet.skip(i);
    if (skip === 'stop') break;
    if (skip) continue;
    sheet.began(i);
    let end: StepEnd;
    try { end = await steps[i].run(signal); } catch (e) { end = { ok: false, why: e instanceof Error ? e.message : String(e), happened: 'unknown' }; }
    sheet.ended(i, end);
    if (!end.ok) break;
  }
  return sheet.close();
}

const line = (l: StepLine, i: number): string => `${i + 1}. ${l.label}${l.note ? ` (${clip(l.note, 300)})` : ''}`;

/** The one form of a result with steps: what is done first, then what is not, then why and what to do. */
export function reportText(report: StepReport): string {
  const at = (state: StepState) => report.steps.map((l, i) => ({ l, i })).filter((x) => x.l.state === state);
  const part = (title: string, state: StepState) => { const list = at(state); return list.length ? [`${title}:`, ...list.map((x) => line(x.l, x.i))] : []; };
  const head = report.state === 'done' ? 'DONE' : report.state === 'partly' ? `PARTLY DONE: ${at('done').length} of ${report.steps.length} steps` : 'NOT DONE';
  const again = report.steps.some((l) => l.state === 'done') && report.state === 'partly' && !at('unknown').length;
  return [head,
    ...part('Already done', 'done'), ...part('Not known whether it happened', 'unknown'), ...part('Failed', 'failed'), ...part('Not started', 'open'),
    ...(report.cause ? [`Cause: ${report.cause}`] : []),
    ...(report.next ? [`Next: ${report.next}`] : []),
    ...(again ? ['The same call with the failed step put right goes on from there; the steps already done are not done again.'] : []),
  ].join('\n');
}
