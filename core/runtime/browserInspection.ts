/**
 * Host-managed browser inspection for a workspace page.
 *
 * Serves only files under the governed workspace, launches a host browser
 * already on disk (never npm-installs), and writes screenshots under
 * a folder of their own outside it (browserOutputDir).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { servedFrom } from './pageParts';
import { recoverRepositoryPath } from './repositoryPathRecovery';
import { resolveHostBrowserBin } from './hostBrowserBin';
import { resolveBrowserTargetUrl } from './browserHostPolicy';
import { installPageClock, letPass, LONGEST_WAIT_MS } from './pageClock';
import { bareLines, READ_BARE } from './pageBare';
import {
  PAGE_LOCATOR_RUNTIME,
  describeLocator,
  resolveInspectLocator,
  type PageLocator,
} from './pageLocator';

export type { PageLocator } from './pageLocator';

export const BROWSER_OUTPUT_DIR = '.tmp/karkedikha-browser';
const MAX_SNAPSHOT_CHARS = 8_000;
const DEFAULT_TIMEOUT_MS = 45_000;

export interface BrowserInspectStep {
  /** 'reload' opens the page anew and keeps what it stored: "it remembers what I ticked" can be tried only so. */
  action: 'click' | 'fill' | 'wait' | 'focus' | 'key' | 'reload';
  selector?: string;
  locator?: PageLocator;
  value?: string;
  key?: string;
  ms?: number;
}

export interface PageElementProbe {
  found: boolean;
  value: string;
  text: string;
  hiddenAttr: boolean;
  display: string;
  visibility: string;
  opacity: string;
  focused: boolean;
  pressed?: boolean;
}

export interface PageProbe {
  url: string;
  startedUrl?: string;
  title: string;
  focusId: string | null;
  navigationType: string | null;
  loadMarker: number | null;
  loadMarkerAtStart?: number | null;
  elements: Record<string, PageElementProbe>;
}

export interface BrowserInspectionRequest {
  workspaceRoot: string;
  relativePath: string;
  viewportWidth: number;
  viewportHeight: number;
  steps: BrowserInspectStep[];
  outputDir: string;
  screenshotName: string;
  browserBin: string;
  /**
   * A live page to open instead of a workspace file. Only a loopback (or
   * explicitly allowed) host may be opened — see `resolveLivePageUrl`.
   */
  absoluteUrl?: string;
}

export interface BrowserInspectionResult {
  title: string;
  url: string;
  viewport: { width: number; height: number };
  snapshot: string;
  screenshotPath: string;
  /** Parts nobody gave a look (pageBare.ts), for the one who is making this page. */
  measured?: string[];
}

export type BrowserInspectionRunner = (
  request: BrowserInspectionRequest,
  signal?: AbortSignal,
) => Promise<BrowserInspectionResult>;

/** Core-owned temporary storage for browser profiles, outside any workspace. */
export function browserProfileRoot(): string {
  return path.join(os.tmpdir(), 'karkedikha-browser-profiles');
}

/**
 * Creates a throwaway profile directory outside the target repository and
 * worktree, so caches, cookies, and login journals can never be staged.
 */
export function createBrowserProfileDir(): string {
  fs.mkdirSync(browserProfileRoot(), { recursive: true });
  return fs.mkdtempSync(path.join(browserProfileRoot(), 'profile-'));
}

/** Removes a profile after success, failure, or cancellation. Never reads it. */
export function removeBrowserProfileDir(profileDir: string): void {
  if (!profileDir) return;
  if (!isInsideWorkspace(browserProfileRoot(), profileDir)) return;
  try {
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A locked profile is left for the OS temp sweeper; it is outside the repository.
  }
}

/**
 * Pictures of a page that Pandesh takes for itself. They stood in the person's folder as ".tmp" (packaged app, 27 Dec 2026); what the person is to
 * see is copied into the chat. One place per folder, and what is older than two days goes.
 */
