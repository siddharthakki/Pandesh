import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { dueNow, PhoneAlerts } from '../src/host/phoneAlerts';
import { browser, pair, startServer, tempDir } from './mobileTestKit';

const dirs: string[] = []; const servers: Array<{ stop(): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
/** A push service that notes what it was given. */
const service = (status = () => 201) => { const got: Array<{ url: string; body: Uint8Array }> = []; const fetchFn = (async (url: unknown, init: any) => { got.push({ url: String(url), body: init.body }); return new Response(null, { status: status() }); }) as typeof fetch; return { got, fetchFn }; };
const notice = (id: string, createdAt?: string) => ({ id, title: 'Job done', body: 'The report is ready', ...(createdAt ? { createdAt } : {}) });
/** A local wall-clock time on 29 December 2026, for the quiet-hours tests. */
const at = (h: number, m: number) => new Date(2026, 11, 29, h, m, 0, 0).getTime();
const heldIn = (file: string): Array<{ id: string; title?: string }> => (JSON.parse(fs.readFileSync(file, 'utf8')).held ?? []) as Array<{ id: string; title?: string }>;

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

describe('quiet hours', () => {
  it('setQuietHours takes only two valid "HH:MM" times, and null switches it off', () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const a = new PhoneAlerts(file);
    expect(a.quietHours()).toBe(null);
    for (const bad of [
      { from: '25:00', to: '07:00' }, { from: '7:00', to: '07:00' }, { from: '22:0', to: '07:00' }, { from: '22:00', to: '7:00' },
      { from: '', to: '' }, { from: 22, to: '07:00' }, { from: '22:00', to: 7 }, { from: '22:00' }, { to: '07:00' },
      '22:00-07:00', 42, true, [], {}, null, undefined,
    ]) expect(a.setQuietHours(bad as any)).toBe(bad === null ? true : false);
    // null was accepted above (it switches off); everything invalid left nothing set and wrote nothing.
    expect(a.quietHours()).toBe(null); expect(fs.existsSync(file)).toBe(false);
    expect(a.setQuietHours({ from: '22:00', to: '07:00' })).toBe(true);
    expect(a.quietHours()).toEqual({ from: '22:00', to: '07:00' });
    expect(a.setQuietHours(null)).toBe(true); expect(a.quietHours()).toBe(null);
  });
  it('setting the same value again writes nothing', () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs)); const a = new PhoneAlerts(file);
    a.setQuietHours({ from: '22:00', to: '07:00' }); fs.utimesSync(file, 1, 1);
    expect(a.setQuietHours({ from: '22:00', to: '07:00' })).toBe(true);
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    expect(a.setQuietHours(null)).toBe(true); fs.utimesSync(file, 1, 1);
    expect(a.setQuietHours(null)).toBe(true);
    expect(fs.statSync(file).mtimeMs).toBe(1000);
  });
  it('quiet hours survive a restart in the same file', () => {
    const file = PhoneAlerts.fileIn(tempDir(dirs));
    const a = new PhoneAlerts(file); a.setQuietHours({ from: '22:30', to: '06:45' });
    const b = new PhoneAlerts(file);
    expect(b.quietHours()).toEqual({ from: '22:30', to: '06:45' });
  });
  it('send() keeps the notice during quiet hours; an urgent one goes out at once with held: 0', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs));
    const a = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 0) });
    a.turnOn('p', browser().subscription);
    a.setQuietHours({ from: '22:00', to: '07:00' });
    expect(await a.send(notice('n1'))).toEqual({ sent: 0, failed: 0, held: 1 });
    expect(s.got).toHaveLength(0);
    expect(heldIn(file)).toHaveLength(1); expect(heldIn(file)[0].id).toBe('n1');
    expect(await a.send({ ...notice('n2'), urgent: true })).toEqual({ sent: 1, failed: 0, held: 0 });
    expect(s.got).toHaveLength(1);
  });
  it('the same notice twice is kept once, and only the newest 20 stay, also over a restart', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs)); const phone = browser();
    const night = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 0) });
    night.turnOn('p', phone.subscription);
    night.setQuietHours({ from: '22:00', to: '07:00' });
    for (let i = 1; i <= 25; i++) await night.send(notice(`n${i}`));
    await night.send(notice('n25')); // the same notice again: still one entry
    const held = heldIn(file);
    expect(held).toHaveLength(20);
    expect(held.map((h) => h.id)).toEqual(Array.from({ length: 20 }, (_, i) => `n${i + 6}`));
    // Over a restart the 20 are still there and go out as one alert.
    const morning = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(12, 0) });
    expect(await morning.releaseHeld()).toEqual({ sent: 1, failed: 0 });
    expect(phone.read(s.got[0].body).title).toBe('20 notices while it was quiet');
  });
  it('the window may cross midnight', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs));
    const night = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 30) });
    night.turnOn('p', browser().subscription);
    night.setQuietHours({ from: '22:00', to: '07:00' });
    const mk = (h: number, m: number) => new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(h, m) });
    expect((await night.send(notice('q1'))).held).toBe(1);            // 23:30 inside
    expect((await mk(6, 59).send(notice('q2'))).held).toBe(1);        // 06:59 inside
    expect(await mk(7, 0).send(notice('q3'))).not.toHaveProperty('held');   // 07:00 outside
    expect(await mk(12, 0).send(notice('q4'))).not.toHaveProperty('held');  // midday outside
    expect(await mk(21, 59).send(notice('q5'))).not.toHaveProperty('held'); // just before
    expect((await mk(22, 0).send(notice('q6'))).held).toBe(1);        // 22:00 inside
    expect(s.got).toHaveLength(3);
    // A same-day window behaves the same.
    const b = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(9, 0) });
    b.setQuietHours({ from: '09:00', to: '17:00' });
    expect((await b.send(notice('q7'))).held).toBe(1);                // 09:00 inside
    expect((await mk(8, 59).send(notice('q8'))).sent).toBe(1);        // just before
    expect((await mk(16, 59).send(notice('q9'))).held).toBe(1);       // just before the end
    expect((await mk(17, 0).send(notice('q10'))).sent).toBe(1);       // the end is outside
  });
  it('releaseHeld sends one kept notice as it is and forgets it', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs)); const phone = browser();
    const night = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 0) });
    night.turnOn('p', phone.subscription);
    night.setQuietHours({ from: '22:00', to: '07:00' });
    await night.send(notice('one'));
    expect(s.got).toHaveLength(0);
    const morning = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(12, 0) });
    expect(await morning.releaseHeld()).toEqual({ sent: 1, failed: 0 });
    expect(s.got).toHaveLength(1);
    expect(morning.publicKey()).toBe(night.publicKey());
    expect(phone.read(s.got[0].body)).toEqual({ id: 'one', title: 'Job done', body: 'The report is ready' });
    expect(heldIn(file)).toHaveLength(0);
    expect(await morning.releaseHeld()).toEqual({ sent: 0, failed: 0 }); // nothing kept any more
    expect(s.got).toHaveLength(1);
  });
  it('releaseHeld sends more than one as ONE alert with the titles in the text', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs)); const phone = browser();
    const night = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 0) });
    night.turnOn('p', phone.subscription);
    night.setQuietHours({ from: '22:00', to: '07:00' });
    await night.send({ id: 'a', title: 'Report ready', body: 'b' });
    await night.send({ id: 'b', title: 'Build failed', body: 'b' });
    await night.send({ id: 'c', title: 'Backup done', body: 'b' });
    const morning = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(8, 0) });
    expect(await morning.releaseHeld()).toEqual({ sent: 1, failed: 0 });
    expect(s.got).toHaveLength(1);
    const sent = phone.read(s.got[0].body);
    expect(sent.title).toBe('3 notices while it was quiet');
    expect(sent.body).toBe('Report ready; Build failed; Backup done');
    expect(heldIn(file)).toHaveLength(0);
  });
  it('releaseHeld in quiet hours or with nothing kept does nothing and writes nothing', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs));
    const a = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(23, 0) });
    a.turnOn('p', browser().subscription);
    a.setQuietHours({ from: '22:00', to: '07:00' });
    fs.utimesSync(file, 1, 1);
    expect(await a.releaseHeld()).toEqual({ sent: 0, failed: 0 }); // nothing kept yet
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    await a.send(notice('held-one'));
    fs.utimesSync(file, 1, 1);
    for (let i = 0; i < 5; i++) expect(await a.releaseHeld()).toEqual({ sent: 0, failed: 0 }); // still quiet hours
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    expect(s.got).toHaveLength(0);
    const day = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => at(12, 0) });
    expect(await day.releaseHeld()).toEqual({ sent: 1, failed: 0 });
    fs.utimesSync(file, 1, 1);
    for (let i = 0; i < 5; i++) expect(await day.releaseHeld()).toEqual({ sent: 0, failed: 0 }); // nothing kept: no writes
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    expect(s.got).toHaveLength(1);
  });
  it('a trial asked for on one phone goes out at once, a kept notice is not sent again later, and an older build still finds its phones', async () => {
    const s = service(); const file = PhoneAlerts.fileIn(tempDir(dirs)); let now = at(23, 0); const a = new PhoneAlerts(file, { fetchFn: s.fetchFn, now: () => now });
    a.turnOn('p', browser().subscription); a.turnOn('q', browser('https://fcm.googleapis.com/fcm/send/other').subscription); a.setQuietHours({ from: '22:00', to: '07:00' });
    expect(await a.send(notice('try'), 'p')).toEqual({ sent: 1, failed: 0 }); expect(heldIn(file)).toHaveLength(0);
    await a.send(notice('n1')); fs.utimesSync(file, 1, 1); await a.send(notice('n1')); expect(fs.statSync(file).mtimeMs).toBe(1000);
    now = at(12, 0); expect(await a.releaseHeld()).toEqual({ sent: 2, failed: 0 }); expect(await a.send(notice('n1'))).toEqual({ sent: 0, failed: 0 }); expect(s.got).toHaveLength(3);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')); expect(stored.version).toBe(1); expect(stored.phones).toHaveLength(2);
  });
  it('a reminder comes at its time, in the night too, and a daily one again the next day', async () => {
    const s = service(); const phone = browser(); let now = at(5, 30); const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { fetchFn: s.fetchFn, now: () => now });
    a.turnOn('p', phone.subscription); a.setQuietHours({ from: '22:00', to: '07:00' }); const r = { id: 'r1', title: 'Reminder', body: 'Leave for the train' };
    expect(await a.send(dueNow(r, now))).toMatchObject({ sent: 1 }); expect(await a.send(dueNow(r, now))).toMatchObject({ sent: 0 }); expect(phone.read(s.got[0].body).body).toBe('Leave for the train');
    now += 24 * 3600_000; expect(await a.send(dueNow(r, now))).toMatchObject({ sent: 1 });
  });
  it('with no quiet hours set, send works exactly as before', async () => {
    const s = service(); const a = new PhoneAlerts(PhoneAlerts.fileIn(tempDir(dirs)), { fetchFn: s.fetchFn });
    a.turnOn('p', browser().subscription);
    expect(await a.send(notice('n1'))).toEqual({ sent: 1, failed: 0 });
    expect(await a.send(notice('n1'))).toEqual({ sent: 0, failed: 0 });
    expect(s.got).toHaveLength(1);
  });
});

