import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PhoneAlerts } from '../src/host/phoneAlerts';
import { browser, pair, startServer, tempDir } from './mobileTestKit';

const dirs: string[] = []; const servers: Array<{ stop(): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
/** A push service that notes what it was given. */
const service = (status = () => 201) => { const got: Array<{ url: string; body: Uint8Array }> = []; const fetchFn = (async (url: unknown, init: any) => { got.push({ url: String(url), body: init.body }); return new Response(null, { status: status() }); }) as typeof fetch; return { got, fetchFn }; };
const notice = (id: string, createdAt?: string) => ({ id, title: 'Job done', body: 'The report is ready', ...(createdAt ? { createdAt } : {}) });

describe('alerts on the phone', () => {
  it('go only to a phone that asked for them, once per notice, and survive a restart', async () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const s = service(); const phone = browser(); const a = new PhoneAlerts(file, { fetchFn: s.fetchFn });
    expect(await a.send(notice('n0'))).toEqual({ sent: 0, failed: 0 }); expect(fs.existsSync(file)).toBe(false);
    expect(a.turnOn('phone-1', phone.subscription)).toBe(true); expect(await a.send(notice('n1'))).toEqual({ sent: 1, failed: 0 });
    // The toast on the PC failed and is tried again: the phone is not told again.
    for (let i = 0; i < 300; i++) await a.send(notice('n1')); expect(s.got).toHaveLength(1); expect(phone.read(s.got[0].body)).toEqual({ id: 'n1', title: 'Job done', body: 'The report is ready' });
    const again = new PhoneAlerts(file, { fetchFn: s.fetchFn }); expect(again.publicKey()).toBe(a.publicKey()); expect(again.isOn('phone-1')).toBe(true);
  });
  it('the same answer of the phone at every start writes nothing', () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const a = new PhoneAlerts(file); const phone = browser(); a.turnOn('p', phone.subscription); fs.utimesSync(file, 1, 1);
    for (let i = 0; i < 300; i++) a.turnOn('p', phone.subscription); expect(fs.statSync(file).mtimeMs).toBe(1000); expect(a.count()).toBe(1);
  });
  it('an old notice stays on the PC; a phone that is gone is forgotten, one that is only out of reach is kept', async () => {
    let status = 503; const s = service(() => status); const now = Date.parse('2026-12-25T18:00:00Z'); const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { fetchFn: s.fetchFn, now: () => now }); a.turnOn('p', browser().subscription);
    await a.send(notice('old', '2026-12-24T18:00:00Z')); expect(s.got).toHaveLength(0);
    expect(await a.send(notice('n1', '2026-12-25T17:59:00Z'))).toMatchObject({ sent: 0, failed: 1 }); expect(a.isOn('p')).toBe(true);
    status = 410; await a.send(notice('n2')); expect(a.isOn('p')).toBe(false);
  });
  it('an address outside the push services is refused, and a broken file only means that alerts are off', () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); expect(new PhoneAlerts(file).turnOn('p', browser('https://192.168.1.1/x').subscription)).toBe(false);
    fs.writeFileSync(file, '{ broken'); expect(new PhoneAlerts(file).count()).toBe(0);
  });
});

describe('the phone switches them itself', () => {
  it('only a paired phone; on, a test, off; unpairing ends them', async () => {
    const s = service(); const { server, base } = await startServer(dirs, { pushFetch: s.fetchFn }); servers.push(server); const phone = browser();
    const call = (path: string, cookie: string, body?: unknown) => fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
    expect((await call('/api/alerts', '')).status).toBe(401); expect((await call('/api/alerts', '', { on: true, subscription: phone.subscription })).status).toBe(401);
    const { cookie } = await pair(base, server.getPairingInfo().code);
    const first = await (await call('/api/alerts', cookie)).json() as any; expect(first).toMatchObject({ ok: true, on: false }); expect(Buffer.from(first.key, 'base64url')).toHaveLength(65);
    expect((await call('/api/alerts/test', cookie, {})).status).toBe(502); expect((await call('/api/alerts', cookie, { on: true, subscription: { endpoint: 'https://evil.example/x', keys: phone.subscription.keys } })).status).toBe(400);
    expect((await call('/api/alerts', cookie, { on: true, subscription: phone.subscription })).status).toBe(200); expect((await call('/api/alerts/test', cookie, {})).status).toBe(200); expect(phone.read(s.got[0].body).title).toBe('Pandesh can reach you');
    await call('/api/alerts', cookie, { on: false }); expect(server.alerts.count()).toBe(0);
    await call('/api/alerts', cookie, { on: true, subscription: phone.subscription }); expect(server.alerts.count()).toBe(1); server.forgetDevice('all'); expect(server.alerts.count()).toBe(0);
  });
});
