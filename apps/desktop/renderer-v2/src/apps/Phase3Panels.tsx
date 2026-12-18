/**
 * Phase 3 panels (owner side, all text): Multiverse — every preview with its alternatives side by side (resulting tree,
 * duplicates, simulated steps that never run), Commit for the chosen one (Core re-checks the folder first) and Roll back;
 * Decisions — the Time Machine's records with how each source stands now, search, correct, exclude and delete.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../bridge';

interface Branch { name: string; errors: string[]; moves: Array<{ from: string; to: string }>; tree: string[]; duplicates: string[][]; problems: string[]; simulated: string[]; checksOk: boolean }
interface Universe { id: string; title: string; folder: string; createdAt: string; branches: Branch[]; committed: { branch: string; at: string; verified: boolean; rolledBack?: string; rollback?: { state: 'complete' | 'partial'; uncertain: string[] } } | null }
interface UItem { id: string; title: string; folder: string; createdAt: string; branches: string[]; committed: string | null }
const when = (iso?: string | null) => { if (!iso) return ''; try { return new Date(iso).toLocaleString(); } catch { return iso; } };

export function MultiversePanel() {
  const [list, setList] = useState<UItem[] | null>(null);
  const [u, setU] = useState<Universe | null>(null);
  const [msg, setMsg] = useState<{ error: boolean; text: string; lines?: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const loadList = useCallback(async () => { try { setList(((await api.panelCall?.('multiverse', 'list')) as { universes: UItem[] }).universes); } catch (e) { setMsg({ error: true, text: errorText(e) }); } }, []);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { const f = () => { void loadList(); }; window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, [loadList]);
  const open = async (id: string) => { try { setU(await api.panelCall?.('multiverse', 'get', { id }) as Universe); setMsg(null); } catch (e) { setMsg({ error: true, text: errorText(e) }); } };
  const act = async (action: 'commit' | 'rollback', branch?: string) => {
    if (!u) return;
    setBusy(true);
    try {
      const r = await api.panelCall?.('multiverse', action, { id: u.id, branch }) as { ok: boolean; message: string; conflicts?: string[]; universe?: Universe };
      if (r.universe) setU(r.universe);
      setMsg({ error: !r.ok, text: r.message, lines: r.conflicts });
      await loadList();
    } catch (e) { setMsg({ error: true, text: errorText(e) }); } finally { setBusy(false); }
  };
  if (!u) {
    return (
      <div className="papp">
        <div className="papp-top"><h2 className="papp-h">Multiverse</h2><span className="papp-muted">Alternatives previewed on copies; nothing changes until you commit one</span></div>
        {msg ? <div className={msg.error ? 'papp-error' : 'papp-state'} role="status">{msg.text}</div> : null}
        {list === null ? <p className="papp-muted">Loading…</p> : list.length === 0 ? <p className="papp-muted">No previews yet. Ask Pandesh to show you different ways to organize a folder.</p> : (
          <ul className="spell-list">{list.map((x) => <li key={x.id}><button type="button" className="btn small" onClick={() => { void open(x.id); }}>{x.title}</button> <span className="papp-muted">{x.branches.length} alternatives · {x.committed ? `committed: ${x.committed}` : 'nothing committed'} · {when(x.createdAt)}</span></li>)}</ul>
        )}
      </div>
    );
  }
  const live = u.committed && !u.committed.rolledBack;
  return (
    <div className="papp">
      <div className="papp-top">
        <button type="button" className="btn small" onClick={() => { setU(null); setMsg(null); }}>All previews</button>
        <h2 className="papp-h">{u.title}</h2>
        {live ? <button type="button" className="btn small" disabled={busy} onClick={() => { void act('rollback'); }}>Roll back “{u.committed!.branch}”</button> : null}
      </div>
      <p className="papp-muted">{u.folder}{u.committed ? ` · ${u.committed.rolledBack ? `${u.committed.rollback?.state === 'partial' ? `PARTLY rolled back (left: ${u.committed.rollback.uncertain.join('; ')})` : 'rolled back'} ${when(u.committed.rolledBack)}` : `committed “${u.committed.branch}” ${when(u.committed.at)}${u.committed.verified ? ', every file read back' : ''}`}` : ''}</p>
      {msg ? <div className={msg.error ? 'papp-error' : 'papp-state'} role="status">{msg.text}{msg.lines?.length ? <ul>{msg.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : null}</div> : null}
      <div className="papp-scroll mv-grid">
        {u.branches.map((b) => (
          <section key={b.name} className={`mv-branch${live && u.committed!.branch === b.name ? ' chosen' : ''}`} aria-label={b.name}>
            <h3 className="papp-h">{b.name}</h3>
            {b.errors.length ? <p className="papp-error">Not valid: {b.errors.slice(0, 3).join('; ')}</p> : b.problems.length ? <p className="papp-error">Would stop: {b.problems.slice(0, 3).join('; ')}</p> : (
              <ul className="mv-tree">{b.tree.slice(0, 40).map((t) => <li key={t}>{t}</li>)}</ul>
            )}
            {b.duplicates.length ? <p className="papp-muted">Same content: {b.duplicates.map((g) => g.join(' = ')).join('; ')}</p> : null}
            {b.simulated.map((s, i) => <p key={i} className="papp-muted">⚠ {s}</p>)}
            {!live ? <button type="button" className="btn small primary" disabled={busy || !b.checksOk} onClick={() => { void act('commit', b.name); }}>Commit this one</button> : null}
          </section>
        ))}
      </div>
    </div>
  );
}

interface Ev { kind: string; ref: string; now: string; note?: string }
interface Dec { id: string; title: string; chose: string; alternatives: string[]; constraints: string[]; createdAt: string; updatedAt: string; excluded: boolean; history: Array<{ at: string; chose: string; why: string }> }
interface Recalled { decision: Dec; evidenceNow: Ev[]; needsReview: boolean }

export function DecisionsPanel() {
  const [items, setItems] = useState<Recalled[] | null>(null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ error: boolean; text: string } | null>(null);
  const load = useCallback(async (query = '') => { try { setItems(((await api.panelCall?.('decisions', 'list', { q: query })) as { recalled: Recalled[] }).recalled); } catch (e) { setMsg({ error: true, text: errorText(e) }); } }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (action: 'exclude' | 'delete', id: string) => {
    try { const r = await api.panelCall?.('decisions', action, { id, excluded: true }) as { verified?: boolean }; setMsg({ error: false, text: action === 'delete' ? (r?.verified ? 'Deleted, and checked: it is no longer stored' : 'Deleted') : 'Left out of recall' }); await load(q); } catch (e) { setMsg({ error: true, text: errorText(e) }); }
  };
  return (
    <div className="papp">
      <div className="papp-top"><h2 className="papp-h">Decisions</h2><span className="papp-muted">What was chosen, why, and whether its sources changed since</span></div>
      <form className="papp-field" onSubmit={(e) => { e.preventDefault(); void load(q); }}><input className="papp-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Why did we choose…" aria-label="Search decisions" /> <button type="submit" className="btn small">Search</button></form>
      {msg ? <div className={msg.error ? 'papp-error' : 'papp-state'} role="status">{msg.text}</div> : null}
      <div className="papp-scroll">
        {items === null ? <p className="papp-muted">Loading…</p> : items.length === 0 ? <p className="papp-muted">No decisions recorded{q ? ' that match' : ' yet'}.</p> : (
          <ul className="spell-list">
            {items.map(({ decision: d, evidenceNow, needsReview }) => (
              <li key={d.id}>
                <strong>{d.title}</strong> <span className="papp-muted">{when(d.createdAt)}</span>
                <div>Chose: {d.chose}{d.alternatives.length ? <span className="papp-muted"> · over {d.alternatives.join(', ')}</span> : null}</div>
                {d.constraints.length ? <div className="papp-muted">Constraints: {d.constraints.join('; ')}</div> : null}
                <ul>{evidenceNow.map((e, i) => <li key={i}>{e.kind} {e.ref}: {e.now === 'changed' ? 'CHANGED since' : e.now}</li>)}</ul>
                {needsReview ? <div className="papp-error">A source changed since this was decided: worth a fresh look.</div> : null}
                {d.history.length ? <div className="papp-muted">Corrected {d.history.length}×; first: “{d.history[0]!.chose}” ({d.history[0]!.why})</div> : null}
                <button type="button" className="btn small" onClick={() => { void act('exclude', d.id); }}>Leave out of recall</button>{' '}
                <button type="button" className="btn small" onClick={() => { void act('delete', d.id); }}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
