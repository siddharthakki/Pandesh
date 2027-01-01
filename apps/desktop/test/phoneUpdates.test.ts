/** New versions for the phone: what the PC offers, to whom, and that a file which is not whole is never offered. */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PhoneUpdates } from '../src/host/phoneUpdates';
import { pair, startServer, tempDir } from './mobileTestKit';

const dirs: string[] = []; const servers: Array<{ stop(): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const offer = (data: string, file: string, over: Record<string, unknown> = {}, body = 'an app') => {
  const dir = path.join(data, 'phone-apps'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${file}.apk`), body);
  fs.writeFileSync(path.join(dir, `${file}.json`), JSON.stringify({ package: 'com.example.lists', name: 'Lists', versionCode: 7, versionName: '1.0.7', bytes: body.length, ...over }));
};
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

describe('what the PC has for the phone', () => {
  it('offers an app from the folder with its checksum, the newest of two, and nothing that is half copied, wrong or named like Pandesh', async () => {
    const data = tempDir(dirs); offer(data, 'a'); offer(data, 'older', { versionCode: 6 }, 'old');
    offer(data, 'half', { package: 'com.example.half', bytes: 999 }); offer(data, 'own', { package: 'app.pandesh.phone', versionCode: 999_999 }); offer(data, 'odd', { package: '../../x' }); offer(data, 'zero', { package: 'com.example.zero', versionCode: 0 });
    fs.writeFileSync(path.join(data, 'phone-apps', 'broken.json'), '{'); fs.writeFileSync(path.join(data, 'phone-apps', 'alone.json'), JSON.stringify({ package: 'com.example.alone', versionCode: 1, bytes: 1 }));
    const u = new PhoneUpdates(tempDir(dirs), data); expect(await u.list()).toEqual([{ package: 'com.example.lists', name: 'Lists', versionCode: 7, versionName: '1.0.7', bytes: 6, sha256: sha('an app') }]);
    expect(await u.file('com.example.half')).toBeNull(); expect(await u.file('app.pandesh.phone')).toBeNull();
  });
  it('the mark changes only with what is on offer; 500 questions read the file once and write nothing', async () => {
    let now = 0; const data = tempDir(dirs); offer(data, 'a'); const u = new PhoneUpdates(tempDir(dirs), data, () => now); const first = await u.mark();
    const before = fs.readdirSync(data, { recursive: true }).length; for (let i = 0; i < 500; i++) { now += 60_000; expect(await u.mark()).toBe(first); } expect(fs.readdirSync(data, { recursive: true }).length).toBe(before);
    expect(await new PhoneUpdates(tempDir(dirs), data).mark()).toBe(first); // after a restart too
    offer(data, 'a', { versionCode: 8 }, 'a new app'); now += 60_000; expect(await u.mark()).not.toBe(first); expect((await u.list())[0]?.versionCode).toBe(8);
  });
  it('only a paired phone gets the list and the file, whole and unchanged', async () => {
    const dataDir = tempDir(dirs); const { server, base } = await startServer(dirs, { dataDir }); servers.push(server); offer(dataDir, 'a');
    const get = (p: string, cookie = '') => fetch(base + p, { headers: { cookie } });
    expect((await get('/api/app/updates')).status).toBe(401); expect((await get('/api/app/update?package=com.example.lists')).status).toBe(401);
    const { cookie } = await pair(base, server.getPairingInfo().code);
    const { apps } = await (await get('/api/app/updates', cookie)).json() as { apps: { package: string; sha256: string }[] }; const a = apps.find((x) => x.package === 'com.example.lists')!;
    const file = await get('/api/app/update?package=com.example.lists', cookie); expect(file.headers.get('content-length')).toBe('6'); expect(sha(await file.text())).toBe(a.sha256);
    expect(((await (await get('/api/app/alerts', cookie)).json()) as { apps: string }).apps).toContain('com.example.lists:7:');
    for (const p of ['', '../phone-apps/a', 'com.example.other']) expect((await get(`/api/app/update?package=${encodeURIComponent(p)}`, cookie)).status).toBe(404);
  });
});
