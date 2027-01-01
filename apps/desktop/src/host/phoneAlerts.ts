/**
 * Alerts on the paired phones. Each phone switches them on itself, in the menu of its Pandesh page; nothing is sent to a phone that did not.
 * The phones and this PC's own push key live in one file beside the pairing file.
 *
 * Quiet hours: a window of the PC's local time (e.g. 22:00 to 07:00, which may cross midnight) in which send() keeps
 * the notice instead of pushing it, except notices marked urgent. releaseHeld() lets the kept ones out again once the
 * window is over. With no quiet hours set everything works exactly as before.
 *
 * The Android app needs no push service: it asks this PC itself and the answer waits until there is something (appAlerts). Each of its alerts has a
 * number and stays here until it is old, so one that came while the phone was out of reach is not lost and none comes twice.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetrySync } from '../../../../core/platform/renameRetry';
import { newVapidKeys, parsePushTarget, sendPush, type PushTarget, type VapidKeys } from './webPush';

interface AlertPhone extends PushTarget { deviceId: string; since: string }
/** A notice send() kept during quiet hours. */
export interface HeldNotice { id: string; title: string; body: string; createdAt?: string; at: string }
/** A window of the PC's local time, "HH:MM" each end; the window runs [from, to) and may cross midnight. */
export interface QuietHours { from: string; to: string }
/** A phone with the Android app; it gets what is numbered above `from`. */
interface AppPhone { deviceId: string; from: number }
/** One alert for the apps, or for one of them (`only`). */
interface AppAlert { n: number; title: string; body: string; at: string; only?: string; /** It says that a question waits: the app puts the question itself in its place. */ asks?: true }
/** The version stays 1: an older build that finds another one forgets the phones. It leaves out what it does not know. */
interface AlertFile { version: 1; keys: VapidKeys; phones: AlertPhone[]; quiet: QuietHours | null; held: HeldNotice[]; apps: AppPhone[]; last: number; kept: AppAlert[] }

/** A notice older than this says nothing useful on a phone any more (the PC was off). */
const TOO_OLD_MS = 12 * 3600_000;
const REMEMBERED = 200;
/** At most this many notices wait for the quiet hours to end; the newest ones stay. */
const MAX_HELD = 20;
/** The same for alerts an app has not fetched yet. */
const MAX_KEPT = 30;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const isTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v);

/** A stored or incoming window, or null when it is not one (both ends "HH:MM"). */
export function parseQuietHours(input: unknown): QuietHours | null {
  if (!input || typeof input !== 'object') return null;
  const { from, to } = input as { from?: unknown; to?: unknown };
  if (!isTime(from) || !isTime(to)) return null;
  return { from, to };
}

/** A reminder or a timer that is due: at its time, in quiet hours too, and each time anew when it comes back every day. */
export const dueNow = (input: { id: string; title: string; body: string }, now: number): { id: string; title: string; body: string; urgent: true } => ({ id: `due_${input.id}_${Math.floor(now / 60_000)}`, title: input.title, body: input.body, urgent: true });

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
/** What the file says about the apps; anything that is not as it should be is left out. */
function appPart(d: { apps?: unknown; last?: unknown; kept?: unknown }): Pick<AlertFile, 'apps' | 'last' | 'kept'> {
  const list = <T>(v: unknown, ok: (x: any) => boolean): T[] => (Array.isArray(v) ? v.filter((x) => x && ok(x)) : []);
  const kept = list<AppAlert>(d.kept, (k) => count(k.n) && typeof k.title === 'string' && typeof k.body === 'string' && typeof k.at === 'string');
  return { apps: list<AppPhone>(d.apps, (a) => typeof a.deviceId === 'string' && count(a.from)), kept, last: Math.max(count(d.last) ? d.last : 0, ...kept.map((k) => k.n)) };
}

export interface PhoneAlertsDeps { fetchFn?: typeof fetch; now?: () => number; log?: (message: string) => void }

export class PhoneAlerts {
  private data: AlertFile | null = null;
  /** One notice goes out once, also when the PC's own toast fails and is tried again. */
  private readonly sent = new Set<string>();
  /** The open question of each app, answered as soon as there is an alert. */
  private readonly waiting = new Map<string, () => void>();

  constructor(private readonly file: string, private readonly deps: PhoneAlertsDeps = {}) {}
  static fileIn(dataDir: string): string { return path.join(dataDir, 'phone-alerts.json'); }

