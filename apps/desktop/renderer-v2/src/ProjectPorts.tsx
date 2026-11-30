import React, { useEffect, useState } from 'react';
import { api, errorText } from './bridge';

// Shapes returned by Core's /v1/project-ports routes (core/runtime/projectPorts.ts).
type Kind = 'dev' | 'compose' | 'inference';
interface LaunchCommand { command: string; args: string[] }
type LaunchConfigSpec =
  | { kind: 'env_file'; file: string; variable: string }
  | { kind: 'compose_file'; file: string; service: string; containerPort: number }
  | { kind: 'json_field'; file: string; field: string };
interface Workload {
  id: string; label: string; folder: string; kind: Kind; assignedPort: number;
  launchCommand: LaunchCommand | null; launchConfig: LaunchConfigSpec | null;
  actualListener: { port: number; pid: number; processName: string | null } | null;
  status: 'stopped' | 'running' | 'conflict';
  supportsLifecycle: boolean; supportsChangePort: boolean;
}
type PreviewResult = { ok: true; port: number; file: string; before: string; after: string; summary: string } | { ok: false; reason: string };
type ApplyResult = { ok: true; port: number } | { ok: false; reason: string; rolledBack: boolean };

const KIND_LABEL: Record<Kind, string> = { dev: 'Dev server', compose: 'Compose', inference: 'Inference' };
const STATUS_LABEL: Record<Workload['status'], string> = { stopped: 'Stopped', running: 'Running', conflict: 'Port in use (not by Pandesh)' };
// .dot modifiers actually defined in app.css: attention, danger, muted (plain .dot is the pulse colour, used here for "running").
const STATUS_TONE: Record<Workload['status'], string> = { stopped: 'muted', running: '', conflict: 'attention' };

const cell: React.CSSProperties = { padding: '8px 10px', borderBottom: '1px solid var(--line)', textAlign: 'left', verticalAlign: 'top', fontSize: 14 };
const head: React.CSSProperties = { ...cell, color: 'var(--muted)', fontWeight: 600, fontSize: 12.5, letterSpacing: '0.03em' };
const mono: React.CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 13 };

