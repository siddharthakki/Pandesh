/** @vitest-environment jsdom */
/** The first run as a person meets it: each act, leaving it at any moment, and every failure with its next step. Simulated host; nothing is installed or downloaded. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SetupReadiness, StepId } from '../renderer-v2/src/firstRunModel';
import type { InstallStatus } from '../renderer-v2/src/firstrun/unboxingModel';

interface Pc { engine: boolean; models: string[]; selected: string | null; folder: string | null; gpu: boolean }
let pc: Pc; let probe: () => Promise<void>; let install: InstallStatus; let download: Record<string, unknown>; let judged: Record<string, unknown>;
const idleInstall: InstallStatus = { state: 'idle', card: null, cause: null, message: null, startedAt: null, approvedAt: null };
const card = { id: 'c1', engine: 'ollama', label: 'Ollama', description: 'The simplest way.', packageId: 'Ollama.Ollama', source: 'Windows Package Manager (winget)', size: 'about 1 GB', command: 'winget install --id Ollama.Ollama --exact' };
const readiness = (): SetupReadiness => ({
  at: '1', verdict: pc.selected ? 'ready' : 'not_ready',
  hardware: { gpu: pc.gpu ? { vendor: 'nvidia', name: 'Test GPU', vramMb: 12288 } : { vendor: 'none', name: null, vramMb: null }, ramTotalMb: 32768, ramFreeMb: 16384, diskFreeBytes: 100 * 1024 ** 3, cpuLogicalCores: 8, cpuOnly: !pc.gpu },
  engines: [{ id: 'ollama', label: 'Ollama', baseUrl: '', reachable: pc.engine, timedOut: false, models: pc.models, registered: true }],
  usableModels: pc.models.map((m) => ({ ref: m, engine: 'ollama', engineLabel: 'Ollama', model: m })), model: { selected: pc.selected, usable: Boolean(pc.selected), auto: false },
  workspace: { folder: pc.folder, exists: Boolean(pc.folder), suggested: '' }, computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [] });
const bridge = {
  getSetupReadiness: vi.fn(async () => { await probe(); return { readiness: readiness(), setupCompletedAt: null, isNewProfile: true }; }),
  setupDiagnosis: vi.fn(async () => ({ findings: pc.engine ? [] : [{ id: 'no_engine', severity: 'blocker', what: '', why: '', fix: { kind: 'command', text: 'winget install' }, needsApproval: true }] })),
  setupCall: vi.fn(async (path: string, method: string, body?: Record<string, unknown>): Promise<unknown> => {
    if (path === '/v1/setup/install' && method === 'POST') { install = { ...idleInstall, state: 'proposed', card }; return { ok: true, status: install }; }
    if (path === '/v1/setup/install/decide') { install = { ...install, state: body?.approved ? 'running' : 'declined', startedAt: new Date().toISOString() }; return { ok: true, status: install }; }
    if (path === '/v1/setup/install') return install;
    if (path.startsWith('/v1/setup/starter-models')) return { models: [{ name: 'small:4b', engine: 'ollama', sizeBytes: 2.6e9, note: 'Fast.' }] };
    if (path === '/v1/setup/download' && method === 'POST') { download = { state: 'running', model: body?.model, completedBytes: 1e9, totalBytes: 2.6e9, percent: 38, message: null }; return { started: true, status: download }; }
    return download;
  }),
  selectModel: vi.fn(async (ref: string) => { pc.selected = ref; }), createDefaultWorkspaceFolder: vi.fn(async () => 'C:\\x\\Pandesh'), useWorkspace: vi.fn(async (f: string) => { pc.folder = f; }),
  markSetupComplete: vi.fn(async () => ({ setupCompletedAt: 'x' })), openExternalUrl: vi.fn(async () => ({ opened: true })), submitTask: vi.fn(async () => ({ attemptId: 'a1' })), getAttemptJudgement: vi.fn(async () => judged),
  onEvent: () => () => undefined,
};
let FirstRun: typeof import('../renderer-v2/src/FirstRun').FirstRun;
let notes = 0;
class FakeAudio {
  currentTime = 0; sampleRate = 100; state = 'running'; destination = {};
  private param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  private node = () => ({ connect() {}, start() {}, stop() {}, gain: this.param(), frequency: this.param(), detune: this.param(), Q: this.param(), threshold: this.param(), ratio: this.param(), buffer: null, type: '' });
  createGain = this.node; createDynamicsCompressor = this.node; createConvolver = this.node; createBiquadFilter = this.node; createBufferSource = this.node;
  createOscillator = () => { notes += 1; return this.node(); };
  createBuffer = (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) });
  resume = async () => undefined; close = async () => undefined;
}
let reduced = false;
beforeAll(async () => {
  (window as unknown as { desktop: unknown }).desktop = bridge;
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudio;
  window.matchMedia = ((q: string) => ({ matches: reduced && q.includes('reduce'), addEventListener() {}, removeEventListener() {} })) as never;
  ({ FirstRun } = await import('../renderer-v2/src/FirstRun'));
});
beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear(); localStorage.setItem('pandesh.setup.motion', 'full'); reduced = false; notes = 0;
  pc = { engine: false, models: [], selected: null, folder: null, gpu: true }; probe = async () => undefined; install = idleInstall; judged = { status: 'running' };
  download = { state: 'idle', model: null, completedBytes: 0, totalBytes: 0, percent: null, message: null };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks(); });

/** Time passes in small slices, so a timer that React sets while rendering runs too. */
const pass = async (ms: number) => { const slice = Math.max(200, ms / 40); let left = ms; do { const n = Math.min(slice, left); await act(async () => { await vi.advanceTimersByTimeAsync(n); }); left -= n; } while (left > 0); };
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await pass(0); };
const stage = () => screen.getByRole('dialog').dataset.act;
const lit = () => screen.getAllByRole('listitem').filter((l) => l.textContent?.endsWith(': done')).map((l) => l.textContent!.replace(': done', ''));
const said = () => screen.getByTestId('unbox-announce').textContent;
const does = (cue: string) => document.querySelector('.ub-still')?.classList.contains(`do-${cue}`) ?? false;
const cast = () => does('payoff') || does('triumph');
const dialog = () => screen.getByRole('dialog');
const casting = () => [...document.querySelectorAll('.ub-path .casting')].map((e) => (e as HTMLElement).dataset.star);
async function open(startStep?: StepId) { const onClose = vi.fn(); render(React.createElement(FirstRun, { initial: null, startStep, onClose })); await pass(0); return onClose; }

