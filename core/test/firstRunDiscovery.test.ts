/** First-run detection: engines on other ports, llama-swap told apart, creative tools. Fakes only: no process list, no real engines. */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { probeSetupReadiness, type ProbeDeps } from '../runtime/setup/firstRunProbe';
import { engineListeners, queryEngineListeners, MAX_DISCOVERED, type Listener } from '../runtime/setup/engineDiscovery';
import { hasComfyInstall, scanCreativeTools } from '../runtime/setup/creativeTools';
import { connectEngine } from '../runtime/setup/connectEngine';
import { readEngineConfig, setActiveEngineConfig, type EngineConfigEntry } from '../runtime/inference/engineRegistry';

const builtin: EngineConfigEntry[] = [
  { id: 'ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', label: 'Ollama', source: 'builtin' },
  { id: 'llama-swap', kind: 'llama-swap', baseUrl: 'http://127.0.0.1:18090', label: 'llama-swap', source: 'builtin' },
];
function fakeFetch(routes: Record<string, unknown>, seen: string[] = []): typeof fetch {
  return (async (url: string) => {
    seen.push(String(url));
    if (String(url) in routes) return { ok: true, status: 200, json: async () => routes[String(url)] } as Response;
    throw new Error('ECONNREFUSED');
  }) as unknown as typeof fetch;
}
const swap = (port: number) => ({ [`http://127.0.0.1:${port}/v1/models`]: { data: [{ id: 'q' }] }, [`http://127.0.0.1:${port}/running`]: { running: [] } });
const listen = (name: string, port: number, over: Partial<Listener> = {}): Listener => ({ name, port, address: '127.0.0.1', ...over });
const probe = (over: Partial<ProbeDeps>) => probeSetupReadiness({}, {
  fetch: fakeFetch({}), gpu: async () => null, displayAdapters: async () => [], disk: async () => 1e12,
  modelChoices: async () => ({ at: '', auto: { selectable: false }, engines: [], choices: [], problems: [] }), registryEntries: () => builtin,
  driverFound: () => true, platform: 'win32', timeoutMs: 200, listeners: async () => [], ...over });
