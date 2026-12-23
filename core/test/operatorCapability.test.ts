import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CuaDriverClient, LINK_ACTION, explorerRequestRefusal, explorerWorkOrdered, splitAppArguments, TEST_CHROME_FLAGS, createOperatorCapabilityAdapter, describeStep, drawingArea, forbiddenStepReason, freshDocumentTitle, newTabsSince, normalizeBrowserSteps, resolveBrowserTarget, routineStepRefusal, savePathRefusal, shortcutKeys } from '../runtime/operatorCapability';
import { groupsForText } from '../runtime/chatToolSelection';

describe('drawing in Paint (owner run 2026-12-03)', () => {
  it('finds the canvas inside Paint from its own controls (measured on the real Paint window)', () => {
    // Windows 11 Paint, 3058 px wide window shown as a 1568 px screenshot; 2304 x 1296 canvas at 100 %.
    const area = drawingArea([
      // The ribbon is also a "ScrollViewer" pane, listed first; strokes must not land there.
      { role: 'Pane', label: 'ScrollViewer', frame: { x: 376, y: 72, w: 3030, h: 108 }, screenshot_frame: { x: 0, y: 37, w: 1586, h: 57 } },
      { role: 'Pane', label: 'scrollViewer', frame: { x: 376, y: 181, w: 3056, h: 1165 }, screenshot_frame: { x: 0, y: 92, w: 1568, h: 598 } },
      { role: 'Text', label: '2304 × 1296px', frame: { x: 672, y: 1358, w: 92, h: 16 }, screenshot_frame: { x: 152, y: 696, w: 47, h: 8 } },
      { role: 'Text', label: '100%', frame: { x: 2760, y: 1358, w: 40, h: 16 }, screenshot_frame: { x: 1416, y: 696, w: 20, h: 8 } },
    ])!;
    // The white canvas spans x 193..1375 and starts at the top of the viewer (y 92) in that screenshot.
    expect(area.x).toBeGreaterThan(193);
    expect(area.x).toBeLessThan(220);
    expect(area.x + area.w).toBeLessThan(1375);
    expect(area.x + area.w).toBeGreaterThan(1340);
    expect(area.y).toBeGreaterThan(92);
    expect(area.y + area.h).toBeLessThanOrEqual(690);
  });

  it('"open paint and draw ..." is operator work, not an Image Studio picture', () => {
    const g = groupsForText('open paint and draw a nice mountain scene');
    expect(g.has('images')).toBe(false);
    expect(g.has('pc')).toBe(true);
    expect(groupsForText('generate an AI image of a mountain').has('images')).toBe(true);
  });

  it('a draw step written into operate_act runs as operate_draw; mixed with other steps it names operate_draw (paintR4, 2026-12-14)', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    await a.run({ id: 'o', name: 'operate_open_app', arguments: { app: 'notepad' } } as never, { correlationId: 'dr' } as never);
    const viaAct = await a.run({ id: 'd2', name: 'operate_act', arguments: { app: 'notepad', steps: [{ action: 'draw', strokes: [[[10, 10]], 'x'] }] } } as never, { correlationId: 'dr' } as never);
    expect(viaAct.output).toMatch(/^\(the draw steps ran as operate_draw\)/);
    expect(viaAct.output).toMatch(/at least two \[x, y\] points/);
    const mixed = await a.run({ id: 'd3', name: 'operate_act', arguments: { app: 'notepad', steps: [{ action: 'draw', strokes: [] }, { action: 'click', name: 'Save' }] } } as never, { correlationId: 'dr' } as never);
    expect(mixed.output).toMatch(/drawing goes through operate_draw/);
  });

  it('in Paint a click on a shape tool or the canvas runs, and the result explains operate_draw (directive P3: advice, not a refusal)', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver({ exe: 'mspaint.exe', title: 'Untitled - Paint' }), dataDir: os.tmpdir() });
    await a.run({ id: 'o', name: 'operate_open_app', arguments: { app: 'paint' } } as never, { correlationId: 'pt' } as never);
    for (const name of ['Rectangle', 'Untitled - Paint']) {
      const r = await a.run({ id: 'c', name: 'operate_act', arguments: { app: 'paint', steps: [{ action: 'click', name, role: 'ListItem' }] } } as never, { correlationId: 'pt' } as never);
      expect(r.output).toMatch(new RegExp(`done: click "${name}"`));
      expect(r.output).toMatch(/draws nothing by itself\. To draw, use operate_draw/);
    }
    // Another app is not given Paint advice.
    const n = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    await n.run({ id: 'o', name: 'operate_open_app', arguments: { app: 'notepad' } } as never, { correlationId: 'nt' } as never);
    const r = await n.run({ id: 'c', name: 'operate_act', arguments: { app: 'notepad', steps: [{ action: 'click', name: 'Rectangle' }] } } as never, { correlationId: 'nt' } as never);
    expect(r.output).not.toMatch(/operate_draw/);
  });

  it('rejects strokes that are not point lists', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    await a.run({ id: 'o', name: 'operate_open_app', arguments: { app: 'notepad' } } as never, { correlationId: 'd' } as never);
    const r = await a.run({ id: 'd1', name: 'operate_draw', arguments: { app: 'notepad', strokes: [[[10, 10]], 'x'] } } as never, { correlationId: 'd' } as never);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/at least two \[x, y\] points/);
    expect(a.classify('operate_draw')).toBe('read_only');
  });
});

describe('the driver session (2026-12-09: "session has ended" failed every Notepad open until Core restarted)', () => {
  /** A CuaDriverClient whose transport is faked: answers come from `answer`, every request is recorded. */
  function clientWith(answer: (name: string, n: number) => Record<string, unknown>) {
    const sent: string[] = [];
    const c = new CuaDriverClient('cua-driver.exe') as unknown as Record<string, unknown>;
    c.start = async () => undefined;
    c.rpc = async (_m: string, p: { name: string }) => { sent.push(p.name); return answer(p.name, sent.filter((s) => s === p.name).length); };
    return { client: c as unknown as CuaDriverClient, sent };
  }
  const ended = { result: { isError: true, content: [{ type: 'text', text: "session has ended; tool call 'launch_app' was rejected. Call start_session with session 'pandesh' to start it again" }] } };
  const ok = { result: { content: [{ type: 'text', text: 'launched' }], structuredContent: { pid: 7 } } };

  it('starts the ended session again and sends the rejected call once more', async () => {
    const { client, sent } = clientWith((name, n) => (name === 'launch_app' && n === 1 ? ended : ok));
    const r = await client.call('launch_app', { name: 'notepad' });
    expect(r.isError).toBe(false);
    expect(r.structured.pid).toBe(7);
    expect(sent).toEqual(['launch_app', 'start_session', 'set_agent_cursor_enabled', 'launch_app']);
  });

  it('retries only once, and never for other errors', async () => {
    const still = clientWith((name) => (name === 'launch_app' ? ended : ok));
    expect((await still.client.call('launch_app', { name: 'notepad' })).isError).toBe(true);
    expect(still.sent.filter((s) => s === 'launch_app')).toHaveLength(2);
    const other = clientWith(() => ({ result: { isError: true, content: [{ type: 'text', text: 'no such window' }] } }));
    expect((await other.client.call('click', {})).isError).toBe(true);
    expect(other.sent).toEqual(['click']);
  });
});

