import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errorText, type Snapshot } from './bridge';
import { useDialogFocus } from './dialogFocus';

type Notice = { text: string; error?: boolean } | null;
type Props = { snapshot: Snapshot | null; refresh: () => void; onNotice: (n: Notice) => void; disabled?: boolean };

/** What the switch really does, in the owner's words. Each line stands for a rule in core/domain/fullAccess.ts. */
export const FULL_ACCESS_ALLOWS = [
  'Create, change, move and copy files in your ordinary folders, on any drive. A file it replaces is saved first, so you can undo it.',
  'Search and read this PC, and look at your screen.',
  'Build, test and run your project’s code in the folder you picked. Windows keeps that code from changing anything outside the folder.',
  'Open apps and public websites, and search the web.',
  'Make documents, pictures, videos and 3D on this PC.',
] as const;
export const FULL_ACCESS_STILL_ASKS = [
  'Deleting files itself, stopping programs, and any command that is not a plain build, test or run.',
  'Sending or posting: email, messages, forms, git push.',
  'Payments, calendar changes and signing in.',
  'Installing programs or models, and Windows settings.',
  'System and app folders, passwords, and other people’s files.',
] as const;
export const FULL_ACCESS_RISK = 'Your project’s code can change or delete files in the folder you picked, read your other files and use the internet. If a web page or document tricks Pandesh, it could make a mess before you notice.';

/** The switch, its explanation and the way back off. Turning it on is confirmed; turning it off never asks. */
export function useFullAccess({ snapshot, refresh, onNotice, disabled }: Props) {
  const on = Boolean(snapshot?.permission?.fullAccess);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const panel = useRef<HTMLElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  useDialogFocus(asking, panel, { onEscape: () => setAsking(false), trap: true, initial: cancel });

  const change = async (next: boolean) => {
    setSaving(true);
    try {
      await api.setFullAccess(next);
      setAsking(false);
      onNotice({ text: next ? 'Full Access is on from your next message.' : 'Full Access is off. Pandesh asks first again, starting now.' });
    } catch (err) { onNotice({ text: `Full Access was not changed: ${errorText(err)}`, error: true }); } finally { setSaving(false); refresh(); }
  };

  // In the page body: a blurred or moving panel around the message box would otherwise hold a fixed dialog inside itself.
  const dialog = asking ? createPortal(
    <div className="full-access-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setAsking(false); }}>
      <section ref={panel} className="full-access-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-risk`}>
        <h2 id={`${id}-title`}>Turn on Full Access?</h2>
        <p>Pandesh does ordinary work on this PC without asking. It counts only for messages you type or say yourself, answered by a model on this PC.</p>
        <div className="full-access-columns">
          <div><h3>Without asking</h3><ul>{FULL_ACCESS_ALLOWS.map((t) => <li key={t}>{t}</li>)}</ul></div>
          <div><h3>Still asks you</h3><ul>{FULL_ACCESS_STILL_ASKS.map((t) => <li key={t}>{t}</li>)}</ul></div>
        </div>
        <p id={`${id}-risk`} className="full-access-risk">{FULL_ACCESS_RISK}</p>
        <p>It stays on until you turn it off, with the button next to the message box or in Settings.</p>
        <div className="full-access-actions">
          <button ref={cancel} type="button" className="btn" disabled={saving} onClick={() => setAsking(false)}>Keep asking me</button>
          <button type="button" className="btn primary" disabled={saving} onClick={() => void change(true)}>Turn on Full Access</button>
        </div>
      </section>
    </div>, document.body) : null;

  return { on, saving, dialog, ask: () => setAsking(true), turnOff: () => void change(false), blocked: Boolean(disabled) || saving || !snapshot?.permission };
}

export type FullAccess = ReturnType<typeof useFullAccess>;

/** Beside the message box, only while it is on: one click turns it off. */
export function FullAccessChip({ full }: { full: FullAccess }) {
  if (!full.on) return null;
  return (
    <button type="button" className="full-access-chip" disabled={full.blocked} onClick={full.turnOff}
      title="Full Access is on: Pandesh does ordinary work without asking. It counts only for your own messages on a model on this PC. Click to turn it off.">
      Full Access <span className="full-access-off">Turn off</span>
    </button>
  );
}

export function FullAccessSetting({ full }: { full: FullAccess }) {
  return (
    <div className={`full-access-setting${full.on ? ' is-on' : ''}`} role="group" aria-label="Full Access">
      <div>
        <span className="title" style={{ fontSize: 15 }}>Full Access{full.on ? ' is on' : ''}</span>
        <p className="settings-note">Pandesh does ordinary work anywhere on this PC without asking. Only for your own messages, on a model on this PC. Deleting, sending, paying and installing programs still ask.</p>
      </div>
      {full.on
        ? <button type="button" className="btn" disabled={full.blocked} onClick={full.turnOff}>Turn off</button>
        : <button type="button" className="btn primary" disabled={full.blocked} onClick={full.ask}>Turn on…</button>}
    </div>
  );
}
