import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperatorCapabilityAdapter, elementAtPoint, freshDocumentTitle, routineStepRefusal, stepsOf, describeStep } from '../runtime/operatorCapability';
import { changedBox, checkLooksLike, changedFraction, cropImage, decodePng, encodePng, enlargeImage, locateTarget, parseJsonObject, shrinkImage, type Rgba } from '../runtime/visualTarget';
import type { ImageInspector } from '../runtime/localVisionInspector';
import { foundControlRefusal } from '../runtime/operatorControl';

/** A white picture with coloured squares: [x, y, size, [r, g, b]]. */
function picture(w: number, h: number, squares: Array<[number, number, number, [number, number, number]]>): Rgba {
  const data = Buffer.alloc(w * h * 4, 255);
  for (const [x0, y0, size, rgb] of squares) for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) {
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const i = (y * w + x) * 4; data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
  }
  return { width: w, height: h, data };
}
const RED: [number, number, number] = [220, 0, 0];
const BLUE: [number, number, number] = [0, 0, 220];

/** A fake vision model that really looks: it finds the red pixels in the picture it is given and answers in 0-1000. */
function redFinder(opts: { what?: string; shows?: boolean; jitter?: number } = {}): ImageInspector & { questions: string[] } {
  const questions: string[] = [];
  const fn = (async ({ path: p, question }) => {
    questions.push(question);
    if (/Does it show this/.test(question)) return { ok: true, model: 'fake-qwen4', text: JSON.stringify({ shows: opts.shows ?? true, what: opts.shows === false ? 'still blue' : 'the square is selected' }) };
    if (/dialog window/.test(question)) return { ok: true, model: 'fake-qwen4', text: '{"message":"Save changes?","buttons":["Save","Don\'t save","Cancel"]}' };
    const img = decodePng(fs.readFileSync(p));
    let sx = 0; let sy = 0; let n = 0;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const i = (y * img.width + x) * 4; if (img.data[i] > 180 && img.data[i + 1] < 60 && img.data[i + 2] < 60) { sx += x; sy += y; n++; } }
    if (!n) return { ok: true, model: 'fake-qwen4', text: '{"found": false, "what": "a white area"}' };
    const j = n % 2 === 0 ? (opts.jitter ?? 0) : 0;
    return { ok: true, model: 'fake-qwen4', text: `Sure. {"found": true, "x": ${Math.round(((sx / n + 0.5) / img.width) * 1000) + j}, "y": ${Math.round(((sy / n + 0.5) / img.height) * 1000)}, "what": "${opts.what ?? 'a red square'}"}` };
  }) as ImageInspector & { questions: string[] };
  fn.questions = questions;
  return fn;
}

describe('picture helpers (plain zlib, no image library)', () => {
  it('round-trips, crops, shrinks, enlarges and compares', () => {
    const a = picture(40, 30, [[10, 10, 4, RED]]);
    const back = decodePng(encodePng(a));
    expect(back.width).toBe(40);
    expect(back.data.equals(a.data)).toBe(true);
    const c = cropImage(a, 8, 8, 10, 10);
    expect(c.width).toBe(10);
    expect(c.data[(2 * 10 + 2) * 4]).toBe(220);
    expect(shrinkImage(a, 2).width).toBe(20);
    expect(enlargeImage(c, 3).width).toBe(30);
    expect(changedFraction(a, a)).toBe(0);
    expect(changedFraction(a, picture(40, 30, []))).toBeCloseTo(16 / 1200, 5);
    expect(changedFraction(a, picture(20, 30, []))).toBeNull();
  });
  it('reads the JSON out of a wordy answer', () => {
    expect(parseJsonObject('Here: ```json\n{"found": true, "x": 5}\n``` done')).toEqual({ found: true, x: 5 });
    expect(parseJsonObject('no json')).toBeNull();
    // Qwen4, run v1 2026-12-14: a key missing its opening quote.
    expect(parseJsonObject('{"found": true, "x": 156, y": 508, "what": "©"}')).toEqual({ found: true, x: 156, y: 508, what: '©' });
  });
});

