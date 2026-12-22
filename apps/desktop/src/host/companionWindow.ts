/**
 * The desktop panda (#21 as a floating companion): one transparent, always-on-top window beside the owner's work.
 *
 * - The window is only as big as the panda, plus the chat panel while it is open (host/companionLayout.ts).
 * - Clicks on the transparent space pass through to the desktop: the window ignores the mouse, and its page asks the
 *   host to take the mouse only while the pointer is over the panda itself or over the open panel.
 * - Dragging the panda moves the window; dropping pins it there (companion.json, kept across restarts).
 * - Life on the whole desktop (on by default, host/companionLife.ts): while Pandesh is not busy he walks, runs, climbs or
 *   flies anywhere on his display and does one activity after another from every clip of his model. Off: the older short walks
 *   beside the pin (off by default) and back.
 * - It is a window of the same app: the same preload, its own entry document, and every IPC call passes the same sender
 *   check (main.ts registers it per window).
 */
import { BrowserWindow, Menu, screen } from 'electron';
import { clampPin, companionLayout, defaultPin, pandaSizeScale, roamTarget, workAreaFor, type CompanionLayout, type PandaSize, type Point } from './companionLayout';
import { GAIT_PX_PER_S, LIFE_RECENT, planLife, wayPoint, type Gait, type LifeStep } from './companionLife';
import { readCompanionSettings, writeCompanionSettings, type CompanionSettings } from './companionStore';
import { focusReason, IDLE_FOCUS_STATE, type FocusState } from './companionFocus';

export interface CompanionView {
  shown: boolean;
  open: boolean;
  roam: boolean;
  /** He lives on the whole desktop (companionLife.ts). */
  life: boolean;
  /** How he moves while walking is true. */
  gait: Gait;
  /** The activity he is doing now (plays while Pandesh is idle); a new nonce for each. */
  act?: { clip: string; nonce: number };
  layout: CompanionLayout | null;
  walking: boolean;
  /** -1 walking left, 1 walking right, 0 standing. */
  direction: -1 | 0 | 1;
  /** The owner muted the panda's spoken reactions. */
  muted: boolean;
  /** The "needs you" chime is on: the page sounds a soft chime when he lands on 'waiting' (roadmap R4). */
  chime: boolean;
  /** Panda size preset (roadmap R8): scales the panda box; the window follows. Unset = normal. */
  size?: 'small' | 'normal' | 'large';
  /** Spoken reactions to taps (roadmap R8): off when the owner turns it off; on by default. Separate from full mute. */
  tapVoice?: boolean;
  /** A one-off gesture the host asks for (the Magic Wand: wand_start = press began, wand = capsule opened (cast), wand_fail = nothing captured or it failed); the page plays it once per new nonce. */
  cue?: { name: CompanionCueName; nonce: number };
  /** A short line for the owner, shown for a few seconds; shown once per new nonce. */
  notice?: { text: string; nonce: number };
  /** Focus / "do not disturb" (roadmap R12): the owner turned it on; the page may show it somewhere subtle. */
  focusDnd?: boolean;
  /** Focus/DND (roadmap R12): true while a focus reason (idle past threshold, fullscreen app) is suppressing spontaneous attention. */
  focusActive?: boolean;
  /** Bonus: the one-time drag-and-tap hint was dismissed; the page hides it once true. */
  hintDismissed?: boolean;
}

/** The gestures the host may ask the panda for. The page maps each to a clip of its own model. */
export type CompanionCueName = 'wand_start' | 'wand' | 'wand_fail';

export interface CompanionDeps {
  dataDir: string;
  preloadPath: string;
  entryFile: string;
  sandbox: boolean;
  log: (line: string) => void;
  /** Whether a companion model is in the avatar folder (no model: nothing is shown). */
  hasModel: () => Promise<boolean>;
  openMain: () => void;
  /** The right-click menu's "Wand" item: capture what the owner has selected. */
  onWand?: () => void;
  /** The companion was shown or hidden (the tray mirrors it). */
  onShownChange?: (shown: boolean) => void;
  /** Sends the view to the companion page. */
  send: (view: CompanionView) => void;
  /** The companion page went away (closed, reloaded, crashed): its reported voice state no longer holds. */
  onPageGone?: () => void;
}

const WALK_TICK_MS = 33;

