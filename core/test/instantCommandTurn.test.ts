import { afterEach, describe, expect, it } from 'vitest';
import * as os from 'node:os';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createWindowsControlsCapabilityAdapter, type WindowsControlsHost } from '../runtime/windowsControls';
import { createPiHarness, type PiHarness } from './support/piHarness';

/** The instant lane on the production path: the real engine, dispatch and approvals; only Windows and the model are fakes. */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

function windows() {
  const pc = { volume: 0.3, mute: false, keys: [] as string[] };
  const state = () => ({ volume: pc.volume, mute: pc.mute });
  const host = {
    audio: state, sleep: async () => undefined,
    changeAudio: async (cmd: string, value = 0) => { const before = state(); if (cmd === 'set') pc.volume = value; if (cmd === 'step') pc.volume += value / 100; if (cmd === 'mute') pc.mute = true; if (cmd === 'unmute') pc.mute = false; return { before, after: state() }; },
    pressMediaKey: async (key: string, want: string) => { const sent = want !== 'pause'; if (sent) pc.keys.push(key); return { before: state(), after: state(), sent }; },
  } as unknown as WindowsControlsHost;
  return { pc, capability: createWindowsControlsCapabilityAdapter({ dataDir: os.tmpdir(), host, platform: 'win32' }) };
}
const has = (t: { events: Array<{ eventType: string }> }, e: string) => t.events.some((x) => x.eventType === e);

describe('an instant command as a whole turn', () => {
  it('changes the volume with no model call, still asks in Ask mode, and leaves the normal receipt', async () => {
    const { pc, capability } = windows();
    h = await createPiHarness({ capabilities: [capability] });
    const t = await h.run('Set the volume to 20%');
    expect(t.status).toBe('completed');
    expect(t.modelCalls).toHaveLength(0);
    expect(has(t, 'model_loading_started')).toBe(false);
    expect(t.approvals.map((a) => [a.toolName, a.resolution])).toEqual([['windows_volume', 'approved']]);
    expect(pc.volume).toBe(0.2);
    expect(t.reply).toBe('Volume 30% -> 20%, read back from Windows.');
    expect(getTurnReceipt(h.db, t.attemptId)?.state).toBe('VERIFIED');
  }, 60_000);

  it('a declined card changes nothing, and the receipt does not say it was done', async () => {
    const { pc, capability } = windows();
    h = await createPiHarness({ capabilities: [capability], answer: 'reject' });
    const t = await h.run('mute');
    expect(pc.mute).toBe(false);
    expect(t.modelCalls).toHaveLength(0);
    expect(t.reply).toMatch(/^Not done: the user declined/);
    expect(getTurnReceipt(h.db, t.attemptId)?.state).toBe('BLOCKED');
  }, 60_000);

  it('pausing while nothing plays presses no key (the same key would start something)', async () => {
    const { pc, capability } = windows();
    h = await createPiHarness({ capabilities: [capability] });
    const t = await h.run('Pause the music');
    expect(pc.keys).toEqual([]);
    expect(t.reply).toBe('Nothing is playing, so there was nothing to pause. No key was pressed.');
  }, 60_000);

  it('anything more than the command goes to the model as before', async () => {
    const { pc, capability } = windows();
    h = await createPiHarness({ capabilities: [capability] });
    const t = await h.run('Set the volume to 20% and tell me a joke');
    expect(t.modelCalls.length).toBeGreaterThan(0);
    expect(has(t, 'instant_command')).toBe(false);
    expect(pc.volume).toBe(0.3);
  }, 60_000);

  it('a tool this turn does not have is left to the model', async () => {
    h = await createPiHarness();
    const t = await h.run('mute');
    expect(t.modelCalls.length).toBeGreaterThan(0);
    expect(has(t, 'instant_command_fell_through')).toBe(true);
  }, 60_000);
});
