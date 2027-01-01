// The person's own Chrome is the browser Pandesh works in (owner, 1 January 2027). Here it is a pretend one: no test may reach a real Chrome of theirs.
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { oneBrowser } from '../runtime/chatToolSelection';
import { asksForAHuman, letsProgramsIn, PersonChrome, personChromeDir, showsThePerson, SPEAKS_FOR_THEM, THEIR_PAGE, type PersonBrowser } from '../runtime/personChrome';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-chrome-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
type El = { ref: string; role: string; name: string; value: string };
const el = (ref: string, role: string, name: string): El => ({ ref, role, name, value: '' });

/** Chrome with one tab of theirs; each address has its page. */
function pretend(pages: (url: string) => { url?: string; elements: El[] }, ready: { ok: true } | { ok: false; why: string } = { ok: true }) {
  const tabs = [{ tab_id: 'theirs', url: 'https://bank.example/', title: 'Bank', opener_id: undefined as string | undefined }]; const calls: string[] = []; let n = 0;
  const ok = (structured: Record<string, unknown> = {}) => ({ text: 'ok', structured: { status: 'ok', ...structured }, isError: false });
  const chrome: PersonBrowser = {
    ready: async () => ready,
    openTab: async (url) => { const t = { tab_id: `t${++n}`, url: pages(url).url ?? url, title: url, opener_id: undefined }; tabs.push(t); calls.push(`open ${url}`); return t; },
    closeTab: async (id) => { calls.push(`close ${id}`); tabs.splice(tabs.findIndex((t) => t.tab_id === id), 1); },
    call: async (name, args) => {
      if (name === 'get_browser_state' && !args.tab_id) return ok({ tabs });
      const t = tabs.find((x) => x.tab_id === args.tab_id); if (!t) return { text: 'gone', structured: {}, isError: true };
      if (name === 'get_browser_state') return ok({ url: t.url, title: t.title, ...(args.snapshot_format ? { elements: pages(t.url).elements } : {}) });
      calls.push(`${name} ${t.tab_id} ${String(args.ref ?? '')}`); return ok();
    },
  };
  return { chrome, calls, tabs };
}
const driver = { call: async () => ({ text: '', structured: { windows: [] }, isError: false }) } as never;
const CTX = { correlationId: 'c1', localModelTurn: true, publicWebReads: true, cwd: dir } as never;
const operator = (personChrome: PersonBrowser, launched: string[][] = []) => {
  const a = createOperatorCapabilityAdapter({ driver, dataDir: dir, personChrome, launchChrome: (_exe, args) => { launched.push(args); }, chromePids: () => [] });
  return (name: string, args: Record<string, unknown> = {}, ctx = CTX) => a.run({ id: 'x', name, arguments: args } as never, ctx);
};