  private load(): AlertFile {
    if (this.data) return this.data;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; keys?: VapidKeys; phones?: AlertPhone[]; quiet?: unknown; held?: unknown; apps?: unknown; last?: unknown; kept?: unknown } | null;
      if (d?.version === 1 && typeof d.keys?.publicKey === 'string' && typeof d.keys.privateKey === 'string' && Array.isArray(d.phones)) this.data = {
        version: 1, keys: d.keys,
        phones: d.phones.filter((p) => p?.deviceId && parsePushTarget({ endpoint: p.endpoint, keys: p })),
        quiet: parseQuietHours(d.quiet),
        held: Array.isArray(d.held) ? d.held.filter((h) => h && typeof h.id === 'string' && typeof h.title === 'string' && typeof h.body === 'string') : [],
        ...appPart(d),
      };
    } catch { /* none yet, or unreadable: the phones switch it on again */ }
    return (this.data ??= { version: 1, keys: newVapidKeys(), phones: [], quiet: null, held: [], apps: [], last: 0, kept: [] });
  }
  private save(): void {
    const tmp = `${this.file}.tmp`; fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.load(), null, 2), { mode: 0o600 }); renameWithRetrySync(tmp, this.file);
  }

  publicKey(): string { return this.load().keys.publicKey; }
  isOn(deviceId: string): boolean { const d = this.load(); return d.phones.some((p) => p.deviceId === deviceId) || d.apps.some((a) => a.deviceId === deviceId); }
  count(): number { const d = this.load(); return d.phones.length + d.apps.length; }

  turnOn(deviceId: string, subscription: unknown): boolean {
    const target = parsePushTarget(subscription); if (!target) return false;
    const d = this.load(); const had = d.phones.find((p) => p.deviceId === deviceId);
    // The phone says it again at every start: nothing is written when nothing changed.
    if (had && had.endpoint === target.endpoint && had.p256dh === target.p256dh && had.auth === target.auth) return true;
    d.phones = [...d.phones.filter((p) => p.deviceId !== deviceId && p.endpoint !== target.endpoint), { ...target, deviceId, since: new Date((this.deps.now ?? Date.now)()).toISOString() }];
    this.save(); return true;
  }
  turnOff(deviceIds: readonly string[]): void {
    const d = this.load(); const left = d.phones.filter((p) => !deviceIds.includes(p.deviceId));
    const apps = d.apps.filter((a) => !deviceIds.includes(a.deviceId));
    if (left.length !== d.phones.length || apps.length !== d.apps.length) { d.phones = left; d.apps = apps; this.save(); }
    for (const id of deviceIds) this.waiting.get(id)?.();
  }

  /**
   * What the app on this phone has not had yet. With nothing new it waits up to `waitMs`, or until `gone` says that nobody listens any more. Asking is
   * what turns the app's alerts on. `after` is the last number the app has shown; one that is higher than ours is from before our list was lost.
   */
  async appAlerts(deviceId: string, after: number, waitMs: number, gone?: AbortSignal): Promise<{ last: number; alerts: { n: number; title: string; body: string; asks?: true }[] }> {
    const d = this.load();
    if (!d.apps.some((a) => a.deviceId === deviceId)) {
      d.apps.push({ deviceId, from: d.last });
      // The same phone asked through the browser before: one alert is enough.
      d.phones = d.phones.filter((p) => p.deviceId !== deviceId);
      this.save();
    }
    const look = () => {
      const now = (this.deps.now ?? Date.now)(); const app = this.load().apps.find((a) => a.deviceId === deviceId);
      const from = Math.max(app?.from ?? Infinity, after > d.last ? 0 : after);
      return d.kept.filter((k) => k.n > from && (!k.only || k.only === deviceId) && now - Date.parse(k.at) <= TOO_OLD_MS).map(({ n, title, body, asks }) => ({ n, title, body, ...(asks ? { asks } : {}) }));
    };
    let alerts = look();
    if (!alerts.length && waitMs > 0 && !gone?.aborted) {
      this.waiting.get(deviceId)?.(); // the line before this one is dead: it gets its empty answer
      await new Promise<void>((done) => {
        const end = () => { clearTimeout(timer); gone?.removeEventListener('abort', end); if (this.waiting.get(deviceId) === end) this.waiting.delete(deviceId); done(); };
        const timer = setTimeout(end, waitMs); timer.unref?.();
        gone?.addEventListener('abort', end); this.waiting.set(deviceId, end);
      });
      alerts = look();
    }
    return { last: d.last, alerts };
  }
  /** Every open question gets its answer now (the server stops). */
  someoneWaits(): boolean { return this.waiting.size > 0; }
  endWaiting(): void { for (const end of [...this.waiting.values()]) end(); }

  /**
   * The quiet window in the PC's local time, or null. null switches it off; invalid times change nothing and say false.
   * Setting the window that is already set writes nothing. Equal ends leave the window empty (never quiet).
   */
  setQuietHours(hours: QuietHours | null): boolean {
    const d = this.load();
    if (hours === null) {
      if (d.quiet === null) return true;
      d.quiet = null; this.save(); return true;
    }
    const quiet = parseQuietHours(hours);
    if (!quiet) return false;
    if (d.quiet && d.quiet.from === quiet.from && d.quiet.to === quiet.to) return true;
    d.quiet = quiet; this.save(); return true;
  }
  quietHours(): QuietHours | null {
    const q = this.load().quiet;
    return q ? { from: q.from, to: q.to } : null;
  }
  /** True while the local clock is inside the quiet window ([from, to), crossing midnight when from > to). */
  private inQuietHours(at: number): boolean {
    const q = this.load().quiet; if (!q) return false;
    const from = toMinutes(q.from); const to = toMinutes(q.to);
    if (from === to) return false;
    const d = new Date(at); const t = d.getHours() * 60 + d.getMinutes();
    return from < to ? t >= from && t < to : t >= from || t < to;
  }

  /** To every phone that wants alerts, or to one. A phone that cannot be reached is not tried again: the notice is on the PC as well. */
  async send(notice: { id: string; title: string; body: string; createdAt?: string; urgent?: boolean; asks?: boolean }, only?: string): Promise<{ sent: number; failed: number; error?: string; held?: number }> {
    const result: { sent: number; failed: number; error?: string; held?: number } = { sent: 0, failed: 0 };
    const now = (this.deps.now ?? Date.now)(); const age = notice.createdAt ? now - Date.parse(notice.createdAt) : 0;
    const phones = this.load().phones.filter((p) => !only || p.deviceId === only);
    const apps = this.load().apps.filter((a) => !only || a.deviceId === only);
    if (!(phones.length + apps.length) || age > TOO_OLD_MS || this.sent.has(notice.id)) return result;
    // Quiet hours: the notice waits for the window to end (at most MAX_HELD of them); an urgent one goes out at once, and so does one that a
    // single phone asked for just now ("Try it").
    if (this.inQuietHours(now) && !only) {
      if (!notice.urgent) { this.hold(notice, now); return { sent: 0, failed: 0, held: 1 }; }
      result.held = 0;
    }
    this.remember(notice.id);
    const delivered = await this.deliver(phones, apps, notice, only);
    result.sent = delivered.sent; result.failed = delivered.failed; result.error = delivered.error;
    return result;
  }

  private remember(id: string): void { this.sent.add(id); if (this.sent.size > REMEMBERED) this.sent.delete(this.sent.values().next().value!); }

  /** The notices kept during quiet hours, newest last; the same notice twice is kept once, and only the newest MAX_HELD stay. */
  private hold(notice: { id: string; title: string; body: string; createdAt?: string }, now: number): void {
    const d = this.load();
    if (d.held.some((h) => h.id === notice.id)) return;
    d.held.push({ id: notice.id, title: notice.title, body: notice.body, ...(notice.createdAt ? { createdAt: notice.createdAt } : {}), at: new Date(now).toISOString() });
    while (d.held.length > MAX_HELD) d.held.shift();
    this.save();
  }

  /**
   * Lets the kept notices out: one notice as it is, more as ONE alert with their titles in the text; then forgets them.
   * In quiet hours, or with nothing kept, it does nothing and writes nothing, however often it is called.
   */
  async releaseHeld(): Promise<{ sent: number; failed: number }> {
    const d = this.load(); const held = d.held;
    if (!held.length || this.inQuietHours((this.deps.now ?? Date.now)())) return { sent: 0, failed: 0 };
    d.held = []; this.save();
    for (const h of held) this.remember(h.id); // the same notice once more is not sent a second time
    if (!(d.phones.length + d.apps.length)) return { sent: 0, failed: 0 };
    if (held.length === 1) {
      const h = held[0];
      const r = await this.deliver(d.phones, d.apps, { id: h.id, title: h.title, body: h.body });
      return { sent: r.sent, failed: r.failed };
    }
    const r = await this.deliver(d.phones, d.apps, { id: `quiet_${(this.deps.now ?? Date.now)()}`, title: `${held.length} notices while it was quiet`, body: held.map((h) => h.title).join('; ') });
    return { sent: r.sent, failed: r.failed };
  }

  private async deliver(phones: AlertPhone[], apps: AppPhone[], message: { id: string; title: string; body: string; asks?: boolean }, only?: string): Promise<{ sent: number; failed: number; error?: string }> {
    const result: { sent: number; failed: number; error?: string } = { sent: apps.length, failed: 0 };
    if (apps.length) {
      const d = this.load();
      d.last += 1;
      d.kept = [...d.kept, { n: d.last, title: message.title.slice(0, 120), body: message.body.slice(0, 400), at: new Date((this.deps.now ?? Date.now)()).toISOString(), ...(only ? { only } : {}), ...(message.asks ? { asks: true as const } : {}) }].slice(-MAX_KEPT);
      this.save();
      for (const a of apps) this.waiting.get(a.deviceId)?.();
    }
    const { keys } = this.load();
    await Promise.all(phones.map(async (p) => {
      const r = await sendPush(p, { id: message.id, title: message.title.slice(0, 120), body: message.body.slice(0, 400) }, keys, this.deps);
      if (r.ok) { result.sent += 1; return; }
      result.failed += 1; result.error = r.error; if (r.gone) this.turnOff([p.deviceId]);
      this.deps.log?.(`[MOBILE] alert not delivered: ${r.error}${r.gone ? '; alerts for this phone are off now' : ''}`);
    }));
    return result;
  }
}