/** A fake cua-driver: Notepad as pid 4242 with one window; records every call. */
function fakeDriver(opts: { exe?: string; title?: string; usersWindow?: boolean; joinsExisting?: boolean; newTabTitle?: string } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const win = { window_id: 77, pid: 4242, app_name: opts.exe ?? 'Notepad.exe', title: opts.title ?? 'Untitled - Notepad', z_index: 1 };
  // The user's own window of the same app, open before Pandesh launched it.
  const users = opts.usersWindow ? [{ window_id: 55, pid: 4242, app_name: win.app_name, title: 'my notes - Notepad', z_index: 2 }] : [];
  let launched = false;
  return {
    calls,
    win,
    stop: () => undefined,
    call: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === 'launch_app') { launched = true; return { text: 'ok', structured: { pid: 4242, windows: opts.joinsExisting ? users : [...users, win] }, isError: false }; }
      if (name === 'list_windows') return { text: '', structured: { windows: launched && !opts.joinsExisting ? [...users, win] : users }, isError: false };
      if (name === 'get_window_state') return { text: '', structured: { tree_markdown: '- Document "Text editor"\n- Button "Save"' }, isError: false };
      if (name === 'run_steps' && opts.newTabTitle && JSON.stringify(args.steps).includes('"ctrl","n"')) win.title = opts.newTabTitle;
      if (name === 'run_steps') return { text: '', structured: { ok: true, steps: (args.steps as unknown[]).map((_, i) => ({ index: i, ok: true })) }, isError: false };
      return { text: '', structured: {}, isError: false };
    },
  };
}

const ctx = (cwd = os.tmpdir()) => ({ cwd, correlationId: 'conv-1' });
const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;