export function browserOutputDir(workspaceRoot: string): string {
  const root = path.join(os.tmpdir(), 'pandesh-pages'); const now = Date.now();
  const mine = path.join(root, crypto.createHash('sha256').update(path.resolve(workspaceRoot).toLowerCase()).digest('hex').slice(0, 16));
  try { for (const f of fs.readdirSync(mine)) { const p = path.join(mine, f); const st = fs.statSync(p); if (st.isFile() && now - st.mtimeMs > 2 * 86_400_000) fs.rmSync(p, { force: true }); } } catch { /* nothing there yet */ }
  return mine;
}

export function isInsideWorkspace(workspaceRoot: string, target: string): boolean {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const ALLOWED_PAGE_REASONS = new Set([
  'exact_in_root',
  'case_insensitive_relative_match',
  'unique_suffix_match',
]);

export function resolveWorkspacePage(workspaceRoot: string, requestedPath: string) {
  const recovery = recoverRepositoryPath({
    workspaceRoot,
    requestedPath,
    target: 'read',
  });
  if (
    (recovery.status !== 'resolved' && recovery.status !== 'corrected')
    || !recovery.resolvedPath
    || !recovery.exists
    || !ALLOWED_PAGE_REASONS.has(recovery.reason)
  ) {
    return { ok: false as const, recovery };
  }
  return { ok: true as const, recovery, resolvedPath: recovery.resolvedPath };
}

/**
 * Resolves a live page URL for the host-managed browser.
 *
 * The rule itself lives in `browserHostPolicy.ts` so the Core policy layer
 * and the browser capability can never disagree about which host is allowed.
 */
export function resolveLivePageUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; url: string; host: string } | { ok: false; reason: string } {
  return resolveBrowserTargetUrl(rawUrl, env);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mimeType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'text/plain; charset=utf-8';
  }
}

export function startWorkspaceFileServer(workspaceRoot: string): Promise<{ url: string; close: () => Promise<void> }> {
  const root = path.resolve(workspaceRoot);
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = path.normalize(path.join(root, relative));
    if (!isInsideWorkspace(root, file)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': mimeType(file) });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('workspace file server did not bind a TCP port'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}/`,
        close: () => new Promise((done, fail) => {
          server.close((err) => (err ? fail(err) : done()));
        }),
      });
    });
    server.on('error', reject);
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
    probe.on('error', reject);
  });
}

interface CdpPending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export class CdpSession {
  private nextId = 1;
  private readonly pending = new Map<number, CdpPending>();
  private readonly listeners = new Map<string, Array<(params: Record<string, unknown>, sessionId?: string) => void>>();

  constructor(private readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
        error?: { message?: string };
        result?: Record<string, unknown>;
      };
      if (msg.method) {
        for (const listener of this.listeners.get(msg.method) ?? []) listener(msg.params ?? {}, msg.sessionId);
        return;
      }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const waiter = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message ?? 'cdp error'));
      else waiter.resolve(msg.result ?? {});
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  /** Subscribes to a CDP event, e.g. 'Fetch.requestPaused'. */
  on(method: string, listener: (params: Record<string, unknown>, sessionId?: string) => void): void {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
  }

  onClose(listener: () => void): void {
    this.ws.once('close', listener);
  }

  close(): void {
    this.ws.close();
  }
}

export async function waitForDebugEndpoint(port: number, signal?: AbortSignal): Promise<string> {
  const deadline = Date.now() + 15_000;
  let lastError = 'browser debug port did not become ready';
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('browser inspection cancelled');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) {
        const body = await res.json() as { webSocketDebuggerUrl?: string };
        if (body.webSocketDebuggerUrl) return body.webSocketDebuggerUrl;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(150);
  }
  throw new Error(`browser debug port did not become ready: ${lastError}`);
}

export async function connectCdp(url: string): Promise<CdpSession> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return new CdpSession(ws);
}

export async function evaluate(cdp: CdpSession, sessionId: string, expression: string): Promise<unknown> {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  }, sessionId);
  const exception = result.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
  if (exception) {
    throw new Error(exception.exception?.description ?? exception.text ?? 'page evaluation failed');
  }
  const inner = result.result as { value?: unknown } | undefined;
  return inner?.value;
}