describe('the alerts route carries quiet hours', () => {
  it('GET tells the quiet hours; POST sets or clears them from a paired phone', async () => {
    const s = service(); const { server, base } = await startServer(dirs, { pushFetch: s.fetchFn }); servers.push(server);
    const { cookie } = await pair(base, server.getPairingInfo().code);
    const call = (path: string, body?: unknown) => fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
    const get = async () => (await (await call('/api/alerts')).json()) as any;
    expect(await get()).toMatchObject({ ok: true, quiet: null });
    expect((await call('/api/alerts', { quiet: { from: '22:00', to: '07:00' } })).status).toBe(200);
    expect((await get()).quiet).toEqual({ from: '22:00', to: '07:00' });
    expect(server.alerts.quietHours()).toEqual({ from: '22:00', to: '07:00' });
    // Invalid times must not change state.
    expect((await call('/api/alerts', { quiet: { from: '25:00', to: '07:00' } })).status).toBe(400);
    expect((await call('/api/alerts', { quiet: { from: '22:00' } })).status).toBe(400);
    expect((await call('/api/alerts', { quiet: 'night' })).status).toBe(400);
    expect((await get()).quiet).toEqual({ from: '22:00', to: '07:00' });
    expect(server.alerts.quietHours()).toEqual({ from: '22:00', to: '07:00' });
    expect((await call('/api/alerts', { quiet: null })).status).toBe(200);
    expect((await get()).quiet).toBe(null);
    expect(server.alerts.quietHours()).toBe(null);
    // Without a paired phone nothing is accepted.
    expect((await fetch(base + '/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quiet: { from: '22:00', to: '07:00' } }) })).status).toBe(401);
  });
});
