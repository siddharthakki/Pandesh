import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { mockSession, openEvents, pair, rawRequest, startServer, tempDir } from './mobileTestKit';

const mobileFile = (name: string) => path.join(__dirname, '..', 'renderer', 'mobile', name);

const dirs: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function server(options: Parameters<typeof startServer>[1] = {}) {
  const s = await startServer(dirs, options);
  stops.push(() => s.server.stop());
  return s;
}

describe('Pandesh Mobile Server (Unified Session Protocol)', () => {
  it('serves the Pandesh phone app and enforces a single cookie session across endpoints', async () => {
    const { server: mobile, session, logs, base, port } = await server();
    const info = mobile.getPairingInfo();
    expect(info.code).toMatch(/^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);
    expect(info.port).toBe(port);

    // 1. The app page: Pandesh, no KarkeDikha, no inline script (the page's CSP allows only its own files).
    const htmlRes = await fetch(`${base}/?pair=ABCD-EFGH`);
    expect(htmlRes.status).toBe(200);
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain('<title>Pandesh</title>');
    expect(htmlText).not.toContain('KarkeDikha');
    expect(htmlText).not.toMatch(/<script>(?!<\/script>)|<script(?![^>]*\bsrc=)[^>]*>/);
    expect(htmlText).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    for (const file of ['/lib.js', '/app.js', '/sw.js']) {
      const js = await (await fetch(`${base}${file}`)).text();
      expect(() => new vm.Script(js)).not.toThrow();
    }

    // 2. Public status: enough to know the PC answers, nothing about what is on it.
    const statusRes = await fetch(`${base}/api/status`);
    expect(statusRes.status).toBe(200);
    const statusData = await statusRes.json();
    expect(statusData).toEqual({ brand: 'Pandesh', assistant: 'Pandesh', ready: true, coreState: 'connected', secure: false });

    // 3. Unauthenticated session check returns 401
    expect((await fetch(`${base}/api/session`)).status).toBe(401);

    // 4. Reject a wrong pairing code
    expect((await pair(base, 'WRONG_PIN')).status).toBe(401);

    // 5. Accept the right code and issue an HttpOnly, SameSite=Strict cookie (no Secure on plain HTTP)
    const paired = await pair(base, info.code);
    expect(paired.status).toBe(200);
    expect(paired.body).toMatchObject({ ok: true, assistant: 'Pandesh', device: { name: expect.any(String) } });
    const setCookie = paired.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('kkd_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).not.toContain('Secure');
    // The token travels only in the HttpOnly cookie, never in a body page script could read.
    const token = decodeURIComponent(paired.cookie.slice('kkd_session='.length));
    expect(JSON.stringify(paired.body)).not.toContain(token);
    const cookieHeader = paired.cookie;

    // 6. Check authenticated session endpoint with cookie
    const authSessionRes = await fetch(`${base}/api/session`, { headers: { Cookie: cookieHeader } });
    expect(authSessionRes.status).toBe(200);
    expect(await authSessionRes.json()).toMatchObject({ ok: true, assistant: 'Pandesh', secure: false });

    // 7. Submit message with session cookie: the phone never takes the desktop composer's staged files
    const submitRes = await fetch(`${base}/api/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ message: 'Hi Pandesh' }),
    });
    expect(submitRes.status).toBe(200);
    const submitData = await submitRes.json();
    expect(session.submitTask).toHaveBeenCalledWith('Hi Pandesh', undefined, undefined, 'mobile', [], undefined);
    expect(submitData).toMatchObject({ ok: true, attemptId: 'att-1' });
    expect(submitData.text).toContain('Pandesh response to: Hi Pandesh');

    // 8. Query messages with session cookie (with the conversation they belong to)
    const messagesRes = await fetch(`${base}/api/messages`, { headers: { Cookie: cookieHeader } });
    expect(messagesRes.status).toBe(200);
    const messagesData = await messagesRes.json();
    expect(messagesData.messages).toHaveLength(1);
    expect(messagesData.conversationId).toBe('conv-1');

    // 9. Query snapshot and the phone state with session cookie
    const snapRes = await fetch(`${base}/api/snapshot`, { headers: { Cookie: cookieHeader } });
    expect(snapRes.status).toBe(200);
    expect((await snapRes.json()).folder).toBe('C:\\Projects\\example-app');
    const state = await (await fetch(`${base}/api/state`, { headers: { Cookie: cookieHeader } })).json();
    expect(state).toMatchObject({ coreState: 'connected', model: 'gemma4:12b', workspace: 'example-app', running: false, decision: null });

    // 10a. Unauthenticated artifact content request returns 401
    expect((await fetch(`${base}/api/artifacts/art-image-1/content`)).status).toBe(401);

    // 10b. Authenticated image artifact request returns 200 with correct headers
    const imageRes = await fetch(`${base}/api/artifacts/art-image-1/content`, { headers: { Cookie: cookieHeader } });
    expect(imageRes.status).toBe(200);
    expect(imageRes.headers.get('content-type')).toBe('image/png');
    expect(imageRes.headers.get('cache-control')).toBe('no-store');
    expect(imageRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(imageRes.headers.get('content-disposition')).toBe('inline');
    expect(imageRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(Buffer.from(await imageRes.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    // 10b2. An SVG image artifact must never be served inline — it can execute script with the session cookie
    const svgRes = await fetch(`${base}/api/artifacts/art-svg-1/content`, { headers: { Cookie: cookieHeader } });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toBe('image/svg+xml');
    expect(svgRes.headers.get('content-disposition') || '').toMatch(/^attachment;/);
    expect(svgRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    await svgRes.arrayBuffer();

    // 10c. Authenticated PDF document artifact is served inline as application/pdf
    const pdfRes = await fetch(`${base}/api/artifacts/art-doc-1/content`, { headers: { Cookie: cookieHeader } });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('content-disposition')).toBe('inline');
    expect(Buffer.from(await pdfRes.arrayBuffer()).toString()).toBe('%PDF-1.4');

    // 10e. Other document/file artifacts are served as attachment downloads with a sanitized filename
    const fileRes = await fetch(`${base}/api/artifacts/art-file-1/content`, { headers: { Cookie: cookieHeader } });
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get('content-type')).toBe('application/zip');
    const fileDispositionMatch = (fileRes.headers.get('content-disposition') || '').match(/^attachment; filename="([^]*)"$/);
    expect(fileDispositionMatch).not.toBeNull();
    expect(fileDispositionMatch![1]).toBe('Report (final)_draft_.zip');
    await fileRes.arrayBuffer();

    // 10e2. Authenticated HEAD: same headers as GET, no body, and the session gate still applies
    const headRes = await fetch(`${base}/api/artifacts/art-doc-1/content`, { method: 'HEAD', headers: { Cookie: cookieHeader } });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe('8');
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    expect((await fetch(`${base}/api/artifacts/art-doc-1/content`, { method: 'HEAD' })).status).toBe(401);

    // 10e3. Byte ranges: bounded, open-ended, suffix, clamped, unsatisfiable and ignored-malformed
    const rangeOf = (range: string, extra: Record<string, string> = {}, method = 'GET') =>
      fetch(`${base}/api/artifacts/art-doc-1/content`, { method, headers: { Cookie: cookieHeader, Range: range, ...extra } });
    const r1 = await rangeOf('bytes=1-3');
    expect(r1.status).toBe(206);
    expect(r1.headers.get('content-range')).toBe('bytes 1-3/8');
    expect(Buffer.from(await r1.arrayBuffer()).toString()).toBe('PDF');
    const r3 = await rangeOf('bytes=-3');
    expect(r3.headers.get('content-range')).toBe('bytes 5-7/8');
    expect(Buffer.from(await r3.arrayBuffer()).toString()).toBe('1.4');
    const r5 = await rangeOf('bytes=8-');
    expect(r5.status).toBe(416);
    await r5.arrayBuffer();
    const r6 = await rangeOf('bytes=0-1,3-4');
    expect(r6.status).toBe(200);
    expect(Buffer.from(await r6.arrayBuffer()).toString()).toBe('%PDF-1.4');
    const r7 = await rangeOf('bytes=1-3', { 'If-Range': '"x"' });
    expect(r7.status).toBe(200);
    await r7.arrayBuffer();

    // 10e4. ?download=1 forces an attachment even for an inline-able PDF
    const dlRes = await fetch(`${base}/api/artifacts/art-doc-1/content?download=1`, { headers: { Cookie: cookieHeader } });
    expect(dlRes.headers.get('content-disposition')).toBe('attachment; filename="Invoice.pdf"');
    await dlRes.arrayBuffer();

    // 10e5. Non-ASCII names: quoted ASCII fallback plus RFC 8187 filename*
    const u8 = await fetch(`${base}/api/artifacts/art-utf8-1/content?download=1`, { headers: { Cookie: cookieHeader } });
    expect(u8.headers.get('content-disposition')).toBe(
      "attachment; filename=\"R_sum_ _ ___ (it's 100_).pdf\"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%E2%80%93%20%E6%97%A5%E6%9C%AC%E8%AA%9E%20%28it%27s%20100%25%29.pdf",
    );
    await u8.arrayBuffer();

    // 10f. Unknown artifact id returns 404 without leaking internal error text
    const missingRes = await fetch(`${base}/api/artifacts/does-not-exist/content`, { headers: { Cookie: cookieHeader } });
    expect(missingRes.status).toBe(404);
    const missingData = await missingRes.json();
    expect(missingData.error).toBe('Not found');
    expect(JSON.stringify(missingData)).not.toContain('secret');

    // 11. Verify safe server diagnostics logs were emitted, and the code never was
    expect(logs).toContain('[MOBILE] pair requested');
    expect(logs).toContain('[MOBILE] pair success');
    expect(logs).toContain('[MOBILE] session recognized');
    expect(logs).toContain('[MOBILE] submit accepted');
    expect(logs).toContain('[MOBILE] result delivered');
    expect(logs).toContain('[MOBILE] messages 200');
    expect(logs.join('\n')).not.toContain(info.code);
    expect(logs.join('\n')).not.toContain(info.code.replace('-', ''));
  });

  it('reminders are closed from the phone, and old development tasks are folded', async () => {
    const item = { id: 'reminder_abc-1', kind: 'reminder', title: 'Stretch', detail: null, dueAt: null, overdue: false };
    const household = vi.fn(async (action: string, args: any) => (action === 'openItems' ? { items: [item], away: ['att_x'] } : action === 'devStoryClose' ? { detail: 'Closed.' } : args.ids[0] === item.id ? { closed: args.ids, refused: [], items: [] } : { closed: [], refused: [{ reason: 'gone' }] }));
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const story = (id: string, status: string, days: number, extra = {}) => ({ id, status, phase: status, updatedAt: at(days), pendingApprovals: [], kandevTaskId: 'k', ...extra });
    const stories = [story('run', 'implementing', 40), story('stuck', 'blocked', 2), story('old', 'blocked', 30), story('closed', 'blocked', 1, { phase: 'stopped' }), story('asks', 'ready', 30, { pendingApprovals: [{}] }), story('done', 'done', 0.5), story('done-long', 'done', 3)];
    const { server: mobile, base } = await server({ session: { ...mockSession(), household, getDevStories: async () => ({ available: true, counts: {}, stories }) } });
    expect((await fetch(`${base}/api/open-items`)).status).toBe(401);
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = async (p: string) => (await fetch(`${base}${p}`, { headers: { Cookie: cookie } })).json() as Promise<any>;
    const close = (body: unknown) => fetch(`${base}/api/open-items/close`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
    expect(await get('/api/open-items')).toEqual({ items: [item] });
    for (const bad of [{}, { id: 'att_x', how: 'done' }, { id: item.id, how: 'delete' }]) expect((await close(bad)).status).toBe(400);
    expect((await close({ id: 'reminder_gone', how: 'done' })).status).toBe(409);
    expect(await (await close({ id: item.id, how: 'cancel' })).json()).toEqual({ ok: true, items: [] });
    expect(household).toHaveBeenLastCalledWith('itemsClose', { ids: [item.id], how: 'cancel' });
    const now = await get('/api/dev-stories');
    expect([now.stories.map((s: any) => s.id), now.older]).toEqual([['run', 'stuck', 'asks', 'done'], 3]);
    expect((await get('/api/dev-stories?all=1')).stories).toHaveLength(7);
    const r = await fetch(`${base}/api/dev-stories/stuck/close`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
    expect(r.status).toBe(200);
    expect(household).toHaveBeenLastCalledWith('devStoryClose', { storyId: 'stuck' });
  });

  it('phone worker approvals need a paired session, are attributed to the phone, and never carry the host token', async () => {
    const decide = vi.fn(async () => ({ ok: true }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), decideDevStoryPermission: decide } });
    const url = `${base}/api/dev-stories/story-1/permissions/pend-1`;
    const post = (headers: Record<string, string>, body: unknown) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    // No pairing: refused before the host is asked to decide anything.
    expect((await post({}, { allow: true })).status).toBe(401);
    // A client-supplied host token or client id header grants nothing without a paired session.
    expect((await post({ 'X-Host-Token': 'anything', 'X-Client-Id': 'desktop_x' }, { allow: true })).status).toBe(401);
    expect(decide).not.toHaveBeenCalled();

    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    expect(cookie).toMatch(/^kkd_session=/);

    expect((await post({ Cookie: cookie }, { allow: 'yes' })).status).toBe(400);
    const ok = await post({ Cookie: cookie }, { allow: false });
    expect(ok.status).toBe(200);
    // The host-side session, not the phone, attaches the host token; the phone only names itself as the channel.
    expect(decide).toHaveBeenCalledExactlyOnceWith('story-1', 'pend-1', false, 'phone');

    // Nothing the phone can fetch contains the desktop host secret.
    for (const file of ['/', '/app.js', '/lib.js', '/sw.js']) {
      const text = (await (await fetch(`${base}${file}`)).text()).toLowerCase();
      expect(text).not.toContain('host-token');
      expect(text).not.toContain('host.token');
    }
    expect(JSON.stringify(await ok.json())).not.toMatch(/token/i);
  });

  it('carries the plan of the running job to the phone, only for that job', async () => {
    const session = mockSession();
    let snap: any = { ...session.snapshot(), running: true, attemptId: 'att-9' };
    session.snapshot = vi.fn(() => snap);
    const { server: mobile, base, port } = await server({ session });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const events = await openEvents(port, cookie);
    const getState = async () => (await (await fetch(`${base}/api/state`, { headers: { Cookie: cookie } })).json()) as any;
    const emitPlan = (attemptId: string, plan: unknown) =>
      session.emit({ kind: 'activity', at: new Date().toISOString(), attemptId, eventType: 'plan_updated', detail: { plan } });
    const plan = [
      { content: 'Read the files', status: 'completed' },
      { content: 'Build and serve the site', status: 'in_progress' },
      { content: 'Check the result', status: 'pending' },
    ];

    // The state pushed to a connected phone carries the plan of the job running now.
    emitPlan('att-9', plan);
    const hit = await events.waitFor((e) => e.event === 'state' && e.data.plan);
    expect(hit.data.plan).toEqual(plan);
    expect(hit.data.attemptId).toBe('att-9');
    expect((await getState()).plan).toEqual(plan);

    // The phone's own bounds: at most 20 steps, at most 160 characters a step.
    emitPlan('att-9', Array.from({ length: 25 }, (_, i) => ({ content: `${i}. ` + 'x'.repeat(300), status: 'pending' })));
    const bounded = await getState();
    expect(bounded.plan).toHaveLength(20);
    expect(bounded.plan[0].content.length).toBe(160);

    // A new job starts: the earlier job's plan must never show for it.
    snap = { ...snap, attemptId: 'att-10' };
    expect((await getState()).plan).toBeNull();
    emitPlan('att-10', [{ content: 'New job', status: 'in_progress' }]);
    expect((await getState()).plan).toEqual([{ content: 'New job', status: 'in_progress' }]);

    // The plan is noted while no phone is connected, so a page opened, reloaded or reconnected mid-job finds it at once.
    events.close();
    emitPlan('att-10', [{ content: 'While away', status: 'pending' }]);
    expect((await getState()).plan).toEqual([{ content: 'While away', status: 'pending' }]);
    const again = await openEvents(port, cookie);
    const reopened = await again.waitFor((e) => e.event === 'state' && e.data.plan);
    expect(reopened.data.plan).toEqual([{ content: 'While away', status: 'pending' }]);
    again.close();

    // When the turn ends the line goes away: the plan is dropped for good.
    snap = { ...snap, running: false };
    const ended = await getState();
    expect(ended.running).toBe(false);
    expect(ended.plan).toBeNull();
  });

  it('after an upgrade, phones paired with an older build must pair again; the log gives only the count', async () => {
    const dataDir = tempDir(dirs);
    const hostToken = 'old-host-token-value-0002';
    const phones = ['old-phone-session-dddd', 'old-phone-session-eeee'];
    fs.writeFileSync(path.join(dataDir, 'mobile-pair.json'), JSON.stringify({ code: 'H7KM', token: hostToken, sessions: [phones[0], hostToken], pairedTokens: [phones[1]] }));
    const { server: mobile, logs, base } = await server({ dataDir });

    expect(logs).toContain('[MOBILE] dropped 2 phone logins from an older build');
    expect(mobile.pairedDevices()).toEqual([]);
    for (const old of [...phones, hostToken]) {
      expect((await fetch(`${base}/api/session`, { headers: { Cookie: `kkd_session=${old}` } })).status).toBe(401);
      expect((await fetch(`${base}/api/events`, { headers: { Cookie: `kkd_session=${old}` } })).status).toBe(401);
    }
    expect((await pair(base, 'H7KM')).status).toBe(401);

    const { code } = mobile.getPairingInfo();
    expect(code).toMatch(/^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);
    expect((await pair(base, code)).status).toBe(200);
    const logText = logs.join('\n');
    for (const secret of [...phones, hostToken, 'H7KM', code, code.replace('-', '')]) expect(logText).not.toContain(secret);
  });
});

describe('the phone app renders artifacts from this server only (lib.js markdown)', () => {
  const lib = (() => {
    const sandbox: any = {};
    vm.runInNewContext(fs.readFileSync(mobileFile('lib.js'), 'utf8'), { window: sandbox, globalThis: sandbox });
    return sandbox.PandeshMobileLib;
  })();

  it('an image artifact becomes a same-origin image block (cookie-authenticated, no foreign URL)', () => {
    expect(lib.parseMarkdown('![a generated image](artifact:art-image-1)')).toEqual([{ t: 'img', alt: 'a generated image', id: 'art-image-1' }]);
    const app = fs.readFileSync(mobileFile('app.js'), 'utf8');
    expect(app).toContain("'/api/artifacts/' + encodeURIComponent(b.id) + '/content'");
  });

  it('a document artifact becomes Open and Download controls on the artifact route', () => {
    expect(lib.parseMarkdown('[Invoice.pdf](artifact:art-doc-1)')).toEqual([{ t: 'doc', name: 'Invoice.pdf', id: 'art-doc-1' }]);
    const app = fs.readFileSync(mobileFile('app.js'), 'utf8');
    expect(app).toContain("href + '?download=1'");
    expect(app).toMatch(/text: 'Tap to open'/);
    expect(app).toMatch(/'aria-label': 'Download '/);
  });
});

describe('the phone\'s receipt of file changes, and undo', () => {
  /**
   * The contract these tests pin :
   * - GET /api/receipts (paired session only) → { receipts: [{ attemptId, messageId, files: [{ name, change, undoId }] }] },
   *   scoped to the conversation the PC is showing (snapshot selectedConversationId/activeConversationId).
   *   `name` is the file's own name, never a path; `change` is 'created' | 'changed' | 'moved';
   *   `undoId` is null when the PC cannot undo that file.
   * - POST /api/undo { attemptId, undoId } (paired session only) → the PC's own { ok, message } verbatim,
   *   so the page can show the result or the refusal where the Undo was tapped. 400 when undoId is missing.
   * - A core that cannot answer receipt queries degrades to an empty list, never a 5xx.
   */
  const withPaths = (attemptId: string) => ({
    attemptId,
    messageId: 'a1',
    evidence: {
      filesCreated: ['C:\\Projects\\example-app\\src\\notes.txt'],
      filesModified: ['C:\\Projects\\example-app\\core\\runtime\\fileCommit.ts'],
      filesMoved: [{ from: 'C:\\Projects\\example-app\\old.txt', to: 'C:\\Projects\\example-app\\docs\\old.txt' }],
      undo: [{ id: 'u-1', path: 'C:\\Projects\\example-app\\src\\notes.txt' }],
    },
  });

  it('only a paired phone receives receipt data', async () => {
    const household = vi.fn(async () => ({ receipts: [withPaths('att-1')] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const anonReceipts = await fetch(`${base}/api/receipts`);
    expect(anonReceipts.status).toBe(401);
    expect(await anonReceipts.text()).not.toContain('notes.txt');
    const anonUndo = await fetch(`${base}/api/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: 'att-1', undoId: 'u-1' }),
    });
    expect(anonUndo.status).toBe(401);
    expect(household).not.toHaveBeenCalled();
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/receipts`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.receipts[0].files.some((f: any) => f.name === 'notes.txt')).toBe(true);
  });

  it('receipt data follows the conversation the PC is showing', async () => {
    const session = mockSession();
    let snap: any = { ...session.snapshot(), selectedConversationId: 'conv-1', activeConversationId: 'conv-1' };
    session.snapshot = vi.fn(() => snap);
    const household = vi.fn(async (action: string, args: any) =>
      action === 'receiptList' ? { receipts: [withPaths(`att-${String(args?.id ?? '')}`)] } : {});
    const { server: mobile, base } = await server({ session: { ...session, household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = async () => (await (await fetch(`${base}/api/receipts`, { headers: { Cookie: cookie } })).json()) as any;
    let body = await get();
    expect(body.receipts[0].attemptId).toBe('att-conv-1');
    expect(JSON.stringify(household.mock.calls.at(-1))).toContain('conv-1');
    snap = { ...snap, selectedConversationId: 'conv-2', activeConversationId: 'conv-2' };
    body = await get();
    expect(body.receipts[0].attemptId).toBe('att-conv-2');
    expect(JSON.stringify(household.mock.calls.at(-1))).toContain('conv-2');
  });

  it('sends file names, not full paths, with a plain change type and the undo id', async () => {
    const household = vi.fn(async () => ({ receipts: [withPaths('att-1')] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const body = (await (await fetch(`${base}/api/receipts`, { headers: { Cookie: cookie } })).json()) as any;
    const files = body.receipts[0].files as Array<{ name: string; change: string; undoId: string | null }>;
    expect(files.map((f) => f.name).sort()).toEqual(['fileCommit.ts', 'notes.txt', 'old.txt']);
    expect(files.find((f) => f.name === 'notes.txt')).toMatchObject({ change: 'created', undoId: 'u-1' });
    expect(files.find((f) => f.name === 'fileCommit.ts')).toMatchObject({ change: 'changed', undoId: null });
    expect(files.find((f) => f.name === 'old.txt')).toMatchObject({ change: 'moved', undoId: null });
    const text = JSON.stringify(body);
    expect(text).not.toContain('C:\\');
    expect(text).not.toContain('example-app');
  });

  it('undo runs on the PC, needs an undoId, and its own words come back', async () => {
    const household = vi.fn(async (action: string, args: any) => {
      if (action !== 'receiptUndo') { const r = withPaths('att-1'); r.evidence.undo.push({ id: 'gone', path: 'C:\\Projects\\example-app\\gone.txt' }); return { receipts: args.id === 'conv-1' ? [r] : [] }; }
      return args.undoId === 'gone'
        ? { ok: false, message: 'NOT UNDONE: there is no such change in that turn. Nothing was changed.' }
        : { ok: true, message: 'notes.txt: put back. Nothing else changed.' };
    });
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const post = (body: unknown) =>
      fetch(`${base}/api/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
    expect((await post({ attemptId: 'att-1' })).status).toBe(400);
    expect(household).not.toHaveBeenCalledWith('receiptUndo', expect.anything());
    const ok = (await (await post({ attemptId: 'att-1', undoId: 'u-1' })).json()) as any;
    expect(ok).toEqual({ ok: true, message: 'notes.txt: put back. Nothing else changed.' });
    expect(household).toHaveBeenCalledWith('receiptUndo', expect.objectContaining({ id: 'att-1', undoId: 'u-1' }));
    const bad = (await (await post({ attemptId: 'att-1', undoId: 'gone' })).json()) as any;
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('NOT UNDONE');
    // A change of another conversation, or one the PC does not offer, is not touched, whatever ids come in.
    const before = household.mock.calls.filter((c) => c[0] === 'receiptUndo').length;
    for (const other of [{ attemptId: 'att-of-another-chat', undoId: 'u-1' }, { attemptId: 'att-1', undoId: 'u-of-another-chat' }]) expect(await (await post(other)).json()).toMatchObject({ ok: false, message: expect.stringContaining('Nothing was changed') });
    expect(household.mock.calls.filter((c) => c[0] === 'receiptUndo')).toHaveLength(before);
  });

  it('a core that cannot answer receipt queries leaves the phone an empty list, not an error (new page, older PC)', async () => {
    const household = vi.fn(async () => { throw new Error('receipts are not available on this build'); });
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/receipts`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ receipts: [] });
  });

  it('older page endpoints keep their exact shape beside the new ones (older page, newer PC)', async () => {
    const { server: mobile, base } = await server();
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const state = (await (await fetch(`${base}/api/state`, { headers: { Cookie: cookie } })).json()) as any;
    expect(state).toMatchObject({ coreState: 'connected', model: 'gemma4:12b', workspace: 'example-app', running: false, decision: null });
    const messages = (await (await fetch(`${base}/api/messages`, { headers: { Cookie: cookie } })).json()) as any;
    expect(Object.keys(messages).sort()).toEqual(['conversationId', 'messages']);
    expect(messages.conversationId).toBe('conv-1');
  });
});

describe('the phone\'s view of one file of an answer', () => {
  /**
   * The contract these tests pin :
   * - GET /api/receipts/<attemptId>/files/<index> (paired session only) gives the content of one file of a
   *   receipt of the conversation the PC is showing: { kind:'text', name, text, truncated } for a text kind,
   *   the bytes of a raster picture or PDF with the headers that keep them from being run, { kind:'other' }
   *   for anything else.
   * - The id and the number are the only inputs, never a path; no path travels to the phone, not in an error.
   * - A file that holds passwords or keys is not given out; a file that is gone says so in plain words.
   * - At most 200,000 characters of a text and 15 MB of a picture or PDF.
   * - An unpaired phone gets nothing, and a receipt of another conversation is not readable.
   */

  /** A receipt whose files live in a real temporary folder, as the PC's receipts do. */
  const receiptIn = (dir: string, attemptId: string, names: string[]) => ({
    attemptId,
    messageId: 'a1',
    evidence: { filesCreated: names.map((n) => path.join(dir, n)), undo: [] },
  });

  // A 1x1 transparent PNG: the smallest picture that is really a PNG.
  const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

  it('only a paired phone reads a file, and only from the conversation it is shown', async () => {
    const dir = tempDir(dirs);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'line one\nline two');
    fs.writeFileSync(path.join(dir, 'other.txt'), 'from another conversation');
    const household = vi.fn(async (action: string, args: any) => {
      if (action !== 'receiptList') return {};
      return args.id === 'conv-1'
        ? { receipts: [receiptIn(dir, 'att-1', ['notes.txt'])] }
        : { receipts: [receiptIn(dir, 'att-2', ['other.txt'])] };
    });
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    // Not paired: nothing at all, and no word about the file.
    const anon = await fetch(`${base}/api/receipts/att-1/files/0`);
    expect(anon.status).toBe(401);
    expect(await anon.text()).not.toContain('line one');
    expect(household).not.toHaveBeenCalledWith('receiptList', expect.anything());
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = (url: string) => fetch(`${base}${url}`, { headers: { Cookie: cookie } });
    // A file of the conversation shown: its text, with its own name and no path.
    const res = await get('/api/receipts/att-1/files/0');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: 'text', name: 'notes.txt', text: 'line one\nline two', truncated: false });
    // A receipt of another conversation is not readable, whatever its id.
    const other = await get('/api/receipts/att-2/files/0');
    expect(other.status).toBe(404);
    expect(await other.text()).not.toContain('from another conversation');
    // A number outside the list, and an answer that is not there at all.
    expect((await get('/api/receipts/att-1/files/9')).status).toBe(404);
    expect((await get('/api/receipts/att-nope/files/0')).status).toBe(404);
  });

  it('text comes as text, and a long one is cut at 200,000 characters with a plain notice', async () => {
    const dir = tempDir(dirs);
    fs.writeFileSync(path.join(dir, 'short.md'), '# Hello\n\na short note', 'utf8');
    fs.writeFileSync(path.join(dir, 'long.txt'), 'a'.repeat(250_000), 'utf8');
    const household = vi.fn(async () => ({ receipts: [receiptIn(dir, 'att-1', ['short.md', 'long.txt'])] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = (url: string) => fetch(`${base}${url}`, { headers: { Cookie: cookie } });
    const short = (await (await get('/api/receipts/att-1/files/0')).json()) as any;
    expect(short).toEqual({ kind: 'text', name: 'short.md', text: '# Hello\n\na short note', truncated: false });
    const long = (await (await get('/api/receipts/att-1/files/1')).json()) as any;
    expect(long.kind).toBe('text');
    expect(long.name).toBe('long.txt');
    expect(long.text).toHaveLength(200_000);
    expect(long.truncated).toBe(true);
    // The whole path never travels, not even in these answers.
    expect(JSON.stringify([short, long])).not.toContain(dir);
  });

  it('a file that holds passwords or keys is not given out', async () => {
    const dir = tempDir(dirs);
    fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=super-secret-value');
    fs.writeFileSync(path.join(dir, 'credentials.json'), '{"token":"another-secret"}');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'harmless');
    const household = vi.fn(async () => ({ receipts: [receiptIn(dir, 'att-1', ['.env', 'credentials.json', 'notes.txt'])] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = (url: string) => fetch(`${base}${url}`, { headers: { Cookie: cookie } });
    for (const index of [0, 1]) {
      const res = await get(`/api/receipts/att-1/files/${index}`);
      expect(res.status).toBe(403);
      const body = await res.text();
      expect(body).not.toContain('super-secret');
      expect(body).not.toContain('another-secret');
      expect(body).not.toContain(dir);
    }
    // A harmless file of the same answer is still shown.
    expect((await (await get('/api/receipts/att-1/files/2')).json()) as any).toMatchObject({ kind: 'text', text: 'harmless' });
  });

  it('a file that is gone says so in plain words, and no path travels', async () => {
    const dir = tempDir(dirs);
    const household = vi.fn(async () => ({ receipts: [receiptIn(dir, 'att-1', ['gone.txt'])] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/receipts/att-1/files/0`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain('no longer');
    expect(text).not.toContain(dir);
  });

  it('a picture and a PDF come as bytes with the headers that keep them from being run', async () => {
    const dir = tempDir(dirs);
    fs.writeFileSync(path.join(dir, 'photo.png'), PNG_1PX);
    fs.writeFileSync(path.join(dir, 'report.pdf'), Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF\n', 'utf8'));
    fs.writeFileSync(path.join(dir, 'draw.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const household = vi.fn(async () => ({ receipts: [receiptIn(dir, 'att-1', ['photo.png', 'report.pdf', 'draw.svg'])] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const get = (url: string) => fetch(`${base}${url}`, { headers: { Cookie: cookie } });
    const png = await get('/api/receipts/att-1/files/0');
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(png.headers.get('content-disposition')).toBe('inline');
    expect(png.headers.get('x-content-type-options')).toBe('nosniff');
    expect(png.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG_1PX);
    const pdf = await get('/api/receipts/att-1/files/1');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toBe('inline');
    expect(pdf.headers.get('content-security-policy')).toContain('sandbox');
    // Anything else is not sent as bytes: the page says so in plain words.
    expect(await (await get('/api/receipts/att-1/files/2')).json()).toEqual({ kind: 'other', name: 'draw.svg' });
  });

  it('a picture or PDF over 15 MB is refused, not sent', async () => {
    const dir = tempDir(dirs);
    fs.writeFileSync(path.join(dir, 'huge.png'), Buffer.concat([PNG_1PX, Buffer.alloc(15 * 1024 * 1024 - PNG_1PX.length + 1)]));
    const household = vi.fn(async () => ({ receipts: [receiptIn(dir, 'att-1', ['huge.png'])] }));
    const { server: mobile, base } = await server({ session: { ...mockSession(), household } });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/receipts/att-1/files/0`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(413);
    const text = await res.text();
    expect(text).toContain('15 MB');
    expect(text).not.toContain(dir);
  });
});

describe('the chats of the PC on the phone', () => {
  /**
   * The contract these tests pin:
   * - The addresses are the session's own (listConversations, searchConversations, openConversation,
   *   newConversation); no second way into the conversation store, and no path or internal detail travels
   *   to the phone, also not in an error.
   * - An unpaired phone gets nothing; the origin check, the size of what is sent and how often hold for
   *   the new addresses too (the pipeline enforces them for every address).
   * - An older PC that does not know the routes simply 404s, so a newer page stays quiet.
   */
  const entry = (id: string, over: Record<string, unknown> = {}) => ({
    id, title: `Chat ${id}`, preview: `preview of ${id}`, state: 'completed', repositoryName: null,
    createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-09T10:00:00Z', archivedAt: null, pinnedAt: null,
    ...over,
  });
  const chatMocks = (over: Record<string, unknown> = {}) => ({
    ...mockSession(),
    listConversations: vi.fn(async () => []),
    searchConversations: vi.fn(async () => []),
    openConversation: vi.fn(async () => null),
    newConversation: vi.fn(async () => undefined),
    ...over,
  });

  it('lists the chats newest first with the pinned on top, without archived ones, and says which one is open', async () => {
    const listConversations = vi.fn(async () => [
      entry('c-old', { updatedAt: '2026-10-01T08:00:00Z' }),
      entry('c-pinned', { pinnedAt: '2026-11-09T09:00:00Z', updatedAt: '2026-11-08T09:00:00Z' }),
      entry('c-new', { updatedAt: '2026-11-09T12:00:00Z' }),
      entry('conv-1', { updatedAt: '2026-11-09T10:00:00Z' }),
      entry('c-archived', { archivedAt: '2026-11-09T13:00:00Z', updatedAt: '2026-11-09T13:00:00Z' }),
    ]);
    const { server: mobile, base } = await server({ session: chatMocks({ listConversations }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const data = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json() as any;
    // Newest first, pinned on top; the archived one is not in the list at all.
    expect(data.chats.map((c: any) => c.id)).toEqual(['c-pinned', 'c-new', 'conv-1', 'c-old']);
    expect(data.currentId).toBe('conv-1');
    expect(data.currentTitle).toBe('Chat conv-1');
    expect(data.hasMore).toBe(false);
    // A row carries only what the page shows: no path, no preview, nothing internal.
    expect(JSON.stringify(data)).not.toMatch(/preview|C:\\|repositoryName/);
  });

  it('the first 50 stay quick, and the button for more asks for the rest', async () => {
    const many = Array.from({ length: 60 }, (_, i) => entry(`c-${i}`, {
      updatedAt: new Date(Date.UTC(2026, 10, 20, 12) - i * 86400000).toISOString(),
    }));
    const { server: mobile, base } = await server({ session: chatMocks({ listConversations: vi.fn(async () => many) }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const first = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json() as any;
    expect(first.chats).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    const rest = await (await fetch(`${base}/api/chats?limit=100`, { headers: { Cookie: cookie } })).json() as any;
    expect(rest.chats).toHaveLength(60);
    expect(rest.hasMore).toBe(false);
  });

  it('searches titles and what was said, and shows the line where it was found', async () => {
    const searchConversations = vi.fn(async () => [{
      conversationId: 'c2', messageId: 'm5', title: 'Tides', snippet: '…the tides at dawn…', matchedKinds: ['message'], updatedAt: '2026-11-08T10:00:00Z',
    }]);
    const { server: mobile, base } = await server({ session: chatMocks({ searchConversations }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const data = await (await fetch(`${base}/api/chats/search?q=tides`, { headers: { Cookie: cookie } })).json() as any;
    expect(searchConversations).toHaveBeenCalledWith('tides');
    expect(data.results).toEqual([{ conversationId: 'c2', messageId: 'm5', title: 'Tides', snippet: '…the tides at dawn…', updatedAt: '2026-11-08T10:00:00Z' }]);
    // An empty search asks nothing.
    const empty = await (await fetch(`${base}/api/chats/search?q=`, { headers: { Cookie: cookie } })).json() as any;
    expect(empty.results).toEqual([]);
    expect(searchConversations).toHaveBeenCalledTimes(1);
  });

  it('opens a chat with the session\'s own openConversation, and sends only what the page shows', async () => {
    const openConversation = vi.fn(async (id: string) => ({
      conversation: entry(id, { title: 'Tides' }),
      messages: [
        { id: 'u1', role: 'user', content: 'how are the tides', createdAt: '2026-11-08T09:00:00Z' },
        { id: 'a1', role: 'assistant', content: 'High at dawn.', createdAt: '2026-11-08T09:01:00Z', model: 'gemma4:12b', diagnostics: { selectedWorkspace: 'C:\\vault\\secret' } },
      ],
    }));
    const { server: mobile, base } = await server({ session: chatMocks({ openConversation }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/chats/open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ conversationId: 'c2' }),
    });
    expect(res.status).toBe(200);
    // The session's own openConversation: the PC now shows that chat, so the phone and the PC show the same one.
    expect(openConversation).toHaveBeenCalledWith('c2');
    const data = await res.json() as any;
    expect(data.conversationId).toBe('c2');
    // Which chat it is, and nothing else: its messages come from the address they always come from.
    expect(JSON.stringify(data)).not.toContain('vault');
    expect(JSON.stringify(data)).not.toContain('diagnostics');
  });

  it('a chat that cannot be opened says so in plain words, and the PC\'s own error never travels', async () => {
    const openConversation = vi.fn(async () => { throw new Error('open failed for C:\\Projects\\secret\\vault.db'); });
    const { server: mobile, base } = await server({ session: chatMocks({ openConversation }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/chats/open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ conversationId: 'c-gone' }),
    });
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain('no longer on your PC');
    expect(text).not.toContain('vault');
    expect(text).not.toContain('C:\\');
    // A chat the session answers with null gets the same plain word.
    const s2 = await server({ session: chatMocks({ openConversation: vi.fn(async () => null) }) });
    const p2 = await pair(s2.base, s2.server.getPairingInfo().code);
    const res2 = await fetch(`${s2.base}/api/chats/open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: p2.cookie },
      body: JSON.stringify({ conversationId: 'c-gone' }),
    });
    expect(res2.status).toBe(404);
    expect(await res2.text()).toContain('no longer on your PC');
  });

  it('a message goes to the chat it was written in, whatever the PC shows by then', async () => {
    const submitTask = vi.fn(async () => ({ requestId: 'r', attemptId: 'a', model: 'm' }));
    const { server: mobile, base } = await server({ session: chatMocks({ submitTask, isBusy: () => false }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const send = (body: Record<string, unknown>) => fetch(`${base}/api/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
    expect((await send({ message: 'hello', conversationId: 'c2' })).status).toBe(200); expect((submitTask.mock.calls as unknown[][]).at(-1)!.at(-1)).toBe('c2');
    // An older page names none, and nonsense is no chat.
    await send({ message: 'hello again' }); expect((submitTask.mock.calls as unknown[][]).at(-1)!.at(-1)).toBeUndefined();
    await send({ message: 'and again', conversationId: '../x y' }); expect((submitTask.mock.calls as unknown[][]).at(-1)!.at(-1)).toBeUndefined();
  });

  it('more than two hundred chats can be reached', async () => {
    const many = Array.from({ length: 260 }, (_, i) => entry(`c-${i}`)); const { server: mobile, base } = await server({ session: chatMocks({ listConversations: vi.fn(async () => many) }) }); const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const all = await (await fetch(`${base}/api/chats?limit=300`, { headers: { Cookie: cookie } })).json() as any; expect(all.chats).toHaveLength(260); expect(all.hasMore).toBe(false);
  });

  it('starts a new chat with the session\'s own newConversation', async () => {
    const newConversation = vi.fn(async () => undefined);
    const { server: mobile, base } = await server({ session: chatMocks({ newConversation }) });
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const res = await fetch(`${base}/api/chats/new`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(newConversation).toHaveBeenCalledTimes(1);
  });

  it('an unpaired phone gets nothing from the chat addresses, and a foreign origin cannot reach them', async () => {
    const { server: mobile, base, port } = await server();
    expect((await fetch(`${base}/api/chats`)).status).toBe(401);
    expect((await fetch(`${base}/api/chats/search?q=x`)).status).toBe(401);
    expect((await fetch(`${base}/api/chats/open`, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await fetch(`${base}/api/chats/new`, { method: 'POST', body: '{}' })).status).toBe(401);
    // The paired phone, but an origin that is not the phone's own: refused like every other POST.
    const { cookie } = await pair(base, mobile.getPairingInfo().code);
    const evil = await rawRequest(port, { method: 'POST', path: '/api/chats/new', headers: { Cookie: cookie, Origin: 'https://evil.example' }, body: '{}' });
    expect(evil.status).toBe(403);
  });
});
