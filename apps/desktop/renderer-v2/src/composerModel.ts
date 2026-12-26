/**
 * What the v2 composer shows for the two choices the person makes before a
 * message: which model answers, and the conversation's permission mode
 * (Ask / Auto / Plan only). Pure functions over the host snapshot, so the
 * Chat component and the tests share one decision. Core stores and enforces
 * both choices; this only presents them (same rules as the Classic composer,
 * apps/desktop/renderer/renderer.js renderModels / renderPermission).
 */

/** The host's value for "let Core pick the local model per request" (apps/desktop/src/host/desktopSession.ts AUTO_MODEL). */
export const AUTO_MODEL = '__auto__';

export type PermissionMode = 'ask' | 'auto' | 'plan';

export interface PermissionAuthorization { id: string; categories: string[]; workspaceRoot: string | null; expiresAt: string; pinnedScripts?: string[] }
export interface PermissionState {
  conversationId: string | null;
  mode: PermissionMode;
  authorizations: PermissionAuthorization[];
  /** Category id -> plain description, from Core (core/domain/permissionModes.ts AUTHORIZATION_CATEGORIES). */
  categories: Record<string, string>;
  /** Build 247: remembered folder reads (every chat). */
  folderGrants?: Array<{ id: string; folder: string; expiresAt: string }>;
  /** Build 262: folders set to Auto, and read-only "Search this PC" (every chat, until turned off). */
  autoFolders?: Array<{ id: string; folder: string }>;
  readPc?: boolean;
  /** Full Access is on (every chat, until turned off). */
  fullAccess?: boolean;
  pending: boolean;
  pendingWorkspaceRoot?: string | null;
  activeTurnMode?: PermissionMode | null;
}

interface CloudProvider { id: string; displayName?: string; enabled?: boolean; configured?: boolean; privacyWarning?: string | null }
interface CloudListing { ok?: boolean; checkedAt?: string; error?: string; errorClass?: string; pool?: Array<{ id: string; displayName?: string; vision?: boolean | 'unknown'; tools?: boolean | 'unknown' }> }
/** Core's PANDESH_MEASURED_ROUTING, read from /v1/core/info (Build 242). Absent on older Cores = 'off'. */
export type AutoRoutingMode = 'off' | 'shadow' | 'on';

export interface ModelSnapshot {
  model: string | null;
  modelIsAuto: boolean;
  /** What Auto does on this Core: only 'on' means the measured choice runs (owner decision D2, 2026-12-01). */
  autoRouting?: AutoRoutingMode;
  installedModels?: string[];
  /** Build 249: Core's verdict on every model of every configured local engine. When present, the menu is built from it. */
  modelChoices?: {
    auto: { selectable: boolean; reason?: string };
    engines: Array<{ id: string; label: string; reachable: boolean; modelCount: number }>;
    choices: Array<{ ref: string; engine: string; model: string; selectable: boolean; reason?: string; note?: string; loaded?: boolean; advanced?: true }>;
  } | null;
  /** The model being verified/loaded for a switch right now (Core's selection service). */
  modelLoading?: string | null;
  running?: boolean;
  cloud?: { selectedModel?: string | null; providers?: CloudProvider[]; listings?: Record<string, CloudListing>; [k: string]: unknown } | null;
}

export interface ModelOption {
  value: string;
  label: string;
  group: 'auto' | 'local' | 'cloud';
  disabled?: boolean;
  /** Build 249: why it cannot be picked, or what to expect (shown as the option's tooltip). */
  hint?: string;
  /** Build 249: the local engine's name, for one menu group per engine. */
  engineLabel?: string;
}

export const PERMISSION_LABELS: Record<PermissionMode, string> = { ask: 'Ask permission', auto: 'Auto (governed)', plan: 'Plan only' };

/** The expiry choices the desktop offers; Core caps any grant at 24 hours (MAX_AUTHORIZATION_MINUTES). */
export const EXPIRY_CHOICES: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 60, label: '1 hour' },
  { minutes: 480, label: '8 hours' },
  { minutes: 1440, label: '24 hours' },
];

