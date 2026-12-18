import { describe, expect, it } from 'vitest';
import { emptyObserverState, observe, type ObserverSample } from '../src/host/observerModel';
import { DAILY_BUDGET, KIND_COOLDOWN_MS, LONG_FOCUS_MS, admit, candidates, emptySuggestState, feedback, parseSuggestState, restartKind, stoppedKinds } from '../src/host/observerSuggest';

const s = (at: number, app: string, title = 't', extra: Partial<ObserverSample> = {}): ObserverSample => ({ at, pid: 1, app, title, fullscreen: false, notifyState: 5, idleSeconds: 0, ...extra });
const T0 = new Date(2026, 11, 18, 10, 0, 0).getTime();

describe('Pandesh Sees slice 2: timely suggestions', () => {
  it('suggests help for an error window, with a why-now, and never carries the window title', () => {
    const obs = observe(emptyObserverState(), s(T0, 'setup', 'Install failed: C:\\Users\\me\\secret.txt'));
    const c = candidates(obs, obs.events, T0, false);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: 'error_help', app: 'setup' });
    expect(c[0]!.whyNow).toContain('error window');
    expect(JSON.stringify(c)).not.toContain('secret');
  });

  it('welcomes back only when something waits, and nudges a break after 90 min in one app', () => {
    let obs = observe(emptyObserverState(), s(T0, 'code'));
    obs = observe(obs, s(T0 + 400_000, 'code', 't', { idleSeconds: 300 }));
    obs = observe(obs, s(T0 + 500_000, 'code'));
    const back = obs.events.filter((e) => e.kind === 'back');
    expect(candidates(obs, back, T0 + 500_000, false)).toEqual([]);
    expect(candidates(obs, back, T0 + 500_000, true)[0]).toMatchObject({ kind: 'welcome_back', text: 'Welcome back: something needs your OK. Click to see it.' });
    const long = candidates(obs, [], T0 + 500_000 + LONG_FOCUS_MS, false);
    expect(long[0]).toMatchObject({ kind: 'long_focus', app: 'code' });
  });

  it('quiet rules: nothing while quiet or away, a cooldown per kind, a daily budget', () => {
    const c = [{ kind: 'error_help' as const, text: 'x', whyNow: 'y' }];
    expect(admit(emptySuggestState(), { quiet: true, away: false }, c, T0).show).toEqual([]);
    expect(admit(emptySuggestState(), { quiet: false, away: true }, c, T0).show).toEqual([]);
    let st = admit(emptySuggestState(), { quiet: false, away: false }, c, T0).state;
    expect(admit(st, { quiet: false, away: false }, c, T0 + KIND_COOLDOWN_MS - 1).show).toEqual([]);
    let shown = 1;
    for (let i = 1; i < 20; i += 1) { const r = admit(st, { quiet: false, away: false }, c, T0 + i * KIND_COOLDOWN_MS); st = r.state; shown += r.show.length; }
    expect(shown).toBe(DAILY_BUDGET);
    expect(admit(st, { quiet: false, away: false }, c, T0 + 24 * 3600_000).show).toHaveLength(1); // a new day
  });

  it('learns: three "not useful" in a row stop a kind; useful resets; the owner can restart it', () => {
    const c = [{ kind: 'long_focus' as const, text: 'x', whyNow: 'y' }];
    let st = emptySuggestState();
    for (let i = 0; i < 3; i += 1) {
      const r = admit(st, { quiet: false, away: false }, c, T0 + i * KIND_COOLDOWN_MS);
      st = feedback(r.state, r.show[0]!.id, false);
    }
    expect(stoppedKinds(st)).toEqual(['long_focus']);
    expect(admit(st, { quiet: false, away: false }, c, T0 + 10 * KIND_COOLDOWN_MS).show).toEqual([]);
    st = restartKind(st, 'long_focus');
    const r = admit(st, { quiet: false, away: false }, c, T0 + 11 * KIND_COOLDOWN_MS);
    expect(r.show).toHaveLength(1);
    expect(feedback(r.state, r.show[0]!.id, true).notUsefulStreak.long_focus).toBe(0);
    expect(parseSuggestState(JSON.parse(JSON.stringify(st)))).toEqual(st);
    expect(parseSuggestState({ lastByKind: { evil: 1 }, recent: [{ id: 1 }] })).toEqual(emptySuggestState());
  });
});
