import { configureWhereabouts, phoneIsIn } from '../../../../core/runtime/whereabouts';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TURN } from '../../../../core/shared/wireTypes';
import type { DesktopSession, StagedForSend } from './desktopSession';
import type { DesktopActivityEvent, MobileAccessMode, MobilePairingView } from '../ipc';
import { PairingStore, formatPairingCode, type PairedDevice } from './mobilePairing';
import { DEFAULT_PAIR_LIMITS, PairAttemptLimiter, type PairLimits } from './mobileRateLimit';
import {
  BASE_SECURITY_HEADERS,
  PAGE_CSP,
  PAGE_PERMISSIONS_POLICY,
  clientAddress,
  hasContentType,
  isAllowedHost,
  isFunnelRequest,
  isLoopbackAddress,
  isSecureRequest,
  originAllowed,
} from './mobileHttpGuards';
import { MobileAssets, defaultMobileAssetsDir, phoneAppIn } from './mobileAssets';
import { PhoneUpdates } from './phoneUpdates';
import { phoneModelGet, phoneModelPost } from './mobileModel';
import { detectSecureLink, pickLanAddress, type SecureLinkStatus } from './mobileTailscale';
import { PhonePlanTracker, phoneEvent, phoneState, type PhoneState } from './mobileState';
import { PhoneAlerts } from './phoneAlerts';
import { PhoneHands } from './phoneHands';
import { calledPandesh, WAKE_MOST_BYTES } from './phoneWake';
import { appLive, LIVE_SOON_MS, LIVE_STEP_MS, liveUrgent, type AppLive } from './phoneLive';
import { isCredentialFilePath } from '../../../../core/platform/credentialStore';

export interface MobileServerOptions {
  port?: number;
  host?: string;
  dataDir: string;
  session: DesktopSession;
  /** Who may reach the server, as the owner set it (reported in the pairing view). */
  access?: MobileAccessMode;
  onClientsChanged?: (count: number) => void;
  log?: (message: string) => void;
  /** The phone app's files (default: renderer/mobile of this build). */
  assetsDir?: string;
  /** More host names to accept besides addresses and local names (KARKEDIKHA_MOBILE_ALLOWED_HOSTS). */
  extraAllowedHosts?: string[];
  pairLimits?: PairLimits;
  /** Added to every refused pairing, so guessing is slow even within the limits. */
  pairFailureDelayMs?: number;
  /** Finds the Tailscale HTTPS link (tests replace it). */
  secureLink?: (port: number) => Promise<SecureLinkStatus>;
  now?: () => number;
  /** Reaches the push services for alerts on the phone (tests replace it). */
  pushFetch?: typeof fetch;
}

/** What the tray and the host log need: synchronous, no Tailscale lookup. */
export interface MobilePairingInfo {
  code: string;
  port: number;
  ip: string;
  url: string;
  pairedCount: number;
  connectedClients: number;
  /** True only while the HTTP server is actually bound; a pairing code exists either way. */
  listening: boolean;
}

/** The phone never sees Kandev's own identifiers or addresses. */
/** What the phone lists: at work or waiting for the person, stuck within a week, ended within a day. The rest is "older" (2026-12-25: 71 stood there, back to November). */
export function isCurrentStory(s: { status?: string; phase?: string; updatedAt?: string; pendingApprovals?: unknown[] }, now: number): boolean {
  if (['implementing', 'review', 'validation', 'merge_queue'].includes(String(s.status)) || s.pendingApprovals?.length) return true;
  if (s.phase === 'stopped') return false; // closed by the person; Resume waits under "older"
  const age = now - Date.parse(s.updatedAt ?? '');
  return !Number.isFinite(age) || age < (s.status === 'done' ? 1 : 7) * 86_400_000;
}

function stripKandevInternals(story: any): any {
  if (!story || typeof story !== 'object') return story;
  const { kandevTaskId: _omit, ...rest } = story;
  return rest;
}

/**
 * The phone's view of a turn receipt: the file's own name and a plain-words change, never a path.
 * Mirrors resultModel.fileChanges (the PC screen): one row per file, a moved file is the file at its new place,
 * and the undo id is there only when the PC can still put that file back.
 */
export type PhoneReceiptChange = 'created' | 'changed' | 'moved';
export interface PhoneReceiptFile { name: string; change: PhoneReceiptChange; undoId: string | null }
/** One file with its place on the PC, for the server's own use only (the file view reads it); the phone never sees a path. */
interface PhoneReceiptEntry extends PhoneReceiptFile { path: string }
export interface PhoneReceipt { attemptId: string; messageId: string | null; files: PhoneReceiptFile[] }