describe('checking what the window shows after an action', () => {
  it('shows the model only the part that changed, with a margin (Paint Layers panel, run v2b 2026-12-14)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vischeck-'));
    const before = path.join(dir, 'b.png'); const after = path.join(dir, 'a.png');
    fs.writeFileSync(before, encodePng(picture(3000, 1300, [])));
    fs.writeFileSync(after, encodePng(picture(3000, 1300, [[2700, 200, 200, BLUE]])));
    expect(changedBox(decodePng(fs.readFileSync(before)), decodePng(fs.readFileSync(after)))).toEqual({ x: 2700, y: 200, w: 200, h: 200 });
    let seen: Rgba | null = null; let q = '';
    const v = await checkLooksLike(async ({ path: p, question }) => { seen = decodePng(fs.readFileSync(p)); q = question; return { ok: true, model: 'm', text: '{"shows": true, "what": "a blue panel"}' }; }, after, 'a blue panel on the right', before);
    expect(v).toMatchObject({ ok: true, model: 'm' });
    expect(seen!.width).toBeLessThan(1000);
    expect(q).toMatch(/part of one application window that changed/);
  });
});

describe('finding a target by its look', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vislocate-'));
  const shot = path.join(dir, 'w.png');
  fs.writeFileSync(shot, encodePng(picture(1000, 700, [[600, 300, 12, RED], [100, 100, 40, BLUE]])));
  it('places it within a few pixels over three looks, and keeps only the marked picture', async () => {
    const r = await locateTarget({ shot, target: 'the red square', inspect: redFinder(), workDir: dir, stamp: 't1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Math.abs(r.x - 606)).toBeLessThanOrEqual(3);
    expect(Math.abs(r.y - 306)).toBeLessThanOrEqual(3);
    expect(r.model).toBe('fake-qwen4');
    expect(r.passes).toHaveLength(3);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('look-t1'))).toEqual(['look-t1-mark.png']);
  });
  it('a small target lost in the shrunk whole-window view is found tile by tile (Paint Layers button, 2026-12-14)', async () => {
    const big = path.join(dir, 'big.png');
    // 2 px: shrunk by 3 it blurs to pink, which the fake model does not see as red.
    fs.writeFileSync(big, encodePng(picture(3000, 1300, [[2100, 1000, 2, RED]])));
    const r = await locateTarget({ shot: big, target: 'the tiny red dot', inspect: redFinder(), workDir: dir });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passes[0]).toMatch(/whole window: not found/);
    expect(r.passes.some((p) => /^tile /.test(p))).toBe(true);
    expect(Math.abs(r.x - 2101)).toBeLessThanOrEqual(3);
    expect(Math.abs(r.y - 1001)).toBeLessThanOrEqual(3);
  });
  it('refuses when the target is not visible', async () => {
    const empty = path.join(dir, 'e.png');
    fs.writeFileSync(empty, encodePng(picture(600, 400, [[10, 10, 20, BLUE]])));
    const r = await locateTarget({ shot: empty, target: 'the red square', inspect: redFinder(), workDir: dir });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/does not see the red square/);
  });
  it('refuses when two looks disagree', async () => {
    let n = 0;
    const flaky: ImageInspector = async () => ({ ok: true, model: 'fake', text: JSON.stringify({ found: true, x: n++ === 2 ? 50 : 500, y: 500, what: 'x' }) });
    const r = await locateTarget({ shot, target: 'the red square', inspect: flaky, workDir: dir });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/two different points/);
  });
  it('a model failure is a refusal, never a point', async () => {
    const down: ImageInspector = async () => ({ ok: false, reason: 'the local vision model failed: ECONNREFUSED' });
    const r = await locateTarget({ shot, target: 'x', inspect: down, workDir: dir });
    expect(r.ok).toBe(false);
  });
});

describe('an app whose window shows only its own name (Character Map, run v1 2026-12-14)', () => {
  it('is a fresh window; a document title is not', () => {
    expect(freshDocumentTitle('Character Map', 'charmap')).toBe(true);
    expect(freshDocumentTitle('notes.txt', 'charmap')).toBe(false);
    expect(freshDocumentTitle('report.docx - Word', 'charmap')).toBe(false);
    expect(freshDocumentTitle('C:\\Users\\me', 'explorer2')).toBe(false);
  });
});

