/** First-run phase 2: connect an engine, disk check, starter catalog, download, all with fakes. */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { connectEngine } from '../runtime/setup/connectEngine';
import { checkDiskForDownload, requiredWithMargin } from '../runtime/setup/diskCheck';
import { pickStarterModels } from '../runtime/setup/starterCatalog';
import { StarterDownload } from '../runtime/setup/starterDownload';
import { setActiveEngineConfig } from '../runtime/inference/engineRegistry';

const GB = 1024 ** 3;
const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-setup2-')); dirs.push(d); return d; };
afterEach(() => { setActiveEngineConfig({ entries: [], problems: [] }, []); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('connect an engine', () => {
  it('writes engines.json once; connecting twice changes nothing the second time', () => {
    const dir = tmp();
    const a = connectEngine(dir, { id: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1', label: 'LM Studio' });
    expect(a).toMatchObject({ connected: true, changed: true });
    const file = path.join(dir, 'engines.json');
    const first = fs.readFileSync(file, 'utf8');
    const mtime = fs.statSync(file).mtimeMs;
    const b = connectEngine(dir, { id: 'lm-studio', baseUrl: 'http://127.0.0.1:1234', label: 'LM Studio' });
    expect(b).toMatchObject({ connected: true, changed: false });
    expect(fs.readFileSync(file, 'utf8')).toBe(first);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
    expect(JSON.parse(first).engines).toEqual([{ id: 'lm-studio', kind: 'openai', baseUrl: 'http://127.0.0.1:1234', label: 'LM Studio' }]);
  });
  it('keeps other engines already in the file', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'engines.json'), JSON.stringify({ engines: [{ id: 'localai', kind: 'openai', baseUrl: 'http://127.0.0.1:18082' }] }));
    connectEngine(dir, { id: 'jan', baseUrl: 'http://127.0.0.1:1337' });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'engines.json'), 'utf8')).engines.map((e: { id: string }) => e.id)).toEqual(['localai', 'jan']);
  });
  it('rejects a non-loopback URL, a reserved id and a damaged file without writing', () => {
    const dir = tmp();
    expect(connectEngine(dir, { id: 'evil', baseUrl: 'http://192.168.1.5:1234' })).toMatchObject({ connected: false });
    expect(connectEngine(dir, { id: 'evil', baseUrl: 'https://example.com' })).toMatchObject({ connected: false });
    expect(connectEngine(dir, { id: 'ollama', baseUrl: 'http://127.0.0.1:1' })).toMatchObject({ connected: false });
    expect(connectEngine(dir, { id: 'Bad Id!', baseUrl: 'http://127.0.0.1:1' })).toMatchObject({ connected: false });
    expect(fs.existsSync(path.join(dir, 'engines.json'))).toBe(false);
    fs.writeFileSync(path.join(dir, 'engines.json'), '{not json');
    expect(connectEngine(dir, { id: 'jan', baseUrl: 'http://127.0.0.1:1337' })).toMatchObject({ connected: false });
    expect(fs.readFileSync(path.join(dir, 'engines.json'), 'utf8')).toBe('{not json');
  });
});

describe('disk check', () => {
  it('margin is 10% or 2 GB, whichever is larger', () => {
    expect(requiredWithMargin(5 * GB)).toBe(7 * GB);
    expect(requiredWithMargin(40 * GB)).toBe(44 * GB);
  });
  it('boundaries: exactly enough passes, one byte short fails with a reason, unreadable never passes', () => {
    expect(checkDiskForDownload(7 * GB, 5 * GB).ok).toBe(true);
    const short = checkDiskForDownload(7 * GB - 1, 5 * GB);
    expect(short.ok).toBe(false); expect(short.reason).toMatch(/needs 7\.0 GB free/);
    expect(checkDiskForDownload(null, GB).ok).toBe(false);
    expect(checkDiskForDownload(0, GB).reason).toMatch(/could not read/);
  });
});

describe('starter catalog tiers', () => {
  it('CPU-only gets only processor-friendly models that fit its RAM', () => {
    expect(pickStarterModels({ vramMb: null, ramTotalMb: 8192, cpuOnly: true }).map((m) => m.name)).toEqual(['llama3.2:3b', 'qwen3:1.7b']);
    expect(pickStarterModels({ vramMb: null, ramTotalMb: 4096, cpuOnly: true }).map((m) => m.name)).toEqual(['qwen3:1.7b']);
    expect(pickStarterModels({ vramMb: null, ramTotalMb: 2048, cpuOnly: true })).toEqual([]);
  });
  it('8 GB and 24 GB graphics cards get the largest models they hold', () => {
    expect(pickStarterModels({ vramMb: 8192, ramTotalMb: 16384, cpuOnly: false }).map((m) => m.name)).toEqual(['qwen3:8b', 'qwen3:4b']);
    expect(pickStarterModels({ vramMb: 24576, ramTotalMb: 32768, cpuOnly: false }).map((m) => m.name)).toEqual(['qwen3:30b', 'qwen3:14b', 'qwen3:8b']);
  });
});

