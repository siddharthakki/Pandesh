/**
 * "When this happens, do that": what a job waits for, looked at by Core itself, without the model.
 *
 * Every few minutes Core reads the mail headers, the calendar or a folder the person named, and compares with what it has seen. Only when
 * something new is there does the model wake up. Each thing has a stable id (account and message, event and start, file with size and time),
 * the ids that were seen are kept with the job, and they are written in the same transaction as the run that acts on them: a restart, or
 * hundreds of looks with nothing new, neither repeat nor lose anything. While the PC sleeps nothing is lost either: the next look finds it.
 *
 * What stands in a mail or an event comes from other people. It is handed to the model as information, never as an instruction.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import type { ConnectorId } from '../shared/wireTypes';
import { readConnector } from './assistantBrief';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import { listing } from './watches';

export type Trigger =
  | { kind: 'mail'; search: string }
  | { kind: 'folder'; folder: string; extensions: string[] }
  | { kind: 'before_event'; minutes: number }
  | { kind: 'calendar_change' };
export interface Happened { id: string; text: string; /** When it came, to tell at the first look what is newer than the job. */ at?: number }
/** `seen`: ids already known. `events`: the calendar as it was, to name what is gone. */
export interface TriggerState { seen: string[]; events?: Record<string, { text: string; startMs: number }>; failures?: number }
export type Looked = { ok: true; happened: Happened[]; state: TriggerState } | { ok: false; reason: string };
export interface LookDeps { db: CoreDatabase; adapters: Map<ConnectorId, ConnectorAdapter>; cwd: string; timezone: string; /** When the job was set up. */ since: number; now?: () => number; read?: typeof readConnector }

/** Looking costs nothing but a short read, so it may be more often than a run of the model. */
export const LOOK_EVERY_MINUTES = 5;
/** A look that fails this often in a row is told, once a day; it goes on looking. */
export const LOOK_FAILURES_TOLD = 6;
const MOST_SEEN = 800;
const MOST_TOLD = 10;
/** A file still being written is left for the next look. */
const SETTLED_MS = 20_000;
const CHANGES_DAYS = 14;

const key = (taskId: string): string => `trigger:${taskId}`;
export const triggerState = (db: CoreDatabase, taskId: string): TriggerState | null => getMetadata<TriggerState>(db, key(taskId)) ?? null;
export const saveTriggerState = (db: CoreDatabase, taskId: string, s: TriggerState): void => setMetadata(db, key(taskId), { ...s, seen: s.seen.slice(-MOST_SEEN) });

const line = (v: unknown, max = 160): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const short = (v: string): string => crypto.createHash('sha256').update(v).digest('hex').slice(0, 20);
/** An event says when it is as "start": a date-time or a date, itself or inside an object. */
function startOf(e: Record<string, unknown>): string { const s = e.start as unknown; const v = s && typeof s === 'object' ? (s as { dateTime?: string; date?: string }).dateTime ?? (s as { date?: string }).date : s; return typeof v === 'string' ? v : ''; }

