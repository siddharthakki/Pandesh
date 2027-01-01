/**
 * Working in a window the person opened.
 *
 * The owner, 25 December 2026, asked whether Pandesh may also type and click there, never closing the window and never throwing unsaved
 * work away: "It's allowed." Before, desktop_act only read (15 December: a test had pressed File > Exit in Notepad and lost notes).
 *
 * This file says what is never done there, whatever a card says, and what one OK covers. What a click really hits is checked once more in
 * the window itself (computerUseCapability.ts), because a name can match another control than the one that was meant.
 */
type ApprovalRecord = { id: string; status: string; summary: unknown; presentation?: unknown };

const NAME = (words: string): string => `^\\s*(?:${words})(?:\\s*(?:\\t|\\(|(?:ctrl|alt|strg|shift|umschalt)\\+).*)?\\s*$`;
/** Controls that end something of the person's: a window, a tab, an app, the session. */
const CLOSES = NAME('(?:close|exit|quit|beenden|schlie(?:ß|ss)en)(?:\\s+(?!full|reading|focus|presentation|slide|vollbild|lesemodus)[\\p{L}\\p{N} .\\-]{1,40})?|[\\p{L}\\p{N} .\\-]{1,40}\\s(?:schlie(?:ß|ss)en|beenden)|end task|sign out|log ?(?:off|out)|abmelden|shut ?down|herunterfahren|restart|neu starten');
/** Controls that throw work away. */
const THROWS_AWAY = '(?<![\\p{L}\\p{N}])(?:don[\'’]?t save|do not save|without saving|discard|revert|nicht speichern|ohne (?:zu )?speichern|verwerfen|zur(?:ü|ue)cksetzen)(?![\\p{L}\\p{N}])';
/** The clipboard holds the person's own things. */
const CLIPBOARD = NAME('copy|cut|paste|paste special|kopieren|ausschneiden|einf(?:ü|ue)gen');
/** One pattern for here and for the script in the window (.NET reads it the same way). */
export const NEVER_CLICKED = `${CLOSES}|${THROWS_AWAY}|${CLIPBOARD}`;
/** The buttons of a question about unsaved work. */
export const UNSAVED_QUESTION = THROWS_AWAY;
const NEVER = new RegExp(NEVER_CLICKED, 'iu');

/** Keys that move around, confirm, save, search or take back. Everything else can close, paste or wipe something. */
const KEYS = /^(?:(?:\{(?:enter|tab|esc|escape|up|down|left|right|home|end|pgup|pgdn)(?: [1-9]\d?)?\}|~)|\+\{tab\}|\^[sfnzyphbiu]|\^\{(?:home|end)\})+$/i;

/** Programs with a better and safer way of their own. Matched on the name of the process that owns the window. */
export const OTHER_WAYS: ReadonlyArray<{ process: string; say: string }> = [
  { process: 'chrome|msedge|firefox|brave|opera|vivaldi|iexplore|arc|zen|librewolf', say: 'that is the browser of the user. Pandesh works on web pages in a tab it opens there itself (operate_browser_open), never by clicking in this window' },
  { process: 'windowsterminal|cmd|powershell|powershell_ise|pwsh|conhost|openconsole|wsl|wslhost|bash|mintty|putty|kitty|alacritty|wezterm-gui', say: 'that is a command window of the user. Pandesh runs commands itself with run_checks, where they are shown and checked first' },
  { process: '1password|keepass|keepassxc|bitwarden|lastpass|dashlane|nordpass|enpass|keeperpasswordmanager|protonpass', say: 'that window holds passwords. It is for the user alone' },
];

