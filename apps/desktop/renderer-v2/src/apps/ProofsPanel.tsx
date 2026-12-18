/**
 * Proof Vision, the owner's side (core/runtime/proofVision.ts): every proof Pandesh stored, and in each one every figure
 * with its status, the exact sources (file and line, or file, row and column), the values Core read there and the
 * arithmetic it did. "Re-check sources" compares fingerprints only and marks exactly the figures whose source changed as
 * stale. Everything is rendered as text.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../bridge';

interface Src { display: string; raw: string; number: number | null }
interface Claim { id: string; text: string; claimed: number; unit: string; op: string; computed: number | null; status: 'verified' | 'mismatch' | 'unreadable' | 'stale'; detail: string; sources: Src[] }
interface Proof { id: string; title: string; root: string; createdAt: string; checkedAt: string; claims: Claim[] }
interface Item { id: string; title: string; createdAt: string; counts: Record<Claim['status'], number> }

const WORD: Record<Claim['status'], string> = { verified: 'Verified', mismatch: 'Does not match', unreadable: 'Could not read', stale: 'Stale' };
const when = (iso: string) => { try { return new Date(iso).toLocaleString(); } catch { return iso; } };

export function ProofsPanel() {
  const [list, setList] = useState<Item[] | null>(null);
  const [proof, setProof] = useState<Proof | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => { try { setList(((await api.panelCall?.('proofs', 'list')) as { proofs: Item[] } | undefined)?.proofs ?? []); } catch (err) { setError(errorText(err)); } }, []);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { const f = () => { void loadList(); }; window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, [loadList]);
  const openProof = async (id: string) => { try { setProof(await api.panelCall?.('proofs', 'get', { id }) as Proof); setOpen(null); } catch (err) { setError(errorText(err)); } };
  const recheck = async () => {
    if (!proof) return;
    setBusy(true);
    try { setProof(await api.panelCall?.('proofs', 'recheck', { id: proof.id }) as Proof); await loadList(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };

  if (!proof) {
    return (
      <div className="papp">
        <div className="papp-top"><h2 className="papp-h">Proofs</h2><span className="papp-muted">Figures Pandesh checked against their sources</span></div>
        {error ? <div className="papp-error" role="status">{error}</div> : null}
        {list === null ? <p className="papp-muted">Loading…</p> : list.length === 0 ? <p className="papp-muted">No proofs yet. Ask Pandesh to prove the figures of a report from your files.</p> : (
          <ul className="spell-list">
            {list.map((p) => (
              <li key={p.id}>
                <button type="button" className="btn small" onClick={() => { void openProof(p.id); }}>{p.title}</button>
                <span className="papp-muted"> {when(p.createdAt)} · {p.counts.verified} verified{p.counts.mismatch ? ` · ${p.counts.mismatch} do not match` : ''}{p.counts.unreadable ? ` · ${p.counts.unreadable} unreadable` : ''}{p.counts.stale ? ` · ${p.counts.stale} stale` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="papp">
      <div className="papp-top">
        <button type="button" className="btn small" onClick={() => { setProof(null); void loadList(); }}>All proofs</button>
        <h2 className="papp-h">{proof.title}</h2>
        <button type="button" className="btn small" disabled={busy} onClick={() => { void recheck(); }}>Re-check sources</button>
      </div>
      <p className="papp-muted">Folder {proof.root} · checked {when(proof.checkedAt)}</p>
      {error ? <div className="papp-error" role="status">{error}</div> : null}
      <div className="papp-scroll">
        <ul className="spell-list">
          {proof.claims.map((c) => (
            <li key={c.id}>
              <button type="button" className={`btn small proof-${c.status}`} aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                {WORD[c.status]}: {c.text}
              </button>
              {open === c.id ? (
                <div>
                  <div className="papp-muted">Stated {c.claimed}{c.unit ? ` ${c.unit}` : ''} · {c.op}{c.computed !== null ? ` = ${c.computed}` : ''} · {c.detail}</div>
                  <ul>{c.sources.map((s, i) => <li key={i}><span className="papp-name">{s.display}</span>: “{s.raw}”{s.number !== null ? ` → ${s.number}` : ' → no number'}</li>)}</ul>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