describe('vision chooses, UI Automation clicks (runs v2/v3 2026-12-14)', () => {
  const els = [
    { role: 'Pane', label: 'scrollViewer', frame: { x: 0, y: 100, w: 3000, h: 1200 }, element_token: 's1:0' },
    { role: 'List', frame: { x: 1150, y: 75, w: 250, h: 80 }, element_token: 's1:1' },
    { role: 'ListItem', label: 'Yellow', frame: { x: 1276, y: 80, w: 24, h: 24 }, element_token: 's1:2' },
    { role: 'Button', frame: { x: 1534, y: 96, w: 40, h: 40 }, element_token: 's1:3' },
  ];
  it('finds the smallest actionable control under the point, named or not', () => {
    expect(elementAtPoint(els, 1288, 92)?.label).toBe('Yellow');
    expect(elementAtPoint(els, 1550, 110)?.element_token).toBe('s1:3');
  });
  it('a canvas spot or a container is no control: pixels then', () => {
    expect(elementAtPoint(els, 800, 600)).toBeNull();
    expect(elementAtPoint(els, 1160, 140)).toBeNull();
  });
});

describe('steps described by their look', () => {
  it('are parsed, described and judged by what they look like', () => {
    const [s] = stepsOf([{ action: 'click', look: 'the gear icon at the top right', expect: 'the settings page' }]);
    expect(s).toMatchObject({ action: 'click', look: 'the gear icon at the top right', expect: 'the settings page' });
    expect(describeStep(s)).toBe('click what looks like "the gear icon at the top right"');
    expect(routineStepRefusal(s)).toBeNull();
    expect(routineStepRefusal({ action: 'click', look: 'the Send button with a paper plane' })).toMatch(/operate_send/);
    expect(routineStepRefusal({ action: 'click' })).toMatch(/look/);
  });
});

/**
 * A fake cua-driver for one app window (pid 5150, window 88, 800x600 at screen 100,50). Its captures are real PNG files: a red
 * square at (400, 300) before the click; after a click the square turns blue (or, with opts.dialog, a dialog window opens).
 */
