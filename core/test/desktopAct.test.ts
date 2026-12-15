import { describe, expect, it } from 'vitest';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';

/** desktop_act builds one UI Automation script from validated, quoted arguments; the real script was run against Notepad by hand. */
function adapterWith(output: string, scripts: string[], succeeded = true) {
  return createComputerUseCapabilityAdapter({ runScript: (async (script: string) => { scripts.push(script); return { succeeded, output, exitCode: succeeded ? 0 : 1 }; }) as never });
}

describe('desktop_act', () => {
  it('is consequential and refuses calls without a window or action', async () => {
    const scripts: string[] = [];
    const adapter = adapterWith('x', scripts);
    expect(adapter.classify('desktop_act')).toBe('consequential');
    const noWindow = await adapter.run({ id: '1', name: 'desktop_act', arguments: { action: 'type', text: 'hi' } } as never);
    expect(noWindow.status).toBe('failed');
    const badAction = await adapter.run({ id: '2', name: 'desktop_act', arguments: { action: 'format_disk', window: 'Notepad' } } as never);
    expect(badAction.status).toBe('failed');
    expect(scripts).toHaveLength(0);
  });

  it("quotes every argument so a title or text with a single quote cannot end the string", async () => {
    const scripts: string[] = [];
    const adapter = adapterWith("Read 3 controls", scripts);
    const r = await adapter.run({ id: '3', name: 'desktop_act', arguments: { action: 'read', window: "Bob's Notes" } } as never);
    expect(r.status).toBe('succeeded');
    expect(scripts[0]).toContain("$Window = 'Bob''s Notes'");
    expect(scripts[0]).toContain("$Replace = 'false'");
  });

  it('reports a refusal (several windows, field already has text) as a failure, not a success', async () => {
    const adapter = adapterWith("NOT DONE: 2 windows match 'Notepad'", []);
    const r = await adapter.run({ id: '4', name: 'desktop_act', arguments: { action: 'read', window: 'Notepad' } } as never);
    expect(r.status).toBe('failed');
    expect(r.output).toContain('NOT DONE');
  });
});

describe('desktop_act leaves the person\'s windows as they are (Qwen4 run v3b)', () => {
  it('refuses Minimize / Maximize / Restore on any window without running anything', async () => {
    const scripts: string[] = [];
    const adapter = adapterWith('clicked', scripts);
    for (const element of ['Minimize', 'maximise', 'Restore Down']) {
      const r = await adapter.run({ name: 'desktop_act', arguments: { action: 'click', window: 'Claude', element } }, { cwd: '.' } as never);
      expect(r.resultCategory, element).toBe('window_frame_refused');
    }
    expect(scripts).toHaveLength(0);
  });

  // Owner directive 2026-12-15 (CU-1): desktop_act targets any window by title, so it only reads. Evaluation T09/T13 sent
  // SendKeys such as "% m" and "{LEFT 2500}" through it.
  it('CU-1: never clicks, types, sets text or presses keys; refused before any card; reading still works', async () => {
    const scripts: string[] = [];
    const adapter = adapterWith('Read 3 controls', scripts);
    for (const args of [{ action: 'click', window: 'Save As', element: 'Close' }, { action: 'click', window: 'Untitled - Notepad', element: "Don't save" }, { action: 'type', window: 'Notepad', text: 'hi' },
      { action: 'set_text', window: 'Notepad', text: 'x' }, { action: 'key', window: 'Notepad', text: '%{F4}' }, { action: 'key', window: 'Notepad', text: '^q' }, { action: 'key', window: 'Notepad', text: '^v' }, { action: 'key', window: 'Notepad', text: '^+w' }]) {
      const r = await adapter.run({ name: 'desktop_act', arguments: args }, { cwd: '.' } as never);
      expect(r.status, JSON.stringify(args)).toBe('failed');
      expect(adapter.precheck!('desktop_act', args), JSON.stringify(args)).toMatch(/only reads windows/);
    }
    expect(scripts).toHaveLength(0);
    expect(adapter.precheck!('desktop_act', { action: 'read', window: 'Notepad' })).toBeNull();
    expect((await adapter.run({ name: 'desktop_act', arguments: { action: 'read', window: 'Notepad' } }, { cwd: '.' } as never)).status).toBe('succeeded');
    expect(scripts).toHaveLength(1);
  });
});
