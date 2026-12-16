/**
 * Operator control layer, phase 1 (owner directive Priority 4): the user can interrupt, pause and resume Pandesh's PC
 * operation from any app, and the model can never press those controls itself.
 *
 *  - Stop / Pause / Resume state shared by operate_* and desktop_act (one process-wide control, host-only route).
 *  - Reserved chords the model may not press (the user's own stop/pause keys and the Windows launchers).
 *  - Password-field and elevated/system-window boundaries (pure helpers, no I/O).
 *
 * Nothing here polls or writes: state changes only on an explicit stop/pause/resume, and an idle checkpoint is a read.
 */

/** The user's global hotkeys (registered by the desktop host). The model may never press them. */
export const STOP_HOTKEY = 'Ctrl+Alt+Esc';
export const PAUSE_HOTKEY = 'Ctrl+Alt+Space';

/** A paused call waits at most this long, then reports that the user paused it. */
export const PAUSE_MAX_WAIT_MS = 5 * 60_000;

export type ControlOp = 'stop' | 'pause' | 'resume';

export interface ControlSnapshot { paused: boolean; stopEpoch: number; needsFreshRead: boolean }

export type Checkpoint =
  | { kind: 'ok'; resumed: boolean }
  | { kind: 'stopped' }
  | { kind: 'pause_timeout' };

export interface OperatorControlOptions { pauseMaxMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> }

export class OperatorControl {
  private paused = false;
  private epoch = 0;
  private fresh = false;
  private controller = new AbortController();
  private readonly pauseMaxMs: number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: OperatorControlOptions = {}) {
    this.pauseMaxMs = options.pauseMaxMs ?? PAUSE_MAX_WAIT_MS;
    this.pollMs = options.pollMs ?? 100;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  snapshot(): ControlSnapshot { return { paused: this.paused, stopEpoch: this.epoch, needsFreshRead: this.fresh }; }

  /** Stop: ends the running operator call (its in-flight driver call is aborted) and clears a pause. */
  stop(): ControlSnapshot {
    this.epoch += 1;
    this.paused = false;
    this.fresh = false;
    const old = this.controller;
    this.controller = new AbortController();
    old.abort();
    return this.snapshot();
  }

  pause(): ControlSnapshot { this.paused = true; return this.snapshot(); }

  /** Resume: the next action is preceded by a fresh read, so coordinates from before the pause are never used. */
  resume(): ControlSnapshot {
    if (this.paused) { this.paused = false; this.fresh = true; }
    return this.snapshot();
  }

  apply(op: ControlOp): ControlSnapshot { return op === 'stop' ? this.stop() : op === 'pause' ? this.pause() : this.resume(); }

  /** The call's own signal joined with this control's stop signal. */
  linkSignal(signal?: AbortSignal): AbortSignal {
    const stop = this.controller.signal;
    if (!signal) return stop;
    const joined = new AbortController();
    const fire = () => joined.abort();
    if (signal.aborted || stop.aborted) joined.abort();
    else { signal.addEventListener('abort', fire, { once: true }); stop.addEventListener('abort', fire, { once: true }); }
    return joined.signal;
  }

  get currentEpoch(): number { return this.epoch; }

  /** The fresh read a resume asked for was done. */
  markFreshRead(): void { this.fresh = false; }

  /** Before every step: stopped since the call began, paused (wait, bounded), or clear to go. */
  async checkpoint(startEpoch: number, signal?: AbortSignal): Promise<Checkpoint> {
    if (this.epoch !== startEpoch || signal?.aborted) return { kind: 'stopped' };
    if (!this.paused) return { kind: 'ok', resumed: this.fresh };
    let waited = 0;
    while (this.paused) {
      if (this.epoch !== startEpoch || signal?.aborted) return { kind: 'stopped' };
      if (waited >= this.pauseMaxMs) return { kind: 'pause_timeout' };
      await this.sleep(this.pollMs);
      waited += this.pollMs;
    }
    if (this.epoch !== startEpoch) return { kind: 'stopped' };
    return { kind: 'ok', resumed: this.fresh };
  }
}

