/**
 * Pandesh Sees, slice 1 (pure; tested in apps/desktop/test/observer.test.ts): what the desktop observer keeps.
 *
 * Owner 2026-12-18: "Pandesh can see everything and learn", switched on for this PC (memory: pandesh-sees-directive).
 * The directive's limits hold here: local only, no keystrokes, no screen pixels in this slice, a visible pause, and
 * everything kept is shown in the panel and can be wiped. Window titles of private browsing and password managers are
 * not kept (only the app name).
 *
 * A sample is what the foreground looked like at one moment; samples become app sessions (app + title + how long) and a
 * few events (an error dialog appeared, a fullscreen app or Do Not Disturb started or ended).
 */

export interface ObserverSample {
  at: number;
  pid: number;
  /** Process name without .exe, e.g. "chrome". */
  app: string;
  title: string;
  /** The foreground window covers its whole monitor (a game, a video, a presentation). */
  fullscreen: boolean;
  /** Windows' own notification state (SHQueryUserNotificationState): 5 = accepts notifications. */
  notifyState: number;
  /** Seconds since the last keyboard or mouse input (Electron powerMonitor). */
  idleSeconds: number;
}

export interface ObserverSession { app: string; title: string; start: number; end: number }
export type ObserverEventKind = 'error_seen' | 'quiet_started' | 'quiet_ended' | 'away' | 'back';
export interface ObserverEvent { at: number; kind: ObserverEventKind; app?: string; detail: string }

export interface ObserverState {
  paused: boolean;
  sessions: ObserverSession[];
  events: ObserverEvent[];
  /** The session still open (not yet in `sessions`). */
  current: ObserverSession | null;
  quiet: boolean;
  away: boolean;
}

export const MAX_SESSIONS = 2000;
export const MAX_EVENTS = 500;
/** No input for this long: away (the open session ends; nothing is counted while away). */
export const AWAY_AFTER_S = 180;
/** A session shorter than this (alt-tab passing through) is not kept. */
export const MIN_SESSION_MS = 3000;

/** SHQueryUserNotificationState values that mean "do not interrupt": busy, fullscreen D3D, presentation, quiet time. */
const QUIET_NOTIFY_STATES = new Set([2, 3, 4, 6]);
const PRIVATE_TITLE = /\b(?:InPrivate|Incognito|Private Browsing)\b/i;
const PRIVATE_APPS = /^(?:1password|keepass(?:xc)?|bitwarden|lastpass|dashlane|keeper|enpass|credentialuibroker)$/i;
const ERROR_TITLE = /\b(?:error|failed|failure|exception|not responding|crash(?:ed)?|fehler|fatal)\b/i;

export const emptyObserverState = (): ObserverState => ({ paused: false, sessions: [], events: [], current: null, quiet: false, away: false });

/** The title kept for a window: none for private browsing and password managers. */
export function keptTitle(app: string, title: string): string {
  if (PRIVATE_APPS.test(app) || PRIVATE_TITLE.test(title)) return '(private)';
  return title.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** Quiet: fullscreen, Windows says do not interrupt, or the notification state is unknown (not read: never assume it is fine). */
export const isQuiet = (s: Pick<ObserverSample, 'fullscreen' | 'notifyState'>): boolean => s.fullscreen || s.notifyState < 1 || QUIET_NOTIFY_STATES.has(s.notifyState);

const pushCapped = <T>(list: T[], item: T, cap: number): T[] => { const next = [...list, item]; return next.length > cap ? next.slice(next.length - cap) : next; };

function closeCurrent(state: ObserverState, at: number): ObserverState {
  const c = state.current;
  if (!c) return state;
  const done = { ...c, end: at };
  const keep = done.end - done.start >= MIN_SESSION_MS;
  return { ...state, current: null, sessions: keep ? pushCapped(state.sessions, done, MAX_SESSIONS) : state.sessions };
}

/** One sample in; the new state out. Paused: nothing changes. Own windows (Pandesh) are filtered by the caller. */
export function observe(state: ObserverState, s: ObserverSample): ObserverState {
  if (state.paused) return state;
  let next = state;
  const away = s.idleSeconds >= AWAY_AFTER_S;
  if (away !== next.away) {
    next = away ? closeCurrent(next, s.at - s.idleSeconds * 1000) : next;
    next = { ...next, away, events: pushCapped(next.events, { at: s.at, kind: away ? 'away' : 'back', detail: away ? `no input for ${Math.round(s.idleSeconds / 60)} min` : 'input again' }, MAX_EVENTS) };
  }
  const quiet = isQuiet(s);
  if (quiet !== next.quiet) {
    next = { ...next, quiet, events: pushCapped(next.events, { at: s.at, kind: quiet ? 'quiet_started' : 'quiet_ended', app: s.app, detail: quiet ? (s.fullscreen ? 'fullscreen app' : s.notifyState < 1 ? 'notification state unknown' : 'Windows: do not disturb') : 'notifications allowed again' }, MAX_EVENTS) };
  }
  if (away) return next;
  // An ignored foreground window (Pandesh itself, the desktop) ends the open session, so its time is not counted to the
  // previous app (ChatGPT review of #329, Room #476).
  if (!s.app) return closeCurrent(next, s.at);
  const title = keptTitle(s.app, s.title);
  const c = next.current;
  if (c && c.app === s.app && c.title === title) return { ...next, current: { ...c, end: s.at } };
  next = closeCurrent(next, s.at);
  if (ERROR_TITLE.test(title) && title !== '(private)') {
    next = { ...next, events: pushCapped(next.events, { at: s.at, kind: 'error_seen', app: s.app, detail: title }, MAX_EVENTS) };
  }
  return { ...next, current: { app: s.app, title, start: s.at, end: s.at } };
}

export interface AppTotal { app: string; ms: number }

/** Time per app since `since` (closed sessions plus the open one), largest first. */
export function appTotals(state: ObserverState, since: number, now: number): AppTotal[] {
  const totals = new Map<string, number>();
  const add = (x: ObserverSession, end: number) => {
    const ms = Math.max(0, end - Math.max(x.start, since));
    if (ms > 0) totals.set(x.app, (totals.get(x.app) ?? 0) + ms);
  };
  for (const x of state.sessions) if (x.end > since) add(x, x.end);
  if (state.current && !state.away) add(state.current, now);
  return [...totals].map(([app, ms]) => ({ app, ms })).sort((a, b) => b.ms - a.ms);
}

/** A parsed store file, field by field; anything malformed starts empty. */
export function parseObserverState(raw: unknown): ObserverState {
  const out = emptyObserverState();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  const okSession = (x: any): x is ObserverSession => x && typeof x.app === 'string' && typeof x.title === 'string' && Number.isFinite(x.start) && Number.isFinite(x.end);
  const okEvent = (x: any): x is ObserverEvent => x && typeof x.kind === 'string' && typeof x.detail === 'string' && Number.isFinite(x.at);
  if (Array.isArray(r.sessions)) out.sessions = r.sessions.filter(okSession).slice(-MAX_SESSIONS);
  if (Array.isArray(r.events)) out.events = r.events.filter(okEvent).slice(-MAX_EVENTS);
  return out;
}
