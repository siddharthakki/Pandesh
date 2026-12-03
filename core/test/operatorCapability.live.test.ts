/**
 * Live: operate the real Windows Calculator through Pandesh's private cua-driver. Opt-in (PANDESH_LIVE_OPERATOR=1),
 * Windows only, needs cua-driver installed. Opens Calculator on the screen, presses 12 x 3 =, reads the display, closes it.
 */
import * as os from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
const live = process.env.PANDESH_LIVE_OPERATOR === '1' && process.platform === 'win32' && bin !== null;

describe.skipIf(!live)('live: Calculator through the private cua-driver', () => {
  const driver = new CuaDriverClient(bin!);
  afterAll(() => driver.stop());
  const ctx = { cwd: os.tmpdir(), correlationId: 'live-calc' } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;

  it('opens Calculator, presses buttons, reads the display', async () => {
    const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir() });
    const opened = await a.run(call('operate_open_app', { app: 'calculator' }), ctx);
    console.log('[live] open:', opened.output);
    expect(opened.status).toBe('succeeded');
    const acted = await a.run(call('operate_act', { app: 'calculator', steps: [
      { action: 'click', name: 'One', role: 'button' }, { action: 'click', name: 'Two', role: 'button' },
      { action: 'click', name: 'Multiply by', role: 'button' }, { action: 'click', name: 'Three', role: 'button' },
      { action: 'click', name: 'Equals', role: 'button' },
    ] }), ctx);
    console.log('[live] act:', acted.output.slice(0, 600));
    const read = await a.run(call('operate_read', { app: 'calculator', query: 'Display is' }), ctx);
    console.log('[live] read:', read.output.slice(0, 600));
    expect(read.output).toMatch(/Display is 36\b/);
    // Close the window Pandesh opened (routine: "Close Calculator" sends nothing).
    await a.run(call('operate_act', { app: 'calculator', steps: [{ action: 'click', name: 'Close Calculator', role: 'button' }] }), ctx);
  }, 120_000);
});
