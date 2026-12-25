/**
 * Alerts on the paired phones. Each phone switches them on itself, in the menu of its Pandesh page; nothing is sent to a phone that did not.
 * The phones and this PC's own push key live in one file beside the pairing file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetrySync } from '../../../../core/platform/renameRetry';
import { newVapidKeys, parsePushTarget, sendPush, type PushTarget, type VapidKeys } from './webPush';

interface AlertPhone extends PushTarget { deviceId: string; since: string }
interface AlertFile { version: 1; keys: VapidKeys; phones: AlertPhone[] }

/** A notice older than this says nothing useful on a phone any more (the PC was off). */
const TOO_OLD_MS = 12 * 3600_000;
const REMEMBERED = 200;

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
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as AlertFile;
      if (d?.version === 1 && typeof d.keys?.publicKey === 'string' && typeof d.keys.privateKey === 'string' && Array.isArray(d.phones)) this.data = { version: 1, keys: d.keys, phones: d.phones.filter((p) => p?.deviceId && parsePushTarget({ endpoint: p.endpoint, keys: p })) };
    } catch { /* none yet, or unreadable: the phones switch it on again */ }
    return (this.data ??= { version: 1, keys: newVapidKeys(), phones: [] });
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

  /** To every phone that wants alerts, or to one. A phone that cannot be reached is not tried again: the notice is on the PC as well. */
  async send(notice: { id: string; title: string; body: string; createdAt?: string }, only?: string): Promise<{ sent: number; failed: number; error?: string }> {
    const result: { sent: number; failed: number; error?: string } = { sent: 0, failed: 0 };
    const now = (this.deps.now ?? Date.now)(); const age = notice.createdAt ? now - Date.parse(notice.createdAt) : 0;
    const phones = this.load().phones.filter((p) => !only || p.deviceId === only);
    if (!phones.length || age > TOO_OLD_MS || this.sent.has(notice.id)) return result;
    this.sent.add(notice.id); if (this.sent.size > REMEMBERED) this.sent.delete(this.sent.values().next().value!);
    const { keys } = this.load();
    await Promise.all(phones.map(async (p) => {
      const r = await sendPush(p, { id: notice.id, title: notice.title.slice(0, 120), body: notice.body.slice(0, 400) }, keys, this.deps);
      if (r.ok) { result.sent += 1; return; }
      result.failed += 1; result.error = r.error; if (r.gone) this.turnOff([p.deviceId]);
      this.deps.log?.(`[MOBILE] alert not delivered: ${r.error}${r.gone ? '; alerts for this phone are off now' : ''}`);
    }));
    return result;
  }
}