describe('web pages are worked on in the person\'s own Chrome', () => {
  it('opens a tab of its own, says whose Chrome it is, and never touches theirs', async () => {
    const p = pretend(() => ({ elements: [el('p1:0', 'heading', 'Comics'), el('p1:1', 'button', 'Show more')] })); const launched: string[][] = []; const go = operator(p.chrome, launched);
    const opened = await go('operate_browser_open', { url: 'https://comics.example/' });
    expect(opened.status, opened.output).toBe('succeeded'); expect(opened.output).toContain("the user's own Chrome"); expect(launched).toEqual([]);
    const read = await go('operate_browser_read'); expect(read.output).toContain('Comics'); expect(read.output).not.toContain('bank.example'); expect(read.output).not.toContain(THEIR_PAGE);
    expect((await go('operate_browser_act', { steps: [{ action: 'click', ref: 'p1:1' }] })).status).toBe('succeeded');
    expect(p.calls).toEqual(['open https://comics.example/', 'browser_click t1 p1:1']);
  });
  it('takes a tab that its own tab opened, and only that', async () => {
    const p = pretend(() => ({ elements: [el('p1:0', 'heading', 'Page')] })); const go = operator(p.chrome); await go('operate_browser_open', { url: 'https://comics.example/' });
    p.tabs.push({ tab_id: 'theirs2', url: 'https://comics.example/mine', title: 'opened by them', opener_id: undefined }); expect((await go('operate_browser_read')).output).not.toContain('opened by them');
    p.tabs.push({ tab_id: 'child', url: 'https://comics.example/issue-1', title: 'Issue 1', opener_id: 't1' }); expect((await go('operate_browser_read')).output).toMatch(/2 \[current\] "Issue 1"/);
  });
  it('leaves at most six tabs', async () => {
    const p = pretend(() => ({ elements: [] })); const go = operator(p.chrome); for (let i = 1; i <= 8; i++) await go('operate_browser_open', { url: `https://site${i}.example/` });
    expect(p.calls.filter((c) => c.startsWith('close'))).toEqual(['close t1', 'close t2']); expect(p.tabs[0].tab_id).toBe('theirs');
  });
  it('signed in as them, what speaks for them asks first', async () => {
    const p = pretend(() => ({ elements: [el('p1:0', 'button', 'Follow'), el('p1:1', 'button', 'Gefällt mir')] })); const go = operator(p.chrome); await go('operate_browser_open', { url: 'https://social.example/' }); await go('operate_browser_read');
    for (const ref of ['p1:0', 'p1:1']) { const r = await go('operate_browser_act', { steps: [{ action: 'click', ref }] }); expect(r.status).toBe('failed'); expect(r.output).toContain('operate_browser_send'); }
    expect(p.calls.some((c) => c.startsWith('browser_click'))).toBe(false);
    for (const plain of ['Show more', 'Next page', 'Search', 'Apply', 'Books', 'Reviews (12)', 'Ablehnen']) expect(SPEAKS_FOR_THEM.test(plain), plain).toBe(false);
  });
  it('a page of their account is marked private', async () => {
    const p = pretend(() => ({ elements: [el('p1:0', 'text', 'Order 12')] })); const go = operator(p.chrome); await go('operate_browser_open', { url: 'https://shop.example/orders' });
    expect((await go('operate_browser_read')).output).toContain(THEIR_PAGE);
    for (const url of ['https://mail.google.com/mail/u/0/', 'https://www.sparkasse-ulm.de/x', 'https://shop.example/mein-konto', 'https://x.example/account?tab=1']) expect(showsThePerson(url), url).toBe(true);
    for (const url of ['https://www.google.com/search?q=comics', 'https://en.wikipedia.org/wiki/Ulm', 'https://shop.example/media/12']) expect(showsThePerson(url), url).toBe(false);
    expect(showsThePerson('https://x.example/', ['Home', 'Sign out'])).toBe(true);
  });
  it('a search engine that wants proof of a human is left for another one', async () => {
    const p = pretend((url) => (/google/.test(url) ? { url: 'https://www.google.com/sorry/index?continue=x', elements: [el('p1:0', 'text', 'Our systems have detected unusual traffic from your network')] } : { elements: [el('p1:0', 'link', 'Birbal stories')] }));
    const go = operator(p.chrome); const r = await go('operate_browser_search', { query: 'birbal comics' });
    expect(r.status, r.output).toBe('succeeded'); expect(r.output).toMatch(/google wanted proof.*duckduckgo/); expect((await go('operate_browser_read')).output).toContain('Birbal stories'); expect(p.calls).toContain('close t1');
    const none = operator(pretend(() => ({ elements: [el('p1:0', 'text', "I'm not a robot")] })).chrome); expect(await none('operate_browser_search', { query: 'x' })).toMatchObject({ status: 'failed', resultCategory: 'operator_search_blocked' });
    expect(asksForAHuman('https://en.wikipedia.org/wiki/CAPTCHA', `${'text '.repeat(2000)} I'm not a robot`)).toBe(false);
  });
  it('a model in the cloud never gets their Chrome', async () => {
    const p = pretend(() => ({ elements: [] })); const launched: string[][] = []; const go = operator(p.chrome, launched);
    const stop = new AbortController(); setTimeout(() => stop.abort(), 700); await go('operate_browser_open', { url: 'https://comics.example/' }, { correlationId: 'c2', signal: stop.signal } as never).catch(() => undefined);
    expect(p.calls).toEqual([]); if (launched.length) expect(launched[0][0]).toContain('--user-data-dir=');
  });
});

