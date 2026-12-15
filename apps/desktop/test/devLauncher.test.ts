import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper of the dev launcher, no type declarations
import { debugPortReport, existingHostHints, hostLaunch, launchResult, requestedDebugPort } from '../launch-lib.mjs';

const T0 = Date.parse('2026-12-15T16:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();
const running = (...pids: number[]) => (pid: number) => pids.includes(pid);

describe('dev launcher: the debug port is opened only when asked for', () => {
  it('opens none by default, and a blank value is the same as none', () => {
    expect(requestedDebugPort({})).toBeNull();
    expect(requestedDebugPort({ KARKEDIKHA_DESKTOP_CDP_PORT: '' })).toBeNull();
    expect(requestedDebugPort({ KARKEDIKHA_DESKTOP_CDP_PORT: '   ' })).toBeNull();
  });

  it('takes the port the caller names, trimmed', () => {
    expect(requestedDebugPort({ KARKEDIKHA_DESKTOP_CDP_PORT: ' 9333 ' })).toBe('9333');
  });

  it('refuses a value that is not a port instead of passing it on', () => {
    for (const bad of ['0', '65536', '93x3', '-1', '9333 --no-sandbox', '1e3', '9333.5']) {
      expect(() => requestedDebugPort({ KARKEDIKHA_DESKTOP_CDP_PORT: bad }), bad).toThrow(/not a port/);
    }
  });

  it('without a port the host gets no switch and no variable, even when the caller had a blank one set', () => {
    const launch = hostLaunch({ PATH: 'x', KARKEDIKHA_DESKTOP_CDP_PORT: '  ', ELECTRON_RUN_AS_NODE: '1' }, null);
    expect(launch.switches).toEqual([]);
    expect(launch.env).toEqual({ PATH: 'x' });
  });

  it('with a port the host gets the switch and the variable, both the same trimmed value', () => {
    const launch = hostLaunch({ PATH: 'x', KARKEDIKHA_DESKTOP_CDP_PORT: ' 9333 ' }, '9333');
    expect(launch.switches).toEqual(['--remote-debugging-port=9333']);
    expect(launch.env).toEqual({ PATH: 'x', KARKEDIKHA_DESKTOP_CDP_PORT: '9333' });
  });

  it('reports what this launch asked for and whether an endpoint responds, never that the port is off or its own', () => {
    expect(debugPortReport(null, false)).toMatch(/none requested by this launch/);
    expect(debugPortReport(null, true)).toMatch(/none requested by this launch/);
    expect(debugPortReport('9333', false)).toMatch(/9333 requested; no Pandesh page confirmed there/);
    expect(debugPortReport('9333', true)).toMatch(/9333 requested; a Pandesh page answers there/);
  });
});

describe('dev launcher: which running hosts may answer for this data folder', () => {
  const dataDir = path.resolve('scratch', 'profile');

  it('takes the pid in the folder own window state and the launch record written for the same folder', () => {
    const hints = existingHostHints({
      windowState: { mainPid: 11 },
      launchRecord: { pid: 12, dataDir: dataDir + path.sep },
      dataDir,
      isRunning: running(11, 12),
    });
    expect(hints).toEqual([11, 12]);
  });

  it('ignores a launch record written for another data folder, and one that names no folder', () => {
    const other = existingHostHints({ windowState: null, launchRecord: { pid: 12, dataDir: path.resolve('other', 'profile') }, dataDir, isRunning: running(12) });
    const unnamed = existingHostHints({ windowState: null, launchRecord: { pid: 12 }, dataDir, isRunning: running(12) });
    expect(other).toEqual([]);
    expect(unnamed).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('on Windows the same folder matches whatever its separators and letter case', () => {
    const hints = existingHostHints({ windowState: null, launchRecord: { pid: 12, dataDir: 'D:/Scratch/PROFILE/' }, dataDir: 'D:\\Scratch\\profile', isRunning: running(12) });
    expect(hints).toEqual([12]);
  });

  it('drops pids that are not running', () => {
    expect(existingHostHints({ windowState: { mainPid: 11 }, launchRecord: null, dataDir, isRunning: running() })).toEqual([]);
  });
});

describe('dev launcher: a launch is confirmed only by a fresh window state from a known running host', () => {
  const base = { sinceMs: T0, spawnedPid: 20, hintPids: [10], isRunning: running(10, 20) };
  const shown = (mainPid: number, ms: number) => ({ mainPid, visible: true, minimized: false, focused: true, updatedAt: at(ms) });

  it('new launch: the process started here wrote that its window is on screen', () => {
    expect(launchResult({ ...base, hintPids: [], state: shown(20, 1500) })).toEqual({ confirmed: true, kind: 'launched', pid: 20 });
  });

  it('restore: the host that was already running on this folder wrote it after the second start', () => {
    expect(launchResult({ ...base, state: shown(10, 400) })).toEqual({ confirmed: true, kind: 'restored', pid: 10 });
  });

  it('a hinted pid that was stale: the process started here became the host and is accepted as a new launch', () => {
    expect(launchResult({ ...base, hintPids: [99], isRunning: running(20, 99), state: shown(20, 2000) }))
      .toEqual({ confirmed: true, kind: 'launched', pid: 20 });
  });

  it('a state written before this launch does not confirm, however visible it says the window was', () => {
    expect(launchResult({ ...base, state: shown(10, -1) }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: shown(20, -60_000) }).confirmed).toBe(false);
  });

  it('a fresh state from a live process this launch does not know does not confirm', () => {
    expect(launchResult({ ...base, isRunning: running(10, 20, 77), state: shown(77, 500) }).confirmed).toBe(false);
  });

  it('a live pid alone does not confirm: no state, an unreadable state or a state without a date', () => {
    expect(launchResult({ ...base, state: null }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: 'not json' }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: { mainPid: 10, visible: true, minimized: false } }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: { ...shown(10, 500), updatedAt: 'yesterday' } }).confirmed).toBe(false);
  });

  it('a host that has exited does not confirm, even with a fresh state', () => {
    expect(launchResult({ ...base, isRunning: running(20), state: shown(10, 500) }).confirmed).toBe(false);
  });

  it('a hidden or minimized window does not confirm', () => {
    expect(launchResult({ ...base, state: { ...shown(10, 500), visible: false } }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: { ...shown(10, 500), minimized: true } }).confirmed).toBe(false);
    expect(launchResult({ ...base, state: { mainPid: 10, visible: true, updatedAt: at(500) } }).confirmed).toBe(false);
  });

  it('an answering debug page is no input to the decision: with it and only a stale state the launch stays unconfirmed', () => {
    const withAnsweringPage = { ...base, state: shown(10, -5000), debugPort: '9333', cdpAnswers: true, pageAnswers: true };
    expect(launchResult(withAnsweringPage)).toEqual({ confirmed: false, kind: 'unconfirmed', pid: null });
  });
});