export class DesktopCompanion {
  private win: BrowserWindow | undefined;
  private settings: CompanionSettings;
  /** Focus/DND (roadmap R12): the host focus monitor's latest sample (main.ts); null-safe default = nothing suppressed. */
  private focusState: FocusState = { ...IDLE_FOCUS_STATE };
  private open = false;
  private pin: Point | null = null;
  /** Where the panda box is now (differs from the pin during a walk). */
  private at: Point | null = null;
  private walkTimer: NodeJS.Timeout | null = null;
  private roamTimer: NodeJS.Timeout | null = null;
  private direction: -1 | 0 | 1 = 0;
  private gait: Gait = 'walk';
  private lifeSteps: LifeStep[] = [];
  private lifeTimer: NodeJS.Timeout | null = null;
  private recent: string[] = [];
  private act: CompanionView['act'];
  private busy = false;
  private cueState: CompanionView['cue'];
  private noticeState: CompanionView['notice'];
  private nonce = 0;

  constructor(private readonly deps: CompanionDeps) {
    this.settings = readCompanionSettings(deps.dataDir);
  }

  window(): BrowserWindow | undefined { return this.win && !this.win.isDestroyed() ? this.win : undefined; }
  isShown(): boolean { return Boolean(this.window()?.isVisible()); }

  /** At start: shown unless the owner hid it, and only when a companion model exists. */
  async start(): Promise<void> {
    if (this.settings.shown === false) return;
    if (!(await this.deps.hasModel())) { this.deps.log('desktop panda: no companion model in the avatar folder; not shown'); return; }
    await this.show(false);
  }

  async show(persist = true): Promise<void> {
    if (persist) this.settings = writeCompanionSettings(this.deps.dataDir, { shown: true });
    const existing = this.window();
    if (existing) {
      existing.showInactive(); this.keepOnTop(existing); this.apply();
      this.deps.onShownChange?.(true); this.push();
      this.scheduleRoam(); // shown again: roaming resumes if it is on
      return;
    }
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    this.pin = clampPin(this.settings.pin ?? defaultPin(screen.getPrimaryDisplay().workArea), areas, pandaSizeScale(this.settings.size));
    this.at = { ...this.pin };
    const layout = this.layout();
    const win = new BrowserWindow({
      ...layout.window,
      transparent: true, frame: false, hasShadow: false, thickFrame: false, resizable: false, maximizable: false, minimizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false, backgroundColor: '#00000000',
      title: 'Pandesh',
      webPreferences: {
        preload: this.deps.preloadPath, nodeIntegration: false, contextIsolation: true, sandbox: this.deps.sandbox,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false,
        // Rendering pauses on its own when hidden; while visible the page caps its own frame rate.
        backgroundThrottling: true,
      },
    });
    this.win = win;
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('closed', () => { this.win = undefined; this.stopWalk(); this.clearRoam(); this.deps.onPageGone?.(); });
    win.webContents.on('did-start-loading', () => this.deps.onPageGone?.());
    win.webContents.on('render-process-gone', () => this.deps.onPageGone?.());
    win.once('ready-to-show', () => { win.showInactive(); this.keepOnTop(win); this.deps.onShownChange?.(true); this.push(); this.scheduleRoam(); });
    await win.loadFile(this.deps.entryFile);
  }

  /**
   * Hidden: no walk, no roaming, the panel closed (its chat unmounts, which stops any microphone it had open), focus
   * given back, the window shrunk to the panda again. The page is told first, so nothing in it keeps listening or talking.
   */
  hide(persist = true): void {
    if (persist) this.settings = writeCompanionSettings(this.deps.dataDir, { shown: false });
    this.stopWalk(); this.clearRoam();
    const win = this.window();
    if (win) {
      this.open = false;
      win.setFocusable(false);
      this.apply();
      win.blur();
      win.hide();
      this.push();
    }
    this.deps.onShownChange?.(false);
  }

  destroy(): void {
    this.stopWalk(); this.clearRoam();
    const win = this.window();
    if (win) { win.removeAllListeners(); win.destroy(); }
    this.win = undefined;
  }

  view(): CompanionView {
    return { shown: this.isShown(), open: this.open, roam: Boolean(this.settings.roam), life: this.lifeOn(), gait: this.gait, ...(this.act ? { act: this.act } : {}), layout: this.window() ? this.layout() : null, walking: this.walkTimer !== null, direction: this.direction, muted: Boolean(this.settings.muted),
      chime: Boolean(this.settings.chime) && !this.focusActive(), size: this.settings.size ?? 'normal', tapVoice: this.settings.tapVoice !== false, focusDnd: Boolean(this.settings.focusDnd), focusActive: this.focusActive(), hintDismissed: Boolean(this.settings.hintDismissed), ...(this.cueState ? { cue: this.cueState } : {}), ...(this.noticeState ? { notice: this.noticeState } : {}) };
  }

