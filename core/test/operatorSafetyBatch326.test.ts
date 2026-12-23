import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CuaDriverClient, DriverTimeoutError, createOperatorCapabilityAdapter, documentPartOf } from '../runtime/operatorCapability';
import { OperatorControl } from '../runtime/operatorControl';
import { evaluateTurnOutcome, judgeTurn, type TurnToolCall } from '../runtime/turnOutcome';

/**
 * Build 326, computer-use audit 2026-12-16 (batch of safety fixes): active-document identity (defect 1), Stop and Pause on every
 * operator tool (3), honest reports after a stop or a timeout (4, 5). Fake driver only: no app, window or process is touched.
 */

type Step = { tool: string; args: Record<string, unknown> };
/** A fake cua-driver over Notepad (pid 4242, window 77, title mutable); a Save as dialog (window 78) opens on File > Save as. */
function notepad(opts: { onRun?: (s: Step) => void | Promise<void>; elements?: unknown[] } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const win = { window_id: 77, pid: 4242, app_name: 'Notepad.exe', title: 'Untitled - Notepad', z_index: 1 };
  const dlg = { window_id: 78, pid: 4242, app_name: 'Notepad.exe', title: 'Save As', z_index: 5 };
  let launched = false; let dialogOpen = false; let pending = ''; let text = 'hello'; // what its Save as writes
  const reply = (structured: Record<string, unknown>) => ({ text: '', structured, isError: false });
  return {
    calls, win, stop: () => undefined,
    call: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === 'launch_app') { launched = true; return reply({ pid: 4242, windows: [win] }); }
      if (name === 'list_windows') return reply({ windows: launched ? [win, ...(dialogOpen ? [dlg] : [])] : [] });
      if (name === 'get_window_state') return reply({ tree_markdown: `- [1] Document "Text editor" [value=${JSON.stringify(text)} actions=[set_value]]\n- Button "Save"`, elements: opts.elements ?? [] });
      if (name === 'run_steps') {
        const steps = args.steps as Step[];
        for (const s of steps) {
          if (s.tool === 'click' && s.args.name === 'Save as') dialogOpen = true;
          if (s.tool === 'set_value' && s.args.name === 'File name') pending = String(s.args.value);
          if (s.tool === 'click' && s.args.name === 'Save' && dialogOpen && pending) { fs.writeFileSync(pending, 'hello'); dialogOpen = false; win.title = `${path.basename(pending)} - Notepad`; }
          await opts.onRun?.(s);
          if (s.tool === 'type_text') text += String(s.args.text);
        }
        return reply({ ok: true, steps: steps.map((_, i) => ({ index: i, ok: true })) });
      }
      return reply({});
    },
  };
}
const ctx = (id: string) => ({ cwd: os.tmpdir(), correlationId: id }) as never;
const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;
async function opened(driver: ReturnType<typeof notepad>, id: string, control = new OperatorControl()) {
  const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir(), control });
  expect((await a.run(call('operate_open_app', { app: 'notepad' }), ctx(id))).status).toBe('succeeded');
  return a;
}
const typed = (d: ReturnType<typeof notepad>) => d.calls.filter((c) => c.name === 'run_steps' && JSON.stringify(c.args.steps).includes('type_text')).length;

