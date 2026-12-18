/**
 * Windows tray for Jarvis background operation (window hidden ≠ quit).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Menu, Tray, nativeImage, type NativeImage } from 'electron';
import { createAppIcon } from './appIcon';
import { trayModelItems, type TrayModelChoice } from './trayModelMenu';

export interface JarvisTrayHandlers {
  openJarvis: () => void;
  setWakeEnabled: (enabled: boolean) => void | Promise<void>;
  setWakeMuted: (muted: boolean) => void | Promise<void>;
  stopSpeaking: () => void;
  setOpenAtLogin: (enabled: boolean) => void;
  quitJarvis: () => void;
  openMobileUrl?: () => void;
  /** Stop-all (B-06): the owner's stop and resume, both through the one Core route. */
  stopEverything: () => void | Promise<void>;
  resumeEverything: () => void | Promise<void>;
  /** Operator keys from the menu: Stop the running PC operation; Pause or Resume it. */
  operatorStop?: () => void;
  operatorTogglePause?: () => void;
  /** The tray's Model submenu: one pick through the same selection service as voice and the menus. */
  selectModel?: (ref: string) => void | Promise<void>;
  /** Shows or hides the desktop panda. */
  setCompanionShown?: (shown: boolean) => void;
  /** Magic Wand from the menu: capture what is selected in the app that was in front. */
  wandCapture?: () => void;
  /** Phase 1/2 panels: Spells, Proofs, Watches (each one capsule). */
  openPanel?: (panel: 'spells' | 'proofs' | 'watches' | 'multiverse' | 'decisions' | 'observer') => void;
}

export interface JarvisTrayState {
  wakeEnabled: boolean;
  wakeMuted: boolean;
  speaking: boolean;
  openAtLogin: boolean;
  windowHidden: boolean;
  mobileServerStatus?: string;
  /** True while the owner has stopped everything (Core's persisted state). */
  stopped?: boolean;
  /** The operator is paused by the user (Ctrl+Alt+Space). */
  operatorPaused?: boolean;
  /** Set when a global operator key could not be registered; shown in the menu. */
  operatorHotkeyIssue?: string;
  /** The desktop panda is on screen. */
  companionShown?: boolean;
  /** Core's model list and the current pick ("auto" or a ref), for the Model submenu. */
  models?: { auto: boolean; choices: TrayModelChoice[]; current: string; loading?: string | null };
}

function trayIcon(): NativeImage {
  const candidates = [
    path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(process.cwd(), 'apps', 'desktop', 'assets', 'icon.ico'),
    path.join(process.resourcesPath || '', 'assets', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.ico'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        const img = nativeImage.createFromPath(c);
        if (!img.isEmpty()) return img;
      } catch {}
    }
  }
  return createAppIcon();
}

export class JarvisTrayController {
  private tray: Tray | null = null;
  private state: JarvisTrayState = {
    wakeEnabled: false,
    wakeMuted: false,
    speaking: false,
    openAtLogin: false,
    windowHidden: false,
  };

  constructor(
    private readonly handlers: JarvisTrayHandlers,
    private readonly log?: (message: string) => void,
  ) {}

  ensure(): Tray | null {
    if (this.tray && !this.tray.isDestroyed()) return this.tray;
    try {
      this.tray = new Tray(trayIcon());
      this.tray.setToolTip('Pandesh');
      this.tray.on('double-click', () => this.handlers.openJarvis());
      this.tray.on('click', () => this.handlers.openJarvis());
      this.rebuildMenu();
      this.log?.('system tray ready');
      return this.tray;
    } catch (err) {
      this.log?.(`system tray initialization failed: ${(err as Error).message}`);
      this.tray = null;
      return null;
    }
  }

  isAvailable(): boolean {
    return this.tray !== null && !this.tray.isDestroyed();
  }

  dispose(): void {
    try { this.tray?.destroy(); } catch { /* ignore */ }
    this.tray = null;
  }

  update(partial: Partial<JarvisTrayState>): void {
    this.state = { ...this.state, ...partial };
    if (this.tray && !this.tray.isDestroyed()) this.rebuildMenu();
  }