/** Same note as the Classic grant form: what Auto never covers (core/domain/permissionModes.ts alwaysEscalateReason). */
export const STILL_ASKS_NOTE = 'Still asks you: outbound email and messages, purchases, payments, contracts, file edits, installs, git push, anything destructive and anything outside what you tick here.';

/** Categories Core binds to the selected workspace folder; without a folder they cannot be granted. */
export const WORKSPACE_PERMISSION_CATEGORIES: ReadonlySet<string> = new Set(['workspace_read_commands', 'workspace_validation', 'workspace_git_commit', 'workspace_inspect_page']);

/** A model value of the form `<provider>::<model>` is a cloud model; everything else runs on this PC. */
export function isCloudValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.indexOf('::') > 0;
}

/**
 * The model menu: Auto first, then the installed local models, then every verified-free model of the cloud providers
 * the person switched on and gave a key. The selected value is always one of the options, so the menu never shows a
 * model that is not chosen. Picking a cloud model is confirmed first (ComposerControls): the whole chat then runs there.
 */
/**
 * The Auto entry's name. "Auto (measured)" only when Core actually routes by measurement ('on'). In 'shadow' the static
 * choice still runs, so the label must not claim measurement. Only the label changes: a stored explicit pick stays
 * selected (modelMenu below never moves `selected` off it), and fresh or unset state already lands on Auto in the host.
 */
export function autoModelOptionLabel(mode: AutoRoutingMode | undefined): string {
  return mode === 'on' ? 'Auto (measured)' : 'Auto (recommended)';
}