describe('act 1: the awakening', () => {
  it('plays its beats, introduces Pandesh, then waits: nothing moves on by itself', async () => {
    await open();
    expect(stage()).toBe('awakening'); expect(notes).toBeGreaterThan(10);
    expect(document.activeElement?.textContent).toBe('Skip intro');
    await pass(6000);
    expect(screen.getByRole('heading', { name: /I’m Pandesh/ })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Let’s begin');
    await pass(60_000);
    expect(stage()).toBe('awakening'); expect(bridge.getSetupReadiness).not.toHaveBeenCalled();
  });
  it('Skip and Escape both leave the film at once without leaving setup; Set up later leaves setup', async () => {
    const a = await open(); await pass(200); await press('Skip intro');
    expect(stage()).toBe('discovery'); expect(a).not.toHaveBeenCalled(); cleanup();
    const b = await open(); fireEvent.keyDown(window, { key: 'Escape' }); await pass(0);
    expect(stage()).toBe('discovery'); expect(b).not.toHaveBeenCalled(); cleanup();
    const c = await open(); await press('Set up later');
    expect(c).toHaveBeenCalledWith(false); expect(bridge.markSetupComplete).toHaveBeenCalledWith(true);
  });
  it('can be replayed from a later step and returns to that step', async () => {
    await open('workspace'); expect(stage()).toBe('magic');
    await press('Replay intro'); expect(stage()).toBe('awakening');
    await press('Skip intro'); expect(screen.getByText(/Step 4 of 6/)).toBeTruthy();
  });
  it('muted means silent, and it is remembered', async () => {
    await open(); await press('Sound on'); notes = 0;
    await press('Skip intro'); await pass(3000); expect(notes).toBe(0);
    cleanup(); await open(); await pass(6000);
    expect(notes).toBe(0); expect(screen.getByRole('button', { name: 'Sound off' })).toBeTruthy();
  });
  it('reduced motion shows the finished picture at once and offers no way to turn motion on', async () => {
    reduced = true; await open();
    expect(screen.getByRole('dialog').dataset.motion).toBe('still');
    expect(screen.getByRole('button', { name: 'Let’s begin' })).toBeTruthy();
    expect(screen.queryByLabelText(/Effects/)).toBeNull();
    await press('Let’s begin'); await pass(10);
    expect(document.querySelectorAll('.ub-scan .in')).toHaveLength(6);
  });
});

describe('act 2: the discovery', () => {
  it('shows no value before the probe has answered, then exactly what it returned', async () => {
    let answer!: () => void; probe = () => new Promise((r) => { answer = r; });
    await open(); await press('Skip intro'); await pass(20_000);
    expect(document.querySelectorAll('.ub-scan .in')).toHaveLength(0);
    expect((screen.getByRole('button', { name: 'Set everything up for me' }) as HTMLButtonElement).disabled).toBe(true);
    answer(); await pass(0); expect(document.querySelectorAll('.ub-scan .in')).toHaveLength(1);
    expect(said()).toContain('Test GPU'); expect(said()).toContain('None yet');
    await pass(3000);
    expect([...document.querySelectorAll('.ub-scan .in strong')].map((e) => e.textContent)).toEqual(['Test GPU', '32 GB', '8 things at once', '100 GB', 'None yet', 'None yet']);
    expect(document.activeElement?.tagName).toBe('H1');
  });
  it('no graphics card is said kindly, with what it means', async () => {
    pc.gpu = false; await open(); await press('Skip intro'); await pass(3000);
    expect(screen.getByText('No graphics card found')).toBeTruthy(); expect(screen.getByText(/Nothing is wrong with your PC/)).toBeTruthy();
  });
  it('a failed probe shows no facts and can be run again', async () => {
    probe = async () => { throw new Error('Core is away'); };
    await open(); await press('Skip intro'); await pass(2000);
    expect(screen.getByRole('alert').textContent).toContain('Core is away'); expect(document.querySelectorAll('.ub-scan .in')).toHaveLength(0);
    probe = async () => undefined; await press('Scan again'); await pass(3000);
    expect(screen.queryByRole('alert')).toBeNull(); expect(document.querySelectorAll('.ub-scan .in')).toHaveLength(6);
  });
});

describe('act 3: the magic', () => {
  it('no engine: a card, an explicit yes, and a spell only once the engine really answers', async () => {
    await open('engine'); await pass(0); await press(/Set up Ollama/);
    expect(screen.getByText(card.command)).toBeTruthy(); expect(screen.getAllByText('about 1 GB').length).toBeGreaterThan(0);
    expect(bridge.setupCall.mock.calls.some(([p]) => p.endsWith('/decide'))).toBe(false);
    await press('Install Ollama (about 1 GB)');
    expect(bridge.setupCall).toHaveBeenCalledWith('/v1/setup/install/decide', 'POST', { id: 'c1', approved: true });
    await pass(30_000); expect(screen.getByText(/Installing Ollama/)).toBeTruthy(); expect(document.querySelector('progress')).toBeNull(); expect(lit()).toEqual([]);
    install = { ...install, state: 'done', message: 'Ollama is installed.' }; await pass(4000);
    expect(screen.getByText('Waiting for it to start…')).toBeTruthy(); expect(lit()).toEqual([]); expect(cast()).toBe(false);
    pc.engine = true; await pass(4000);
    expect(lit()).toEqual(['Engine']); expect(cast()).toBe(true); expect(said()).toBe('The engine is running and connected.');
  });
  it('Not now and Escape on the card install nothing and stay in setup', async () => {
    const onClose = await open('engine'); await pass(0);
    await press(/Set up Ollama/); await press('Not now'); await press(/Set up Ollama/); fireEvent.keyDown(window, { key: 'Escape' }); await pass(0);
    expect(bridge.setupCall.mock.calls.filter(([p]) => p.endsWith('/decide')).map(([, , b]) => b?.approved)).toEqual([false, false]);
    expect(onClose).not.toHaveBeenCalled();
  });
  it('a failed install says why, offers a retry and the web page, and lights nothing', async () => {
    await open('engine'); await pass(0); await press(/Set up Ollama/); await press(/^Install Ollama/);
    install = { ...install, state: 'failed', cause: 'offline', message: 'The download could not reach the internet.' }; await pass(2000);
    expect(screen.getByRole('alert').textContent).toContain('could not reach the internet');
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy(); expect(lit()).toEqual([]); expect(document.querySelector('.do-fail')).toBeTruthy();
    await press(/ollama\.com instead/); expect(bridge.openExternalUrl).toHaveBeenCalledWith('https://ollama.com/download');
  });
  it('offline: says what still works and what to do', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    await open('engine'); expect(screen.getByRole('alert').textContent).toMatch(/offline.*reconnect/);
  });
  it('a model downloads only when chosen, fails with a way to continue, and is used once it is really there', async () => {
    pc.engine = true; await open('starter'); await pass(0);
    expect(bridge.setupCall.mock.calls.some(([p, m]) => p === '/v1/setup/download' && m === 'POST')).toBe(false);
    await press(/Download small:4b \(2\.4 GB\)/);
    expect((document.querySelector('progress') as HTMLProgressElement).value).toBe(38);
    download = { ...download, state: 'failed', message: 'Connection reset.' }; await pass(2000);
    expect(screen.getByRole('alert').textContent).toContain('Connection reset.'); expect(lit()).toEqual(['Engine']);
    await press('Continue download'); pc.models = ['small:4b']; download = { ...download, state: 'done', percent: 100 }; await pass(2000);
    expect(bridge.selectModel).toHaveBeenCalledWith('small:4b'); await pass(1000); expect(lit()).toEqual(['Engine', 'Model']); expect(cast()).toBe(true);
  });
  it('what this PC already had is lit without a spell', async () => {
    pc = { ...pc, engine: true, models: ['m'], selected: 'm' };
    await open(); await press('Skip intro'); await pass(3000); await press('I’ll choose myself');
    expect(lit()).toEqual(['Engine', 'Model']); expect(cast()).toBe(false);
    await press('Next'); expect(screen.getByText(/Step 4 of 6/)).toBeTruthy(); // the starter download is passed over
    await press('Use Documents\\Pandesh'); expect(does('begin')).toBe(true); await pass(3000); expect(lit()).toEqual(['Engine', 'Model', 'Folder']); expect(cast()).toBe(true);
  });
  it('the first task lights only when it was verified; then the handover ends in the chat', async () => {
    pc = { engine: true, models: ['m'], selected: 'm', folder: 'C:\\x', gpu: true };
    const onClose = await open('try'); await press('Try it');
    judged = { status: 'completed', outcome: { state: 'executed_unverified', cause: null, reason: 'No file.' } }; await pass(1600);
    expect(screen.getByText(/Not checked/)).toBeTruthy(); expect(lit()).not.toContain('First task');
    judged = { status: 'completed', outcome: { state: 'verified', cause: null, reason: null } }; await press('Try it again'); await pass(1600);
    expect(lit()).toContain('First task'); await pass(2500); expect(does('triumph')).toBe(true);
    await press('Start using Pandesh'); expect(stage()).toBe('handover'); expect(bridge.markSetupComplete).toHaveBeenCalledWith(true); expect(onClose).not.toHaveBeenCalled();
    await pass(4000); expect(onClose).toHaveBeenCalledTimes(1); expect(onClose).toHaveBeenCalledWith(true);
  });
  it('the wand starts the work, the ring is the real percentage, each real quarter earns a wave, and the scene ends at a key', async () => {
    pc.engine = true; const onClose = await open('starter'); await pass(0); await press(/Download small:4b/);
    expect(does('begin')).toBe(true); expect(casting()).toEqual(['model']); expect(dialog().classList.contains('payoff')).toBe(false);
    const ring = () => (document.querySelector('.ub-ring') as HTMLElement).style.getPropertyValue('--p'); const line = () => document.querySelector('.ub-line')?.textContent;
    expect(ring()).toBe('38'); await pass(60_000); expect(ring()).toBe('38'); expect(casting()).toEqual(['model']); // however long the show runs, nothing advances
    download = { ...download, percent: 55 }; await pass(1600); expect(ring()).toBe('55'); expect(line()).toContain('Halfway');
    pc.models = ['small:4b']; download = { ...download, state: 'done', percent: 100 }; await pass(3400);
    expect(said()).toBe('A model is ready to think with.'); expect(dialog().classList.contains('payoff')).toBe(true); expect(casting()).toEqual([]);
    fireEvent.keyDown(window, { key: 'Escape' }); await pass(0);
    expect(dialog().classList.contains('payoff')).toBe(false); expect(onClose).not.toHaveBeenCalled(); expect(stage()).toBe('magic');
  });
  it('an install shows no percentage, and a failure ends the spell without a payoff', async () => {
    await open('engine'); await pass(0); await press(/Set up Ollama/); expect(casting()).toEqual([]); await press(/^Install Ollama/); await pass(8000);
    expect(document.querySelector('.ub-ring.turns')).toBeTruthy(); expect(casting()).toEqual(['engine']);
    install = { ...install, state: 'failed', message: 'No.' }; await pass(6000);
    expect(casting()).toEqual([]); expect(does('fail')).toBe(true); expect(dialog().classList.contains('payoff')).toBe(false);
  });
  it('without effects the same work is started, shown and finished, with nothing in between', async () => {
    reduced = true; pc = { ...pc, engine: true, models: ['m'], selected: 'm' }; await open('workspace'); await press('Use Documents\\Pandesh'); await pass(10);
    expect(lit()).toContain('Folder'); expect(document.querySelector('.ub-title')?.textContent).toContain('Your folder is set.');
  });
  it('without a model it cannot pretend to be finished', async () => {
    await open('try'); expect((screen.getByRole('button', { name: 'Start using Pandesh' }) as HTMLButtonElement).disabled).toBe(true); expect(screen.getByText(/needs a model first/)).toBeTruthy();
  });
});
