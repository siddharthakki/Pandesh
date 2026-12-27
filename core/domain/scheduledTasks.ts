import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { newId, nowIso } from './ids';

/**
 * Durable scheduled tasks: an instruction Core runs as an ordinary Pi attempt
 * at a wall-clock time (daily, or once). Rows live in SQLite, so schedules
 * survive Core/desktop restarts. Firing is at-most-once: nextRunAt advances
 * before the attempt is submitted, so a crash mid-fire never double-runs.
 */
export interface ScheduledTaskRecord {
  id: string;
  title: string;
  instruction: string;
  dailyTime: string;
  repeat: 'daily' | 'once';
  timezone: string;
  conversationId: string | null;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastAttemptId: string | null;
  createdAt: string;
  updatedAt: string;
  model: string | null;
  /**
   * Set when this row is a Core-executed routine (e.g. `daily_brief`) rather
   * than an instruction submitted to the model. A routine is executed by Core
   * itself, deterministically, and never opens an agent attempt.
   */
  routine: string | null;
  /** Null means daily (or once, per `repeat`). */
  recurrence: Recurrence | null;
  /** What the routine is for, in the words shown to the person. */
  purpose: string | null;
  /** The bounded authority the person approved for an unattended routine: its sources, operations and limits. */
  scope: Record<string, unknown> | null;
}

/**
 * A job that does not simply run every day: on given weekdays (0 = Sunday), every N days from an anchor date, or every N minutes of a day,
 * if wanted only between two times and on some weekdays. `until` is its last day (YYYY-MM-DD, in the zone of the job); then it is off.
 */
export type Recurrence = (
  | { kind: 'weekly'; weekdays: number[] }
  | { kind: 'interval_days'; every: number; anchor: string }
  | { kind: 'minutes'; every: number; from: string; to: string; weekdays?: number[] }
  /** On a day of the month (-1 = the last), or on the n-th weekday of it (-1 = the last). `months` (1-12): only in these, so once a year or a quarter. */
  | { kind: 'monthly'; day?: number; nth?: number; weekday?: number; months?: number[] }
) & { until?: string };

/** More often keeps the graphics card busy with looking instead of working. A job that waits for something is looked after by Core itself, more often. */
export const LEAST_MINUTES = 15;
const LEAST_LOOK_MINUTES = 5;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hm: string): number => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);

/** A run missed while KarkeDikha was not running still fires on startup if
 * it is at most this late; older misses skip to the next occurrence. */
export const SCHEDULE_CATCH_UP_MS = 6 * 60 * 60 * 1000;

function map(row: Record<string, unknown>): ScheduledTaskRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    instruction: String(row.instruction),
    dailyTime: String(row.dailyTime),
    repeat: row.repeat === 'once' ? 'once' : 'daily',
    timezone: String(row.timezone),
    conversationId: (row.conversationId as string) ?? null,
    enabled: Number(row.enabled) === 1,
    nextRunAt: String(row.nextRunAt),
    lastRunAt: (row.lastRunAt as string) ?? null,
    lastAttemptId: (row.lastAttemptId as string) ?? null,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    model: (row.model as string) ?? null,
    routine: (row.routine as string | null) ?? null,
    recurrence: row.recurrenceJson ? JSON.parse(String(row.recurrenceJson)) as Recurrence : null,
    purpose: (row.purpose as string | null) ?? null,
    scope: row.scopeJson ? JSON.parse(String(row.scopeJson)) as Record<string, unknown> : null,
  };
}

function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** UTC instant of wall-clock y-m-d hh:mm in `timeZone` (DST-correct). */
function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const first = new Date(guess.getTime() - zoneOffsetMs(guess, timeZone));
  return new Date(guess.getTime() - zoneOffsetMs(first, timeZone));
}

/** Next occurrence of `dailyTime` (HH:MM) strictly after `after`, in `timeZone`. */
export function nextDailyOccurrence(dailyTime: string, timeZone: string, after: Date): Date {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(dailyTime);
  if (!match) throw new CoreError('invalid_request', 'dailyTime must be HH:MM (24-hour)');
  const local = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(after).map((p) => [p.type, p.value]));
  for (let offset = 0; offset < 3; offset++) {
    const day = new Date(Date.UTC(+local.year, +local.month - 1, +local.day + offset));
    const candidate = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), +match[1], +match[2], timeZone);
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new CoreError('internal_error', 'could not compute next occurrence');
}