  private modelMenuItem(): Electron.MenuItemConstructorOptions {
    const m = this.state.models;
    const items = m ? trayModelItems(m) : [];
    if (!items.length || !this.handlers.selectModel) return { label: 'Model: no list yet', enabled: false };
    const current = items.find((i) => i.checked);
    return {
      label: current ? `Model: ${current.label}` : 'Model',
      submenu: items.map((i) => ({ label: i.label, type: i.type, checked: i.checked, enabled: i.enabled, click: () => { void this.handlers.selectModel?.(i.ref); } })),
    };
  }

  private rebuildMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    const s = this.state;
    const menu = Menu.buildFromTemplate([
      s.stopped
        ? { label: 'Stopped: nothing runs until you resume. Resume', click: () => { void this.handlers.resumeEverything(); } }
        : { label: 'Stop everything', click: () => { void this.handlers.stopEverything(); } },
      { label: 'Stop PC operation (Ctrl+Alt+Esc)', click: () => this.handlers.operatorStop?.() },
      { label: s.operatorPaused ? 'Resume PC operation (Ctrl+Alt+Space)' : 'Pause PC operation (Ctrl+Alt+Space)', click: () => this.handlers.operatorTogglePause?.() },
      ...(s.operatorHotkeyIssue ? [{ label: `Keys not active: ${s.operatorHotkeyIssue}`, enabled: false }] : []),
      this.modelMenuItem(),
      { type: 'separator' },
      {
        label: 'Open Pandesh',
        click: () => this.handlers.openJarvis(),
      },
      ...(this.handlers.setCompanionShown ? [{
        label: 'Desktop panda',
        type: 'checkbox' as const,
        checked: Boolean(s.companionShown),
        click: (item: { checked: boolean }) => this.handlers.setCompanionShown?.(item.checked),
      }] : []),
      ...(this.handlers.wandCapture ? [{ label: 'Wand: capture my selection (Alt+Shift+W)', click: () => this.handlers.wandCapture?.() }] : []),
      ...(this.handlers.openPanel ? [
        { label: 'Spells', click: () => this.handlers.openPanel?.('spells') },
        { label: 'Watches', click: () => this.handlers.openPanel?.('watches') },
        { label: 'Proofs', click: () => this.handlers.openPanel?.('proofs') },
        { label: 'Multiverse', click: () => this.handlers.openPanel?.('multiverse') },
        { label: 'Decisions', click: () => this.handlers.openPanel?.('decisions') },
        { label: 'What I see', click: () => this.handlers.openPanel?.('observer') },
      ] : []),
      {
        label: s.mobileServerStatus ? `Mobile Server: ${s.mobileServerStatus}` : 'Mobile Server status: Running (port 3030)',
        click: () => this.handlers.openMobileUrl?.(),
      },
      { type: 'separator' },
      {
        label: 'Wake listening',
        type: 'checkbox',
        checked: s.wakeEnabled,
        click: (item) => { void this.handlers.setWakeEnabled(item.checked); },
      },
      {
        label: 'Mute wake',
        type: 'checkbox',
        checked: s.wakeMuted,
        enabled: s.wakeEnabled,
        click: (item) => { void this.handlers.setWakeMuted(item.checked); },
      },
      {
        label: 'Stop speaking',
        enabled: s.speaking,
        click: () => this.handlers.stopSpeaking(),
      },
      { type: 'separator' },
      {
        label: 'Start Pandesh when I sign in',
        type: 'checkbox',
        checked: s.openAtLogin,
        click: (item) => this.handlers.setOpenAtLogin(item.checked),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => this.handlers.quitJarvis(),
      },
    ]);
    this.tray.setContextMenu(menu);
    const parts = ['Pandesh'];
    if (s.stopped) parts.push('STOPPED');
    if (s.windowHidden) parts.push('running in background');
    if (s.mobileServerStatus) parts.push(s.mobileServerStatus);
    this.tray.setToolTip(parts.join(' · '));
  }
}
