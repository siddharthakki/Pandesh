import React, { useEffect, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { SharedSkills } from './SharedSkills';
import {
  ACTION_LABEL, MODE_TEXT, NO_PERMISSION_NOTE, confirmText, countsOf, groupSkills, lastRunText, stateWord, stepLine, usageText,
  type Filter, type LearningMode, type RecycledRow, type SkillAction, type SkillCatalog, type SkillDetail, type SkillRow,
} from './skillsModel';

type Notice = { text: string; error?: boolean } | null;
const call = <T,>(action: string, args?: Record<string, unknown>) => api.skills(action, args) as Promise<T>;

/**
 * Skills: every skill Pandesh has, what it did, and the controls that really exist for it. Core does the work
 * (core/platform/skills/skillAdmin.ts); nothing here grants a permission.
 */
export function Skills({ initialFilter }: { initialFilter?: { filter: Filter; n: number } | null }) {
  const [cat, setCat] = useState<SkillCatalog | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; action: SkillAction } | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const alive = useRef(true);

  const load = async () => {
    try { const c = await call<SkillCatalog>('catalog'); if (alive.current) setCat(c); }
    catch (err) { if (alive.current) setNotice({ text: errorText(err), error: true }); }
  };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  useEffect(() => { if (initialFilter) setFilter(initialFilter.filter); }, [initialFilter?.n]);

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key); setNotice(null);
    try { await work(); setNotice({ text: done }); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(null); setConfirming(null); await load(); }
  };
  const act = (r: SkillRow, action: SkillAction) => {
    if (action === 'inspect') {
      if (detail?.id === r.id) { setDetail(null); return Promise.resolve(); }
      setBusy(`inspect:${r.id}`); setNotice(null);
      return call<SkillDetail>('inspect', { id: r.id }).then((d) => setDetail(d)).catch((err) => setNotice({ text: errorText(err), error: true })).finally(() => setBusy(null));
    }
    if (confirmText(action, r) && !(confirming?.id === r.id && confirming.action === action)) { setConfirming({ id: r.id, action }); return Promise.resolve(); }
    const done: Record<string, string> = {
      enable: `"${r.name}" is on.`, disable: `"${r.name}" is off.`, promote: `"${r.name}" is on. It is only advice: each step still asks first when it changes something.`,
      demote: `"${r.name}" is a suggestion again.`, delete: `"${r.name}" is in the recycle folder. You can restore it below.`, export: `A copy of "${r.name}" was saved.`,
    };
    return run(`${action}:${r.id}`, async () => {
      const res = await call<{ detail?: string; path?: string }>('action', { id: r.id, action });
      if (action === 'export' && res?.path) setNotice({ text: `A copy of "${r.name}" was saved in ${res.path}` });
    }, done[action] ?? 'Done.').then(() => { if (detail?.id === r.id) setDetail(null); });
  };
  const restore = (r: RecycledRow) => run(`restore:${r.recycleId}`, () => call('restore', { recycleId: r.recycleId }), `"${r.id}" is back.`);
  const setMode = (mode: LearningMode) => run('mode', () => call('setMode', { mode }), `Learning is now: ${MODE_TEXT[mode].label}.`);

  if (!cat) return <section aria-label="Skills" data-testid="skills" className="empty" style={{ color: 'var(--faint-ink)' }}>{notice ? <div className="notice error" role="alert">{notice.text}</div> : 'Loading skills…'}</section>;
  const counts = countsOf(cat.rows);
  const groups = groupSkills(cat.rows, filter);
  return (
    <section aria-label="Skills" data-testid="skills" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 15 }}>Skills</h2>
      <p className="meta" style={{ margin: 0 }}>A skill is a written way of doing a task. It is advice only: it can never give Pandesh a permission, and every step that changes something still asks you first.</p>
      {notice && <div className={`notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}

      <div className="card" data-testid="skills-mode">
        <span className="title">How Pandesh learns</span>
        <label className="meta" htmlFor="skills-mode-select">When Pandesh finishes and checks a task</label>
        <select id="skills-mode-select" value={cat.mode} disabled={busy === 'mode'} onChange={(e) => void setMode(e.target.value as LearningMode)}>
          {cat.modes.map((m) => <option key={m} value={m}>{MODE_TEXT[m].label}</option>)}
        </select>
        <span className="meta" data-testid="skills-mode-sentence">{MODE_TEXT[cat.mode].sentence}</span>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="Show">
        <button type="button" className={`btn small${filter === 'all' ? ' primary' : ''}`} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All ({cat.rows.length})</button>
        <button type="button" className={`btn small${filter === 'today' ? ' primary' : ''}`} aria-pressed={filter === 'today'} onClick={() => setFilter('today')}>Learned today</button>
        <span className="meta" data-testid="skills-counts">
          {counts.learned} learned · {counts.suggested} suggested · {counts.needs_repair} need repair · {counts.user} yours · {counts.imported} imported · {counts.disabled} off · {counts['built-in']} built in
        </span>
      </div>

      <SharedSkills onChanged={load} />

      {groups.length === 0 && <div className="empty" style={{ color: 'var(--faint-ink)' }}>{filter === 'today' ? 'Nothing was learned today.' : 'No skills yet.'}</div>}
      {groups.map((g) => (
        <div key={g.key} role="group" aria-label={g.title} data-testid={`skills-group-${g.key}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>{g.title} ({g.rows.length})</h3>
          <span className="meta">{g.hint}</span>
          {g.rows.map((r) => (
            <div className="card" key={r.id} data-testid={`skill-${r.id}`}>
              <span className="title">{r.name.replace(/^Learned:\s*/i, '') || r.id}</span>
              {r.description && <span className="meta">{r.description}</span>}
              <span className="meta" data-testid={`skill-usage-${r.id}`}>{usageText(r)} · last used {lastRunText(r.lastRun)} · version {r.version}{r.steps ? ` · ${r.steps} step${r.steps === 1 ? '' : 's'}` : ''}</span>
              <span className="meta">Permissions: {r.permissions}</span>
              {r.needsRepairReason && <span className="meta" role="status">Needs repair: {r.needsRepairReason}.</span>}
              {r.leftOut && r.leftOut.length > 0 && (
                <div className="meta" role="note" data-testid={`skill-left-out-${r.id}`}>
                  Not taken over from the original, because it tells Pandesh not to ask you:
                  <ul style={{ margin: 0, paddingLeft: 18 }}>{r.leftOut.map((l, i) => <li key={i}>{l}</li>)}</ul>
                </div>
              )}
              {r.recentUses.length > 0 && (
                <ul className="meta" aria-label={`Last uses of ${r.name}`} data-testid={`skill-recent-${r.id}`} style={{ margin: 0, paddingLeft: 18 }}>
                  {r.recentUses.map((u) => <li key={u.attemptId}>{new Date(u.at).toLocaleString()} · {stateWord(u.state)}</li>)}
                </ul>
              )}
              {confirming?.id === r.id && (
                <div className="notice" role="group" aria-label="Confirm">
                  {confirmText(confirming.action, r)}
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => void act(r, confirming.action)}>{ACTION_LABEL[confirming.action]}</button>
                    <button type="button" className="btn small" onClick={() => setConfirming(null)}>Cancel</button>
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {r.actions.map((a) => (
                  <button key={a} type="button" className="btn small" data-testid={`skill-${a}-${r.id}`} disabled={busy !== null} aria-pressed={a === 'inspect' ? detail?.id === r.id : undefined} onClick={() => void act(r, a)}>
                    {a === 'inspect' && detail?.id === r.id ? 'Hide details' : ACTION_LABEL[a]}
                  </button>
                ))}
              </div>
              {detail?.id === r.id && (
                <div className="notice" data-testid={`skill-detail-${r.id}`}>
                  {detail.origin && <div>{detail.origin}</div>}
                  {detail.steps.length > 0 && (<><strong>Steps and the check after each</strong><ol style={{ margin: '4px 0', paddingLeft: 18 }}>{detail.steps.map((s, i) => <li key={i}>{stepLine(s, i).replace(/^\d+\.\s*/, '')}</li>)}</ol><div className="meta">{NO_PERMISSION_NOTE}</div></>)}
                  {detail.versions.length > 0 && <div className="meta">Older versions kept: {detail.versions.join(', ')}</div>}
                  <pre style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', fontSize: 12 }}>{detail.text}</pre>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}

      <div role="group" aria-label="Recycle folder" data-testid="skills-recycle" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 13 }}>Deleted ({cat.recycled.length})</h3>
        {cat.recycled.length === 0 && <span className="meta">Nothing deleted. A deleted skill waits here and can be restored.</span>}
        {cat.recycled.map((r) => (
          <div className="card" key={r.recycleId} data-testid={`recycled-${r.recycleId}`}>
            <span className="title">{r.id}</span>
            <span className="meta">Deleted {lastRunText(r.deletedAt)}</span>
            <div><button type="button" className="btn small" data-testid={`skill-restore-${r.recycleId}`} disabled={busy !== null} onClick={() => void restore(r)}>Restore</button></div>
          </div>
        ))}
      </div>
    </section>
  );
}
