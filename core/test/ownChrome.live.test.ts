/**
 * Live (isolated desktop only): Pandesh's own Chrome or Edge, spoken to directly. Every kind of field, a button under a banner, a
 * page that shows a message, a frame of another site, an upload and a download. The browser runs on a new profile in the test folder.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { OwnChrome, type SeenElement } from '../runtime/ownChrome';

const ws = process.env.PANDESH_LIVE_WORKSPACE ?? '';
const exe = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((f) => fs.existsSync(f));
const live = process.env.CU_ISOLATED_DESKTOP === '1' && process.platform === 'win32' && !!ws && !!exe;

describe.skipIf(!live)("live: Pandesh's own browser without the driver", () => {
  const profile = path.join(ws, `own-chrome-${Date.now()}`); const own = new OwnChrome(() => profile, (w, ms) => new Error(`${w} ${ms}`));
  const pages: Record<string, string> = {};
  const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/report.csv' ? 'text/csv' : 'text/html; charset=utf-8'); if (q.url === '/report.csv') r.setHeader('content-disposition', 'attachment'); r.end(pages[String(q.url)] ?? 'a,b\n1,2\n'); });
  afterAll(async () => { const pid = await own.pid(); if (pid) process.kill(pid); server.close(); server.closeAllConnections(); });
  let tab = ''; let seen: SeenElement[] = []; const times: string[] = [];
  const ask = async (name: string, args: Record<string, unknown> = {}) => { const from = Date.now(); const r = await own.call(name, { target_id: 'own', tab_id: tab, ...args }); times.push(`${name} ${Date.now() - from}`); return r; };
  const look = async () => { const r = await ask('get_browser_state', { snapshot_format: 'semantic_v2' }); expect(r.isError, r.text).toBe(false); seen = r.structured.elements as SeenElement[]; return seen; };
  const ref = (role: string, name: string) => { const e = seen.find((x) => x.role === role && x.name === name); expect(e, `${role} "${name}" in ${JSON.stringify(seen.map((x) => [x.role, x.name, x.value]))}`).toBeTruthy(); return e!.ref; };
  const value = async (name: string) => (await look()).find((x) => x.name === name && x.role !== 'statictext')?.value;

  it('starts, reads a form as a person sees it, and fills every kind of field', async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); const port = (server.address() as AddressInfo).port;
    pages['/'] = `<title>Form</title><h1>Book</h1><form onsubmit="event.preventDefault();document.getElementById('out').textContent='Thank you, '+this.n.value"><label>Name <input name=n value="old"></label><label>Note <textarea></textarea></label>
      <label>Day <input type=date></label><label>Table <select><option>Inside</option><option>Garden</option></select></label><label><input type=checkbox> Newsletter</label><label>Report <input type=file></label>
      <div contenteditable role=textbox aria-label=Wish>x</div><div style="height:1500px"></div><button>Book table</button></form><p id=out></p>
      <a href="/report.csv">report.csv</a><button type=button onclick="alert('Saved for later')">Keep</button><button type=button onclick="document.title=confirm('Delete all?')">Clear</button>
      <iframe src="http://localhost:${port}/frame" width=300 height=120 style="margin-left:40px"></iframe>`;
    pages['/frame'] = '<body><div style="height:20px"></div><button onclick="this.textContent=\'Accepted\'">Accept here</button>';
    pages['/order'] = '<title>Order</title><form method=post action=/done><label>Name <input name=n></label><button>Book table</button></form><form action=/find><input name=q aria-label=Find><button>Go</button></form>'; pages['/done'] = '<title>Done</title>Arrived'; pages['/find?q=x'] = '<title>Found</title>';
    pages['/covered'] = '<title>Covered</title><button onclick="document.title=\'pressed\'">Order</button><div style="position:fixed;inset:0;background:#fff">Cookies are used here</div>';
    spawn(exe!, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', `http://127.0.0.1:${port}/`], { detached: true, stdio: 'ignore' }).unref();
    let tabs: Array<{ tab_id: string; url: string }> = [];
    for (let i = 0; i < 60 && !tabs.some((t) => t.url.includes(String(port))); i++) { await new Promise((r) => setTimeout(r, 300)); tabs = ((await own.call('get_browser_state', {})).structured.tabs ?? []) as typeof tabs; }
    tab = tabs.find((t) => t.url.includes(String(port)))!.tab_id; await look();
    console.log('[own] page', JSON.stringify(seen.map((e) => [e.ref, e.role, e.name, e.value, e.actions])));
    expect((await ask('browser_type', { ref: ref('textbox', 'Name'), text: 'Mia Berg ö', replace: true })).isError).toBe(false); expect(await value('Name')).toBe('Mia Berg ö');
    expect((await ask('browser_type', { ref: ref('textbox', 'Name'), text: '!', replace: false })).isError).toBe(false); expect(await value('Name')).toBe('Mia Berg ö!');
    await ask('browser_type', { ref: ref('textbox', 'Note'), text: 'window seat', replace: true }); expect(await value('Note')).toBe('window seat');
    await ask('browser_type', { ref: ref('textbox', 'Wish'), text: 'quiet', replace: true }); expect(await value('Wish')).toBe('quiet');
    expect(seen.some((e) => e.role === 'spinbutton')).toBe(false); const day = await ask('browser_type', { ref: ref('textbox', 'Day'), text: '14.2.2027', replace: true }); expect(day.text).toMatch(/wants the form 2027-02-14/);
    expect((await ask('browser_type', { ref: ref('textbox', 'Day'), text: '2027-02-14', replace: true })).isError).toBe(false); expect(await value('Day')).toMatch(/2027/); console.log('[own] day', await value('Day'));
    await ask('browser_type', { ref: ref('combobox', 'Table'), text: 'garden', replace: true }); expect(await value('Table')).toBe('Garden');
    const wrong = await ask('browser_type', { ref: ref('combobox', 'Table'), text: 'Roof', replace: true }); expect(wrong.text).toMatch(/the choices are: Inside, Garden/);
    await ask('browser_click', { ref: ref('checkbox', 'Newsletter') }); expect(await value('Newsletter')).toBe('on');
    const file = path.join(ws, 'q4.csv'); fs.writeFileSync(file, 'x'); const upload = seen.find((e) => e.actions?.includes('upload'))!; expect(upload.name).toMatch(/Report/);
    expect((await ask('browser_set_input_files', { ref: upload.ref, files: [file] })).isError).toBe(false); expect((await look()).find((e) => e.actions?.includes('upload'))!.value).toMatch(/q4\.csv/);
    expect((await ask('browser_type', { ref: ref('textbox', 'Name'), text: '', replace: true })).isError).toBe(false); expect(await value('Name')).toBe('');
    await ask('browser_type', { ref: ref('textbox', 'Name'), text: 'Mia', replace: true });
  }, 60_000);

  it('presses a button far below, one in a frame of another site, and answers a message', async () => {
    await look(); expect((await ask('browser_click', { ref: ref('button', 'Book table') })).text).toBe('clicked'); await look(); expect(seen.some((e) => e.name === 'Thank you, Mia')).toBe(true);
    expect((await ask('browser_click', { ref: ref('button', 'Keep') })).structured.dialog).toMatch(/Saved for later/);
    expect((await ask('browser_click', { ref: ref('button', 'Clear') })).structured.dialog).toMatch(/Delete all\?.*Cancel/);
    expect((await ask('browser_click', { ref: ref('button', 'Accept here') })).isError).toBe(false); await look(); ref('button', 'Accepted');
  }, 30_000);

  it('saves a file, says what lies over a button, and forgets what is gone', async () => {
    await look(); const got = await ask('browser_download', { ref: ref('link', 'report.csv'), destination_root: ws }); expect(got.structured.status, got.text).toBe('completed'); expect(fs.readFileSync(path.join(ws, String(got.structured.download_id)), 'utf8')).toBe('a,b\n1,2\n');
    const old = ref('button', 'Keep'); const base = String((await ask('get_browser_state')).structured.url);
    expect((await ask('browser_navigate', { url: `${base}covered` })).isError).toBe(false);
    expect((await ask('browser_click', { ref: old })).text).toMatch(/browser_ref_stale/);
    await look(); const over = await ask('browser_click', { ref: ref('button', 'Order') }); expect(over.isError).toBe(true); expect(over.text).toMatch(/Cookies are used here/);
    await ask('browser_navigate', { url: `${base}order` }); await look();
    await ask('browser_type', { ref: ref('textbox', 'Name'), text: 'Mia', replace: true }); await ask('browser_type', { ref: ref('textbox', 'Find'), text: 'x', replace: true });
    const press = async (name: string, routine: boolean) => { const r = await ask('browser_click', { ref: ref('button', name), ...(routine ? { routine } : {}) }); await new Promise((x) => setTimeout(x, 400)); return [r.isError, (await ask('get_browser_state')).structured.title]; };
    expect(await press('Book table', true)).toEqual([true, 'Order']); expect(await press('Go', true)).toEqual([false, 'Found']);
    await ask('browser_navigate', { url: `${base}order` }); await look(); await ask('browser_type', { ref: ref('textbox', 'Name'), text: 'Mia', replace: true }); expect(await press('Book table', false)).toEqual([false, 'Done']);
    console.log('[own] ms', times.join(', '));
  }, 40_000);
});
