/**
 * A personal app, drawn from its declarative spec (core/shared/appSpec.ts). The page never evaluates anything the model
 * wrote: it renders a fixed catalog of views (table, form, stats, aggregate) with real inputs, computes stats, groupings and
 * computed columns with the same pure functions Core validates with, and saves a whole table at a time through
 * `appUpdateRows` against the revision it read. A stale revision reloads the app with a notice; text is always rendered as text.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText, type PersonalAppRecord } from '../bridge';
import { aggregate, computeRow, stats, validateRows, type AppData, type AppSpec, type Cell, type Column, type Row, type View } from '../../../../../core/shared/appSpec';
import { autoMap, confirmationText, decodeDrag, encodeDrag, FUSION_MIME, refusalText, resolveDrop, type TableRef } from './fusionModel';
import { blankDraft, cellText, draftToRow, formatNumber, issueText, parseCellInput, refChoices } from './appModel';

type Notice = { kind: 'info' | 'error'; text: string } | null;

export function PersonalApp({ appId }: { appId: string }) {
  const [app, setApp] = useState<PersonalAppRecord | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [saving, setSaving] = useState(false);
  const [resetKey, setResetKey] = useState(0); // remounts the cells after a refused edit so they show the stored value again
  const appRef = useRef<PersonalAppRecord | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  appRef.current = app;

  const load = useCallback(async (quiet = false) => {
    try {
      const fresh = await api.appGet?.(appId);
      if (!fresh) { setLoadError('This window cannot read apps.'); return; }
      if (!quiet || !appRef.current || fresh.revision > appRef.current.revision) { setApp(fresh); setResetKey((k) => k + 1); }
      setLoadError(null);
    } catch (err) { if (!quiet) setLoadError(errorText(err)); }
  }, [appId]);

  useEffect(() => { void load(); }, [load]);
  // Coming back to the window picks up a change made elsewhere.
  useEffect(() => {
    const onFocus = () => { void load(true); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  /** Replaces one table's rows. Edits run one after another so each carries the revision the previous one produced. */
  const save = useCallback((table: string, rows: Row[]): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const cur = appRef.current;
      if (!cur) return false;
      const check = validateRows(cur.spec, table, rows, cur.data);
      if (!check.ok) { setNotice({ kind: 'error', text: issueText(check.errors) }); setResetKey((k) => k + 1); return false; }
      setSaving(true);
      try {
        const res = await api.appUpdateRows?.(cur.id, table, check.rows ?? rows, cur.revision);
        if (!res) { setNotice({ kind: 'error', text: 'This window cannot save apps.' }); return false; }
        if (res.ok) { setApp(res.app); appRef.current = res.app; setNotice(null); return true; }
        if (res.stale) {
          setNotice({ kind: 'info', text: 'This app was changed somewhere else, so it was reloaded. Your last edit was not saved; please make it again.' });
          if (res.current) { setApp(res.current); appRef.current = res.current; } else await load();
          setResetKey((k) => k + 1);
          return false;
        }
        setNotice({ kind: 'error', text: [res.message, ...(res.errors ?? [])].join(' ') });
        setResetKey((k) => k + 1);
        return false;
      } catch (err) {
        setNotice({ kind: 'error', text: `Could not save: ${errorText(err)}` });
        setResetKey((k) => k + 1);
        return false;
      } finally { setSaving(false); }
    };
    const next = queue.current.then(run, run);
    queue.current = next.then(() => undefined, () => undefined);
    return next;
  }, [load]);

  if (loadError) return <div className="papp" role="alert"><p className="papp-error">{loadError}</p><button type="button" className="papp-btn" onClick={() => void load()}>Try again</button></div>;
  if (!app) return <div className="papp" aria-busy="true"><p className="papp-muted">Opening the app…</p></div>;

  return (
    <div className="papp">
      <div className="papp-top">
        <h1 className="papp-name">{app.spec.title}</h1>
        <span className="papp-state" role="status" aria-live="polite">{saving ? 'Saving…' : 'Saved'}</span>
      </div>
      {notice && <div className={`papp-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}<button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>{'✕'}</button></div>}
      <FusionLinks appId={appId} revision={app.revision} />
      <FusionComposer app={app} />
      <div className="papp-views">
        {app.spec.views.map((view, i) => <ViewBlock key={`${i}-${resetKey}`} index={i} view={view} spec={app.spec} data={app.data} save={save} />)}
      </div>
    </div>
  );
}

/** Fusion (core/runtime/fusion.ts): which tables of this app are fed by another app, and which apps this one feeds. */
interface FusionLink { id: string; label: string; from: { appId: string; table: string }; to: { appId: string; table: string }; lastResult: string | null }
function FusionLinks({ appId, revision }: { appId: string; revision: number }) {
  const [links, setLinks] = useState<FusionLink[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void (async () => { try { const r = await api.panelCall?.('fusion', 'list') as { links: FusionLink[] } | undefined; setLinks(r?.links ?? []); } catch (e) { setErr(errorText(e)); } })(); }, [appId, revision]);
  const mine = links.filter((l) => l.from.appId === appId || l.to.appId === appId);
  if (mine.length === 0 && !err) return null;
  return (
    <div className="papp-notice info" role="status">
      {err ? <span>{err}</span> : (
        <ul className="spell-list">
          {mine.map((l) => (
            <li key={l.id}>
              {l.to.appId === appId ? <>Table <strong>{l.to.table}</strong> is fed by link “{l.label}” (edits there are replaced when the source changes)</> : <>Feeds link “{l.label}” from table <strong>{l.from.table}</strong></>}
              {l.lastResult ? <span className="papp-muted"> · {l.lastResult}</span> : null}{' '}
              <button type="button" className="papp-btn" onClick={() => { void (async () => { try { const r = await api.panelCall?.('fusion', 'unlink', { id: l.id }) as { links: FusionLink[] }; setLinks(r?.links ?? []); } catch (e) { setErr(errorText(e)); } })(); }}>Unlink</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Fusion by drag and drop: drag a table chip onto another app's table chip (also works from another app window). A
 * confirmation names source, destination and the rows that will be replaced; only then the link is created through the same Core
 * logic as the connect_apps tool. Core's refusals (types, loops, already fed, stale ids) are shown as they come.
 */
function FusionComposer({ app }: { app: PersonalAppRecord }) {
  const [others, setOthers] = useState<TableRef[]>([]);
  const [pending, setPending] = useState<{ source: TableRef; destination: TableRef } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const mine: TableRef[] = Object.keys(app.spec.tables).map((t) => ({ appId: app.id, appTitle: app.spec.title, table: t, rows: app.data[t]?.length ?? 0 }));
  useEffect(() => { void (async () => { try { const r = await api.appsList?.(); setOthers((r?.apps ?? []).filter((a) => a.id !== app.id).flatMap((a) => ((a as { tables?: string[] }).tables ?? []).map((t) => ({ appId: a.id, appTitle: a.title, table: t, rows: (a as { rowCounts?: Record<string, number> }).rowCounts?.[t] ?? 0 })))); } catch { /* the chips are optional */ } })(); }, [app.id, app.revision]);
  const dropOn = (target: TableRef) => (e: React.DragEvent) => { e.preventDefault(); const d = resolveDrop(decodeDrag(e.dataTransfer.getData(FUSION_MIME)), target); if (d) { setMsg(null); setPending(d); } };
  const chip = (t: TableRef) => (
    <span key={`${t.appId}/${t.table}`} className="papp-btn" draggable role="button" tabIndex={0} aria-label={`Table ${t.table} of ${t.appTitle}. Drag onto another table to connect.`}
      onDragStart={(e) => { e.dataTransfer.setData(FUSION_MIME, encodeDrag(t)); e.dataTransfer.effectAllowed = 'copy'; }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes(FUSION_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={dropOn(t)}>{t.appTitle} / {t.table}</span>
  );
  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const sc = (await api.appGet?.(pending.source.appId))?.spec.tables[pending.source.table]?.columns ?? [];
      const dc = (await api.appGet?.(pending.destination.appId))?.spec.tables[pending.destination.table]?.columns ?? [];
      await api.panelCall?.('fusion', 'create', { from: { appId: pending.source.appId, table: pending.source.table }, to: { appId: pending.destination.appId, table: pending.destination.table }, map: autoMap(sc.map((c) => c.key), dc) });
      setMsg({ kind: 'info', text: `Connected: ${pending.source.table} now feeds ${pending.destination.table}.` });
    } catch (e) { setMsg({ kind: 'error', text: refusalText(e) }); }
    setPending(null); setBusy(false);
  };
  if (others.length === 0 && !pending && !msg) return null;
  const c = pending ? confirmationText(pending) : null;
  return (
    <div className="papp-notice info" role="group" aria-label="Connect tables">
      <div>
        <div>Drag a table onto another to connect them.</div>
        <div>{[...mine, ...others].map(chip)}</div>
        {c && <div role="alertdialog" aria-label={c.title}><strong>{c.title}</strong>{c.lines.map((l, i) => <div key={i}>{l}</div>)}
          <button type="button" className="papp-btn" disabled={busy} onClick={() => void confirm()}>Connect</button>{' '}
          <button type="button" className="papp-btn" disabled={busy} onClick={() => setPending(null)}>Cancel</button></div>}
        {msg && <div role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      </div>
    </div>
  );
}

function ViewBlock({ index, view, spec, data, save }: { index: number; view: View; spec: AppSpec; data: AppData; save: (table: string, rows: Row[]) => Promise<boolean> }) {
  const titleId = `papp-view-${index}`;
  const title = view.title ?? (view.kind === 'table' || view.kind === 'form' || view.kind === 'aggregate' ? spec.tables[view.table]?.label : undefined) ?? (view.kind === 'stats' ? 'Totals' : 'View');
  return (
    <section className={`papp-view ${view.kind}`} aria-labelledby={titleId}>
      <h2 id={titleId} className="papp-h">{title}</h2>
      {view.kind === 'table' && <TableView spec={spec} data={data} table={view.table} save={save} />}
      {view.kind === 'form' && <FormView spec={spec} data={data} table={view.table} save={save} />}
      {view.kind === 'stats' && <StatsView spec={spec} data={data} view={view} />}
      {view.kind === 'aggregate' && <AggregateView spec={spec} data={data} view={view} />}
    </section>
  );
}

// -------------------------------------------------------------------------------------------------- one editable cell

function CellInput({ spec, data, table, col, value, label, onCommit }: { spec: AppSpec; data: AppData; table: string; col: Column; value: Cell; label: string; onCommit: (v: Cell) => void }) {
  const [text, setText] = useState(cellText(value));
  useEffect(() => { setText(cellText(value)); }, [value]);
  const commit = (raw: string) => {
    const parsed = parseCellInput(col, raw);
    if (parsed === undefined) { setText(cellText(value)); return; } // unreadable number: put the stored value back
    if (parsed !== value) onCommit(parsed);
  };
  if (col.compute) return <span className="papp-computed" aria-label={`${label}, calculated`}>{value === null || value === undefined || value === '' ? '–' : col.type === 'number' ? formatNumber(Number(value)) : String(value)}</span>;
  if (col.type === 'bool') return <input type="checkbox" className="papp-check" aria-label={label} checked={value === true} onChange={(e) => onCommit(e.target.checked)} />;
  if (col.type === 'select' || col.ref) {
    const choices = col.ref ? refChoices(spec, data, col.ref) : (col.options ?? []);
    const shown = typeof value === 'string' && value && !choices.includes(value) ? [value, ...choices] : choices;
    return (
      <select className="papp-input" aria-label={label} value={typeof value === 'string' ? value : ''} onChange={(e) => onCommit(e.target.value === '' ? null : e.target.value)}>
        <option value="">{col.required ? 'Choose…' : '–'}</option>
        {shown.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  return (
    <input
      className={`papp-input ${col.type}`} aria-label={label} value={text}
      type={col.type === 'date' ? 'date' : col.type === 'number' ? 'number' : 'text'} step={col.type === 'number' ? 'any' : undefined} maxLength={col.type === 'text' ? 500 : undefined}
      onChange={(e) => setText(e.target.value)} onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit((e.target as HTMLInputElement).value); } else if (e.key === 'Escape') { setText(cellText(value)); } }}
    />
  );
}

// ------------------------------------------------------------------------------------------------------ table view

function TableView({ spec, data, table, save }: { spec: AppSpec; data: AppData; table: string; save: (table: string, rows: Row[]) => Promise<boolean> }) {
  const t = spec.tables[table];
  const rows = data[table] ?? [];
  const shown = useMemo(() => rows.map((r) => computeRow(spec, table, r)), [spec, table, rows]);
  if (!t) return <p className="papp-muted">This table is missing.</p>;
  const edit = (i: number, key: string, v: Cell) => { void save(table, rows.map((r, j) => (j === i ? { ...r, [key]: v } : r))); };
  const remove = (i: number) => { void save(table, rows.filter((_, j) => j !== i)); };
  return (
    <div className="papp-scroll">
      <table className="papp-grid">
        <caption className="papp-sr">{t.label}</caption>
        <thead><tr>{t.columns.map((c) => <th key={c.key} scope="col">{c.label}{c.compute ? <span className="papp-calc" title="Calculated"> ƒ</span> : null}</th>)}<th scope="col"><span className="papp-sr">Actions</span></th></tr></thead>
        <tbody>
          {shown.length === 0 && <tr><td colSpan={t.columns.length + 1} className="papp-muted">No rows yet. Add the first one below.</td></tr>}
          {shown.map((row, i) => (
            <tr key={i}>
              {t.columns.map((c) => <td key={c.key} className={c.type}><CellInput spec={spec} data={data} table={table} col={c} value={row[c.key] ?? null} label={`${c.label}, row ${i + 1}`} onCommit={(v) => edit(i, c.key, v)} /></td>)}
              <td className="act"><button type="button" className="papp-btn quiet" aria-label={`Delete row ${i + 1}`} onClick={() => remove(i)}>{'✕'}</button></td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={t.columns.length + 1}><RowEditor spec={spec} data={data} table={table} rows={rows} save={save} layout="inline" /></td></tr></tfoot>
      </table>
    </div>
  );
}

// -------------------------------------------------------------------------------------- the "add a row" editor (form view too)

function RowEditor({ spec, data, table, rows, save, layout }: { spec: AppSpec; data: AppData; table: string; rows: Row[]; save: (table: string, rows: Row[]) => Promise<boolean>; layout: 'inline' | 'stacked' }) {
  const t = spec.tables[table];
  const [draft, setDraft] = useState<Record<string, Cell>>(() => blankDraft(t.columns));
  const [issues, setIssues] = useState<string[]>([]);
  const firstRef = useRef<HTMLDivElement>(null);
  const fields = t.columns.filter((c) => !c.compute);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const row = draftToRow(t.columns, draft);
    const check = validateRows(spec, table, [...rows, row], data);
    if (!check.ok) { setIssues(check.errors.filter((x) => x.row === rows.length || x.row < 0).map((x) => x.message)); return; }
    setIssues([]);
    if (await save(table, [...rows, row])) {
      setDraft(blankDraft(t.columns));
      firstRef.current?.querySelector<HTMLElement>('input,select')?.focus();
    }
  };
  const idBase = `papp-${table}-${layout}`;
  return (
    <form className={`papp-form ${layout}`} onSubmit={(e) => void submit(e)} noValidate aria-label={`Add to ${t.label}`}>
      <div className="papp-fields" ref={firstRef}>
        {fields.map((c) => {
          const id = `${idBase}-${c.key}`;
          const label = `${c.label}${c.required ? ' (required)' : ''}`;
          return (
            <div className="papp-field" key={c.key}>
              <label htmlFor={id}>{c.label}{c.required ? <span aria-hidden="true"> *</span> : null}</label>
              <DraftInput id={id} spec={spec} data={data} col={c} label={label} value={draft[c.key] ?? null} onChange={(v) => setDraft((d) => ({ ...d, [c.key]: v }))} />
            </div>
          );
        })}
        <button type="submit" className="papp-btn primary">Add</button>
      </div>
      {issues.length > 0 && <ul className="papp-issues" role="alert">{issues.map((m, i) => <li key={i}>{m}</li>)}</ul>}
    </form>
  );
}

function DraftInput({ id, spec, data, col, label, value, onChange }: { id: string; spec: AppSpec; data: AppData; col: Column; label: string; value: Cell; onChange: (v: Cell) => void }) {
  if (col.type === 'bool') return <input id={id} type="checkbox" className="papp-check" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (col.type === 'select' || col.ref) {
    const choices = col.ref ? refChoices(spec, data, col.ref) : (col.options ?? []);
    return (
      <select id={id} className="papp-input" aria-label={label} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
        <option value="">{col.required ? 'Choose…' : '–'}</option>
        {choices.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  return (
    <input id={id} className={`papp-input ${col.type}`} aria-label={label} type={col.type === 'date' ? 'date' : col.type === 'number' ? 'number' : 'text'} step={col.type === 'number' ? 'any' : undefined} maxLength={col.type === 'text' ? 500 : undefined}
      value={typeof value === 'number' ? String(value) : typeof value === 'string' ? value : ''}
      onChange={(e) => { const raw = e.target.value; onChange(col.type === 'number' ? (raw === '' || !Number.isFinite(Number(raw)) ? null : Number(raw)) : raw); }} />
  );
}

function FormView({ spec, data, table, save }: { spec: AppSpec; data: AppData; table: string; save: (table: string, rows: Row[]) => Promise<boolean> }) {
  if (!spec.tables[table]) return <p className="papp-muted">This table is missing.</p>;
  return <RowEditor spec={spec} data={data} table={table} rows={data[table] ?? []} save={save} layout="stacked" />;
}

// ------------------------------------------------------------------------------------------- stats and aggregate views

function StatsView({ spec, data, view }: { spec: AppSpec; data: AppData; view: Extract<View, { kind: 'stats' }> }) {
  const values = useMemo(() => stats(spec, view, data), [spec, view, data]);
  return (
    <dl className="papp-stats">
      {values.map((s, i) => <div className="papp-stat" key={`${s.label}-${i}`}><dt>{s.label}</dt><dd>{formatNumber(s.value)}</dd></div>)}
    </dl>
  );
}

function AggregateView({ spec, data, view }: { spec: AppSpec; data: AppData; view: Extract<View, { kind: 'aggregate' }> }) {
  const result = useMemo(() => aggregate(spec, view, data), [spec, view, data]);
  if (result.rows.length === 0) return <p className="papp-muted">Nothing to total yet.</p>;
  return (
    <div className="papp-scroll">
      <table className="papp-grid readonly">
        <caption className="papp-sr">{view.title ?? 'Totals'}</caption>
        <thead><tr><th scope="col">{result.groupLabel}</th>{result.metricLabels.map((m) => <th key={m} scope="col" className="number">{m}</th>)}</tr></thead>
        <tbody>
          {result.rows.map((r) => <tr key={r.group}><th scope="row">{r.group}</th>{r.values.map((v, i) => <td key={i} className="number">{formatNumber(v)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}
