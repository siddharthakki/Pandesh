/** @vitest-environment jsdom */
/** "Set everything up for me" as a person meets it. Simulated Core: nothing is installed or downloaded. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SetupReadiness } from '../renderer-v2/src/firstRunModel';
import type { InstallStatus } from '../renderer-v2/src/firstrun/unboxingModel';

const GB = 1024 ** 3;
interface Pc { installed: boolean; open: boolean; models: string[]; selected: string | null; folder: string | null; free: number; winget: boolean }
let pc: Pc; let install: InstallStatus; let download: Record<string, unknown>; let judged: Record<string, unknown>; let online: boolean; let asked: number; let pending: { approvalId: string; toolName: string; detail: string } | null; let hadFolder: boolean;
const idleInstall: InstallStatus = { state: 'idle', card: null, cause: null, message: null, startedAt: null, approvedAt: null };
const card = () => ({ id: `c${asked}`, engine: 'ollama', label: 'Ollama', description: 'The simplest way.', packageId: 'Ollama.Ollama', source: 'Windows Package Manager (winget)', size: 'about 1 GB', command: 'winget install --id Ollama.Ollama --exact' });
const readiness = (): SetupReadiness => ({
  at: String(Math.random()), verdict: 'not_ready',
  hardware: { gpu: { vendor: 'nvidia', name: 'Test GPU', vramMb: 12288 }, ramTotalMb: 32768, ramFreeMb: 16384, diskFreeBytes: pc.free, cpuLogicalCores: 8, cpuOnly: false },
  engines: [{ id: 'ollama', label: 'Ollama', baseUrl: '', reachable: pc.open, timedOut: false, models: pc.open ? pc.models : [], registered: true }],
  usableModels: (pc.open ? pc.models : []).map((m) => ({ ref: m, engine: 'ollama', engineLabel: 'Ollama', model: m })), model: { selected: pc.selected, usable: Boolean(pc.selected), auto: false },
  workspace: { folder: pc.folder, exists: Boolean(pc.folder), suggested: 'C:\\x\\Documents\\Pandesh', suggestedExists: hadFolder }, computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [], tools: [{ id: 'blender', label: 'Blender', state: 'installed' }] });
const bridge = {
  getSetupReadiness: vi.fn(async () => ({ readiness: readiness(), setupCompletedAt: null, isNewProfile: true })),
  setupDiagnosis: vi.fn(async () => ({ findings: pc.open ? [] : [{ id: pc.installed ? 'engine_not_running' : 'no_engine', severity: 'blocker', what: '', why: '', fix: { kind: 'command', text: 'x' }, needsApproval: true }] })),
  setupCall: vi.fn(async (path: string, method: string, body?: Record<string, unknown>): Promise<unknown> => {
    if (path === '/v1/setup/install' && method === 'POST') {
      if (pc.installed) return { ok: false, installed: true, reason: 'Ollama is already on this PC.', status: install };
      if (!pc.winget) { install = { ...idleInstall, state: 'failed', cause: 'no_winget', message: 'No winget.' }; return { ok: false, reason: 'No winget.', status: install }; }
      asked += 1; install = { ...idleInstall, state: 'proposed', card: card() }; return { ok: true, status: install };
    }
    if (path === '/v1/setup/install/decide') {
      if (body?.id !== install.card?.id || install.state !== 'proposed') return { ok: false, status: install };
      install = { ...install, state: body?.approved ? 'running' : 'declined', startedAt: new Date().toISOString() }; return { ok: true, status: install };
    }
    if (path === '/v1/setup/install/cancel') { install = { ...install, state: 'cancelled' }; return install; }
    if (path === '/v1/setup/install') return install;
    if (path.startsWith('/v1/setup/starter-models')) return { models: [{ name: 'small:4b', engine: 'ollama', sizeBytes: 2.6 * GB, note: 'Fast.' }] };
    if (path === '/v1/setup/download' && method === 'POST') { download = { state: 'running', model: body?.model, completedBytes: GB, totalBytes: 2.6 * GB, percent: 38, message: null }; return { started: true, status: download }; }
    if (path === '/v1/setup/download/cancel') { download = { ...download, state: 'cancelled' }; return download; }
    return download;
  }),
  selectModel: vi.fn(async (ref: string) => { pc.selected = ref; }), createDefaultWorkspaceFolder: vi.fn(async () => 'C:\\x\\Pandesh'), useWorkspace: vi.fn(async (f: string) => { pc.folder = f; }),
  markSetupComplete: vi.fn(async () => ({ setupCompletedAt: 'x' })), openExternalUrl: vi.fn(async () => ({ opened: true })), submitTask: vi.fn(async () => ({ attemptId: 'a1' })), getAttemptJudgement: vi.fn(async () => judged),
  getSnapshot: vi.fn(async () => ({ pendingApproval: pending })), resolveApproval: vi.fn(async () => { pending = null; judged = { status: 'completed', outcome: { state: 'verified', cause: null, reason: null } }; }),
  onEvent: () => () => undefined,
};
let FirstRun: typeof import('../renderer-v2/src/FirstRun').FirstRun;
beforeAll(async () => {
  (window as unknown as { desktop: unknown }).desktop = bridge;
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} })) as never;
  ({ FirstRun } = await import('../renderer-v2/src/FirstRun'));
});
beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear(); pending = null; hadFolder = false; asked = 0; online = true;
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  pc = { installed: false, open: false, models: [], selected: null, folder: null, free: 100 * GB, winget: true };
  install = idleInstall; download = { state: 'idle', model: null, completedBytes: 0, totalBytes: 0, percent: null, message: null };
  judged = { status: 'completed', outcome: { state: 'verified', cause: null, reason: null } };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const pass = async (ms: number) => { const slice = Math.max(100, ms / 60); let left = ms; do { const n = Math.min(slice, left); await act(async () => { await vi.advanceTimersByTimeAsync(n); }); left -= n; } while (left > 0); };
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await pass(0); };
const posts = (path: string) => bridge.setupCall.mock.calls.filter(([p, m]) => p === path && m === 'POST').map(([, , b]) => b);
const text = () => screen.getByRole('dialog').querySelector('.ub-glass')!.textContent!;
const primaries = () => screen.getByRole('dialog').querySelectorAll('.ub-glass .ub-btn.primary');
async function open() { const onClose = vi.fn(); render(React.createElement(FirstRun, { initial: null, onClose })); await pass(0); return onClose; }
async function toPlan() { const onClose = await open(); await press('Let’s begin'); await pass(20); await press('Set everything up for me'); await pass(20); return onClose; }
/** The fake PC finishes what it was asked to do, in order. */
async function finishInstall() { install = { ...install, state: 'done', message: 'Installed.' }; pc.installed = true; pc.open = true; await pass(4000); }
async function finishDownload() { pc.models = ['small:4b']; download = { ...download, state: 'done', percent: 100 }; await pass(12_000); }