  /** Focus/DND (roadmap R12): true while spontaneous attention is suppressed (idle past threshold, or a fullscreen app). */
  focusActive(): boolean {
    return focusReason(this.settings, this.focusState) !== null;
  }

  /** Focus/DND (roadmap R12): the settings subset the host focus monitor reads on every sample. */
  focusSettings(): { focusDnd?: boolean; focusIdleMinutes?: number; focusFullscreen?: boolean } {
    return {
      focusDnd: this.settings.focusDnd,
      focusIdleMinutes: this.settings.focusIdleMinutes,
      focusFullscreen: this.settings.focusFullscreen,
    };
  }

  /** Bonus: dismiss the one-time drag-and-tap hint. Persisted, so the panda never shows it again. */
  dismissHint(): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { hintDismissed: true });
    this.push();
  }

  /** Focus/DND (roadmap R12): the host focus monitor reports its latest sample here; every change pushes a fresh view. */
  setFocusState(state: FocusState): void {
    this.focusState = state;
    this.push();
  }

  /** Asks the panda for a one-off gesture. Nothing happens while he is hidden. Spontaneous gestures are skipped while focus/DND is active. */
  cue(name: CompanionCueName, opts?: { spontaneous?: boolean }): void {
    if (opts?.spontaneous && this.focusActive()) return;
    if (!this.window()?.isVisible()) return;
    this.cueState = { name, nonce: ++this.nonce };
    this.push();
  }

  /** Shows a short line beside the panda. Returns false (and shows nothing) while he is hidden. Spontaneous lines are skipped while focus/DND is active. */
  notice(text: string, opts?: { spontaneous?: boolean }): boolean {
    if (opts?.spontaneous && this.focusActive()) return false;
    if (!this.window()?.isVisible()) return false;
    this.noticeState = { text: String(text).slice(0, 120), nonce: ++this.nonce };
    this.push();
    return true;
  }

  setPanel(open: boolean): CompanionView {
    const win = this.window();
    if (!win) return this.view();
    if (open) this.stopWalk();
    this.open = open;
    // Typing in the panel needs focus; a closed panda never takes focus from the owner's app.
    win.setFocusable(open);
    // On Windows, changing focusability rebuilds the window style and drops "always on top" (seen in the scratch run:
    // the main window then drew over the panda). Set it again every time.
    this.keepOnTop(win);
    this.apply();
    if (open) win.focus(); else win.blur();
    this.scheduleRoam();
    return this.view();
  }

  setIgnoreMouse(ignore: boolean): void {
    this.window()?.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
  }

  /** The page reports pointer movement while the panda is held (screen px since the last report). */
  dragBy(dx: number, dy: number): void {
    const win = this.window();
    if (!win || !this.at || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.stopWalk(); this.clearRoam(); // held: no step of his life starts until he is dropped
    this.at = { x: Math.round(this.at.x + dx), y: Math.round(this.at.y + dy) };
    this.pin = { ...this.at };
    this.apply();
  }

  /** Dropped: the panda stays here (moved fully onto a display) and the spot is remembered. */
  drop(): CompanionView {
    if (!this.at) return this.view();
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    this.pin = clampPin(this.at, areas, pandaSizeScale(this.settings.size));
    this.at = { ...this.pin };
    this.settings = writeCompanionSettings(this.deps.dataDir, { pin: this.pin });
    this.apply();
    this.scheduleRoam();
    return this.view();
  }

  setLife(on: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { life: on });
    this.clearRoam();
    if (!on) this.walkHome(); else this.scheduleRoam();
    this.push();
  }

  setRoam(on: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { roam: on });
    if (!on) { this.clearRoam(); this.walkHome(); } else this.scheduleRoam();
    this.push();
  }

  /** Pandesh is busy (listening, thinking, working, …): a walk under way stops where it is, and no new one starts. */
  setBusy(busy: boolean): void {
    // Only a change counts: the page reports "not busy" again whenever he stops walking, which must not wipe the
    // activity planned for his arrival (seen in the scratch run: he only ever ran from spot to spot).
    if (Boolean(busy) === this.busy) return;
    this.busy = Boolean(busy);
    if (busy) { this.clearRoam(); this.stopWalk(); } else this.scheduleRoam();
  }

  setMuted(muted: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { muted });
    this.push();
  }

  setChime(chime: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { chime });
    this.push();
  }

  /** Focus/DND (roadmap R12): the owner turned "do not disturb" on or off. */
  setFocusDnd(on: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { focusDnd: on });
    this.push();
  }

  /** Focus/DND (roadmap R12): minutes without input before DND kicks in; 0 = idle detection never triggers. */
  setFocusIdleMinutes(minutes: number): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { focusIdleMinutes: minutes });
    this.push();
  }

  /** Focus/DND (roadmap R12): also suppress while the owner watches a fullscreen app. */
  setFocusFullscreen(on: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { focusFullscreen: on });
    this.push();
  }

  /** Panda size preset (roadmap R8): the panda box and the window grow or shrink with it. */
  setScale(size: PandaSize): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { size });
    this.apply();
    this.push();
  }

  /** Spoken reactions to taps (roadmap R8); separate from full mute. */
  setTapVoice(tapVoice: boolean): void {
    this.settings = writeCompanionSettings(this.deps.dataDir, { tapVoice });
    this.push();
  }

  popupMenu(): void {
    const win = this.window();
    if (!win) return;
    Menu.buildFromTemplate([
      { label: 'Open Pandesh', click: () => this.deps.openMain() },
      { label: this.open ? 'Tuck the chat away' : 'Open the chat', click: () => { this.setPanel(!this.open); } },
      { label: 'Live on the whole desktop', type: 'checkbox', checked: this.lifeOn(), click: (item) => this.setLife(item.checked) },
      { label: 'Short walks near the taskbar', type: 'checkbox', checked: Boolean(this.settings.roam), enabled: !this.lifeOn(), click: (item) => this.setRoam(item.checked) },
      {
        label: 'Size',
        submenu: ([['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']] as [PandaSize, string][]).map(([id, label]) => ({
          label,
          type: 'radio' as const,
          checked: (this.settings.size ?? 'normal') === id,
          click: () => this.setScale(id),
        })),
      },
      ...(this.deps.onWand ? [{ label: 'Wand: capture my selection (Alt+Shift+W)', click: () => this.deps.onWand?.() }] : []),
      { label: 'Mute his voice', type: 'checkbox', checked: Boolean(this.settings.muted), click: (item) => this.setMuted(item.checked) },
      { label: 'Soft chime when he needs you', type: 'checkbox', checked: Boolean(this.settings.chime), click: (item) => this.setChime(item.checked) },
      { label: 'Speak when tapped', type: 'checkbox', checked: this.settings.tapVoice !== false, click: (item) => this.setTapVoice(item.checked) },
      { label: 'Do not disturb (focus)', type: 'checkbox', checked: Boolean(this.settings.focusDnd), click: (item) => this.setFocusDnd(item.checked) },
      {
        label: 'Quiet when idle for',
        enabled: Boolean(this.settings.focusDnd),
        submenu: ([0, 5, 15, 60] as const).map((minutes) => ({
          label: minutes === 0 ? 'Never' : `${minutes} minutes`,
          type: 'radio' as const,
          checked: (this.settings.focusIdleMinutes ?? 0) === minutes,
          click: () => this.setFocusIdleMinutes(minutes),
        })),
      },
      { label: 'Quiet during fullscreen apps', type: 'checkbox', checked: Boolean(this.settings.focusFullscreen), enabled: Boolean(this.settings.focusDnd), click: (item) => this.setFocusFullscreen(item.checked) },
      { type: 'separator' },
      { label: 'Hide the desktop panda', click: () => this.hide(true) },
    ]).popup({ window: win });
  }

  // ------------------------------------------------------------------ internals

  /**
   * Always on top, for real. Measured in the scratch run: with Electron's default level ('floating') the window had no
   * WS_EX_TOPMOST, and the main window drew over the panda. On Windows Electron puts 'floating' (and four other levels)
   * just behind the taskbar window; when the taskbar is not itself topmost (a taskbar tool such as Quay), the panda lands
   * among the normal windows. 'pop-up-menu' is not one of those levels. The panda stays inside the work area, so it
   * never covers the taskbar. Off and on again, because Electron skips a level it believes is already set.
   */
  private keepOnTop(win: BrowserWindow): void {
    win.setAlwaysOnTop(false);
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.moveTop();
  }

  private layout(): CompanionLayout {
    const at = this.at ?? this.pin ?? defaultPin(screen.getPrimaryDisplay().workArea);
    const area = workAreaFor(at, screen.getAllDisplays().map((d) => d.workArea));
    return companionLayout(at, area, this.open, pandaSizeScale(this.settings.size));
  }

  private apply(): void {
    const win = this.window();
    if (!win) return;
    const l = this.layout();
    win.setBounds(l.window);
    this.push(l);
  }

  private push(layout?: CompanionLayout): void {
    const v = this.view();
    this.deps.send(layout ? { ...v, layout } : v);
  }

  private lifeOn(): boolean { return this.settings.life !== false; }

  /** Ends any pending roam or life step; the activity under way stops too (the page goes back to his state's clip). */
  private clearRoam(): void {
    if (this.roamTimer) { clearTimeout(this.roamTimer); this.roamTimer = null; }
    if (this.lifeTimer) { clearTimeout(this.lifeTimer); this.lifeTimer = null; }
    this.lifeSteps = [];
    if (this.act) { this.act = undefined; this.push(); }
  }

  /** The next step of his life; a new stretch is planned when the last one is done. */
  private lifeNext(): void {
    this.lifeTimer = null;
    if (!this.lifeOn() || this.open || this.busy || !this.window()?.isVisible() || !this.at) return;
    if (this.lifeSteps.length === 0) {
      const area = workAreaFor(this.at, screen.getAllDisplays().map((d) => d.workArea));
      this.lifeSteps = planLife(this.at, area, Math.random, this.recent);
    }
    const step = this.lifeSteps.shift()!;
    if (step.kind === 'go') {
      this.act = undefined;
      this.walkTo(step.to, step.gait, () => this.lifeNext());
      return;
    }
    this.recent = [...this.recent, step.clip].slice(-LIFE_RECENT);
    this.act = { clip: step.clip, nonce: ++this.nonce };
    this.push();
    this.lifeTimer = setTimeout(() => this.lifeNext(), step.ms);
  }

  private scheduleRoam(): void {
    this.clearRoam();
    if (this.open || this.busy || !this.window()?.isVisible()) return;
    if (this.lifeOn()) { this.lifeTimer = setTimeout(() => this.lifeNext(), 4000 + Math.random() * 4000); return; }
    if (!this.settings.roam) return;
    const wait = 20_000 + Math.random() * 20_000;
    this.roamTimer = setTimeout(() => {
      this.roamTimer = null;
      if (!this.pin || !this.at || this.open || this.busy) return;
      const area = workAreaFor(this.pin, screen.getAllDisplays().map((d) => d.workArea));
      this.walkTo(roamTarget(this.pin, this.at, area, Math.random, 220, pandaSizeScale(this.settings.size)), 'walk');
    }, wait);
  }

  private walkHome(): void { if (this.pin && this.at && Math.hypot(this.at.x - this.pin.x, this.at.y - this.pin.y) > 2) this.walkTo(this.pin, 'walk'); }

  /** Moves the window to `target` at the gait's pace; then `then` (default: the next roam). */
  private walkTo(target: Point, gait: Gait, then?: () => void): void {
    this.stopWalk();
    if (!this.at) return;
    const next = then ?? (() => this.scheduleRoam());
    const from = { ...this.at };
    const dx = target.x - from.x; const dy = target.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 2) { next(); return; }
    this.gait = gait;
    this.direction = Math.abs(dx) < 2 ? (this.direction || 1) : dx < 0 ? -1 : 1;
    const started = Date.now();
    const top = workAreaFor(from, screen.getAllDisplays().map((d) => d.workArea)).y;
    const duration = (dist / GAIT_PX_PER_S[gait]) * 1000;
    this.walkTimer = setInterval(() => {
      const t = Math.min(1, (Date.now() - started) / duration);
      this.at = wayPoint(from, target, t, gait, top);
      const win = this.window();
      if (!win) { this.stopWalk(); return; }
      const l = this.layout();
      win.setPosition(l.window.x, l.window.y);
      if (t >= 1) { this.stopWalk(); next(); }
    }, WALK_TICK_MS);
    this.push();
  }

  private stopWalk(): void {
    if (!this.walkTimer) return;
    clearInterval(this.walkTimer);
    this.walkTimer = null;
    this.direction = 0;
    this.push();
  }
}