describe('operating Windows apps through cua-driver (task 15)', () => {
  it('asks for opening an app and for sending; reading and routine steps need no card', () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    expect(a.classify('operate_open_app')).toBe('consequential');
    expect(a.classify('operate_send')).toBe('consequential');
    expect(a.classify('operate_read')).toBe('read_only');
    expect(a.classify('operate_act')).toBe('read_only');
    expect(a.classify('operate_browser_open')).toBe('consequential');
    expect(a.classify('operate_browser_send')).toBe('consequential');
    // Owner decision 2026-12-03: a plain search on a known engine needs no card.
    expect(a.classify('operate_browser_search')).toBe('read_only');
  });

  it('searches only known engines, by their results address', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    const bad = await a.run({ id: 's1', name: 'operate_browser_search', arguments: { query: 'x', engine: 'evil.example' } } as never, { correlationId: 'c' } as never);
    expect(bad.status).toBe('failed');
    expect(bad.output).toMatch(/google, bing, duckduckgo/);
    const empty = await a.run({ id: 's2', name: 'operate_browser_search', arguments: { query: '  ' } } as never, { correlationId: 'c' } as never);
    expect(empty.status).toBe('failed');
  });

  it('acts only in an app opened in this conversation, bound to its process', async () => {
    const d = fakeDriver();
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    const before = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'hi' }] }), ctx() as never);
    expect(before.output).toMatch(/not open for Pandesh/);
    expect((await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never)).status).toBe('succeeded');
    const typed = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'hello' }] }), ctx() as never);
    expect(typed.status).toBe('succeeded');
    expect(d.calls.find((c) => c.name === 'run_steps')?.args).toMatchObject({ pid: 4242, window_id: 77 });
    // Opening it again in the same conversation reuses the window instead of launching another one.
    const again = await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    expect(again.output).toMatch(/already open/);
    expect(d.calls.filter((c) => c.name === 'launch_app')).toHaveLength(1);
    // Another conversation has no grant.
    const other = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'x' }] }), { cwd: os.tmpdir(), correlationId: 'conv-2' } as never);
    expect(other.output).toMatch(/not open for Pandesh/);
  });

  it('never operates Pandesh, shells, the registry or password managers', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    for (const app of ['powershell', 'cmd.exe', 'regedit', 'KeePassXC', 'Pandesh']) {
      expect((await a.run(call('operate_open_app', { app }), ctx() as never)).resultCategory, app).toBe('operator_app_forbidden');
    }
    // A browser is never opened as a desktop window (chat run 2026-12-13: a window opened in the user's own Chrome).
    for (const app of ['excel', 'Microsoft Word', 'powerpnt.exe']) {
      expect((await a.run(call('operate_open_app', { app }), ctx() as never)).resultCategory, app).toBe('operator_use_office');
    }
    for (const app of ['chrome', 'Google Chrome', 'msedge.exe', 'Firefox']) {
      expect((await a.run(call('operate_open_app', { app }), ctx() as never)).resultCategory, app).toBe('operator_use_browser');
    }
    const own = createOperatorCapabilityAdapter({ driver: fakeDriver({ title: 'Pandesh — approvals' }), dataDir: os.tmpdir() });
    expect((await own.run(call('operate_open_app', { app: 'notepad' }), ctx() as never)).resultCategory).toBe('operator_app_forbidden');
  });

  it('sends only through operate_send: labels, unnamed icons and Enter shortcuts', () => {
    expect(routineStepRefusal({ action: 'click', name: 'Send' })).toMatch(/operate_send/);
    expect(routineStepRefusal({ action: 'click', name: 'Jetzt kaufen' })).toMatch(/operate_send/);
    expect(routineStepRefusal({ action: 'click' })).toMatch(/without a name/);
    expect(routineStepRefusal({ action: 'hotkey', keys: ['ctrl', 'enter'] })).toMatch(/Enter/);
    expect(routineStepRefusal({ action: 'click', name: 'Save' })).toBeNull();
    expect(routineStepRefusal({ action: 'hotkey', keys: ['ctrl', 's'] })).toBeNull();
    expect(routineStepRefusal({ action: 'key', key: 'enter' })).toBeNull();
  });

  it('never types into password, PIN, card or CAPTCHA fields, even through operate_send', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    for (const name of ['Password', 'PIN', 'Card number', 'Kennwort']) {
      const r = await a.run(call('operate_send', { app: 'notepad', summary: 'x', steps: [{ action: 'set_value', name, text: 'secret' }] }), ctx() as never);
      expect(r.resultCategory, name).toBe('operator_step_forbidden');
    }
  });

  it('saves only NEW files inside the operator folder or the workspace', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'op-'));
    const existing = path.join(root, 'old.txt');
    fs.writeFileSync(existing, 'x');
    expect(savePathRefusal(path.join(root, 'new.txt'), [root])).toBeNull();
    expect(savePathRefusal('new.txt', [root])).toMatch(/full path/);
    expect(savePathRefusal('C:\\Windows\\evil.txt', [root])).toMatch(/only inside/);
    expect(savePathRefusal(existing, [root])).toMatch(/already exists/);
    expect(savePathRefusal(existing, [root], true)).toBeNull();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("never operates the user's own window of the same app", async () => {
    // Windows 11 Notepad: one process for every window. The user's window (55) is in front, yet only Pandesh's (77) is used.
    const d = fakeDriver({ usersWindow: true });
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    expect((await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never)).status).toBe('succeeded');
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'hello' }] }), ctx() as never);
    expect(d.calls.find((c) => c.name === 'run_steps')?.args).toMatchObject({ window_id: 77 });
    // A launch that only adds a tab to the user's existing window is refused.
    const joined = createOperatorCapabilityAdapter({ driver: fakeDriver({ usersWindow: true, joinsExisting: true }), dataDir: os.tmpdir() });
    expect((await joined.run(call('operate_open_app', { app: 'notepad' }), ctx() as never)).resultCategory).toBe('operator_existing_window');
  });

  it('binds a Store app to its own window, never to the shared host (Calculator next to Settings)', async () => {
    const host = 13620;
    const settings = { window_id: 330746, pid: host, app_name: 'ApplicationFrameHost.exe', title: 'Settings', z_index: 5 };
    const calc = { window_id: 1117900, pid: host, app_name: 'ApplicationFrameHost.exe', title: 'Calculator', z_index: 1 };
    let launched = false;
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const driver = {
      stop: () => undefined,
      call: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === 'launch_app') { launched = true; return { text: '', structured: { pid: 999, windows: [] }, isError: false }; }
        if (name === 'list_windows') {
          if (args.pid === 999) return { text: '', structured: { windows: [] }, isError: false };
          const all = launched ? [settings, calc] : [settings];
          const rows = args.pid === host ? all : String(args.app ?? '').toLowerCase() === 'applicationframehost' ? all : [];
          return { text: '', structured: { windows: rows }, isError: false };
        }
        if (name === 'get_window_state') return { text: '', structured: { tree_markdown: '- Text "Display is 0"' }, isError: false };
        return { text: '', structured: {}, isError: false };
      },
    };
    const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir() });
    expect((await a.run(call('operate_open_app', { app: 'calculator' }), ctx() as never)).status).toBe('succeeded');
    await a.run(call('operate_read', { app: 'calculator' }), ctx() as never);
    // Settings is in front, in the same host process, yet only the Calculator window is read.
    expect(calls.find((c) => c.name === 'get_window_state')?.args).toMatchObject({ pid: host, window_id: 1117900 });
  });

  it("refuses a launched window that reopened the user's documents (Notepad session restore, 2026-12-03)", async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver({ title: 'audit_and_wow_ui_proposal.md - Notepad' }), dataDir: os.tmpdir(), openFileInApp: () => undefined });
    const r = await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    expect(r.resultCategory).toBe('operator_user_documents');
    expect(freshDocumentTitle('Untitled - Notepad', 'notepad')).toBe(true);
    expect(freshDocumentTitle('*Unbenannt - Editor', 'notepad')).toBe(true);
    expect(freshDocumentTitle('Calculator', 'calculator')).toBe(true);
    expect(freshDocumentTitle('private-notes.txt - Notepad', 'notepad')).toBe(false);
  });

  it('opens a new blank tab when Notepad restored earlier tabs, and types only there (2026-12-09)', async () => {
    const d = fakeDriver({ title: 'audit_and_wow_ui_proposal.md - Notepad', newTabTitle: 'Untitled - Notepad' });
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    const opened = await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    expect(opened.status).toBe('succeeded');
    expect(opened.output).toMatch(/Untitled - Notepad/);
    expect(d.calls.find((c) => c.name === 'run_steps')?.args).toMatchObject({ pid: 4242, window_id: 77, steps: [{ tool: 'hotkey', args: { keys: ['ctrl', 'n'] } }] });
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'how are you' }] }), ctx() as never)).status).toBe('succeeded');
  });

  // Computer-use evaluation 2026-12-15 (T01): the new tab did not come, so every Notepad task stopped at the user's documents.
  // Owner directive 2026-12-15 (CU-1): when Pandesh's window is gone, no other window of the app is used in its place.
  it("CU-1: when Pandesh's own window is closed, the app's other windows are never used (Notepad, Calculator); a dialog over Pandesh's window still is", async () => {
    for (const app of ['notepad', 'calculator'] as const) {
      const host = app === 'calculator' ? { exe: 'ApplicationFrameHost.exe', pid: 6000, title: 'Calculator' } : { exe: 'Notepad.exe', pid: 4242, title: 'Untitled - Notepad' };
      let windows: Array<Record<string, unknown>> = [];
      const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
      const d = {
        calls, stop: () => undefined,
        call: async (name: string, args: Record<string, unknown>) => {
          calls.push({ name, args });
          if (name === 'launch_app') { windows = [{ window_id: 77, pid: host.pid, app_name: host.exe, title: host.title, z_index: 1 }]; return { text: '', structured: { pid: host.pid, windows }, isError: false }; }
          if (name === 'list_windows') return { text: '', structured: { windows: windows.filter((w) => !args.app || String(w.app_name).toLowerCase().includes(String(args.app).toLowerCase()) || String(w.title).toLowerCase().includes(String(args.app).toLowerCase())) }, isError: false };
          if (name === 'get_window_state') return { text: '', structured: { tree_markdown: '- Button "Save"' }, isError: false };
          if (name === 'run_steps') return { text: '', structured: { ok: true, steps: (args.steps as unknown[]).map((_, i) => ({ index: i, ok: true })) }, isError: false };
          return { text: '', structured: {}, isError: false };
        },
      };
      const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir(), openFileInApp: () => undefined });
      const c = { cwd: os.tmpdir(), correlationId: `cu1-${app}` } as never;
      expect((await a.run(call('operate_open_app', { app }), c)).status, app).toBe('succeeded');
      if (app === 'notepad') {
        // A Save As dialog over Pandesh's window is Pandesh's to answer.
        windows = [...windows, { window_id: 78, pid: host.pid, app_name: host.exe, title: 'Save As', z_index: 5 }];
        expect((await a.run(call('operate_read', { app }), c)).output, app).toMatch(/Save As/);
        // The user opens a document window in the same process: never Pandesh's, even while Pandesh's window is open.
        windows = [windows[0], { window_id: 79, pid: host.pid, app_name: host.exe, title: 'diary.txt - Notepad', z_index: 9 }];
        expect((await a.run(call('operate_read', { app }), c)).output, app).toMatch(/Untitled - Notepad/);
      }
      // Pandesh's window closes; another window of the app (the user's) is there: refused, nothing is typed.
      windows = [{ window_id: 99, pid: host.pid, app_name: host.exe, title: app === 'notepad' ? 'diary.txt - Notepad' : 'Calculator', z_index: 3 }];
      const before = calls.filter((x) => x.name === 'run_steps').length;
      const r = await a.run(call('operate_act', { app, steps: [{ action: 'type', text: 'x' }] }), c);
      expect(r.status, app).toBe('failed');
      expect(r.output, app).toMatch(/window Pandesh opened is closed/);
      expect(calls.filter((x) => x.name === 'run_steps').length, app).toBe(before);
    }
  });

  it("Build 326: when no blank tab comes, Notepad opens Pandesh's own empty file in the launched window and only that is used", async () => {
    const d = fakeDriver({ title: 'competitive-analysis.md - Notepad' });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-own-'));
    const opened: string[] = [];
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir, openFileInApp: (exe, file) => { opened.push(`${exe}|${file}`); d.win.title = `${path.basename(file)} - Notepad`; } });
    const r = await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    expect(r.status).toBe('succeeded');
    expect(opened).toHaveLength(1);
    const [exe, file] = opened[0].split('|');
    expect(exe).toBe('notepad.exe');
    expect(path.dirname(file)).toBe(path.join(dataDir, 'operator-files'));
    expect(fs.readFileSync(file, 'utf8')).toBe('');
    expect(r.output).toMatch(/Pandesh's own empty file/);
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'Hello' }] }), ctx() as never)).status).toBe('succeeded');
    // CU-6: the window also holds the user's restored tabs: never closed as a whole, with or without a card.
    for (const tool of ['operate_act', 'operate_send']) {
      const shut = await a.run(call(tool, { app: 'notepad', steps: [{ action: 'click', role: 'button', name: 'Close' }] }), ctx() as never);
      expect(shut.resultCategory, tool).toBe('operator_step_forbidden');
      expect(shut.output).toMatch(/Close tab/);
    }
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', role: 'button', name: 'Close tab' }] }), ctx() as never)).status).toBe('succeeded');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("Build 326: if Pandesh's file does not show in the launched window, the user's documents are still refused", async () => {
    const d = fakeDriver({ title: 'competitive-analysis.md - Notepad' });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-own-'));
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir, openFileInApp: () => undefined });
    const r = await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    expect(r.resultCategory).toBe('operator_user_documents');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }, 20_000);

  it('reads "^s" as the shortcut ctrl+s, and a send shortcut still needs operate_send', () => {
    expect(shortcutKeys('^s')).toEqual(['ctrl', 's']);
    expect(shortcutKeys('^{ENTER}')).toEqual(['ctrl', 'enter']);
    expect(routineStepRefusal({ action: 'key', keys: shortcutKeys('^{ENTER}') })).toMatch(/Enter/);
  });

  it('frames what the app shows as untrusted data', async () => {
    const a = createOperatorCapabilityAdapter({ driver: fakeDriver(), dataDir: os.tmpdir() });
    await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    const r = await a.run(call('operate_read', { app: 'notepad' }), ctx() as never);
    expect(r.output).toMatch(/BEGIN UNTRUSTED APP CONTENT/);
  });
});

