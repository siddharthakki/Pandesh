import React, { useCallback, useEffect, useState } from 'react';
import { api, errorText, type MobilePairing } from './bridge';

/**
 * Connections → JUGAAD: pair the household app with Pandesh, so that its lists, tasks, bills and contracts can be answered from and added to.
 * JUGAAD has a line of its own (core/api/companionServer.ts), which listens on this PC only. The phone reaches it over Tailscale, where `tailscale
 * serve --tcp` forwards that one port; Pandesh only reads Tailscale's settings. The screen went away with the old window, and nobody could pair.
 */

interface JugaadDevice { id: string; label: string; createdAt: string; lastSeenAt: string | null; revokedAt: string | null }
interface Companion { listening: boolean; error: string | null; port: number | null; settings: { enabled: boolean; bind: 'loopback' | 'lan'; port: number }; lanAddresses: string[]; devices: JugaadDevice[] }
interface Code { code: string; expiresAt: string }

const call = <T,>(action: string, args?: Record<string, unknown>) => api.household(action, args) as Promise<T>;
const MONO = { fontFamily: 'var(--font-mono)' } as const;

/** What the person types into JUGAAD, or null when no phone can reach this PC yet. */
export function jugaadAddress(c: Pick<Companion, 'settings' | 'lanAddresses'>, secure: MobilePairing['secure'] | null): string | null {
  const port = c.settings.port;
  if (secure?.url && secure.forwards?.includes(port)) return `${new URL(secure.url).hostname}:${port}`;
  return c.settings.bind === 'lan' && c.lanAddresses[0] ? `${c.lanAddresses[0]}:${port}` : null;
}
export const jugaadCommand = (port: number): string => `tailscale serve --bg --tcp ${port} tcp://127.0.0.1:${port}`;

const day = (iso: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };

export function JugaadCard() {
  const [c, setC] = useState<Companion | null>(null);
  const [secure, setSecure] = useState<MobilePairing['secure'] | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = typeof api?.household === 'function' && typeof api?.getMobilePairing === 'function';
  const load = useCallback(async () => {
    try {
      const [o, p] = await Promise.all([call<{ companion?: Companion } | null>('overview'), api.getMobilePairing()]);
      setSecure(p?.secure ?? null); if (o?.companion?.settings) setC(o.companion);
    } catch (err) { setNote({ text: errorText(err), error: true }); }
  }, []);
  useEffect(() => {
    if (!supported) return undefined;
    void load(); const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 10_000); return () => clearInterval(t);
  }, [load, supported]);
  const live = (c?.devices ?? []).filter((d) => !d.revokedAt);
  // The code works once: with the phone in the list it has done its work.
  const known = live.length; const [before, setBefore] = useState(0);
  useEffect(() => { if (code && known > before) { setCode(null); setNote({ text: 'Paired. In JUGAAD, switch on what Pandesh may answer from.' }); } }, [known, before, code]);

  if (!supported || !c) return null;
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true); setNote(null);
    try { await work(); await load(); if (done) setNote({ text: done }); } catch (err) { setNote({ text: errorText(err), error: true }); } finally { setBusy(false); }
  };
  const copy = async (text: string) => { try { if (typeof api.copyToClipboard === 'function') await api.copyToClipboard(text); else await navigator.clipboard.writeText(text); setNote({ text: 'Copied.' }); } catch { setNote({ text: 'Could not copy. Select the text and copy it.', error: true }); } };
  const address = jugaadAddress(c, secure); const on = c.settings.enabled; const command = jugaadCommand(c.settings.port);

  return (
    <section className="card" aria-label="JUGAAD">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className="title" style={{ fontSize: 16 }}>JUGAAD</span>
        <span className="meta" role="status">{!on ? 'Off' : !c.listening ? 'Not running' : live.length ? `${live.length} phone${live.length === 1 ? '' : 's'} paired` : 'Ready to pair'}</span>
      </div>
      <span style={{ fontSize: 14, color: 'var(--muted)' }}>The household app on your phone. Paired, Pandesh answers from its lists, tasks, bills and contracts, and adds to them. What it may see is switched on in JUGAAD.</span>
      {on && c.error && <div className="notice error" role="alert" style={{ margin: '6px 0 0', maxWidth: 'none' }}>{c.error}</div>}

      {on && !address && (
        <div style={{ fontSize: 14, display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
          <span>No phone can reach it yet. {secure?.url ? 'On this PC, run this in a terminal:' : 'Set up the secure link under Phone first, then run this in a terminal on this PC:'}</span>
          <span><code style={{ ...MONO, fontSize: 13, overflowWrap: 'anywhere' }}>{command}</code> <button type="button" className="btn link" onClick={() => { void copy(command); }}>Copy</button></span>
        </div>
      )}
      {code && address && (
        <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, max-content) 1fr', gap: '8px 12px', margin: '8px 0 0', fontSize: 14, alignItems: 'baseline' }}>
          <dt>PC address</dt><dd style={{ margin: 0 }}><code style={{ ...MONO, fontSize: 15, overflowWrap: 'anywhere' }}>{address}</code></dd>
          <dt>Pairing code</dt><dd style={{ margin: 0 }}><strong aria-label={`JUGAAD pairing code ${code.code.split('').join(' ')}`} style={{ ...MONO, fontSize: 26, fontWeight: 600, letterSpacing: 3 }}>{code.code}</strong></dd>
          <dt /><dd style={{ margin: 0, color: 'var(--muted)' }}>Works once, until {new Date(code.expiresAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}. In JUGAAD: Hub → Settings &amp; CSV Import → Pandesh on your PC.</dd>
        </dl>
      )}
      {live.length > 0 && (
        <ul aria-label="Paired JUGAAD phones" style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {live.map((d) => (
            <li key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 14 }}>
              <span style={{ fontWeight: 500 }}>{d.label}</span><span style={{ color: 'var(--muted)', flex: '1 1 auto' }}>{d.lastSeenAt ? `last contact ${day(d.lastSeenAt)}` : `paired ${day(d.createdAt)}`}</span>
              <button type="button" className="btn small" disabled={busy} onClick={() => { if (window.confirm(`Unpair ${d.label}? What it shared is removed from this PC.`)) void run(() => call('revokeDevice', { id: d.id }), `${d.label} unpaired.`); }}>Unpair</button>
            </li>
          ))}
        </ul>
      )}
      <div className="actions" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
        {!on ? <button type="button" className="btn small primary" disabled={busy} onClick={() => void run(() => call('companionSettings', { enabled: true }), 'JUGAAD can be paired now.')}>Turn on</button> : (
          <>
            <button type="button" className={`btn small${live.length ? '' : ' primary'}`} disabled={busy || !address || !c.listening} onClick={() => void run(async () => { setBefore(live.length); setCode(await call<Code>('pairingCode')); })}>{code ? 'New code' : live.length ? 'Pair another phone' : 'Pair JUGAAD'}</button>
            {live.length === 0 && <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => { setCode(null); await call('companionSettings', { enabled: false }); }, 'JUGAAD is off.')}>Turn off</button>}
          </>
        )}
      </div>
      <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 14, minHeight: 1, color: note?.error ? 'var(--danger-ink)' : 'var(--verified-ink)' }}>{note?.text ?? ''}</p>
    </section>
  );
}
