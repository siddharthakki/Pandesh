/**
 * Screen observation truthfulness (synthetic; nothing here touches a real desktop or a real model):
 * every capture says when it was taken and which window was in front, a read is refused when the named window was
 * not in front, the Stop key ends an observation before and during the model read, and a "right now" claim about the
 * screen needs a read from the same turn.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';
import { OperatorControl } from '../runtime/operatorControl';
import { asksWhatIsInFront, unbackedScreenClaims } from '../runtime/screenClaims';
import { selectChatTools } from '../runtime/chatToolSelection';
import { needsSight } from '../runtime/escalation';
import type { InspectArgs, InspectResult } from '../runtime/localVisionInspector';

function tempDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-screen-truth-')); }

function captureStub(output: string, onRun?: () => void) {
  return async (script: string) => {
    onRun?.();
    const targets = [...script.matchAll(/Save\('((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));
    if (targets.length === 0) return { succeeded: false, exitCode: 1, output: 'no target' };
    for (const target of targets) fs.writeFileSync(target, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    return { succeeded: true, exitCode: 0, output };
  };
}

async function shoot(adapter: ReturnType<typeof createComputerUseCapabilityAdapter>, args: Record<string, unknown>) {
  return (adapter as unknown as { run: (c: { name: string; arguments: Record<string, unknown> }) => Promise<{ status: string; output: string; resultCategory?: string; normalizedArguments?: Record<string, unknown> }> })
    .run({ name: 'desktop_screenshot', arguments: args });
}

const okRead = async (): Promise<InspectResult> => ({ ok: true, model: 'fake-vision', text: 'Notepad is open.' });

describe('every capture says when it was taken and which window was in front', () => {
  it('records the capture time and the foreground window title and pid', async () => {
    const dataDir = tempDir();
    const adapter = createComputerUseCapabilityAdapter({ dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080\t4242\tUntitled - Notepad') });
    const before = Date.now();
    const r = await shoot(adapter, {});
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/Window in front at capture: "Untitled - Notepad" \(pid 4242\)/);
    const at = Date.parse(String(r.normalizedArguments?.capturedAt));
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(r.normalizedArguments?.foregroundTitle).toBe('Untitled - Notepad');
    expect(r.normalizedArguments?.foregroundPid).toBe(4242);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('says so when the window in front could not be identified (size-only output)', async () => {
    const dataDir = tempDir();
    const adapter = createComputerUseCapabilityAdapter({ dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080') });
    const r = await shoot(adapter, {});
    expect(r.output).toMatch(/Window in front at capture: not identified/);
    expect(r.normalizedArguments?.foregroundPid).toBeUndefined();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('two captures are two different files (nothing is reused)', async () => {
    const dataDir = tempDir();
    const adapter = createComputerUseCapabilityAdapter({ dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080\t1\tA') });
    const a = await shoot(adapter, {});
    await new Promise((r) => setTimeout(r, 5));
    const b = await shoot(adapter, {});
    expect(a.normalizedArguments?.path).not.toBe(b.normalizedArguments?.path);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

describe('window grounding before the model reads the picture', () => {
  it('reads the picture when the named window was in front, and reports how soon after the capture', async () => {
    const dataDir = tempDir();
    const seen: InspectArgs[] = [];
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080\t4242\tUntitled - Notepad'),
      inspectImage: async (a) => { seen.push(a); return okRead(); },
    });
    const r = await shoot(adapter, { question: 'what is in Notepad?', expect_window: 'notepad' });
    expect(seen).toHaveLength(1);
    expect(r.resultCategory).toBe('computer_desktop_captured_and_inspected');
    expect(r.normalizedArguments?.windowMatched).toBe(true);
    expect(Number(r.normalizedArguments?.readAfterMs)).toBeLessThan(1000);
    expect(seen[0].signal).toBeDefined();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('does NOT send the picture to the model when another window was in front', async () => {
    const dataDir = tempDir();
    let calls = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080\t77\tGmail - Google Chrome'),
      inspectImage: async () => { calls += 1; return okRead(); },
    });
    const r = await shoot(adapter, { question: 'what is in Notepad?', expect_window: 'Notepad' });
    expect(calls).toBe(0);
    expect(r.resultCategory).toBe('computer_desktop_captured');
    expect(r.output).toMatch(/Not inspected/);
    expect(r.output).toMatch(/window in front at capture was "Gmail - Google Chrome", not "Notepad"/);
    expect(r.normalizedArguments?.windowMatched).toBe(false);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('does not read when the foreground window could not be identified but a window was named', async () => {
    const dataDir = tempDir();
    let calls = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080'),
      inspectImage: async () => { calls += 1; return okRead(); },
    });
    const r = await shoot(adapter, { question: 'what is in Notepad?', expect_window: 'Notepad' });
    expect(calls).toBe(0);
    expect(r.output).toMatch(/could not be identified/);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('without expect_window the read behaves as before', async () => {
    const dataDir = tempDir();
    let calls = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), runScript: captureStub('1920x1080\t1\tAnything'),
      inspectImage: async () => { calls += 1; return okRead(); },
    });
    const r = await shoot(adapter, { question: 'what is on my screen?' });
    expect(calls).toBe(1);
    expect(r.output).toMatch(/Read on this PC by the local vision model fake-vision \(nothing was sent off this PC/);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

describe('Stop ends an observation', () => {
  it('a Stop pressed during the capture means the picture is never handed to the model', async () => {
    const dataDir = tempDir();
    const control = new OperatorControl();
    let calls = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control, runScript: captureStub('1920x1080\t1\tNotepad', () => { control.stop(); }),
      inspectImage: async () => { calls += 1; return okRead(); },
    });
    const r = await shoot(adapter, { question: 'what is in Notepad?' });
    expect(calls).toBe(0);
    expect(r.status).toBe('failed');
    expect(r.resultCategory).toBe('operator_stopped');
    expect(r.output).toMatch(/NOT DONE/);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('a Stop pressed while the model is reading aborts the request within 500 ms', async () => {
    const dataDir = tempDir();
    const control = new OperatorControl();
    let stoppedAt = 0;
    let abortedAt = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control, runScript: captureStub('1920x1080\t1\tNotepad'),
      inspectImage: ({ signal }) => new Promise<InspectResult>((resolve) => {
        signal?.addEventListener('abort', () => { abortedAt = Date.now(); resolve({ ok: false, reason: 'stopped by the user' }); }, { once: true });
        setTimeout(() => { stoppedAt = Date.now(); control.stop(); }, 20);
      }),
    });
    const r = await shoot(adapter, { question: 'what is in Notepad?' });
    expect(abortedAt).toBeGreaterThan(0);
    expect(abortedAt - stoppedAt).toBeLessThan(500);
    expect(r.output).toMatch(/Not inspected/);
    expect(r.output).toMatch(/stopped by the user/);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

describe('a "right now" claim about the screen needs a read from this turn', () => {
  const shot = (text: string) => ({ tool: 'desktop_screenshot', status: 'completed', isError: false, text });
  const inspectedShot = shot('Captured. Read on this PC by the local vision model fake-vision (nothing was sent off this PC)');

  it('flags a current-state claim with no read this turn', () => {
    expect(unbackedScreenClaims('Chrome is currently in front, and your screen currently shows the inbox.', [])).toMatch(/nothing read the screen in this turn/);
    expect(unbackedScreenClaims('Notepad is on your screen right now.', [shot('Captured. Not inspected')])).toMatch(/out of date/);
  });

  it('accepts the claim when a vision-read screenshot or a window list was made this turn', () => {
    expect(unbackedScreenClaims('Your screen currently shows Notepad.', [inspectedShot])).toBeNull();
    expect(unbackedScreenClaims('Chrome is currently in front.', [{ tool: 'desktop_windows_list', status: 'completed', isError: false, text: '- pid 1: Chrome' }])).toBeNull();
  });

  it('leaves honest and unrelated replies alone', () => {
    expect(unbackedScreenClaims('I cannot tell what is on your screen right now; I have not looked.', [])).toBeNull();
    expect(unbackedScreenClaims('The build runs in the foreground of the terminal.', [])).toBeNull();
    expect(unbackedScreenClaims('Paris.', [])).toBeNull();
  });
});

describe('"what am I looking at?" is about the window in front now (owner regression 2026-12-20)', () => {
  const names = ['desktop_screenshot', 'desktop_windows_list', 'browser_open', 'browser_read', 'operate_browser_read', 'web_research'];
  const ask = (requestText: string) => selectChatTools(names, { requestText, previousUserText: 'open the kleinanzeigen page in the browser', recentToolNames: ['browser_open', 'browser_read'] } as never);

  it.each(['what am I looking at?', 'What do you see?', "what's this window?", 'which app is in front?', 'what am i seeing right now', 'Hey Pandesh, what can you see on my screen?', 'What video am I watching?'])('%s gets the screen tool and not the last browser task', (q) => {
    const s = ask(q);
    expect(s.offered.has('desktop_screenshot')).toBe(true);
    expect(s.groups.map((g) => g.group)).toContain('pc');
    expect(s.groups.map((g) => g.group)).not.toContain('browser');
    expect(needsSight(q)).toBe(true);
  });

  it('leaves other questions alone', () => {
    for (const q of ['What do you see as the biggest risk?', 'What can you see in this screenshot?', 'what do you see in these logs?', 'what am I looking at in this log?', 'what am I looking at in the attached file?', 'what do you see in this picture?', 'what are we having for dinner?', 'and the second one?']) expect(asksWhatIsInFront(q)).toBe(false);
    expect(ask('and the second one?').groups.map((g) => g.group)).toContain('browser');
  });

  it('corrects an answer that describes the window without reading the screen', () => {
    expect(unbackedScreenClaims("You're looking at the Kleinanzeigen page in Chrome.", [], 'what am I looking at?')).toMatch(/nothing read the screen in this turn/);
    expect(unbackedScreenClaims("You're looking at a 10% rise in rent.", [], 'explain this contract')).toBeNull();
    expect(unbackedScreenClaims("I can't tell what you're looking at; I did not read the screen.", [], 'what am I looking at?')).toBeNull();
  });

  const withWindow = (output: string) => async (script: string) => {
    const files = [...script.matchAll(/Save\('((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));
    for (const f of files) fs.writeFileSync(f, Buffer.from(f.endsWith('-window.png') ? 'WINDOW' : 'SCREEN'));
    return { succeeded: true, exitCode: 0, output };
  };
  it.each([['no window could be identified', '1920x1080', true], ['the window could not be cut out', '1920x1080\t77\tChatGPT', false]])('reads nothing when %s', async (_word, output, crop) => {
    const dataDir = tempDir(); let reads = 0;
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), inspectImage: async () => { reads += 1; return okRead(); },
      runScript: async (script: string) => { const r = await withWindow(output)(script); if (!crop) for (const m of script.matchAll(/Save\('([^']+-window\.png)'/g)) fs.rmSync(m[1]); return r; },
    });
    const r = await shoot(adapter, { question: 'what am I looking at?' });
    expect(reads).toBe(0);
    expect(r.output).toMatch(/Not inspected/);
    expect(r.output).toMatch(/no picture was sent to the vision model/);
    await shoot(adapter, { question: 'describe my whole screen', area: 'screen' });
    expect(reads).toBe(1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('reads only the window in front, and the whole screen when asked', async () => {
    const dataDir = tempDir(); const seen: Array<{ picture: string; question: string }> = [];
    const adapter = createComputerUseCapabilityAdapter({
      dataDir, control: new OperatorControl(), runScript: withWindow('1920x1080\t77\tChatGPT'),
      inspectImage: async (a: InspectArgs) => { seen.push({ picture: fs.readFileSync(a.path, 'utf8'), question: a.question }); return { ok: true, model: 'fake-vision', text: 'A chat.' }; },
    });
    const r = await shoot(adapter, { question: 'what am I looking at?' });
    expect(seen[0].picture).toBe('WINDOW');
    expect(seen[0].question).toContain('"ChatGPT"');
    expect(r.output).toContain('only the window in front');
    expect(r.normalizedArguments?.readArea).toBe('window');
    const all = await shoot(adapter, { question: 'what is on my screens?', area: 'screen' });
    expect(seen[1].picture).toBe('SCREEN');
    expect(all.normalizedArguments?.readArea).toBe('screen');
    expect(fs.readdirSync(path.join(dataDir, '.tmp', 'karkedikha-desktop')).filter((f) => f.endsWith('-window.png'))).toEqual([]);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