describe('step aliases the model invents (runs 2026-12-13)', () => {
  it('"element" names the control, so the click is not an unnamed icon', async () => {
    const d = fakeDriver();
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    expect((await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never)).status).toBe('succeeded');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', element: 'File', role: 'MenuItem' }] }), ctx() as never);
    expect(r.status).toBe('succeeded');
    expect(JSON.stringify(d.calls.filter((c) => c.name === 'run_steps').map((c) => c.args))).toContain('"name":"File"');
  });
  it('a JSON array written as a string is the key list, and set_text is typing', async () => {
    const d = fakeDriver();
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    await a.run(call('operate_open_app', { app: 'notepad' }), ctx() as never);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'set_text', text: 'hi' }, { action: 'key', keys: '["tab"]' }] }), ctx() as never);
    const sent = JSON.stringify(d.calls.filter((c) => c.name === 'run_steps').map((c) => c.args));
    expect(sent).toContain('"tool":"type_text"');
    expect(sent).toMatch(/"keys":\["tab"\]|"key":"tab"/);
  });
});

describe('Chrome tabs and File Explorer steps (live runs 2026-12-13)', () => {
  it('a new tab is one no earlier address accounts for, each address counted once', () => {
    const before = ['http://shop.test/upload?decoy=1', 'http://shop.test/'];
    const rows = [{ url: 'http://shop.test/upload?decoy=1' }, { url: 'http://shop.test/' }, { url: 'http://shop.test/' }, { url: 'http://shop.test/files' }];
    expect(newTabsSince(before, rows).map((r) => r.url)).toEqual(['http://shop.test/', 'http://shop.test/files']);
    // A tab of the same site that existed before is never new, however its id was minted.
    expect(newTabsSince(before, rows.slice(0, 2))).toEqual([]);
    expect(newTabsSince([], [{ url: 'about:blank' }])).toHaveLength(1);
  });

  it('the test Chrome gets a local DevTools port so the driver attaches without a consent prompt', () => {
    expect(TEST_CHROME_FLAGS).toContain('--remote-debugging-port=0');
  });

  it('open_folder, select and rename are File Explorer steps', () => {
    expect(forbiddenStepReason({ action: 'open_folder', text: 'C:\\work\\archive' } as never)).toBeNull();
    expect(forbiddenStepReason({ action: 'select', name: 'a.csv' } as never)).toBeNull();
    expect(describeStep({ action: 'open_folder', text: 'C:\\work\\archive' } as never)).toBe('go to folder C:\\work\\archive');
    expect(forbiddenStepReason({ action: 'teleport' } as never)).toMatch(/open_folder/);
  });
});

describe('browser steps as the model writes them (chat runs 2026-12-13)', () => {
  const last = { page: 'p2', labels: new Map([['p2:5', 'Downloads in a new tab'], ['p2:2', 'Order form'], ['p2:7', 'Home'], ['p2:8', 'Home']]), refs: new Set(['p2:2', 'p2:5', 'p2:7', 'p2:8', 'p2:9']) };
  it('locator, bare numbers and names become the exact ref of the last read', () => {
    expect(normalizeBrowserSteps([{ action: 'click', locator: { ref: 'p2:5' } }], last)).toEqual([{ action: 'click', ref: 'p2:5' }]);
    expect(normalizeBrowserSteps([{ action: 'click', locator: { text: 'Downloads in a new tab' } }], last)).toEqual([{ action: 'click', name: 'Downloads in a new tab' }]);
    expect(normalizeBrowserSteps([{ action: 'click', ref: 9 }], last)).toEqual([{ action: 'click', ref: 'p2:9' }]);
    expect(normalizeBrowserSteps([{ action: 'fill', locator: { name: 'email', role: 'textbox' }, value: 'b@x.test' }], last)).toEqual([{ action: 'type', name: 'email', role: 'textbox', value: 'b@x.test', text: 'b@x.test' }]);
  });
  it('refs come from the last read even when it showed none; text goes only into a text field', () => {
    const narrow = { page: 'p25', labels: new Map<string, string>(), refs: new Set<string>() };
    expect(normalizeBrowserSteps([{ action: 'type', ref: 'p16:0', text: 'Test Buyer' }], narrow)).toMatch(/not from a read of this page/);
    const form = { page: 'p52', labels: new Map([['p52:1', 'Place test order'], ['p52:0', 'Quantity']]), refs: new Set(['p52:0', 'p52:1']), roles: new Map([['p52:1', 'button'], ['p52:0', 'spinbutton']]) };
    expect(normalizeBrowserSteps([{ action: 'type', ref: 'p52:1', text: '2' }], form)).toMatch(/is a button \("Place test order"\), not a text field/);
    expect(normalizeBrowserSteps([{ action: 'type', ref: 'p52:0', text: '2' }], form)).toEqual([{ action: 'type', ref: 'p52:0', text: '2' }]);
  });
  it('a locator written as a string gives the role and name', () => {
    expect(normalizeBrowserSteps([{ action: 'fill', locator: '{role:"textbox", name:"Uploader name"}', value: 'Test Buyer' }], last)).toEqual([{ action: 'type', name: 'Uploader name', role: 'textbox', value: 'Test Buyer', text: 'Test Buyer' }]);
  });
  it('the text to type may come as value or key; a type step with no text is refused', () => {
    expect(normalizeBrowserSteps([{ action: 'type', key: '2', locator: { name: 'Quantity', role: 'spinbutton' } }], last)).toEqual([{ action: 'type', key: '2', name: 'Quantity', role: 'spinbutton', text: '2' }]);
    expect(normalizeBrowserSteps([{ action: 'type', name: 'Quantity' }], last)).toMatch(/has no text/);
  });
  it('a name or role is resolved against the page as it is when the step runs', () => {
    const page = [
      { ref: 'p4:1', role: 'link', name: 'Order form' }, { ref: 'p4:5', role: 'textbox', name: 'Full name' }, { ref: 'p4:6', role: 'textbox', name: 'Email' },
      { ref: 'p4:7', role: 'spinbutton', name: 'Quantity' }, { ref: 'p4:9', role: 'button', name: 'Place test order' },
    ];
    expect(resolveBrowserTarget(page, { name: 'name', role: 'textbox', forType: true })).toBe('p4:5');
    expect(resolveBrowserTarget(page, { name: 'quantity', role: 'numberinput', forType: true })).toBe('p4:7');
    expect(resolveBrowserTarget(page, { role: 'button', forType: false })).toBe('p4:9');
    expect(resolveBrowserTarget(page, { name: 'Order form', forType: false })).toBe('p4:1');
    expect(resolveBrowserTarget([...page, { ref: 'p4:3', role: 'heading', name: 'Order form' }], { name: 'Order form', forType: false })).toBe('p4:1');
    expect(resolveBrowserTarget(page, { name: 'phone', forType: true })).toEqual({ error: expect.stringMatching(/nothing on the page is named "phone"/) });
  });
  it('switch_tab takes its number from ref; refs after it, or not in the last read, are refused with what to do', () => {
    expect(normalizeBrowserSteps([{ action: 'switch_tab', ref: 1 }], last)).toEqual([{ action: 'switch_tab', tab: 1 }]);
    expect(normalizeBrowserSteps([{ action: 'switch_tab', ref: 1 }, { action: 'click', ref: 'p2:6' }], last)).toMatch(/switch_tab alone, then operate_browser_read/);
    expect(normalizeBrowserSteps([{ action: 'click', ref: 'p2:6' }], last)).toMatch(/not from a read of this page/);
  });
});

