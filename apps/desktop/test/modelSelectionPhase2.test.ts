/** Model selection phase 2: palette group, phone routes, spoken status, loading line, restart adoption. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { phoneModelChoices } from '../src/host/mobileModel';
import * as fs from 'node:fs';
import { modelPaletteEntries, type ModelSnapshot } from '../renderer-v2/src/composerModel';
import { ModelVoiceFlow, adoptedHostSelection, loadingLine, spokenNumber, type ModelFlowPort } from '../src/host/modelVoiceFlow';
import { parseJarvisCommand } from '../src/host/jarvisCommands';
import { mockSession, pair, startServer } from './mobileTestKit';

const snapshot: ModelSnapshot = {
  model: 'llama-swap#qwen4', modelIsAuto: false, modelLoading: 'gemma',
  modelChoices: {
    auto: { selectable: true },
    engines: [{ id: 'ollama', label: 'Ollama', reachable: true, modelCount: 1 }, { id: 'llama-swap', label: 'Strata', reachable: true, modelCount: 1 }],
    choices: [
      { ref: 'llama-swap#qwen4', engine: 'llama-swap', model: 'qwen4', selectable: true, loaded: true },
      { ref: 'gemma', engine: 'ollama', model: 'gemma', selectable: true },
      { ref: 'embed', engine: 'ollama', model: 'embed', selectable: false, reason: 'embedding' },
    ],
  },
};

describe('command palette Model group', () => {
  it('lists Auto and each selectable model with engine and loaded/loading marks, then switch back and status', () => {
    const e = modelPaletteEntries(snapshot);
    expect(e.map((x) => x.label)).toEqual([
      'Model: Auto (recommended)',
      'Model: qwen4 · loaded · Strata (current)',
      'Model: gemma · loading… · Ollama',
      'Model: switch back to the previous model',
      'Model: status (which model, memory)',
    ]);
    expect(e[1].action).toEqual({ kind: 'select', value: 'llama-swap#qwen4' });
    expect(e[3].action).toEqual({ kind: 'say', text: 'switch back to the previous model' });
    expect(e.every((x) => x.group === 'MODEL')).toBe(true);
    expect(modelPaletteEntries(null)).toEqual([]);
  });
});

describe('spoken status and the loading line', () => {
  const base = (over: Partial<ModelFlowPort> = {}): ModelFlowPort => ({
    resolve: async (spoken) => ({ kind: 'exact' as const, spoken, pick: { ref: 'q', engine: 'x', model: 'q', label: 'Qwen4 on Strata', loadEstimateMs: 24_800 }, matches: [] }),
    select: async () => ({ ok: true as const, appliesTo: 'now' as const, label: 'Qwen4 on Strata' }),
    restore: async () => ({ ok: true as const, appliesTo: 'now' as const, label: 'x' }),
    status: async () => ({ selected: 'q', selectedLabel: 'Qwen4 on Strata', engineLabel: 'Strata', scope: 'default' as const, loading: null, loaded: ['q'], available: true, executing: [], previous: null, effectiveContext: 32_768, contextIsConfigured: true, vision: false, gpu: { name: 'RTX', totalMiB: 24_576, usedMiB: 20_576, freeMiB: 4_000 }, ram: { totalMiB: 65_536, freeMiB: 30_000 } }),
    currentLabel: async () => 'Gemma',
    ...over,
  });
  it('rounds long numbers for speech and says configured context as such', async () => {
    expect(spokenNumber(65_536)).toBe('66 thousand'); expect(spokenNumber(1500)).toBe('1,500');
    expect(await new ModelVoiceFlow(base()).describe()).toBe("I'm using Qwen4 on Strata: on Strata, the engine reports it loaded, 33 thousand tokens of context (configured), cannot see images.");
  });
  it('"how much memory is free" speaks GPU and RAM; a CPU-only PC says so, no error', async () => {
    expect(parseJarvisCommand('how much memory is free')).toEqual({ kind: 'resource_status' });
    expect(parseJarvisCommand('how much memory do you have')).toEqual({ kind: 'resource_status' });
    expect(await new ModelVoiceFlow(base()).describeResources()).toBe('The graphics card has 3.9 gigabytes free of 24, and the PC has 29 gigabytes of 64 free.');
    const cpu = base({ status: async () => ({ selected: 'q', selectedLabel: 'Q', scope: 'default' as const, loading: null, loaded: [], available: true, executing: [], previous: null, gpu: null, ram: { totalMiB: 16_384, freeMiB: 9_000 } }) });
    expect(await new ModelVoiceFlow(cpu).describeResources()).toBe('This PC has no NVIDIA GPU, so models run on the processor, and the PC has 8.8 gigabytes of 16 free.');
  });
  it('the loading line comes once and only for a load above the threshold', async () => {
    const lines: string[] = [];
    const slow = base({ say: (l) => lines.push(l), select: async () => { await new Promise((r) => setTimeout(r, 80)); return { ok: true as const, appliesTo: 'now' as const, label: 'Qwen4 on Strata' }; } });
    await new ModelVoiceFlow(slow, Date.now, 20).switchTo('qwen four');
    expect(lines).toEqual(['Loading Qwen4 on Strata, this takes about 25 seconds.']);
    lines.length = 0;
    const quick = base({ say: (l) => lines.push(l) });
    await new ModelVoiceFlow(quick, Date.now, 20).switchTo('qwen four');
    expect(lines).toEqual([]);
    expect(loadingLine('X')).toBe('Loading X.');
  });
});

describe('restart: the host adopts what Core stored', () => {
  it('follows Core when it stored a selection, keeps the mirror when Core has none', () => {
    expect(adoptedHostSelection({ selected: 'llama-swap#qwen4', scope: 'default' }, 'gemma')).toBe('llama-swap#qwen4');
    expect(adoptedHostSelection({ selected: 'auto', scope: 'default' }, 'gemma')).toBe('__auto__');
    expect(adoptedHostSelection({ selected: 'gemma', scope: 'default' }, 'gemma')).toBeNull();
    expect(adoptedHostSelection({ selected: 'auto', scope: 'auto' }, 'gemma')).toBeNull();
  });
});

describe('the models a phone lists', () => {
  it('has the uncensored ones too, marked and last; one that cannot be used is left out', () => {
    const list = phoneModelChoices([{ ref: 'a-heretic', selectable: true, advanced: true }, { ref: 'b', selectable: true, loaded: true }, { ref: 'c', selectable: false }, { ref: 'd-uncensored', selectable: false, advanced: true }], (r) => `${r} on X`);
    expect(list).toEqual([{ ref: 'b', label: 'b on X', loaded: true }, { ref: 'a-heretic', label: 'a-heretic on X', loaded: false, advanced: true }]);
  });
});

describe('phone /api/model', () => {
  const dirs: string[] = []; const stops: Array<() => void> = [];
  afterEach(() => { for (const s of stops.splice(0)) s(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  async function setup(cloud = false) {
    const selected: string[] = [];
    const port = {
      overview: vi.fn(async () => ({ status: { selected: 'gemma' }, selected: 'gemma', loading: null, auto: true, choices: [{ ref: 'gemma', label: 'gemma on Ollama', loaded: true }] })),
      resolve: vi.fn(async () => ({ result: { kind: 'none' } })),
      select: vi.fn(async (ref: string) => { selected.push(ref); return { selected: ref, appliesTo: 'now', label: ref }; }),
      restore: vi.fn(async () => ({ message: 'done' })),
      cloudAllowed: vi.fn(() => cloud),
    };
    const s = await startServer(dirs, { session: mockSession({ phoneModelPort: () => port }) });
    stops.push(() => s.server.stop());
    const paired = await pair(s.base, s.server.getPairingInfo().code);
    return { ...s, port, selected, headers: { cookie: paired.cookie, 'content-type': 'application/json' } };
  }
  it('rejects a phone that is not paired, and a bad token', async () => {
    const { base, port } = await setup();
    expect((await fetch(`${base}/api/model`)).status).toBe(401);
    expect((await fetch(`${base}/api/model`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(401);
    expect((await fetch(`${base}/api/model`, { headers: { cookie: 'pandesh_session=nope' } })).status).toBe(401);
    expect(port.overview).not.toHaveBeenCalled();
  });
  it('a paired phone reads the list and selects a local model', async () => {
    const { base, headers, selected } = await setup();
    const got = await (await fetch(`${base}/api/model`, { headers })).json() as any;
    expect(got).toMatchObject({ ok: true, selected: 'gemma', choices: [{ ref: 'gemma' }] });
    const r = await fetch(`${base}/api/model`, { method: 'POST', headers, body: JSON.stringify({ action: 'select', ref: 'llama-swap#qwen4' }) });
    expect(await r.json()).toMatchObject({ ok: true, selected: 'llama-swap#qwen4' });
    expect(selected).toEqual(['llama-swap#qwen4']);
    expect(await (await fetch(`${base}/api/model`, { method: 'POST', headers, body: JSON.stringify({ action: 'restore' }) })).json()).toMatchObject({ ok: true, message: 'done' });
  });
  it('refuses a cloud model unless the desktop already allows it, and bad input', async () => {
    const closed = await setup(false);
    const no = await fetch(`${closed.base}/api/model`, { method: 'POST', headers: closed.headers, body: JSON.stringify({ action: 'select', ref: 'openrouter::free-model' }) });
    expect(no.status).toBe(403);
    expect(await no.json()).toMatchObject({ error: 'cloud_not_allowed' });
    expect(closed.selected).toEqual([]);
    expect((await fetch(`${closed.base}/api/model`, { method: 'POST', headers: closed.headers, body: JSON.stringify({ action: 'select' }) })).status).toBe(400);
    expect((await fetch(`${closed.base}/api/model`, { method: 'POST', headers: closed.headers, body: JSON.stringify({ action: 'nope' }) })).status).toBe(400);
    const open = await setup(true);
    const yes = await fetch(`${open.base}/api/model`, { method: 'POST', headers: open.headers, body: JSON.stringify({ action: 'select', ref: 'openrouter::free-model' }) });
    expect(yes.status).toBe(200);
    expect(open.selected).toEqual(['openrouter::free-model']);
  });
});
