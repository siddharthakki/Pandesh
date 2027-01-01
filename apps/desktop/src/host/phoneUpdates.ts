/**
 * New versions for the person's phone, from this PC: Pandesh's own app, which comes with this build, and apps of theirs that they put into the data
 * folder (`phone-apps/<name>.apk` with a `<name>.json` beside it, written by apps/android/offer-app.mjs). The Android app asks what there is, fetches
 * what is newer than what it has, and lets Android install it. Android takes an update only when it is signed with the key of the installed app, so a
 * file that somebody else puts here cannot replace anything.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { phoneAppIn } from './mobileAssets';

export interface PhoneUpdate { package: string; name: string; versionCode: number; versionName: string; bytes: number; sha256: string }
interface Found extends PhoneUpdate { file: string }

const PACKAGE = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/i;
const MOST_BYTES = 600 * 1024 * 1024;
const MOST_FILES = 20;
/** The folder is looked at again after this; a phone asks about once a minute. */
const LOOK_MS = 15_000;

export class PhoneUpdates {
  private readonly hashes = new Map<string, string>();
  private seen: { at: number; list: Promise<Found[]> } | null = null;
  constructor(private readonly assetsDir: string, private readonly dataDir: string, private readonly now: () => number = Date.now) {}

  private async hash(file: string, stat: fs.Stats): Promise<string> {
    const key = `${file}|${stat.size}|${stat.mtimeMs}`; const known = this.hashes.get(key); if (known) return known;
    const h = crypto.createHash('sha256'); for await (const part of fs.createReadStream(file)) h.update(part as Buffer);
    if (this.hashes.size > 50) this.hashes.clear(); const sha = h.digest('hex'); this.hashes.set(key, sha); return sha;
  }

  private async look(): Promise<Found[]> {
    const out = new Map<string, Found>();
    const own = phoneAppIn(this.assetsDir);
    if (own) try { out.set('app.pandesh.phone', { package: 'app.pandesh.phone', name: 'Pandesh', versionCode: own.build, versionName: `1.0.${own.build}`, bytes: own.bytes, sha256: await this.hash(own.file, fs.statSync(own.file)), file: own.file }); } catch { /* gone in this moment: an update of Pandesh is running */ }
    const dir = path.join(this.dataDir, 'phone-apps'); let names: string[] = []; try { names = fs.readdirSync(dir).filter((n) => /\.json$/i.test(n)).slice(0, MOST_FILES); } catch { /* there is none */ }
    for (const n of names) {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as Record<string, unknown>; const file = path.join(dir, n.replace(/\.json$/i, '.apk')); const stat = fs.lstatSync(file);
        // Half copied, or a note that belongs to another file: the phone would throw it away, so it is not offered.
        if (!stat.isFile() || stat.size > MOST_BYTES || stat.size !== a.bytes || typeof a.package !== 'string' || !PACKAGE.test(a.package) || a.package === 'app.pandesh.phone' || !Number.isSafeInteger(a.versionCode) || (a.versionCode as number) < 1) continue;
        const had = out.get(a.package); if (had && had.versionCode >= (a.versionCode as number)) continue;
        out.set(a.package, { package: a.package, name: String(a.name ?? a.package).slice(0, 40), versionCode: a.versionCode as number, versionName: String(a.versionName ?? a.versionCode).slice(0, 40), bytes: stat.size, sha256: await this.hash(file, stat), file });
      } catch { /* this one is not offered; the others are */ }
    }
    return [...out.values()];
  }

  private found(): Promise<Found[]> {
    if (!this.seen || this.now() - this.seen.at > LOOK_MS) this.seen = { at: this.now(), list: this.look() };
    return this.seen.list;
  }
  async list(): Promise<PhoneUpdate[]> { return (await this.found()).map(({ file: _file, ...u }) => u); }
  /** Changes when there is something else on offer: the phone asks for the list only then. */
  async mark(): Promise<string> { return (await this.found()).map((u) => `${u.package}:${u.versionCode}:${u.sha256.slice(0, 8)}`).sort().join(','); }
  async file(pkg: string): Promise<{ file: string; bytes: number } | null> { const u = (await this.found()).find((x) => x.package === pkg); return u ? { file: u.file, bytes: u.bytes } : null; }
}