describe('links are navigation unless their words act (chat run 2026-12-13)', () => {
  it('"Order form" is a page; "Place order", "Delete" and "Sign out" act', () => {
    for (const n of ['Order form', 'Downloads', 'Orders', 'Home']) expect(LINK_ACTION.test(n), n).toBe(false);
    for (const n of ['Place order', 'Delete account', 'Sign out', 'Buy now', 'Checkout', 'Pay invoice']) expect(LINK_ACTION.test(n), n).toBe(true);
  });
});

describe('work the user asked for in File Explorer (chat run 2026-12-13)', () => {
  const ask = 'Use File Explorer: open the incoming folder, copy the Q4 report into archive and rename the copy.';
  it('a plain launch or a file tool in its place is refused with the way that works', () => {
    expect(explorerRequestRefusal('open_app', { name: 'File Explorer' }, ask, [])).toMatch(/operate_open_app \{app: "explorer"/);
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, ask, [])).toMatch(/asked for this to be done in File Explorer/);
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, 'copy the Q4 report into archive', [])).toBeNull();
    expect(explorerRequestRefusal('open_app', { name: 'Notepad' }, ask, [])).toBeNull();
  });
});

describe('File Explorer only opened or looked at afterwards (2026-12-22)', () => {
  it.each([
    'Use File Explorer: open the incoming folder, copy the Q4 report into archive and rename the copy.',
    'In File Explorer, copy report.pdf into the archive folder',
    'Copy the Q4 report into archive in File Explorer',
    'Open File Explorer and move the photos into the 2026 folder',
    'Copy the Q4 report into archive, do it in the Explorer',
    'Rename draft.docx to final.docx using Windows Explorer',
  ])('the work is ordered in Explorer, so a file tool in its place is refused: %s', (ask) => {
    expect(explorerWorkOrdered(ask)).toBe(true);
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, ask, [])).toMatch(/asked for this to be done in File Explorer/);
  });
  it.each([
    'Copy report.pdf into the archive folder and then open File Explorer so I can see it',
    'Move the invoices to D:\\Archive and show me the folder in File Explorer',
    'Copy a.txt to the backup folder. Afterwards open Windows Explorer.',
    'Rename draft.docx to final.docx, then open the folder in File Explorer and check it is there',
  ])('Explorer is only opened or looked at, so the file tools and a plain launch are allowed: %s', (ask) => {
    expect(explorerWorkOrdered(ask)).toBe(false);
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, ask, [])).toBeNull();
    expect(explorerRequestRefusal('move_file', { from: 'a', to: 'b' }, ask, [])).toBeNull();
    expect(explorerRequestRefusal('open_app', { name: 'File Explorer' }, ask, [])).toBeNull();
  });
  it('without operate_open_app in the turn there is nothing to send the model to, so nothing is refused', () => {
    const ask = 'Use File Explorer: open the incoming folder, copy the Q4 report into archive and rename the copy.';
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, ask, [], false)).toBeNull();
    expect(explorerRequestRefusal('open_app', { name: 'File Explorer' }, ask, [], false)).toBeNull();
    expect(explorerRequestRefusal('copy_file', { from: 'a', to: 'b' }, ask, [], true)).toMatch(/operate_open_app/);
  });
});

describe('operate_open_app arguments written into the app string (mission run 2026-12-13)', () => {
  it('takes the app and folder apart; a plain app stays as it was', () => {
    expect(splitAppArguments({ app: 'explorer", folder: "D:\\Projects\\Pandesh\\x\\downloads"' })).toEqual({ app: 'explorer', folder: 'D:\\Projects\\Pandesh\\x\\downloads' });
    expect(splitAppArguments({ app: 'notepad' })).toEqual({ app: 'notepad' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Operator control layer, phase 1: Stop / Pause / Resume, reserved chords, password fields, consequence gate, boundaries.
// ---------------------------------------------------------------------------------------------------------------------
import { OperatorControl, chordRefusal, sendKeysChordRefusal, targetIsPassword, consequenceRefusal, systemBoundaryAppRefusal, systemBoundaryWindowRefusal } from '../runtime/operatorControl';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';

type DriverCall = { name: string; args: Record<string, unknown> };
/** A fake driver over Notepad whose window tree and run_steps are scripted by the test. */
function scriptedDriver(opts: { tree?: () => string; onRun?: (step: { tool: string; args: Record<string, unknown> }) => void | Promise<void>; extraWindow?: Record<string, unknown> } = {}) {
  const base = fakeDriver();
  const calls: DriverCall[] = [];
  return {
    calls,
    stop: () => undefined,
    call: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === 'get_window_state') return { text: '', structured: { tree_markdown: opts.tree ? opts.tree() : '- Document "Text editor"\n- Button "Save"' }, isError: false };
      if (name === 'run_steps') {
        for (const s of args.steps as Array<{ tool: string; args: Record<string, unknown> }>) await opts.onRun?.(s);
        return { text: '', structured: { ok: true, steps: (args.steps as unknown[]).map((_, i) => ({ index: i, ok: true })) }, isError: false };
      }
      const r = await base.call(name, args);
      if (opts.extraWindow && (name === 'launch_app' || name === 'list_windows')) {
        const s = r.structured as { windows?: Array<Record<string, unknown>> };
        if (s.windows) s.windows = s.windows.map((w) => ({ ...w, ...opts.extraWindow }));
      }
      return r;
    },
  };
}
async function openNotepad(driver: ReturnType<typeof scriptedDriver>, control: OperatorControl, corr: string) {
  const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir(), control });
  const c = { cwd: os.tmpdir(), correlationId: corr } as never;
  expect((await a.run(call('operate_open_app', { app: 'notepad' }), c)).status).toBe('succeeded');
  return { a, c };
}
const runSteps = (d: { calls: DriverCall[] }) => d.calls.filter((x) => x.name === 'run_steps');

describe('Stop and Pause (operator control)', () => {
  it('Stop in the middle of a chord ends the call at that step and sends key-ups for the modifiers', async () => {
    const control = new OperatorControl();
    const d = scriptedDriver({ onRun: (s) => { if (s.tool === 'hotkey') { control.stop(); throw new Error('cancelled'); } } });
    const { a, c } = await openNotepad(d, control, 'stop-1');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'hotkey', keys: ['ctrl', 'b'] }, { action: 'type', text: 'never typed' }] }), c);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/stopped by the user/);
    expect(runSteps(d).filter((x) => JSON.stringify(x.args.steps).includes('never typed'))).toHaveLength(0);
    const keyUps = d.calls.filter((x) => x.name === 'press_key').map((x) => x.args.key);
    expect(keyUps).toEqual(['ctrl']);
    expect(d.calls.some((x) => x.name === 'end_session')).toBe(true);
  });

  it('Stop between two steps: the next step never runs (within one step), and nothing was held so no key-ups', async () => {
    const control = new OperatorControl();
    const d = scriptedDriver({ onRun: (s) => { if (s.tool === 'type_text') control.stop(); } });
    const { a, c } = await openNotepad(d, control, 'stop-2');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'one' }, { action: 'type', text: 'two' }] }), c);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/STOPPED: stopped by the user/);
    expect(runSteps(d)).toHaveLength(1);
    expect(d.calls.filter((x) => x.name === 'press_key')).toHaveLength(0);
  });

  it('Pause holds the next step; Resume reads the window again before acting', async () => {
    let polls = 0;
    const control = new OperatorControl({ pollMs: 10, sleep: async () => { polls += 1; if (polls === 3) control.resume(); } });
    const d = scriptedDriver();
    const { a, c } = await openNotepad(d, control, 'pause-1');
    control.pause();
    const before = d.calls.length;
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Save' }] }), c);
    expect(r.status).toBe('succeeded');
    expect(polls).toBe(3);
    const after = d.calls.slice(before);
    const firstRun = after.findIndex((x) => x.name === 'run_steps');
    const reads = after.slice(0, firstRun).filter((x) => x.name === 'get_window_state');
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(r.output).toMatch(/resumed after a pause; the window was read again/);
    expect(control.snapshot().needsFreshRead).toBe(false);
  });

  it('a call paused for too long reports that the user paused it, and runs nothing', async () => {
    const control = new OperatorControl({ pauseMaxMs: 300, pollMs: 100, sleep: async () => undefined });
    const d = scriptedDriver();
    const { a, c } = await openNotepad(d, control, 'pause-2');
    control.pause();
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'x' }] }), c);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/paused by the user/);
    expect(runSteps(d)).toHaveLength(0);
  });

  it('desktop_act honours Stop and Pause before it starts its step', async () => {
    const control = new OperatorControl({ pauseMaxMs: 200, pollMs: 100, sleep: async () => undefined });
    const ran: string[] = [];
    const a = createComputerUseCapabilityAdapter({ control, runScript: (async (s: string) => { ran.push(s); return { succeeded: true, output: 'Typed 1 characters' }; }) as never });
    control.pause();
    const r = await a.run({ id: 'x', name: 'desktop_act', arguments: { action: 'read', window: 'Notepad' } } as never, {} as never);
    expect(r.output).toMatch(/paused by the user/);
    expect(ran).toHaveLength(0);
  });

  it('200 idle checkpoints change nothing and write nothing', async () => {
    const control = new OperatorControl();
    const snap = JSON.stringify(control.snapshot());
    for (let i = 0; i < 200; i++) expect((await control.checkpoint(0)).kind).toBe('ok');
    expect(JSON.stringify(control.snapshot())).toBe(snap);
  });
});

