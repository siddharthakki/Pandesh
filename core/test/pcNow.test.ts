import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appList, appNamedForWork, forgetAppList, type AppList } from '../runtime/appNames';
import { collectPcNow, freshness, renderPcNow } from '../runtime/pcNow';
import { createCapabilityInventoryAdapter } from '../runtime/capabilityInventory';
import { listModelChoices } from '../runtime/modelChoices';
import { groupsForText } from '../runtime/chatToolSelection';
import { selectCapabilitiesForIntent } from '../runtime/piCapabilityBridge';

const T = Date.parse('2026-12-22T12:00:00Z');
const list = (readAt = T): AppList => ({ readAt, entries: ['Audacity', 'Google Chrome', 'Comfy Desktop', 'News', 'Uninstall Audacity', 'Windows PowerShell'].map((name) => ({ name, ref: `C:\\Users\\someone\\${name}.lnk`, kind: 'shortcut' as const })) });
beforeEach(() => forgetAppList());

/** The picker's list, built by its real code from fake engines: Ollama holds nothing, the everyday model runs on llama-swap. */
const models = (engine: Record<string, unknown> | undefined) => () => listModelChoices({
  snapshot: async () => ({ at: '', available: true, gpu: null, selected: null, selectedKind: 'unknown', models: [{ name: 'gemma:1', loaded: false }] }) as never,
  engineIds: () => ['ollama', 'llama-swap'], engine: () => engine as never, problems: () => [],
  labels: () => ({ ollama: { label: 'Ollama', kind: 'ollama', baseUrl: 'http://secret-host:1' }, 'llama-swap': { label: 'llama-swap', kind: 'openai', baseUrl: 'http://secret-host:2' } }),
});
const swap = (resident: () => Promise<unknown>) => ({ listModels: async () => ['strata-qwen', 'other'], resident });

describe('what this PC offers right now', () => {
  const collect = (over = {}) => collectPcNow({
    now: () => T, apps: async () => list(T - 40 * 60_000),
    runScript: async () => ({ succeeded: true, exitCode: 0, output: '["Audacity","Google Chrome"]' }),
    models: models(swap(async () => [{ model: 'strata-qwen' }])),
    toolHealth: () => ({ total: 12, health: { browser: { state: 'available' }, n8n: { state: 'unavailable', reason: 'n8n is not running' } } }), ...over,
  });

  it('joins the facts, each with its age; an old one says so', async () => {
    const text = renderPcNow(await collect(), T);
    expect(text).toContain('Apps with an open window (read just now): Audacity, Google Chrome');
    expect(text).toContain('Installed apps (read 40 min ago, may be out of date): 4: Audacity, Comfy Desktop, Google Chrome, News');
    expect(text).toContain('Ollama: loaded: none, available: gemma:1; llama-swap: loaded: strata-qwen, available: strata-qwen, other');
    expect(text).toContain('12 in all; cannot run now: n8n (n8n is not running)');
    expect(text).toContain('Accounts (not known: not known in this run)');
  });
  it('holds names only: no path, no shell, no uninstaller', async () => {
    const all = JSON.stringify(await collect());
    expect(all).not.toMatch(/someone|secret-host|\\\\|PowerShell|Uninstall/);
  });
  it('one source that does not answer leaves the others standing, and is never shown as empty', async () => {
    const p = await collect({ runScript: async () => ({ succeeded: false, exitCode: 1, output: '' }), models: async () => { throw new Error('down'); } });
    expect(p.openApps.value).toBeNull(); expect(freshness(p.openApps, T)).toMatch(/^not known/);
    expect(p.models.value).toBeNull(); expect(p.apps.value).toHaveLength(4);
  });
});

describe('models on every engine', () => {
  it('an engine that does not answer, or cannot say what is loaded, is not known: never "none"', async () => {
    const line = async (engine: Record<string, unknown> | undefined) => renderPcNow(await collectPcNow({ apps: async () => list(), runScript: async () => ({ succeeded: true, exitCode: 0, output: '[]' }), models: models(engine) })).split('\n').find((l) => l.includes('Local models'))!;
    expect(await line(undefined)).toContain('llama-swap: not known (it does not answer)');
    expect(await line(swap(async () => undefined))).toContain('llama-swap: loaded: not known, available: strata-qwen, other');
    expect(await line(swap(async () => []))).toContain('llama-swap: loaded: none, available: strata-qwen, other');
  });
});

describe('pc_right_now', () => {
  it.each(['Which apps have an open window right now?', 'which programs are running', 'Which accounts are connected?'])('is offered for: %s', (text) => { expect(groupsForText(text).has('pc')).toBe(true); });
  it('is a read-only tool, present only where the facts can be read', async () => {
    const adapter = createCapabilityInventoryAdapter({ pcNow: () => collectPcNow({ apps: async () => list(), models: models(undefined), runScript: async () => ({ succeeded: true, exitCode: 0, output: '"Audacity"' }) }) });
    expect(adapter.definitions().map((d) => d.name)).toContain('pc_right_now');
    expect(adapter.classify('pc_right_now')).toBe('read_only');
    expect((await adapter.run({ name: 'pc_right_now', arguments: {} } as never, {} as never)).output).toContain('Apps with an open window (read just now): Audacity');
    expect(createCapabilityInventoryAdapter({}).definitions().map((d) => d.name)).not.toContain('pc_right_now');
  });
});

describe('an installed app in the request chooses the tools', () => {
  it.each([['Cut the first minute in Audacity', 'Audacity'], ['open Audacity and record ten seconds', 'Audacity'], ['Zeichne es mit Comfy Desktop', 'Comfy Desktop'], ['make a flow using comfy', 'Comfy Desktop']])('%s', (text, app) => {
    expect(appNamedForWork(text, list())).toBe(app);
  });
  it.each(['Open Audacity', 'What is in the news today?', 'What is Audacity?', 'write a poem', 'run it in PowerShell'])('not work in an app: %s', (text) => { expect(appNamedForWork(text, list())).toBeNull(); });

  it('the operator tools come with it, and nothing changes while the list is not read', async () => {
    const text = 'Cut the first minute in Audacity';
    expect(selectCapabilitiesForIntent(text)).not.toContain('operator');
    await appList(0, async () => list(Date.now()));
    expect(selectCapabilitiesForIntent(text)).toContain('operator');
    expect(groupsForText(text).has('pc')).toBe(true);
    expect(selectCapabilitiesForIntent('Write a poem about the sea')).not.toContain('operator');
  });
  it('an old list answers at once and is renewed behind it, one read at a time', async () => {
    await appList(0, async () => list(Date.now() - 60 * 60_000));
    const read = vi.fn(async () => list(Date.now()));
    const [a, b] = await Promise.all([appList(undefined, read), appList(undefined, read)]);
    expect(Date.now() - a.readAt).toBeGreaterThan(50 * 60_000); expect(b).toBe(a);
    await new Promise((r) => setTimeout(r, 5));
    expect(read).toHaveBeenCalledTimes(1);
    expect(Date.now() - (await appList(undefined, read)).readAt).toBeLessThan(5_000);
  });
});
