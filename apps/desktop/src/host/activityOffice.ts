/**
 * Activity office (optional, off by default): a window that shows Pandesh's real activity as a 3D office.
 *
 * - Read-only. Events come from the runtime events the host already receives from Core; history comes from Core's
 *   existing GET /v1/runtime-events. Nothing is written, nothing is started, nothing is asked of Core.
 * - Costs nothing while closed: the host subscribes only while the window is open and drops the subscription on close.
 * - Private: every event goes through OfficeFeed's allow-list (no prompts, arguments, paths, outputs or personal data).
 * - Locked down: own in-memory session that refuses every request except its own files (scheme `pandesh-office:`),
 *   no node, context isolation, sandbox, no pop-ups, no navigation, a preload that exposes two functions.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, ipcMain, net, session as electronSession, type NativeImage } from 'electron';
import { OfficeFeed, toReplay, type RuntimeEventLike } from './officeFeed';
import { loadRecentRuntimeEvents, type ListRuntimeEvents } from './activityHistory';

export const OFFICE_SCHEME = 'pandesh-office';
export const OFFICE_CHANNELS = { event: 'pandesh-office:event', replay: 'pandesh-office:replay' } as const;
const PARTITION = 'pandesh-office'; // no "persist:": nothing is kept on disk

export interface ActivityOfficeOptions {
  /** Folder with the built office (index.html, assets/, kit/). */
  officeDir: string;
  /** Compiled office preload (out/officePreload.js). */
  preload: string;
  icon?: NativeImage;
  /** Subscribes to live runtime events; returns the unsubscribe function. */
  subscribe: (listener: (event: RuntimeEventLike) => void) => () => void;
  /** One call of GET /v1/runtime-events. */
  listRuntimeEvents: ListRuntimeEvents;
  log: (line: string) => void;
}

export interface ActivityOffice {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

/** Maps a pandesh-office: URL to a file inside officeDir, or null (outside the folder, or not a file). */
export function officeFileFor(officeDir: string, url: string): string | null {
  let pathname: string;
  try {
    const u = new URL(url);
    if (u.protocol !== `${OFFICE_SCHEME}:` || u.host !== 'app') return null;
    pathname = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  const root = path.resolve(officeDir);
  const file = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

export function createActivityOffice(opts: ActivityOfficeOptions): ActivityOffice {
  let win: BrowserWindow | undefined;
  let unsubscribe: (() => void) | undefined;
  let prepared = false;

  const officeSession = () => {
    const s = electronSession.fromPartition(PARTITION);
    if (!prepared) {
      prepared = true;
      s.protocol.handle(OFFICE_SCHEME, (request) => {
        const file = officeFileFor(opts.officeDir, request.url);
        return file ? net.fetch(pathToFileURL(file).toString()) : new Response('not found', { status: 404 });
      });
      // second layer under the page's own policy: this window can load its own files and nothing else
      s.webRequest.onBeforeRequest((details, callback) => {
        const ok = details.url.startsWith(`${OFFICE_SCHEME}://app/`) || details.url.startsWith('blob:') || details.url.startsWith('data:') || details.url.startsWith('devtools:');
        if (!ok) opts.log(`activity office blocked a request to ${details.url.slice(0, 80)}`);
        callback({ cancel: !ok });
      });
      s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    }
    return s;
  };

  ipcMain.handle(OFFICE_CHANNELS.replay, async (event, hours: unknown) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('not the activity office');
    const h = typeof hours === 'number' && Number.isFinite(hours) ? Math.min(Math.max(hours, 1), 72) : 24;
    const records = await loadRecentRuntimeEvents(opts.listRuntimeEvents, h);
    return toReplay(records, `Pandesh · last ${h} h`);
  });

  const stopFeed = () => { unsubscribe?.(); unsubscribe = undefined; };

  return {
    isOpen: () => !!win && !win.isDestroyed(),
    open() {
      if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
      win = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 720,
        minHeight: 480,
        title: 'Pandesh — Activity office',
        backgroundColor: '#0b1017',
        icon: opts.icon,
        show: true,
        autoHideMenuBar: true,
        webPreferences: {
          preload: opts.preload,
          session: officeSession(),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          spellcheck: false,
          backgroundThrottling: true,
        },
      });
      const w = win;
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('will-navigate', (e, url) => { if (url !== w.webContents.getURL()) e.preventDefault(); });
      const feed = new OfficeFeed();
      unsubscribe = opts.subscribe((record) => {
        if (w.isDestroyed()) return;
        for (const ev of feed.map(record)) w.webContents.send(OFFICE_CHANNELS.event, ev);
      });
      w.on('closed', () => { stopFeed(); if (win === w) win = undefined; });
      void w.loadURL(`${OFFICE_SCHEME}://app/index.html`).catch((err) => opts.log(`activity office failed to load: ${(err as Error).message}`));
    },
    close() {
      stopFeed();
      if (win && !win.isDestroyed()) win.close();
      win = undefined;
    },
  };
}
