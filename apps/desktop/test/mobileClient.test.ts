/**
 * The phone app (renderer/mobile) in a fresh jsdom per test, against a fake PC: fetch and EventSource are scripted.
 * Covers pairing, live state, safe rendering, approvals, sending with retries, reconnect + resync, lost pairing,
 * streaming replies and the microphone on a plain-http link.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

const dir = path.join(__dirname, '..', 'renderer', 'mobile');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const libJs = fs.readFileSync(path.join(dir, 'lib.js'), 'utf8');
const liveJs = fs.readFileSync(path.join(dir, 'live.js'), 'utf8');
const appJs = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');

type Call = { method: string; path: string; search: string; body: any; headers: Record<string, string> };
/** A scripted answer: JSON like the PC's, a raw Response for the bytes the file view fetches, or a lost connection. */
type Reply = { status?: number; body?: unknown; raw?: Response } | 'network-error';
type Route = (call: Call) => Reply | Promise<Reply>;

class FakeEventSource {
  readyState = 0;
  onerror: ((e: unknown) => void) | null = null;
  private listeners = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(public url: string) {}
  addEventListener(type: string, fn: (e: { data: string }) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  close() { this.readyState = 2; }
  emit(type: string, data: unknown) { this.readyState = 1; for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(data) }); }
  fail() { this.readyState = 2; this.onerror?.({}); }
}

const opened: JSDOM[] = [];
afterEach(() => { for (const d of opened.splice(0)) d.window.close(); });

function boot(routes: Record<string, Route>, url = 'http://192.0.2.10:3030/') {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true, runScripts: 'outside-only' });
  opened.push(dom);
  const w = dom.window as any;
  const calls: Call[] = [];
  const sources: FakeEventSource[] = [];
  w.fetch = async (input: string, init: any = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const u = new URL(input, w.location.href);
    let body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* raw */ } }
    const call = { method, path: u.pathname, search: u.search, body, headers: init.headers || {} };
    calls.push(call);
    const route = routes[`${method} ${u.pathname}`];
    const out = route ? await route(call) : { status: 404, body: { error: 'Not found' } };
    if (out === 'network-error') throw new TypeError('Failed to fetch');
    if (out.raw instanceof Response) return out.raw;
    return new Response(JSON.stringify(out.body ?? {}), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  w.EventSource = class extends FakeEventSource { constructor(u: string) { super(u); sources.push(this); } };
  w.confirm = () => true;
  w.HTMLElement.prototype.scrollIntoView = () => undefined;
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.eval(libJs);
  w.eval(liveJs);
  w.eval(appJs);
  const doc: Document = w.document;
  const el = (id: string) => doc.getElementById(id) as HTMLElement;
  return { w, doc, el, calls, sources };
}

async function until(pred: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 15));
  }
}

const state = (over: Record<string, unknown> = {}) => ({
  coreState: 'connected', model: 'gemma4:12b', running: false, attemptId: null, conversationId: 'c1',
  activity: null, decision: null, lastTurnOutcome: null, blockedReason: null, workspace: 'example-app', ...over,
});
const paired = (messages: unknown[] = [], extra: Record<string, Route> = {}): Record<string, Route> => ({
  'GET /api/session': () => ({ body: { ok: true, device: { id: 'd1', name: 'Android · Chrome' }, secure: false } }),
  'GET /api/messages': () => ({ body: { conversationId: 'c1', messages } }),
  'GET /api/state': () => ({ body: state() }),
  ...extra,
});

async function goLive(app: ReturnType<typeof boot>, st = state()) {
  await until(() => app.sources.length > 0);
  const source = app.sources[app.sources.length - 1];
  source.emit('hello', { device: { id: 'd1', name: 'Android · Chrome' }, secure: false });
  source.emit('state', st);
  await until(() => !app.el('view-chat').hidden);
  return source;
}

describe('quiet hours in the menu', () => {
  it('are shown with alerts on, kept when changed, and a wrong time says so', async () => {
    let quiet: unknown = null; let bad = false;
    const app = boot(paired([], {
      'GET /api/alerts': () => ({ body: { ok: true, key: 'k', on: true, quiet } }),
      'POST /api/alerts': (c) => { if (bad) return { status: 400, body: { ok: false, message: 'Quiet hours need two times like "22:00" and "07:00".' } }; quiet = c.body.quiet; return { body: { ok: true, quiet } }; },
    }), 'https://pc.example/');
    Object.defineProperty(app.w, 'isSecureContext', { value: true, configurable: true }); app.w.PushManager = class {}; app.w.Notification = { permission: 'granted' };
    const reg = { pushManager: { getSubscription: async () => ({}) } }; Object.defineProperty(app.w.navigator, 'serviceWorker', { value: { register: async () => reg, ready: Promise.resolve(reg), addEventListener() {} }, configurable: true });
    await goLive(app); (app.el('menu-btn') as HTMLButtonElement).click(); await until(() => !app.el('quiet-box').hidden);
    const on = app.el('quiet-on') as HTMLInputElement; const from = app.el('quiet-from') as HTMLInputElement; const change = (e: HTMLElement) => e.dispatchEvent(new app.w.Event('change', { bubbles: true }));
    expect(on.checked).toBe(false); expect(app.el('quiet-times').hidden).toBe(true);
    on.checked = true; change(on); await until(() => !app.el('quiet-times').hidden); expect(quiet).toEqual({ from: '22:00', to: '07:00' }); expect(app.el('quiet-text').textContent).toContain('Reminders still come on time');
    from.value = '23:15'; change(from); await until(() => (quiet as { from: string }).from === '23:15'); bad = true; from.value = '21:00'; change(from); await until(() => /need two times/.test(app.el('quiet-text').textContent!)); expect((quiet as { from: string }).from).toBe('23:15');
    bad = false; on.checked = false; change(on); await until(() => app.el('quiet-times').hidden); expect(quiet).toBeNull();
  });
});

describe('pairing', () => {
  it('a pairing link pairs at once, takes the code out of the address, and goes live', async () => {
    const app = boot({
      'GET /api/session': () => ({ status: 401, body: { ok: false } }),
      'POST /api/pair': () => ({ body: { ok: true, device: { id: 'd1', name: 'Android · Chrome' } } }),
      'GET /api/messages': () => ({ body: { conversationId: 'c1', messages: [] } }),
      'GET /api/state': () => ({ body: state() }),
    }, 'http://192.0.2.10:3030/?pair=abcd-efgh');
    expect(app.w.location.search).toBe('');
    await until(() => app.calls.some((c) => c.path === '/api/pair'));
    expect(app.calls.find((c) => c.path === '/api/pair')!.body).toEqual({ code: 'ABCDEFGH' });
    expect(app.calls.find((c) => c.path === '/api/pair')!.headers['Content-Type']).toBe('application/json');
    await goLive(app);
    expect(app.sources[0].url).toBe('/api/events');
    expect(app.el('conn-pill').textContent).toBe('Connected');
    expect(app.el('view-pair').hidden).toBe(true);
    expect(app.el('brand-sub').textContent).toBe('gemma4:12b · home Wi-Fi');
    await until(() => app.calls.some((c) => c.path === '/api/messages'));
  });

  it('a wrong code shows the PC\'s reason and keeps the pairing screen', async () => {
    const app = boot({
      'GET /api/session': () => ({ status: 401, body: { ok: false } }),
      'POST /api/pair': () => ({ status: 401, body: { ok: false, error: 'wrong_code', message: 'That code is not right. Check the code on your PC.' } }),
    });
    await until(() => !app.el('view-pair').hidden);
    const input = app.el('pair-code') as HTMLInputElement;
    input.value = 'wxyz2345';
    input.dispatchEvent(new app.w.Event('input'));
    expect(input.value).toBe('WXYZ-2345');
    app.el('pair-form').dispatchEvent(new app.w.Event('submit', { cancelable: true }));
    await until(() => app.el('pair-msg').textContent!.includes('not right'));
    expect(app.el('pair-msg').className).toContain('error');
    expect(app.sources).toHaveLength(0);
  });
});

