import React, { useState } from 'react';
import { api, errorText } from './bridge';
import type { GmailStatus } from './googleModel';

/**
 * Build 258: every connected Google account, under the Google card. The main account first (connected with "Connect
 * Google"); "Add Google account" opens Google's account chooser for the next one. Each account can get a name
 * ("Work") that Pandesh understands in requests ("my work calendar"), and an extra account can be disconnected on its
 * own. Shown once the main account is connected.
 */
export function GoogleAccounts({ g, disabled, refresh }: { g: GmailStatus; disabled: boolean; refresh: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  if (!g.connected || !g.accountEmail) return null;

  const rows = [
    { accountEmail: g.accountEmail, label: g.label ?? null, main: true, ok: Boolean(g.verified), problem: null as string | null },
    ...(g.extraAccounts ?? []).map((a) => ({ accountEmail: a.accountEmail, label: a.label, main: false, ok: a.connected && !a.lastError, problem: a.lastError })),
  ];
  const off = disabled || Boolean(busy) || Boolean(g.addingAccount);

  const act = async (key: string, work: () => Promise<GmailStatus>, done: string) => {
    setBusy(key); setNote(null);
    try {
      const r = await work();
      setNote(r.extraAccountsError ? { text: r.extraAccountsError, error: true } : { text: done });
    } catch (err) { setNote({ text: errorText(err), error: true }); }
    finally { setBusy(null); refresh(); }
  };

  return (
    <div aria-label="Google accounts" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
      <span style={{ fontSize: 14, fontWeight: 500 }}>Accounts</span>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map((r) => (
          <li key={r.accountEmail} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 14 }}>
            {editing === r.accountEmail ? (
              <form style={{ display: 'flex', gap: 6, alignItems: 'center' }} onSubmit={(e) => { e.preventDefault(); const label = name; setEditing(null); void act(`rename:${r.accountEmail}`, () => api.renameGoogleAccount(r.accountEmail, label), label.trim() ? `Named "${label.trim()}".` : 'Name removed.'); }}>
                <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label={`Name for ${r.accountEmail}`} placeholder="e.g. Work"
                  style={{ height: 30, padding: '0 8px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)' }} />
                <button type="submit" className="btn small">Save</button>
                <button type="button" className="btn small" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <span>
                {r.label ? <strong>{r.label}</strong> : null}{r.label ? ' · ' : ''}{r.accountEmail}
                {r.main && <span style={{ color: 'var(--muted)' }}> · main account</span>}
                <span style={{ color: r.ok ? 'var(--verified-ink)' : 'var(--attention-ink)' }}> · {r.ok ? 'working' : r.problem ?? 'checking'}</span>
              </span>
            )}
            {editing !== r.accountEmail && <button type="button" className="btn link" disabled={off} onClick={() => { setEditing(r.accountEmail); setName(r.label ?? ''); }}>{r.label ? 'Rename' : 'Name it'}</button>}
            {!r.main && editing !== r.accountEmail && <button type="button" className="btn link" disabled={off} onClick={() => void act(`remove:${r.accountEmail}`, () => api.removeGoogleAccount(r.accountEmail), `${r.accountEmail} disconnected.`)}>Disconnect</button>}
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn small" disabled={off} onClick={() => void act('add', () => api.addGoogleAccount(), 'Account added. Ask about it by name, e.g. "what\'s on my work calendar?".')}>
          {g.addingAccount || busy === 'add' ? 'Waiting for Google in your browser…' : 'Add Google account'}
        </button>
        {(g.addingAccount || busy === 'add') && <button type="button" className="btn small" onClick={() => void api.cancelGoogleConnect().catch(() => {})}>Cancel</button>}
      </div>
      <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 13, color: note?.error ? 'var(--danger-ink)' : 'var(--muted)', minHeight: 1 }}>
        {note?.text ?? (rows.length > 1 ? 'Pandesh searches every account when you do not name one, and says which account each result came from.' : 'Add your other Google accounts; Google asks you to pick the account and confirm once.')}
      </p>
    </div>
  );
}