const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-disc-')); dirs.push(d); return d; };
afterEach(() => { setActiveEngineConfig({ entries: [], problems: [] }, []); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('which listening ports are worth asking', () => {
  it('known engine programs on this PC only; workers of another engine and unknown programs are ignored', () => {
    expect(engineListeners([
      listen('llama-swap.exe', 9999), listen('llama-swap.exe', 9999, { address: '::' }), listen('LM Studio.exe', 4000, { address: '::1' }), listen('koboldcpp_cuda12.exe', 5001, { address: '0.0.0.0' }),
      listen('llama-server.exe', 5800, { parent: 'llama-swap.exe' }), listen('llama-server.exe', 5801, { parent: 'ollama.exe' }),
      listen('chrome.exe', 8081), listen('not-ollama.exe', 8082), listen('llama-server.exe', 7000, { address: '192.168.1.4' }),
    ]).map((e) => `${e.id} ${e.baseUrl}`)).toEqual(['lm-studio-4000 http://[::1]:4000', 'koboldcpp-5001 http://127.0.0.1:5001', 'llama-swap-9999 http://127.0.0.1:9999']);
    expect(engineListeners(Array.from({ length: 40 }, (_, i) => listen('jan.exe', 2000 + i)))).toHaveLength(MAX_DISCOVERED);
  });
  it('reads one row or many from the script, and nothing from a failure', async () => {
    const run = (output: string, exitCode = 0) => (async () => ({ succeeded: exitCode === 0, exitCode, output })) as never;
    expect(await queryEngineListeners(10, run('{"port":1,"address":"::","name":"jan.exe"}'))).toHaveLength(1);
    expect(await queryEngineListeners(10, run('[{"port":1,"address":"::","name":"jan.exe"},{}]'))).toHaveLength(1);
    expect(await queryEngineListeners(10, run('garbage'))).toEqual([]);
    expect(await queryEngineListeners(10, run('[]', 1))).toEqual([]);
  });
});

describe('the probe with discovery', () => {
  const live = (r: Awaited<ReturnType<typeof probe>>) => r.engines.filter((e) => e.reachable);
  it('finds llama-swap on another port and calls it llama-swap', async () => {
    const r = await probe({ fetch: fakeFetch(swap(9111)), listeners: async () => [listen('llama-swap.exe', 9111)] });
    expect(live(r)).toEqual([expect.objectContaining({ id: 'llama-swap-9111', label: 'llama-swap', kind: 'llama-swap', registered: false, models: ['q'] })]);
  });
  it('llama-swap on 8080 is not called llama.cpp, even when the process list says nothing', async () => {
    const r = await probe({ fetch: fakeFetch(swap(8080)) });
    expect(live(r)).toEqual([expect.objectContaining({ id: 'llama-swap-8080', label: 'llama-swap', kind: 'llama-swap' })]);
    const cpp = await probe({ fetch: fakeFetch({ 'http://127.0.0.1:8080/v1/models': { data: [] } }) });
    expect(live(cpp)[0]).toMatchObject({ id: 'llama-cpp', kind: 'openai' });
  });
  it('the built-in address and a discovered one never appear twice', async () => {
    const seen: string[] = [];
    const r = await probe({ fetch: fakeFetch(swap(18090), seen), listeners: async () => [listen('llama-swap.exe', 18090)] });
    expect(r.engines.filter((e) => e.baseUrl.endsWith(':18090'))).toEqual([expect.objectContaining({ id: 'llama-swap', registered: true })]);
    expect(seen.filter((u) => u === 'http://127.0.0.1:18090/v1/models')).toHaveLength(1);
  });
  it('a process name alone is never found: no HTTP answer, no entry', async () => {
    const seen: string[] = [];
    const r = await probe({ fetch: fakeFetch({}, seen), listeners: async () => [listen('llama-server.exe', 7777), listen('evil.exe', 7778)] });
    expect(r.engines.some((e) => /:777[78]$/.test(e.baseUrl))).toBe(false);
    expect(seen.some((u) => u.includes(':7778'))).toBe(false);
  });
  it('carries the creative tools, and hides "installed" for a program that is already answering', async () => {
    const scan = { tools: [{ id: 'comfyui', label: 'ComfyUI', state: 'running' as const }], installedEngines: [{ id: 'lm-studio', label: 'LM Studio' }] };
    expect(await probe({ creative: async () => scan })).toMatchObject({ tools: scan.tools, installedEngines: scan.installedEngines });
    expect((await probe({ creative: async () => scan, fetch: fakeFetch({ 'http://127.0.0.1:1234/v1/models': { data: [] } }) })).installedEngines).toEqual([]);
  });
});

describe('connecting a discovered llama-swap', () => {
  it('writes it once as a llama-swap on its own name, next to the built-in one', () => {
    const dir = tmp();
    const input = { id: 'llama-swap-9111', baseUrl: 'http://127.0.0.1:9111', label: 'llama-swap', kind: 'llama-swap' };
    expect(connectEngine(dir, input)).toMatchObject({ connected: true, changed: true });
    expect(connectEngine(dir, input)).toMatchObject({ connected: true, changed: false });
    expect(connectEngine(dir, { ...input, id: 'other-name', baseUrl: 'http://localhost:9111' })).toMatchObject({ connected: true, changed: false });
    const config = readEngineConfig({ dataDir: dir, env: {} });
    expect(config.problems).toEqual([]);
    expect(config.entries.filter((e) => e.kind === 'llama-swap').map((e) => `${e.id} ${e.baseUrl}`)).toEqual(['llama-swap http://127.0.0.1:18090', 'llama-swap-9111 http://127.0.0.1:9111']);
    expect(connectEngine(dir, { ...input, id: 'llama-swap' })).toMatchObject({ connected: false });
    expect(connectEngine(dir, { ...input, baseUrl: 'http://192.168.0.2:9111' })).toMatchObject({ connected: false });
  });
});

describe('creative tools', () => {
  const none = { env: {}, pathDirs: [], exists: () => false, readdir: () => [], registry: async () => ({ appPaths: {}, uninstall: [] }) };
  const nothing = { detect: none, fetch: fakeFetch({}), roots: ['R:\\'], exists: async () => false, readdir: async () => [] as string[] };
  const files = (...list: string[]) => ({ exists: async (p: string) => list.includes(p), readdir: async (p: string) => (p === 'R:\\ComfyUI-Installs' ? ['one'] : []) });
  it('absent: nothing is listed', async () => { expect(await scanCreativeTools(nothing)).toEqual({ tools: [], installedEngines: [] }); });
  it('a running ComfyUI is found by asking it, and nothing is started', async () => {
    const seen: string[] = [];
    expect((await scanCreativeTools({ ...nothing, fetch: fakeFetch({ 'http://127.0.0.1:8188/system_stats': { system: { os: 'nt' } } }, seen) })).tools).toEqual([{ id: 'comfyui', label: 'ComfyUI', state: 'running' }]);
    expect(seen).toEqual(['http://127.0.0.1:8188/system_stats']);
    expect((await scanCreativeTools({ ...nothing, fetch: fakeFetch({ 'http://127.0.0.1:8188/system_stats': { other: 1 } }) })).tools).toEqual([]);
  });
  it('a checkout, a portable build and a folder of installs count; an empty user folder does not', async () => {
    for (const hit of ['R:\\ComfyUI', 'R:\\ComfyUI_windows_portable\\ComfyUI', 'R:\\ComfyUI-Installs\\one\\ComfyUI']) {
      expect(await hasComfyInstall({ roots: ['R:\\'], ...files(`${hit}\\main.py`, `${hit}\\comfy`) })).toBe(true);
    }
    expect(await hasComfyInstall({ roots: ['R:\\'], ...files('R:\\ComfyUI\\models') })).toBe(false);
    expect((await scanCreativeTools({ ...nothing, ...files('R:\\ComfyUI\\main.py', 'R:\\ComfyUI\\comfy') })).tools).toEqual([{ id: 'comfyui', label: 'ComfyUI', state: 'installed' }]);
  });
  it('Blender and LM Studio are reported from their install folders', async () => {
    const lm = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs\\LM Studio', 'LM Studio.exe');
    const scan = await scanCreativeTools({ ...nothing, detect: { ...none, pathDirs: ['B:\\b'], exists: (p: string) => p === 'B:\\b\\blender.exe' || p === path.win32.join(lm) } });
    expect(scan.tools.map((t) => t.id)).toEqual(['blender']);
    expect(scan.installedEngines).toEqual([{ id: 'lm-studio', label: 'LM Studio' }]);
  });
});