/**
 * Waits until a navigated page has finished loading: `document.readyState` is
 * 'complete' on a document other than the tab's initial about:blank. Returns
 * false when the deadline passes first; the caller then goes on with the page
 * as it is.
 *
 * 'interactive' is not enough. Deferred and module scripts
 * (`<script type="module">`, as Vite builds them) run only after the parser
 * reaches 'interactive', and stylesheets may still be loading, so a page acted
 * on then has no handlers yet and its computed styles can be wrong. Right after
 * Page.navigate the renderer may also still answer for the old about:blank,
 * which is already 'complete'. `allowBlank` accepts about:blank, for a
 * navigation that may really end there (such as history.back()).
 */
export async function waitForPageReady(
  cdp: CdpSession,
  sessionId: string,
  options: { timeoutMs: number; intervalMs?: number; allowBlank?: boolean },
): Promise<boolean> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    // A document being swapped out may not answer; that counts as not loaded yet.
    const state = await evaluate(cdp, sessionId, '[document.readyState, location.href]').catch(() => null);
    const [readyState, href] = Array.isArray(state) ? state.map(String) : ['', ''];
    if (readyState === 'complete' && (options.allowBlank || href !== 'about:blank')) return true;
    if (Date.now() >= deadline) return false;
    await sleep(options.intervalMs ?? 100);
  }
}

function keyEventParams(key: string): { key: string; code: string; text: string; windowsVirtualKeyCode: number } {
  if (key === 'Enter') return { key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 };
  if (key === ' ' || key === 'Space') return { key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 };
  if (key === 'Tab') return { key: 'Tab', code: 'Tab', text: '', windowsVirtualKeyCode: 9 };
  if (key === 'Escape') return { key: 'Escape', code: 'Escape', text: '', windowsVirtualKeyCode: 27 };
  // Games (Build 255 build checks): arrows and Backspace.
  const named: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8 };
  if (named[key]) return { key, code: key, text: '', windowsVirtualKeyCode: named[key] };
  const ch = key.slice(0, 1);
  return { key: ch, code: /^[a-zA-Z]$/.test(ch) ? `Key${ch.toUpperCase()}` : ch, text: ch, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) };
}