describe('active-document identity (audit defect 1)', () => {
  it('the document part of a title ignores the unsaved marker and the app suffix', () => {
    expect(documentPartOf('*Untitled - Notepad')).toBe('untitled');
    expect(documentPartOf('Notes - 2026 - draft.txt - Notepad')).toBe('notes - 2026 - draft.txt');
    expect(documentPartOf('Calculator')).toBeNull();
    expect(documentPartOf('Downloads – Datei-Explorer')).toBe('downloads');
    expect(documentPartOf('Save As')).toBeNull();
  });

  it('refuses to type, save or close once the window shows another document, and stops the remaining steps', async () => {
    const d = notepad();
    const a = await opened(d, 'doc-1');
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'one' }] }), ctx('doc-1'))).status).toBe('succeeded');
    expect(typed(d)).toBe(1);
    // The user switches to their own tab in the same window.
    d.win.title = 'diary.txt - Notepad';
    for (const steps of [[{ action: 'type', text: 'two' }, { action: 'type', text: 'three' }], [{ action: 'set_value', text: 'x' }], [{ action: 'hotkey', keys: ['ctrl', 's'] }], [{ action: 'click', name: 'Close tab' }]]) {
      const before = d.calls.filter((c) => c.name === 'run_steps').length;
      const r = await a.run(call('operate_act', { app: 'notepad', steps }), ctx('doc-1'));
      expect(r.status, JSON.stringify(steps)).toBe('failed');
      expect(r.output, JSON.stringify(steps)).toMatch(/the window is now showing a different document \("diary\.txt"; Pandesh opened "untitled"\)/);
      expect(r.output).toMatch(/the remaining steps were not run/);
      expect(d.calls.filter((c) => c.name === 'run_steps').length, JSON.stringify(steps)).toBe(before);
    }
    expect(typed(d)).toBe(1);
    // A step that cannot type, save or close (a plain read-only click) is not stopped by it.
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'File' }] }), ctx('doc-1'))).status).toBe('succeeded');
    // Back on Pandesh's own document (the unsaved marker is ignored): typing works again.
    d.win.title = '*Untitled - Notepad';
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'four' }] }), ctx('doc-1'))).status).toBe('succeeded');
    expect(typed(d)).toBe(2);
  });

  it("Pandesh's own new tab (Ctrl+N) is its document from then on", async () => {
    const d = notepad({ onRun: (s) => { if (s.tool === 'hotkey' && (s.args.keys as string[]).includes('n')) d.win.title = 'Untitled 2 - Notepad'; } });
    const a = await opened(d, 'doc-2');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'hotkey', keys: ['ctrl', 'n'] }, { action: 'type', text: 'in the new tab' }] }), ctx('doc-2'));
    expect(r.status, r.output).toBe('succeeded');
    expect(typed(d)).toBe(1);
  });

  it('a tab Notepad renames after the first line Pandesh typed is still its document; any other new title is not', async () => {
    const d = notepad();
    const a = await opened(d, 'doc-typed');
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'How are you today?\nSecond line' }] }), ctx('doc-typed'))).status).toBe('succeeded');
    // Windows 11 Notepad shows the first line of an unsaved tab as its title, sometimes cut short.
    d.win.title = '*How are you to… - Notepad';
    const more = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: ' More.' }] }), ctx('doc-typed'));
    expect(more.status, more.output).toBe('succeeded');
    expect(typed(d)).toBe(2);
    // A title that is not the start of anything Pandesh typed is someone else's tab.
    d.win.title = 'How to file taxes - Notepad';
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'x' }] }), ctx('doc-typed'))).output).toMatch(/different document/);
    expect(typed(d)).toBe(2);
  });

  it("Pandesh's own Save as renames the document without tripping the check", async () => {
    const d = notepad();
    const a = await opened(d, 'doc-3');
    const file = path.join(os.tmpdir(), `p326-save-${Date.now()}.txt`);
    try {
      const saved = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'save_as', text: file }] }), ctx('doc-3'));
      expect(saved.status, saved.output).toBe('succeeded');
      expect(d.win.title).toBe(`${path.basename(file)} - Notepad`);
      // The next call types into the saved document: the new title is Pandesh's document now.
      const more = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'more' }] }), ctx('doc-3'));
      expect(more.status, more.output).toBe('succeeded');
      // A title that changes without Pandesh doing it is still refused.
      d.win.title = 'someone-elses.txt - Notepad';
      expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'x' }] }), ctx('doc-3'))).output).toMatch(/different document/);
    } finally { fs.rmSync(file, { force: true }); }
  });
});

describe('Stop and Pause cover every operator tool (audit defect 3)', () => {
  /** A control whose pause ends in a Stop on its first poll: a call that waits at its checkpoint comes back stopped. */
  const stopOnPoll = () => { const control: OperatorControl = new OperatorControl({ pollMs: 1, sleep: async () => { control.stop(); } }); return control; };

  it('open_app, read, draw, browser open, browser search and browser act all stop at their checkpoint, before doing anything', async () => {
    for (const [tool, args] of [
      ['operate_open_app', { app: 'notepad' }], ['operate_read', { app: 'notepad' }], ['operate_draw', { app: 'notepad', strokes: [[[10, 10], [20, 20]]] }],
      ['operate_browser_open', { url: 'https://example.com/' }], ['operate_browser_search', { query: 'weather' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const d = notepad();
      const control = stopOnPoll();
      const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir(), control });
      control.pause();
      const r = await a.run(call(tool, args), ctx(`stop-${tool}`));
      expect(r.status, tool).toBe('failed');
      expect(r.resultCategory, tool).toBe('operator_stopped');
      expect(r.output, tool).toMatch(/STOPPED: stopped by the user/);
      expect(d.calls.filter((c) => c.name === 'launch_app' || c.name === 'run_steps' || c.name === 'get_window_state'), tool).toHaveLength(0);
    }
  });

  it('operate_draw checks between its batches of drags: a stop after the first batch ends it and says how much was drawn', async () => {
    const control = new OperatorControl();
    const elements = [{ role: 'Pane', label: 'scrollViewer', frame: { x: 376, y: 181, w: 3056, h: 1165 }, screenshot_frame: { x: 0, y: 92, w: 1568, h: 598 } }];
    const d = notepad({ elements, onRun: (s) => { if (s.tool === 'drag') control.stop(); } });
    const a = await opened(d, 'draw-1', control);
    const stroke = Array.from({ length: 60 }, (_, i) => [i, (i * 7) % 100]);
    const r = await a.run(call('operate_draw', { app: 'notepad', strokes: [stroke, stroke] }), ctx('draw-1'));
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/60 of 118 line segments were drawn in notepad before the stop/);
    expect(r.output).toMatch(/STOPPED: stopped by the user/);
    // Only the first batch ran.
    expect(d.calls.filter((c) => c.name === 'run_steps' && (c.args.steps as Step[])[0].tool === 'drag')).toHaveLength(1);
  });
});

