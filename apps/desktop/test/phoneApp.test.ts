/** The Android app's own line to this PC: alerts without a push service, and the one-tap connection from a connected page. */
import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PhoneAlerts } from '../src/host/phoneAlerts';
import { browser, pair, startServer, tempDir } from './mobileTestKit';

const dirs: string[] = []; const servers: Array<{ stop(): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const notice = (id: string) => ({ id, title: `Job ${id}`, body: 'The report is ready' });
const titles = (r: { alerts: { title: string }[] }) => r.alerts.map((a) => a.title);

describe('alerts for the app', () => {
  it('asking turns them on; each comes once, also after a dead spot and a restart of the PC', async () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const a = new PhoneAlerts(file);
    await a.send(notice('before')); // nobody has alerts on yet
    const first = await a.appAlerts('phone', 0, 0); expect(first).toEqual({ last: 0, alerts: [] }); expect(a.isOn('phone')).toBe(true); expect(a.count()).toBe(1);
    expect(await a.send(notice('1'))).toMatchObject({ sent: 1, failed: 0 }); await a.send(notice('2')); await a.send(notice('2'));
    const got = await a.appAlerts('phone', first.last, 0); expect(titles(got)).toEqual(['Job 1', 'Job 2']);
    // The answer was lost on the way: the same question gets the same answer, and with the new number there is nothing more.
    expect(titles(await a.appAlerts('phone', first.last, 0))).toEqual(['Job 1', 'Job 2']);
    const again = new PhoneAlerts(file); expect(await again.appAlerts('phone', got.last, 0)).toEqual({ last: got.last, alerts: [] });
    await again.send(notice('3')); expect(titles(await again.appAlerts('phone', got.last, 0))).toEqual(['Job 3']);
  });
  it('a question waits and is answered the moment there is something; asked 300 times with nothing new it writes nothing', async () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const a = new PhoneAlerts(file); await a.appAlerts('phone', 0, 0); fs.utimesSync(file, 1, 1);
    for (let i = 0; i < 300; i++) await a.appAlerts('phone', 0, 0); expect(fs.statSync(file).mtimeMs).toBe(1000);
    const t = Date.now(); const open = a.appAlerts('phone', 0, 20_000); await a.send(notice('now')); expect(titles(await open)).toEqual(['Job now']); expect(Date.now() - t).toBeLessThan(5_000);
  });
  it('a newer question ends the one before; a closed line and a stopping PC end it too', async () => {
    const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs))); const one = a.appAlerts('phone', 0, 20_000); const two = a.appAlerts('phone', 0, 20_000);
    expect((await one).alerts).toEqual([]); a.endWaiting(); expect((await two).alerts).toEqual([]);
    const gone = new AbortController(); const three = a.appAlerts('phone', 0, 20_000, gone.signal); gone.abort(); expect((await three).alerts).toEqual([]);
  });
  it('an app that comes later gets nothing old, a test alert reaches only its own phone, and a browser on the same phone is not told as well', async () => {
    const got: string[] = []; const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { fetchFn: (async (u: unknown) => { got.push(String(u)); return new Response('', { status: 201 }); }) as typeof fetch });
    await a.appAlerts('one', 0, 0); await a.send(notice('1')); expect((await a.appAlerts('two', 0, 0)).alerts).toEqual([]);
    await a.send(notice('test'), 'two'); expect(titles(await a.appAlerts('one', 0, 0))).toEqual(['Job 1']); expect(titles(await a.appAlerts('two', 0, 0))).toEqual(['Job test']);
    a.turnOn('three', browser().subscription); await a.appAlerts('three', 0, 0); await a.send(notice('2')); expect(got).toEqual([]);
  });
  it('what an app shows is not repeated when the PC lost its list, and an old alert is not delivered', async () => {
    let now = Date.parse('2027-01-01T10:00:00Z'); const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { now: () => now });
    expect(await a.appAlerts('phone', 57, 0)).toEqual({ last: 0, alerts: [] }); await a.send(notice('1')); expect(titles(await a.appAlerts('phone', 57, 0))).toEqual(['Job 1']);
    now += 13 * 3600_000; expect((await a.appAlerts('phone', 0, 0)).alerts).toEqual([]);
  });
  it('quiet hours hold for the app too', async () => {
    let now = new Date(2027, 0, 1, 23, 0).getTime(); const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { now: () => now }); await a.appAlerts('phone', 0, 0); a.setQuietHours({ from: '22:00', to: '07:00' });
    await a.send(notice('1')); await a.send(notice('2')); expect((await a.appAlerts('phone', 0, 0)).alerts).toEqual([]);
    now = new Date(2027, 0, 2, 7, 1).getTime(); await a.releaseHeld(); expect(titles(await a.appAlerts('phone', 0, 0))).toEqual(['2 notices while it was quiet']);
  });
});

describe('the app and the phone server', () => {
  it('only a paired phone gets alerts or a code; the code connects the app once; off and unpaired end it', async () => {
    const { server, base } = await startServer(dirs, {}); servers.push(server);
    const get = (path: string, cookie = '') => fetch(base + path, { headers: { cookie } });
    const post = (path: string, cookie = '', body: unknown = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });
    expect((await get('/api/app/alerts')).status).toBe(401); expect((await post('/api/app/handoff')).status).toBe(401); expect(server.alerts.count()).toBe(0);
    const page = (await pair(base, server.getPairingInfo().code)).cookie;
    const { code } = await (await post('/api/app/handoff', page)).json() as { code: string };
    const app = (await pair(base, code)).cookie; expect(app).not.toBe(page); expect((await post('/api/pair', '', { code })).status).toBe(401);
    expect(await (await get('/api/app/alerts', app)).json()).toEqual({ ok: true, last: 0, alerts: [] }); expect(server.alerts.count()).toBe(1);
    const open = get('/api/app/alerts?after=0&wait=20', app); await new Promise((r) => setTimeout(r, 150)); expect((await post('/api/alerts/test', app)).status).toBe(200);
    expect(titles(await (await open).json() as never)).toEqual(['Pandesh can reach you']);
    for (const q of ['after=-1', 'after=x', 'wait=1e99', 'after=1.5']) expect((await get(`/api/app/alerts?${q}`, app)).status).toBe(200);
    await post('/api/alerts', app, { on: false }); expect(server.alerts.count()).toBe(0);
    await get('/api/app/alerts', app); server.forgetDevice('all'); expect(server.alerts.count()).toBe(0); expect((await get('/api/app/alerts', app)).status).toBe(401);
  });
});