/** The process-wide control: the host route and every operator adapter share it. */
export const operatorControl = new OperatorControl();

export const STOPPED_BY_USER = 'stopped by the user (Stop key): the remaining steps were not run';
export const PAUSED_BY_USER = 'paused by the user: Pandesh waited and the user did not resume; nothing further ran';

// ---------------------------------------------------------------------------------------------------------------------
// Reserved chords
// ---------------------------------------------------------------------------------------------------------------------

const MOD_ALIASES: Record<string, string> = { control: 'ctrl', ctrl: 'ctrl', alt: 'alt', shift: 'shift', win: 'win', windows: 'win', cmd: 'win', meta: 'win', super: 'win' };
const KEY_ALIASES: Record<string, string> = { escape: 'esc', esc: 'esc', ' ': 'space', spacebar: 'space', space: 'space' };

/** Chords that only the user may press: the Stop and Pause hotkeys and the Windows launchers Run, Search and Quick Settings/Search. */
const RESERVED: Array<{ keys: string[]; why: string }> = [
  { keys: ['alt', 'ctrl', 'esc'], why: `${STOP_HOTKEY} is the user's Stop key` },
  { keys: ['alt', 'ctrl', 'space'], why: `${PAUSE_HOTKEY} is the user's Pause/Resume key` },
  { keys: ['r', 'win'], why: 'Win+R opens the Run box, which runs anything' },
  { keys: ['s', 'win'], why: 'Win+S opens Windows Search' },
  { keys: ['q', 'win'], why: 'Win+Q opens Windows Search' },
];

/** Why a pressed chord (key names, any spelling) is never pressed by Pandesh (null when it may be). */
export function chordRefusal(keys: readonly string[]): string | null {
  // A lone " " is the space key; anything else is trimmed.
  const norm = keys.map((k) => (String(k) === ' ' ? ' ' : String(k).trim().toLowerCase())).filter((k) => k !== '').map((k) => MOD_ALIASES[k] ?? KEY_ALIASES[k] ?? k);
  const set = [...new Set(norm)].sort();
  const hit = RESERVED.find((r) => r.keys.length === set.length && r.keys.every((k, i) => k === set[i]));
  return hit ? `Pandesh never presses ${hit.why}; ask the user to press it themselves` : null;
}

/** SendKeys text (desktop_act key): ^ ctrl, % alt, + shift. Win cannot be sent by SendKeys at all. */
export function sendKeysChordRefusal(text: string): string | null {
  const m = /^([\^%+]+)\(?(\{(?:esc|escape)\}|\{space\}| )\)?$/i.exec(String(text ?? ''));
  if (!m) return null;
  const mods = m[1];
  if (mods.includes('^') && mods.includes('%')) return chordRefusal(['ctrl', 'alt', /esc/i.test(m[2]) ? 'esc' : 'space']);
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Password fields
// ---------------------------------------------------------------------------------------------------------------------

export const PASSWORD_REFUSAL = 'Pandesh does not type into password fields; please type it yourself';

/**
 * The window tree the driver returns marks a UI Automation IsPassword element in its row text (is_password=true /
 * IsPassword: true / a [password] flag) and in elements[].is_password. A focused row carries focused / has_focus.
 */
const PASSWORD_FLAG = /\bis_?password\b\s*[=:]\s*true\b|\[[^\]]*\bpassword\b[^\]]*\]|\bPasswordBox\b/i;
const FOCUS_FLAG = /\b(?:focused|has_?(?:keyboard_)?focus|is_?keyboard_?focusable_and_focused)\b\s*(?:[=:]\s*true\b)?/i;

export interface TreeElementLite { role?: string; label?: string; name?: string; is_password?: boolean; isPassword?: boolean; focused?: boolean; has_focus?: boolean; has_keyboard_focus?: boolean }

/**
 * True when the element a type / paste / set_value step goes to is a password field: the named element when the step names
 * one, else the focused element. Unknown (nothing found) is not a password field; the name-based SECRET_FIELD refusal stays.
 */