describe('honest reports after a stop or a timeout (audit defects 4 and 5)', () => {
  const hotkeyStep = { action: 'hotkey', keys: ['ctrl', 'b'] };

  it('a stop in the middle of several steps returns the steps that completed and names the one in progress', async () => {
    const control = new OperatorControl();
    const d = notepad({ onRun: (s) => { if (s.tool === 'hotkey') { control.stop(); throw new Error('cancelled'); } } });
    const a = await opened(d, 'rep-1', control);
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'one' }, hotkeyStep, { action: 'type', text: 'never typed' }] }), ctx('rep-1'));
    expect(r.status).toBe('failed');
    expect(r.resultCategory).toBe('operator_stopped');
    expect(r.output).toMatch(/done: type "one"/);
    expect(r.output).toMatch(/The steps listed above were completed/);
    expect(r.output).toMatch(/The step in progress \(press ctrl\+b\) may or may not have happened/);
    expect(r.output).toMatch(/the remaining steps were not run/);
    expect(r.output).not.toMatch(/NOT DONE/);
    expect(typed(d)).toBe(1);
  });

  it('a chat cancel (no Stop key) is reported the same way, not as "nothing more was done"', async () => {
    const abort = new AbortController();
    const d = notepad({ onRun: (s) => { if (s.tool === 'hotkey') { abort.abort(); throw new Error('cancelled'); } } });
    const a = await opened(d, 'rep-2');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'one' }, hotkeyStep] }), { cwd: os.tmpdir(), correlationId: 'rep-2', signal: abort.signal } as never);
    expect(r.resultCategory).toBe('operator_cancelled');
    expect(r.output).toMatch(/done: type "one"/);
    expect(r.output).toMatch(/may or may not have happened/);
    expect(r.output).not.toMatch(/nothing more was done/);
  });

  it('a driver timeout is an unknown outcome: no "NOT DONE", the completed steps are listed, and a blind retry is discouraged', async () => {
    const d = notepad({ onRun: (s) => { if (s.tool === 'hotkey') throw new DriverTimeoutError('the driver did not answer tools/call within 60 s'); } });
    const a = await opened(d, 'rep-3');
    const r = await a.run(call('operate_send', { app: 'notepad', summary: 'x', steps: [{ action: 'type', text: 'one' }, hotkeyStep, { action: 'type', text: 'never typed' }] }), ctx('rep-3'));
    expect(r.status).toBe('failed');
    expect(r.resultCategory).toBe('operator_outcome_unknown');
    expect(r.output).not.toMatch(/NOT DONE/);
    expect(r.output).toMatch(/UNKNOWN OUTCOME: the driver did not answer tools\/call within 60 s/);
    expect(r.output).toMatch(/It is unknown whether this step happened \(press ctrl\+b\); read the window before trying again/);
    expect(r.output).toMatch(/done: type "one"/);
    expect(typed(d)).toBe(1);

    // The turn judge: a refusal ("NOT DONE") means nothing happened; the timeout must be judged as a failed call instead.
    const judgedFor = (text: string) => {
      const calls: TurnToolCall[] = [{ tool: 'operate_send', status: 'failed', callId: 's', result: { isError: true, content: [{ type: 'text', text }] } }];
      return judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 });
    };
    expect(judgedFor(r.output).refused).toEqual([]);
    expect(judgedFor(r.output).failed).toEqual(['operate_send']);
    expect(judgedFor('NOT DONE: the click was refused').refused).toEqual(['operate_send']);
  });

  it('the driver client raises the timeout error for a tool call, and a plain error for its own start-up', async () => {
    const c = new CuaDriverClient('cua-driver.exe') as unknown as Record<string, unknown>;
    c.start = async () => undefined;
    c.proxy = { stdin: { write: () => undefined } };
    await expect((c as unknown as CuaDriverClient).call('click', {}, undefined, 5)).rejects.toBeInstanceOf(DriverTimeoutError);
    const rpc = (c.rpc as (m: string, p: Record<string, unknown>, s: undefined, t: number) => Promise<unknown>).bind(c);
    const err = await rpc('initialize', {}, undefined, 5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DriverTimeoutError);
  });
});