function visualDriver(opts: { covered?: boolean; dialog?: boolean; noSuchName?: boolean; ignoresBackground?: boolean; uiaButton?: boolean; uiaLabel?: string; captureGone?: 'same' | 'changed' } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const win = { window_id: 88, pid: 5150, app_name: 'CustomApp.exe', title: 'Untitled - CustomApp', z_index: 3, bounds: { x: 100, y: 50, width: 800, height: 600 } };
  const dlg = { window_id: 99, pid: 5150, app_name: 'CustomApp.exe', title: 'CustomApp', z_index: 5, bounds: { x: 300, y: 200, width: 300, height: 150 } };
  const cover = { window_id: 7, pid: 1, app_name: 'Other.exe', title: 'Someone else', z_index: 9, bounds: { x: 450, y: 300, width: 200, height: 200 } };
  let launched = false; let clicked = false; let gone = 0;
  return {
    calls,
    stop: () => undefined,
    call: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      const mine = () => (clicked && opts.dialog ? [win, dlg] : [win]);
      if (name === 'launch_app') { launched = true; return { text: 'ok', structured: { pid: 5150, windows: [win] }, isError: false }; }
      if (name === 'list_windows') {
        if (args.app || args.pid) return { text: '', structured: { windows: launched ? mine() : [] }, isError: false };
        return { text: '', structured: { windows: [...mine(), ...(opts.covered ? [cover] : [])] }, isError: false };
      }
      if (name === 'get_window_state') {
        if (typeof args.screenshot_out_file === 'string') {
          const pic = Number(args.window_id) === 99 ? picture(300, 150, []) : picture(800, 600, [[394, 294, 12, clicked || gone > 1 ? BLUE : RED]]);
          fs.writeFileSync(args.screenshot_out_file, encodePng(pic));
          return { text: '', structured: { screenshot_width: pic.width, screenshot_height: pic.height, window_bounds: Number(args.window_id) === 99 ? dlg.bounds : win.bounds, capture_id: `cap${calls.length}` }, isError: false };
        }
        if (args.tree_format === 'elements' && (opts.uiaButton || opts.uiaLabel)) return { text: '', structured: { elements: [{ role: 'Button', ...(opts.uiaLabel ? { label: opts.uiaLabel } : {}), frame: { x: 490, y: 340, w: 20, h: 20 }, element_token: 's00000009:4' }] }, isError: false };
        return { text: '', structured: { tree_markdown: Number(args.window_id) === 99 ? '- Window "CustomApp"' : '- Window "Untitled - CustomApp"\n  - Pane' }, isError: false };
      }
      if (name === 'run_steps') {
        const step = (args.steps as Array<{ tool: string; args: Record<string, unknown> }>)[0];
        if (step.tool === 'click' && step.args.name && opts.noSuchName) return { text: '', structured: { ok: false, steps: [{ index: 0, ok: false, message: `no element "${String(step.args.name)}" in window 88` }] }, isError: false };
        if (opts.captureGone && !gone) { gone = opts.captureGone === 'changed' ? 2 : 1; return { text: '', structured: { ok: false, steps: [{ index: 0, ok: false, message: 'capture id is unknown' }] }, isError: false }; }
        if (step.tool === 'click' && step.args.element_token) clicked = true;
        if (step.tool === 'click' && step.args.x !== undefined && (!opts.ignoresBackground || step.args.delivery_mode === 'foreground')) clicked = true;
        return { text: '', structured: { ok: true, steps: [{ index: 0, ok: true }] }, isError: false };
      }
      return { text: '', structured: {}, isError: false };
    },
  };
}
const ctx = { cwd: os.tmpdir(), correlationId: 'vis-1' } as never;
const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;
async function opened(opts: Parameters<typeof visualDriver>[0] = {}, inspect: ImageInspector = redFinder()) {
  const d = visualDriver(opts);
  const a = createOperatorCapabilityAdapter({ driver: d, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'visop-')), inspectImage: inspect });
  expect((await a.run(call('operate_open_app', { app: 'customapp' }), ctx)).status).toBe('succeeded');
  return { a, d };
}
const clicks = (d: ReturnType<typeof visualDriver>) => d.calls.filter((c) => c.name === 'run_steps' && (c.args.steps as Array<{ tool: string; args: Record<string, unknown> }>)[0].tool === 'click' && (c.args.steps as Array<{ args: Record<string, unknown> }>)[0].args.x !== undefined);

