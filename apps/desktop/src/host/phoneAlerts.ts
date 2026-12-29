/**
 * Alerts on the paired phones. Each phone switches them on itself, in the menu of its Pandesh page; nothing is sent to a phone that did not.
 * The phones and this PC's own push key live in one file beside the pairing file.
 *
 * Quiet hours: a window of the PC's local time (e.g. 22:00 to 07:00, which may cross midnight) in which send() keeps
 * the notice instead of pushing it, except notices marked urgent. releaseHeld() lets the kept ones out again once the
 * window is over. With no quiet hours set everything works exactly as before.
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
/** The version stays 1: an older build that finds another one forgets the phones. It leaves out what it does not know. */
interface AlertFile { version: 1; keys: VapidKeys; phones: AlertPhone[]; quiet: QuietHours | null; held: HeldNotice[] }

/** A notice older than this says nothing useful on a phone any more (the PC was off). */
const TOO_OLD_MS = 12 * 3600_000;
const REMEMBERED = 200;
/** At most this many notices wait for the quiet hours to end; the newest ones stay. */
const MAX_HELD = 20;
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

export interface PhoneAlertsDeps { fetchFn?: typeof fetch; now?: () => number; log?: (message: string) => void }

export class PhoneAlerts {
  private data: AlertFile | null = null;
  /** One notice goes out once, also when the PC's own toast fails and is tried again. */
  private readonly sent = new Set<string>();

  constructor(private readonly file: string, private readonly deps: PhoneAlertsDeps = {}) {}
  static fileIn(dataDir: string): string { return path.join(dataDir, 'phone-alerts.json'); }

  private load(): AlertFile {
    if (this.data) return this.data;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; keys?: VapidKeys; phones?: AlertPhone[]; quiet?: unknown; held?: unknown } | null;
      if (d?.version === 1 && typeof d.keys?.publicKey === 'string' && typeof d.keys.privateKey === 'string' && Array.isArray(d.phones)) this.data = {
        version: 1, keys: d.keys,
        phones: d.phones.filter((p) => p?.deviceId && parsePushTarget({ endpoint: p.endpoint, keys: p })),
        quiet: parseQuietHours(d.quiet),
        held: Array.isArray(d.held) ? d.held.filter((h) => h && typeof h.id === 'string' && typeof h.title === 'string' && typeof h.body === 'string') : [],
      };
    } catch { /* none yet, or unreadable: the phones switch it on again */ }
    return (this.data ??= { version: 1, keys: newVapidKeys(), phones: [], quiet: null, held: [] });
  }
  private save(): void {
    const tmp = `${this.file}.tmp`; fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.load(), null, 2), { mode: 0o600 }); renameWithRetrySync(tmp, this.file);
  }

  publicKey(): string { return this.load().keys.publicKey; }
  isOn(deviceId: string): boolean { return this.load().phones.some((p) => p.deviceId === deviceId); }
  count(): number { return this.load().phones.length; }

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
    if (left.length !== d.phones.length) { d.phones = left; this.save(); }
  }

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
  async send(notice: { id: string; title: string; body: string; createdAt?: string; urgent?: boolean }, only?: string): Promise<{ sent: number; failed: number; error?: string; held?: number }> {
    const result: { sent: number; failed: number; error?: string; held?: number } = { sent: 0, failed: 0 };
    const now = (this.deps.now ?? Date.now)(); const age = notice.createdAt ? now - Date.parse(notice.createdAt) : 0;
    const phones = this.load().phones.filter((p) => !only || p.deviceId === only);
    if (!phones.length || age > TOO_OLD_MS || this.sent.has(notice.id)) return result;
    // Quiet hours: the notice waits for the window to end (at most MAX_HELD of them); an urgent one goes out at once, and so does one that a
    // single phone asked for just now ("Try it").
    if (this.inQuietHours(now) && !only) {
      if (!notice.urgent) { this.hold(notice, now); return { sent: 0, failed: 0, held: 1 }; }
      result.held = 0;
    }
    this.remember(notice.id);
    const delivered = await this.deliver(phones, notice);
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
    if (!d.phones.length) return { sent: 0, failed: 0 };
    if (held.length === 1) {
      const h = held[0];
      const r = await this.deliver(d.phones, { id: h.id, title: h.title, body: h.body });
      return { sent: r.sent, failed: r.failed };
    }
    const r = await this.deliver(d.phones, { id: `quiet_${(this.deps.now ?? Date.now)()}`, title: `${held.length} notices while it was quiet`, body: held.map((h) => h.title).join('; ') });
    return { sent: r.sent, failed: r.failed };
  }

  private async deliver(phones: AlertPhone[], message: { id: string; title: string; body: string }): Promise<{ sent: number; failed: number; error?: string }> {
    const result: { sent: number; failed: number; error?: string } = { sent: 0, failed: 0 };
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