export function modelMenu(s: ModelSnapshot | null): { options: ModelOption[]; selected: string } {
  const choices = s?.modelChoices ?? null;
  const autoOff = choices && !choices.auto.selectable ? choices.auto.reason ?? 'Core cannot choose a model right now' : null;
  const options: ModelOption[] = [{ value: AUTO_MODEL, label: autoOff ? `${autoModelOptionLabel(s?.autoRouting)} — unavailable` : autoModelOptionLabel(s?.autoRouting), group: 'auto', ...(autoOff ? { disabled: true, hint: autoOff } : {}) }];
  // Build 249: with Core's choices, every model on every configured local engine, each with Core's own verdict, so the
  // menu never offers a model Core would refuse. Without them (older Core), the Ollama list as before.
  const installed = choices ? choices.choices.map((c) => c.ref) : (s?.installedModels ?? []);
  if (choices) {
    const engineLabel = new Map(choices.engines.map((e) => [e.id, e.label]));
    // "Qwen4 35B", not "strata-qwen4-35b-a3b-iq3xxs". Two that would read the same keep the technical name; the tooltip has it always.
    const shorts = choices.choices.map((c) => shortModelName(c.model));
    const nameOf = (c: { model: string }): string => { const short = shortModelName(c.model); return shorts.filter((x) => x === short).length > 1 ? `${short} (${c.model.split('/').pop()})` : short; };
    for (const c of choices.choices) {
      // A note is an estimate (fit at Pandesh's context size): a tooltip, never a label that may be wrong.
      const state = s?.modelLoading === c.ref ? ' · loading…' : c.loaded ? ' · loaded' : '';
      const label = c.selectable ? `${nameOf(c)}${state}` : `${nameOf(c)} — ${shortReason(c.reason)}`;
      // Build 250: modified (uncensored) variants sit in their own clearly marked group, picked by hand only.
      const group = engineLabel.get(c.engine) ?? c.engine;
      options.push({ value: c.ref, label, group: 'local', engineLabel: c.advanced ? `${group} · advanced (manual pick only, never Auto)` : group, ...(c.selectable ? { hint: c.note ? `${c.model} · ${c.note}` : c.model } : { disabled: true, hint: c.reason ? `${c.model}: ${c.reason}` : c.model }) });
    }
    // Build 250 (production 2026-12-02: "No local models found on any engine" while the engines were restarting): an engine
    // that offers nothing says why, in its own group: not running is not the same as running with no models installed.
    for (const e of choices.engines) {
      if (e.reachable && e.modelCount > 0) continue;
      options.push(e.reachable
        ? { value: '', label: 'No models installed', group: 'local', engineLabel: e.label, disabled: true, hint: `${e.label} is running but has no models installed` }
        : { value: '', label: 'Not running', group: 'local', engineLabel: e.label, disabled: true, hint: `${e.label} is not answering on this PC: start it, then the menu refreshes` });
    }
  } else {
    // Without Core's verdicts, the one rule a name alone decides (Core's isEmbedding uses the same pattern): an embedding
    // model cannot chat, so it is shown but never offered.
    for (const name of installed) options.push(/embed|rerank/i.test(name)
      ? { value: name, label: `${name} — embedding only, cannot chat`, group: 'local', disabled: true, hint: 'An embedding model turns text into vectors and cannot chat' }
      : { value: name, label: name, group: 'local' });
  }
  const cloud = s?.cloud ?? null;
  const selectedCloud = cloud?.selectedModel ?? null;
  if (installed.length === 0 && !(choices && choices.engines.length)) options.push({ value: '', label: choices ? 'No local engine is configured' : 'No local Ollama models found', group: 'local', disabled: true });
  for (const c of cloudChoices(s)) options.push({ value: c.value, label: `${c.label} · ${c.providerName}`, group: 'cloud' });
  if (selectedCloud && !options.some((o) => o.value === selectedCloud)) {
    // A stored pick whose list has not been checked yet (or that left the free list) is still shown as the selection.
    const at = selectedCloud.indexOf('::');
    const providerId = at > 0 ? selectedCloud.slice(0, at) : 'cloud';
    const provider = (cloud?.providers ?? []).find((p) => p.id === providerId);
    // Build 249: shown as the selection, never offered: sending it is refused until it is on the checked free list again.
    options.push({ value: selectedCloud, label: `${selectedCloud.slice(at + 2)} · ${provider?.displayName ?? providerId} (not on the checked free list)`, group: 'cloud', disabled: true, hint: 'Not on the checked free list: pick another model' });
  }
  let selected = selectedCloud ?? (s?.modelIsAuto ? AUTO_MODEL : (s?.model ?? ''));
  if (!selected) {
    if (!options.some((o) => o.value === '')) options.unshift({ value: '', label: 'Choose a model', group: 'local', disabled: true });
  } else if (!options.some((o) => o.value === selected)) {
    // Ollama resolves "gemma4" to "gemma4:latest"; show the tag it resolves to.
    const tagged = installed.find((name) => name.startsWith(`${selected}:`));
    if (tagged) selected = tagged;
    // A configured model Ollama no longer lists is shown as such, never silently replaced by another entry.
    // A model on another local engine (`engine#model`) is judged only by Core's list; without it (Core down or too old to answer) Pandesh has not checked it.
    else if (!choices && selected.includes('#')) options.splice(1, 0, { value: selected, label: `${selected} (not checked)`, group: 'local', hint: 'Pandesh could not ask Core which models are available right now, so this model is shown as chosen, not checked' });
    else options.splice(1, 0, { value: selected, label: `${selected} (not installed)`, group: 'local', disabled: true, hint: 'Not installed on this PC: pick another model' });
  }
  return { options, selected };
}

/** The first clause of Core's reason, for a menu label (the full reason is the tooltip). */
function shortReason(reason: string | undefined): string {
  if (!reason) return 'cannot be used';
  if (/embedding model/i.test(reason)) return 'embedding only, cannot chat';
  if (/configuration entry with no capabilities/i.test(reason)) return 'not runnable on this engine';
  if (/not answering/i.test(reason)) return 'engine not running';
  if (/not installed|not available/i.test(reason)) return 'not installed';
  return reason.length > 40 ? `${reason.slice(0, 39)}…` : reason;
}

export interface CloudChoice { value: string; label: string; providerName: string; vision: boolean | 'unknown'; tools: boolean | 'unknown' }

/**
 * The verified-free cloud models the person may choose in Settings: only providers that are enabled and have a key,
 * and only models in the pool Core verified free. The value is `<provider>::<model>`, which selectModel routes to the
 * host's cloud selection (the whole chat then runs on that model; Core's data boundary still applies).
 */