describe('operate_act: capture, look, click inside the authorized window, look again', () => {
  it('a capture the driver no longer knows is taken again, and clicked only when the window looks the same', async () => {
    const step = { app: 'customapp', steps: [{ action: 'click', look: 'the red square on the canvas' }] };
    const same = await opened({ captureGone: 'same' }); expect((await same.a.run(call('operate_act', step), ctx)).status).toBe('succeeded');
    const ids = clicks(same.d).map((c) => (c.args.steps as Array<{ args: { capture_id?: string } }>)[0].args.capture_id);
    expect(ids).toHaveLength(2); expect(ids[0]).not.toBe(ids[1]);
    const other = await opened({ captureGone: 'changed' }); const r = await other.a.run(call('operate_act', step), ctx);
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/the window changed while it was being looked at; nothing was clicked/); expect(clicks(other.d)).toHaveLength(1);
  });

  it('clicks the spot the vision model found, in that window, and verifies it on a fresh capture', async () => {
    const { a, d } = await opened();
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square on the canvas', expect: 'the square is selected' }] }), ctx);
    expect(r.status).toBe('succeeded');
    const [c] = clicks(d);
    expect(c.args).toMatchObject({ pid: 5150, window_id: 88 });
    const at = (c.args.steps as Array<{ args: { x: number; y: number; capture_id?: string } }>)[0].args;
    expect(Math.abs(at.x - 400)).toBeLessThanOrEqual(3);
    expect(Math.abs(at.y - 300)).toBeLessThanOrEqual(3);
    expect(at.capture_id).toMatch(/^cap/);
    expect(r.output).toMatch(/the vision model fake-qwen4 saw "a red square"/);
    expect(r.normalizedArguments).toMatchObject({ visionModel: 'fake-qwen4' });
    expect(r.verification?.ok).toBe(true);
    expect(r.verification?.coversObjective).toBe(true);
    const names = r.verification!.checks.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['the point is inside the authorized window', 'the click was delivered', 'the window changed after the click', 'the window shows: the square is selected']));
    expect(r.verification!.checks.find((x) => x.name === 'the window changed after the click')).toMatchObject({ ok: true });
  });

  it('a background click that changed nothing is sent once more in the foreground (Paint Layers, run v2 2026-12-14)', async () => {
    const { a, d } = await opened({ ignoresBackground: true });
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(r.status).toBe('succeeded');
    const sent = clicks(d).map((c) => (c.args.steps as Array<{ args: Record<string, unknown> }>)[0].args.delivery_mode ?? 'background');
    expect(sent).toEqual(['background', 'foreground']);
    expect(r.output).toMatch(/clicked again in the foreground/);
    expect(r.verification!.checks.find((x) => x.name === 'the window changed after the click')).toMatchObject({ ok: true });
  });

  it('a click the fresh capture does not confirm is reported as not as expected', async () => {
    const { a } = await opened({}, redFinder({ shows: false }));
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square', expect: 'the square is green' }] }), ctx);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/CLICKED, BUT NOT AS EXPECTED/);
    expect(r.verification?.coversObjective).toBe(false);
  });

  it('refuses a point another window covers: nothing is clicked', async () => {
    const { a, d } = await opened({ covered: true });
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/covered by another window \("Someone else"\)/);
    expect(r.output).toMatch(/do not move, minimize or close it/);
    expect(clicks(d)).toHaveLength(0);
  });

  it('a covered point on a UI Automation control is clicked through UIA, never by pixels', async () => {
    const { a, d } = await opened({ covered: true, uiaButton: true });
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(r.status).toBe('succeeded');
    expect(clicks(d)).toHaveLength(0);
    const uia = d.calls.filter((c) => c.name === 'run_steps' && (c.args.steps as Array<{ args: Record<string, unknown> }>)[0].args.element_token === 's00000009:4');
    expect(uia).toHaveLength(1);
    expect(r.verification!.checks.find((x) => x.name === 'the point is on a UI Automation control')?.detail).toMatch(/Button \(no name\)/);
  });

  it('in operate_act, a target the model sees as sending is sent to operate_send, unclicked', async () => {
    const { a, d } = await opened({}, redFinder({ what: 'a Delete button' }));
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red icon' }] }), ctx);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/operate_send/);
    expect(clicks(d)).toHaveLength(0);
  });

  // Build 326 (computer-use audit 2026-12-16, defect 9): "click the left button" can land on "Don't save" after the card.
  // What was FOUND (the vision model's words, the UI Automation label) gets the discard / exit refusal, in both modes.
  it('a found "Don\'t save" / Discard / Exit / Close all is never clicked, in operate_act and in operate_send', async () => {
    for (const what of ["the Don't save button", 'Discard changes', 'Exit', 'Close all']) {
      for (const tool of ['operate_act', 'operate_send'] as const) {
        const { a, d } = await opened({}, redFinder({ what }));
        const r = await a.run(call(tool, { app: 'customapp', ...(tool === 'operate_send' ? { summary: 'x' } : {}), steps: [{ action: 'click', look: 'the left button' }] }), ctx);
        expect(r.status, `${tool} ${what}`).toBe('failed');
        expect(r.output, `${tool} ${what}`).toMatch(/Pandesh never does|which Pandesh never does/);
        expect(r.output).toMatch(/Nothing was clicked/);
        expect(clicks(d), `${tool} ${what}`).toHaveLength(0);
        expect(d.calls.filter((c) => c.name === 'run_steps' && JSON.stringify(c.args).includes('element_token'))).toHaveLength(0);
      }
    }
  });

  it('a found UI Automation control labelled Discard / Exit is never clicked either (the label, not the vision text)', async () => {
    for (const uiaLabel of ['Discard changes', 'Exit']) {
      const { a, d } = await opened({ uiaLabel }, redFinder({ what: 'a red square' }));
      const r = await a.run(call('operate_send', { app: 'customapp', summary: 'x', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
      expect(r.status, uiaLabel).toBe('failed');
      expect(r.output, uiaLabel).toMatch(new RegExp(`the control at that point is "${uiaLabel}"`));
      expect(d.calls.filter((c) => c.name === 'run_steps' && (JSON.stringify(c.args).includes('element_token') || (c.args.steps as Array<{ args: Record<string, unknown> }>)[0]?.args.x !== undefined))).toHaveLength(0);
    }
    // The same red square under a harmless label is still clicked.
    const { a, d } = await opened({ uiaLabel: 'Colour 1' }, redFinder({ what: 'a red square' }));
    expect((await a.run(call('operate_send', { app: 'customapp', summary: 'x', steps: [{ action: 'click', look: 'the red square' }] }), ctx)).status).toBe('succeeded');
    expect(d.calls.some((c) => c.name === 'run_steps' && JSON.stringify(c.args).includes('element_token'))).toBe(true);
  });

  it('foundControlRefusal: the refusal of the written step, applied to a found description', () => {
    expect(foundControlRefusal('the "Exit" button')).toMatch(/closes every window/);
    expect(foundControlRefusal('Exit without saving')).toMatch(/throw away unsaved work/);
    expect(foundControlRefusal('Exit full screen')).toBeNull();
    expect(foundControlRefusal('a red square')).toBeNull();
    expect(foundControlRefusal(undefined)).toBeNull();
  });

  it('a named click UI Automation cannot find is looked for in the window', async () => {
    const { a, d } = await opened({ noSuchName: true });
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', name: 'Red square' }] }), ctx);
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/UI Automation could not use "Red square"/);
    expect(clicks(d)).toHaveLength(1);
  });

  it('a dialog that comes up is reported, read by the vision model when UIA shows no text', async () => {
    const { a } = await opened({ dialog: true });
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(r.output).toMatch(/A NEW WINDOW IS IN FRONT: "CustomApp"/);
    expect(r.output).toMatch(/Don't save/);
    expect(r.output).toMatch(/a new window is in front now/);
  });

  it('without a vision model nothing is clicked', async () => {
    const d = visualDriver();
    const a = createOperatorCapabilityAdapter({ driver: d, dataDir: os.tmpdir() });
    await a.run(call('operate_open_app', { app: 'customapp' }), ctx);
    const r = await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/no local vision model/);
    expect(clicks(d)).toHaveLength(0);
  });

  it('keeps its window pictures 7 days: older ones are removed when the folder is next used', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'visold-'));
    const dirV = path.join(dataDir, 'operator-files', 'vision');
    fs.mkdirSync(dirV, { recursive: true });
    const old = path.join(dirV, 'look-1-before.png'); const fresh = path.join(dirV, 'look-2-before.png'); const other = path.join(dirV, 'notes.txt');
    for (const p of [old, fresh, other]) fs.writeFileSync(p, 'x');
    const eightDays = (Date.now() - 8 * 24 * 3600_000) / 1000;
    fs.utimesSync(old, eightDays, eightDays); fs.utimesSync(other, eightDays, eightDays);
    const a = createOperatorCapabilityAdapter({ driver: visualDriver(), dataDir, inspectImage: redFinder() });
    await a.run(call('operate_open_app', { app: 'customapp' }), ctx);
    await a.run(call('operate_act', { app: 'customapp', steps: [{ action: 'click', look: 'the red square' }] }), ctx);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
  });

  it('operate_read with look answers from the vision model and names it', async () => {
    const seen: ImageInspector = async () => ({ ok: true, model: 'fake-qwen4', text: '{"answer":"one red square"}' });
    const { a } = await opened({}, seen);
    const r = await a.run(call('operate_read', { app: 'customapp', look: 'Which shapes are on the canvas?' }), ctx);
    expect(r.output).toMatch(/What the vision model fake-qwen4 sees/);
    expect(r.normalizedArguments).toMatchObject({ visionModel: 'fake-qwen4' });
    const plain = await a.run(call('operate_read', { app: 'customapp' }), ctx);
    expect(plain.output).toMatch(/names only 0 control/);
  });
});
