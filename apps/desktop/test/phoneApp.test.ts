/** The Android app's own line to this PC: alerts without a push service, and the one-tap connection from a connected page. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PhoneAlerts } from '../src/host/phoneAlerts';
// @ts-expect-error a build script without types
import { addPhoneApp, androidTools } from '../scripts/lib/phone-app.mjs';
import { appLive } from '../src/host/phoneLive';
import { browser, mockSession, pair, startServer, tempDir } from './mobileTestKit';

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

describe('the running job and the waiting question on the app', () => {
  const live = (over: Record<string, unknown> = {}) => { const s = { coreState: 'connected', model: 'm', running: false, attemptId: null as string | null, selectedConversationId: 'c', activeConversationId: 'c', pendingApproval: null as unknown, pendingImageApproval: null, pendingWeatherApproval: null, workspaceActivities: [] as unknown[], lastTurnOutcome: null, blockedReason: null, ...over }; return s; };
  const setup = async () => {
    let snap = live(); const session = mockSession({ snapshot: () => snap }); const { server, base } = await startServer(dirs, { session }); servers.push(server);
    const app = (await pair(base, server.getPairingInfo().code)).cookie;
    const ask = async (mark: string | null, wait = 20) => (await fetch(`${base}/api/app/alerts?after=0&wait=${wait}${mark === null ? '' : `&live=${mark}`}`, { headers: { cookie: app } })).json() as Promise<{ live?: { mark: string; running: boolean; step: string | null; done: number; total: number; decision: { id: string; title: string; about: string } | null }; alerts: { asks?: true }[] }>;
    const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: app }, body: JSON.stringify(body) });
    return { server, session, ask, post, set: (over: Record<string, unknown>) => { snap = live(over); session.emit({ kind: 'activity', at: '', summary: '' }); } };
  };
  const card = { approvalId: 'ap-1', toolName: 'write_file', scope: 'x', gate: 'mutation', paths: ['C:\\Work\\notes.txt'], detail: 'secret detail' };

  it('an older app is told nothing new; a new one gets the state at once, and then waits', async () => {
    const t = await setup(); expect((await t.ask(null, 0)).live).toBeUndefined();
    const first = await t.ask(''); expect(first.live).toMatchObject({ running: false, decision: null });
    const from = Date.now(); const open = t.ask(first.live!.mark); await new Promise((r) => setTimeout(r, 100));
    t.set({ running: true, attemptId: 'a1' }); const next = await open; expect(next.live).toMatchObject({ running: true, step: null }); expect(Date.now() - from).toBeLessThan(3_000);
  });
  it('a question is told at once, a mere next step takes its time, and the same state wakes nobody', async () => {
    const t = await setup(); const step = (title: string) => ({ running: true, attemptId: 'a1', workspaceActivities: [{ state: 'running', title, kind: 'x', startedAt: '' }] });
    t.set(step('Reading')); let mark = (await t.ask('')).live!.mark; let from = Date.now();
    const open = t.ask(mark); await new Promise((r) => setTimeout(r, 50)); for (let i = 0; i < 50; i++) t.set(step('Reading')); t.set(step('Writing'));
    const r = await open; expect(r.live!.step).toBe('Writing'); expect(Date.now() - from).toBeGreaterThan(4_000); mark = r.live!.mark;
    from = Date.now(); const q = t.ask(mark); await new Promise((r2) => setTimeout(r2, 50)); t.set({ ...step('Writing'), pendingApproval: card });
    const asked = (await q).live!; expect(asked.decision).toMatchObject({ id: 'ap-1', title: 'Write a file', about: 'C:\\Work\\notes.txt' }); expect(JSON.stringify(asked)).not.toContain('secret'); expect(Date.now() - from).toBeLessThan(2_000);
  }, 15_000);
  it('yes and no go to the question that was shown; Stop only to the job that was shown', async () => {
    const t = await setup(); t.set({ running: true, attemptId: 'a2', pendingApproval: card });
    expect((await t.post('/api/approval', { approvalId: 'ap-1', kind: 'tool', resolution: 'approved' })).status).toBe(200); expect(t.session.resolvePending).toHaveBeenCalledWith('ap-1', 'approved');
    expect((await t.post('/api/cancel', { attemptId: 'a1' })).status).toBe(409); expect(t.session.cancel).not.toHaveBeenCalled();
    expect((await t.post('/api/cancel', { attemptId: 'a2' })).status).toBe(200); expect((await t.post('/api/cancel', {})).status).toBe(200); expect(t.session.cancel).toHaveBeenCalledTimes(2);
  });
  it('the alert that a question waits says so, and the plan counts', async () => {
    const t = await setup(); await t.ask(null, 0); await t.server.alerts.send({ id: 'x', title: 'Pandesh needs your OK', body: 'b', asks: true }); expect((await t.ask(null, 0)).alerts[0]!.asks).toBe(true);
    const plan = [{ content: 'One', status: 'completed' as const }, { content: 'Two', status: 'in_progress' as const }, { content: 'Three', status: 'pending' as const }];
    expect(appLive({ running: true, attemptId: 'a', activity: null, plan, decision: null })).toMatchObject({ step: 'Two', done: 1, total: 3 });
    expect(appLive({ running: false, attemptId: 'a', activity: null, plan, decision: null })).toMatchObject({ attemptId: null, step: null, done: 0, total: 0 });
  });
  it('a message that waited for the PC is confirmed without waiting for its answer, once; one that cannot be taken says so', async () => {
    const t = await setup(); t.session.submitTask.mockImplementation(() => new Promise(() => {}) as never); const from = Date.now();
    for (let i = 0; i < 2; i++) expect(await (await t.post('/api/submit', { text: 'Water the plants', clientMessageId: 'later-message-1', later: true })).json()).toMatchObject({ ok: true });
    expect(t.session.submitTask).toHaveBeenCalledTimes(1); expect(Date.now() - from).toBeLessThan(6_000);
    t.session.submitTask.mockImplementation(async () => { throw new Error('No model'); }); expect((await t.post('/api/submit', { text: 'Again', clientMessageId: 'later-message-2', later: true })).status).toBe(422);
  }, 10_000);
});

describe('the app itself, from the PC', () => {
  it('only a paired phone gets it, whole; a build without it says so, and so does one with half a file', async () => {
    const root = tempDir(dirs); const mobile = path.join(root, 'mobile'); fs.cpSync(path.resolve('apps/desktop/renderer/mobile'), mobile, { recursive: true });
    const { server, base } = await startServer(dirs, { assetsDir: mobile }); servers.push(server); const url = base + '/api/app/Pandesh.apk';
    const headers = { cookie: (await pair(base, server.getPairingInfo().code)).cookie }; const about = async () => (await fetch(base + '/api/app', { headers })).json();
    expect(await about()).toEqual({ ok: true, build: null, bytes: 0 }); expect((await fetch(url, { headers })).status).toBe(404);
    const made: unknown[] = []; const project = path.join(root, 'repo'); const apk = path.join(project, 'apps/android/app/build/outputs/apk/release'); fs.mkdirSync(apk, { recursive: true }); fs.writeFileSync(path.join(apk, 'app-release.apk'), 'an old one');
    expect(addPhoneApp({ repoRoot: project, rendererDir: root, build: 436, run: (...a: unknown[]) => { made.push(a); fs.writeFileSync(path.join(apk, 'app-release.apk'), 'the app'); }, tools: { java: 'j', sdk: 's' } })).toMatchObject({ build: 436, bytes: 7 }); expect(made).toHaveLength(1);
    expect(await about()).toEqual({ ok: true, build: 436, bytes: 7 }); expect((await fetch(url)).status).toBe(401);
    const got = await fetch(url, { headers }); expect([got.headers.get('content-type'), await got.text()]).toEqual(['application/vnd.android.package-archive', 'the app']);
    fs.writeFileSync(path.join(root, 'phone-app', 'Pandesh.apk'), 'the'); expect((await about() as { build: null }).build).toBeNull();
  });
  it('an empty folder of an uninstalled Android Studio is not taken for Java', () => {
    const root = tempDir(dirs); const studio = (n: string) => path.join(root, 'Android', n, 'jbr'); fs.mkdirSync(studio('Android Studio'), { recursive: true }); fs.mkdirSync(path.join(root, 'Android', 'Sdk', 'platforms'), { recursive: true });
    const env = { ProgramFiles: root, LOCALAPPDATA: root } as never; expect(androidTools(env)).toBeNull();
    fs.mkdirSync(path.join(studio('Android Studio1'), 'lib'), { recursive: true }); fs.writeFileSync(path.join(studio('Android Studio1'), 'lib', 'jvm.cfg'), ''); expect(androidTools(env)).toEqual({ java: studio('Android Studio1'), sdk: path.join(root, 'Android', 'Sdk') });
  });
  it('without the tools the build goes on; an app that does not build stops it, and the PC keeps its own Java', () => {
    const java = process.env.JAVA_HOME; expect(addPhoneApp({ repoRoot: 'x', rendererDir: 'x', build: 1, run: () => { throw new Error('never'); }, tools: null })).toBeNull();
    expect(() => addPhoneApp({ repoRoot: 'x', rendererDir: 'x', build: 1, run: () => { throw new Error('does not compile'); }, tools: { java: 'j', sdk: 's' } })).toThrow('does not compile'); expect(process.env.JAVA_HOME).toBe(java);
  });
});

describe('what the chat wants from the phone, over the app\'s line', () => {
  it('reaches the phone that may do it, at once, and its answer comes back; another phone cannot answer for it', async () => {
    const asks: { id: string; phone: string; what: string; args: Record<string, unknown> }[][] = []; const reported: unknown[] = []; const answered: unknown[] = [];
    const session = mockSession({ reportPhones: async (p: unknown) => { reported.push(p); }, takePhoneAsks: async () => { await new Promise((r) => setTimeout(r, 20)); return asks.shift() ?? []; }, answerPhoneAsk: async (a: unknown) => { answered.push(a); return true; } });
    const { server, base } = await startServer(dirs, { session }); servers.push(server); const headers = { cookie: (await pair(base, server.getPairingInfo().code)).cookie, 'Content-Type': 'application/json' };
    const line = async (q: string) => (await fetch(`${base}/api/app/alerts?after=0&${q}`, { headers })).json() as Promise<{ asks?: { id: string; what: string }[] }>;
    await line('wait=0'); expect(reported).toEqual([]); // an app that may do nothing is not announced, and Core is not asked
    await line('wait=0&can=notes,screen,root'); const phone = (reported[0] as { id: string; can: string[] }[])[0]!; expect(phone.can).toEqual(['notes', 'screen']);
    const open = line('wait=20&can=notes,screen'); await new Promise((r) => setTimeout(r, 60)); const from = Date.now(); asks.push([{ id: 'q1', phone: phone.id, what: 'look', args: {} }]);
    expect((await open).asks).toEqual([{ id: 'q1', what: 'look', args: {} }]); expect(Date.now() - from).toBeLessThan(2_000); expect((await line('wait=0&can=notes,screen')).asks).toBeUndefined();
    await fetch(base + '/api/app/answer', { method: 'POST', headers, body: JSON.stringify({ id: 'q1', ok: true, result: { app: 'Chat' } }) }); expect(answered).toEqual([{ id: 'q1', phone: phone.id, ok: true, result: { app: 'Chat' }, error: undefined }]);
    expect((await fetch(base + '/api/app/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401);
    for (let i = 0; i < 100; i++) await line('wait=0&can=notes,screen'); expect(reported.length).toBeLessThan(3);
    server.forgetDevice('all'); await new Promise((r) => setTimeout(r, 30)); expect(reported.at(-1)).toEqual([]);
  });
});
