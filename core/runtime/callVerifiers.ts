/**
 * Verified completion, slice 1: a tool's success response is not proof. After a consequential write Core reads back what
 * was actually persisted, independently of the call's own answer, and compares it with what the call said it stored and,
 * where the request named it unambiguously, with what the user asked for. The result rides in the tool result's
 * `details.verification`, so the turn ledger, the stored invocation evidence and judgeTurn all see the same read-back.
 *
 * Never deletes or undoes anything: a reminder stored at the wrong time is reported, not removed.
 */
import type { CoreDatabase } from '../db/connection';
import { getMemoryFact, normalizeMemoryText } from '../domain/memory';
import { getReminder } from '../domain/everydayTools';
import { formatZoned, parseClock, resolveTimeExpression, zonedParts } from '../domain/timeResolution';
import { withoutPastedData } from './makeIntent';
import type { CallVerification, VerificationCheck } from './turnOutcome';

const pad = (n: number) => String(n).padStart(2, '0');

/** The memory id a memory_remember / memory_correct result names, or null. */
export function memoryIdFromOutput(outputText: string): string | null {
  const m = /"memoryId"\s*:\s*"([^"]+)"/.exec(String(outputText ?? ''));
  return m ? m[1] : null;
}

/**
 * Reads the memory row back. It must exist, be active, and hold the requested value (unless the value was redacted on
 * the way in, which makes the value not comparable: then coversObjective stays undefined).
 */
export function verifyMemoryWrite(db: CoreDatabase, toolName: string, outputText: string, requestedValue: string): CallVerification {
  const checks: VerificationCheck[] = [];
  const id = memoryIdFromOutput(outputText);
  checks.push({ name: 'memory_id_returned', ok: Boolean(id), ...(id ? { detail: id } : {}) });
  if (!id) return { ok: false, checks, detail: `${toolName} returned no memory id, so nothing can be confirmed as stored` };
  let row: ReturnType<typeof getMemoryFact> | null = null;
  try { row = getMemoryFact(db, id); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row) });
  if (!row) return { ok: false, checks, detail: `${toolName} reported memory ${id}, but reading it back found no such memory; nothing is stored` };
  checks.push({ name: 'row_active', ok: row.state === 'active', detail: row.state });
  if (row.state !== 'active') return { ok: false, checks, detail: `memory ${id} is ${row.state}, not active` };
  let redacted = false;
  try { redacted = Boolean((JSON.parse(outputText) as { redaction?: { applied?: boolean } }).redaction?.applied); } catch { /* plain text */ }
  const want = normalizeMemoryText(requestedValue);
  if (redacted || !want) {
    checks.push({ name: 'value_matches', ok: true, detail: redacted ? 'value redacted on storage; not comparable' : 'no requested value to compare' });
    return { ok: true, checks };
  }
  const have = normalizeMemoryText(row.displayValue || row.normalizedValue);
  const matches = have === want || have.includes(want) || want.includes(have);
  checks.push({ name: 'value_matches', ok: matches });
  if (!matches) return { ok: false, coversObjective: false, checks, detail: `memory ${id} holds "${row.displayValue.slice(0, 120)}", not the value that was asked to be stored` };
  return { ok: true, coversObjective: true, checks };
}

export interface ReminderObjective {
  /** 'instant': a day and a clock time, or "in N minutes"; 'wall_time': only a clock time (any day). */
  kind: 'instant' | 'wall_time';
  /** For 'instant'. */
  utc?: string;
  toleranceMs?: number;
  /** For 'wall_time': HH:MM in the reminder's zone. */
  hm?: string;
  /** The words of the request the objective came from. */
  phrase: string;
}

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, sixty: 60 };

/**
 * The time the request asks the reminder for, only when it is unambiguous: an explicit clock time (with am/pm or HH:MM),
 * optionally with today / tonight / tomorrow / the day after tomorrow / an ISO date, or "in N minutes/hours". Anything
 * relative to something else (before, after, earlier, later), repeating, or naming several times gives null: not checked.
 */
