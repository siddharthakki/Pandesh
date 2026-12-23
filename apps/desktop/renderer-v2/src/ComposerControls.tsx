import React, { useEffect, useId, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { api, errorText, type Snapshot } from './bridge';
import { useFullAccess } from './FullAccess';
import { Icon } from './ui';
import {
  AUTO_MODEL, EXPIRY_CHOICES, PERMISSION_LABELS, STILL_ASKS_NOTE,
  cloudConfirmation, grantProblem, TEST_WINDOW_CATEGORY, grantRows, isCloudValue, modelMenu, permissionChip, permissionStatus, localEngineGroups, type PermissionMode } from './composerModel';

type Notice = { text: string; error?: boolean } | null;

/** Opening the model menu asks the host for a fresh engine and model list, at most this often. */
export const MODEL_MENU_REFRESH_MS = 5_000;

/**
 * The two choices made before a message — the conversation's permission mode and the model — plus the panel that
 * says what is in force (Auto's grants with Revoke) and the form that grants Auto. Uses the host bridge only
 * (setPermissionMode, revokeAuthorization, selectModel); Core stores and enforces both choices.
 */
export function useComposerControls(opts: { snapshot: Snapshot | null; refresh: () => void; onNotice: (n: Notice) => void; disabled: boolean }) {
  const { snapshot, refresh, onNotice, disabled } = opts;
  const [granting, setGranting] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [expiry, setExpiry] = useState(60);
  const [windowTitle, setWindowTitle] = useState('PandeshTest');
  const [grantError, setGrantError] = useState('');
  const [saving, setSaving] = useState(false);
  /** A cloud model the person picked but has not confirmed yet. Nothing changes until they do. */
  const [pendingCloud, setPendingCloud] = useState<string | null>(null);

  /**
   * The model just picked, until the host reports it as selected. Core loads a local model before it accepts the pick, which took
   * over a minute for a 35B (2026-12-22); without this the menu showed the OLD model all that time and the pick looked refused.
   */
  const [picked, setPicked] = useState<string | null>(null);

  const permission = snapshot?.permission;
  const mode: PermissionMode = permission?.mode ?? 'ask';
  const chip = permissionChip(permission);
  const status = permissionStatus(permission);
  const rows = grantRows(permission, Boolean(snapshot?.folder));
  const menu = modelMenu(snapshot);

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setSaving(true);
    onNotice(null);
    try { await work(); return true; } catch (err) { onNotice({ text: errorText(err), error: true }); return false; } finally { setSaving(false); refresh(); }
  };

  const select = async (value: string) => {
    setPicked(value);
    // Refused: the menu goes back to the model that stays in use, and the reason is in the notice.
    if (!(await run(() => api.selectModel(value)))) setPicked(null);
  };
  useEffect(() => { if (picked && !saving && menu.selected === picked) setPicked(null); }, [picked, saving, menu.selected]);

  const chooseMode = (next: PermissionMode) => {
    if (next === 'auto') { setGranting(true); setTicked([]); setExpiry(60); setGrantError(''); return; }
    setGranting(false);
    void run(() => api.setPermissionMode(next));
  };

  const grant = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = grantProblem(ticked, expiry, windowTitle);
    if (problem) { setGrantError(problem); return; }
    setGrantError('');
    void run(async () => { const title = ticked.includes(TEST_WINDOW_CATEGORY) ? windowTitle.trim() : '';
      await api.setPermissionMode('auto', { categories: ticked, expiresInMinutes: expiry, ...(title ? { windowTitle: title } : {}) }); setGranting(false); });
  };

  // The host keeps the engine list from its last refresh. An engine started after Pandesh (llama-swap at 10:12 on
  // 2026-12-08, Pandesh running since 09:03) stayed "Not running" in this menu until a model was picked. Opening the menu
  // asks again (at most once every 5 s); the row's hint already promises "start it, then the menu refreshes".
  const lastEngineRefresh = useRef(0);
  const refreshEngines = () => {
    const now = Date.now();
    if (now - lastEngineRefresh.current < MODEL_MENU_REFRESH_MS) return;
    lastEngineRefresh.current = now;
    // Inside the chain, so a bridge that cannot list models leaves the menu as it is instead of throwing in the click.
    void Promise.resolve().then(() => api.listModels()).then(() => refresh()).catch(() => undefined);
  };

  const chooseModel = (value: string) => {
    if (!value) return;
    // Moving a chat to a cloud model is confirmed with what leaves this PC; going back to this PC never asks.
    if (isCloudValue(value) && value !== snapshot?.cloud?.selectedModel) { setPendingCloud(value); return; }
    setPendingCloud(null);
    void select(value);
  };

  const confirmText = pendingCloud ? cloudConfirmation(snapshot, pendingCloud) : null;
  // Keyboard: focus starts on "Stay on this PC", Tab stays inside, Escape is "Stay on this PC" and focus goes back to
  // the model menu. Dismissing never selects the cloud model; only the "Use this cloud model" button does.
  const confirmRef = useRef<HTMLElement | null>(null);
  const stayRef = useRef<HTMLButtonElement | null>(null);
  const modelRef = useRef<HTMLSelectElement | null>(null);
  const confirmId = useId();
  useDialogFocus(Boolean(pendingCloud && confirmText), confirmRef, { onEscape: () => setPendingCloud(null), trap: true, initial: stayRef, returnTo: modelRef });
  const cloudConfirm = pendingCloud && confirmText ? (
    <section ref={confirmRef} className="perm-panel cloud-confirm" role="alertdialog" aria-modal="true" aria-label="Confirm cloud model" aria-describedby={`${confirmId}-title ${confirmId}-lines`}>
      <p className="perm-title" id={`${confirmId}-title`}>{confirmText.title}</p>
      <ul className="perm-items" id={`${confirmId}-lines`}>{confirmText.lines.map((line) => <li key={line}>{line}</li>)}</ul>
      <div className="perm-actions">
        <button type="button" className="btn primary small" disabled={saving} onClick={() => { const value = pendingCloud; setPendingCloud(null); void select(value); }}>Use this cloud model</button>
        <button type="button" ref={stayRef} className="btn small" onClick={() => setPendingCloud(null)}>Stay on this PC</button>
      </div>
    </section>
  ) : null;

  const permissionPanel = (granting || status.length > 0) ? (
    <section className="perm-panel" aria-label="What the permission mode allows">
      {status.length > 0 && (
        <ul className="perm-status" aria-live="polite">
          {status.map((line, i) => (
            <li key={line.revokeId ?? i}>
              <span>{line.text}</span>
              {line.revokeId && <button type="button" className="btn small" disabled={saving} onClick={() => void run(() => api.revokeAuthorization(line.revokeId!))}>Revoke</button>}
              {line.items?.length ? (
                <details className="perm-details">
                  <summary>Details</summary>
                  <ul className="perm-items">{line.items.map((it) => <li key={it}>{it}</li>)}</ul>
                  {line.detail ? <p className="perm-note">{line.detail}</p> : null}
                </details>
              ) : null}
            </li>
          ))}
          {mode === 'auto' && !granting && (
            <li><button type="button" className="btn link small" disabled={disabled || saving} onClick={() => chooseMode('auto')}>{permission?.authorizations.length ? 'Add more…' : 'Choose what Auto may do…'}</button></li>
          )}
        </ul>
      )}
      {granting && (
        <form className="perm-grant" aria-label="Turn on Auto" onSubmit={grant}>
          <p className="perm-title">Auto: choose what Pandesh may do in this conversation without asking</p>
          {rows.length === 0 && <p className="perm-note">Core has not reported what Auto can cover yet. Try again in a moment.</p>}
          <fieldset className="perm-cats">
            <legend className="sr-only">What Auto may do</legend>
            {rows.map((r) => (
              <label key={r.id} className={r.disabled ? 'disabled' : undefined}>
                <input type="checkbox" value={r.id} disabled={r.disabled} checked={ticked.includes(r.id)}
                  onChange={(e) => setTicked((cur) => (e.target.checked ? [...cur, r.id] : cur.filter((id) => id !== r.id)))} />
                <span>{r.text}</span>
              </label>
            ))}
          </fieldset>
          {ticked.includes(TEST_WINDOW_CATEGORY) && (
            <label className="perm-expiry">Test window title{' '}
              <input type="text" value={windowTitle} maxLength={40} spellCheck={false} placeholder="PandeshTest Notepad"
                onChange={(e) => setWindowTitle(e.target.value)} aria-describedby="perm-window-hint" />
              <span id="perm-window-hint" className="perm-note"> Must start with PandeshTest. Only a window with exactly this title can be controlled.</span>
            </label>
          )}
          <label className="perm-expiry">For{' '}
            <select value={expiry} onChange={(e) => setExpiry(Number(e.target.value))}>
              {EXPIRY_CHOICES.map((c) => <option key={c.minutes} value={c.minutes}>{c.label}</option>)}
            </select>
          </label>
          <p className="perm-note">{STILL_ASKS_NOTE} You can revoke it at any time.</p>
          {grantError && <p className="perm-error" role="alert">{grantError}</p>}
          <div className="perm-actions">
            <button type="submit" className="btn primary small" disabled={saving}>Turn on Auto</button>
            <button type="button" className="btn small" onClick={() => { setGranting(false); setGrantError(''); }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  ) : null;
  const panel = (permissionPanel || cloudConfirm) ? <>{cloudConfirm}{permissionPanel}</> : null;

  const fullAccess = useFullAccess({ snapshot, refresh, onNotice, disabled });
  // One setting for the person: the menu says Full Access while it is on, and picking anything else turns it off. Plan only in this
  // chat is stronger than Full Access, so then the menu says Plan only.
  const shown = granting ? 'auto' : fullAccess.on && mode !== 'plan' ? 'full' : mode;
  const pick = (value: string) => {
    if (value === 'full') { if (fullAccess.on) chooseMode('ask'); else fullAccess.ask(); return; }
    void (async () => { if (!fullAccess.on || await fullAccess.turnOff()) chooseMode(value as PermissionMode); })();
  };
  const modeControl = (
    <>
      <label className="sr-only" htmlFor="v2-permission-mode">Permission mode</label>
      <select id="v2-permission-mode" className={`ctl-select mode-${shown}`} title={`Permission mode: what Pandesh may do without asking you (now: ${shown === 'full' ? 'Full Access, for your own messages on a model on this PC' : chip.label})`}
        value={shown} disabled={disabled || saving || !permission} onChange={(e) => pick(e.target.value)}>
        {(['ask', 'auto', 'plan'] as const).map((m) => <option key={m} value={m}>{m === mode && m === 'auto' && !granting ? chip.label : PERMISSION_LABELS[m]}</option>)}
        <option value="full">{fullAccess.on ? 'Full Access' : 'Full Access…'}</option>
      </select>
      {fullAccess.dialog}
    </>
  );

  /** The globe: whether the next messages may use the internet. Off is enforced by Core, not asked of the model. */
  const online = snapshot?.internetOn !== false;
  const internetControl = api.setInternet ? (
    <button type="button" id="v2-internet" className={`ctl-toggle${online ? ' on' : ' off'}`} aria-pressed={online} disabled={disabled || saving}
      title={online ? 'Internet is on: Pandesh may look things up online. Click to keep your next messages on this PC.' : 'Internet is off: nothing online for your next messages, no websites, mail or calendar. Click to switch it on.'}
      onClick={() => void run(() => api.setInternet!(!online))}>
      <Icon name={online ? 'globe' : 'globeOff'} size={16} /><span>{online ? 'Internet' : 'Internet off'}</span>
    </button>
  ) : null;

  /** Why the model cannot be changed right now, or null. Said on the button that leads to the picker, so it is never a dead click. */
  const modelLocked = !snapshot || disabled ? 'Pandesh is still connecting' : snapshot.running ? 'Pandesh is working: pick another model when it is done' : saving ? 'Saving your last choice…' : null;

  const modelControl = (
    <>
      {picked && saving && picked !== menu.selected && !isCloudValue(picked) && <span className="ctl-note" role="status">Getting it ready, up to a minute or two. Until then the old model answers.</span>}
      <label className="sr-only" htmlFor="v2-model">Model for your next message</label>
      <select id="v2-model" ref={modelRef} className="ctl-select" title="Model for your next message. Auto lets Pandesh pick for each request; Activity shows which model answered."
        value={pendingCloud ?? picked ?? menu.selected} disabled={Boolean(modelLocked)} onChange={(e) => chooseModel(e.target.value)}
        onFocus={refreshEngines} onMouseDown={refreshEngines}>
        {menu.options.filter((o) => o.group === 'auto').map((o) => <option key={o.value} value={o.value} disabled={o.disabled} title={o.hint}>{o.label}</option>)}
        {/* Build 249: one group per local engine (Ollama, llama-swap, any configured OpenAI-compatible server). */}
        {localEngineGroups(menu.options).map(([engine, list]) => (
          <optgroup key={engine} label={`This PC — ${engine}`}>
            {list.map((o) => <option key={o.value || 'none'} value={o.value} disabled={o.disabled} title={o.hint}>{o.label}</option>)}
          </optgroup>
        ))}
        {menu.options.some((o) => o.group === 'cloud') && (
          <optgroup label="Free cloud — the chat leaves this PC, asks first">
            {menu.options.filter((o) => o.group === 'cloud').map((o) => <option key={o.value} value={o.value} disabled={o.disabled} title={o.hint}>{o.label}</option>)}
          </optgroup>
        )}
      </select>
    </>
  );

  /** Opens the one model menu from elsewhere (the top bar). Where the list cannot be opened by script, it gets the focus. */
  const openModelMenu = () => {
    const el = modelRef.current;
    if (!el || el.disabled) return;
    el.focus();
    try { el.showPicker(); } catch { /* focused: the keyboard or a click opens it */ }
  };

  const controls = <>{modeControl}{modelControl}</>;

  return { panel, controls, modeControl, internetControl, modelControl, openModelMenu, modelLocked, cloudConfirm, chooseModel, pendingCloud, granting, fullAccess, autoSelected: menu.selected === AUTO_MODEL };
}