describe('whose Chrome, and whether it lets Pandesh in', () => {
  it('a test instance, a switch to off and other systems have none', () => {
    const local = path.join(dir, 'local'); fs.mkdirSync(path.join(local, 'Google', 'Chrome', 'User Data'), { recursive: true });
    expect(personChromeDir({ LOCALAPPDATA: local }, 'win32')).toBe(path.join(local, 'Google', 'Chrome', 'User Data'));
    expect(personChromeDir({ LOCALAPPDATA: local, PANDESH_OPERATOR_CHROME_PROFILE: 'D:\\x' }, 'win32')).toBeNull(); expect(personChromeDir({ LOCALAPPDATA: local, PANDESH_PERSON_CHROME_DIR: 'off' }, 'win32')).toBeNull(); expect(personChromeDir({ LOCALAPPDATA: local }, 'linux')).toBeNull();
  });
  it('without their tick in Chrome it says what to do once, and starts nothing', async () => {
    const profile = path.join(dir, 'profile'); fs.mkdirSync(profile); let started = 0; const c = new PersonChrome(profile, () => { started++; }, (w) => new Error(w), 50);
    expect(letsProgramsIn(profile)).toBe(false); expect(await c.ready()).toMatchObject({ ok: false, why: expect.stringContaining('chrome://inspect/#remote-debugging') }); expect(started).toBe(0);
  });
});

/** Chrome's question: the connection stays open until the person answers it. */
it('asks once, waits once, uses a late yes, and takes a no for an hour', async () => {
  let asked = 0; let answer: (yes: boolean) => void = () => undefined; const server = http.createServer();
  const wss = new WebSocketServer({ server, verifyClient: (_i: unknown, cb: (ok: boolean, code?: number) => void) => { asked++; answer = (yes) => cb(yes, 403); } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const profile = path.join(dir, 'asks'); fs.mkdirSync(profile); fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ devtools: { remote_debugging: { 'user-enabled': true } } }));
  const address = (id: string) => fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), `${(server.address() as AddressInfo).port}\n/devtools/browser/${id}`);
  address('a1'); const c = new PersonChrome(profile, () => { throw new Error('it runs already'); }, (w) => new Error(w), 1500);
  let from = Date.now(); expect(await c.ready()).toMatchObject({ ok: false, why: expect.stringContaining('nobody has answered') }); expect(Date.now() - from).toBeGreaterThan(1400);
  from = Date.now(); expect((await c.ready()).ok).toBe(false); expect(Date.now() - from).toBeLessThan(1000); expect(asked).toBe(1);
  answer(true); await expect.poll(async () => (await c.ready()).ok).toBe(true); expect(asked).toBe(1);
  const d = new PersonChrome(profile, () => undefined, (w) => new Error(w), 1500); const first = d.ready(); await expect.poll(() => asked).toBe(2); answer(false);
  expect(await first).toMatchObject({ ok: false, why: expect.stringContaining('the answer was no') }); expect((await d.ready()).ok).toBe(false); expect(asked).toBe(2);
  address('a2'); const after = d.ready(); await expect.poll(() => asked).toBe(3); answer(true); expect((await after).ok).toBe(true);
  for (const s of wss.clients) s.terminate(); wss.close(); server.close(); server.closeAllConnections();
});

it('a chat gets one way to work on web pages', () => {
  const both = ['web_research', 'browser_open_site', 'browser_read', 'browser_submit', 'inspect_page', 'operate_browser_open', 'operate_browser_read', 'operate_browser_act'];
  expect(oneBrowser(both)).toEqual(['web_research', 'inspect_page', 'operate_browser_open', 'operate_browser_read', 'operate_browser_act']); expect(oneBrowser(both.slice(0, 5))).toEqual(both.slice(0, 5));
});