describe('the conversation', () => {
  it('renders replies as text and safe links only (no HTML, no javascript: links)', async () => {
    const app = boot(paired([
      { id: 'u1', role: 'user', content: 'hi <b>there</b>', createdAt: '2026-11-10T10:00:00Z' },
      { id: 'a1', role: 'assistant', content: '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** [ok](https://example.com/)', createdAt: '2026-11-10T10:00:01Z' },
    ]));
    await goLive(app);
    await until(() => app.el('messages').children.length === 2);
    const list = app.el('messages');
    expect(list.querySelectorAll('img')).toHaveLength(0);
    expect(list.querySelector('b')).toBeNull();
    expect(Array.from(list.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toEqual(['https://example.com/']);
    expect(list.querySelector('strong')!.textContent).toBe('bold');
    expect(list.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(list.textContent).toContain('hi <b>there</b>');
    expect(app.el('hero').hidden).toBe(true);
  });

  it('a decision waiting on the PC shows its own words; Allow sends that answer for that approval', async () => {
    const decision = { kind: 'tool', approvalId: 'ap-1', title: 'Search the web', rows: [['Action', 'Search the web'], ['Why it asks', 'It goes online (public web only)']], detail: 'tide times', allowLabel: 'Allow this web search' };
    const app = boot(paired([], {
      'GET /api/state': () => ({ body: state({ running: true, attemptId: 'att-1', decision }) }),
      'POST /api/approval': () => ({ body: { ok: true, state: state() } }),
    }));
    await goLive(app, state({ running: true, attemptId: 'att-1', decision }));
    const box = app.el('decision');
    await until(() => !box.hidden);
    expect(box.querySelector('.decision-title')!.textContent).toBe('Search the web');
    expect(box.querySelector('.decision-detail')!.textContent).toBe('tide times');
    expect(app.el('status-text').textContent).toBe('Waiting for your OK');
    const allow = Array.from(box.querySelectorAll('button')).find((b) => b.textContent === 'Allow this web search')!;
    allow.click();
    await until(() => app.calls.some((c) => c.path === '/api/approval'));
    expect(app.calls.find((c) => c.path === '/api/approval')!.body).toEqual({ approvalId: 'ap-1', kind: 'tool', resolution: 'approved' });
    await until(() => box.hidden);
  });

  it('a send that hits a network error is retried with the same id, so the PC runs it once', async () => {
    let submits = 0;
    let messages: unknown[] = [];
    const app = boot(paired([], {
      'GET /api/messages': () => ({ body: { conversationId: 'c1', messages } }),
      'POST /api/submit': () => { submits += 1; return submits === 1 ? 'network-error' : { body: { ok: true, attemptId: 'att-3', requestId: 'r', model: 'm' } }; },
    }));
    await goLive(app);
    const input = app.el('input') as HTMLTextAreaElement;
    input.value = 'What is on my calendar?';
    input.dispatchEvent(new app.w.Event('input'));
    expect((app.el('send-btn') as HTMLButtonElement).disabled).toBe(false);
    app.el('composer').dispatchEvent(new app.w.Event('submit', { cancelable: true }));
    expect(app.el('outbox').textContent).toContain('What is on my calendar?');
    await until(() => submits === 2, 5000);
    const bodies = app.calls.filter((c) => c.path === '/api/submit').map((c) => c.body);
    expect(bodies[0].clientMessageId).toMatch(/^[0-9a-f]{24}$/);
    expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
    expect(bodies[1].message).toBe('What is on my calendar?');
    // Once the PC lists the message, the phone's own copy gives way to it.
    messages = [{ id: 'u9', role: 'user', content: 'What is on my calendar?', createdAt: '2026-11-10T10:00:00Z' }];
    await until(() => app.el('outbox').children.length === 0 && app.el('messages').children.length === 1, 5000);
  });

  it('streams a reply as it is written, then reloads the conversation when it is done', async () => {
    const running = state({ running: true, attemptId: 'att-1' });
    const app = boot(paired([], { 'GET /api/state': () => ({ body: running }) }));
    const source = await goLive(app, running);
    const before = app.calls.filter((c) => c.path === '/api/messages').length;
    source.emit('token', { attemptId: 'att-1', text: 'The tide ' });
    source.emit('token', { attemptId: 'att-1', text: 'is high.' });
    // The phone connected while this reply was already being written, so it marks the missed start.
    await until(() => app.el('live').textContent === '… The tide is high.');
    expect(app.el('live').querySelector('.caret')).not.toBeNull();
    // A reply that starts while the phone is connected has no such mark.
    source.emit('token', { attemptId: 'att-2', text: 'Next.' });
    await until(() => app.el('live').textContent === '… The tide is high.Next.');
    source.emit('activity', { kind: 'result', attemptId: 'att-1', text: 'The tide is high.', summary: 'done' });
    await until(() => app.calls.filter((c) => c.path === '/api/messages').length > before);
  });
});

describe('the connection', () => {
  it('after a dropped stream it reconnects, and resyncs messages and state', async () => {
    const app = boot(paired());
    const first = await goLive(app);
    const messagesBefore = app.calls.filter((c) => c.path === '/api/messages').length;
    first.fail();
    expect(app.el('conn-pill').textContent).toBe('Reconnecting…');
    expect(app.el('banner').hidden).toBe(false);
    await until(() => app.sources.length === 2, 5000);
    app.sources[1].emit('hello', { device: { id: 'd1', name: 'Android · Chrome' }, secure: false });
    app.sources[1].emit('state', state());
    await until(() => app.el('conn-pill').textContent === 'Connected');
    await until(() => app.calls.filter((c) => c.path === '/api/messages').length > messagesBefore);
    expect(app.el('banner').hidden).toBe(true);
  });

  it('coming back to the app with a dead stream reconnects at once', async () => {
    const app = boot(paired());
    const first = await goLive(app);
    first.readyState = 2;
    app.doc.dispatchEvent(new app.w.Event('visibilitychange'));
    await until(() => app.sources.length === 2, 1500);
  });

  it('a phone the PC forgot is sent back to pairing, with a plain reason', async () => {
    let pairedNow = true;
    const app = boot(paired([], {
      'GET /api/session': () => (pairedNow ? { body: { ok: true, device: { id: 'd1', name: 'Android · Chrome' } } } : { status: 401, body: { ok: false } }),
    }));
    const first = await goLive(app);
    pairedNow = false;
    first.fail();
    await until(() => !app.el('view-pair').hidden, 5000);
    expect(app.el('pair-msg').textContent).toContain('not paired any more');
    expect(app.el('tabbar').hidden).toBe(true);
  });

  it('a PC that cannot be reached at start shows what to check, and keeps trying', async () => {
    const app = boot({ 'GET /api/session': () => 'network-error' });
    await until(() => !app.el('view-offline').hidden);
    expect(app.el('conn-pill').textContent).toBe('Offline');
    expect(app.el('view-offline').textContent).toContain('Tailscale');
    const before = app.calls.length;
    await until(() => app.calls.length > before, 3000);
  });
});

describe('voice', () => {
  it('on a plain http:// link the microphone explains why it is off instead of failing', async () => {
    const app = boot(paired());
    await goLive(app);
    app.el('mic-btn').click();
    await until(() => !app.el('composer-note').hidden);
    expect(app.el('composer-note').textContent).toContain('secure link');
    expect(app.calls.some((c) => c.path === '/api/voice/transcribe')).toBe(false);
  });
});

describe('the internet switch', () => {
  it('shows the switch of the PC, turns it, and says what that means', async () => {
    const sent: unknown[] = [];
    const app = boot(paired([], { 'GET /api/state': () => ({ body: state({ internetOn: true }) }), 'POST /api/internet': (req?: any) => { sent.push(req); return { body: { on: false } }; } } as Record<string, Route>));
    await goLive(app, state({ internetOn: true }));
    const b = app.el('net-btn');
    await until(() => !b.hidden);
    expect(b.getAttribute('aria-pressed')).toBe('true');
    b.click();
    await until(() => b.getAttribute('aria-pressed') === 'false');
    expect(sent).toHaveLength(1);
    expect(app.el('composer-note').textContent).toMatch(/Internet is off: your next messages stay on your PC/);
  });
  it('stays hidden with an older PC that does not know it', async () => {
    const app = boot(paired());
    await goLive(app);
    expect(app.el('net-btn').hidden).toBe(true);
  });
});

describe('a new build on the PC', () => {
  const reloads = () => { let n = 0; const dom = opened[opened.length - 1]; dom.virtualConsole.on('jsdomError', (e: Error) => { if (/navigation/i.test(e.message)) n += 1; }); return () => n; };
  it('an app that stayed open loads the new page once nothing would be lost', async () => {
    const app = boot(paired([], { 'GET /api/state': () => ({ body: state({ shell: 'a' }) }) }));
    const count = reloads();
    const source = await goLive(app, state({ shell: 'a' }));
    (app.el('input') as HTMLTextAreaElement).value = 'half a sentence';
    source.emit('state', state({ shell: 'b' }));
    expect(count()).toBe(0);
    (app.el('input') as HTMLTextAreaElement).value = '';
    source.emit('state', state({ shell: 'b', running: true, attemptId: 'x' }));
    expect(count()).toBe(0);
    source.emit('state', state({ shell: 'b' }));
    expect(count()).toBe(1);
    source.emit('state', state({ shell: 'b' }));
    expect(count()).toBe(1);
  });
});

describe('Live', () => {
  it('has its own tab, and says what is missing where the microphone is blocked', async () => {
    const app = boot(paired()); await goLive(app);
    (app.w.document.querySelector('[data-tab="live"]') as HTMLElement).click();
    expect(app.el('view-live').hidden).toBe(false); expect(app.el('view-chat').hidden).toBe(true); expect(app.el('live-state').textContent).toBe('Tap the panda to talk');
    app.el('live-ball').click();
    expect(app.el('live-said').textContent).toContain('secure link'); expect(app.el('view-live').getAttribute('data-state')).toBe('paused');
    app.el('live-end').click();
    expect(app.el('view-chat').hidden).toBe(false); expect(app.el('view-live').getAttribute('data-state')).toBe('off');
  });
});

describe('the plan of the running job', () => {
  const plan = [
    { content: 'Read the files', status: 'completed' },
    { content: 'Build and serve the site', status: 'in_progress' },
    { content: 'Check the result', status: 'pending' },
  ];
  const runningWithPlan = () => state({ running: true, attemptId: 'att-1', plan });

  it('shows the present step under the working line, with the bar counting the finished steps', async () => {
    const app = boot(paired([], { 'GET /api/state': () => ({ body: runningWithPlan() }) }));
    await goLive(app, runningWithPlan());
    await until(() => !app.el('plan-wrap').hidden);
    expect(app.el('status-line').hidden).toBe(false);
    expect(app.el('plan-step').textContent).toBe('Step 2 of 3 · Build and serve the site');
    expect(app.el('plan-bar').getAttribute('aria-valuemax')).toBe('3');
    expect(app.el('plan-bar').getAttribute('aria-valuenow')).toBe('1');
    expect(app.el('plan-btn').getAttribute('aria-expanded')).toBe('false');
    expect(app.el('plan-list').hidden).toBe(true);
  });

  it('a tap opens the whole checklist and another tap closes it; new states keep the choice', async () => {
    const app = boot(paired());
    const source = await goLive(app, state());
    source.emit('state', state({ running: true, attemptId: 'att-1', plan }));
    await until(() => !app.el('plan-wrap').hidden);
    const btn = app.el('plan-btn');
    btn.click();
    await until(() => btn.getAttribute('aria-expanded') === 'true');
    const list = app.el('plan-list');
    expect(list.hidden).toBe(false);
    const items = Array.from(list.querySelectorAll('li'));
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute('data-state')).toBe('completed');
    expect(items[0].textContent).toContain('✓');
    expect(items[1].getAttribute('data-state')).toBe('in_progress');
    expect(items[1].getAttribute('aria-current')).toBe('step');
    expect(items[2].getAttribute('data-state')).toBe('pending');
    // A new state of the same job (a step finished) keeps the checklist open and moves the line.
    const later = [
      { content: 'Read the files', status: 'completed' },
      { content: 'Build and serve the site', status: 'completed' },
      { content: 'Check the result', status: 'in_progress' },
    ];
    source.emit('state', state({ running: true, attemptId: 'att-1', plan: later }));
    await until(() => app.el('plan-step').textContent === 'Step 3 of 3 · Check the result');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
    expect(app.el('plan-bar').getAttribute('aria-valuenow')).toBe('2');
    btn.click();
    await until(() => btn.getAttribute('aria-expanded') === 'false');
    expect(list.hidden).toBe(true);
  });

  it('with no plan nothing new is shown, and the line goes away when the turn ends', async () => {
    const app = boot(paired());
    const source = await goLive(app, state());
    expect(app.el('plan-wrap').hidden).toBe(true);
    source.emit('state', state({ running: true, attemptId: 'att-1', plan }));
    await until(() => !app.el('plan-wrap').hidden);
    source.emit('state', state());
    await until(() => app.el('plan-wrap').hidden);
    expect(app.el('plan-list').children).toHaveLength(0);
  });

  it('a page opened or reconnected in the middle of a job shows the plan at once', async () => {
    const runningState = state({ running: true, attemptId: 'att-1', plan });
    const app = boot(paired([], { 'GET /api/state': () => ({ body: runningState }) }));
    const first = await goLive(app, state());
    expect(app.el('plan-wrap').hidden).toBe(true);
    first.fail();
    await until(() => app.sources.length === 2, 5000);
    app.sources[1].emit('hello', { device: { id: 'd1', name: 'Android · Chrome' }, secure: false });
    // The PC hands the present state as it connects, before any new change comes.
    app.sources[1].emit('state', runningState);
    await until(() => !app.el('plan-wrap').hidden);
    expect(app.el('plan-step').textContent).toBe('Step 2 of 3 · Build and serve the site');
  });

  it('shows step text as text, never as HTML', async () => {
    const hostile = [{ content: '<img src=x onerror=alert(1)> and <b>bold</b>', status: 'in_progress' }];
    const app = boot(paired());
    await goLive(app, state({ running: true, attemptId: 'att-1', plan: hostile }));
    await until(() => !app.el('plan-wrap').hidden);
    expect(app.el('plan-wrap').querySelector('img')).toBeNull();
    expect(app.el('plan-wrap').querySelector('b')).toBeNull();
    app.el('plan-btn').click();
    expect(app.el('plan-step').textContent).toBe('Step 1 of 1 · <img src=x onerror=alert(1)> and <b>bold</b>');
    expect(app.el('plan-list').textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('files an answer changed, and undo', () => {
  /**
   * The contract these tests pin :
   * - After messages load the page fetches GET /api/receipts and shows, under each assistant message whose id
   *   matches a receipt's messageId, a "Files changed" block: one row per file with the file's own name
   *   (never a path), a plain-words change type ("New", "Changed", "Moved", "Deleted") and, when the PC can
   *   undo it, an Undo button with aria-label "Undo the change to <name>".
   * - Undo asks in the page first (an in-page confirm, never window.confirm), sends POST /api/undo
   *   { attemptId, undoId } exactly once per tap (a second tap while one is in flight does nothing), and shows
   *   the PC's own { ok, message } where the Undo was.
   * - A 404 or an empty list from an older PC leaves the page exactly as it was: no receipt UI, no errors.
   * - Reconnects, new messages and a fresh page load all bring the receipts back (they are refetched, and the
   *   blocks survive re-renders of the conversation).
   */
  const messages = [
    { id: 'u1', role: 'user', content: 'tidy up the notes', createdAt: '2026-11-10T10:00:00Z' },
    { id: 'a1', role: 'assistant', content: 'Done — I changed your files.', createdAt: '2026-11-10T10:00:05Z' },
  ];
  const receipts = [{
    attemptId: 'att-1', messageId: 'a1', files: [
      { name: 'notes.txt', change: 'created', undoId: 'u-1' },
      { name: 'big-report.md', change: 'changed', undoId: 'u-2' },
      { name: 'old.txt', change: 'moved', undoId: null },
    ],
  }];
  const receiptsRoute = (over: Record<string, Route> = {}): Record<string, Route> => ({
    'GET /api/receipts': () => ({ body: { receipts } }), ...over,
  });

  it('shows the changed files under the answer that made them, with names and plain words, not paths', async () => {
    const app = boot(paired(messages, receiptsRoute()));
    await goLive(app);
    await until(() => app.calls.some((c) => c.path === '/api/receipts'));
    await until(() => app.doc.querySelector('.receipt'));
    const block = app.doc.querySelector('.receipt')!;
    const text = block.textContent!;
    expect(text).toContain('notes.txt');
    expect(text).toContain('big-report.md');
    expect(text).toContain('New');
    expect(text).toContain('Changed');
    expect(text).toContain('Moved');
    expect(text).not.toContain('C:\\');
    expect(text).not.toContain('example-app');
    expect(block.querySelector('img')).toBeNull();
  });

  it('adds nothing for an answer that changed no files', async () => {
    const app = boot(paired(messages, { 'GET /api/receipts': () => ({ body: { receipts: [] } }) }));
    await goLive(app);
    await until(() => app.el('messages').children.length === 2);
    await until(() => app.calls.some((c) => c.path === '/api/receipts'));
    await new Promise((r) => setTimeout(r, 100));
    expect(app.doc.querySelector('.receipt')).toBeNull();
    expect(app.el('messages').children).toHaveLength(2);
  });

  it('an older PC without the receipt endpoint leaves the page exactly as it was', async () => {
    const app = boot(paired(messages, { 'GET /api/receipts': () => ({ status: 404, body: { error: 'Not found' } }) }));
    await goLive(app);
    await until(() => app.el('messages').children.length === 2);
    await until(() => app.calls.some((c) => c.path === '/api/receipts'));
    await new Promise((r) => setTimeout(r, 100));
    expect(app.doc.querySelector('.receipt')).toBeNull();
    expect(app.el('conn-pill').textContent).toBe('Connected');
  });

  it('undo asks in the page first, then sends once and shows the PC\'s own words in place', async () => {
    const posts: Call[] = [];
    let release: ((r: Reply) => void) | null = null;
    const app = boot(paired(messages, receiptsRoute({
      'POST /api/undo': (c) => {
        posts.push(c);
        return new Promise<Reply>((res) => { release = res; });
      },
    })));
    await goLive(app);
    await until(() => app.doc.querySelectorAll('.receipt-undo').length === 2);
    const undos = app.doc.querySelectorAll('.receipt-undo') as NodeListOf<HTMLButtonElement>;
    // A real button, labelled for the screen reader, reachable by keyboard.
    expect(undos[0].tagName).toBe('BUTTON');
    expect(undos[0].getAttribute('aria-label')).toContain('notes.txt');
    undos[0].focus();
    expect(app.doc.activeElement).toBe(undos[0]);
    // The first tap only asks — in the page, never through window.confirm.
    undos[0].click();
    await until(() => app.doc.querySelector('.receipt-confirm'));
    expect(posts).toHaveLength(0);
    const yes = app.doc.querySelector('.receipt-confirm-yes') as HTMLButtonElement;
    const no = app.doc.querySelector('.receipt-confirm-no') as HTMLButtonElement;
    expect(yes).not.toBeNull();
    expect(no).not.toBeNull();
    // "Keep it" backs out without sending anything.
    no.click();
    await until(() => !app.doc.querySelector('.receipt-confirm'));
    expect(posts).toHaveLength(0);
    // Tapping Undo twice quickly still sends exactly one request.
    undos[0].click();
    await until(() => app.doc.querySelector('.receipt-confirm'));
    undos[0].click();
    yes.click();
    yes.click();
    await until(() => posts.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe('/api/undo');
    expect(posts[0].body).toEqual({ attemptId: 'att-1', undoId: 'u-1' });
    // The PC's answer lands where the Undo was, as text, never as HTML.
    release!({ body: { ok: true, message: 'notes.txt: put back. Nothing else changed.' } });
    await until(() => (app.doc.querySelector('.receipt-result')?.textContent ?? '').includes('put back'));
    expect(app.doc.querySelector('.receipt-result img')).toBeNull();
    // A refusal from the PC is shown the same way, in place.
    undos[1].click();
    await until(() => app.doc.querySelector('.receipt-confirm'));
    (app.doc.querySelector('.receipt-confirm-yes') as HTMLButtonElement).click();
    await until(() => posts.length === 2);
    release!({ body: { ok: false, message: 'NOT UNDONE: this turn is too old. Nothing was changed.' } });
    await until(() => app.doc.querySelectorAll('.receipt-result').length === 2);
    expect(app.doc.querySelectorAll('.receipt-result')[0].textContent).toContain('put back');
    expect(app.doc.querySelectorAll('.receipt-result')[1].textContent).toContain('NOT UNDONE');
  });

  it('what was taken back stays said when the PC no longer offers an undo for it; a lost answer claims nothing', async () => {
    let done = false; let lost = false;
    const app = boot(paired(messages, { 'GET /api/receipts': () => ({ body: { receipts: done ? [{ ...receipts[0], files: receipts[0].files.map((f) => (f.undoId === 'u-1' ? { ...f, undoId: null } : f)) }] : receipts } }), 'POST /api/undo': () => { if (lost) return 'network-error'; done = true; return { body: { ok: true, message: 'notes.txt was removed again.' } }; } }));
    const source = await goLive(app); const take = async (n: number) => { (app.doc.querySelectorAll('.receipt-undo')[n] as HTMLButtonElement).click(); await until(() => Boolean(app.doc.querySelector('.receipt-confirm-yes'))); (app.doc.querySelector('.receipt-confirm-yes') as HTMLButtonElement).click(); };
    await until(() => app.doc.querySelectorAll('.receipt-undo').length === 2); (app.doc.querySelector('.receipt-summary') as HTMLButtonElement).click(); await take(0);
    await until(() => (app.doc.querySelector('.receipt-result')?.textContent ?? '').includes('removed again'));
    const loads = app.calls.filter((c) => c.path === '/api/receipts').length; source.emit('activity', { kind: 'conversation_message' });
    await until(() => app.calls.filter((c) => c.path === '/api/receipts').length > loads); await new Promise((r) => setTimeout(r, 60));
    expect(app.doc.querySelector('.receipt-result')!.textContent).toContain('removed again'); expect(app.doc.querySelector('.receipt-summary')!.getAttribute('aria-expanded')).toBe('true');
    lost = true; await take(0); await until(() => app.doc.querySelectorAll('.receipt-result').length === 2); expect(app.doc.querySelectorAll('.receipt-result')[1].textContent).toMatch(/connection was lost/); expect(app.doc.querySelectorAll('.receipt-result')[1].textContent).not.toContain('Nothing was changed');
  });

  it('reconnect, new messages and a fresh load all bring the receipts back', async () => {
    let secondLoad = false;
    const app = boot(paired(messages, receiptsRoute({
      'GET /api/messages': () => ({ body: { conversationId: 'c1', messages: secondLoad ? [...messages, { id: 'a2', role: 'assistant', content: 'And again.', createdAt: '2026-11-10T10:01:00Z' }] : messages } }),
    })));
    const first = await goLive(app);
    await until(() => app.doc.querySelector('.receipt'));
    // A dropped stream and a reconnect: the receipts are refetched and the blocks come back.
    first.fail();
    await until(() => app.sources.length === 2, 5000);
    app.sources[1].emit('hello', { device: { id: 'd1', name: 'Android · Chrome' }, secure: false });
    app.sources[1].emit('state', state());
    await until(() => app.el('conn-pill').textContent === 'Connected');
    await until(() => app.calls.filter((c) => c.path === '/api/receipts').length >= 2);
    await until(() => app.doc.querySelector('.receipt'));
    expect(app.doc.querySelectorAll('.receipt')).toHaveLength(1);
    // A new answer arrives over the live stream: the old receipt block survives the re-render.
    secondLoad = true;
    app.sources[1].emit('activity', { kind: 'conversation_message' });
    await until(() => app.el('messages').children.length === 4);
    expect(app.doc.querySelectorAll('.receipt')).toHaveLength(1);
    expect(app.doc.querySelector('.receipt')!.textContent).toContain('notes.txt');
  });
});

describe('the view of one file of an answer', () => {
  /**
   * The contract these tests pin :
   * - The file's own name in the receipt list is a button. Tapping it opens a dialog over the page — named for
   *   the file, modal, focus inside it — and fetches GET /api/receipts/<answer id>/files/<number>: the answer's
   *   id and the number in its list, never a path and never the name.
   * - Text shows as text (never run, never rendered as HTML) with the PC's plain notice when it was cut; a
   *   raster picture shows as a picture; a PDF gets a button that opens it; anything else says so in plain words.
   * - While the content is on its way the view says so; a file that cannot be read, an older PC and a lost
   *   connection each say so in plain words, and no path is ever shown.
   * - Closing — the button, Escape or the phone's back — returns to the chat with the list still open, and the
   *   back button closes the view without leaving the page.
   */
  const msgs = [
    { id: 'u1', role: 'user', content: 'tidy up the notes', createdAt: '2026-11-10T10:00:00Z' },
    { id: 'a1', role: 'assistant', content: 'Done — I changed your files.', createdAt: '2026-11-10T10:00:05Z' },
  ];
  const files = [
    { name: 'notes.txt', change: 'created', undoId: null },
    { name: 'photo.png', change: 'created', undoId: null },
    { name: 'report.pdf', change: 'created', undoId: null },
    { name: 'archive.zip', change: 'created', undoId: null },
  ];
  const receipts = [{ attemptId: 'att-1', messageId: 'a1', files }];

  async function openList(over: Record<string, Route> = {}) {
    const app = boot(paired(msgs, { 'GET /api/receipts': () => ({ body: { receipts } }), ...over }));
    await goLive(app);
    await until(() => app.doc.querySelector('.receipt'));
    (app.doc.querySelector('.receipt-summary') as HTMLButtonElement).click();
    await until(() => app.doc.querySelectorAll('button.receipt-open').length === files.length);
    return app;
  }

  const openViewer = async (app: ReturnType<typeof boot>, n: number) => {
    (app.doc.querySelectorAll('button.receipt-open')[n] as HTMLButtonElement).click();
    await until(() => Boolean(app.doc.querySelector('.file-view')));
    return app.doc.querySelector('.file-view')!;
  };
  const settle = () => new Promise((r) => setTimeout(r, 50)); // let a queued popstate from a close run first
  const closeBtn = (app: ReturnType<typeof boot>) => app.doc.querySelector('.file-view-close') as HTMLButtonElement;

  it('the name is a button; tapping it opens a named dialog over the chat and shows the text', async () => {
    const app = await openList({ 'GET /api/receipts/att-1/files/0': () => ({ body: { kind: 'text', name: 'notes.txt', text: 'line one\nline two', truncated: false } }) });
    const nameBtn = app.doc.querySelectorAll('button.receipt-open')[0] as HTMLButtonElement;
    expect(nameBtn.tagName).toBe('BUTTON');
    expect(nameBtn.getAttribute('aria-label')).toBe('Open notes.txt');
    nameBtn.focus();
    const dialog = await openViewer(app, 0);
    await until(() => Boolean(app.doc.querySelector('.file-view-text')));
    // The request carries the answer's id and the number — never a path, never the name.
    expect(app.calls.some((c) => c.path === '/api/receipts/att-1/files/0')).toBe(true);
    // A dialog with a name: the file's own name, modal, focus inside it.
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const title = app.doc.getElementById(dialog.getAttribute('aria-labelledby') as string) as HTMLElement;
    expect(title.textContent).toBe('notes.txt');
    expect(dialog.contains(app.doc.activeElement)).toBe(true);
    // The text is text: never run, never rendered as HTML.
    const pre = app.doc.querySelector('.file-view-text') as HTMLPreElement;
    expect(pre.textContent).toBe('line one\nline two');
    expect(app.doc.querySelector('.file-view-text img, .file-view-text script')).toBeNull();
    // The chat is still there behind, with the list still open.
    expect(app.el('view-chat').hidden).toBe(false);
    expect((app.doc.querySelector('.receipt-summary') as HTMLButtonElement).getAttribute('aria-expanded')).toBe('true');
    // Closing returns to the name button, with the list still open.
    closeBtn(app).click();
    await until(() => !app.doc.querySelector('.file-view'));
    expect(app.doc.activeElement).toBe(nameBtn);
    expect((app.doc.querySelector('.receipt-summary') as HTMLButtonElement).getAttribute('aria-expanded')).toBe('true');
  });

  it('says while the content is on its way', async () => {
    let release: ((r: Reply) => void) | null = null;
    const app = await openList({ 'GET /api/receipts/att-1/files/0': () => new Promise<Reply>((res) => { release = res; }) });
    (app.doc.querySelectorAll('button.receipt-open')[0] as HTMLButtonElement).click();
    await until(() => Boolean(app.doc.querySelector('.file-view')));
    expect(app.doc.querySelector('.file-view-body')!.textContent).toContain('Loading');
    release!({ body: { kind: 'text', name: 'notes.txt', text: 'here it is', truncated: false } });
    await until(() => Boolean(app.doc.querySelector('.file-view-text')));
    expect(app.doc.querySelector('.file-view-text')!.textContent).toBe('here it is');
  });

  it('a long text shows the beginning and says there is more', async () => {
    const app = await openList({ 'GET /api/receipts/att-1/files/0': () => ({ body: { kind: 'text', name: 'notes.txt', text: 'the beginning…', truncated: true } }) });
    await openViewer(app, 0);
    await until(() => Boolean(app.doc.querySelector('.file-view-text')));
    expect(app.doc.querySelector('.file-view-text')!.textContent).toBe('the beginning…');
    expect(app.doc.querySelector('.file-view-body')!.textContent).toMatch(/more on the PC/);
  });

  it('a picture shows as a picture, and a PDF gets a button that opens it', async () => {
    const app = await openList({
      'GET /api/receipts/att-1/files/1': () => ({ raw: new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { 'content-type': 'image/png' } }) }),
      'GET /api/receipts/att-1/files/2': () => ({ raw: new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { 'content-type': 'application/pdf' } }) }),
    });
    // jsdom cannot make object URLs; the page falls back to plain words when it cannot, so give it one.
    let made = 0;
    app.w.URL.createObjectURL = () => `blob:mock-${++made}`;
    app.w.URL.revokeObjectURL = () => undefined;
    await openViewer(app, 1);
    await until(() => Boolean(app.doc.querySelector('.file-view-image')));
    const img = app.doc.querySelector('.file-view-image') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('blob:mock-1');
    expect(img.getAttribute('alt')).toContain('photo.png');
    closeBtn(app).click();
    await until(() => !app.doc.querySelector('.file-view'));
    await settle();
    await openViewer(app, 2);
    await until(() => Boolean(app.doc.querySelector('.file-view-actions')));
    const openPdf = app.doc.querySelector('.file-view-actions a') as HTMLAnchorElement;
    expect(openPdf.textContent).toBe('Open the PDF'); expect(openPdf.getAttribute('href')).toBe('/api/receipts/att-1/files/2'); expect(openPdf.target).toBe('_blank'); expect(openPdf.rel).toContain('noopener');
  });

  it('anything else says so in plain words', async () => {
    const app = await openList({ 'GET /api/receipts/att-1/files/3': () => ({ body: { kind: 'other', name: 'archive.zip' } }) });
    await openViewer(app, 3);
    await until(() => (app.doc.querySelector('.file-view-body')!.textContent ?? '').includes('cannot show this kind'));
    expect(app.doc.querySelector('.file-view-image, .file-view-actions, .file-view-text')).toBeNull();
  });

  it('a file that cannot be read, an older PC and a lost connection each say so in plain words', async () => {
    const expectPlain = async (over: Record<string, Route>, re: RegExp) => {
      const app = await openList(over);
      await openViewer(app, 0);
      await until(() => { const t = app.doc.querySelector('.file-view-body')?.textContent ?? ''; return t.length > 0 && !t.includes('Loading'); });
      const text = app.doc.querySelector('.file-view-body')!.textContent!;
      expect(text).toMatch(re);
      // No path, and no run, in any of these answers.
      expect(text).not.toMatch(/[A-Z]:\\|tmp|pandesh-mobile-test/);
      expect(app.doc.querySelector('.file-view-image, .file-view-actions, .file-view-text')).toBeNull();
    };
    await expectPlain({ 'GET /api/receipts/att-1/files/0': () => ({ status: 404, body: { error: 'The file is no longer on the PC.' } }) }, /no longer on the PC/);
    await expectPlain({ 'GET /api/receipts/att-1/files/0': () => ({ status: 403, body: { error: 'That file holds passwords or keys, so Pandesh does not send it.' } }) }, /holds passwords or keys/);
    // An older PC that does not know the route: its plain 'Not found' becomes plain words for the phone.
    await expectPlain({ 'GET /api/receipts/att-1/files/0': () => ({ status: 404, body: { error: 'Not found' } }) }, /could not read that file/);
    await expectPlain({ 'GET /api/receipts/att-1/files/0': () => 'network-error' }, /connection to the PC was lost/);
  });

  it('the focus comes back to the name although the list was drawn anew meanwhile, and an open file is not swept away by a new page', async () => {
    const app = await openList({ 'GET /api/receipts/att-1/files/0': () => ({ body: { kind: 'text', name: 'notes.txt', text: 'plain words', truncated: false } }) });
    const source = app.sources[app.sources.length - 1]; source.emit('state', state({ shell: 'v1' })); await openViewer(app, 0); const before = app.doc.querySelectorAll('button.receipt-open')[0];
    source.emit('activity', { kind: 'conversation_message' }); await until(() => app.doc.querySelectorAll('button.receipt-open')[0] !== before);
    source.emit('state', state({ shell: 'v2' })); await settle(); expect(app.doc.querySelector('.file-view')).not.toBeNull();
    closeBtn(app).click(); expect(app.doc.activeElement).toBe(app.doc.querySelectorAll('button.receipt-open')[0]);
  });

  it('Escape closes the view, and the phone\'s back button closes it without leaving the page', async () => {
    const app = await openList({ 'GET /api/receipts/att-1/files/0': () => ({ body: { kind: 'text', name: 'notes.txt', text: 'plain words', truncated: false } }) });
    await openViewer(app, 0);
    await until(() => Boolean(app.doc.querySelector('.file-view-text')));
    // The keyboard: Escape closes the view.
    app.doc.querySelector('.file-view-backdrop')!.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !app.doc.querySelector('.file-view'));
    expect(app.el('view-chat').hidden).toBe(false);
    // The phone's back button closes the view too; the page stays where it was.
    await settle();
    await openViewer(app, 0);
    await until(() => Boolean(app.doc.querySelector('.file-view-text')));
    app.w.history.back();
    await until(() => !app.doc.querySelector('.file-view'));
    // Not left: the chat is still the page, with the list still open.
    expect(app.el('view-chat').hidden).toBe(false);
    expect(app.doc.querySelector('.receipt')).not.toBeNull();
    expect((app.doc.querySelector('.receipt-summary') as HTMLButtonElement).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('the chats of the PC', () => {
  /**
   * The contract these tests pin :
   * - The title of the chat on top is a button; a tap opens a named dialog over the page — search box and
   *   new-chat button above, the list grouped by day in plain words, the chat in it marked — and the phone's
   *   back button closes the list without leaving the page.
   * - A tap on a chat opens it: the list closes, its messages come, the newest at the bottom, and what was
   *   typed and not sent stays with the chat it was typed in. While it is fetched the page says so; a chat
   *   deleted on the PC meanwhile says so in plain words and the page stays where it is.
   * - An older PC that does not know the addresses leaves the title without a button.
   */
  const now = Date.now();
  const day = 86400000;
  // Counted from midnight, or the groups would depend on the hour of the test.
  const noonAgo = (days: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, 12).toISOString(); };
  const chats = [
    { id: 'c1', title: 'First chat', updatedAt: noonAgo(0), pinnedAt: null },
    { id: 'c2', title: 'Tides', updatedAt: noonAgo(1), pinnedAt: null },
    { id: 'c3', title: 'Old one', updatedAt: new Date(now - 30 * day).toISOString(), pinnedAt: 'pinned' },
  ];
  const chatsRoute = (over: Record<string, Route> = {}) => ({
    'GET /api/chats': () => ({ body: { chats, hasMore: false, currentId: 'c1', currentTitle: 'First chat' } }),
    ...over,
  });
  const openListDialog = async (app: ReturnType<typeof boot>) => {
    (app.el('chat-title-btn') as HTMLButtonElement).click();
    await until(() => Boolean(app.doc.querySelector('.chat-list-dialog')));
    return app.doc.querySelector('.chat-list-dialog') as HTMLElement;
  };

  it('the title of the chat is a button; a tap opens a named list with the search box, grouped by day and the current one marked', async () => {
    const app = boot(paired([], chatsRoute()));
    await goLive(app);
    await until(() => !app.el('chat-title-btn').hidden);
    expect(app.el('chat-title-text').textContent).toBe('First chat');
    const btn = app.el('chat-title-btn') as HTMLButtonElement;
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    btn.focus();
    const dialog = await openListDialog(app);
    // A dialog with a name, modal, and the focus goes in: the search box takes it.
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(app.doc.getElementById(dialog.getAttribute('aria-labelledby') as string)!.textContent).toBe('Your chats');
    expect(app.doc.activeElement).toBe(app.doc.querySelector('.chat-search'));
    expect(app.doc.querySelector('.chat-new')!.textContent).toBe('New chat');
    // The list: pinned on top, then the days in plain words; the chat in it is marked.
    await until(() => app.doc.querySelectorAll('.chat-row').length === 3);
    const groups = Array.from(app.doc.querySelectorAll('.chat-group-name')).map((g) => g.textContent);
    expect(groups).toEqual(['Pinned', 'Today', 'Yesterday']);
    const rows = Array.from(app.doc.querySelectorAll('.chat-row')) as HTMLElement[];
    expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['c3', 'c1', 'c2']);
    expect(app.doc.querySelector('.chat-row[aria-current="true"]')!.getAttribute('data-id')).toBe('c1');
    // Escape closes the list, and the focus comes back to the title it was opened from.
    app.doc.querySelector('.chat-list-backdrop')!.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !app.doc.querySelector('.chat-list-dialog'));
    expect(app.doc.activeElement).toBe(btn);
  });

  it('the phone\'s back button closes the list and does not leave the page', async () => {
    const app = boot(paired([], chatsRoute()));
    await goLive(app);
    await until(() => !app.el('chat-title-btn').hidden);
    await openListDialog(app);
    app.w.history.back();
    await until(() => !app.doc.querySelector('.chat-list-dialog'));
    // Not left: the chat is still the page, with its title.
    expect(app.el('view-chat').hidden).toBe(false);
    expect(app.el('chat-title-btn').hidden).toBe(false);
    expect(app.el('chat-title-text').textContent).toBe('First chat');
  });

  it('the search box shows the line where it was found, and says no result and no connection in plain words', async () => {
    let searchReply: Reply = { body: { results: [{ conversationId: 'c2', messageId: 'm5', title: 'Tides', snippet: '…the tides at dawn…', updatedAt: new Date(now - day).toISOString() }] } };
    const app = boot(paired([], chatsRoute({ 'GET /api/chats/search': () => searchReply })));
    await goLive(app);
    await until(() => !app.el('chat-title-btn').hidden);
    await openListDialog(app);
    const search = app.doc.querySelector('.chat-search') as HTMLInputElement;
    const type = (value: string) => { search.value = value; search.dispatchEvent(new app.w.Event('input', { bubbles: true })); };
    type('tides');
    await until(() => Boolean(app.doc.querySelector('.chat-row-snippet')));
    expect(app.doc.querySelector('.chat-row-snippet')!.textContent).toBe('…the tides at dawn…');
    // No result says so in words.
    searchReply = { body: { results: [] } };
    type('nothing here');
    await until(() => (app.doc.querySelector('.chat-list-status')!.textContent ?? '').includes('No chats match'));
    expect(app.doc.querySelectorAll('.chat-row')).toHaveLength(0);
    // No connection says so in words.
    searchReply = 'network-error';
    type('tides');
    await until(() => (app.doc.querySelector('.chat-list-status')!.textContent ?? '').includes('Could not reach your PC'));
  });

  it('a tap opens the chat: the list closes, its messages come, and what was typed stays with its chat', async () => {
    let conversationId = 'c1';
    let curTitle = 'First chat';
    const firstWords = { id: 'u1', role: 'user', content: 'first words', createdAt: new Date(now - 2 * day).toISOString() };
    const tidesWords = { id: 'u2', role: 'user', content: 'tides here', createdAt: new Date(now - day).toISOString() };
    let messages: unknown[] = [firstWords];
    let openRelease: ((r: Reply) => void) | null = null;
    let held = false;
    const app = boot(paired(messages, {
      ...chatsRoute({
        'GET /api/chats': () => ({ body: { chats, hasMore: false, currentId: conversationId, currentTitle: curTitle } }),
        'GET /api/messages': () => ({ body: { conversationId, messages } }),
        // The first chat is opened by hand below, to watch the page while it is fetched; the ones after go at once.
        'POST /api/chats/open': (c) => {
          if (c.body.conversationId === 'c2' && !held) { held = true; return new Promise<Reply>((res) => { openRelease = res; }); }
          conversationId = c.body.conversationId;
          curTitle = conversationId === 'c2' ? 'Tides' : 'First chat';
          messages = conversationId === 'c2' ? [tidesWords] : [firstWords];
          return { body: { conversationId, title: curTitle, messages } };
        },
      }),
    }));
    await goLive(app);
    await until(() => app.el('messages').textContent!.includes('first words'));
    await until(() => !app.el('chat-title-btn').hidden);
    // What was typed and not sent stays with the chat it was typed in.
    const input = app.el('input') as HTMLTextAreaElement;
    input.value = 'half a thought about the first chat';
    input.dispatchEvent(new app.w.Event('input'));
    await openListDialog(app);
    await until(() => Boolean(app.doc.querySelector('.chat-row[data-id="c2"]')));
    (app.doc.querySelector('.chat-row[data-id="c2"]') as HTMLButtonElement).click();
    // The list closed, and while the chat is being fetched the page says so.
    await until(() => !app.doc.querySelector('.chat-list-dialog'));
    await until(() => app.el('live').textContent!.includes('Opening the chat'));
    conversationId = 'c2';
    curTitle = 'Tides';
    messages = [tidesWords];
    openRelease!({ body: { conversationId: 'c2', title: 'Tides', messages } });
    await until(() => app.el('messages').textContent!.includes('tides here'));
    // The newest at the bottom, the title follows the PC, and the other chat's words are not here.
    expect(app.el('messages').lastElementChild!.textContent).toContain('tides here');
    await until(() => app.el('chat-title-text').textContent === 'Tides');
    expect((app.el('input') as HTMLTextAreaElement).value).toBe('');
    // Back to the first chat: the half-thought is there again, and it was never sent into the other one.
    await openListDialog(app);
    await until(() => Boolean(app.doc.querySelector('.chat-row[data-id="c1"]')));
    (app.doc.querySelector('.chat-row[data-id="c1"]') as HTMLButtonElement).click();
    await until(() => app.el('messages').textContent!.includes('first words'));
    expect((app.el('input') as HTMLTextAreaElement).value).toBe('half a thought about the first chat');
    await until(() => app.el('chat-title-text').textContent === 'First chat');
  });

  it('a chat deleted on the PC meanwhile says so in plain words, and the page stays where it is', async () => {
    const app = boot(paired([], chatsRoute({
      'POST /api/chats/open': () => ({ status: 404, body: { error: 'That chat is no longer on your PC.' } }),
    })));
    await goLive(app);
    await until(() => !app.el('chat-title-btn').hidden);
    await openListDialog(app);
    await until(() => Boolean(app.doc.querySelector('.chat-row[data-id="c2"]')));
    (app.doc.querySelector('.chat-row[data-id="c2"]') as HTMLButtonElement).click();
    await until(() => !app.el('toast').hidden);
    expect(app.el('toast').textContent).toContain('no longer on your PC');
    // The page stays where it is: still the first chat.
    expect(app.el('chat-title-text').textContent).toBe('First chat');
    expect(app.el('view-chat').hidden).toBe(false);
  });

  it('the button starts a new chat', async () => {
    let conversationId: string | null = 'c1';
    const firstMessage = { id: 'u1', role: 'user', content: 'first words', createdAt: new Date(now - 2 * day).toISOString() };
    const app = boot(paired([firstMessage], {
      ...chatsRoute({
        'POST /api/chats/new': () => { conversationId = null; return { body: { ok: true } }; },
        'GET /api/messages': () => ({ body: { conversationId, messages: conversationId ? [firstMessage] : [] } }),
        'GET /api/chats': () => ({ body: { chats: conversationId ? chats : [], hasMore: false, currentId: conversationId, currentTitle: conversationId ? 'First chat' : null } }),
      }),
    }));
    await goLive(app);
    await until(() => !app.el('chat-title-btn').hidden);
    await openListDialog(app);
    (app.doc.querySelector('.chat-new') as HTMLButtonElement).click();
    await until(() => conversationId === null && app.el('messages').children.length === 0);
    await until(() => app.el('chat-title-text').textContent === 'New chat');
    expect(app.el('hero').hidden).toBe(false);
  });

  it('the button beside the title starts one without opening the list, and an empty new chat has none', async () => {
    let conversationId: string | null = 'c1'; let started = 0;
    const app = boot(paired([{ id: 'u1', role: 'user', content: 'first words', createdAt: new Date(now - 2 * day).toISOString() }], {
      ...chatsRoute({
        'POST /api/chats/new': () => { started += 1; conversationId = null; return { body: { ok: true } }; },
        'GET /api/messages': () => ({ body: { conversationId, messages: [] } }),
        'GET /api/chats': () => ({ body: { chats: [], hasMore: false, currentId: conversationId, currentTitle: conversationId ? 'First chat' : null } }),
      }),
    }));
    await goLive(app);
    await until(() => !app.el('chat-start-btn').hidden);
    app.el('chat-start-btn').click();
    await until(() => app.el('chat-title-text').textContent === 'New chat' && app.el('chat-start-btn').hidden);
    expect(started).toBe(1); expect(app.doc.querySelector('.chat-list-dialog')).toBeNull();
  });

  it('a reply still being written when the chat changes goes on there, and nothing of it shows in the other', async () => {
    const running = state({ running: true, attemptId: 'att-1' });
    let conversationId = 'c1';
    let messages: unknown[] = [{ id: 'u1', role: 'user', content: 'first words', createdAt: new Date(now - 2 * day).toISOString() }];
    const app = boot(paired(messages, chatsRoute({
      'GET /api/state': () => ({ body: running }),
      'GET /api/messages': () => ({ body: { conversationId, messages } }),
      'POST /api/chats/open': (c) => {
        conversationId = c.body.conversationId;
        messages = conversationId === 'c2'
          ? [{ id: 'u2', role: 'user', content: 'tides here', createdAt: new Date(now - day).toISOString() }]
          : [{ id: 'u1', role: 'user', content: 'first words', createdAt: new Date(now - 2 * day).toISOString() }];
        return { body: { conversationId, title: conversationId === 'c2' ? 'Tides' : 'First chat', messages } };
      },
    })));
    const source = await goLive(app, running);
    await until(() => !app.el('chat-title-btn').hidden);
    // The reply is being written in the first chat.
    source.emit('token', { attemptId: 'att-1', text: 'The tide ' });
    await until(() => app.el('live').textContent!.includes('The tide'));
    // Change the chat while it is still being written.
    await openListDialog(app);
    await until(() => Boolean(app.doc.querySelector('.chat-row[data-id="c2"]')));
    (app.doc.querySelector('.chat-row[data-id="c2"]') as HTMLButtonElement).click();
    await until(() => app.el('messages').textContent!.includes('tides here'));
    // The answer goes on, but none of it appears in the other chat.
    source.emit('token', { attemptId: 'att-1', text: 'is high.' });
    await new Promise((r) => setTimeout(r, 80));
    expect(app.el('live').textContent).not.toContain('The tide');
    expect(app.el('live').textContent).not.toContain('is high.');
    // Back in the first chat the answer is there, still going.
    await openListDialog(app);
    await until(() => Boolean(app.doc.querySelector('.chat-row[data-id="c1"]')));
    (app.doc.querySelector('.chat-row[data-id="c1"]') as HTMLButtonElement).click();
    await until(() => app.el('messages').textContent!.includes('first words'));
    await until(() => app.el('live').textContent!.includes('The tide is high.'));
  });

  it('an answer that only begins after the change shows in its own chat alone, and the working line says where it is', async () => {
    const app = boot(paired([], chatsRoute({ 'GET /api/messages': () => ({ body: { conversationId: 'c2', messages: [] } }), 'GET /api/state': () => ({ body: { ...state({ running: true, attemptId: 'att-1' }), conversationId: 'c2', runningElsewhere: true } }) })));
    const source = await goLive(app, { ...state({ running: true, attemptId: 'att-1' }), conversationId: 'c2', runningElsewhere: true });
    source.emit('token', { attemptId: 'att-1', text: 'Meant for the first chat', conversationId: 'c1' });
    source.emit('token', { attemptId: 'att-2', text: 'Meant for this one', conversationId: 'c2' });
    await until(() => app.el('live').textContent!.includes('Meant for this one'));
    expect(app.el('live').textContent).not.toContain('first chat'); expect(app.el('status-text').textContent).toMatch(/^In another chat: /);
  });

  it('a message names the chat it was written in, and in a new chat what is being typed stays when that chat gets its number', async () => {
    const sent: any[] = []; let conversationId: string | null = null;
    const app = boot(paired([], chatsRoute({ 'GET /api/messages': () => ({ body: { conversationId, messages: [] } }), 'POST /api/submit': (c) => { sent.push(c.body); conversationId = 'c9'; return { body: { ok: true, attemptId: 'a' } }; } })));
    const source = await goLive(app); const input = app.el('input') as HTMLTextAreaElement;
    const type = (text: string) => { input.value = text; input.dispatchEvent(new app.w.Event('input', { bubbles: true })); };
    const send = () => (app.el('composer') as HTMLFormElement).dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true }));
    type('hello'); send(); type('and a second thing');
    await until(() => sent.length === 1); expect(sent[0].conversationId).toBeUndefined();
    source.emit('state', { ...state({}), conversationId: 'c9' });
    await new Promise((r) => setTimeout(r, 700));
    expect(input.value).toBe('and a second thing'); send();
    await until(() => sent.length === 2); expect(sent[1].conversationId).toBe('c9');
  });

  it('more chats come below the ones that are there, and only the answer to the last search is shown', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, title: `Chat ${i}`, updatedAt: noonAgo(i), pinnedAt: null })); const late: Array<(r: Reply) => void> = [];
    const app = boot(paired([], chatsRoute({ 'GET /api/chats': (c) => { const n = Number(/limit=(\d+)/.exec(c.search)?.[1] ?? 100); return { body: { chats: many.slice(0, n), hasMore: n < 60, currentId: 'm0', currentTitle: 'Chat 0' } }; }, 'GET /api/chats/search': () => new Promise<Reply>((res) => { late.push(res); }) })));
    await goLive(app); await until(() => !app.el('chat-title-btn').hidden); await openListDialog(app);
    await until(() => app.doc.querySelectorAll('.chat-row').length === 50);
    (app.doc.querySelector('.chat-more') as HTMLButtonElement).click(); await until(() => app.doc.querySelectorAll('.chat-row').length === 60);
    expect(app.doc.activeElement!.getAttribute('data-id')).toBe('m50'); expect((app.doc.querySelector('.chat-more') as HTMLButtonElement).hidden).toBe(true);
    const search = app.doc.querySelector('.chat-search') as HTMLInputElement; const type = (value: string) => { search.value = value; search.dispatchEvent(new app.w.Event('input', { bubbles: true })); };
    const found = (title: string): Reply => ({ body: { results: [{ conversationId: title, messageId: 'm', title, snippet: '', updatedAt: noonAgo(1) }] } });
    type('ti'); await until(() => late.length === 1); type('tides'); await until(() => late.length === 2);
    late[1](found('Tides')); await until(() => app.doc.querySelectorAll('.chat-row').length === 1); late[0](found('Tickets')); await new Promise((r) => setTimeout(r, 60));
    expect(app.doc.querySelector('.chat-row-title')!.textContent).toBe('Tides');
  });

  it('an older PC that does not know the addresses leaves the title without a button', async () => {
    const app = boot(paired()); // no /api/chats route: the fake PC answers 404 'Not found'
    await goLive(app);
    await until(() => app.calls.some((c) => c.path === '/api/chats'));
    expect(app.el('chat-title-btn').hidden).toBe(true);
    expect(app.el('chat-head').hidden).toBe(true);
  });
});