describe('one button', () => {
  // Live 2026-12-22: the note's card was behind this screen, and the setup waited for it without a word.
  const noteCard = (file = 'Pandesh-first-note.md') => { pc = { ...pc, installed: true, open: true, models: ['small:4b'] }; judged = { status: 'waiting_for_approval' }; pending = { approvalId: 'p1', toolName: 'authorize_mission', detail: `Pandesh wants to create or change files in C:\\x\\Pandesh for this task.\nFirst file: ${file} (28 bytes).` }; };
  it('the one yes covers the card of its own note in the folder it just made', async () => {
    noteCard(); await toPlan(); await press('Yes, do it'); await pass(20_000);
    expect(bridge.resolveApproval.mock.calls).toEqual([['p1', 'approved']]); expect(text()).toContain('Everything is ready');
  });
  it('a folder that was already there: the note is asked for right here, once', async () => {
    noteCard(); hadFolder = true; await toPlan(); expect(text()).toContain('Use the Pandesh folder you already have'); await press('Yes, do it'); await pass(20_000);
    expect(bridge.resolveApproval).not.toHaveBeenCalled(); expect(text()).toContain('May I write my test note');
    await press('Yes, write it'); await pass(20_000);
    expect(bridge.resolveApproval.mock.calls).toEqual([['p1', 'approved']]); expect(text()).toContain('Everything is ready');
  });
  it('any other card is never answered here', async () => {
    noteCard('taxes.xlsx'); await toPlan(); await press('Yes, do it'); await pass(20_000);
    expect(bridge.resolveApproval).not.toHaveBeenCalled(); expect(screen.getByRole('button', { name: 'Open the chat' })).toBeTruthy();
  });
  it('a fresh PC goes from the scan to the end with exactly one yes', async () => {
    const onClose = await open(); await press('Let’s begin'); await pass(20);
    expect(screen.getByText('Blender')).toBeTruthy(); expect(screen.getByText('I can work with these')).toBeTruthy();
    expect(primaries()).toHaveLength(1); expect(screen.getByRole('button', { name: 'I’ll choose myself' })).toBeTruthy();
    expect(text()).not.toMatch(/\b(engine|model|workspace|thread|winget|port)s?\b/i);
    await press('Set everything up for me'); await pass(20);
    expect(screen.getByRole('heading', { name: 'Here is my plan' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'I will' }).textContent).toContain('Install the free program that runs my brain (Ollama, about 1 GB)');
    expect(screen.getByText(/licence terms/)).toBeTruthy(); expect((document.querySelector('.ub-easy details') as HTMLDetailsElement).open).toBe(false);
    expect(primaries()).toHaveLength(1);
    expect(posts('/v1/setup/install/decide')).toEqual([]); expect(posts('/v1/setup/download')).toEqual([]); expect(bridge.createDefaultWorkspaceFolder).not.toHaveBeenCalled();
    await press('Yes, do it'); await pass(4000);
    expect(posts('/v1/setup/install/decide')).toEqual([{ id: 'c1', approved: true }]); expect(text()).not.toMatch(/[1-9]\d*%/);
    await finishInstall();
    expect(posts('/v1/setup/download')).toEqual([{ model: 'small:4b', approved: true }]); expect(text()).toContain('38%');
    await finishDownload();
    expect(screen.getByRole('heading', { name: 'Everything is ready' })).toBeTruthy();
    expect(bridge.selectModel).toHaveBeenCalledTimes(1); expect(bridge.useWorkspace).toHaveBeenCalledTimes(1); expect(bridge.submitTask).toHaveBeenCalledTimes(1);
    expect(posts('/v1/setup/install')).toHaveLength(1); expect(posts('/v1/setup/install/decide')).toHaveLength(1); expect(posts('/v1/setup/download')).toHaveLength(1);
    await press('Start using Pandesh'); await pass(3000); expect(onClose).toHaveBeenCalledWith(true); expect(localStorage.getItem('pandesh.setup.easy')).toBeNull();
  });
  it('a PC that has everything installs and downloads nothing', async () => {
    pc = { ...pc, installed: true, open: true, models: ['m'], selected: 'm', folder: 'C:\\x' };
    await toPlan();
    expect(screen.getByText('Everything I need is already on this PC.')).toBeTruthy(); expect(screen.getByRole('list', { name: 'Already here' }).children).toHaveLength(3);
    await press('Yes, do it'); await pass(8000);
    expect(screen.getByRole('heading', { name: 'Everything is ready' })).toBeTruthy();
    expect(posts('/v1/setup/install')).toEqual([]); expect(posts('/v1/setup/download')).toEqual([]); expect(bridge.createDefaultWorkspaceFolder).not.toHaveBeenCalled();
  });
  it('Not now declines the card and nothing happens; Escape does the same', async () => {
    await toPlan(); await press('Not now'); await pass(3000);
    expect(screen.getByText('Nothing was installed or downloaded.')).toBeTruthy(); expect(posts('/v1/setup/install/decide')).toEqual([{ id: 'c1', approved: false }]);
    await press('Set everything up for me'); await pass(20); fireEvent.keyDown(window, { key: 'Escape' }); await pass(3000);
    expect(posts('/v1/setup/install/decide').map((b) => b?.approved)).toEqual([false, false]); expect(posts('/v1/setup/download')).toEqual([]); expect(bridge.submitTask).not.toHaveBeenCalled();
  });
  it('choosing myself opens today’s steps and asks Core for nothing', async () => {
    await open(); await press('Let’s begin'); await pass(20); await press('I’ll choose myself'); await pass(20);
    expect(screen.getByText(/Step 2 of 6/)).toBeTruthy(); expect(screen.getByRole('button', { name: /Set up Ollama/ })).toBeTruthy();
    expect(posts('/v1/setup/install')).toEqual([]);
  });
});

