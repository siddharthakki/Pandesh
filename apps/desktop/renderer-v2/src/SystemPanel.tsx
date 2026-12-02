import React, { useEffect, useState } from 'react';
import { api, errorText, type Snapshot } from './bridge';
import { durationText, engineText, modelText, systemChips, turnResult, type DashboardData } from './systemModel';

/**
 * Build 249: Home's System row. Engines (running, models, loaded), GPU memory, Auto, and the last 24 hours, from Core's one
 * dashboard read. "Details" shows the recent turns with model x engine, how long they took and how they ended, the most
 * common failure causes and engine configuration problems. Read-only: nothing here changes anything.
 */
export function SystemPanel({ snapshot }: { snapshot: Snapshot | null }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const load = async () => {
    try { setData(await api.getDashboard()); setError(null); } catch (err) { setError(errorText(err)); }
  };
  // Read when Core connects and again after each turn ends (a running turn changes the numbers once, at its end).
  useEffect(() => { if (snapshot?.coreState === 'connected' && !snapshot?.running) void load(); }, [snapshot?.coreState, snapshot?.running, snapshot?.lastTurnOutcome]);

  if (error && !data) return <div className="home-status system-row" role="region" aria-label="System"><span className="home-chip quiet" role="status">System status is not available: {error}</span></div>;
  if (!data) return null;
  const chips = systemChips(data);
  return (
    <>
      <div className="home-status system-row" role="region" aria-label="System">
        {chips.map((c) => <span key={c.key} className={`home-chip ${c.tone === 'ok' ? '' : c.tone}`} title={c.title}>{c.text}</span>)}
        <span className="grow" />
        <button type="button" className="home-chip quiet" aria-expanded={open} aria-controls="v2-system-details" onClick={() => { setOpen(!open); if (!open) void load(); }}>{open ? 'Hide details' : 'Details'}</button>
      </div>
      {open && (
        <div id="v2-system-details" className="system-details">
          <table className="system-table" aria-label="Recent turns">
            <thead><tr><th scope="col">When</th><th scope="col">Model</th><th scope="col">Engine</th><th scope="col">Result</th><th scope="col">Time</th></tr></thead>
            <tbody>
              {data.recent.length === 0 && <tr><td colSpan={5}>No turns yet.</td></tr>}
              {data.recent.map((r) => (
                <tr key={r.attemptId}>
                  <td>{new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="mono">{modelText(r.model)}</td>
                  <td>{engineText(r.engine, data.engines)}</td>
                  <td>{turnResult(r)}</td>
                  <td>{durationText(r.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.last24h.topFailures.length > 0 && (
            <div className="system-block">
              <h3>Most common failures, last 24 h</h3>
              <ul>{data.last24h.topFailures.map((f) => <li key={f.cause}><span className="mono">{f.count}×</span> {f.cause}</li>)}</ul>
            </div>
          )}
          {data.engineProblems.length > 0 && (
            <div className="system-block">
              <h3>Engine configuration</h3>
              <ul>{data.engineProblems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          <p className="system-foot">Read from Pandesh Core at {new Date(data.at).toLocaleTimeString()}{data.pendingApprovals > 0 ? ` · ${data.pendingApprovals} approval${data.pendingApprovals === 1 ? '' : 's'} waiting` : ''}.</p>
        </div>
      )}
    </>
  );
}