describe('the model menu on the phone', () => {
  const menu = async (over: Record<string, unknown>) => {
    const app = boot(paired([], { 'GET /api/model': () => ({ body: { ok: true, auto: true, loading: null, selected: 'gemma', choices: [{ ref: 'gemma', label: 'gemma on Ollama', loaded: true }, { ref: 'x-heretic', label: 'x-heretic on llama-swap', loaded: false, advanced: true }], ...over } }) }));
    await goLive(app); app.el('menu-btn').click(); await until(() => !/Loading models/.test(app.el('model-state').textContent ?? ''));
    return { sel: app.el('model-select') as HTMLSelectElement, state: app.el('model-state').textContent };
  };
  it('has the uncensored ones in a group of their own, and one of them can be the model in use', async () => {
    const { sel, state: line } = await menu({ selected: 'x-heretic' });
    expect([...sel.children].map((c) => c.tagName)).toEqual(['OPTION', 'OPTION', 'OPTGROUP']);
    expect((sel.querySelector('optgroup') as HTMLOptGroupElement).label).toBe('Uncensored (only you pick these)');
    expect(sel.value).toBe('x-heretic'); expect(line).toBe('Answering with x-heretic on llama-swap.');
  });
  it('a model in use that is not in the list does not take the list away', async () => {
    const { sel, state: line } = await menu({ selected: 'gone' });
    expect(sel.value).toBe('gone'); expect(line).toContain('gone · not available now'); expect(sel.options.length).toBe(4);
  });
});