export async function applyStep(cdp: CdpSession, sessionId: string, step: BrowserInspectStep): Promise<void> {
  if (step.action === 'wait') {
    // A wait is as long as it says (pageClock.ts), and one that could not be is no wait: the page was judged by the wrong moment.
    const wanted = Number(step.ms) || 250; const went = await letPass(cdp, sessionId, wanted);
    if (went < wanted * 0.95) throw new Error(`only ${Math.round(went / 1000)} of the ${Math.round(wanted / 1000)} seconds went by for the page${wanted > LONGEST_WAIT_MS ? `; the longest wait is ${LONGEST_WAIT_MS / 1000} s` : ', because it draws slowly'}`);
    return;
  }
  if (step.action === 'reload') {
    await cdp.send('Page.reload', { ignoreCache: true }, sessionId); await new Promise((r) => setTimeout(r, 150));
    await waitForPageReady(cdp, sessionId, { timeoutMs: 10_000 });
    return;
  }
  if (step.action === 'key') {
    const key = String(step.key ?? step.value ?? '').trim() || ' ';
    const params = keyEventParams(key === 'Space' ? ' ' : key);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: params.key,
      code: params.code,
      windowsVirtualKeyCode: params.windowsVirtualKeyCode,
      nativeVirtualKeyCode: params.windowsVirtualKeyCode,
    }, sessionId);
    if (params.text) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: params.text }, sessionId);
    }
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: params.key,
      code: params.code,
      windowsVirtualKeyCode: params.windowsVirtualKeyCode,
      nativeVirtualKeyCode: params.windowsVirtualKeyCode,
    }, sessionId);
    return;
  }
  const locator = resolveInspectLocator(step);
  if (!locator) {
    throw new Error(`inspect_page ${step.action} requires a locator: use one of {"css":"input[name=email]"}, {"role":"button","name":"Submit"}, {"label":"Email"}, {"text":"Sign in"} (or {"name":"email"} for a form field), or a "selector" string`);
  }
  const missing = `locator not found: ${describeLocator(locator)}`;
  if (step.action === 'fill') {
    await evaluate(cdp, sessionId, `(function () {
      ${PAGE_LOCATOR_RUNTIME}
      const el = kdkFindByLocator(${JSON.stringify(locator)});
      if (!el) throw new Error(${JSON.stringify(missing)} + kdkOffered());
      el.focus();
      // As typing does it, through the field's own setter: React and others watch "value" on the element itself, take a value set there
      // for known and never hear of it (100 page checks of one website job went into that, 29 Dec 2026).
      const text = ${JSON.stringify(step.value ?? '')};
      const kind = [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement].find(function (k) { return el instanceof k; });
      if (kind) Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(el, text);
      else if (el.isContentEditable) el.textContent = text;
      else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    return;
  }
  if (step.action === 'focus') {
    await evaluate(cdp, sessionId, `(function () {
      ${PAGE_LOCATOR_RUNTIME}
      const el = kdkFindByLocator(${JSON.stringify(locator)});
      if (!el) throw new Error(${JSON.stringify(missing)} + kdkOffered());
      el.focus();
      return true;
    })()`);
    return;
  }
  await evaluate(cdp, sessionId, `(function () {
    ${PAGE_LOCATOR_RUNTIME}
    const el = kdkFindByLocator(${JSON.stringify(locator)});
    if (!el) throw new Error(${JSON.stringify(missing)} + kdkOffered());
    kdkClick(el);
    return true;
  })()`);
}

export function emptyElementProbe(): PageElementProbe {
  return {
    found: false,
    value: '',
    text: '',
    hiddenAttr: false,
    display: '',
    visibility: '',
    opacity: '',
    focused: false,
    pressed: false,
  };
}

async function collectPageProbe(
  cdp: CdpSession,
  sessionId: string,
  selectors: string[],
): Promise<PageProbe> {
  const raw = await evaluate(cdp, sessionId, `(function () {
    ${PAGE_LOCATOR_RUNTIME}
    const selectors = ${JSON.stringify(selectors)};
    const elements = {};
    for (const selector of selectors) {
      elements[selector] = kdkProbeElement(kdkFindByLocator(kdkParseLocatorRef(selector)));
    }
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      url: location.href,
      title: document.title,
      focusId: document.activeElement && document.activeElement.id ? document.activeElement.id : null,
      navigationType: nav && nav.type ? nav.type : null,
      loadMarker: window.__kdkVerificationLoadedAt || null,
      elements,
    };
  })()`);
  const probe = raw && typeof raw === 'object' ? raw as PageProbe : {
    url: '', title: '', focusId: null, navigationType: null, loadMarker: null, elements: {},
  };
  return {
    ...probe,
    elements: probe.elements ?? {},
  };
}

function bound(text: string): string {
  return text.length > MAX_SNAPSHOT_CHARS ? `${text.slice(0, MAX_SNAPSHOT_CHARS)}\n…[truncated]` : text;
}

export async function killProcessTree(child: ChildProcess): Promise<void> {
  if (child.pid && process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('exit', () => resolve());
      killer.on('error', () => resolve());
    });
    return;
  }
  child.kill('SIGTERM');
}

/**
 * The real browser process behind a CDP connection. On Windows the spawned
 * msedge.exe is a launcher that hands off to another PID and exits, so the
 * child's own PID cannot be used to stop the browser.
 */
export async function browserProcessId(cdp: CdpSession): Promise<number | undefined> {
  const info = await withTimeout(cdp.send('SystemInfo.getProcessInfo'), 3_000).catch(() => undefined);
  const list = (info?.processInfo ?? []) as Array<{ type?: string; id?: number }>;
  const id = list.find((p) => p.type === 'browser')?.id;
  return Number.isInteger(id) && id! > 0 ? id : undefined;
}

/** The --user-data-dir a browser command line names, unquoted. */
export function profileDirOf(commandLine: string | null): string | null {
  const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/.exec(commandLine ?? '');
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function sameProfile(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

/**
 * Root browser PIDs (not renderers or helpers) whose command line names this
 * exact managed profile. Only profiles under the Core-owned profile root are
 * ever matched, so an ordinary user browser can never qualify.
 */
export function findBrowserRootsByProfile(profileDir: string): number[] {
  if (process.platform !== 'win32' || !profileDir) return [];
  if (!isInsideWorkspace(browserProfileRoot(), profileDir) || sameProfile(profileDir, browserProfileRoot())) return [];
  const leaf = path.basename(profileDir).replace(/[^\w-]/g, '');
  if (!leaf) return [];
  const script = [
    `Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%--user-data-dir=%${leaf}%'" -ErrorAction SilentlyContinue |`,
    '  ForEach-Object { @{ pid = $_.ProcessId; cmd = $_.CommandLine } } | ConvertTo-Json -Compress',
  ].join('\n');
  try {
    const out = String(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: 8_000, windowsHide: true,
    }) ?? '').trim();
    if (!out) return [];
    const parsed = JSON.parse(out) as { pid: number; cmd: string | null } | Array<{ pid: number; cmd: string | null }>;
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter((p) => !/\s--type=/.test(p.cmd ?? ''))
      .filter((p) => { const dir = profileDirOf(p.cmd); return dir !== null && sameProfile(dir, profileDir); })
      .map((p) => p.pid);
  } catch {
    return [];
  }
}

