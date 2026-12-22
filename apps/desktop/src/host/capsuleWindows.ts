/**
 * Task Capsules: one floating, dark workspace window per chat conversation (the owner's "Living Task Capsule").
 *
 * - Expanded it is a normal resizable window holding the app's own Chat for one conversation; minimized it is a small
 *   always-on-top pill that shows the task's live state. Either way it is a window of the same app: the same preload,
 *   its own entry document (renderer/v2/capsule.html, `?capsule=<id>`), and every IPC call passes the same sender check.
 * - It is never a duplicate: opening a conversation that already has a capsule brings that window forward.
 * - It survives a restart (`capsules.json`). A window the person placed by hand comes back exactly there; the others are arranged
 *   (capsuleLayout.ts), and past MAX_OPEN_AT_START they come back as pills instead of a wall of windows.
 * - Close hides and forgets the window. It never touches the conversation or the task: Core keeps working.
 */
import { BrowserWindow, screen } from 'electron';
import { randomBytes } from 'node:crypto';
import type { SelectionRef } from '../../../../core/shared/selectionRef';
import { capacity, covers, freeSpot, tile } from './capsuleLayout';
import { workAreaFor, type Point, type Rect } from './companionLayout';
import { CAPSULE_APP_ID, CAPSULE_CONVERSATION_ID, CAPSULE_PANELS, MAX_CAPSULES, readCapsules, writeCapsules, type CapsuleMode, type CapsulePanel, type CapsuleRecord } from './capsuleStore';

export interface CapsuleView {
  id: string;
  conversationId: string | null;
  title: string;
  mode: CapsuleMode;
  /** Set when this capsule shows a personal app instead of a chat. */
  appId?: string;
  /** Set on a panel capsule (Spells, Proofs, Watches). */
  panel?: CapsulePanel;
  /** What the Magic Wand captured for this capsule, until it is sent (chips above the composer). */
  selection: SelectionRef[];
}

export interface CapsuleDeps {
  dataDir: string;
  preloadPath: string;
  entryFile: string;
  sandbox: boolean;
  log: (line: string) => void;
  /** Sends a capsule's view to its own page. */
  sendState: (win: BrowserWindow, view: CapsuleView) => void;
  /** The main window's rectangle while it is on screen: new windows stay clear of it when there is room. */
  mainBounds?: () => Rect | null;
  /** Whether windows may glide to their place (off: they jump). */
  glide?: () => boolean;
}

export const CAPSULE_DEFAULT_SIZE = { width: 560, height: 680 } as const;
export const CAPSULE_MIN_SIZE = { width: 420, height: 360 } as const;
export const PILL_SIZE = { width: 260, height: 52 } as const;
const PILL_MARGIN = 16;
const SAVE_DEBOUNCE_MS = 400;
export const MAX_OPEN_AT_START = 4;
const GLIDE_MS = 220;
const GLIDE_STEP_MS = 16;

export class CapsuleWindows {
  private readonly records = new Map<string, CapsuleRecord>();
  private readonly wins = new Map<string, BrowserWindow>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly glides = new Map<string, NodeJS.Timeout>();
  private lastText: string | undefined;
  private quitting = false;

  constructor(private readonly deps: CapsuleDeps) {
    const stored = readCapsules(deps.dataDir);
    for (const rec of stored.capsules) this.records.set(rec.id, rec);
    // What is on disk now: a start that changes nothing writes nothing.
    this.lastText = JSON.stringify(stored, null, 2);
  }

  /** The records, in the order they were opened. */
  list(): CapsuleRecord[] { return [...this.records.values()].map((r) => ({ ...r })); }

  windows(): BrowserWindow[] {
    return [...this.wins.values()].filter((w) => !w.isDestroyed());
  }

  window(id: string): BrowserWindow | undefined {
    const w = this.wins.get(id);
    return w && !w.isDestroyed() ? w : undefined;
  }

  idForSender(sender: unknown): string | null {
    for (const [id, w] of this.wins) if (!w.isDestroyed() && w.webContents === sender) return id;
    return null;
  }