export function cloudChoices(s: ModelSnapshot | null): CloudChoice[] {
  const cloud = s?.cloud ?? null;
  const out: CloudChoice[] = [];
  for (const p of cloud?.providers ?? []) {
    if (!p.enabled || !p.configured) continue;
    for (const m of cloud?.listings?.[p.id]?.pool ?? []) {
      out.push({ value: `${p.id}::${m.id}`, label: m.displayName || m.id, providerName: p.displayName ?? p.id, vision: m.vision ?? 'unknown', tools: m.tools ?? 'unknown' });
    }
  }
  return out;
}

export type CloudProviderState = 'ready' | 'no_key' | 'off' | 'not_checked' | 'failed' | 'none_free';
export interface CloudProviderAvailability { id: string; name: string; state: CloudProviderState; text: string; models: number; checkedAt: string | null; privacyWarning: string | null }

/**
 * One line per cloud provider that has a key or is switched on: can it be used right now, and why not. Read from
 * the same snapshot as the menu, so the two never disagree. Never a key, only whether one is stored.
 */
export function cloudAvailability(s: ModelSnapshot | null, now: number = Date.now()): CloudProviderAvailability[] {
  const cloud = s?.cloud ?? null;
  const out: CloudProviderAvailability[] = [];
  for (const p of cloud?.providers ?? []) {
    if (!p.enabled && !p.configured) continue;
    const listing = cloud?.listings?.[p.id];
    const models = listing?.ok === false ? 0 : (listing?.pool ?? []).length;
    const checkedAt = listing?.checkedAt ?? null;
    let state: CloudProviderState;
    let text: string;
    if (!p.configured) { state = 'no_key'; text = 'Switched on, but no key is stored'; }
    else if (!p.enabled) { state = 'off'; text = 'Key stored, switched off'; }
    else if (!listing) { state = 'not_checked'; text = 'Free models not checked yet'; }
    else if (listing.ok === false) { state = 'failed'; text = `Could not read its model list (${listing.errorClass || listing.error || 'unknown error'})`; }
    else if (models === 0) { state = 'none_free'; text = 'No verified free model right now'; }
    else { state = 'ready'; text = `${models} free model${models === 1 ? '' : 's'}, checked ${agoWords(checkedAt, now)}`; }
    out.push({ id: p.id, name: p.displayName ?? p.id, state, text, models, checkedAt, privacyWarning: p.privacyWarning ?? null });
  }
  return out;
}

export function agoWords(iso: string | null | undefined, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return 'at an unknown time';
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 2) return 'just now';
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** What the person is told, and must confirm, before a chat is moved to a cloud model. */
export function cloudConfirmation(s: ModelSnapshot | null, value: string): { title: string; lines: string[] } {
  const at = value.indexOf('::');
  const providerId = value.slice(0, at);
  const provider = (s?.cloud?.providers ?? []).find((p) => p.id === providerId);
  const name = provider?.displayName ?? providerId;
  const lines = [
    `Your messages in this chat, and Pandesh's own instructions, are sent to ${name} over the internet.`,
    'Your files, pictures, email, calendar and memory are not sent: Core refuses a cloud send that carries them, and earlier local turns stay on this PC.',
    'Only models Core verified as free are offered. Nothing is paid for, and Pandesh does not move to another cloud model on its own.',
    'Choose Auto or a local model at any time to go back to this PC.',
  ];
  if (provider?.privacyWarning) lines.splice(1, 0, provider.privacyWarning);
  return { title: `Run this chat on ${value.slice(at + 2)} at ${name}?`, lines };
}

/** What the route line says about the model: "Auto" is a choice, not a missing one. */
/**
 * The local engine that serves the chosen model, as a person reads it (directive P3: never a hardcoded "Ollama").
 * A ref `<engine>#<model>` names its engine; a bare ref is an Ollama model (Core's convention). Auto with no model yet,
 * or no model, gives "a local engine".
 */
export function localEngineName(s: ModelSnapshot | null): string {
  const ref = s?.model ?? '';
  if (!ref) return 'a local engine';
  const choice = s?.modelChoices?.choices.find((c) => c.ref === ref);
  const hash = ref.indexOf('#');
  const engineId = choice?.engine ?? (hash > 0 ? ref.slice(0, hash) : 'ollama');
  const listed = s?.modelChoices?.engines.find((e) => e.id === engineId)?.label;
  if (listed) return listed;
  return engineId === 'ollama' ? 'Ollama' : engineId;
}

