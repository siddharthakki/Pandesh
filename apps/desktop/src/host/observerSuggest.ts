/**
 * Pandesh Sees, slice 2 (pure; tested in apps/desktop/test/observerSuggest.test.ts): timely suggestions.
 *
 * Deterministic and local: no model call. A suggestion is a small typed event with a templated "why now". Window titles
 * are untrusted and possibly private, so they never enter a suggestion (only the app's process name does) - ChatGPT
 * review of #329, Room #476. Quiet rules: nothing while quiet (fullscreen, do not disturb) or away, a daily budget, a
 * cooldown per kind, and a kind the owner marked "not useful" three times in a row stops (slice 3 builds on this).
 */
import type { ObserverEvent, ObserverState } from './observerModel';

export type SuggestionKind = 'error_help' | 'welcome_back' | 'long_focus';
export interface Suggestion { id: string; kind: SuggestionKind; at: number; app?: string; text: string; whyNow: string; feedback?: 'useful' | 'not_useful' }
export interface SuggestState { day: string; countToday: number; lastByKind: Partial<Record<SuggestionKind, number>>; notUsefulStreak: Partial<Record<SuggestionKind, number>>; recent: Suggestion[] }

export const DAILY_BUDGET = 6;
export const KIND_COOLDOWN_MS = 30 * 60_000;
export const STOP_AFTER_NOT_USEFUL = 3;
export const LONG_FOCUS_MS = 90 * 60_000;
const MAX_RECENT = 50;
const SAFE_APP = /^[\w .+-]{1,40}$/;

export const emptySuggestState = (): SuggestState => ({ day: '', countToday: 0, lastByKind: {}, notUsefulStreak: {}, recent: [] });
const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const appName = (app?: string) => (app && SAFE_APP.test(app) ? app : 'an app');
/** The typed field gets the same check as the text (ChatGPT review, Room #483). */
const safeApp = (app?: string) => (app && SAFE_APP.test(app) ? app : undefined);

/** What might be worth suggesting now, before the quiet rules. `waiting` = something in Pandesh needs the owner's OK. */
export function candidates(obs: ObserverState, newEvents: readonly ObserverEvent[], now: number, waiting: boolean): Array<Omit<Suggestion, 'id' | 'at'>> {
  const out: Array<Omit<Suggestion, 'id' | 'at'>> = [];
  for (const e of newEvents) {
    if (e.kind === 'error_seen') out.push({ kind: 'error_help', app: safeApp(e.app), text: `An error window appeared in ${appName(e.app)}. Click to open a chat about it.`, whyNow: `an error window just opened in ${appName(e.app)}` });
    if (e.kind === 'back' && waiting) out.push({ kind: 'welcome_back', text: 'Welcome back: something needs your OK. Click to see it.', whyNow: 'you just came back and something is waiting for your OK' });
  }
  const c = obs.current;
  if (c && !obs.away && now - c.start >= LONG_FOCUS_MS) {
    const mins = Math.round((now - c.start) / 60_000);
    out.push({ kind: 'long_focus', app: safeApp(c.app), text: `${mins} minutes in ${appName(c.app)} without a break. A short pause?`, whyNow: `${appName(c.app)} has been in front for ${mins} minutes` });
  }
  return out;
}

/** The quiet rules: which candidates may be shown now. Returns the new state and the suggestions to show. */
export function admit(state: SuggestState, obs: Pick<ObserverState, 'quiet' | 'away'>, cands: ReadonlyArray<Omit<Suggestion, 'id' | 'at'>>, now: number): { state: SuggestState; show: Suggestion[] } {
  let s = state.day === dayOf(now) ? state : { ...state, day: dayOf(now), countToday: 0 };
  const show: Suggestion[] = [];
  if (obs.quiet || obs.away) return { state: s, show };
  for (const c of cands) {
    if (s.countToday >= DAILY_BUDGET) break;
    if ((s.notUsefulStreak[c.kind] ?? 0) >= STOP_AFTER_NOT_USEFUL) continue;
    const last = s.lastByKind[c.kind];
    if (last !== undefined && now - last < KIND_COOLDOWN_MS) continue;
    const sug: Suggestion = { ...c, id: `${c.kind}:${now}:${show.length}`, at: now };
    show.push(sug);
    s = { ...s, countToday: s.countToday + 1, lastByKind: { ...s.lastByKind, [c.kind]: now }, recent: [...s.recent, sug].slice(-MAX_RECENT) };
  }
  return { state: s, show };
}

/** The owner's answer to one suggestion. "Not useful" three times in a row stops that kind; "useful" resets it. */
export function feedback(state: SuggestState, id: string, useful: boolean): SuggestState {
  const sug = state.recent.find((x) => x.id === id);
  if (!sug || sug.feedback) return state;
  const streak = useful ? 0 : (state.notUsefulStreak[sug.kind] ?? 0) + 1;
  return { ...state, notUsefulStreak: { ...state.notUsefulStreak, [sug.kind]: streak }, recent: state.recent.map((x) => (x.id === id ? { ...x, feedback: useful ? 'useful' : 'not_useful' } : x)) };
}

/** The kinds that stopped, for the panel (with a way to restart them). */
export const stoppedKinds = (s: SuggestState): SuggestionKind[] => (Object.keys(s.notUsefulStreak) as SuggestionKind[]).filter((k) => (s.notUsefulStreak[k] ?? 0) >= STOP_AFTER_NOT_USEFUL);
export const restartKind = (s: SuggestState, k: SuggestionKind): SuggestState => ({ ...s, notUsefulStreak: { ...s.notUsefulStreak, [k]: 0 } });

export function parseSuggestState(raw: unknown): SuggestState {
  const out = emptySuggestState();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.day === 'string') out.day = r.day;
  if (Number.isFinite(r.countToday)) out.countToday = Number(r.countToday);
  const numMap = (v: unknown) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, n]) => ['error_help', 'welcome_back', 'long_focus'].includes(k) && Number.isFinite(n))) : {});
  out.lastByKind = numMap(r.lastByKind) as SuggestState['lastByKind'];
  out.notUsefulStreak = numMap(r.notUsefulStreak) as SuggestState['notUsefulStreak'];
  if (Array.isArray(r.recent)) out.recent = r.recent.filter((x: any) => x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.whyNow === 'string').slice(-MAX_RECENT);
  return out;
}