export function ProjectPorts({ narrow }: { narrow: boolean }) {
  const [workloads, setWorkloads] = useState<Workload[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: '', folder: '', kind: 'dev' as Kind });
  const [changePort, setChangePort] = useState<{ id: string; label: string; preview: PreviewResult } | null>(null);

  const load = async () => {
    try {
      const r = await api.household('projectPorts') as { workloads: Workload[] };
      setWorkloads(r.workloads);
    } catch (err) { setError(errorText(err)); }
  };
  useEffect(() => { void load(); }, []);

  const browse = async () => {
    try { const picked = await api.chooseFolder(); if (picked) setForm((f) => ({ ...f, folder: picked.folder })); }
    catch (err) { setError(errorText(err)); }
  };
  const addWorkload = async () => {
    if (!form.label.trim() || !form.folder.trim()) return;
    setBusy('__add'); setError(null);
    try {
      await api.household('projectPortConfigure', { label: form.label.trim(), folder: form.folder.trim(), kind: form.kind });
      setForm({ label: '', folder: '', kind: 'dev' });
      setAdding(false);
      await load();
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };
  const remove = async (id: string) => {
    setBusy(id); setError(null);
    try { await api.household('projectPortRemove', { id }); await load(); }
    catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };
  const start = async (id: string) => {
    setBusy(id); setError(null);
    try {
      const r = await api.household('projectPortStart', { id }) as { started: boolean; reason?: string };
      if (!r.started) setError(r.reason ?? 'Could not start.');
      await load();
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };
  const stop = async (id: string) => {
    setBusy(id); setError(null);
    try {
      const r = await api.household('projectPortStop', { id }) as { stopped: boolean; reason?: string };
      if (!r.stopped) setError(r.reason ?? 'Could not stop.');
      await load();
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };
  const openChangePort = async (w: Workload) => {
    setBusy(w.id); setError(null);
    try {
      const preview = await api.household('projectPortPreviewChange', { id: w.id }) as PreviewResult;
      setChangePort({ id: w.id, label: w.label, preview });
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };
  const applyChangePort = async () => {
    if (!changePort || !changePort.preview.ok) return;
    setBusy(changePort.id); setError(null);
    try {
      const r = await api.household('projectPortApplyChange', { id: changePort.id, port: changePort.preview.port }) as ApplyResult;
      if (!r.ok) setError(r.reason);
      setChangePort(null);
      await load();
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };

  return (
    <>
      <div className="topbar">
        <span className="title" style={{ color: 'var(--ink)', fontWeight: 600 }}>Project Ports</span>
        <span className="grow" />
        <button type="button" className="btn small" onClick={() => void load()}>Recheck</button>
        <button type="button" className="btn small primary" onClick={() => setAdding((v) => !v)}>{adding ? 'Cancel' : 'Add workload'}</button>
      </div>
      <div className="board" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14 }}>
          Only the folders configured here, each with the port Pandesh persisted for it and who is really listening on it right now.
        </p>
        {error && <div className="notice error" role="alert">{error}</div>}

        {adding && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <label className="sr-only" htmlFor="v2-ports-label">Workload label</label>
              <input id="v2-ports-label" value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder="Label (e.g. API server)" style={{ flex: '1 1 180px', height: 36, padding: '0 10px', border: '1px solid var(--line)', borderRadius: 9, background: 'var(--surface)' }} />
              <label className="sr-only" htmlFor="v2-ports-folder">Project folder</label>
              <input id="v2-ports-folder" value={form.folder} onChange={(e) => setForm((f) => ({ ...f, folder: e.target.value }))} placeholder="Project folder" style={{ flex: '2 1 260px', height: 36, padding: '0 10px', border: '1px solid var(--line)', borderRadius: 9, background: 'var(--surface)' }} />
              <button type="button" className="btn small" onClick={() => void browse()}>Browse…</button>
              <label className="sr-only" htmlFor="v2-ports-kind">Workload kind</label>
              <select id="v2-ports-kind" value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as Kind }))} style={{ height: 36, padding: '0 8px', border: '1px solid var(--line)', borderRadius: 9, background: 'var(--surface)' }}>
                {(['dev', 'compose', 'inference'] as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </div>
            <div className="actions">
              <button type="button" className="btn small primary" disabled={busy === '__add' || !form.label.trim() || !form.folder.trim()} onClick={() => void addWorkload()}>Save</button>
            </div>
          </div>
        )}

        {!workloads && !error && <div className="notice" role="status">Reading configured workloads…</div>}
        {workloads && workloads.length === 0 && <div className="notice">No workload is configured yet. Use “Add workload”.</div>}

        {workloads && workloads.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  <th style={head}>Folder</th>
                  <th style={head}>Assigned port</th>
                  {!narrow && <th style={head}>Actual listener</th>}
                  <th style={head}>Status</th>
                  <th style={head}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {workloads.map((w) => (
                  <tr key={w.id}>
                    <td style={cell}>
                      {w.label} <span style={{ color: 'var(--muted)', fontSize: 12.5 }}>({KIND_LABEL[w.kind]})</span>
                      <div style={{ color: 'var(--muted)', fontSize: 12.5, overflowWrap: 'anywhere', ...mono }}>{w.folder}</div>
                    </td>
                    <td style={{ ...cell, ...mono }}>{w.assignedPort}</td>
                    {!narrow && (
                      <td style={cell}>
                        {w.actualListener ? <span style={mono}>pid {w.actualListener.pid}{w.actualListener.processName ? ` · ${w.actualListener.processName}` : ''}</span> : <span style={{ color: 'var(--muted)' }}>None</span>}
                      </td>
                    )}
                    <td style={cell}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span className={`dot ${STATUS_TONE[w.status]}`} aria-hidden="true" />{STATUS_LABEL[w.status]}
                      </span>
                      {narrow && w.actualListener && <div style={{ color: 'var(--muted)', fontSize: 12.5, ...mono }}>pid {w.actualListener.pid}</div>}
                    </td>
                    <td style={cell}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {w.supportsLifecycle && w.status !== 'running' && (
                          <button type="button" className="btn small" disabled={busy === w.id} onClick={() => void start(w.id)}>Start</button>
                        )}
                        {w.supportsLifecycle && w.status === 'running' && (
                          <button type="button" className="btn small" disabled={busy === w.id} onClick={() => void stop(w.id)}>Stop</button>
                        )}
                        {w.supportsChangePort && (
                          <button type="button" className="btn small" disabled={busy === w.id} onClick={() => void openChangePort(w)}>Change Port</button>
                        )}
                        <button type="button" className="btn small" disabled={busy === w.id} onClick={() => void remove(w.id)} title="Stop tracking this folder (does not touch any running process)">Remove</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {changePort && (
          <div className="card" role="region" aria-label={`Change port for ${changePort.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="title">Change port — {changePort.label}</span>
            {changePort.preview.ok ? (
              <>
                <span className="meta">{changePort.preview.file}</span>
                <span className="meta">{changePort.preview.summary}</span>
                <div style={{ display: 'flex', gap: 10, overflowX: 'auto' }}>
                  <pre style={{ flex: 1, margin: 0, fontSize: 12.5, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, padding: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{changePort.preview.before}</pre>
                  <pre style={{ flex: 1, margin: 0, fontSize: 12.5, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, padding: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{changePort.preview.after}</pre>
                </div>
                <div className="actions">
                  <button type="button" className="btn small primary" disabled={busy === changePort.id} onClick={() => void applyChangePort()}>Apply</button>
                  <button type="button" className="btn small" onClick={() => setChangePort(null)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <div className="notice error" role="alert">{changePort.preview.reason}</div>
                <div className="actions"><button type="button" className="btn small" onClick={() => setChangePort(null)}>Close</button></div>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