describe('every failure has one sentence and one next button', () => {
  const failure = () => screen.getByRole('alert').textContent;
  it('offline: nothing is started until the connection is back', async () => {
    await toPlan(); online = false; await press('Yes, do it'); await pass(20);
    expect(failure()).toContain('not connected to the internet'); expect(primaries()).toHaveLength(1); expect(posts('/v1/setup/install/decide')).toEqual([]);
    online = true; await press('Try again'); await pass(20); expect(posts('/v1/setup/install/decide')).toEqual([{ id: 'c1', approved: true }]);
  });
  it('no space: said before anything is offered', async () => {
    pc.free = 2 * GB; await toPlan();
    expect(failure()).toContain('not enough free space'); expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy(); expect(posts('/v1/setup/install')).toEqual([]);
  });
  it('permission refused: trying again shows a new card and asks again', async () => {
    await toPlan(); await press('Yes, do it'); await pass(20);
    install = { ...install, state: 'failed', cause: 'permission', message: 'Refused.' }; await pass(4000);
    expect(failure()).toContain('did not get it');
    await press('Try again'); await pass(20);
    expect(screen.getByRole('heading', { name: 'Here is my plan' })).toBeTruthy(); expect(posts('/v1/setup/install/decide')).toHaveLength(1);
  });
  it('winget missing: the website, then check again', async () => {
    pc.winget = false; await toPlan();
    expect(failure()).toContain('from the Ollama website'); await press('Get it from the website'); expect(bridge.openExternalUrl).toHaveBeenCalledWith('https://ollama.com/download');
    pc.installed = true; pc.open = true; await press('I did that, check again'); await pass(20); expect(screen.getByRole('list', { name: 'I will' }).textContent).toContain('Download my brain');
  });
  it('installed but not open: says how to open it', async () => {
    pc.installed = true; await toPlan();
    expect(failure()).toContain('open it from the Start menu'); expect(posts('/v1/setup/install')).toEqual([]);
    pc.open = true; await press('Check again'); await pass(20); expect(screen.getByRole('heading', { name: 'Here is my plan' })).toBeTruthy();
  });
  it('installed but closed while another program answers: the refusal still says to open it', async () => {
    pc.installed = true; bridge.setupDiagnosis.mockResolvedValueOnce({ findings: [] }); await toPlan();
    expect(failure()).toContain('open it from the Start menu'); expect(posts('/v1/setup/install/decide')).toEqual([]);
  });
  it('installed but never opens: the wait ends', async () => {
    await toPlan(); await press('Yes, do it'); await pass(20); install = { ...install, state: 'done' }; pc.installed = true; await pass(120_000);
    expect(failure()).toContain('not open'); expect(posts('/v1/setup/download')).toEqual([]);
  });
  it('a failed download continues on a button, under the same yes', async () => {
    pc = { ...pc, installed: true, open: true }; await toPlan(); await press('Yes, do it'); await pass(4000);
    download = { ...download, state: 'failed', message: 'Connection reset.' }; await pass(30_000);
    expect(failure()).toContain('did not finish downloading'); expect(posts('/v1/setup/download')).toHaveLength(1);
    await press('Continue the download'); await pass(20); expect(posts('/v1/setup/download')).toHaveLength(2); await finishDownload();
    expect(screen.getByRole('heading', { name: 'Everything is ready' })).toBeTruthy();
  });
  it('an unchecked note is not called done, and there is still a way out', async () => {
    pc = { ...pc, installed: true, open: true, models: ['m'], selected: 'm', folder: 'C:\\x' }; judged = { status: 'completed', outcome: { state: 'executed_unverified', cause: null, reason: 'No file.' } };
    const onClose = await toPlan(); await press('Yes, do it'); await pass(30_000);
    expect(failure()).toContain('could not be checked'); expect(bridge.submitTask).toHaveBeenCalledTimes(1);
    await press('Open the chat anyway'); await pass(3000); expect(onClose).toHaveBeenCalledWith(true);
  });
  it('Stop cancels what runs and nothing more is started', async () => {
    await toPlan(); await press('Yes, do it'); await pass(4000); await press('Stop'); await pass(20_000);
    expect(screen.getByText(/Stopped\./)).toBeTruthy(); expect(posts('/v1/setup/install/cancel')).toHaveLength(1); expect(posts('/v1/setup/download')).toEqual([]);
    expect(localStorage.getItem('pandesh.setup.easy')).toBeNull();
  });
});

describe('closed and opened again', () => {
  it('carries on with a running install, without a second card, install or download', async () => {
    await toPlan(); await press('Yes, do it'); await pass(4000); cleanup(); await pass(5000);
    await open(); await pass(3000);
    expect(screen.getByRole('dialog').dataset.act).toBe('magic'); expect(screen.getByRole('heading', { name: 'Setting everything up' })).toBeTruthy();
    await finishInstall(); cleanup(); await open(); await pass(3000); await finishDownload();
    expect(screen.getByRole('heading', { name: 'Everything is ready' })).toBeTruthy();
    expect(posts('/v1/setup/install')).toHaveLength(1); expect(posts('/v1/setup/install/decide')).toHaveLength(1); expect(posts('/v1/setup/download')).toHaveLength(1);
  });
  it('a finished setup that waits does nothing however long it is left', async () => {
    pc = { ...pc, installed: true, open: true, models: ['m'], selected: 'm', folder: 'C:\\x' }; await toPlan(); await press('Yes, do it'); await pass(8000);
    const before = bridge.setupCall.mock.calls.length; await pass(600_000);
    expect(bridge.setupCall.mock.calls.length).toBe(before); expect(bridge.submitTask).toHaveBeenCalledTimes(1);
  });
});