/**
 * A model's name as people say it: "llama-swap#strata-qwen4-35b-a3b-iq3xxs" -> "Qwen4 35B". The full name stays in the tooltip and in Settings.
 * A name this does not understand is shown as it is.
 */
export function shortModelName(ref: string): string {
  const name = ref.split('#').pop()!.split('/').pop()!.replace(/^(?:strata|llamacpp(?:-gpu)?|localai|ninfer|tqllm|ollama)-/i, '');
  const size = /(?:^|[-:_])(\d+(?:\.\d+)?)b(?=$|[-:_])/i.exec(name);
  if (!size) return name.length > 28 ? `${name.slice(0, 27)}…` : name;
  const family = name.slice(0, size.index).split(':')[0].replace(/[-_]+/g, ' ').trim();
  return `${family.replace(/\b[a-z]/g, (c) => c.toUpperCase())} ${size[1]}B`.trim();
}

export function modelLabel(s: ModelSnapshot | null): string {
  if (!s) return 'model not chosen';
  if (s.modelIsAuto) {
    const measured = s.autoRouting === 'on';
    return s.model ? `${s.model} (${measured ? 'auto, measured' : 'auto'})` : measured ? 'Auto (measured) — picks a model per message from measurements' : 'Auto — picks a model per message';
  }
  return s.model ?? 'model not chosen';
}

export interface GrantRow { id: string; text: string; disabled: boolean }

/** The categories the person can tick for Auto; workspace ones need a selected folder. */
export function grantRows(p: PermissionState | null | undefined, hasFolder: boolean): GrantRow[] {
  return Object.entries(p?.categories ?? {}).map(([id, text]) => {
    const disabled = WORKSPACE_PERMISSION_CATEGORIES.has(id) && !hasFolder;
    return { id, text: disabled ? `${text} (select a workspace folder first)` : text, disabled };
  });
}

/** Returns the reason a grant cannot be sent, or null when it may be. */
/** Same rule as Core's DESKTOP_TEST_WINDOW_TITLE (core/domain/permissionModes.ts). */
export const TEST_WINDOW_TITLE = /^PandeshTest[A-Za-z0-9 .-]{0,29}$/;
export const TEST_WINDOW_CATEGORY = 'desktop_test_window';

export function grantProblem(categories: string[], expiresInMinutes: number, windowTitle = ''): string | null {
  if (categories.length === 0) return 'Tick at least one thing Auto may do, or choose Ask.';
  if (!EXPIRY_CHOICES.some((c) => c.minutes === expiresInMinutes)) return 'Choose how long Auto lasts: 1, 8 or 24 hours.';
  if (categories.includes(TEST_WINDOW_CATEGORY) && !TEST_WINDOW_TITLE.test(windowTitle.trim())) {
    return 'Name the test window: its title must start with PandeshTest (letters, digits, space, dot, dash; at most 40 characters), for example "PandeshTest Notepad". Or untick window control.';
  }
  return null;
}

export function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The chip on the composer: the mode in force, and for Auto the time its last grant ends. */
export function permissionChip(p: PermissionState | null | undefined): { mode: PermissionMode; label: string } {
  const mode = p?.mode ?? 'ask';
  if (mode !== 'auto') return { mode, label: mode === 'plan' ? 'Plan only' : 'Ask' };
  const last = (p?.authorizations ?? []).filter((a) => Number.isFinite(Date.parse(a.expiresAt)))
    .sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0];
  if (!last) return { mode, label: p?.pending ? 'Auto · from next message' : 'Auto · nothing granted' };
  return { mode, label: `Auto · until ${shortTime(last.expiresAt)}` };
}

export interface StatusLine { text: string; revokeId?: string; items?: string[]; /** Shown with the items, behind Details. */ detail?: string }

