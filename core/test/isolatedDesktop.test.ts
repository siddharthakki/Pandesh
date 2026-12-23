/**
 * The isolated test desktop (scripts/isolated-desktop): what the sandbox may reach, which model calls the relay passes on, and
 * what counts as a pass. No sandbox starts here; the relay is tested end to end against a small server on 127.0.0.1.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkResults, fillWorkspace, oldRuns, parseTask, relayDecision, runName, sandboxConfig } from '../../scripts/isolated-desktop/lib.mjs';
import { startRelay } from '../../scripts/isolated-desktop/relay-host.mjs';
import { startGuestRelay } from '../../scripts/isolated-desktop/relay-guest.mjs';

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-desktop-')); cleanup.push(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

describe('the sandbox settings', () => {
  const xml = sandboxConfig({ kit: 'D:\\x\\kit', input: 'D:\\x\\a & b\\in', output: 'D:\\x\\out', command: 'C:\\pandesh\\kit\\logon.cmd 60' });
  it('switches off network, graphics card, clipboard, printer, microphone and camera', () => {
    for (const k of ['VGpu', 'Networking', 'ClipboardRedirection', 'PrinterRedirection', 'AudioInput', 'VideoInput']) expect(xml).toContain(`<${k}>Disable</${k}>`);
  });
  it('lets the sandbox write to one folder only, and escapes names', () => {
    expect(xml.match(/<ReadOnly>false<\/ReadOnly>/g)).toHaveLength(1);
    expect(xml).toMatch(/<HostFolder>D:\\x\\out<\/HostFolder><SandboxFolder>C:\\pandesh\\out<\/SandboxFolder><ReadOnly>false/);
    expect(xml).toContain('a &amp; b');
  });
  it('refuses a relative folder', () => {
    expect(() => sandboxConfig({ kit: 'kit', input: 'D:\\i', output: 'D:\\o', command: 'x' })).toThrow(/full Windows path/);
  });
});

describe('which model calls the relay passes on', () => {
  const ask = (o: Record<string, unknown>) => relayDecision({ id: 'abcdefgh1234', target: 'ollama', method: 'POST', path: '/api/chat', body: '{"model":"m1"}', ...o }, { models: ['m1'] });
  it('the run\'s own model, on the listed paths', () => {
    expect(ask({})).toEqual({ ok: true, url: 'http://127.0.0.1:11434/api/chat' });
    expect(ask({ method: 'GET', path: '/api/version', body: '' })).toMatchObject({ ok: true });
  });
  it.each([
    ['another model', { body: '{"model":"m2"}' }], ['no model', { body: '{}' }], ['not JSON', { body: 'x' }],
    ['a download', { path: '/api/pull' }], ['a deletion', { method: 'DELETE', path: '/api/delete' }], ['a new model', { path: '/api/create' }],
    ['a path that climbs', { path: '/api/chat/../pull' }], ['a query', { path: '/api/chat?x=1' }], ['another host in the path', { path: '@example.com/api/chat' }],
    ['an unknown server', { target: 'http://example.com' }], ['an inherited name', { target: 'constructor' }], ['an id that is a path', { id: '..\\..\\x12345' }],
  ])('refuses %s', (_what, change) => { expect(ask(change).ok).toBe(false); });
});

describe('the relay, both ends', () => {
  async function pair(models: string[]) {
    const dir = tempDir();
    const seen: string[] = []; let hungUp = 0;
    const server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        seen.push(`${req.method} ${req.url}`);
        res.on('close', () => { if (!res.writableEnded) hungUp += 1; });
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const { count = 1, everyMs = 0 } = JSON.parse(body);
        for (let i = 0; i < count && !res.destroyed; i++) { res.write(`{"n":${i},"t":"ä"}\n`); if (everyMs) await new Promise((r) => setTimeout(r, everyMs)); }
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }));
    const requests = path.join(dir, 'out'); const answers = path.join(dir, 'in');
    const relay = startRelay({ requests, answers, models, routes: { ollama: { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, routes: ['POST /api/chat'] } } });
    cleanup.push(() => relay.stop());
    const guest = await startGuestRelay({ requests, answers });
    cleanup.push(() => guest.close());
    return { url: `${guest.url}/api/chat`, relay, requests, seen, hungUp: () => hungUp };
  }
  const post = (url: string, body: unknown, signal?: AbortSignal) => fetch(url, { method: 'POST', body: JSON.stringify(body), signal });

  it('passes the answer on while it is still being written, unchanged', async () => {
    const p = await pair(['m1']);
    const res = await post(p.url, { model: 'm1', count: 10, everyMs: 30 });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    const pieces: string[] = [];
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) pieces.push(Buffer.from(c).toString('utf8'));
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.join('')).toBe(Array.from({ length: 10 }, (_, i) => `{"n":${i},"t":"ä"}\n`).join(''));
  });
  it('keeps answers to calls made at the same time apart', async () => {
    const p = await pair(['m1']);
    const texts = await Promise.all([3, 5, 7].map(async (count) => (await post(p.url, { model: 'm1', count, everyMs: 5 })).text()));
    expect(texts.map((t) => t.trim().split('\n').length)).toEqual([3, 5, 7]);
  });
  it('another model never reaches the model server', async () => {
    const p = await pair(['m1']);
    const res = await post(p.url, { model: 'm2' });
    expect(res.status).toBe(403);
    expect(p.seen).toEqual([]);
    expect(p.relay.counts).toMatchObject({ refused: 1, passed: 0 });
  });
  it('a caller that hangs up stops the model\'s answer', async () => {
    const p = await pair(['m1']);
    const stop = new AbortController();
    const res = await post(p.url, { model: 'm1', count: 1000, everyMs: 10 }, stop.signal);
    expect(res.status).toBe(200);
    stop.abort();
    await res.text().catch(() => undefined);
    for (let i = 0; i < 100 && p.hungUp() === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(p.hungUp()).toBe(1);
    expect(p.relay.counts.cancelled).toBe(1);
  });
  it('does not read a request that is still being written, or a folder in its place', async () => {
    const p = await pair(['m1']);
    fs.writeFileSync(path.join(p.requests, 'abcdefgh1234.json.part'), '{"half');
    fs.mkdirSync(path.join(p.requests, 'zzzzzzzz1234.json'));
    await new Promise((r) => setTimeout(r, 150));
    expect(p.relay.counts).toMatchObject({ refused: 1, failed: 0, passed: 0 });
    expect(fs.existsSync(path.join(p.requests, 'abcdefgh1234.json.part'))).toBe(true);
  });
});

describe('task files', () => {
  const task = (o: Record<string, unknown>) => JSON.stringify({ name: 'a-task', kind: 'scripted', request: 'do it', script: [{ text: 'done' }], check: [{ file: 'a.txt', equals: 'x' }], ...o });
  it('every task file in the repository is valid', () => {
    const dir = path.join(__dirname, '..', '..', 'scripts', 'isolated-desktop', 'tasks');
    const files = fs.readdirSync(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(parseTask(fs.readFileSync(path.join(dir, f), 'utf8')).name).toBe(f.replace('.json', ''));
  });
  it('a task without a check on the real result is refused', () => { expect(() => parseTask(task({ check: [] }))).toThrow(/"check"/); });
  it.each(['..\\x.txt', 'C:\\x.txt', '\\\\server\\x', 'a/../../x', ''])('a check outside the task folder is refused: %s', (file) => { expect(() => parseTask(task({ check: [{ file, exists: true }] }))).toThrow(/inside the task's folder/); });
  it.each([5, 99999, 'long'])('a time limit of %s is refused', (timeLimitS) => { expect(() => parseTask(task({ timeLimitS }))).toThrow(/timeLimitS/); });
  it('names the task folder wherever a script says {{workspace}}', () => {
    expect(fillWorkspace([{ tool: { args: { text: '{{workspace}}\\a.txt' } } }], 'C:\\$&w')).toEqual([{ tool: { args: { text: 'C:\\$&w\\a.txt' } } }]);
  });
});

describe('the result is looked at, not believed', () => {
  it('compares files, one kind of line end, and says what it found', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'a.txt'), '\uFEFFone\r\ntwo');
    expect(checkResults([{ file: 'a.txt', equals: 'one\ntwo' }, { file: 'a.txt', contains: 'three' }, { file: 'b.txt', equals: '' }, { file: 'b.txt', exists: false }], dir)).toEqual([
      { file: 'a.txt', ok: true, found: 'one\r\ntwo'.replace('\r\n', '\n') }, { file: 'a.txt', ok: false, found: 'one\ntwo' },
      { file: 'b.txt', ok: false, found: 'missing' }, { file: 'b.txt', ok: true, found: 'missing' },
    ]);
  });
});

describe('old run folders', () => {
  it('keeps the newest and never names a folder this tool did not make', () => {
    const mine = [1, 2, 3].map((d) => runName('t', new Date(2026, 11, d, 1, 2, 3)));
    expect(mine[0]).toBe('20261201-010203-t');
    expect(oldRuns([...mine, 'keep-me', '..', 'notes.txt'], 1)).toEqual([mine[1], mine[0]]);
  });
});