export function reminderObjective(requestText: string, nowMs: number, timeZone: string): ReminderObjective | null {
  const text = withoutPastedData(String(requestText ?? '')).toLowerCase().replace(/\s+/g, ' ');
  if (/\b(?:before|after|earlier|later|every|each|daily|weekly|monthly|until|between|or)\b/.test(text)) return null;
  const rel = [...text.matchAll(/\bin\s+(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty-five|sixty)\s+(minutes?|mins?|hours?|hrs?)\b/g)];
  const clockAmPm = [...text.matchAll(/\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)(?![a-z])/g)];
  const rest = clockAmPm.reduce((t, m) => t.replace(m[0], ' '), text);
  const clock24 = [...rest.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  const named = [...rest.matchAll(/\b(?:noon|midnight)\b/g)];
  const clocks = [...clockAmPm, ...clock24, ...named];
  if (rel.length + clocks.length !== 1) return null;
  if (rel.length) {
    const n = /^\d+$/.test(rel[0][1]) ? Number(rel[0][1]) : NUMBER_WORDS[rel[0][1]];
    if (!n) return null;
    const ms = nowMs + n * (/^h/.test(rel[0][2]) ? 3_600_000 : 60_000);
    return { kind: 'instant', utc: new Date(ms).toISOString(), toleranceMs: 3 * 60_000, phrase: rel[0][0] };
  }
  const parsed = parseClock(clocks[0][0]);
  if ('error' in parsed || !parsed.time) return null;
  const day = /\b(day after tomorrow|tomorrow|tonight|today|\d{4}-\d{2}-\d{2})\b/.exec(text);
  if (day) {
    const resolved = resolveTimeExpression(`${day[1]} at ${parsed.time}`, nowMs, timeZone);
    if ('error' in resolved || !resolved.utc) return null;
    return { kind: 'instant', utc: resolved.utc, toleranceMs: 60_000, phrase: `${day[1]} ${clocks[0][0].trim()}` };
  }
  return { kind: 'wall_time', hm: parsed.time, phrase: clocks[0][0].trim() };
}

/**
 * Reads the reminder back: it must exist, be scheduled, and carry exactly the title and due time the call stored; then,
 * when the request named its time unambiguously, the due time must be that time.
 */
export function verifyReminder(db: CoreDatabase, reminderId: string, stored: { title: string; dueAt: string }, objective: ReminderObjective | null): CallVerification {
  const checks: VerificationCheck[] = [];
  let row: ReturnType<typeof getReminder> | null = null;
  try { row = getReminder(db, reminderId); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row), detail: reminderId });
  if (!row) return { ok: false, checks, detail: `reminder ${reminderId} was reported created, but reading it back found nothing` };
  checks.push({ name: 'scheduled', ok: row.status === 'scheduled', detail: row.status });
  checks.push({ name: 'title_matches', ok: row.title === stored.title });
  const dueMs = Date.parse(row.dueAt);
  checks.push({ name: 'due_matches_call', ok: dueMs === Date.parse(stored.dueAt), detail: row.dueAt });
  if (!checks.every((c) => c.ok)) return { ok: false, checks, detail: `reminder ${reminderId} as stored does not match what the call wrote` };
  if (!objective) return { ok: true, checks };
  const tz = row.timezone || 'UTC';
  let asked: string;
  let matches: boolean;
  if (objective.kind === 'instant') {
    const want = Date.parse(objective.utc!);
    matches = Math.abs(dueMs - want) <= (objective.toleranceMs ?? 60_000);
    asked = formatZoned(want, tz);
  } else {
    const p = zonedParts(dueMs, tz);
    matches = `${pad(p.hour)}:${pad(p.minute)}` === objective.hm;
    asked = `${objective.hm} (${tz})`;
  }
  checks.push({ name: 'time_as_requested', ok: matches, detail: `asked "${objective.phrase}"` });
  if (!matches) {
    return { ok: false, coversObjective: false, checks, detail: `STORED, BUT NOT AS ASKED: the reminder is due ${formatZoned(dueMs, tz)}, but the request asked for ${asked}; the reminder was not removed` };
  }
  return { ok: true, coversObjective: true, checks };
}