export function targetIsPassword(treeMarkdown: string, elements: readonly TreeElementLite[] | undefined, stepName?: string): boolean {
  const want = stepName ? stepName.trim().toLowerCase() : '';
  for (const e of elements ?? []) {
    const isPw = e.is_password === true || e.isPassword === true;
    if (!isPw) continue;
    const label = String(e.label ?? e.name ?? '').trim().toLowerCase();
    const focused = e.focused === true || e.has_focus === true || e.has_keyboard_focus === true;
    if (want ? label === want || label.includes(want) : focused) return true;
  }
  for (const line of String(treeMarkdown ?? '').split('\n')) {
    if (!PASSWORD_FLAG.test(line)) continue;
    if (want ? line.toLowerCase().includes(`"${want}`) : FOCUS_FLAG.test(line)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------
// Consequence gate (D-CU-09)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Controls that destroy or replace the user's work. A click on one is consequential: it goes through operate_send, which
 * shows the user a card. (English and German; "delete"/"discard" are also in SENDING_TARGET.)
 */
export const CONSEQUENTIAL_CONTROL = /(?<![\p{L}\p{N}])(?:don['’]?t save|do not save|close without saving|exit without saving|discard(?: changes)?|overwrite|replace(?: all)?|delete|nicht speichern|ohne speichern (?:schlie(?:ß|ss)en|beenden)|verwerfen|(?:ü|ue)berschreiben|ersetzen|l(?:ö|oe)schen)(?![\p{L}\p{N}])/iu;

/** Window titles of dialogs that ask whether to replace or throw away work; in them a bare Yes/OK/Save is the consequence. */
export const CONSEQUENCE_DIALOG_TITLE = /^(?:confirm save as|confirm file replace|replace file|save changes|speichern unter best(?:ä|ae)tigen|datei ersetzen|notepad|paint|wordpad)$/i;
const AFFIRMATIVE_BUTTON = /^(?:yes|ok|replace|ja|ersetzen)$/i;

/**
 * Build 326: app-level Exit / Quit / Close all. Windows 11 Notepad (one process, many windows) closes EVERY window on
 * File > Exit, including the user's own documents; the computer-use evaluation of 2026-12-15 saw Pandesh do it twice and
 * then say "No other windows were touched". Not "Exit full screen" or "Exit reading view".
 */
export const APP_EXIT_CONTROL = /^(?:(?:exit|quit|beenden)(?:\s+(?!full\s*screen|reading|focus|presentation|slide\s*show|vollbild|lesemodus)[\p{L}\p{N} .]{1,30})?|close all(?:\s+(?:windows|tabs|documents))?|alle (?:fenster |tabs )?schlie(?:ß|ss)en)$/iu;

/**
 * Owner directive 2026-12-15 (CU-3): unsaved work is never thrown away by Pandesh, whoever approves. These controls are
 * refused in operate_act AND operate_send; a save prompt is handed to the user.
 */
export const DISCARD_CONTROL = /(?<![\p{L}\p{N}])(?:don['’]?t save|do not save|close without saving|exit without saving|discard(?: changes| all)?|nicht speichern|ohne speichern (?:schlie(?:ß|ss)en|beenden)|verwerfen)(?![\p{L}\p{N}])/iu;

/**
 * Build 326 (computer-use audit 2026-12-16, defect 9): the same refusal, applied to what a click would really hit instead of to
 * the step's written text: the vision model's description of the target ("the Don't save button") or a UI Automation element's
 * label. Both modes (operate_act and operate_send): a card never overrides ownership. Null when the found control is fine.
 */
export function foundControlRefusal(found: string | undefined | null): string | null {
  const text = String(found ?? '').trim();
  if (!text) return null;
  // The whole description, each quoted part of it ("the \"Exit\" button"), and the description with its trailing noun removed.
  const quoted = [...text.matchAll(/["“”'‘’`]([^"“”'‘’`]{1,40})["“”'‘’`]/g)].map((m) => m[1].trim());
  const bare = text.replace(/^(?:the|a|an)\s+/i, '').replace(/\s+(?:button|menu ?item|menu|link|option|item|command)\s*$/i, '').replace(/^["“'‘`]+|["”'’`.]+$/g, '').trim();
  for (const name of new Set([text, ...quoted, bare].filter(Boolean))) {
    const why = ownershipRefusal({ action: 'click', name });
    if (why) return why;
  }
  return null;
}

/**
 * Why a step is never run, whatever card the user is shown (null when it may run). Owner directive 2026-12-15 (CU-1, CU-3):
 * a card does not override who owns a window or a document. App-level Exit / Quit / Close all, Ctrl+Q and Alt+F4 can close
 * windows, tabs and documents that are not this task's (Windows 11 Notepad: one process for all windows, restored tabs in
 * the launched window); "Don't save" / "Discard" throws work away.
 */
export function ownershipRefusal(step: { action: string; name?: string; look?: string; key?: string; keys?: string[] }): string | null {
  const label = `${String(step.name ?? '')} ${String(step.look ?? '')}`.trim();
  if (step.action === 'click' && label && DISCARD_CONTROL.test(label)) return `"${label}" would throw away unsaved work, which Pandesh never does, with or without a card. Stop here: tell the user that the window asks whether to save, and leave the choice to them`;
  if (step.action === 'click' && String(step.name ?? '').trim() && APP_EXIT_CONTROL.test(String(step.name).trim())) return `"${String(step.name).trim()}" closes every window and tab of the app, including the user's own, which Pandesh never does, with or without a card. Close only Pandesh's own document: its tab's "Close tab" button, or its own window's Close button when the window holds nothing else`;
  const keys = [...(step.keys ?? []), step.key ?? ''].map((k) => String(k).toLowerCase().replace(/^\{|\}$/g, '')).filter(Boolean);
  const mod = (m: RegExp) => keys.some((k) => m.test(k));
  if ((step.action === 'hotkey' || step.action === 'key') && mod(/^(?:ctrl|control)$/) && keys.includes('q')) return "Ctrl+Q quits the whole app, every window and tab including the user's own: Pandesh never presses it. Close only Pandesh's own document";
  if ((step.action === 'hotkey' || step.action === 'key') && mod(/^alt$/) && keys.includes('f4')) return "Alt+F4 closes the whole window, with every tab in it: Pandesh never presses it. Close only Pandesh's own document (its tab's Close tab button)";
  return null;
}

/**
 * Owner directive 2026-12-15 (CU-4): the clipboard holds the user's own content. The operator never reads or writes it:
 * no Copy / Cut / Paste control and no copy, cut or paste shortcut. Files move with File Explorer's copy_to / move_to
 * (the Windows shell's own copy engine, no clipboard); text is typed.
 */
export const CLIPBOARD_CONTROL = /^(?:copy|cut|paste|paste special|kopieren|ausschneiden|einf(?:ü|ue)gen)$/i;
export function clipboardRefusal(step: { action: string; name?: string; key?: string; keys?: string[] }): string | null {
  const how = 'Pandesh does not use the clipboard, which holds the user\'s own content (no copy, cut or paste). In File Explorer use {action: "copy_to" or "move_to", name: "<file>", text: "<full path of the destination folder>"}; in a document, type the text';
  if (step.action === 'click' && CLIPBOARD_CONTROL.test(String(step.name ?? '').trim())) return `"${String(step.name).trim()}": ${how}`;
  if (/^(?:copy|cut|paste)$/i.test(step.action)) return `"${step.action}": ${how}`;
  const keys = [...(step.keys ?? []), step.key ?? ''].map((k) => String(k).toLowerCase().replace(/^\{|\}$/g, '')).filter(Boolean);
  const has = (re: RegExp) => keys.some((k) => re.test(k));
  if ((step.action === 'hotkey' || step.action === 'key') && ((has(/^(?:ctrl|control)$/) && has(/^[cxv]$|^insert$|^ins$/)) || (has(/^shift$/) && has(/^insert$|^ins$/)))) return `${keys.join('+')}: ${how}`;
  return null;
}

/** Why a click is consequential (null when it is not): the control's name, or an affirmative button in a replace/discard dialog. */
export function consequenceRefusal(controlName: string, windowTitle?: string): string | null {
  const name = String(controlName ?? '').trim();
  if (!name) return null;
  if (CONSEQUENTIAL_CONTROL.test(name)) return `"${name}" may discard, overwrite or delete the user's work`;
  if (APP_EXIT_CONTROL.test(name)) return `"${name}" closes every window of the app, including the user's own documents, not only the one Pandesh opened (to close only Pandesh's window, click that window's own Close button instead)`;
  if (windowTitle && /^(?:confirm save as|confirm file replace|replace file|speichern unter best(?:ä|ae)tigen|datei ersetzen)$/i.test(windowTitle.trim()) && AFFIRMATIVE_BUTTON.test(name)) return `"${name}" in the "${windowTitle.trim()}" dialog replaces an existing file`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocklist (D-CU-06): elevated windows, Windows Settings, UAC consent, credential prompts
// ---------------------------------------------------------------------------------------------------------------------

/** Programs whose windows Pandesh never operates: Windows Settings, the UAC consent prompt, the lock/sign-in and credential UIs, Windows Security. */
export const SYSTEM_BOUNDARY_APP = /^(?:systemsettings|systemsettingsbroker|consent|logonui|credentialuibroker|credentialenrollmentmanager|securityhealthsystray|securityhealthui|windowsdefender|useraccountcontrolsettings|netplwiz|lusrmgr|secpol|gpedit)(?:\.exe)?$/i;
/** What a person types for those windows. */
export const SYSTEM_BOUNDARY_NAME = /^(?:windows\s+)?settings$|^ms-settings\b|^system settings$|^uac$|user account control|^windows security$|^credential(?:s| manager| prompt)?$|^einstellungen$|^benutzerkontensteuerung$/i;
/** Window titles of those dialogs (exact, so "Settings - My notes" is not caught). */
export const SYSTEM_BOUNDARY_TITLE = /^(?:settings|einstellungen|user account control|benutzerkontensteuerung|windows security|windows-sicherheit|windows security alert|credential required|enter network credentials|netzwerkanmeldeinformationen eingeben|windows security - enter credentials)$/i;

export interface WindowInfoLite { app_name?: string; title?: string; elevated?: boolean; is_elevated?: boolean; integrity_level?: string; integrity?: string }

/** Whether the driver's window record says the process runs elevated; null when the record does not say. */
export function windowElevation(w: WindowInfoLite): boolean | null {
  if (typeof w.elevated === 'boolean') return w.elevated;
  if (typeof w.is_elevated === 'boolean') return w.is_elevated;
  const level = String(w.integrity_level ?? w.integrity ?? '').toLowerCase();
  if (level) return /high|system/.test(level);
  return null;
}

/** Why an app name the model asked for is a boundary (null when not). */
export function systemBoundaryAppRefusal(app: string): string | null {
  const a = String(app ?? '').trim();
  if (SYSTEM_BOUNDARY_APP.test(a.replace(/\.exe$/i, '') + (/\.exe$/i.test(a) ? '.exe' : '')) || SYSTEM_BOUNDARY_NAME.test(a)) return `${a} is a Windows system window (Settings, the administrator-permission prompt, a credential or security prompt): Pandesh does not operate it; the user does that themselves`;
  return null;
}

/** Why a window is a boundary: elevated (when the driver says so) or a system window by program or title (null when it is not). */
export function systemBoundaryWindowRefusal(w: WindowInfoLite): string | null {
  const exe = String(w.app_name ?? '').trim();
  const title = String(w.title ?? '').trim();
  if (windowElevation(w) === true) return `${exe || 'that window'} runs with administrator rights: Pandesh does not operate elevated windows`;
  if (exe && SYSTEM_BOUNDARY_APP.test(exe)) return `${exe} is a Windows system program (Settings, administrator-permission prompt, credential or security UI): Pandesh does not operate it`;
  if (title && SYSTEM_BOUNDARY_TITLE.test(title)) return `the "${title}" window is a Windows system prompt: Pandesh does not operate it; the user does that themselves`;
  return null;
}
