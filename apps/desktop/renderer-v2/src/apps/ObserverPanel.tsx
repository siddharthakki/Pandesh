/**
 * "What I see" (Pandesh Sees, slice 1; host/observer.ts): what the local observer sees right now, today's apps and time,
 * and recent events, with Pause and Wipe. Everything shown here is everything it keeps; nothing leaves this PC.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../bridge';

interface View {
  on: boolean; paused: boolean; quiet: boolean; away: boolean;
  now: { app: string; title: string; sinceMs: number } | null;
  today: Array<{ app: string; minutes: number }>;
  events: Array<{ at: number; kind: string; app?: string; detail: string }>;
  kept: { sessions: number; events: number; file: string };
  wiped?: boolean; stillOn?: boolean; saved?: boolean;
  suggestions: Array<{ id: string; kind: string; at: number; text: string; whyNow: string; feedback?: 'useful' | 'not_useful' }>;
  stopped: string[];
}
const KIND: Record<string, string> = { error_seen: 'Error window', quiet_started: 'Quiet started', quiet_ended: 'Quiet ended', away: 'Away', back: 'Back' };
const hm = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

export function ObserverPanel() {
  const [view, setView] = useState<View | null>(null);
  const [msg, setMsg] = useState<{ error: boolean; text: string } | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  const call = useCallback(async (action: string, args: Record<string, unknown> = {}) => {
    try {
      const r = await api.panelCall?.('observer', action, args) as View | undefined;
      if (r) setView(r);
      if (action === 'wipe') setMsg(r?.wiped ? { error: false, text: r.stillOn ? 'Everything kept was deleted. Pandesh is still on, so new observations start again now' : 'Everything kept was deleted' } : { error: true, text: 'Could not confirm the wipe: nothing was reported as deleted' });
      if ((action === 'feedback' || action === 'restart') && r?.saved === false) setMsg({ error: true, text: 'Could not save your answer; it will be lost on restart. Try again.' });
      if (action === 'pause') setMsg(r?.saved === false ? { error: true, text: 'Could not save that; nothing changed' } : { error: false, text: r?.paused ? 'Off: Pandesh sees nothing until you turn it on' : 'On: Pandesh sees which app and window you use' });
    } catch (err) { setMsg({ error: true, text: errorText(err) }); }
  }, []);
  useEffect(() => { void call('state'); const t = window.setInterval(() => { void call('state'); }, 5000); return () => window.clearInterval(t); }, [call]);

  const state = !view ? 'Loading…' : view.paused ? 'Off' : !view.on ? 'Not running' : view.away ? 'You are away' : view.quiet ? 'Quiet (fullscreen or do not disturb)' : 'Seeing';
  return (
    <div className="papp">
      <div className="papp-top"><h2 className="papp-h">What I see</h2><span className="papp-muted">Which app and window you use, locally; no keystrokes, no screenshots, nothing sent anywhere</span></div>
      {msg ? <div className={msg.error ? 'papp-error' : 'papp-state'} role="status">{msg.text}</div> : null}
      <div className="papp-scroll">
        <div className="papp-fields">
          <div className="papp-field"><strong>{state}</strong></div>
          {view?.now ? <div className="papp-field">Now: <strong>{view.now.app}</strong> <span className="papp-muted">{view.now.title} · {hm(Math.round(view.now.sinceMs / 60000))}</span></div> : null}
          <div className="papp-field">
            <button type="button" className="btn small primary" disabled={!view} onClick={() => { void call('pause', { paused: !view?.paused }); }}>{view?.paused ? 'Turn on' : 'Pause'}</button>{' '}
            {confirmWipe
              ? <><button type="button" className="btn small" onClick={() => { setConfirmWipe(false); void call('wipe'); }}>Yes, delete everything</button>{' '}<button type="button" className="btn small" onClick={() => setConfirmWipe(false)}>Keep it</button></>
              : <button type="button" className="btn small" disabled={!view} onClick={() => setConfirmWipe(true)}>Wipe what I kept</button>}
          </div>
        </div>
        <h3 className="papp-h">Suggestions</h3>
        {!view || view.suggestions.length === 0 ? <p className="papp-muted">None yet. Pandesh suggests only at a good moment: never while you are away, in fullscreen or in do not disturb, at most 6 a day.</p> : (
          <ul className="spell-list">{view.suggestions.map((g) => (
            <li key={g.id}><strong>{g.text}</strong> <span className="papp-muted">{new Date(g.at).toLocaleTimeString()} · why now: {g.whyNow}</span>{' '}
              {g.feedback ? <span className="papp-muted">({g.feedback === 'useful' ? 'useful' : 'not useful'})</span> : <><button type="button" className="btn small" onClick={() => { void call('feedback', { id: g.id, useful: true }); }}>Useful</button>{' '}<button type="button" className="btn small" onClick={() => { void call('feedback', { id: g.id, useful: false }); }}>Not useful</button></>}
            </li>))}</ul>
        )}
        {view && view.stopped.length > 0 ? <p className="papp-muted">Stopped after three "not useful": {view.stopped.map((k) => <button key={k} type="button" className="btn small" onClick={() => { void call('restart', { kind: k }); }}>Restart {k.replace('_', ' ')}</button>)}</p> : null}
        <h3 className="papp-h">Today</h3>
        {!view || view.today.length === 0 ? <p className="papp-muted">Nothing yet today.</p> : (
          <ul className="spell-list">{view.today.map((t) => <li key={t.app}><strong>{t.app}</strong> <span className="papp-muted">{hm(t.minutes)}</span></li>)}</ul>
        )}
        <h3 className="papp-h">Recent</h3>
        {!view || view.events.length === 0 ? <p className="papp-muted">No events yet.</p> : (
          <ul className="spell-list">{view.events.map((e, i) => <li key={`${e.at}-${i}`}><strong>{KIND[e.kind] ?? e.kind}</strong> <span className="papp-muted">{new Date(e.at).toLocaleTimeString()}{e.app ? ` · ${e.app}` : ''} · {e.detail}</span></li>)}</ul>
        )}
        {view ? <p className="papp-muted">Kept: {view.kept.sessions} app sessions, {view.kept.events} events, in {view.kept.file}</p> : null}
      </div>
    </div>
  );
}