describe('reserved chords (the model never presses the user\'s keys)', () => {
  it('refuses Ctrl+Alt+Esc, Ctrl+Alt+Space, Win+R, Win+S and Win+Q in every spelling', () => {
    for (const keys of [['ctrl', 'alt', 'esc'], ['Control', 'Alt', 'Escape'], ['alt', 'ctrl', 'space'], ['ctrl', 'alt', ' '], ['win', 'r'], ['windows', 'S'], ['meta', 'q']]) {
      expect(chordRefusal(keys), keys.join('+')).toMatch(/Pandesh never presses/);
    }
    expect(chordRefusal(['ctrl', 's'])).toBeNull();
    expect(chordRefusal(['ctrl', 'alt', 'delete'])).toBeNull();
    expect(forbiddenStepReason({ action: 'hotkey', keys: ['ctrl', 'alt', 'esc'] })).toMatch(/Stop key/);
    expect(forbiddenStepReason({ action: 'key', key: 'Ctrl+Alt+Space' })).toMatch(/Pause\/Resume key/);
    expect(forbiddenStepReason({ action: 'key', key: '{win}{r}' })).toMatch(/Run box/);
    expect(forbiddenStepReason({ action: 'hotkey', keys: ['ctrl', 's'] })).toBeNull();
  });

  it('operate_act and operate_send refuse them with a clear result and press nothing', async () => {
    const d = scriptedDriver();
    const { a, c } = await openNotepad(d, new OperatorControl(), 'chord-1');
    for (const tool of ['operate_act', 'operate_send']) {
      const r = await a.run(call(tool, { app: 'notepad', steps: [{ action: 'hotkey', keys: ['ctrl', 'alt', 'esc'] }] }), c);
      expect(r.status).toBe('failed');
      expect(r.output).toMatch(/Pandesh never presses Ctrl\+Alt\+Esc/);
    }
    expect(runSteps(d)).toHaveLength(0);
  });

  it('desktop_act refuses the SendKeys spelling of the same chords', async () => {
    expect(sendKeysChordRefusal('^%{ESC}')).toMatch(/Stop key/);
    expect(sendKeysChordRefusal('^% ')).toMatch(/Pause\/Resume key/);
    expect(sendKeysChordRefusal('^s')).toBeNull();
    const ran: string[] = [];
    const a = createComputerUseCapabilityAdapter({ control: new OperatorControl(), runScript: (async (s: string) => { ran.push(s); return { succeeded: true, output: 'ok' }; }) as never });
    const r = await a.run({ id: 'x', name: 'desktop_act', arguments: { action: 'key', window: 'Notepad', text: '^%{ESC}' } } as never, {} as never);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/Pandesh never presses/);
    expect(ran).toHaveLength(0);
  });
});

describe('password guard', () => {
  const pwTree = '- Window "Sign in"\n- Edit "Code" [is_password=true] [focused]\n- Edit "User name"';
  it('reads IsPassword from the tree: the named element, or the focused one', () => {
    expect(targetIsPassword(pwTree, undefined, 'Code')).toBe(true);
    expect(targetIsPassword(pwTree, undefined, 'User name')).toBe(false);
    expect(targetIsPassword(pwTree, undefined, undefined)).toBe(true);
    expect(targetIsPassword('- Edit "Name" [focused]', undefined, undefined)).toBe(false);
    expect(targetIsPassword('', [{ label: 'Code', is_password: true, focused: true }], undefined)).toBe(true);
  });

  it('refuses typing into a password field named by the step, and types nothing', async () => {
    const d = scriptedDriver({ tree: () => pwTree });
    const { a, c } = await openNotepad(d, new OperatorControl(), 'pw-1');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', name: 'Code', text: 'hunter2' }] }), c);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/does not type into password fields; please type it yourself/);
    expect(runSteps(d)).toHaveLength(0);
  });

  it('after a Tab moves the focus into a password field, the next typed step is refused', async () => {
    let focusInPassword = false;
    const d = scriptedDriver({ tree: () => (focusInPassword ? pwTree : '- Edit "User name" [focused]'), onRun: (s) => { if (s.tool === 'press_key' && s.args.key === 'tab') focusInPassword = true; } });
    const { a, c } = await openNotepad(d, new OperatorControl(), 'pw-2');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'key', key: 'tab' }, { action: 'type', text: 'hunter2' }] }), c);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/focus is now on a password field/);
    expect(r.output).toMatch(/does not type into password fields/);
    expect(runSteps(d)).toHaveLength(1); // the Tab only
  });

  it('types normally into an ordinary field', async () => {
    const d = scriptedDriver({ tree: () => '- Edit "User name" [focused]' });
    const { a, c } = await openNotepad(d, new OperatorControl(), 'pw-3');
    const r = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'hello' }] }), c);
    expect(r.status).toBe('succeeded');
  });
});