export function killPidTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

/**
 * Stops a managed browser: asks it to close over CDP, waits for the real
 * browser process to exit, and only then force-kills that process tree (or,
 * when its PID is unknown, the roots that own this exact profile).
 */
export async function closeManagedBrowser(
  cdp: CdpSession | undefined,
  child: ChildProcess,
  profileDir: string,
  browserPid?: number,
): Promise<void> {
  if (cdp) await withTimeout(cdp.send('Browser.close'), 2_000).catch(() => undefined);
  cdp?.close();
  if (browserPid) {
    const deadline = Date.now() + 3_000;
    while (pidAlive(browserPid) && Date.now() < deadline) await sleep(100);
    if (pidAlive(browserPid)) killPidTreeSync(browserPid);
  } else {
    for (const pid of findBrowserRootsByProfile(profileDir)) killPidTreeSync(pid);
  }
  await killProcessTree(child);
}

export async function withInspectedPage<T>(
  request: BrowserInspectionRequest,
  signal: AbortSignal | undefined,
  fn: (cdp: CdpSession, sessionId: string, pageUrl: string) => Promise<T>,
  /** Runs after the page target is attached and before it navigates (e.g. to listen for errors from the first script). */
  beforeNavigate?: (cdp: CdpSession, sessionId: string) => Promise<void>,
): Promise<T> {
  fs.mkdirSync(request.outputDir, { recursive: true });
  if (!isInsideWorkspace(request.workspaceRoot, request.outputDir) && !isInsideWorkspace(browserOutputDir(request.workspaceRoot), request.outputDir)) {
    throw new Error('browser output directory must stay inside the workspace or the place Pandesh keeps for it');
  }

  // A live page needs no workspace file server; a workspace file does.
  const file = path.resolve(request.workspaceRoot, request.relativePath.replace(/^[\\/]+/, '').split(/[?#]/)[0]); let text = ''; if (!request.absoluteUrl) try { text = fs.readFileSync(file, 'utf8'); } catch { /* the server answers for it */ }
  const served = servedFrom(path.resolve(request.workspaceRoot), file, text); const within = path.relative(served, path.resolve(request.workspaceRoot)) === '' ? request.relativePath : path.relative(served, file).replace(/\\/g, '/');
  const server = request.absoluteUrl ? null : await startWorkspaceFileServer(served);
  const pageUrl = request.absoluteUrl
    ?? new URL(within.replace(/^\/+/, ''), server!.url).toString();
  let debugPort = await freePort();
  let profileDir = createBrowserProfileDir();
  const launch = () => spawn(request.browserBin, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    ...(process.platform !== 'win32' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${debugPort}`,
    'about:blank',
  ], {
    windowsHide: true,
    stdio: 'ignore',
    env: createSanitizedChildEnvironment(),
  });
  let child = launch();

  let cdp: CdpSession | undefined;
  try {
    if (signal?.aborted) throw new Error('browser inspection cancelled');
    // A browser that does not come up is started once more, on another port with another profile (seen twice in the matches of 2026-12-24).
    const wsUrl = await waitForDebugEndpoint(debugPort, signal).catch(async (err) => {
      if (signal?.aborted) throw err;
      await closeManagedBrowser(undefined, child, profileDir, undefined); removeBrowserProfileDir(profileDir);
      debugPort = await freePort(); profileDir = createBrowserProfileDir(); child = launch();
      return waitForDebugEndpoint(debugPort, signal);
    });
    cdp = await connectCdp(wsUrl);
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const targetId = String(created.targetId ?? '');
    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = String(attached.sessionId ?? '');
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: request.viewportWidth,
      height: request.viewportHeight,
      deviceScaleFactor: 1,
      mobile: request.viewportWidth <= 500,
    }, sessionId);
    if (!request.absoluteUrl) await installPageClock(cdp, sessionId);
    if (beforeNavigate) await beforeNavigate(cdp, sessionId);
    await cdp.send('Page.navigate', { url: pageUrl }, sessionId);
    await waitForPageReady(cdp, sessionId, { timeoutMs: 10_000 });
    await evaluate(cdp, sessionId, 'window.__kdkVerificationLoadedAt = Date.now()');
    return await fn(cdp, sessionId, pageUrl);
  } finally {
    await closeManagedBrowser(cdp, child, profileDir, cdp ? await browserProcessId(cdp) : undefined);
    if (server) await server.close().catch(() => undefined);
    removeBrowserProfileDir(profileDir);
  }
}

/**
 * A picture of the whole page, not only of what fits into the window: a comic of six panels (24 December 2026) was 1570 pixels high, the
 * look at it ended at 800, and nobody saw the speech bubbles over the faces below. A drawing (.svg) is shown without the empty window around it.
 */
export async function pictureOfPage(cdp: CdpSession, sessionId: string, width: number, height: number): Promise<Buffer> {
  const at = await evaluate(cdp, sessionId, `(() => { const d = document.documentElement, b = document.body; if (d.localName === 'svg') { const r = d.getBoundingClientRect(); return [r.width, r.height, 1]; } return [0, Math.max(d.scrollHeight, b ? b.scrollHeight : 0), 0]; })()`).catch(() => null);
  const [w, h, drawing] = Array.isArray(at) ? at.map((n) => Math.ceil(Number(n) || 0)) : [0, 0, 0];
  const clip = drawing && w >= 50 && h >= 50 ? { width: Math.min(w, 2000), height: Math.min(h, 2400) } : h > height + 20 ? { width, height: Math.min(h, 2400) } : null;
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', ...(clip ? { captureBeyondViewport: true, clip: { x: 0, y: 0, ...clip, scale: 1 } } : {}) }, sessionId);
  return Buffer.from(String(shot.data ?? ''), 'base64');
}

export const defaultBrowserInspectionRunner: BrowserInspectionRunner = async (request, signal) => {
  const screenshotPath = path.join(request.outputDir, request.screenshotName);
  if (!isInsideWorkspace(request.outputDir, screenshotPath)) {
    throw new Error('screenshot path must stay inside the workspace');
  }
  return withInspectedPage(request, signal, async (cdp, sessionId, pageUrl) => {
    for (const step of request.steps) {
      await applyStep(cdp, sessionId, step);
    }
    const snapshotValue = await evaluate(cdp, sessionId, `({
      title: document.title,
      url: location.href,
      text: (document.body && document.body.innerText || '').slice(0, 4000),
    })`);
    fs.writeFileSync(screenshotPath, await pictureOfPage(cdp, sessionId, request.viewportWidth, request.viewportHeight));
    const bare = bareLines(await evaluate(cdp, sessionId, READ_BARE).catch(() => null));
    const snapshot = snapshotValue && typeof snapshotValue === 'object'
      ? snapshotValue as { title?: string; url?: string; text?: string }
      : {};
    return {
      title: String(snapshot.title ?? ''),
      url: String(snapshot.url ?? pageUrl),
      viewport: { width: request.viewportWidth, height: request.viewportHeight },
      snapshot: bound(String(snapshot.text ?? '')),
      screenshotPath,
      ...(bare.length ? { measured: bare } : {}),
    };
  });
};

export async function runWorkspacePageScenario(input: {
  workspaceRoot: string;
  relativePath: string;
  steps: BrowserInspectStep[];
  selectors: string[];
  viewportWidth?: number;
  viewportHeight?: number;
  browserBin?: string | null;
  signal?: AbortSignal;
}): Promise<PageProbe> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const page = resolveWorkspacePage(workspaceRoot, input.relativePath);
  if (!page.ok) {
    throw new Error(`verification page is not a readable workspace file (${page.recovery.reason})`);
  }
  const browserBin = input.browserBin ?? resolveHostBrowserBin();
  if (!browserBin) {
    throw new Error('no host browser is available; set KARKEDIKHA_BROWSER_BIN');
  }
  const outputDir = browserOutputDir(workspaceRoot);
  return withInspectedPage({
    workspaceRoot,
    relativePath: page.recovery.selected ?? input.relativePath.replace(/^\/+/, ''),
    viewportWidth: Math.min(Math.max(Number(input.viewportWidth) || 1280, 320), 1920),
    viewportHeight: Math.min(Math.max(Number(input.viewportHeight) || 800, 480), 1200),
    steps: [],
    outputDir,
    screenshotName: 'scenario.png',
    browserBin,
  }, input.signal, async (cdp, sessionId) => {
    const before = await collectPageProbe(cdp, sessionId, input.selectors);
    for (const step of input.steps) {
      await applyStep(cdp, sessionId, step);
    }
    const probe = await collectPageProbe(cdp, sessionId, input.selectors);
    return {
      ...probe,
      startedUrl: before.url,
      loadMarkerAtStart: before.loadMarker,
    };
  });
}

export async function runWorkspacePageInspection(input: {
  workspaceRoot: string;
  relativePath: string;
  /** A live page on this machine (loopback, or an explicitly allowed host). */
  url?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  steps?: BrowserInspectStep[];
  screenshotName?: string;
  runner?: BrowserInspectionRunner;
  browserBin?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<BrowserInspectionResult> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const browserBin = input.browserBin ?? resolveHostBrowserBin();
  if (!browserBin) {
    throw new Error('no host browser is available; set KARKEDIKHA_BROWSER_BIN');
  }
  const outputDir = browserOutputDir(workspaceRoot);
  const width = Math.min(Math.max(Number(input.viewportWidth) || 1280, 320), 1920);
  const height = Math.min(Math.max(Number(input.viewportHeight) || 800, 480), 1200);
  const screenshotName = (input.screenshotName ?? `inspect-${width}x${height}-${Date.now()}.png`).replace(/[^\w.-]/g, '_');
  const runner = input.runner ?? defaultBrowserInspectionRunner;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let absoluteUrl: string | undefined;
  // Live run 2026-12-10 (tools suite T12): a model put "http://127.0.0.1:4777/" in `path`. A web address there is the page's url; it
  // goes through the same host check below, so nothing new becomes reachable.
  const urlInput = input.url ?? (/^https?:\/\//i.test(input.relativePath.trim()) ? input.relativePath.trim() : undefined);
  let relativePath = urlInput && !input.url ? '' : input.relativePath.replace(/^\/+/, '');
  if (urlInput) {
    const live = resolveLivePageUrl(urlInput);
    if (!live.ok) throw new Error(live.reason);
    absoluteUrl = live.url;
  } else {
    const page = resolveWorkspacePage(workspaceRoot, input.relativePath);
    if (!page.ok) {
      throw new Error(`inspect_page path is not a readable workspace file (${page.recovery.reason})`);
    }
    relativePath = page.recovery.selected ?? relativePath;
  }

  try {
    return await runner({
      workspaceRoot,
      relativePath,
      ...(absoluteUrl ? { absoluteUrl } : {}),
      viewportWidth: width,
      viewportHeight: height,
      steps: input.steps ?? [],
      outputDir,
      screenshotName,
      browserBin,
    }, controller.signal);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
  }
}