/** At the first look only what came after the job was set up is new; the rest is remembered. */
export async function look(trigger: Trigger, before: TriggerState | null, deps: LookDeps): Promise<Looked> {
  const now = (deps.now ?? Date.now)(); const seen = new Set(before?.seen ?? []);
  const fresh = (all: Happened[], extra: Partial<TriggerState> = {}): Looked => {
    const happened = all.filter((h) => (before ? !seen.has(h.id) : h.at !== undefined && h.at >= deps.since));
    // More than fits in one run stays unseen for the next one.
    const told = happened.slice(0, MOST_TOLD); const left = new Set(happened.slice(MOST_TOLD).map((h) => h.id));
    return { ok: true, happened: told, state: { seen: [...new Set([...(before?.seen ?? []), ...all.filter((h) => !left.has(h.id)).map((h) => h.id)])].slice(-MOST_SEEN), ...extra } };
  };
  if (trigger.kind === 'folder') {
    let files: ReturnType<typeof listing>; try { files = listing(trigger.folder, trigger.extensions); } catch { return { ok: false, reason: `the folder ${trigger.folder} cannot be read` }; }
    return fresh(files.filter((f) => now - f.mtimeMs >= SETTLED_MS).map((f) => ({ id: short(`${f.name}|${f.size}|${f.mtimeMs}`), at: f.mtimeMs, text: `new or changed file ${path.join(trigger.folder, f.name)} (${f.size} bytes)` })));
  }
  const read = deps.read ?? readConnector; const signal = AbortSignal.timeout(60_000);
  if (trigger.kind === 'mail') {
    const r = await read(deps.db, deps.adapters, 'gmail', 'gmail_search', { query: `${trigger.search} newer_than:3d`.trim(), maxResults: 25 }, deps.cwd, signal);
    if (!r.ok) return { ok: false, reason: r.reason ?? 'the mail could not be read' };
    const mails = ((r.data as { results?: unknown } | undefined)?.results ?? []) as Array<Record<string, unknown>>;
    return fresh(mails.filter((m) => m.id).map((m) => ({ id: short(`${m.accountEmail ?? m.account ?? ''}|${m.id}`), at: Date.parse(String(m.receivedAt ?? '')) || undefined, text: `mail from ${line(m.from)}, subject "${line(m.subject)}", received ${line(m.receivedLocal ?? m.receivedAt, 40)}: ${line(m.snippet, 200)} [message id ${line(m.id, 40)}${m.accountEmail ? `, account ${line(m.accountEmail, 80)}` : ''}]` })));
  }
  const days = trigger.kind === 'before_event' ? 2 : CHANGES_DAYS; const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: deps.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  const r = await read(deps.db, deps.adapters, 'google_calendar', 'calendar_list_events', { from: day(now), to: day(now + days * 86_400_000), maxResults: 50 }, deps.cwd, signal);
  if (!r.ok) return { ok: false, reason: r.reason ?? 'the calendar could not be read' };
  // With one of several accounts out of reach its events are missing, not gone: such a look counts for nothing.
  if (r.reason && trigger.kind === 'calendar_change') return { ok: false, reason: r.reason };
  const events = (((r.data as { events?: unknown } | undefined)?.events ?? []) as Array<Record<string, unknown>>).map((e) => { const start = startOf(e); return { id: String(e.id ?? e.eventId ?? `${e.summary}|${start}`), start, startMs: Date.parse(start), what: line(e.summary ?? e.title ?? 'event'), where: line(e.location, 120) }; }).filter((e) => Number.isFinite(e.startMs));
  const told = (e: (typeof events)[number]) => `"${e.what}" at ${new Date(e.startMs).toLocaleString('en-GB', { timeZone: deps.timezone, dateStyle: 'medium', timeStyle: 'short' })}${e.where ? `, ${e.where}` : ''}`;
  if (trigger.kind === 'before_event') {
    // An event that is moved has another start and counts again. All-day events have no hour to be reminded before.
    const soon = events.filter((e) => e.start.length > 10 && e.startMs > now && e.startMs - now <= trigger.minutes * 60_000);
    return fresh(soon.map((e) => ({ id: short(`${e.id}|${e.start}`), at: now, text: `${told(e)} begins in ${Math.round((e.startMs - now) / 60_000)} minutes` })));
  }
  const was = before?.events ?? {}; const is: NonNullable<TriggerState['events']> = {}; const happened: Array<Happened & { event: string }> = [];
  for (const e of events) { is[e.id] = { text: told(e), startMs: e.startMs }; const old = was[e.id]; if (!old && e.startMs <= now + (days - 1) * 86_400_000) happened.push({ id: short(`new|${e.id}|${told(e)}`), text: `new in the calendar: ${told(e)}`, event: e.id }); else if (old && old.text !== is[e.id].text) happened.push({ id: short(`changed|${e.id}|${is[e.id].text}`), text: `changed: ${old.text} is now ${is[e.id].text}`, event: e.id }); }
  // A list that is full may simply not have shown it.
  if (events.length < 50) for (const [id, old] of Object.entries(was)) if (!is[id] && old.startMs > now) happened.push({ id: short(`gone|${id}|${old.text}`), text: `no longer in the calendar: ${old.text}`, event: id });
  if (!before) return { ok: true, happened: [], state: { seen: [], events: is } };
  // More than fits in one run waits for the next one: such an event is remembered the way it was before, so the next look finds the change again.
  for (const h of happened.slice(MOST_TOLD)) { if (was[h.event]) is[h.event] = was[h.event]; else delete is[h.event]; }
  return { ok: true, happened: happened.slice(0, MOST_TOLD).map(({ id, text }) => ({ id, text })), state: { seen: [], events: is } };
}

/** What a job waits for, out of the arguments of schedule_task. */
export function triggerFrom(args: Record<string, unknown>): Trigger | { error: string } | null {
  if (typeof args.whenMail === 'string' && args.whenMail.trim()) return { kind: 'mail', search: args.whenMail.trim().slice(0, 300) };
  if (typeof args.whenFolder === 'string' && args.whenFolder.trim()) {
    const folder = path.resolve(args.whenFolder.trim());
    try { if (!fs.statSync(folder).isDirectory()) return { error: `${folder} is no folder` }; } catch { return { error: `the folder ${folder} does not exist` }; }
    const extensions = (Array.isArray(args.fileTypes) ? args.fileTypes.map(String) : typeof args.fileTypes === 'string' ? args.fileTypes.split(/[,;\s]+/) : []).map((e) => e.trim().toLowerCase().replace(/^\*?\.?/, '.')).filter((e) => /^\.[a-z0-9]{1,8}$/.test(e));
    return { kind: 'folder', folder, extensions };
  }
  if (Number(args.minutesBeforeEvent) > 0) return { kind: 'before_event', minutes: Math.min(1440, Math.max(5, Math.trunc(Number(args.minutesBeforeEvent)))) };
  return args.whenCalendarChanges === true ? { kind: 'calendar_change' } : null;
}
export const describeTrigger = (t: Trigger): string => t.kind === 'mail' ? `when a mail comes that fits "${t.search}"` : t.kind === 'folder' ? `when a ${t.extensions.length ? `${t.extensions.join(' or ')} ` : ''}file is new in ${t.folder}` : t.kind === 'before_event' ? `${t.minutes} minutes before each calendar event` : 'when something in the calendar changes';