  view(id: string): CapsuleView | null {
    const r = this.records.get(id);
    return r ? { id: r.id, conversationId: r.conversationId, title: r.title, mode: r.mode, ...(r.appId ? { appId: r.appId } : {}), ...(r.panel ? { panel: r.panel } : {}), selection: (r.selection ?? []).map((x) => ({ ...x })) } : null;
  }

  /** The selection the HOST stored for this capsule; the only source of paths for staging (a page never names one). */
  selectionFor(id: string): SelectionRef[] {
    return (this.records.get(id)?.selection ?? []).map((x) => ({ ...x }));
  }

  /** Drops one chip (by the id of its ref) or, with no id, the whole selection. */
  clearSelection(id: string, refId?: string): CapsuleView | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    const before = rec.selection ?? [];
    const next = typeof refId === 'string' ? before.filter((x) => x.id !== refId) : [];
    if (next.length === before.length) return this.view(id);
    if (next.length) rec.selection = next; else delete rec.selection;
    this.save();
    return this.push(id);
  }

  /** The app is quitting: windows closing from now on are not the owner closing a capsule, so nothing is forgotten. */
  markQuitting(): void { this.quitting = true; }

  /** Opens the capsule for a conversation; idempotent by conversation. A new chat (null) always gets a window of its own. */
  async open(conversationId: string | null, title?: string, selection?: readonly SelectionRef[]): Promise<string> {
    if (conversationId !== null && !CAPSULE_CONVERSATION_ID.test(conversationId)) throw new Error('not a conversation id');
    if (conversationId !== null) {
      const existing = [...this.records.values()].find((r) => r.conversationId === conversationId);
      if (existing) { await this.bringForward(existing); return existing.id; }
    }
    if (this.records.size >= MAX_CAPSULES) throw new Error(`at most ${MAX_CAPSULES} capsules can be open`);
    const rec: CapsuleRecord = { id: this.newId(), conversationId, title: cleanTitle(title), mode: 'open' };
    // A capture is always a new window of its own: the selection belongs to this capsule and no other.
    if (selection?.length) rec.selection = selection.map((x) => ({ ...x }));
    this.records.set(rec.id, rec);
    this.save();
    await this.create(rec, true);
    return rec.id;
  }

  /** Opens the capsule that shows one personal app; idempotent by app id, like a conversation. */
  async openApp(appId: string, title?: string): Promise<string> {
    if (typeof appId !== 'string' || !CAPSULE_APP_ID.test(appId)) throw new Error('not an app id');
    const existing = [...this.records.values()].find((r) => r.appId === appId);
    if (existing) { await this.bringForward(existing); return existing.id; }
    if (this.records.size >= MAX_CAPSULES) throw new Error(`at most ${MAX_CAPSULES} capsules can be open`);
    const rec: CapsuleRecord = { id: this.newId(), conversationId: null, title: cleanTitle(title) || 'App', mode: 'open', appId };
    this.records.set(rec.id, rec);
    this.save();
    await this.create(rec, true);
    return rec.id;
  }

  /** Opens (or brings forward) the one capsule of a panel (Spells, Proofs, Watches). */
  async openPanel(panel: CapsulePanel): Promise<string> {
    if (!(CAPSULE_PANELS as readonly string[]).includes(panel)) throw new Error('not a panel');
    const existing = [...this.records.values()].find((r) => r.panel === panel);
    if (existing) { await this.bringForward(existing); return existing.id; }
    if (this.records.size >= MAX_CAPSULES) throw new Error(`at most ${MAX_CAPSULES} capsules can be open`);
    const rec: CapsuleRecord = { id: this.newId(), conversationId: null, title: panel[0]!.toUpperCase() + panel.slice(1), mode: 'open', panel };
    this.records.set(rec.id, rec);
    this.save();
    await this.create(rec, true);
    return rec.id;
  }

  /** Expanded to a pill: always on top, small, remembered with its position. */
  minimize(id: string): CapsuleView | null {
    const rec = this.records.get(id); const win = this.window(id);
    if (!rec || !win) return this.view(id);
    if (rec.mode === 'pill') return this.view(id);
    rec.bounds = rect(win.getBounds());
    rec.mode = 'pill';
    this.applyMode(rec, win);
    this.save();
    return this.push(id);
  }

  /** Back from a pill: the saved size and place, a normal window again. */
  expand(id: string): CapsuleView | null {
    const rec = this.records.get(id); const win = this.window(id);
    if (!rec || !win) return this.view(id);
    if (rec.mode === 'open') { win.show(); win.focus(); return this.view(id); }
    rec.pillAt = point(win.getBounds());
    rec.mode = 'open';
    this.applyMode(rec, win);
    win.show();
    win.focus();
    this.save();
    return this.push(id);
  }

  /** Closes the window and forgets it. The conversation, and any task running in it, are untouched. */
  close(id: string): void {
    this.stopGlide(id);
    const t = this.timers.get(id); if (t) { clearTimeout(t); this.timers.delete(id); }
    const win = this.wins.get(id);
    this.wins.delete(id);
    if (win && !win.isDestroyed()) { win.removeAllListeners(); win.destroy(); }
    if (this.records.delete(id)) this.save();
  }

  /** A capsule that began as a new chat learns its conversation after the first message. */
  setConversation(id: string, conversationId: string | null, title?: string): CapsuleView | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    if (conversationId !== null && !CAPSULE_CONVERSATION_ID.test(conversationId)) return this.view(id);
    // Another capsule already shows that chat: keep this one as it is rather than make a duplicate.
    if (conversationId !== null && [...this.records.values()].some((r) => r.id !== id && r.conversationId === conversationId)) return this.view(id);
    const next = cleanTitle(title ?? rec.title);
    if (rec.conversationId === conversationId && rec.title === next) return this.view(id);
    rec.conversationId = conversationId;
    rec.title = next;
    this.save();
    return this.push(id);
  }

  /** At start: every stored capsule comes back in its stored mode. */
  async restoreAll(): Promise<void> {
    // The newest few come back open; the rest wait as pills. One placed by hand stays as it was.
    const loose = [...this.records.values()].filter((r) => r.mode === 'open' && !r.byHand);
    for (const rec of loose.slice(0, Math.max(0, loose.length - MAX_OPEN_AT_START))) rec.mode = 'pill';
    this.arrange();
    this.save();
    for (const rec of [...this.records.values()]) {
      try { await this.create(rec, false); } catch (err) { this.deps.log(`capsule ${rec.id} could not be restored: ${(err as Error).message}`); }
    }
  }

  /** Shutdown: the windows go, the records stay for the next start. */
  destroy(): void {
    this.quitting = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const t of this.glides.values()) clearInterval(t);
    this.glides.clear();
    for (const w of this.wins.values()) if (!w.isDestroyed()) { w.removeAllListeners(); w.destroy(); }
    this.wins.clear();
  }

  // ------------------------------------------------------------------ internals

  private newId(): string {
    for (;;) {
      const id = randomBytes(6).toString('hex'); // 12 chars, [0-9a-f]
      if (!this.records.has(id)) return id;
    }
  }

  private async bringForward(rec: CapsuleRecord): Promise<void> {
    const win = this.window(rec.id);
    if (!win) { await this.create(rec, true); return; }
    if (rec.mode === 'pill') { this.expand(rec.id); return; }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  private save(): void {
    const r = writeCapsules(this.deps.dataDir, { capsules: [...this.records.values()] }, this.lastText);
    this.lastText = r.text;
  }

  private push(id: string): CapsuleView | null {
    const win = this.window(id); const v = this.view(id);
    if (win && v) this.deps.sendState(win, v);
    return v;
  }

  private areas(): Rect[] { return screen.getAllDisplays().map((d) => d.workArea); }

  /** A window rectangle of the given size, moved fully onto a display (and shrunk if the display is smaller). */
  private fit(want: Rect): Rect {
    const areas = this.areas();
    const a = workAreaFor({ x: want.x, y: want.y }, areas);
    const width = Math.min(want.width, a.width); const height = Math.min(want.height, a.height);
    return {
      x: Math.round(Math.min(Math.max(want.x, a.x), a.x + a.width - width)),
      y: Math.round(Math.min(Math.max(want.y, a.y), a.y + a.height - height)),
      width, height,
    };
  }

  private expandedBounds(rec: CapsuleRecord): Rect {
    if (!rec.bounds) this.place(rec);
    return this.fit(rec.bounds!);
  }

  /** The work area windows are arranged in: the display the main window is on. */
  private homeArea(): Rect {
    const main = this.deps.mainBounds?.();
    return main ? workAreaFor({ x: main.x + main.width / 2, y: main.y + main.height / 2 }, this.areas()) : screen.getPrimaryDisplay().workArea;
  }

  private loose(): CapsuleRecord[] { return [...this.records.values()].filter((r) => r.mode === 'open' && !r.byHand); }
  private byHand(): Rect[] { return [...this.records.values()].filter((r) => r.mode === 'open' && r.byHand && r.bounds).map((r) => this.window(r.id)?.getBounds() ?? r.bounds!); }
  private fixed(): Rect[] {
    const main = this.deps.mainBounds?.();
    return [...(main ? [main] : []), ...this.byHand()];
  }

  /** A place for a window that has none: a free spot, or else everybody the person has not placed moves up a little. */
  private place(rec: CapsuleRecord): void {
    const taken = [...this.fixed(), ...this.loose().filter((r) => r.id !== rec.id && r.bounds).map((r) => this.window(r.id)?.getBounds() ?? r.bounds!)];
    const spot = freeSpot(this.homeArea(), taken, CAPSULE_DEFAULT_SIZE);
    if (spot) rec.bounds = spot; else this.arrange(rec.id);
  }

  /** Gives every window the person has not placed its cell of the grid; the ones on screen glide there. */
  private arrange(newId?: string): void {
    const area = this.homeArea();
    const hand = this.byHand();
    // No room for all of them even at their smallest: the oldest become pills, still there and still live.
    let loose = this.loose();
    const extra = loose.filter((r) => r.id !== newId).slice(0, Math.max(0, loose.length - capacity(area, hand, CAPSULE_MIN_SIZE)));
    for (const rec of extra) { rec.mode = 'pill'; const win = this.window(rec.id); if (win) { this.stopGlide(rec.id); this.applyMode(rec, win); this.push(rec.id); } }
    loose = this.loose();
    // Clear of the main window when possible; over it rather than over each other or a hand-placed window.
    let spots = tile(area, loose.length, this.fixed(), CAPSULE_DEFAULT_SIZE, CAPSULE_MIN_SIZE);
    if (spots.some((s) => covers(s, this.fixed()) > 0)) spots = tile(area, loose.length, hand, CAPSULE_DEFAULT_SIZE, CAPSULE_MIN_SIZE);
    loose.forEach((rec, i) => {
      rec.bounds = spots[i]!;
      const win = this.window(rec.id);
      if (win && rec.id !== newId) this.glideTo(rec.id, win, spots[i]!);
    });
  }

  private stopGlide(id: string): void { const t = this.glides.get(id); if (t) { clearInterval(t); this.glides.delete(id); } }

  private glideTo(id: string, win: BrowserWindow, to: Rect): void {
    this.stopGlide(id);
    const from = win.getBounds();
    if (this.deps.glide?.() !== true) { win.setBounds(to); return; }
    const start = Date.now();
    const timer = setInterval(() => {
      if (win.isDestroyed()) { this.stopGlide(id); return; }
      const p = Math.min(1, (Date.now() - start) / GLIDE_MS);
      const k = 1 - (1 - p) ** 3;
      const mix = (a: number, b: number) => Math.round(a + (b - a) * k);
      win.setBounds(p === 1 ? to : { x: mix(from.x, to.x), y: mix(from.y, to.y), width: mix(from.width, to.width), height: mix(from.height, to.height) });
      if (p === 1) this.stopGlide(id);
    }, GLIDE_STEP_MS);
    timer.unref?.();
    this.glides.set(id, timer);
  }

  private pillBounds(rec: CapsuleRecord): Rect {
    if (rec.pillAt) return this.fit({ ...rec.pillAt, ...PILL_SIZE });
    const area = screen.getPrimaryDisplay().workArea;
    const n = Math.max(0, [...this.records.values()].filter((r) => r.mode === 'pill').findIndex((r) => r.id === rec.id));
    return this.fit({ x: area.x + area.width - PILL_SIZE.width - PILL_MARGIN, y: area.y + area.height - PILL_SIZE.height - PILL_MARGIN - n * (PILL_SIZE.height + 8), ...PILL_SIZE });
  }

  /** Always on top for real: 'floating' goes behind the Windows taskbar, 'pop-up-menu' does not (see companionWindow.ts). */
  private keepOnTop(win: BrowserWindow): void {
    win.setAlwaysOnTop(false);
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.moveTop();
  }

  /** Puts a window into the shape its record's mode asks for. */
  private applyMode(rec: CapsuleRecord, win: BrowserWindow): void {
    if (rec.mode === 'pill') {
      win.setMinimumSize(PILL_SIZE.width, PILL_SIZE.height);
      win.setResizable(false);
      win.setSkipTaskbar(true);
      win.setBounds(this.pillBounds(rec));
      this.keepOnTop(win);
    } else {
      win.setAlwaysOnTop(false);
      win.setSkipTaskbar(false);
      win.setResizable(true);
      win.setMinimumSize(CAPSULE_MIN_SIZE.width, CAPSULE_MIN_SIZE.height);
      win.setBounds(this.expandedBounds(rec));
    }
  }

  private async create(rec: CapsuleRecord, focus: boolean): Promise<void> {
    if (this.window(rec.id)) return;
    const pill = rec.mode === 'pill';
    const b = pill ? this.pillBounds(rec) : this.expandedBounds(rec);
    const win = new BrowserWindow({
      ...b,
      frame: false, backgroundColor: '#0b0f14', resizable: !pill, maximizable: true, minimizable: true, fullscreenable: false,
      minWidth: pill ? PILL_SIZE.width : CAPSULE_MIN_SIZE.width, minHeight: pill ? PILL_SIZE.height : CAPSULE_MIN_SIZE.height,
      skipTaskbar: pill, show: false, title: 'Pandesh',
      webPreferences: {
        preload: this.deps.preloadPath, nodeIntegration: false, contextIsolation: true, sandbox: this.deps.sandbox,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false,
      },
    });
    this.wins.set(rec.id, win);
    if (pill) this.keepOnTop(win);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    const later = () => this.saveSoon(rec.id);
    win.on('move', later);
    win.on('resize', later);
    // Windows sends these two only when the PERSON drags or resizes: from then on this window is theirs to place.
    const hand = () => { if (rec.mode !== 'open') return; this.stopGlide(rec.id); if (!rec.byHand) { rec.byHand = true; this.save(); } };
    win.on('will-move', hand);
    win.on('will-resize', hand);
    // The owner closed it some other way (Alt+F4, the taskbar): same as Close, unless the whole app is quitting.
    win.on('closed', () => {
      this.stopGlide(rec.id);
      if (this.wins.get(rec.id) === win) this.wins.delete(rec.id);
      const t = this.timers.get(rec.id); if (t) { clearTimeout(t); this.timers.delete(rec.id); }
      if (!this.quitting && this.records.delete(rec.id)) this.save();
    });
    win.webContents.on('did-finish-load', () => { this.push(rec.id); });
    win.once('ready-to-show', () => {
      if (pill || !focus) win.showInactive(); else { win.show(); win.focus(); }
      this.push(rec.id);
    });
    await win.loadFile(this.deps.entryFile, { query: { capsule: rec.id } });
  }

  /** Moves and resizes are remembered once they settle. */
  private saveSoon(id: string): void {
    const old = this.timers.get(id); if (old) clearTimeout(old);
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      const rec = this.records.get(id); const win = this.window(id);
      if (!rec || !win || win.isMinimized() || this.glides.has(id)) return;
      const b = win.getBounds();
      if (rec.mode === 'pill') { const at = point(b); if (!rec.pillAt || rec.pillAt.x !== at.x || rec.pillAt.y !== at.y) { rec.pillAt = at; this.save(); } }
      else { const next = rect(b); const cur = rec.bounds; if (!cur || cur.x !== next.x || cur.y !== next.y || cur.width !== next.width || cur.height !== next.height) { rec.bounds = next; this.save(); } }
    }, SAVE_DEBOUNCE_MS));
  }
}

function cleanTitle(title: unknown): string {
  return typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}
function rect(b: Rect): Rect { return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; }
function point(b: Rect): Point { return { x: Math.round(b.x), y: Math.round(b.y) }; }