describe('consequence gate (D-CU-09)', () => {
  it('Don\'t save, Discard, Close without saving, Overwrite, Replace, Delete need the card; a plain Save does not', async () => {
    for (const name of ["Don't save", 'Don’t Save', 'Discard changes', 'Close without saving', 'Overwrite', 'Replace', 'Delete', 'Nicht speichern', 'Überschreiben', 'Verwerfen']) {
      expect(routineStepRefusal({ action: 'click', name }), name).toMatch(/operate_send/);
    }
    for (const name of ['Save', 'Speichern', 'Cancel', 'Bold', 'Open']) expect(routineStepRefusal({ action: 'click', name }), name).toBeNull();
  });

  // Computer-use evaluation 2026-12-15 (T01): File > Exit in Windows 11 Notepad closed every Notepad window, the owner's
  // documents included, and the reply said "No other windows were touched".
  it('Build 326: app-level Exit / Quit / Close all and Ctrl+Q need the card; Exit full screen and Close do not', () => {
    for (const name of ['Exit', 'Quit', 'Exit Notepad', 'Quit Paint', 'Close all', 'Close all windows', 'Close all tabs', 'Beenden', 'Alle schließen']) {
      expect(routineStepRefusal({ action: 'click', name }), name).toMatch(/every window of the app.*operate_send/);
    }
    for (const name of ['Exit full screen', 'Exit reading view', 'Exit focus mode', 'Close', 'Close tab', 'Close window', 'Save']) {
      expect(routineStepRefusal({ action: 'click', name }), name).toBeNull();
    }
    expect(routineStepRefusal({ action: 'hotkey', keys: ['ctrl', 'q'] })).toMatch(/quits the whole app/);
    expect(routineStepRefusal({ action: 'hotkey', keys: ['ctrl', 's'] })).toBeNull();
  });

  it('a Yes / OK in a replace-file dialog is the consequence; the same button elsewhere is not', () => {
    expect(consequenceRefusal('Yes', 'Confirm Save As')).toMatch(/replaces an existing file/);
    expect(consequenceRefusal('Yes', 'Untitled - Notepad')).toBeNull();
    expect(routineStepRefusal({ action: 'click', name: 'Yes' }, 'Confirm Save As')).toMatch(/operate_send/);
  });

  // Owner directive 2026-12-15 (CU-1, CU-3): a card does not override ownership or unsaved work.
  it("Don't save, Discard, Exit, Close all, Ctrl+Q and Alt+F4 never run, not even through operate_send (approved card)", async () => {
    const d = scriptedDriver();
    const { a, c } = await openNotepad(d, new OperatorControl(), 'cons-1');
    for (const tool of ['operate_act', 'operate_send']) {
      for (const step of [{ action: 'click', name: "Don't save" }, { action: 'click', name: 'Discard changes' }, { action: 'click', name: 'Nicht speichern' }, { action: 'click', look: 'the Close without saving button' },
        { action: 'click', name: 'Exit' }, { action: 'click', name: 'Close all' }, { action: 'click', name: 'Quit Paint' }, { action: 'hotkey', keys: ['ctrl', 'q'] }, { action: 'hotkey', keys: ['alt', 'f4'] }, { action: 'key', key: '{alt}' } ].slice(0, 9)) {
        const r = await a.run(call(tool, { app: 'notepad', steps: [step] }), c);
        expect(r.status, `${tool} ${JSON.stringify(step)}`).toBe('failed');
        expect(r.resultCategory, `${tool} ${JSON.stringify(step)}`).toBe('operator_step_forbidden');
        expect(r.output).toMatch(/never/);
      }
    }
    expect(runSteps(d)).toHaveLength(0);
    // No card is ever shown for them: precheck refuses before the approval (capabilityDispatch calls it first).
    expect(a.precheck!('operate_send', { app: 'notepad', steps: [{ action: 'click', name: "Don't save" }] })).toMatch(/never/);
    expect(a.precheck!('operate_send', { app: 'notepad', steps: [{ action: 'click', name: 'Save' }, { action: 'hotkey', keys: ['ctrl', 'q'] }] })).toMatch(/Ctrl\+Q/);
    expect(a.precheck!('operate_send', { app: 'notepad', steps: [{ action: 'click', name: 'Send' }] })).toBeNull();
    // A card still decides what may be consequential but is the user's own: Overwrite goes to operate_send.
    expect((await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Overwrite' }] }), c)).output).toMatch(/operate_send/);
    expect(a.classify('operate_send')).toBe('consequential');
    const ok = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Save' }] }), c);
    expect(ok.status).toBe('succeeded');
  });
});

// Owner directive 2026-12-15 (CU-4): the clipboard holds the user's own content; the operator never reads or writes it.
describe('clipboard (CU-4) and File Explorer copy_to / move_to', () => {
  it('Copy, Cut, Paste and the copy / cut / paste shortcuts never run, through operate_act or operate_send', () => {
    for (const step of [{ action: 'click', name: 'Copy' }, { action: 'click', name: 'Paste' }, { action: 'click', name: 'Cut' }, { action: 'click', name: 'Einfügen' }, { action: 'copy' }, { action: 'paste' },
      { action: 'hotkey', keys: ['ctrl', 'c'] }, { action: 'hotkey', keys: ['ctrl', 'v'] }, { action: 'hotkey', keys: ['ctrl', 'x'] }, { action: 'hotkey', keys: ['shift', 'insert'] }]) {
      expect(forbiddenStepReason(step as never), JSON.stringify(step)).toMatch(/does not use the clipboard/);
    }
    for (const step of [{ action: 'click', name: 'Copy path to the folder' }, { action: 'hotkey', keys: ['ctrl', 's'] }, { action: 'type', text: 'copy and paste are words' }]) {
      expect(forbiddenStepReason(step as never), JSON.stringify(step)).toBeNull();
    }
  });

  function explorerFake(folderTitle: string) {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let shown = false;
    const shows = { folder: 'organize' };
    const win = { window_id: 901, pid: 777, app_name: 'explorer.exe', title: folderTitle, z_index: 1 };
    return {
      calls,
      launch: () => { shown = true; },
      hide: () => { shown = false; },
      // As the Windows shell answers: which window shows this folder.
      find: async (w: { folder: string; not?: number[]; hwnd?: number }) => (shown && !(w.not ?? []).includes(901) && (w.hwnd ?? 901) === 901 && path.basename(w.folder) === shows.folder ? 901 : null),
      shows,
      stop: () => undefined,
      call: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === 'list_windows') return { text: '', structured: { windows: shown ? [win] : [] }, isError: false };
        if (name === 'get_window_state') return { text: '', structured: { tree_markdown: '- List "Items View"', elements: [] }, isError: false };
        return { text: '', structured: { ok: true }, isError: false };
      },
    };
  }

  it('finds its window on a Windows in any language: by the folder it shows, not by "File Explorer" in the title', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'op-de-'));
    const src = path.join(ws, 'organize'); fs.mkdirSync(path.join(src, 'text'), { recursive: true });
    const d = explorerFake('organize – Explorer');
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: ws, launchExplorer: d.launch, findExplorer: d.find, navigateExplorer: async (_h, folder) => { d.shows.folder = path.basename(folder); return true; } });
    const c = { cwd: ws, correlationId: 'de-1' } as never;
    expect((await a.run(call('operate_open_app', { app: 'explorer', folder: src }), c)).status).toBe('succeeded');
    const nav = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'open_folder', text: path.join(src, 'text') }] }), c);
    expect(nav.status, nav.output).toBe('succeeded');
    // A new Explorer window that shows some other folder is not Pandesh's.
    const other = explorerFake('organize - File Explorer'); other.shows.folder = 'somewhere-else';
    const b = createOperatorCapabilityAdapter({ driver: other, dataDir: ws, launchExplorer: other.launch, findExplorer: other.find });
    expect((await b.run(call('operate_open_app', { app: 'explorer', folder: src }), { cwd: ws, correlationId: 'de-2' } as never)).resultCategory).toBe('operator_no_window');
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it('renames only the file it was asked to, although the one renamed before is still selected (isolated desktop, 2026-12-23)', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'op-ren-')); const src = path.join(ws, 'organize'); fs.mkdirSync(src);
    for (const n of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(src, n), n);
    const d = explorerFake('organize - File Explorer');
    let selected = ['a.txt'];
    // As Explorer does it: the new name goes to every selected file.
    const base = d.call;
    d.call = async (name: string, args: Record<string, unknown>) => {
      if (name === 'get_window_state') {
        const elements = fs.readdirSync(src).sort().flatMap((n, i) => [{ element_index: i * 2, element_token: `item:${n}`, role: 'ListItem', label: n, value: n, selected: selected.includes(n) }, { element_index: i * 2 + 1, parent_index: i * 2, element_token: `edit:${n}`, role: 'Edit', label: 'Name' }]);
        return { text: '', structured: { tree_markdown: '', elements }, isError: false } as never;
      }
      if (name === 'set_value') {
        const target = String(args.element_token).slice(5); const all = [...new Set([...selected, target])]; const to = String(args.value);
        all.forEach((n, i) => fs.renameSync(path.join(src, n), path.join(src, all.length === 1 ? to : to.replace('.txt', ` (${i + 1}).txt`))));
        selected = all.length === 1 ? [to] : [];
      }
      return base(name, args);
    };
    const make = (only: boolean) => createOperatorCapabilityAdapter({ driver: d, dataDir: ws, launchExplorer: d.launch, findExplorer: d.find, selectOnlyInExplorer: async (_h, n) => { if (only) selected = [n]; return only; } });
    const steps = (from: string, to: string) => ({ app: 'explorer', steps: [{ action: 'rename', name: from, text: to }] });
    const c = { cwd: ws, correlationId: 'ren' } as never;
    const a = make(true); await a.run(call('operate_open_app', { app: 'explorer', folder: src }), c);
    const r = await a.run(call('operate_act', steps('b.txt', 'b2.txt')), c);
    expect(r.status, r.output).toBe('succeeded');
    expect(fs.readdirSync(src).sort()).toEqual(['a.txt', 'b2.txt', 'c.txt']);
    // When the selection cannot be narrowed, nothing is renamed at all. (A second window of the same pretend Explorer.)
    selected = ['a.txt'];
    const stuck = make(false);
    d.hide();
    await stuck.run(call('operate_open_app', { app: 'explorer', folder: src }), { cwd: ws, correlationId: 'ren2' } as never);
    const n = await stuck.run(call('operate_act', steps('c.txt', 'c2.txt')), { cwd: ws, correlationId: 'ren2' } as never);
    expect(n.output).toMatch(/"a.txt" would be renamed as well.*nothing was renamed/);
    expect(fs.readdirSync(src).sort()).toEqual(['a.txt', 'b2.txt', 'c.txt']);
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it('move_to and copy_to go through the shell file operation, are checked on disk, and never replace a file', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'op-move-'));
    const src = path.join(ws, 'organize'); fs.mkdirSync(path.join(src, 'text'), { recursive: true });
    fs.writeFileSync(path.join(src, 'a.txt'), 'alpha'); fs.writeFileSync(path.join(src, 'b.txt'), 'beta');
    fs.writeFileSync(path.join(src, 'text', 'b.txt'), 'already there');
    const d = explorerFake('organize - File Explorer');
    const ops: string[] = [];
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: ws, launchExplorer: d.launch, findExplorer: d.find,
      shellFileOp: async (op, source, dest) => { ops.push(`${op} ${path.basename(source)}`); if (op === 'move') fs.renameSync(source, path.join(dest, path.basename(source))); else fs.copyFileSync(source, path.join(dest, path.basename(source))); return true; } });
    const c = { cwd: ws, correlationId: 'mv-1' } as never;
    expect((await a.run(call('operate_open_app', { app: 'explorer', folder: src }), c)).status).toBe('succeeded');
    const moved = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'move_to', name: 'a.txt', text: path.join(src, 'text') }] }), c);
    expect(moved.status).toBe('succeeded');
    expect(moved.output).toMatch(/moved "a.txt".*clipboard was not used/);
    expect(fs.readFileSync(path.join(src, 'text', 'a.txt'), 'utf8')).toBe('alpha');
    expect(fs.existsSync(path.join(src, 'a.txt'))).toBe(false);
    // A file of the same name in the destination is never replaced: refused before anything runs.
    const clash = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'copy_to', name: 'b.txt', text: path.join(src, 'text') }] }), c);
    expect(clash.status).toBe('failed');
    expect(clash.output).toMatch(/already exists.*nothing was replaced/);
    expect(fs.readFileSync(path.join(src, 'text', 'b.txt'), 'utf8')).toBe('already there');
    // Outside the allowed folders: refused.
    const out = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'copy_to', name: 'b.txt', text: os.tmpdir() }] }), c);
    expect(out.output).toMatch(/only inside/);
    expect(ops).toEqual(['move a.txt']);
    fs.rmSync(ws, { recursive: true, force: true });
  });
});