/** The file's own name: the last segment of either separator, never the folder it sits in. */
const phoneFileLeaf = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
/** One file of a change, keyed so "a/B" and "a\B" and the case are the same file. */
const phoneFileKey = (p: string): string => p.replace(/\//g, '\\').toLowerCase();

/**
 * The files of a turn receipt with their places on the PC, in the order the page shows them. The paths stay here:
 * the phone server's file view reads them, and the phone itself only ever sees phoneReceiptFiles below.
 */
function phoneReceiptEntries(evidence: any): PhoneReceiptEntry[] {
  const movedTo = new Set<string>();
  const moves = Array.isArray(evidence?.filesMoved) ? evidence.filesMoved : [];
  for (const m of moves) if (m && typeof m.to === 'string' && m.to) movedTo.add(phoneFileKey(m.to));
  const offers = Array.isArray(evidence?.undo) ? evidence.undo : [];
  const undoIdFor = (p: string): string | null => {
    const key = phoneFileKey(p);
    const offer = offers.find((u: any) => u && typeof u.path === 'string' && phoneFileKey(u.path) === key);
    return offer && typeof offer.id === 'string' ? offer.id : null;
  };
  const seen = new Set<string>();
  const out: PhoneReceiptEntry[] = [];
  const add = (p: unknown, how: PhoneReceiptChange): void => {
    if (typeof p !== 'string' || !p) return;
    const key = phoneFileKey(p);
    if (seen.has(key)) return;
    seen.add(key);
    const name = phoneFileLeaf(p);
    if (!name) return;
    out.push({ path: p, name, change: how === 'changed' && movedTo.has(key) ? 'moved' : how, undoId: undoIdFor(p) });
  };
  for (const p of Array.isArray(evidence?.filesCreated) ? evidence.filesCreated : []) add(p, 'created');
  for (const p of Array.isArray(evidence?.filesModified) ? evidence.filesModified : []) add(p, 'changed');
  // A move recorded only as a move still gets its row (a real receipt also lists it in filesModified, where the movedTo check above catches it).
  for (const m of moves) if (m && typeof m.to === 'string' && m.to) add(m.to, 'moved');
  return out;
}

function phoneReceiptFiles(evidence: any): PhoneReceiptFile[] {
  return phoneReceiptEntries(evidence).map((entry) => ({ name: entry.name, change: entry.change, undoId: entry.undoId }));
}

/** One receipt for the phone: the answer that made it, and its files as the page shows them. Nothing else travels. */
function phoneReceiptView(receipt: any): PhoneReceipt {
  return {
    attemptId: String(receipt?.attemptId ?? ''),
    messageId: typeof receipt?.messageId === 'string' ? receipt.messageId : null,
    files: phoneReceiptFiles(receipt?.evidence),
  };
}

/**
 * Which address the phone server listens on. The real install (its own profile under %LOCALAPPDATA%\KarkeDikha\desktop)
 * listens on the LAN so a phone can pair, unless the owner chose "Tailscale only": then it listens on loopback and only
 * the local `tailscale serve` proxy reaches it. Every other instance — smoke tests, the audit harness, a build run from a
 * scratch folder with its own profile — listens on loopback only. A LAN listener from a new program path makes Windows
 * Firewall ask "allow access?" again for every test build (2026-11-07: one prompt per remediation build), and a test
 * instance has no business being reachable from the network.
 */
export function defaultMobileHost(
  env: NodeJS.ProcessEnv,
  dataDir: string,
  realDesktopDataDir: string,
  access: MobileAccessMode = 'off',
): string {
  if (env.KARKEDIKHA_MOBILE_HOST?.trim()) return env.KARKEDIKHA_MOBILE_HOST.trim();
  if (env.KARKEDIKHA_DESKTOP_SMOKE_MODE === '1') return '127.0.0.1';
  const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  if (norm(dataDir) !== norm(realDesktopDataDir)) return '127.0.0.1';
  return access === 'lan' ? '0.0.0.0' : '127.0.0.1';
}

/** The saved access mode, or the default when the preference holds something else. */
export function parseMobileAccess(value: unknown): MobileAccessMode {
  return value === 'lan' || value === 'tailscale' ? value : 'off';
}

const COOKIE = 'kkd_session';
const SESSION_COOKIE_MAX_AGE_S = 90 * 24 * 60 * 60;
/** How long a file waits for its message, and how many may wait. */
const PHONE_FILE_MS = 60 * 60_000;
const MAX_PHONE_FILES = 15;
const MAX_JSON_BYTES = 64 * 1024;
/** The phone's view of one receipt file: at most this much text, and at most this much for a picture or PDF. */
const RECEIPT_TEXT_MAX_CHARS = 200_000;
const RECEIPT_BINARY_MAX_BYTES = 15 * 1024 * 1024;
/** A text file is read at most this far into memory; a bigger one shows only its beginning, said plainly. */
const RECEIPT_TEXT_READ_BYTES = 1024 * 1024;
/** Only these raster pictures cannot run script, so only they are shown inline as pictures (the artifacts route says the same). */
const RECEIPT_IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** Kinds of text the phone's view shows as text: never run, never rendered as HTML, wrapped as the page wraps them. */
const RECEIPT_TEXT_EXTS = new Set([
  'txt', 'text', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'log',
  'html', 'htm', 'xhtml', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'rb', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'swift', 'php', 'pl',
  'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'yml', 'yaml', 'xml', 'toml', 'ini',
  'cfg', 'conf', 'properties', 'sql', 'r', 'lua', 'dart', 'groovy', 'gradle', 'tf', 'hcl',
  'diff', 'patch', 'dockerfile', 'makefile', 'gitignore', 'gitattributes', 'editorconfig',
]);
/** 45 s of 16 kHz 16-bit mono is 1.4 MB; a 48 kHz float recording of the same length is under 9 MB. */
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 20_000;
const PING_MS = 15_000;
const TOKEN_FLUSH_MS = 120;
const STATE_DEBOUNCE_MS = 200;
const SECURE_LINK_CACHE_MS = 15_000;
/** A message that cannot be taken says so within this time; after it, it is being worked on. */
const LATER_ACK_MS = 2_000;
const SUBMISSION_MEMORY_MS = 10 * 60_000;
const MAX_SUBMISSIONS = 200;
/** How often the notices kept during quiet hours are let out again (a no-op while the window is still on). */
const HELD_RELEASE_MS = 60_000;
/** The longest the app's question waits for an alert. */
const APP_WAIT_S = 55;

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type SubmitOutcome = { ok: true; [k: string]: unknown } | { ok: false; status: number; error: string };

export class MobileServer {
  private server: http.Server | null = null;
  private readonly pairing: PairingStore;
  private readonly limiter: PairAttemptLimiter;
  private readonly assets: MobileAssets;
  private readonly assetsDir: string;
  private wakeBusy = false;
  /** What the chat wants from the app on a phone. */
  private readonly hands: PhoneHands;
  private readonly updates: PhoneUpdates;
  private readonly streams = new Map<http.ServerResponse, { deviceId: string; ping: NodeJS.Timeout }>();
  private readonly activeSockets: Set<import('node:net').Socket> = new Set();
  private readonly options: MobileServerOptions;
  /** The configured port, or the one the system picked for port 0 once listening. */
  private port: number;
  private readonly host: string;
  private readonly session: DesktopSession;
  private readonly now: () => number;
  private unsubscribeSession: (() => void) | null = null;
  /** The plan of the job running now, kept while no phone is connected, so a page opened mid-job shows it at once. */
  private readonly planTracker = new PhonePlanTracker();
  private readonly tokenBuffer = new Map<string, string>();
  private readonly tokenChats = new Map<string, string>();
  private tokenTimer: NodeJS.Timeout | null = null;
  private stateTimer: NodeJS.Timeout | null = null;
  /** What the apps were told last about the running job, and when they are told again. */
  private live: AppLive | null = null;
  private liveTimer: { at: number; timer: NodeJS.Timeout } | null = null;
  /** Lets the notices kept during quiet hours out again, regularly; does nothing while the window is on or nothing is kept. */
  private heldTimer: NodeJS.Timeout | null = null;
  private readonly submissions = new Map<string, { at: number; outcome: Promise<SubmitOutcome> }>();
  private secureCache: { at: number; value: SecureLinkStatus } | null = null;

  /** Notices on the phones that asked for them. */
  public readonly alerts: PhoneAlerts;

  constructor(options: MobileServerOptions) {
    this.options = options;
    this.port = options.port ?? 3030;
    this.host = options.host ?? '127.0.0.1';
    this.session = options.session;
    this.now = options.now ?? Date.now;
    configureWhereabouts(options.dataDir);
    this.pairing = new PairingStore(PairingStore.fileIn(options.dataDir), this.now);
    this.alerts = new PhoneAlerts(PhoneAlerts.fileIn(options.dataDir), { fetchFn: options.pushFetch, now: this.now, log: (m) => this.log(m) });
    this.limiter = new PairAttemptLimiter(options.pairLimits ?? DEFAULT_PAIR_LIMITS, this.now);
    this.assetsDir = options.assetsDir ?? defaultMobileAssetsDir();
    this.updates = new PhoneUpdates(this.assetsDir, options.dataDir, this.now);
    this.hands = new PhoneHands({
      report: async (p) => { await this.session.reportPhones?.(p); }, take: (ms) => this.session.takePhoneAsks(ms), answer: (a) => this.session.answerPhoneAsk(a),
      wake: () => this.alerts.endWaiting(), now: this.now, log: (m) => this.log(m),
    });
    this.assets = new MobileAssets(this.assetsDir);
    // Only the count, so the drop can be confirmed after an upgrade; never a token or a code.
    const dropped = this.pairing.droppedOldLogins;
    if (dropped > 0) this.log(`[MOBILE] dropped ${dropped} phone login${dropped === 1 ? '' : 's'} from an older build`);
  }

  private log(message: string): void {
    if (typeof this.options.log === 'function') {
      this.options.log(message);
    }
  }

  /** The PC's address on the home network, or loopback when it has none. */
  public getPrimaryIp(): string {
    return pickLanAddress() ?? '127.0.0.1';
  }

  private listensOnNetwork(): boolean {
    return this.host === '0.0.0.0' || this.host === '::';
  }

  /**
   * The line the host log records for a started server: where it listens, never the pairing code. The code pairs a
   * phone from the LAN; written into desktop-host.log on every start it was readable by any local process and by
   * Pandesh's own file tools (Build 161 audit).
   */
  public static logLine(info: Pick<MobilePairingInfo, 'ip' | 'port'>): string {
    return `Pandesh Mobile server running at http://${info.ip}:${info.port}/ (pairing code shown in the app, not logged)`;
  }

  /** The receipts of the conversation the PC is showing; empty while there is none, and from a PC that has no receipts. */
  private async shownReceipts(): Promise<any[]> {
    try {
      const snap = this.session.snapshot();
      const id = snap.selectedConversationId;
      if (!id) return [];
      const r = await this.session.household('receiptList', { id }) as { receipts?: unknown } | undefined;
      return Array.isArray(r?.receipts) ? r.receipts : [];
    } catch {
      this.log('[MOBILE] receipts unavailable on this PC; the phone gets an empty list');
      return [];
    }
  }

  /**
   * The content of one file of one receipt, for the phone's view. It takes the answer's id and the file's number
   * in its list, never a path, and answers only from the conversation the PC is showing: an id or a number from
   * anywhere else is a plain 404. A file that holds keys or passwords is not given out; a file that is gone says
   * so in words. The whole path never reaches the phone, not even in an error. At most 200,000 characters of a
   * text and 15 MB of a picture or PDF; a bigger one is refused, not streamed out.
   */
  private async serveReceiptFile(req: http.IncomingMessage, res: http.ServerResponse, attemptId: string, index: number): Promise<void> {
    const notHere = { error: 'Pandesh cannot find that file on this PC.' };
    const gone = { error: 'The file is no longer on the PC.' };
    const receipts = await this.shownReceipts();
    const receipt = receipts.find((r) => r && r.attemptId === attemptId);
    const entries = receipt ? phoneReceiptEntries(receipt.evidence) : [];
    const entry = Number.isInteger(index) && index >= 0 && index < entries.length ? entries[index] : null;
    if (!entry) { this.json(res, 404, notHere); return; }
    if (isCredentialFilePath(entry.path)) {
      this.json(res, 403, { error: 'That file holds passwords or keys, so Pandesh does not send it.' });
      return;
    }
    let size = 0;
    try {
      const stat = await fs.promises.stat(entry.path);
      if (!stat.isFile()) { this.json(res, 404, notHere); return; }
      size = stat.size;
    } catch {
      this.json(res, 404, gone);
      return;
    }
    const leaf = entry.path.split(/[\\/]/).pop() || '';
    const dot = leaf.lastIndexOf('.');
    // "Dockerfile" and "makefile" have no ending: the name says it.
    const ext = (dot >= 0 ? leaf.slice(dot + 1) : leaf).toLowerCase();
    const imageMime = RECEIPT_IMAGE_MIME[ext];
    if (imageMime || ext === 'pdf') {
      const mime = imageMime || 'application/pdf';
      if (size > RECEIPT_BINARY_MAX_BYTES) {
        this.json(res, 413, { error: 'That file is larger than 15 MB, so Pandesh does not send it to the phone.' });
        return;
      }
      let bytes: Buffer;
      try {
        bytes = await fs.promises.readFile(entry.path);
      } catch {
        this.json(res, 404, gone);
        return;
      }
      // The same headers the artifacts route uses: a raster picture or a PDF only, sandboxed, never run.
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': bytes.length,
        'Content-Disposition': 'inline',
        'Content-Security-Policy': "sandbox; default-src 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
      return;
    }
    if (RECEIPT_TEXT_EXTS.has(ext)) {
      let text = '';
      let truncated = false;
      try {
        const handle = await fs.promises.open(entry.path, 'r');
        try {
          const buf = Buffer.alloc(Math.min(size, RECEIPT_TEXT_READ_BYTES));
          const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
          truncated = size > RECEIPT_TEXT_READ_BYTES;
          text = buf.subarray(0, bytesRead).toString('utf8');
        } finally {
          await handle.close();
        }
      } catch {
        this.json(res, 404, gone);
        return;
      }
      if (text.length > RECEIPT_TEXT_MAX_CHARS) {
        text = text.slice(0, RECEIPT_TEXT_MAX_CHARS);
        truncated = true;
      }
      this.json(res, 200, { kind: 'text', name: entry.name, text, truncated });
      return;
    }
    // Anything else: the page says so in plain words; the file is never sent as bytes and never run.
    this.json(res, 200, { kind: 'other', name: entry.name });
  }

  /** What the phone shows, with the version of the page this build serves: an app that stayed open loads the new one. */
  private phoneState(): PhoneState & { shell: string } {
    const snapshot = this.session.snapshot();
    const state = phoneState(snapshot);
    return { ...state, plan: this.planTracker.currentFor({ running: state.running, requestId: snapshot.requestId, attemptId: state.attemptId }), shell: this.assets.shellVersion() };
  }

  public getPairingInfo(): MobilePairingInfo {
    // A loopback-only instance is not reachable from a phone; do not advertise a LAN address it does not listen on.
    const ip = this.listensOnNetwork() ? this.getPrimaryIp() : this.host;
    const code = formatPairingCode(this.pairing.currentCode().code);
    return {
      code,
      port: this.port,
      ip,
      url: this.listensOnNetwork() ? `http://${ip}:${this.port}/?pair=${code}` : '',
      pairedCount: this.pairing.list().length,
      connectedClients: this.streams.size,
      listening: this.isRunning(),
    };
  }

  /** Everything the PC's Phone card shows. Looks up the Tailscale link (cached for a few seconds). */
  public async getPairingView(): Promise<MobilePairingView> {
    const info = this.getPairingInfo();
    const { expiresAt } = this.pairing.currentCode();
    const secure = await this.secureLinkStatus();
    const paused = this.limiter.pausedUntilMs();
    return {
      code: info.code,
      codeExpiresAt: new Date(expiresAt).toISOString(),
      port: info.port,
      ip: info.ip,
      url: info.url,
      secureUrl: secure.state === 'ready' && secure.url ? `${secure.url}?pair=${info.code}` : null,
      secure,
      localUrl: `http://127.0.0.1:${this.port}/`,
      access: this.options.access ?? (this.listensOnNetwork() ? 'lan' : 'tailscale'),
      pairedCount: info.pairedCount,
      connectedClients: info.connectedClients,
      listening: info.listening,
      devices: this.pairedDevices(),
      pairingPausedUntil: paused ? new Date(paused).toISOString() : null,
    };
  }

  public rotateCode(): void {
    this.pairing.rotateCode();
  }

  /** The paired phones, without a Tailscale lookup (also while phone access is off). */
  public pairedDevices(): MobilePairingView['devices'] {
    const connected = new Set([...this.streams.values()].map((s) => s.deviceId));
    return this.pairing.list().map((d) => ({ ...d, connected: connected.has(d.id) }));
  }

  /** Forgets one phone (or 'all') and closes its live connection at once. */
  public forgetDevice(id: string): number {
    const removed = this.pairing.forget(id);
    if (removed.length) {
      this.alerts.turnOff(removed); this.hands.gone(removed);
      for (const [res, s] of this.streams) if (removed.includes(s.deviceId)) this.endStream(res);
      this.log(`[MOBILE] forgot ${removed.length} paired phone(s)`);
    }
    return removed.length;
  }

  /** Pairing was paused after too many wrong codes; the owner allows it again. */
  public resumePairing(): void {
    this.limiter.resume();
  }

  private async secureLinkStatus(): Promise<SecureLinkStatus> {
    const t = this.now();
    if (this.secureCache && t - this.secureCache.at < SECURE_LINK_CACHE_MS) return this.secureCache.value;
    const probe = this.options.secureLink ?? ((port: number) => detectSecureLink(port));
    let value: SecureLinkStatus;
    try {
      value = await probe(this.port);
    } catch {
      value = { state: 'error', url: null, detail: 'Could not read the Tailscale settings on this PC.' };
    }
    this.secureCache = { at: t, value };
    return value;
  }

  public async start(): Promise<void> {
    if (this.server) return;

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => this.fail(req, res, err));
    });

    // Session events go to the phones as they happen (tokens batched, state coalesced).
    this.unsubscribeSession = this.session.onEvent((event: DesktopActivityEvent) => this.onSessionEvent(event));

    // Notices kept during quiet hours go out once the window is over; while it is on or nothing is kept this writes nothing.
    if (!this.heldTimer) {
      this.heldTimer = setInterval(() => {
        this.alerts.releaseHeld().catch((err) => this.log(`[MOBILE] held alerts not released: ${err instanceof Error ? err.message : String(err)}`));
      }, HELD_RELEASE_MS);
      this.heldTimer.unref?.();
    }

    this.server.on('connection', (socket) => {
      this.activeSockets.add(socket);
      socket.on('close', () => {
        this.activeSockets.delete(socket);
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        this.server!.once('error', reject);
        this.server!.listen(this.port, this.host, () => {
          this.server!.off('error', reject);
          const address = this.server!.address();
          if (address && typeof address === 'object') this.port = address.port;
          resolve();
        });
      });
    } catch (err) {
      // Port taken or address gone: leave nothing half-started, so a later start can try again.
      this.stop();
      throw err;
    }
  }

  public isRunning(): boolean {
    return this.server !== null && Boolean(this.server.listening);
  }

  public stop(): void {
    this.hands.stop(); this.alerts.endWaiting();
    if (this.unsubscribeSession) {
      this.unsubscribeSession();
      this.unsubscribeSession = null;
    }
    if (this.tokenTimer) clearTimeout(this.tokenTimer);
    if (this.stateTimer) clearTimeout(this.stateTimer);
    if (this.liveTimer) clearTimeout(this.liveTimer.timer);
    this.liveTimer = null; this.live = null;
    if (this.heldTimer) clearInterval(this.heldTimer);
    this.tokenTimer = null;
    this.stateTimer = null;
    this.heldTimer = null;
    this.tokenBuffer.clear();
    for (const [res, s] of this.streams) {
      clearInterval(s.ping);
      try { res.destroy(); } catch { /* ignore */ }
    }
    this.streams.clear();

    for (const socket of this.activeSockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.activeSockets.clear();

    if (this.server) {
      try {
        if (typeof (this.server as any).closeAllConnections === 'function') {
          (this.server as any).closeAllConnections();
        }
      } catch { /* ignore */ }
      try { this.server.close(); } catch { /* ignore */ }
      this.server = null;
    }
    this.pairing.flush();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Live updates (Server-Sent Events)

  private send(res: http.ServerResponse, event: string, data: unknown): void {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.endStream(res);
    }
  }

  private broadcast(event: string, data: unknown): void {
    for (const res of [...this.streams.keys()]) this.send(res, event, data);
  }

  private currentPhoneState(): unknown {
    try {
      return this.phoneState();
    } catch {
      return null;
    }
  }

  private onSessionEvent(event: DesktopActivityEvent): void {
    // The plan of the running job is noted even while no phone is connected, so a page opened, reloaded or
    // reconnected in the middle of the job finds it in the state it is handed at once, not only at the next change.
    this.planTracker.note(event);
    if (event.kind !== 'token') this.scheduleLive();
    if (this.streams.size === 0) return;
    if (event.kind === 'token') {
      if (!event.text) return;
      const key = event.attemptId ?? '';
      this.tokenBuffer.set(key, (this.tokenBuffer.get(key) ?? '') + event.text);
      if (event.conversationId) this.tokenChats.set(key, event.conversationId);
      if (!this.tokenTimer) this.tokenTimer = setTimeout(() => this.flushTokens(), TOKEN_FLUSH_MS);
      return;
    }
    // Tokens first, so a reply's last words arrive before its result.
    this.flushTokens();
    this.broadcast('activity', phoneEvent(event));
    this.scheduleState();
  }

  private flushTokens(): void {
    if (this.tokenTimer) clearTimeout(this.tokenTimer);
    this.tokenTimer = null;
    for (const [attemptId, text] of this.tokenBuffer) this.broadcast('token', { attemptId, text, ...(this.tokenChats.has(attemptId) ? { conversationId: this.tokenChats.get(attemptId) } : {}) });
    this.tokenBuffer.clear(); this.tokenChats.clear();
  }

  private liveNow(): AppLive | null {
    try { return appLive(this.phoneState()); } catch { return null; }
  }
  /** The apps hear of a question or the end of a job at once, of the next step after a few seconds. No app waits: nothing is done. */
  private scheduleLive(): void {
    if (!this.alerts.someoneWaits()) return;
    const now = this.liveNow(); if (!now || now.mark === this.live?.mark) return;
    const at = this.now() + (liveUrgent(this.live, now) ? LIVE_SOON_MS : LIVE_STEP_MS);
    if (this.liveTimer) { if (this.liveTimer.at <= at) return; clearTimeout(this.liveTimer.timer); }
    const timer = setTimeout(() => { this.liveTimer = null; this.alerts.endWaiting(); }, at - this.now()); timer.unref?.();
    this.liveTimer = { at, timer };
  }

  private scheduleState(): void {
    if (this.stateTimer || this.streams.size === 0) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      const state = this.currentPhoneState();
      if (state) this.broadcast('state', state);
    }, STATE_DEBOUNCE_MS);
  }

  private endStream(res: http.ServerResponse): void {
    const s = this.streams.get(res);
    if (!s) return;
    clearInterval(s.ping);
    this.streams.delete(res);
    try { res.end(); } catch { /* ignore */ }
    this.log('[MOBILE] SSE disconnected');
    this.options.onClientsChanged?.(this.streams.size);
  }

  private openStream(req: http.IncomingMessage, res: http.ServerResponse, device: PairedDevice): void {
    req.socket.setKeepAlive(true, 30_000);
    req.socket.setNoDelay(true);
    req.socket.setTimeout(0);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    // Heartbeat as a real event, so the page can tell a silent dead connection from a quiet one.
    const ping = setInterval(() => this.send(res, 'ping', { t: this.now() }), PING_MS);
    this.streams.set(res, { deviceId: device.id, ping });
    this.send(res, 'hello', { serverTime: new Date(this.now()).toISOString(), device: { id: device.id, name: device.name }, secure: isSecureRequest(req) });
    const state = this.currentPhoneState();
    if (state) this.send(res, 'state', state);
    this.log('[MOBILE] SSE connected');
    this.options.onClientsChanged?.(this.streams.size);
    const close = () => this.endStream(res);
    req.on('close', close);
    res.on('close', close);
    res.on('error', close);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Request plumbing

  private fail(_req: http.IncomingMessage, res: http.ServerResponse, err: unknown): void {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : 'Something went wrong on the PC.';
    if (!(err instanceof HttpError)) this.log(`[MOBILE] request failed: ${err instanceof Error ? err.message : String(err)}`);
    try {
      if (!res.headersSent) {
        this.json(res, status, { error: message }, status === 413 ? { Connection: 'close' } : undefined);
      } else {
        res.end();
      }
    } catch { /* ignore */ }
  }

  private json(res: http.ServerResponse, status: number, body: unknown, extra?: http.OutgoingHttpHeaders): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(payload),
      ...extra,
    });
    res.end(payload);
  }

  private readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > limit) {
        reject(new HttpError(413, 'That is too large to send.'));
        req.resume();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let failed = false;
      req.on('data', (c: Buffer) => {
        if (failed) return;
        size += c.length;
        if (size > limit) {
          failed = true;
          reject(new HttpError(413, 'That is too large to send.'));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
      req.on('error', (e) => { if (!failed) reject(e); });
    });
  }

  private async readJson(req: http.IncomingMessage): Promise<any> {
    if (!hasContentType(req, 'application/json')) throw new HttpError(415, 'Send JSON (Content-Type: application/json).');
    const raw = (await this.readBody(req, MAX_JSON_BYTES)).toString('utf8');
    if (!raw.trim()) return {};
    try {
      const value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : {};
    } catch {
      throw new HttpError(400, 'That request is not valid JSON.');
    }
  }

  private sessionToken(req: http.IncomingMessage): string | null {
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return null;
    const match = cookieHeader.match(/(?:^|;\s*)kkd_session=([^;]+)/);
    if (!match || !match[1]) return null;
    try {
      return decodeURIComponent(match[1].trim());
    } catch {
      return null;
    }
  }

  private sessionCookie(req: http.IncomingMessage, token: string, maxAgeSeconds = SESSION_COOKIE_MAX_AGE_S): string {
    // Strict: only this app's own pages send it. Secure when the phone reached us over HTTPS (tailscale serve).
    return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${isSecureRequest(req) ? '; Secure' : ''}`;
  }

  private serveAsset(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const asset = this.assets.get(pathname);
    if (!asset) {
      this.json(res, 404, { error: 'The phone app files are missing from this Pandesh build.' });
      return;
    }
    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': asset.type,
      'Cache-Control': 'no-cache',
      ETag: asset.etag,
    };
    if (asset.isPage) {
      headers['Content-Security-Policy'] = PAGE_CSP;
      headers['Permissions-Policy'] = PAGE_PERMISSIONS_POLICY;
    }
    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': asset.body.length });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  }

  private sanitizeDownloadFilename(name: string): string {
    const stripped = String(name || '').replace(/[\x00-\x1f\\/:*?"<>|]+/g, '_').trim();
    return (stripped.length > 0 ? stripped : 'document').slice(0, 200);
  }

  /** RFC 6266 / RFC 8187: quoted ASCII fallback plus `filename*` carrying the real UTF-8 name when it is not plain ASCII. */
  private attachmentDisposition(title: string): string {
    // Drop DEL (missed by the control-character filter) and any lone surrogate the 200-unit cut may have left,
    // which would make encodeURIComponent throw.
    const name = this.sanitizeDownloadFilename(title)
      .replace(/\x7f/g, '_')
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_');
    const fallback = name.replace(/[^\x20-\x7e]|%/g, '_');
    if (fallback === name) return `attachment; filename="${name}"`;
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }

  /** Single `bytes=` range per RFC 9110 §14. Returns null to ignore the header (serve the whole body). */
  private parseByteRange(header: string, size: number): { start: number; end: number } | 'unsatisfiable' | null {
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m || (m[1] === '' && m[2] === '')) return null; // malformed or multi-range: ignored, not an error
    if (m[1] === '') {
      const suffix = Number(m[2]);
      if (suffix === 0 || size === 0) return 'unsatisfiable';
      return { start: Math.max(0, size - suffix), end: size - 1 };
    }
    const start = Number(m[1]);
    const end = m[2] === '' ? size - 1 : Number(m[2]);
    if (m[2] !== '' && end < start) return null; // invalid range spec: ignored
    if (start >= size) return 'unsatisfiable';
    return { start, end: Math.min(end, size - 1) };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Sending a message: idempotent per client message id, and never left waiting behind running work.

  private submitOnce(id: string | null, run: () => Promise<SubmitOutcome>): Promise<SubmitOutcome> {
    const t = this.now();
    for (const [key, entry] of this.submissions) if (t - entry.at > SUBMISSION_MEMORY_MS) this.submissions.delete(key);
    if (id) {
      const seen = this.submissions.get(id);
      if (seen) return seen.outcome.then((o) => (o.ok ? { ...o, repeated: true } : o));
    }
    const outcome = run();
    if (id) {
      this.submissions.set(id, { at: t, outcome });
      // Not sent is not done: "Try again" with the same id gave the old error back for ever (25 Dec 2026). A sent one is never sent twice.
      void outcome.then((o) => { if (!o.ok && this.submissions.get(id)?.outcome === outcome) this.submissions.delete(id); });
      while (this.submissions.size > MAX_SUBMISSIONS) {
        const oldest = this.submissions.keys().next().value;
        if (oldest === undefined) break;
        this.submissions.delete(oldest);
      }
    }
    return outcome;
  }

  /** Files the phone has sent up for its next message. Never in the PC's composer; gone after an hour or when they are taken away. */
  private readonly phoneFiles = new Map<string, { file: StagedForSend; at: number }>();
  private dropPhoneFiles(ids: readonly string[]): void {
    const gone = ids.flatMap((id) => { const f = this.phoneFiles.get(id); this.phoneFiles.delete(id); return f ? [f.file] : []; });
    if (gone.length) { try { this.session.releaseOwnedAttachments(gone); } catch { /* the staging folder is emptied at the next start */ } }
  }

  /** `chat`: the chat the person wrote it in. It goes there, also when the PC has opened another one meanwhile. */
  private async runSubmit(text: string, voiceTurnId: string | undefined, workerId: string | undefined, fileIds: readonly string[] = [], chat?: string): Promise<SubmitOutcome> {
    try {
      const session = this.session as DesktopSession & { isBusy?: () => boolean };
      if (fileIds.length) {
        const files = fileIds.map((id) => this.phoneFiles.get(id)?.file);
        if (files.some((f) => !f)) return { ok: false, status: 409, error: 'A file is no longer on the PC. Attach it again.' };
        const staged = files as StagedForSend[]; const busy = typeof session.isBusy === 'function' && session.isBusy();
        const sending = this.session.submitTask(text, workerId, voiceTurnId, 'mobile', staged, chat);
        // Behind a running task it waits with its files; the phone is told so at once.
        if (busy) {
          sending.then(() => this.dropPhoneFiles(fileIds), (err) => { this.log(`[MOBILE] queued message with files was not sent: ${err instanceof Error ? err.message : String(err)}`); });
          return { ok: true, routed: 'queued' };
        }
        const result = await sending; this.dropPhoneFiles(fileIds);
        return { ok: true, ...result };
      }
      // Same as the desktop composer: while work runs, Stop wording stops it and anything else steers it, is answered
      // alongside it, or waits in Core's durable queue. The phone gets an answer at once instead of hanging.
      if (typeof session.isBusy === 'function' && session.isBusy() && typeof session.sendWhileRunning === 'function') {
        const routed = await session.sendWhileRunning(text, chat);
        return { ok: true, ...routed };
      }
      // Never the desktop composer's staged files: those belong to the message being written on the PC.
      const result = await this.session.submitTask(text, workerId, voiceTurnId, 'mobile', [], chat);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, status: 422, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) res.setHeader(name, value);

    // Funnel would put this server on the public internet. Pandesh is only for the owner's own devices.
    if (isFunnelRequest(req)) {
      this.json(res, 403, { error: 'Pandesh is not served on the public internet. Turn off Tailscale Funnel.' });
      return;
    }
    const extraHosts = this.options.extraAllowedHosts
      ?? String(process.env.KARKEDIKHA_MOBILE_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
    if (!isAllowedHost(req.headers.host, { viaLocalProxy: isLoopbackAddress(req.socket.remoteAddress), extraHosts })) {
      this.json(res, 421, { error: 'Unknown host name for Pandesh Mobile.' });
      return;
    }
    // No CORS: the app is served from this same origin, so no other site needs (or gets) access.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { Allow: 'GET, HEAD, POST' });
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if ((req.method === 'GET' || req.method === 'HEAD') && MobileAssets.isAssetPath(pathname)) {
      this.serveAsset(req, res, pathname);
      return;
    }
    // Outside /api/ only the app's own files exist.
    if (!pathname.startsWith('/api/')) {
      this.json(res, 404, { error: 'Not found' });
      return;
    }

    if (req.method === 'POST' && !originAllowed(req)) {
      this.json(res, 403, { error: 'Requests from other sites are refused.' });
      return;
    }

    // Public Status Endpoint: enough to tell "the PC answers" on a phone, nothing about what is on it.
    if (pathname === '/api/status' && req.method === 'GET') {
      let coreState = 'connecting';
      try { coreState = this.session.snapshot().coreState === 'connected' ? 'connected' : 'connecting'; } catch { /* starting */ }
      this.json(res, 200, { brand: 'Pandesh', assistant: 'Pandesh', ready: true, coreState, secure: isSecureRequest(req) });
      return;
    }

    // Pairing Endpoint
    if (pathname === '/api/pair' && req.method === 'POST') {
      const client = clientAddress(req);
      const gate = this.limiter.check(client);
      if (!gate.allowed) {
        const seconds = Math.max(1, Math.ceil(gate.retryAfterMs / 1000));
        const minutes = Math.ceil(seconds / 60);
        this.log(`[MOBILE] pair refused (${gate.reason === 'paused' ? 'pairing paused' : 'too many attempts'})`);
        this.json(res, 429, {
          ok: false,
          error: gate.reason === 'paused' ? 'pairing_paused' : 'too_many_attempts',
          message: gate.reason === 'paused'
            ? `Pairing is paused after too many wrong codes. Try again in ${minutes} min, or allow it again on your PC.`
            : `Too many wrong codes. Try again in ${minutes} min.`,
          retryAfterSeconds: seconds,
        }, { 'Retry-After': String(seconds) });
        return;
      }
      this.log('[MOBILE] pair requested');
      const body = await this.readJson(req);
      const result = this.pairing.tryPair(body.code, req.headers['user-agent']);
      if (!result.ok) {
        this.limiter.recordFailure(client);
        const delay = this.options.pairFailureDelayMs ?? 400;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        this.log(`[MOBILE] pair refused (${result.reason === 'expired' ? 'expired code' : 'wrong code'})`);
        this.json(res, 401, {
          ok: false,
          error: result.reason === 'expired' ? 'code_expired' : 'wrong_code',
          message: result.reason === 'expired'
            ? 'This code has expired. Show a new code on your PC and try again.'
            : 'That code is not right. Check the code on your PC.',
        });
        return;
      }
      this.limiter.recordSuccess(client);
      this.log('[MOBILE] pair success');
      res.setHeader('Set-Cookie', this.sessionCookie(req, result.token));
      this.json(res, 200, { ok: true, assistant: 'Pandesh', device: { id: result.device.id, name: result.device.name } });
      return;
    }

    // Session Verification Endpoint
    if (pathname === '/api/session' && req.method === 'GET') {
      const token = this.sessionToken(req);
      const device = this.pairing.verify(token);
      if (!device || !token) {
        this.json(res, 401, { ok: false, error: 'not_paired', message: 'This phone is not paired with your PC.' });
        return;
      }
      this.log('[MOBILE] session recognized');
      // Sliding: a phone in regular use never has to pair again.
      res.setHeader('Set-Cookie', this.sessionCookie(req, token));
      this.json(res, 200, { ok: true, brand: 'Pandesh', assistant: 'Pandesh', device: { id: device.id, name: device.name }, secure: isSecureRequest(req) });
      return;
    }

    // Logout Endpoint
    if (pathname === '/api/logout' && req.method === 'POST') {
      const token = this.sessionToken(req);
      const device = this.pairing.verify(token);
      if (device) this.forgetDevice(device.id);
      else this.pairing.revokeToken(token);
      res.setHeader('Set-Cookie', this.sessionCookie(req, '', 0));
      this.json(res, 200, { ok: true });
      return;
    }

    // All endpoints below require a paired phone:
    const device = this.pairing.verify(this.sessionToken(req));
    if (!device) {
      this.json(res, 401, { ok: false, error: 'not_paired', message: 'Unauthorized: Mobile pairing required' });
      return;
    }

    // SSE Events Stream
    if (pathname === '/api/events' && req.method === 'GET') {
      this.log('[MOBILE] SSE authenticated');
      this.openStream(req, res, device);
      return;
    }

    // What the phone shows: connection to Core, model, running work, the decision waiting, the workspace name.
    if (pathname === '/api/state' && req.method === 'GET') {
      this.json(res, 200, this.phoneState());
      return;
    }

    // The phone's model control: the same selection service as the PC (voice, menus, tray), behind the same pairing check.
    if (pathname === '/api/model' && (req.method === 'GET' || req.method === 'POST')) {
      const port = this.session.phoneModelPort();
      const result = req.method === 'GET' ? await phoneModelGet(port) : await phoneModelPost(await this.readJson(req), port);
      this.json(res, result.status, result.body);
      return;
    }

    // Alerts while the page is closed: this phone switches them on or off for itself, or asks for one to try.
    if (pathname === '/api/alerts' && req.method === 'GET') {
      this.json(res, 200, { ok: true, key: this.alerts.publicKey(), on: this.alerts.isOn(device.id), quiet: this.alerts.quietHours() });
      return;
    }
    if (pathname === '/api/alerts' && req.method === 'POST') {
      const body = await this.readJson(req);
      // Quiet hours for the notices this PC keeps: { quiet: { from, to } } or { quiet: null }; invalid times change nothing.
      if (body && typeof body === 'object' && 'quiet' in body) {
        const ok = this.alerts.setQuietHours(body.quiet === null ? null : body.quiet);
        this.json(res, ok ? 200 : 400, ok ? { ok: true, quiet: this.alerts.quietHours() } : { ok: false, message: 'Quiet hours need two times like "22:00" and "07:00".' });
        return;
      }
      if (body.on === false) { this.alerts.turnOff([device.id]); this.json(res, 200, { ok: true, on: false }); return; }
      const on = this.alerts.turnOn(device.id, body.subscription);
      this.json(res, on ? 200 : 400, on ? { ok: true, on: true } : { ok: false, message: 'This browser gave no address Pandesh can send alerts to.' });
      return;
    }
    // The Android app's own line: what is new for it, or an empty answer after a while. Nobody but this PC is asked.
    if (pathname === '/api/app/alerts' && req.method === 'GET') {
      const whole = (name: string, most: number) => { const n = Number(parsedUrl.searchParams.get(name) ?? 0); return Number.isSafeInteger(n) && n > 0 ? Math.min(n, most) : 0; };
      const gone = new AbortController(); res.on('close', () => gone.abort());
      // An app that names what it shows of the running job (live=, empty at first) gets that too; something new there is answered without waiting.
      const shows = parsedUrl.searchParams.get('live'); const before = shows === null ? null : this.liveNow();
      if (before) this.live = before;
      this.hands.here(device.id, device.name, (parsedUrl.searchParams.get('can') ?? '').split(','));
      const wait = (before && before.mark !== shows) || this.hands.waits(device.id) ? 0 : whole('wait', APP_WAIT_S) * 1000;
      const said = await this.alerts.appAlerts(device.id, whole('after', Number.MAX_SAFE_INTEGER), wait, gone.signal);
      if (gone.signal.aborted) return;
      const live = shows === null ? null : this.liveNow(); if (live) this.live = live;
      const asks = this.hands.forPhone(device.id); const apps = await this.updates.mark();
      this.json(res, 200, { ok: true, ...said, ...(live ? { live } : {}), ...(asks.length ? { asks } : {}), ...(apps ? { apps } : {}) });
      return;
    }
    // The app did what the chat asked of this phone, or says why not.
    if (pathname === '/api/app/answer' && req.method === 'POST') {
      const b = await this.readJson(req);
      const taken = await this.hands.answer(device.id, { id: String(b.id ?? ''), ok: b.ok === true, result: b.result, error: typeof b.error === 'string' ? b.error.slice(0, 400) : undefined });
      this.json(res, 200, { ok: true, taken });
      return;
    }
    // Newer versions of the apps on the phone (phoneUpdates.ts). It compares, fetches and asks Android itself.
    if (pathname === '/api/app/updates' && req.method === 'GET') { this.json(res, 200, { ok: true, apps: await this.updates.list() }); return; }
    if (pathname === '/api/app/update' && req.method === 'GET') {
      const u = await this.updates.file(parsedUrl.searchParams.get('package') ?? '');
      if (!u) { this.json(res, 404, { ok: false, error: 'This PC has no such app for the phone.' }); return; }
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': u.bytes, 'Cache-Control': 'no-store' });
      fs.createReadStream(u.file).on('error', () => res.destroy()).pipe(res);
      return;
    }
    // The app itself, for the phone that is connected already: this build's, from this PC and nowhere else.
    if (pathname === '/api/app' && req.method === 'GET') {
      const app = phoneAppIn(this.assetsDir); this.json(res, 200, { ok: true, build: app?.build ?? null, bytes: app?.bytes ?? 0 });
      return;
    }
    if (pathname === '/api/app/Pandesh.apk' && req.method === 'GET') {
      const app = phoneAppIn(this.assetsDir);
      if (!app) { this.json(res, 404, { ok: false, error: 'This Pandesh carries no Android app.' }); return; }
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': app.bytes, 'Content-Disposition': 'attachment; filename="Pandesh.apk"', 'Cache-Control': 'no-store' });
      fs.createReadStream(app.file).on('error', () => res.destroy()).pipe(res);
      return;
    }
    // A phone that is connected in its browser hands the connection to the app on the same phone: a one-time code, like the one on the PC's screen.
    if (pathname === '/api/app/handoff' && req.method === 'POST') {
      if (this.pairing.currentCode().expiresAt - this.now() < 2 * 60_000) this.pairing.rotateCode();
      this.log('[MOBILE] code for the app on a connected phone');
      this.json(res, 200, { ok: true, code: this.pairing.currentCode().code });
      return;
    }
    if (pathname === '/api/alerts/test' && req.method === 'POST') {
      const r = await this.alerts.send({ id: `test_${this.now()}`, title: 'Pandesh can reach you', body: 'Alerts from your PC will look like this.' }, device.id);
      this.json(res, r.sent ? 200 : 502, r.sent ? { ok: true } : { ok: false, message: r.error ? `The alert could not be sent: ${r.error}.` : 'Alerts are off for this phone.' });
      return;
    }

    // The globe next to the message box, the same switch as on the PC.
    if (pathname === '/api/internet' && req.method === 'POST') {
      const on = (await this.readJson(req))?.on;
      if (typeof on !== 'boolean') { this.json(res, 400, { error: 'on or off is required' }); return; }
      this.json(res, 200, { on: this.session.setInternet(on).internetOn !== false });
      return;
    }

    // Snapshot (kept for older phone pages)
    if (pathname === '/api/snapshot' && req.method === 'GET') {
      this.json(res, 200, this.session.snapshot());
      return;
    }

    // Live host telemetry (fresh sample; the phone polls this while its PC tab is open)
    if (pathname === '/api/telemetry' && req.method === 'GET') {
      try {
        const telemetry = await this.session.refreshHostTelemetry();
        this.json(res, 200, telemetry);
      } catch (err) {
        this.json(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    // Conversation Messages Endpoint
    if (pathname === '/api/messages' && req.method === 'GET') {
      this.log('[MOBILE] messages 200');
      const messages = await this.session.getActiveConversationMessages();
      let conversationId: string | null = null;
      try {
        const snap = this.session.snapshot();
        conversationId = snap.selectedConversationId ?? null; // a new chat is empty, also while another one is still being answered
      } catch { /* starting */ }
      this.json(res, 200, { conversationId, messages });
      return;
    }

    // The chats of the PC: addresses for the session's own listConversations, searchConversations,
    // openConversation and newConversation — no second way into the conversation store. The phone sees
    // titles, times and snippets, never a path or anything internal; a POST from another origin is
    // refused by the origin check above, a too-large body by readJson, and an unknown route simply
    // falls through to the 404 below, so an older page on a newer PC and a newer page on an older PC
    // both stay without errors.
    if (pathname === '/api/chats' && req.method === 'GET') {
      const limitParam = Number.parseInt(parsedUrl.searchParams.get('limit') || '', 10);
      const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 50, 1), 2_000);
      const entries = await this.session.listConversations(false);
      // Newest first, pinned on top; archived ones are not in the list at all.
      const live = entries
        .filter((entry) => !entry.archivedAt)
        .sort((a, b) => {
          const pinned = Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt));
          if (pinned !== 0) return pinned;
          return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
        });
      // The chat open on the PC can sit beyond the first `limit`; its title comes from the full list.
      let currentId: string | null = null;
      try {
        const snap = this.session.snapshot();
        currentId = snap.selectedConversationId ?? null;
      } catch { /* starting */ }
      // An archived chat can still be the one that is open.
      const current = currentId ? entries.find((entry) => entry.id === currentId) ?? (await this.session.listConversations(true)).find((entry) => entry.id === currentId) : null;
      this.json(res, 200, {
        chats: live.slice(0, limit).map((entry) => ({ id: entry.id, title: entry.title, updatedAt: entry.updatedAt, pinnedAt: entry.pinnedAt })),
        hasMore: live.length > limit,
        currentId,
        currentTitle: current ? current.title : null,
      });
      return;
    }

    if (pathname === '/api/chats/search' && req.method === 'GET') {
      const query = (parsedUrl.searchParams.get('q') || '').trim();
      if (!query) { this.json(res, 200, { results: [] }); return; }
      if (query.length > 200) { this.json(res, 400, { error: 'The search text is too long.' }); return; }
      const results = await this.session.searchConversations(query);
      this.json(res, 200, {
        results: results.slice(0, 50).map((result) => ({
          conversationId: result.conversationId,
          messageId: result.messageId,
          title: result.title,
          snippet: result.snippet,
          updatedAt: result.updatedAt,
        })),
      });
      return;
    }

    if (pathname === '/api/chats/open' && req.method === 'POST') {
      const body = await this.readJson(req);
      const conversationId = typeof body?.conversationId === 'string' ? body.conversationId.trim() : '';
      if (!conversationId || conversationId.length > 200) throw new HttpError(400, 'A conversation id is required.');
      // The session's own openConversation: the PC now shows that chat, so the phone and the PC show the
      // same one, as they do for the chat that is open today. A chat that cannot be opened (deleted on
      // the PC meanwhile) gets a plain word; the PC's own error, which may name internal details, never travels.
      const opened = await this.session.openConversation(conversationId).catch(() => null);
      if (!opened) { this.json(res, 404, { error: 'That chat is no longer on your PC.' }); return; }
      // Only which chat it is: its messages come from the address they always come from.
      this.json(res, 200, { conversationId: opened.conversation.id, title: opened.conversation.title });
      this.scheduleState();
      return;
    }

    if (pathname === '/api/chats/new' && req.method === 'POST') {
      await this.session.newConversation();
      this.json(res, 200, { ok: true });
      this.scheduleState();
      return;
    }

    // The files an answer changed, and the Undo the PC can still do: scoped to the conversation the
    // PC is showing; the phone gets file names, never paths. An older PC (or a Core without receipt queries) answers
    // with an empty list, so a newer page on an older PC shows nothing extra instead of an error.
    if (pathname === '/api/receipts' && req.method === 'GET') {
      this.json(res, 200, { receipts: (await this.shownReceipts()).map(phoneReceiptView) });
      return;
    }

    // Undo one file of one answer, on the PC — the same undo the PC screen offers beside its receipt. The PC's own
    // { ok, message } comes back verbatim, so the page shows its result or its refusal where the Undo was tapped.
    if (pathname === '/api/undo' && req.method === 'POST') {
      const body = await this.readJson(req);
      const attemptId = typeof body?.attemptId === 'string' ? body.attemptId.trim() : '';
      const undoId = typeof body?.undoId === 'string' ? body.undoId.trim() : '';
      if (!attemptId || !undoId) {
        this.json(res, 400, { ok: false, error: 'Pick one of the changes to undo.' });
        return;
      }
      // Only a change of the conversation this phone is shown, whatever ids it sends.
      const offered = (await this.shownReceipts()).some((r) => r?.attemptId === attemptId && Array.isArray(r?.evidence?.undo) && r.evidence.undo.some((u: any) => u?.id === undoId));
      if (!offered) {
        this.json(res, 200, { ok: false, message: 'This change can no longer be taken back from here. Nothing was changed.' });
        return;
      }
      let result: unknown;
      try {
        result = await this.session.household('receiptUndo', { id: attemptId, undoId });
      } catch {
        // An older PC that cannot undo from a receipt: the page shows this in place, as a refusal.
        this.json(res, 200, { ok: false, message: 'Pandesh could not undo that on the PC. Nothing was changed.' });
        return;
      }
      const r = result as { ok?: unknown; message?: unknown } | null;
      this.json(res, 200, r && typeof r.ok === 'boolean' && typeof r.message === 'string' ? result : { ok: false, message: 'Pandesh could not undo that on the PC. Nothing was changed.' });
      return;
    }

    // The content of one file of one answer, for the phone's own view: the answer's id and the file's number in
    // its list, never a path. Only a file of the conversation this phone is shown can be read; a phone that is
    // not paired gets nothing (the pairing gate above), and a file that holds passwords or keys is not given out.
    // The whole path never travels to the phone, not in an answer and not in an error. An older page never asks
    // for this; a newer page on an older PC gets the plain 404 below and says so in words.
    const receiptFileMatch = pathname.match(/^\/api\/receipts\/([^/]+)\/files\/(\d+)$/);
    if (receiptFileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      let attemptId: string;
      try {
        attemptId = decodeURIComponent(receiptFileMatch[1]);
      } catch {
        this.json(res, 404, { error: 'Not found' });
        return;
      }
      await this.serveReceiptFile(req, res, attemptId, Number(receiptFileMatch[2]));
      return;
    }

    // Artifact Content (raster images inline; PDFs inline; everything else, including SVG, as a download)
    const artifactContentMatch = pathname.match(/^\/api\/artifacts\/([^/]+)\/content$/);
    if (artifactContentMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const artifactId = decodeURIComponent(artifactContentMatch[1]);
      const artifactCsp: http.OutgoingHttpHeaders = {
        'Content-Security-Policy': "sandbox; default-src 'none'",
      };
      try {
        const { kind, mimeType, bytes, title } = await this.session.getArtifactContent(artifactId);
        const isImage = kind === 'image' && mimeType.startsWith('image/');
        // Only these raster formats cannot execute script, so only they are safe to render inline.
        const isInlineRasterImage = isImage && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType);
        const isDocumentLike = kind === 'document' || kind === 'file';
        const isPdf = isDocumentLike && mimeType === 'application/pdf';
        const isDownloadableDocument = isDocumentLike && !isPdf;
        if (!isImage && !isPdf && !isDownloadableDocument) {
          res.writeHead(415, { 'Content-Type': 'application/json', ...artifactCsp });
          res.end(JSON.stringify({ error: 'Artifact kind cannot be served' }));
          return;
        }
        const headers: http.OutgoingHttpHeaders = {
          'Content-Type': mimeType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Accept-Ranges': 'bytes',
          'Content-Length': bytes.length,
          ...artifactCsp,
        };
        // ?download=1 is the mobile page's Download control: always an attachment, never inline.
        if ((isPdf || isInlineRasterImage) && parsedUrl.searchParams.get('download') !== '1') {
          headers['Content-Disposition'] = 'inline';
        } else {
          headers['Content-Disposition'] = this.attachmentDisposition(title);
        }
        let status = 200;
        let body = bytes;
        // A validator-less resource cannot satisfy If-Range, so that request gets the full body (RFC 9110 §13.1.5).
        const rangeHeader = req.headers.range;
        if (typeof rangeHeader === 'string' && !req.headers['if-range']) {
          const range = this.parseByteRange(rangeHeader, bytes.length);
          if (range === 'unsatisfiable') {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}`, 'Content-Length': 0 });
            res.end();
            return;
          }
          if (range) {
            status = 206;
            body = bytes.subarray(range.start, range.end + 1);
            headers['Content-Range'] = `bytes ${range.start}-${range.end}/${bytes.length}`;
            headers['Content-Length'] = body.length;
          }
        }
        res.writeHead(status, headers);
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(404, { 'Content-Type': 'application/json', ...artifactCsp });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
      return;
    }

    // A photo or file for the next message of this phone. The bytes stay on the PC; nothing starts before the message is sent.
    if (pathname === '/api/attachment' && req.method === 'POST') {
      if (!hasContentType(req, 'application/octet-stream')) throw new HttpError(415, 'Send the file as application/octet-stream.');
      const now = Date.now();
      this.dropPhoneFiles([...this.phoneFiles].filter(([, f]) => now - f.at > PHONE_FILE_MS).map(([id]) => id));
      if (this.phoneFiles.size >= MAX_PHONE_FILES) throw new HttpError(429, 'Too many files are waiting. Send or remove some first.');
      let name = 'file'; try { name = decodeURIComponent(String(req.headers['x-file-name'] ?? '')).slice(0, 200) || 'file'; } catch { /* the plain name is enough */ }
      const bytes = await this.readBody(req, MAX_ATTACHMENT_BYTES);
      try {
        const file = this.session.stageAttachmentBytesOwned(name, bytes);
        this.phoneFiles.set(file.id, { file, at: now });
        this.json(res, 200, { ok: true, id: file.id, name: file.name, kind: file.kind, byteSize: file.byteSize });
      } catch (err) { this.json(res, 422, { ok: false, error: err instanceof Error ? err.message : String(err) }); }
      return;
    }
    if (pathname === '/api/attachment/remove' && req.method === 'POST') {
      const body = await this.readJson(req); this.dropPhoneFiles([String(body.id ?? '')]);
      this.json(res, 200, { ok: true });
      return;
    }

    // Submit Task / Message
    if ((pathname === '/api/submit' || pathname === '/api/messages') && req.method === 'POST') {
      const body = await this.readJson(req);
      const files = Array.isArray(body.files) ? body.files.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_ATTACHMENTS_PER_TURN) : [];
      const text = String(body.message || body.text || '').trim() || (files.length ? 'Have a look at what I attached.' : '');
      if (!text) {
        this.json(res, 400, { ok: false, error: 'Message text is required' });
        return;
      }
      if (text.length > MAX_MESSAGE_CHARS) {
        this.json(res, 413, { ok: false, error: 'That message is too long to send from the phone.' });
        return;
      }
      this.log('[MOBILE] submit accepted');
      // A phone follows the network it is in: its zone is where the person is.
      phoneIsIn(body.timeZone);
      const clientMessageId = typeof body.clientMessageId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.clientMessageId)
        ? body.clientMessageId
        : null;
      const voiceTurnId = typeof body.voiceTurnId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.voiceTurnId) ? body.voiceTurnId : undefined;
      const workerId = body.worker ? String(body.worker).trim() : undefined;
      const chat = typeof body.conversationId === 'string' && /^[\w-]{1,120}$/.test(body.conversationId) ? body.conversationId : undefined;
      const sending = this.submitOnce(clientMessageId, () => this.runSubmit(text, voiceTurnId, workerId, files, chat));
      // Written while the PC was away: the app only needs to know that the message is here. The answer appears in the chat.
      const outcome: SubmitOutcome = body.later === true ? await Promise.race([sending, new Promise<SubmitOutcome>((done) => { setTimeout(() => done({ ok: true, routed: 'started' }), LATER_ACK_MS).unref?.(); })]) : await sending;
      this.log('[MOBILE] result delivered');
      this.scheduleState();
      if (outcome.ok) this.json(res, 200, outcome);
      else this.json(res, outcome.status, { ok: false, error: outcome.error });
      return;
    }

    // Resolve the decision waiting in the conversation: a tool, an image or a weather lookup (as the PC shows it).
    if (pathname === '/api/approval' && req.method === 'POST') {
      const body = await this.readJson(req);
      const kind = body.kind === 'image' || body.kind === 'weather' ? body.kind : 'tool';
      const snap = this.session.snapshot();
      const waiting = kind === 'image' ? snap.pendingImageApproval?.approvalId
        : kind === 'weather' ? snap.pendingWeatherApproval?.approvalId
          : snap.pendingApproval?.approvalId || (snap.pendingApproval as any)?.id;
      const approvalId = String(body.approvalId || waiting || '').trim();
      if (!approvalId) {
        this.json(res, 400, { ok: false, error: 'No active approval' });
        return;
      }
      const resolution = body.resolution === 'approved' ? 'approved' : 'rejected';
      try {
        if (kind === 'image') await this.session.resolveImageApproval(approvalId, resolution);
        else if (kind === 'weather') await this.session.resolveWeatherApproval(approvalId, resolution);
        else await this.session.resolvePending(approvalId, resolution);
      } catch (err) {
        this.json(res, 409, {
          ok: false,
          error: 'This is no longer waiting for an answer. It may have been answered on the PC.',
          detail: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      this.log(`[MOBILE] approval ${resolution} (${kind})`);
      const state = this.phoneState();
      this.broadcast('state', state);
      this.json(res, 200, { ok: true, state });
      return;
    }

    // Stop the running work (the composer's Stop button).
    if (pathname === '/api/cancel' && req.method === 'POST') {
      const asked = await this.readJson(req);
      // A Stop that was on an alert is for that job, not for whatever runs by the time it is tapped.
      if (typeof asked.attemptId === 'string' && asked.attemptId !== this.session.snapshot().attemptId) { this.json(res, 409, { ok: false, error: 'That job is over already.' }); return; }
      try {
        await this.session.cancel();
      } catch (err) {
        this.json(res, 409, { ok: false, error: err instanceof Error ? err.message : 'Nothing is running.' });
        return;
      }
      this.log('[MOBILE] stop requested');
      this.scheduleState();
      this.json(res, 200, { ok: true });
      return;
    }

    // Reminders and promises, with the same Done and Cancel as on the PC.
    if (pathname === '/api/open-items' && req.method === 'GET') {
      const r = await this.session.household('openItems') as { items?: unknown };
      this.json(res, 200, { items: Array.isArray(r?.items) ? r.items : [] });
      return;
    }
    if (pathname === '/api/open-items/close' && req.method === 'POST') {
      const body = await this.readJson(req);
      const id = typeof body.id === 'string' ? body.id : '';
      if (!/^(?:reminder|commitment)_[\w-]{3,80}$/.test(id) || !['done', 'cancel'].includes(String(body.how))) { this.json(res, 400, { error: 'Pandesh does not know this item.' }); return; }
      const r = await this.session.household('itemsClose', { ids: [id], how: body.how }) as { closed?: string[]; refused?: Array<{ reason: string }>; items?: unknown[] };
      if (!r?.closed?.includes(id)) { this.json(res, 409, { error: r?.refused?.[0]?.reason ?? 'That did not work.' }); return; }
      this.json(res, 200, { ok: true, items: r.items ?? [] });
      return;
    }

    // Development stories (Kandev-run tasks): list + the decisions only a person can make.
    if (pathname === '/api/dev-stories' && req.method === 'GET') {
      const devStories = await this.session.getDevStories();
      const body = devStories && Array.isArray((devStories as any).stories)
        ? { ...(devStories as any), ...((all: any[]) => { const current = all.filter((s) => isCurrentStory(s, this.now())); return { stories: (new URL(req.url ?? '/', 'http://phone').searchParams.get('all') === '1' ? all : current).map(stripKandevInternals), older: all.length - current.length }; })((devStories as any).stories) }
        : devStories;
      this.json(res, 200, body);
      return;
    }

    if (pathname === '/api/dev-stories/stop-all' && req.method === 'POST') {
      await this.readJson(req);
      const result = await this.session.stopAllDevStories();
      this.log('[MOBILE] dev-stories stop-all');
      this.json(res, 200, result);
      return;
    }

    const devStoryDetailMatch = pathname.match(/^\/api\/dev-stories\/([^/]+)$/);
    if (devStoryDetailMatch && req.method === 'GET') {
      let detail: any;
      try {
        detail = await this.session.getDevStory(decodeURIComponent(devStoryDetailMatch[1]));
      } catch {
        this.json(res, 404, { error: 'Task not found' });
        return;
      }
      this.json(res, 200, detail && detail.story ? { ...detail, story: stripKandevInternals(detail.story) } : detail);
      return;
    }

    const devStoryPermissionMatch = pathname.match(/^\/api\/dev-stories\/([^/]+)\/permissions\/([^/]+)$/);
    if (devStoryPermissionMatch && req.method === 'POST') {
      const storyId = decodeURIComponent(devStoryPermissionMatch[1]);
      const pendingId = decodeURIComponent(devStoryPermissionMatch[2]);
      let body: any;
      try { body = await this.readJson(req); } catch (err) { if (err instanceof HttpError && err.status !== 400) throw err; body = null; }
      if (!body || typeof body !== 'object' || typeof body.allow !== 'boolean') {
        this.json(res, 400, { error: 'allow must be true or false' });
        return;
      }
      const result = await this.session.decideDevStoryPermission(storyId, pendingId, body.allow, 'phone');
      this.json(res, 200, result);
      return;
    }

    const devStoryActionMatch = pathname.match(/^\/api\/dev-stories\/([^/]+)\/(approve-review|retry|close|device-verified)$/);
    if (devStoryActionMatch && req.method === 'POST') {
      const storyId = decodeURIComponent(devStoryActionMatch[1]);
      const action = devStoryActionMatch[2];
      const body = await this.readJson(req);
      let result: { ok: boolean };
      if (action === 'approve-review') {
        result = await this.session.approveDevStoryReview(storyId);
      } else if (action === 'retry') {
        result = await this.session.retryDevStory(storyId);
      } else if (action === 'close') {
        await this.session.household('devStoryClose', { storyId });
        result = { ok: true };
      } else {
        result = await this.session.confirmDeviceVerification(storyId, body.ok !== false, typeof body.note === 'string' ? body.note : undefined);
      }
      this.log(`[MOBILE] dev-story ${action} ${storyId}`);
      this.json(res, 200, result);
      return;
    }

    // Voice Transcribe: a 16-bit PCM WAV the phone recorded (the page encodes it; Whisper reads nothing else).
    if (pathname === '/api/voice/transcribe' && req.method === 'POST') {
      if (!hasContentType(req, 'audio/wav', 'audio/x-wav', 'audio/wave')) {
        this.json(res, 415, { error: 'Send the recording as WAV audio.' });
        return;
      }
      const audio = await this.readBody(req, MAX_AUDIO_BYTES);
      if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
        this.json(res, 400, { error: 'That recording is not WAV audio.' });
        return;
      }
      const turnHeader = req.headers['x-voice-turn-id'];
      const voiceTurnId = typeof turnHeader === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(turnHeader) ? turnHeader : undefined;
      try {
        const result = await this.session.transcribeUtteranceWavBase64(audio.toString('base64'), voiceTurnId);
        const transcript = String(result.transcript ?? '');
        // `text` repeats the transcript for pages written against the old field name.
        this.json(res, 200, { transcript, text: transcript, engine: result.engine, review: result.review ?? null });
      } catch (err) {
        this.json(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    // Somebody spoke near the phone: were they calling Pandesh? Only yes or no goes back, and nothing of it is kept.
    if (pathname === '/api/voice/wake' && req.method === 'POST') {
      if (!hasContentType(req, 'audio/wav')) { this.json(res, 415, { error: 'Send the recording as WAV audio.' }); return; }
      const audio = await this.readBody(req, WAKE_MOST_BYTES);
      if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF') { this.json(res, 400, { error: 'That recording is not WAV audio.' }); return; }
      // One at a time: a room full of voices must not keep the PC busy.
      if (this.wakeBusy) { this.json(res, 200, { ok: true, heard: false }); return; }
      this.wakeBusy = true;
      try { this.json(res, 200, { ok: true, heard: calledPandesh(String((await this.session.transcribeUtteranceWavBase64(audio.toString('base64'))).transcript ?? '')) }); }
      catch { this.json(res, 200, { ok: true, heard: false }); } finally { this.wakeBusy = false; }
      return;
    }

    // Voice Speak (TTS)
    if (pathname === '/api/voice/speak' && req.method === 'POST') {
      const body = await this.readJson(req);
      const text = String(body.text || '').trim().slice(0, 1_000);
      if (!text) {
        this.json(res, 400, { error: 'Text required' });
        return;
      }
      try {
        const speakResult = await this.session.speechForPhone(text);
        if (speakResult.wavBase64) {
          const buffer = Buffer.from(speakResult.wavBase64, 'base64');
          res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': buffer.length, 'Cache-Control': 'no-store' });
          res.end(buffer);
        } else {
          this.json(res, 200, speakResult);
        }
      } catch (err) {
        this.json(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    // Unmatched
    this.json(res, 404, { error: 'Not found' });
  }
}