/** What is in force right now, in plain sentences, with a Revoke handle for each active grant. */
export function permissionStatus(p: PermissionState | null | undefined): StatusLine[] {
  if (!p) return [];
  const lines: StatusLine[] = [];
  if (p.activeTurnMode && p.activeTurnMode !== p.mode) {
    lines.push({ text: `The running task keeps ${PERMISSION_LABELS[p.activeTurnMode]}, fixed when it started; your change applies to the next message.` });
  } else if (p.activeTurnMode && p.activeTurnMode !== 'ask') {
    // A task running in the default Ask mode needs no line: the panel would otherwise appear on every message.
    lines.push({ text: `This task runs in ${PERMISSION_LABELS[p.activeTurnMode]} mode.` });
  }
  if (p.mode === 'plan') lines.push({ text: 'Plan only: Pandesh researches and plans. Nothing is created, changed, sent or run.' });
  if (p.mode === 'auto') {
    if (p.authorizations.length === 0 && !p.pending) lines.push({ text: 'Auto has no active authorization, so everything still asks you.' });
    // Build 307 (owner 2026-12-08: "the auto options are so complex"): one short line per grant; what it covers, the full
    // folder path and the pinned scripts are behind Details.
    for (const a of p.authorizations) {
      const folderName = a.workspaceRoot ? a.workspaceRoot.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || a.workspaceRoot : '';
      const n = a.categories.length;
      const scripts = a.pinnedScripts?.length ? [`Pinned npm scripts: ${a.pinnedScripts.join(', ')}`] : [];
      lines.push({
        text: `Auto${folderName ? ` in ${folderName}` : ''} until ${shortTime(a.expiresAt)}: ${n} kind${n === 1 ? '' : 's'} of action without asking`,
        revokeId: a.id,
        items: [...a.categories.map((c) => p.categories?.[c] || c), ...scripts],
        detail: `${a.workspaceRoot ? `Folder: ${a.workspaceRoot}. ` : ''}Everything else still asks you.`,
      });
    }
  }
  if (p.pending) {
    lines.push({ text: p.mode === 'auto'
      ? `${PERMISSION_LABELS.auto} applies from your next message, for ${p.pendingWorkspaceRoot || 'no workspace folder'} only.`
      : `${PERMISSION_LABELS[p.mode]} applies from your next message.` });
  }
  return lines;
}

/** The notice shown when a chat's messages could not be loaded (Core still starting, or restarting). */
export const LOAD_FAILURE = 'Could not load this chat: ';

/** True for that notice only, so a successful load can retire it without touching any other notice. */
export function isLoadFailure(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.startsWith(LOAD_FAILURE);
}

/** Build 249: the local options grouped by engine, Ollama first, in menu order. */
export function localEngineGroups(options: ModelOption[]): Array<[string, ModelOption[]]> {
  const groups = new Map<string, ModelOption[]>();
  for (const o of options) {
    if (o.group !== 'local') continue;
    const key = o.engineLabel ?? 'Ollama';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(o);
  }
  // Ollama first, then the other engines, and every advanced (manual-only) group last.
  const rank = (g: string) => (g.includes('· advanced') ? 2 : g === 'Ollama' ? 0 : 1);
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b));
}

/**
 * The command palette's "Model" group: one entry per model the menu offers (Auto, each selectable model with its engine and
 * loaded/loading mark), then "Switch back" and "Model status". A pick runs the same selection service as the menu, voice and
 * tray; switch back and status are the spoken commands, so the palette and voice say the same thing.
 */
export interface ModelPaletteEntry { group: 'MODEL'; label: string; words: string; action: { kind: 'select'; value: string } | { kind: 'say'; text: string } }

export function modelPaletteEntries(s: ModelSnapshot | null): ModelPaletteEntry[] {
  if (!s) return [];
  const { options, selected } = modelMenu(s);
  const out: ModelPaletteEntry[] = [];
  for (const o of options) {
    if (o.group === 'cloud' || o.disabled || !o.value) continue;
    const engine = o.group === 'auto' ? '' : ` · ${o.engineLabel ?? 'local'}`;
    out.push({ group: 'MODEL', label: `Model: ${o.label}${engine}${o.value === selected ? ' (current)' : ''}`, words: `switch use brain ${o.value}`, action: { kind: 'select', value: o.value } });
  }
  out.push({ group: 'MODEL', label: 'Model: switch back to the previous model', words: 'previous undo restore last', action: { kind: 'say', text: 'switch back to the previous model' } });
  out.push({ group: 'MODEL', label: 'Model: status (which model, memory)', words: 'which what using loaded gpu memory ram', action: { kind: 'say', text: 'model status' } });
  return out;
}
