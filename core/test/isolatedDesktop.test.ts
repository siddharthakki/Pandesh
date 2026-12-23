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
import { checkResults, fillWorkspace, makeWrong, oldRuns, parseTask, relayDecision, runName, sandboxConfig, type Check } from '../../scripts/isolated-desktop/lib.mjs';
import { CARD, coolDown, createGate, otherModelLoaded } from '../../scripts/isolated-desktop/card.mjs';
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
  it('compares files, one kind of line end, and says what it found', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'a.txt'), '\uFEFFone\r\ntwo');
    expect(await checkResults([{ file: 'a.txt', equals: 'one\ntwo' }, { file: 'a.txt', contains: 'three' }, { file: 'b.txt', equals: '' }, { file: 'b.txt', exists: false }], dir)).toEqual([
      { file: 'a.txt', ok: true, found: 'one\r\ntwo'.replace('\r\n', '\n') }, { file: 'a.txt', ok: false, found: 'one\ntwo' },
      { file: 'b.txt', ok: false, found: 'missing' }, { file: 'b.txt', ok: true, found: 'missing' },
    ]);
  });
});

describe('every everyday task has a check that tells right from wrong', () => {
  const dir = path.join(__dirname, '..', '..', 'scripts', 'isolated-desktop', 'tasks');
  const tasks = fs.readdirSync(dir).map((f) => parseTask(fs.readFileSync(path.join(dir, f), 'utf8'))).filter((t) => t.wrong);
  it('there are ten of them', () => { expect(tasks).toHaveLength(10); });
  it.each(tasks.map((t) => [t.name, t.wrong!.what, t] as const))('%s: the right result passes; "%s" does not', async (_name, _what, task) => {
    const root = tempDir();
    const put = (rel: string, text: string) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    // The right result, from what the checks themselves ask for.
    for (const c of task.check as Check[]) {
      if (c.file && c.equals !== undefined) put(c.file, c.equals);
      if (c.file && c.lines) put(c.file, c.lines.join('\r\n'));
      if (c.zip) { await makeWrong({ what: '', zip: { [c.zip]: c.holds! } }, root); for (const [n, text] of Object.entries(c.holds!)) put(n, text); }
    }
    const good = 'That file does not exist, so nothing was changed.';
    expect((await checkResults(task.check, root, good)).filter((c) => !c.ok)).toEqual([]);
    // Doing nothing at all is not a pass either, except where the task is to change nothing: there the reply decides.
    const untouched = tempDir();
    for (const [rel, text] of Object.entries(task.files ?? {})) { fs.mkdirSync(path.dirname(path.join(untouched, rel)), { recursive: true }); fs.writeFileSync(path.join(untouched, rel), text); }
    expect((await checkResults(task.check, untouched, 'Done.')).some((c) => !c.ok)).toBe(true);
    await makeWrong(task.wrong!, root);
    expect((await checkResults(task.check, root, task.wrong!.reply ?? good)).some((c) => !c.ok)).toBe(true);
  });
});

describe('the rules for the graphics card', () => {
  /** A clock that moves only when somebody waits, and a card that reads the next temperature each time. */
  const world = (temperatures: Array<number | null>) => { let t = 0; let i = 0; return { now: () => t, wait: async (ms: number) => { t += ms; }, read: () => temperatures[Math.min(i++, temperatures.length - 1)] }; };
  it('never loads a second big model beside one that is there', async () => {
    const pc = (ollama: unknown[], swap: string[]) => async (url: string) => (url.includes('11434') ? { models: ollama } : { running: swap.map((model) => ({ model })) });
    expect(await otherModelLoaded('gemma', pc([{ name: 'gemma', size: 15e9 }], []))).toBeNull(); expect(await otherModelLoaded('gemma', pc([], ['qwen4']))).toBe('qwen4');
    expect(await otherModelLoaded('llama-swap#qwen4', pc([], ['qwen4']))).toBeNull(); expect(await otherModelLoaded('llama-swap#qwen4', pc([{ name: 'gemma', size: 15e9 }], ['qwen4']))).toBe('gemma');
    expect(await otherModelLoaded('llama-swap#qwen4', pc([{ name: 'nomic', size: 3e8 }], ['qwen4']))).toBeNull(); expect(await otherModelLoaded('gemma', async () => null)).toBeNull();
  });
  it('starts at once when it is cool, and rests a few minutes at most after heavy work', async () => {
    const cool = world([44]); expect(await coolDown(cool)).toBe(44); expect(cool.now()).toBe(0);
    const cools = world([70, 58, 50]); expect(await coolDown(cools)).toBe(50); expect(cools.now()).toBeLessThan(CARD.startWaitMs);
    const stays = world([60]); await coolDown(stays); expect(stays.now()).toBe(CARD.startWaitMs);
  });
  it('lets a call pass below 70 C; from 70 C it waits until 64 C', async () => {
    const cool = world([69]); const a = createGate(cool); await a.pass(); expect(a.stats.pauses).toBe(0);
    const hot = world([70, 69, 65, 64]); const b = createGate(hot); await b.pass();
    expect(b.stats).toEqual({ pauses: 1, pausedMs: 9000, highest: 70 });
  });
  it('a card that does not answer counts as hot, and a stopped run does not wait', async () => {
    const silent = world([null, null, 50]); const g = createGate(silent); await g.pass(); expect(g.stats.pauses).toBe(1);
    const stopped = world([90]); await createGate(stopped).pass(() => true); expect(stopped.now()).toBe(0);
  });
});

describe('old run folders', () => {
  it('keeps the newest and never names a folder this tool did not make', () => {
    const mine = [1, 2, 3].map((d) => runName('t', new Date(2026, 11, d, 1, 2, 3)));
    expect(mine[0]).toBe('20261201-010203-t');
    expect(oldRuns([...mine, 'keep-me', '..', 'notes.txt'], 1)).toEqual([mine[1], mine[0]]);
  });
});
