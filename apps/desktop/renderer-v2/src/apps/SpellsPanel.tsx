/**
 * Spell Forge, the owner's side (core/runtime/spellForge.ts): every learned spell with its versions and rehearsal receipts.
 * The owner ACTIVATES a version (only one whose exact spec passed a rehearsal; activating an older one is the rollback),
 * turns a spell off, previews and runs the active version on folders picked with the host's own folder dialog (a warm run:
 * no model is involved), and undoes a run. Everything is rendered as text; nothing the model wrote is evaluated.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../bridge';

interface Check { name: string; ok: boolean; detail: string }
interface Version { version: number; specHash: string; createdAt: string; source: string; spec: { title: string; destination: string; action: string; match: { extensions: string[] }; fields: Array<{ key: string; required: boolean }> } }
interface Rehearsal { version: number; specHash: string; at: string; ok: boolean; preview: string[]; checks: Check[] }
interface Run { runId: string; version: number; at: string; source: string; output: string; ok: boolean; checks: Check[]; ops: Array<{ source: string; destination: string }>; undone?: string }
interface Spell { id: string; title: string; versions: Version[]; active: number | null; rehearsals: Rehearsal[]; runs: Run[] }
interface ListItem { id: string; title: string; active: number | null; latest: number; lastRehearsalOk: boolean | null }
type Result = { ok?: boolean; message?: string; preview?: string[]; problems?: string[]; spell?: Spell; run?: Run | null };

const when = (iso: string) => { try { return new Date(iso).toLocaleString(); } catch { return iso; } };

export function SpellsPanel() {
  const [list, setList] = useState<ListItem[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [spell, setSpell] = useState<Spell | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string; lines?: string[] } | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    try { const r = await api.spellCall?.('list') as { spells: ListItem[] } | undefined; setList(r?.spells ?? []); } catch (err) { setNotice({ kind: 'error', text: errorText(err) }); }
  }, []);
  const loadSpell = useCallback(async (id: string) => {
    try { setSpell(await api.spellCall?.('get', { id }) as Spell); } catch (err) { setNotice({ kind: 'error', text: errorText(err) }); }
  }, []);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { if (openId) void loadSpell(openId); else setSpell(null); }, [openId, loadSpell]);
  useEffect(() => { const f = () => { void loadList(); if (openId) void loadSpell(openId); }; window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, [loadList, loadSpell, openId]);

  const act = async (action: 'activate' | 'deactivate' | 'preview' | 'run' | 'undo', args: Record<string, unknown>) => {
    if (!spell) return;
    setBusy(true);
    try {
      const r = await api.spellCall?.(action, { id: spell.id, ...args }) as Result;
      if (r?.spell) setSpell(r.spell); else await loadSpell(spell.id);
      await loadList();
      const lines = [...(r?.preview ?? []), ...(r?.problems ?? []).map((p) => `Stopped: ${p}`), ...(r?.run?.checks ?? []).map((c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`)];
      setNotice({ kind: r?.ok === false ? 'error' : 'info', text: r?.message ?? 'Done', lines });
    } catch (err) { setNotice({ kind: 'error', text: errorText(err) }); } finally { setBusy(false); }
  };
  const pick = async (set: (p: string | null) => void) => { try { const p = await api.spellPickFolder?.(); if (p) set(p); } catch (err) { setNotice({ kind: 'error', text: errorText(err) }); } };

  if (!openId) {
    return (
      <div className="papp">
        <div className="papp-top"><h2 className="papp-h">Spells</h2><span className="papp-muted">Learned procedures, rehearsed before they can run</span></div>
        {notice ? <div className={notice.kind === 'error' ? 'papp-error' : 'papp-state'} role="status">{notice.text}</div> : null}
        {list === null ? <p className="papp-muted">Loading…</p> : list.length === 0 ? <p className="papp-muted">No spells yet. Ask Pandesh to turn a file task that worked into a spell.</p> : (
          <ul className="spell-list">
            {list.map((s) => (
              <li key={s.id}>
                <button type="button" className="btn small" onClick={() => { setNotice(null); setOpenId(s.id); }}>{s.title}</button>
                <span className="papp-muted"> v{s.latest} · {s.active ? `active v${s.active}` : 'off'} · last rehearsal {s.lastRehearsalOk === null ? 'none' : s.lastRehearsalOk ? 'passed' : 'failed'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  if (!spell) return <div className="papp"><p className="papp-muted">Loading…</p></div>;

  const rehearsalFor = (v: Version) => [...spell.rehearsals].reverse().find((r) => r.version === v.version && r.specHash === v.specHash);
  return (
    <div className="papp">
      <div className="papp-top">
        <button type="button" className="btn small" onClick={() => { setOpenId(null); setNotice(null); }}>All spells</button>
        <h2 className="papp-h">{spell.title}</h2>
        <span className="papp-muted">{spell.active ? `Active: version ${spell.active}` : 'Off'}</span>
        {spell.active ? <button type="button" className="btn small" disabled={busy} onClick={() => { void act('deactivate', {}); }}>Turn off</button> : null}
      </div>
      {notice ? (
        <div className={notice.kind === 'error' ? 'papp-error' : 'papp-state'} role="status">
          {notice.text}
          {notice.lines?.length ? <ul>{notice.lines.slice(0, 40).map((l, i) => <li key={i}>{l}</li>)}</ul> : null}
        </div>
      ) : null}
      <div className="papp-scroll">
        <h3 className="papp-h">Run on a folder</h3>
        <div className="papp-fields">
          <div className="papp-field"><button type="button" className="btn small" disabled={busy} onClick={() => { void pick(setSource); }}>Source folder…</button> <span className="papp-name">{source ?? 'none'}</span></div>
          <div className="papp-field"><button type="button" className="btn small" disabled={busy} onClick={() => { void pick(setOutput); }}>Output folder…</button> <span className="papp-name">{output ?? 'same as source'}</span></div>
          <div className="papp-field">
            <button type="button" className="btn small" disabled={busy || !source || !spell.active} onClick={() => { void act('preview', { source, output: output ?? '' }); }}>Preview</button>{' '}
            <button type="button" className="btn small primary" disabled={busy || !source || !spell.active} onClick={() => { void act('run', { source, output: output ?? '' }); }}>Run</button>
            {!spell.active ? <span className="papp-muted"> Activate a rehearsed version first.</span> : null}
          </div>
        </div>
        <h3 className="papp-h">Versions</h3>
        <ul className="spell-list">
          {[...spell.versions].reverse().map((v) => {
            const r = rehearsalFor(v);
            return (
              <li key={v.version}>
                <strong>v{v.version}</strong> <span className="papp-muted">{when(v.createdAt)} · {v.spec.action} {v.spec.match.extensions.join('/')} to {v.spec.destination}</span>{' '}
                {spell.active === v.version ? <span className="papp-state">active</span> : (
                  <button type="button" className="btn small" disabled={busy || !r?.ok} title={r?.ok ? 'Activate this version' : 'Only a version that passed its rehearsal can be activated'} onClick={() => { void act('activate', { version: v.version }); }}>{spell.active && v.version < spell.active ? 'Roll back to this' : 'Activate'}</button>
                )}
                <div className="papp-muted">Rehearsal: {r ? `${r.ok ? 'passed' : 'FAILED'} ${when(r.at)}` : 'not rehearsed'}</div>
                {r ? <ul>{r.checks.map((c) => <li key={c.name}>{c.ok ? 'PASS' : 'FAIL'} {c.name}: {c.detail}</li>)}</ul> : null}
              </li>
            );
          })}
        </ul>
        <h3 className="papp-h">Runs</h3>
        {spell.runs.length === 0 ? <p className="papp-muted">No runs yet.</p> : (
          <ul className="spell-list">
            {[...spell.runs].reverse().map((run) => (
              <li key={run.runId}>
                {run.ok ? 'OK' : 'CHECK FAILED'} v{run.version} · {when(run.at)} · {run.ops.length} files{run.undone ? ` · undone ${when(run.undone)}` : ''}{' '}
                {!run.undone ? <button type="button" className="btn small" disabled={busy} onClick={() => { void act('undo', { runId: run.runId }); }}>Undo</button> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