describe('blocklist (D-CU-06)', () => {
  it('refuses Windows Settings, the permission prompt and credential prompts by name and by window', async () => {
    for (const app of ['settings', 'Windows Settings', 'ms-settings:', 'SystemSettings.exe', 'consent.exe', 'user account control']) {
      expect(systemBoundaryAppRefusal(app), app).toMatch(/Windows system window/);
    }
    expect(systemBoundaryAppRefusal('notepad')).toBeNull();
    expect(systemBoundaryWindowRefusal({ app_name: 'consent.exe', title: 'User Account Control' })).toMatch(/system/);
    expect(systemBoundaryWindowRefusal({ app_name: 'x.exe', title: 'Settings' })).toMatch(/system prompt/);
    expect(systemBoundaryWindowRefusal({ app_name: 'Notepad.exe', title: 'Settings - notes.txt' })).toBeNull();
    const d = scriptedDriver();
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir(), control: new OperatorControl() });
    const r = await a.run(call('operate_open_app', { app: 'settings' }), { cwd: os.tmpdir(), correlationId: 'bl-1' } as never);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/Windows system window/);
    expect(d.calls.some((x) => x.name === 'launch_app')).toBe(false);
  });

  it('refuses a window the driver reports as elevated, and says elevation is only known when the driver reports it', async () => {
    expect(systemBoundaryWindowRefusal({ app_name: 'notepad.exe', title: 'Untitled - Notepad', elevated: true })).toMatch(/administrator rights/);
    expect(systemBoundaryWindowRefusal({ app_name: 'notepad.exe', title: 'Untitled - Notepad', integrity_level: 'High' })).toMatch(/administrator rights/);
    expect(systemBoundaryWindowRefusal({ app_name: 'notepad.exe', title: 'Untitled - Notepad' })).toBeNull(); // not detectable: no verdict
    const d = scriptedDriver({ extraWindow: { elevated: true } });
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir(), control: new OperatorControl() });
    const r = await a.run(call('operate_open_app', { app: 'notepad' }), { cwd: os.tmpdir(), correlationId: 'bl-2' } as never);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/administrator rights/);
  });
});