function ndjson(lines: object[], opts: { hangAfter?: boolean; signal?: AbortSignal } = {}): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const l of lines) c.enqueue(enc.encode(`${JSON.stringify(l)}\n`));
      if (opts.hangAfter) opts.signal?.addEventListener('abort', () => { try { c.error(new Error('aborted')); } catch { /* closed */ } });
      else c.close();
    },
  });
  return { ok: true, status: 200, body } as unknown as Response;
}

describe('starter download', () => {
  it('nothing downloads without the click, for a non-catalog model, or when the disk is short', async () => {
    let calls = 0;
    const fetchFn = (async () => { calls += 1; return ndjson([]); }) as unknown as typeof fetch;
    const d = new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => 100 * GB });
    expect(d.start({ model: 'qwen3:4b', approved: false }).started).toBe(false);
    expect(d.start({ model: 'some/other:70b', approved: true }).started).toBe(false);
    const poor = new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => 3 * GB });
    const r = poor.start({ model: 'qwen3:8b', approved: true });
    expect(r).toMatchObject({ started: false, reason: expect.stringMatching(/free/) });
    expect(poor.get().state).toBe('failed');
    expect(new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => null }).start({ model: 'qwen3:4b', approved: true }).started).toBe(false);
    expect(calls).toBe(0);
  });

  it('runs with progress, finishes, and survives as "interrupted" after a restart', async () => {
    const dir = tmp();
    const fetchFn = (async () => ndjson([{ digest: 'a', total: 100, completed: 50 }, { digest: 'a', total: 100, completed: 100 }, { status: 'success' }])) as unknown as typeof fetch;
    const d = new StarterDownload(dir, { fetch: fetchFn, freeDiskBytes: () => 100 * GB });
    expect(d.start({ model: 'qwen3:4b', approved: true }).started).toBe(true);
    await d.idle();
    expect(d.get()).toMatchObject({ state: 'done', percent: 100 });
    // a record left "running" by a Core that went away
    fs.writeFileSync(path.join(dir, 'setup-download.json'), JSON.stringify({ ...d.get(), state: 'running' }));
    expect(new StarterDownload(dir).get().state).toBe('interrupted');
  });

  it('cancel stops a running pull, and continuing starts the same pull again', async () => {
    let signal: AbortSignal | undefined;
    const fetchFn = (async (_u: string, init: RequestInit) => { signal = init.signal as AbortSignal; return ndjson([{ digest: 'a', total: 100, completed: 10 }], { hangAfter: true, signal }); }) as unknown as typeof fetch;
    const d = new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => 100 * GB });
    d.start({ model: 'qwen3:4b', approved: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(d.get().state).toBe('running');
    expect(d.cancel().state).toBe('cancelled');
    await d.idle();
    expect(signal?.aborted).toBe(true);
    expect(d.get().state).toBe('cancelled');
    expect(d.start({ model: 'qwen3:4b', approved: true }).started).toBe(true);
    d.cancel(); await d.idle();
  });

  it('stops when the engine reports real layer sizes that do not fit', async () => {
    const fetchFn = (async () => ndjson([{ digest: 'a', total: 9 * GB, completed: 0 }])) as unknown as typeof fetch;
    const d = new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => 6 * GB });
    d.start({ model: 'qwen3:1.7b', approved: true });
    await d.idle();
    expect(d.get()).toMatchObject({ state: 'failed', message: expect.stringMatching(/does not fit/) });
  });

  it('an engine error is shown, not swallowed', async () => {
    const fetchFn = (async () => ndjson([{ error: 'pull model manifest: file does not exist' }])) as unknown as typeof fetch;
    const d = new StarterDownload(null, { fetch: fetchFn, freeDiskBytes: () => 100 * GB });
    d.start({ model: 'qwen3:4b', approved: true });
    await d.idle();
    expect(d.get()).toMatchObject({ state: 'failed', message: expect.stringMatching(/file does not exist/) });
  });
});
