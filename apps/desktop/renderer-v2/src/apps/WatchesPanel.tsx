/**
 * Watches, the owner's side (core/runtime/watches.ts): the owner's own folder watches (pick a folder, the file types and
 * optionally a spell to suggest), each with its state and counters, turn on or off, delete (removes everything kept for
 * it), mark the last notice useful or not (three "not useful" in a row pause a watch), and the quiet policy: quiet hours,
 * presentation mode and a daily budget. Nothing here runs anything; notices only suggest.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../bridge';

interface W { id: string; label: string; folder: string; extensions: string[]; expiresAt: string | null; enabled: boolean; cooldownMinutes: number; suggestSpellId: string | null; state: { status: string; statusReason: string | null; pending: number; lastNoticeAt: string | null; stats: { notices: number; useful: number; dismissed: number } | null } }
interface View { watches: W[]; policy: { quietStart: string | null; quietEnd: string | null; presentation: boolean; dailyBudget: number }; budget: { day: string; count: number }; ok?: boolean; message?: string }
const when = (iso: string | null) => { if (!iso) return 'never'; try { return new Date(iso).toLocaleString(); } catch { return iso; } };

export function WatchesPanel() {
  const [view, setView] = useState<View | null>(null);
  const [msg, setMsg] = useState<{ error: boolean; text: string } | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [exts, setExts] = useState('.pdf');
  const [spell, setSpell] = useState('');
  const [busy, setBusy] = useState(false);

  const call = useCallback(async (action: string, args: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await api.panelCall?.('watches', action, args) as View;
      if (r && r.ok === false) setMsg({ error: true, text: r.message ?? 'Not done' }); else if (r?.watches) { setView(r); if (action !== 'list') setMsg({ error: false, text: 'Saved' }); }
    } catch (err) { setMsg({ error: true, text: errorText(err) }); } finally { setBusy(false); }
  }, []);
  useEffect(() => { void call('list'); }, [call]);
  useEffect(() => { const f = () => { void call('list'); }; window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, [call]);
  const pick = async () => { try { const p = await api.spellPickFolder?.(); if (p) setFolder(p); } catch (err) { setMsg({ error: true, text: errorText(err) }); } };

  const p = view?.policy;
  return (
    <div className="papp">
      <div className="papp-top"><h2 className="papp-h">Watches</h2><span className="papp-muted">Your folders, checked quietly with no AI; notices only suggest</span></div>
      {msg ? <div className={msg.error ? 'papp-error' : 'papp-state'} role="status">{msg.text}</div> : null}
      <div className="papp-scroll">
        <h3 className="papp-h">New watch</h3>
        <div className="papp-fields">
          <div className="papp-field"><button type="button" className="btn small" disabled={busy} onClick={() => { void pick(); }}>Folder…</button> <span className="papp-name">{folder ?? 'none'}</span></div>
          <label className="papp-field">Name <input className="papp-input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Invoices in Downloads" /></label>
          <label className="papp-field">File types <input className="papp-input" value={exts} onChange={(e) => setExts(e.target.value)} placeholder=".pdf .txt" /></label>
          <label className="papp-field">Suggest spell (id, optional) <input className="papp-input" value={spell} onChange={(e) => setSpell(e.target.value)} placeholder="invoice_organizer" /></label>
          <div className="papp-field"><button type="button" className="btn small primary" disabled={busy || !folder} onClick={() => { void call('create', { folder, label, extensions: exts.split(/[\s,]+/).filter(Boolean), suggestSpellId: spell.trim() || undefined }); }}>Add watch</button></div>
        </div>
        <h3 className="papp-h">Your watches</h3>
        {!view ? <p className="papp-muted">Loading…</p> : view.watches.length === 0 ? <p className="papp-muted">No watches yet.</p> : (
          <ul className="spell-list">
            {view.watches.map((w) => (
              <li key={w.id}>
                <strong>{w.label}</strong> <span className="papp-muted">{w.folder} · {w.extensions.join(' ') || 'all files'}{w.suggestSpellId ? ` · suggests ${w.suggestSpellId}` : ''}</span>
                <div className="papp-muted">{w.enabled ? w.state.status : 'off'}{w.state.statusReason ? ` (${w.state.statusReason})` : ''} · last notice {when(w.state.lastNoticeAt)} · {w.state.stats?.notices ?? 0} notices, {w.state.stats?.useful ?? 0} useful, {w.state.stats?.dismissed ?? 0} not useful</div>
                <button type="button" className="btn small" disabled={busy} onClick={() => { void call('enabled', { id: w.id, enabled: !w.enabled }); }}>{w.enabled ? 'Turn off' : 'Turn on'}</button>{' '}
                <button type="button" className="btn small" disabled={busy || !w.state.lastNoticeAt} onClick={() => { void call('feedback', { id: w.id, useful: true }); }}>Last notice was useful</button>{' '}
                <button type="button" className="btn small" disabled={busy || !w.state.lastNoticeAt} onClick={() => { void call('feedback', { id: w.id, useful: false }); }}>Not useful</button>{' '}
                <button type="button" className="btn small" disabled={busy} onClick={() => { void call('delete', { id: w.id }); }}>Delete</button>
              </li>
            ))}
          </ul>
        )}
        {p ? (
          <>
            <h3 className="papp-h">Quiet</h3>
            <div className="papp-fields">
              <label className="papp-field"><input type="checkbox" className="papp-check" checked={p.presentation} onChange={(e) => { void call('policy', { presentation: e.target.checked }); }} /> Presentation mode (hold every notice)</label>
              <div className="papp-muted">Quiet hours {p.quietStart ?? 'off'}–{p.quietEnd ?? 'off'} · at most {p.dailyBudget} notices a day ({view?.budget.count ?? 0} today)</div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