/** Why a step in a window of the person's is never taken, with or without a card; null when it may be asked for. */
export function neverInTheirWindow(args: Record<string, unknown>): string | null {
  const action = String(args.action ?? '');
  if (action === 'click') {
    const name = String(args.element ?? '').trim();
    if (NEVER.test(name)) return `NOT DONE: "${name}" would close something, throw work away or use the clipboard. Pandesh never does that in a window the user opened. Leave it as it is and tell the user what is left for them.`;
  }
  if (action === 'key' && !KEYS.test(String(args.text ?? '').trim())) return `NOT DONE: the keys "${String(args.text ?? '').slice(0, 40)}" are not pressed in a window the user opened. Allowed are {ENTER}, {TAB}, {ESC}, the arrow keys, {HOME}, {END}, {PGUP}, {PGDN} (up to 99 times) and Ctrl with S, F, N, Z, Y, P, H, B, I or U. For anything else click the control by its name.`;
  return null;
}

/** Steps that may send, buy, delete or sign in: each one asks for itself. Enter sends in a chat. */
const ASKS_FOR_ITSELF = /(?<![\p{L}\p{N}])(?:send|submit|buy|purchase|pay|order|check ?out|delete|remove|erase|overwrite|replace|post|publish|confirm|yes|ok|sign ?in|log ?in|sign ?up|install|uninstall|transfer|share|upload|reply|forward|print|senden|absenden|kaufen|bezahlen|bestellen|l(?:ö|oe)schen|entfernen|(?:ü|ue)berschreiben|ersetzen|ver(?:ö|oe)ffentlichen|best(?:ä|ae)tigen|ja|anmelden|installieren|(?:ü|ue)berweisen|teilen|hochladen|antworten|weiterleiten|drucken)(?![\p{L}\p{N}])/iu;
function asksForItself(args: Record<string, unknown>): boolean {
  const text = String(args.text ?? '');
  if (args.action === 'click') return ASKS_FOR_ITSELF.test(String(args.element ?? ''));
  if (args.action === 'key') return /enter|~|\^p/i.test(text);
  if (args.action === 'type' || args.action === 'set_text') return /[\r\n]/.test(text) || args.replace === true;
  return false;
}

export const WINDOW_LINE = 'Your OK also covers the next steps in this window until this answer is finished. Sending, buying, deleting, signing in and Enter ask again. The window is never closed and nothing unsaved is thrown away.';

const short = (v: unknown): string => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > 300 ? `${s.slice(0, 300)}…` : s; };

/** What the card says about a step in a window; null for a call that is none. */
export function windowStepCard(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName !== 'desktop_act') return null;
  const where = `your window "${short(args.window)}"`; const field = args.element ? ` into "${short(args.element)}"` : '';
  const what = args.action === 'click' ? `click "${short(args.element)}" in ${where}`
    : args.action === 'type' ? `type${field} in ${where}:\n${short(args.text)}`
    : args.action === 'set_text' ? `${args.replace === true ? 'replace the text' : 'write'}${field} in ${where}:\n${short(args.text)}`
    : args.action === 'key' ? `press ${short(args.text)} in ${where}`
    : `read what ${where} shows`;
  return `Pandesh wants to ${what}${args.action === 'read' || asksForItself(args) ? '' : `\n${WINDOW_LINE}`}`;
}

/** The person's OK for this window in this answer that also covers the step; null when it has to ask. */
export function windowStepCover(approvals: readonly ApprovalRecord[], input: { toolName: string; arguments: Record<string, unknown>; scopeIdentity?: string }): string | null {
  const same = (v: unknown): string => String(v ?? '').trim().toLowerCase();
  if (input.toolName !== 'desktop_act' || !input.scopeIdentity || !same(input.arguments.window) || asksForItself(input.arguments)) return null;
  const ok = approvals.find((a) => {
    const s = (a.summary ?? {}) as Record<string, unknown>; const args = (s.arguments ?? {}) as Record<string, unknown>;
    return a.status === 'approved' && s.toolName === 'desktop_act' && s.scopeIdentity === input.scopeIdentity && s.policyDecision !== 'auto_authorize'
      && String((a.presentation as { cardText?: unknown } | null | undefined)?.cardText ?? '').includes(WINDOW_LINE) && same(args.window) === same(input.arguments.window);
  });
  return ok?.id ?? null;
}