function localYmd(at: Date, timeZone: string): { y: number; m: number; d: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
}

export function validateRecurrence(r: Recurrence | null | undefined): Recurrence | null {
  if (!r) return null;
  if (r.until !== undefined) {
    const { until, ...rest } = r;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`))) throw new CoreError('invalid_request', 'until must be a date YYYY-MM-DD');
    return { ...validateRecurrence(rest as Recurrence)!, until };
  }
  if (r.kind === 'minutes') {
    const every = Math.trunc(Number(r.every)); const from = String(r.from ?? '00:00'); const to = String(r.to ?? '23:59');
    if (!(every >= LEAST_LOOK_MINUTES && every <= 720)) throw new CoreError('invalid_request', `a job can run every ${LEAST_LOOK_MINUTES} minutes to every 12 hours`);
    if (!HM.test(from) || !HM.test(to) || minutesOf(from) >= minutesOf(to)) throw new CoreError('invalid_request', 'from and to must be HH:MM (24-hour) of the same day, from before to');
    const days = [...new Set((r.weekdays ?? []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    return { kind: 'minutes', every, from, to, ...(days.length && days.length < 7 ? { weekdays: days } : {}) };
  }
  if (r.kind === 'weekly') {
    const days = [...new Set((r.weekdays ?? []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) throw new CoreError('invalid_request', 'a weekly routine needs at least one weekday (0 = Sunday … 6 = Saturday)');
    return { kind: 'weekly', weekdays: days };
  }
  if (r.kind === 'interval_days') {
    const every = Math.trunc(Number(r.every));
    if (!(every >= 2 && every <= 366)) throw new CoreError('invalid_request', 'an interval routine runs every 2–366 days');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.anchor))) throw new CoreError('invalid_request', 'an interval routine needs an anchor date YYYY-MM-DD');
    return { kind: 'interval_days', every, anchor: r.anchor };
  }
  if (r.kind === 'monthly') {
    const months = [...new Set((r.months ?? []).map(Number))].filter((m) => Number.isInteger(m) && m >= 1 && m <= 12).sort((a, b) => a - b);
    const only = months.length && months.length < 12 ? { months } : {};
    if (r.weekday !== undefined || r.nth !== undefined) {
      const nth = Number(r.nth); const weekday = Number(r.weekday);
      if (!(nth === -1 || (Number.isInteger(nth) && nth >= 1 && nth <= 4)) || !(Number.isInteger(weekday) && weekday >= 0 && weekday <= 6)) throw new CoreError('invalid_request', 'a weekday of the month is the 1st to 4th or the last (-1) one, with one weekday');
      return { kind: 'monthly', nth, weekday, ...only };
    }
    const day = Number(r.day);
    if (!(day === -1 || (Number.isInteger(day) && day >= 1 && day <= 31))) throw new CoreError('invalid_request', 'a day of the month is 1 to 31, or -1 for the last');
    return { kind: 'monthly', day, ...only };
  }
  throw new CoreError('invalid_request', 'recurrence kind must be weekly, interval_days, minutes or monthly');
}

/** The 31st of a month that has 30 days is its last day. */
function isDayOfMonth(rec: Extract<Recurrence, { kind: 'monthly' }>, day: Date): boolean {
  const d = day.getUTCDate(); const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
  if (rec.months && !rec.months.includes(day.getUTCMonth() + 1)) return false;
  if (rec.weekday === undefined) return rec.day === -1 ? d === last : d === Math.min(rec.day!, last);
  return day.getUTCDay() === rec.weekday && (rec.nth === -1 ? d + 7 > last : Math.ceil(d / 7) === rec.nth);
}

/** Next occurrence strictly after `after`: daily when there is no recurrence, else on its weekdays or interval days. */
export function nextOccurrence(task: { dailyTime: string; timezone: string; recurrence?: Recurrence | null }, after: Date): Date {
  const rec = task.recurrence ?? null;
  if (!rec) return nextDailyOccurrence(task.dailyTime, task.timezone, after);
  if (rec.kind === 'minutes') {
    const day0 = localYmd(after, task.timezone);
    for (let offset = 0; offset <= 8; offset++) {
      const day = new Date(Date.UTC(day0.y, day0.m - 1, day0.d + offset));
      if (rec.weekdays && !rec.weekdays.includes(day.getUTCDay())) continue;
      for (let at = minutesOf(rec.from); at <= minutesOf(rec.to); at += rec.every) {
        const candidate = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(at / 60), at % 60, task.timezone);
        if (candidate.getTime() > after.getTime()) return candidate;
      }
    }
    throw new CoreError('internal_error', 'could not compute next occurrence');
  }
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(task.dailyTime);
  if (!match) throw new CoreError('invalid_request', 'dailyTime must be HH:MM (24-hour)');
  const start = localYmd(after, task.timezone);
  const anchorMs = rec.kind === 'interval_days' ? Date.UTC(+rec.anchor.slice(0, 4), +rec.anchor.slice(5, 7) - 1, +rec.anchor.slice(8, 10)) : 0;
  for (let offset = 0; offset <= 400; offset++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + offset));
    const sinceAnchor = Math.round((day.getTime() - anchorMs) / 86_400_000);
    const ok = rec.kind === 'monthly' ? isDayOfMonth(rec, day) : rec.kind === 'weekly' ? rec.weekdays.includes(day.getUTCDay()) : sinceAnchor >= 0 && sinceAnchor % rec.every === 0;
    if (!ok) continue;
    const candidate = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), +match[1], +match[2], task.timezone);
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new CoreError('internal_error', 'could not compute next occurrence');
}

/** The next run would come after its last day. */
export function isPastItsEnd(task: { timezone: string; recurrence?: Recurrence | null }, next: Date): boolean {
  const until = task.recurrence?.until; if (!until) return false;
  const { y, m, d } = localYmd(next, task.timezone);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` > until;
}

/** How late a missed run may still fire: a weekly routine tolerates more delay than a daily one. */
export function catchUpWindowMs(task: { recurrence?: Recurrence | null }): number {
  const rec = task.recurrence ?? null;
  if (!rec) return SCHEDULE_CATCH_UP_MS;
  if (rec.kind === 'minutes') return Math.min(rec.every * 60_000, SCHEDULE_CATCH_UP_MS);
  if (rec.kind === 'weekly' || rec.kind === 'monthly') return 3 * 86_400_000;
  return Math.min(rec.every, 7) * 12 * 3_600_000;
}

function requireTimezone(tz: string | undefined): string {
  const zone = (tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC').trim();
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { throw new CoreError('invalid_request', `unknown timezone '${zone}'`); }
  return zone;
}

export function createScheduledTask(db: CoreDatabase, input: {
  title: string; instruction: string; dailyTime?: string; runAt?: string; timezone?: string; conversationId?: string | null; model?: string | null; routine?: string | null; now?: Date;
  recurrence?: Recurrence | null; purpose?: string | null; scope?: Record<string, unknown> | null;
}): ScheduledTaskRecord {
  const title = input.title.trim().slice(0, 200);
  const instruction = input.instruction.trim();
  if (!title || !instruction) throw new CoreError('invalid_request', 'title and instruction are required');
  if (instruction.length > 4000) throw new CoreError('invalid_request', 'instruction exceeds 4000 characters');
  const routine = input.routine ? input.routine.trim().slice(0, 64) : null;
  const timezone = requireTimezone(input.timezone);
  const now = input.now ?? new Date();
  let repeat: 'daily' | 'once';
  let dailyTime: string;
  let nextRunAt: Date;
  const recurrence = input.runAt ? null : validateRecurrence(input.recurrence);
  if (input.runAt) {
    nextRunAt = new Date(input.runAt);
    if (Number.isNaN(nextRunAt.getTime())) throw new CoreError('invalid_request', 'runAt must be an ISO date-time');
    if (nextRunAt.getTime() < now.getTime() - 60_000) throw new CoreError('invalid_request', 'runAt is in the past');
    repeat = 'once';
    dailyTime = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(nextRunAt);
  } else {
    dailyTime = recurrence?.kind === 'minutes' ? recurrence.from : String(input.dailyTime ?? '').trim();
    nextRunAt = nextOccurrence({ dailyTime, timezone, recurrence }, now);
    if (isPastItsEnd({ timezone, recurrence }, nextRunAt)) throw new CoreError('invalid_request', `it would never run: its last day is ${recurrence!.until}`);
    repeat = 'daily';
  }
  const id = newId('sched');
  const at = nowIso();
  db.run(
    `INSERT INTO scheduled_tasks (id, title, instruction, dailyTime, repeat, timezone, conversationId, enabled, nextRunAt, lastRunAt, lastAttemptId, createdAt, updatedAt, model, routine, recurrenceJson, purpose, scopeJson)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    [id, title, instruction, dailyTime, repeat, timezone, input.conversationId ?? null, nextRunAt.toISOString(), at, at, input.model ?? null, routine,
      recurrence ? JSON.stringify(recurrence) : null, input.purpose?.trim().slice(0, 300) || null, input.scope ? JSON.stringify(input.scope) : null],
  );
  return getScheduledTask(db, id);
}

const normInstruction = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * An enabled model-created schedule that is an exact duplicate of the requested one: same instruction (trimmed, case and whitespace
 * insensitive), same time (dailyTime, or the same minute for a one-time run) and same recurrence. Core routines are never matched.
 * Found live: the model called schedule_task twice with identical arguments in one turn, so the job ran twice a day.
 */
/** File names an instruction mentions ("notes/tick.txt" → "tick.txt"), to recognise the same job written two ways. */
function fileNamesIn(text: string): Set<string> {
  const found = text.toLowerCase().split('\\').join('/').match(/[\w.\-/]+\.[a-z0-9]{1,6}\b/g) ?? [];
  return new Set(found.map((f) => f.split('/').pop() ?? f).filter((f) => f.length > 2));
}

/**
 * An existing schedule this request would duplicate. Exact: the same instruction (normalized) at the same time. Same request:
 * with `createdSince` (the start of the turn asking), a schedule created since then for the same time that names the same file is
 * the same job reworded (scratch S59, 2026-12-08: "Write the text "tick" into a file named notes/tick.txt" and then "Create a file
 * named notes/tick.txt containing exactly: tick", 6 s apart, became two daily schedules).
 */
/**
 * When a one-time schedule should run, from what the model sent. Build 305: in three live acceptance runs the model sent
 * only {"time":"08:54"} for "two minutes from now"; that was neither a daily time nor a date and time, so the tool
 * answered "dailyTime must be HH:MM" twice and the model gave up on scheduling and did the job at once instead. A time
 * on its own now means the next time it is that time (today, or tomorrow when it has passed). Returns undefined when the
 * arguments describe no one-time run (then it is a daily schedule, or an error the caller reports).
 */
export function resolveOneTimeRunAt(args: { date?: unknown; time?: unknown; inMinutes?: unknown; dailyTime?: unknown }, opts: { nowMs: number; timeZone: string; toIso: (date: string, time: string) => string }): string | undefined {
  const time = typeof args.time === 'string' ? args.time.trim() : '';
  const date = typeof args.date === 'string' ? args.date.trim() : '';
  if (date && time) return opts.toIso(date, time);
  if (args.inMinutes !== undefined && args.inMinutes !== null && Number.isFinite(Number(args.inMinutes))) return new Date(opts.nowMs + Number(args.inMinutes) * 60_000).toISOString();
  if (time && !args.dailyTime && /^\d{1,2}:\d{2}$/.test(time)) {
    const localDate = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: opts.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    const padded = time.padStart(5, '0');
    const today = opts.toIso(localDate(opts.nowMs), padded);
    return Date.parse(today) > opts.nowMs + 15_000 ? today : opts.toIso(localDate(opts.nowMs + 24 * 3_600_000), padded);
  }
  return undefined;
}

/**
 * The model a schedule created in this turn should run on: the one the request itself asked for, or none.
 *
 * Build 304. A schedule used to store the model the creating turn happened to be running on. On 2026-12-08 that turn was
 * a retry on the 27B after the 26B had failed once, so the schedule was pinned to the 27B; when it fired two minutes later
 * it pushed the chat model off the GPU in the middle of the next request. A model the owner picked is still kept (the
 * request names it); Auto and a fallback store none, and the run then uses the current chat model.
 */
export function scheduleModelForAttempt(db: CoreDatabase, attemptId: string): string | null {
  const row = db.get<{ requestedModel: string | null }>('SELECT r.requestedModel AS requestedModel FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [attemptId]);
  const model = row?.requestedModel?.trim();
  return model ? model : null;
}

export function findDuplicateScheduledTask(db: CoreDatabase, input: { instruction: string; dailyTime?: string; runAt?: string; recurrence?: Recurrence | null; createdSince?: string }): ScheduledTaskRecord | null {
  const want = normInstruction(input.instruction);
  const wantFiles = fileNamesIn(input.instruction);
  const rec = input.runAt ? null : (input.recurrence ? JSON.stringify(validateRecurrence(input.recurrence)) : null);
  const sameSlot = (t: ScheduledTaskRecord) => {
    if (input.runAt) {
      const at = new Date(input.runAt).getTime();
      return t.repeat === 'once' && !Number.isNaN(at) && Math.floor(new Date(t.nextRunAt).getTime() / 60_000) === Math.floor(at / 60_000);
    }
    return t.repeat === 'daily' && (t.recurrence?.kind === 'minutes' || t.dailyTime === String(input.dailyTime ?? '').trim()) && (t.recurrence ? JSON.stringify(t.recurrence) : null) === rec;
  };
  for (const t of listScheduledTasks(db)) {
    if (t.routine || !sameSlot(t)) continue;
    if (normInstruction(t.instruction) === want) return t;
    if (input.createdSince && t.createdAt >= input.createdSince && wantFiles.size > 0 && [...fileNamesIn(t.instruction)].some((f) => wantFiles.has(f))) return t;
  }
  return null;
}

export function getScheduledTask(db: CoreDatabase, id: string): ScheduledTaskRecord {
  const row = db.get<Record<string, unknown>>('SELECT * FROM scheduled_tasks WHERE id = ?', [id]);
  if (!row) throw new CoreError('not_found', `scheduled task ${id} not found`);
  return map(row);
}

export function listScheduledTasks(db: CoreDatabase, includeDisabled = false): ScheduledTaskRecord[] {
  return db.all<Record<string, unknown>>(
    `SELECT * FROM scheduled_tasks ${includeDisabled ? '' : 'WHERE enabled = 1'} ORDER BY nextRunAt ASC`,
  ).map(map);
}

export function cancelScheduledTask(db: CoreDatabase, id: string): ScheduledTaskRecord {
  getScheduledTask(db, id);
  // `cancelledAt` tells "the person stopped it" from a one-time task's "off because its run was claimed"; a run that still
  // waits for its next try ends here too.
  db.transaction(() => {
    db.run('UPDATE scheduled_tasks SET enabled = 0, cancelledAt = COALESCE(cancelledAt, ?), updatedAt = ? WHERE id = ?', [nowIso(), nowIso(), id]);
    db.run("UPDATE routine_runs SET status = 'skipped', finishedAt = ?, summary = 'Cancelled by the person before it ran.' WHERE taskId = ? AND status = 'waiting'", [nowIso(), id]);
  });
  // A cancelled routine keeps no standing write permission.
  db.run("UPDATE routine_write_grants SET status = 'revoked', revokedBy = 'core', revokedAt = ?, revokeReason = 'the routine was cancelled' WHERE taskId = ? AND status = 'active'", [nowIso(), id]);
  return getScheduledTask(db, id);
}

/**
 * Turns a daily task on or off. Enabling recomputes the next occurrence from
 * now, so a routine that was switched off for a week does not fire for the
 * week it was off.
 */
export function setScheduledTaskEnabled(
  db: CoreDatabase,
  id: string,
  enabled: boolean,
  now: Date = new Date(),
): ScheduledTaskRecord {
  const task = getScheduledTask(db, id);
  if (task.repeat === 'once') {
    if (enabled) throw new CoreError('invalid_transition', 'a one-time task cannot be re-enabled');
    return cancelScheduledTask(db, id);
  }
  const at = nowIso();
  if (enabled) {
    const next = nextOccurrence(task, now).toISOString();
    if (isPastItsEnd(task, new Date(next))) throw new CoreError('invalid_transition', `its last day was ${task.recurrence!.until}`);
    db.run('UPDATE scheduled_tasks SET enabled = 1, nextRunAt = ?, updatedAt = ? WHERE id = ?', [next, at, id]);
  } else {
    db.run('UPDATE scheduled_tasks SET enabled = 0, updatedAt = ? WHERE id = ?', [at, id]);
  }
  return getScheduledTask(db, id);
}

/** Moves a daily task to a new time of day (and optionally a new zone). */
export function rescheduleDailyTask(
  db: CoreDatabase,
  id: string,
  input: { dailyTime: string; timezone?: string; now?: Date; recurrence?: Recurrence | null },
): ScheduledTaskRecord {
  const task = getScheduledTask(db, id);
  if (task.repeat === 'once') throw new CoreError('invalid_transition', 'a one-time task cannot be rescheduled');
  const timezone = requireTimezone(input.timezone ?? task.timezone);
  const dailyTime = String(input.dailyTime ?? '').trim();
  const recurrence = input.recurrence === undefined ? task.recurrence : validateRecurrence(input.recurrence);
  const next = nextOccurrence({ dailyTime, timezone, recurrence }, input.now ?? new Date()).toISOString();
  db.run('UPDATE scheduled_tasks SET dailyTime = ?, timezone = ?, recurrenceJson = ?, nextRunAt = ?, updatedAt = ? WHERE id = ?', [
    dailyTime, timezone, recurrence ? JSON.stringify(recurrence) : null, next, nowIso(), id,
  ]);
  return getScheduledTask(db, id);
}

/** Replaces a routine's approved scope (and optionally its title or purpose). The caller owns the approval. */
export function updateScheduledTaskScope(db: CoreDatabase, id: string, input: { scope: Record<string, unknown>; title?: string; purpose?: string }): ScheduledTaskRecord {
  getScheduledTask(db, id);
  db.run('UPDATE scheduled_tasks SET scopeJson = ?, title = COALESCE(?, title), purpose = COALESCE(?, purpose), updatedAt = ? WHERE id = ?', [
    JSON.stringify(input.scope), input.title?.trim().slice(0, 200) || null, input.purpose?.trim().slice(0, 300) || null, nowIso(), id,
  ]);
  return getScheduledTask(db, id);
}

/** Every scheduled task of one routine kind, including the disabled ones. */
export function listRoutineTasks(db: CoreDatabase, routine: string): ScheduledTaskRecord[] {
  return db.all<Record<string, unknown>>(
    'SELECT * FROM scheduled_tasks WHERE routine = ? ORDER BY createdAt ASC',
    [routine],
  ).map(map);
}

/**
 * Claims every due task: advances (or disables) its schedule first, then
 * returns the claimed runs for the caller to submit. Runs missed by more than
 * SCHEDULE_CATCH_UP_MS are skipped to their next occurrence, not fired.
 */
export function claimDueScheduledTasks(
  db: CoreDatabase,
  now = new Date(),
  onMissed?: (task: ScheduledTaskRecord, dueAt: string) => void,
): Array<{ task: ScheduledTaskRecord; late: boolean }> {
  const due = db.all<Record<string, unknown>>(
    'SELECT * FROM scheduled_tasks WHERE enabled = 1 AND nextRunAt <= ? ORDER BY nextRunAt ASC',
    [now.toISOString()],
  ).map(map);
  const claimed: Array<{ task: ScheduledTaskRecord; late: boolean }> = [];
  for (const task of due) {
    const lateness = now.getTime() - new Date(task.nextRunAt).getTime();
    const fire = lateness <= catchUpWindowMs(task);
    const at = nowIso();
    // Compare-and-swap: the claim only counts if this caller is the one that moved the row off the nextRunAt it read. A second
    // claimer (another tick, another Core on the same database) that read the same due row changes nothing and fires nothing.
    // Live S59 on scratch (2026-12-07): one paused daily run became two attempts 15 ms apart after resume.
    let changes: number | bigint;
    if (task.repeat === 'once') {
      changes = db.run('UPDATE scheduled_tasks SET enabled = 0, lastRunAt = ?, updatedAt = ? WHERE id = ? AND enabled = 1 AND nextRunAt = ?', [fire ? at : task.lastRunAt, at, task.id, task.nextRunAt]).changes;
    } else {
      const next = nextOccurrence(task, now).toISOString();
      // After its last day it is off. `nextRunAt` past that day tells "finished" from "switched off by the person".
      if (isPastItsEnd(task, new Date(next))) changes = db.run('UPDATE scheduled_tasks SET enabled = 0, nextRunAt = ?, lastRunAt = ?, updatedAt = ? WHERE id = ? AND enabled = 1 AND nextRunAt = ?', [next, fire ? at : task.lastRunAt, at, task.id, task.nextRunAt]).changes;
      else changes = db.run('UPDATE scheduled_tasks SET nextRunAt = ?, lastRunAt = ?, updatedAt = ? WHERE id = ? AND enabled = 1 AND nextRunAt = ?', [next, fire ? at : task.lastRunAt, at, task.id, task.nextRunAt]).changes;
    }
    if (Number(changes) !== 1) continue;
    if (fire) claimed.push({ task, late: lateness > 120_000 });
    else onMissed?.(task, task.nextRunAt);
  }
  return claimed;
}

export function recordScheduledRun(db: CoreDatabase, id: string, input: { attemptId: string; conversationId: string }): void {
  db.run('UPDATE scheduled_tasks SET lastAttemptId = ?, conversationId = ?, updatedAt = ? WHERE id = ?', [input.attemptId, input.conversationId, nowIso(), id]);
}
