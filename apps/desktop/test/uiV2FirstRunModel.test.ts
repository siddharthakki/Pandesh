import { describe, it, expect } from 'vitest';
import { commandOf, findingRows, type SetupFinding, canDownloadStarter, connectNotice, connectableEngines, downloadActions, downloadText, firstTaskGoal, judgeFirstTask, starterQuery, initialStep, PRIVACY_POINTS, STEPS, canFinish, engineSummaries, modelOffers, nextStep, noEngineHelp, prevStep,  readyRows, shouldShowWizard, lookAgainFirst, speedNote, type SetupReadiness,
  DEFERRED_PERMISSIONS_NOTE, micCheckResultText, voiceCheckLine, type MicCheckState } from '../renderer-v2/src/firstRunModel';
import { engineRoute, scanRows } from '../renderer-v2/src/firstrun/unboxingModel';

const base = (over: Partial<SetupReadiness> = {}): SetupReadiness => ({
  at: '', verdict: 'not_ready',
  hardware: { gpu: { vendor: 'nvidia', name: 'RTX 4090', vramMb: 24576 }, ramTotalMb: 32768, ramFreeMb: 16384, diskFreeBytes: 200 * 1024 ** 3, cpuLogicalCores: 16, cpuOnly: false },
  engines: [], usableModels: [], model: { selected: null, usable: false, auto: false },
  workspace: { folder: null, exists: false, suggested: 'C:\\Users\\x\\Documents\\Pandesh' }, computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [], ...over,
});

describe('first-run wizard model', () => {
  it('walks the four steps in order and stops at the ends', () => {
    expect(STEPS.map((s) => s.id)).toEqual(['pc', 'engine', 'starter', 'workspace', 'ready', 'try']);
    expect(nextStep('pc')).toBe('engine'); expect(nextStep('engine')).toBe('starter'); expect(nextStep('starter')).toBe('workspace'); expect(nextStep('workspace')).toBe('ready'); expect(nextStep('ready')).toBe('try'); expect(nextStep('try')).toBe('try');
    expect(prevStep('ready')).toBe('workspace'); expect(prevStep('pc')).toBe('pc');
  });

  it('opens for an unusable model or a new profile; a working existing install is never interrupted', () => {
    const usable = base({ model: { selected: 'qwen3:4b', usable: true, auto: false } });
    expect(shouldShowWizard(null, null, true)).toBe(false);
    expect(shouldShowWizard(base(), '2026-12-14T00:00:00Z', false)).toBe(true);
    expect(shouldShowWizard(base({ usableModels: [{ ref: 'a', engine: 'ollama', engineLabel: 'Ollama', model: 'a' }] }), '2026-12-14T00:00:00Z', false)).toBe(false); // the chosen one is not up yet, others are
    expect([lookAgainFirst('2026-12-14T00:00:00Z', false), lookAgainFirst(null, false), lookAgainFirst(null, true)]).toEqual([true, true, false]);
    expect(shouldShowWizard(usable, null, true)).toBe(true); // new profile
    expect(shouldShowWizard(usable, null, false)).toBe(false); // existing, working, no record yet
    expect(shouldShowWizard(usable, '2026-12-14T00:00:00Z', true)).toBe(false);
    expect(shouldShowWizard(base(), null, false)).toBe(true); // existing, model not usable
  });

  it('an existing profile with an unusable model starts at the engine step; others at This PC', () => {
    const usable = base({ model: { selected: 'x', usable: true, auto: false } });
    expect(initialStep(base(), false)).toBe('engine');
    expect(initialStep(base(), true)).toBe('pc');
    expect(initialStep(usable, true)).toBe('pc');
    expect(initialStep(null, false)).toBe('pc');
  });

  it('"use existing" offers Core\'s own ref, so the existing selection API accepts it', () => {
    const r = base({ usableModels: [
      { ref: 'qwen3:4b', engine: 'ollama', engineLabel: 'Ollama', model: 'qwen3:4b' },
      { ref: 'llama-swap#qwen4', engine: 'llama-swap', engineLabel: 'llama-swap', model: 'qwen4', note: 'may run partly on the CPU' },
    ] });
    expect(modelOffers(r)).toEqual([
      { ref: 'qwen3:4b', label: 'Use qwen3:4b on Ollama' },
      { ref: 'llama-swap#qwen4', label: 'Use qwen4 on llama-swap', note: 'may run partly on the CPU' },
    ]);
    expect(noEngineHelp(r)).toBeNull();
    expect(modelOffers(r, 1)).toHaveLength(1);
  });

  it('nothing found: two plain options, no install, no jargon', () => {
    const help = noEngineHelp(base())!;
    expect(help.options).toHaveLength(2);
    const all = JSON.stringify(help);
    expect(all).not.toMatch(/\bCore\b|worker/i);
    expect(all).toMatch(/does not install anything|Pandesh does not install/);
  });

  it('an engine that runs but is not connected is said so', () => {
    const r = base({ engines: [{ id: 'lm-studio', label: 'LM Studio', baseUrl: '', reachable: true, timedOut: false, models: ['phi-3'], registered: false }] });
    expect(engineSummaries(r)[0].text).toMatch(/LM Studio is running with 1 model, but Pandesh is not connected/);
    expect(noEngineHelp(r)!.title).toMatch(/not connected/);
  });

  it('CPU-only wording is honest and not an error', () => {
    const cpu = base({ hardware: { gpu: { vendor: 'none', name: null, vramMb: null }, ramTotalMb: 8192, ramFreeMb: 3000, diskFreeBytes: null, cpuLogicalCores: 4, cpuOnly: true } });
    expect(speedNote(cpu)).toMatch(/processor/);
    expect(speedNote(cpu)).toMatch(/slow/);
    expect(speedNote(cpu)).toMatch(/Nothing is wrong/);
    expect(scanRows(cpu)[0]).toMatchObject({ value: 'No graphics card found', tone: 'absent' });
    expect(scanRows(cpu)[3]).toMatchObject({ value: 'Could not be read', tone: 'unknown' });
    expect(speedNote(base())).toMatch(/quickly/);
  });

  it('a non-NVIDIA graphics card is named and still treated as processor speed', () => {
    const amd = base({ hardware: { gpu: { vendor: 'amd', name: 'AMD Radeon RX 7800', vramMb: null }, ramTotalMb: 16384, ramFreeMb: 8000, diskFreeBytes: 50 * 1024 ** 3, cpuLogicalCores: 12, cpuOnly: true } });
    expect(speedNote(amd)).toMatch(/AMD graphics card/);
    expect(scanRows(amd)[0]).toMatchObject({ value: 'AMD Radeon RX 7800', detail: 'Video memory could not be read' });
  });

  it('ready check lists each problem and lets the person finish only with a usable model', () => {
    const ok = base({ verdict: 'partially_ready', model: { selected: '__auto__', usable: true, auto: true }, items: [{ id: 'no_workspace', severity: 'advice', title: 'No workspace folder yet', detail: 'd', fix: 'pick_workspace' }] });
    const rows = readyRows(ok);
    expect(rows.map((x) => [x.id, x.ok, x.blocker])).toEqual([['model_ok', true, false], ['no_workspace', false, false]]);
    expect(canFinish(ok)).toBe(true);
    expect(canFinish(base())).toBe(false);
    expect(canFinish(null)).toBe(false);
  });

  it('states the privacy promises: local, phone off, cloud off', () => {
    const t = PRIVACY_POINTS.join(' ');
    expect(t).toMatch(/stays on this PC/); expect(t).toMatch(/Phone access is off/); expect(t).toMatch(/Cloud models are off/);
  });
});

describe('first-run phase 2 model', () => {
  const eng = (id: string, registered: boolean, reachable = true) => ({ id, label: id, baseUrl: 'http://127.0.0.1:1234', reachable, timedOut: false, models: ['m'], registered });
  it('offers "Use this engine" only for engines that run but are not connected', () => {
    const r = base({ engines: [eng('ollama', true), eng('lm-studio', false), eng('jan', false, false)] });
    expect(connectableEngines(r).map((e) => e.id)).toEqual(['lm-studio']);
  });
  it('connect notices: success, already connected, restart needed, refusal', () => {
    expect(connectNotice('LM Studio', { connected: true, changed: true, restartNeeded: false }).text).toMatch(/now connected/);
    expect(connectNotice('LM Studio', { connected: true, changed: false, restartNeeded: false }).text).toMatch(/already connected/);
    expect(connectNotice('LM Studio', { connected: true, changed: true, restartNeeded: true }).text).toMatch(/Restart Pandesh/);
    expect(connectNotice('X', { connected: false, changed: false, restartNeeded: false, reason: 'only an engine on this PC' })).toMatchObject({ error: true });
  });
  it('downloads need Ollama; the query carries the hardware tier; actions follow the state', () => {
    expect(canDownloadStarter(base()).ok).toBe(false);
    expect(canDownloadStarter(base({ engines: [eng('ollama', true)] })).ok).toBe(true);
    expect(starterQuery(base())).toBe('/v1/setup/starter-models?ramMb=32768&cpuOnly=0&vramMb=24576');
    const d = { model: 'qwen3:4b', completedBytes: 1e9, totalBytes: 2e9, percent: 50, message: null };
    expect(downloadActions({ ...d, state: 'running' })).toEqual({ cancel: true, resume: false });
    expect(downloadActions({ ...d, state: 'cancelled' })).toEqual({ cancel: false, resume: true });
    expect(downloadActions({ ...d, state: 'interrupted' }).resume).toBe(true);
    expect(downloadText({ ...d, state: 'running' })).toMatch(/50%/);
  });
  it('the first task says "Done and checked" only when Core judged it verified', () => {
    expect(judgeFirstTask({ status: 'completed', outcome: { state: 'verified', cause: null, reason: null } }).kind).toBe('verified');
    for (const state of ['executed_unverified', 'answered', 'partial', 'failed', 'unknown']) {
      const v = judgeFirstTask({ status: 'completed', outcome: { state, cause: null, reason: 'no proof the file exists' } });
      expect(v.kind).toBe('not_verified'); expect(v.text).not.toMatch(/Done and checked/); expect(v.text).toMatch(/no proof the file exists/);
    }
    expect(judgeFirstTask({ status: 'completed' }).kind).toBe('running'); // completed without a judgement yet is not success
    expect(judgeFirstTask(null).kind).toBe('running');
    expect(judgeFirstTask({ status: 'failed' }).kind).toBe('not_verified');
    expect(judgeFirstTask({ status: 'running', outcome: { state: 'awaiting_approval', cause: null, reason: null } }).kind).toBe('waiting_approval');
    expect(firstTaskGoal('2026-12-14')).toMatch(/Pandesh-first-note\.md.*2026-12-14/);
  });
  describe('Setup Doctor findings', () => {
    const f = (id: string, severity: SetupFinding['severity'], fix: SetupFinding['fix'] = null): SetupFinding => ({ id, severity, what: id, why: 'w', fix, needsApproval: true });
    const noEngine = f('no_engine', 'blocker', { kind: 'command', text: 'winget install --id Ollama.Ollama -e (about 1 GB). Pandesh asks before installing.' });
    it('orders blockers, then advice, then info, keeping order inside a group', () => {
      const rows = findingRows([f('a', 'info'), f('b', 'advice'), f('c', 'blocker'), f('d', 'blocker'), f('e', 'advice')]);
      expect(rows.map((x) => x.id)).toEqual(['c', 'd', 'b', 'e', 'a']);
    });
    it('commandOf strips the trailing explanation and full stop', () => {
      expect(commandOf('winget install --id Ollama.Ollama -e (about 1 GB). Pandesh asks before installing.')).toBe('winget install --id Ollama.Ollama -e');
      expect(commandOf('ollama pull gemma4:12b')).toBe('ollama pull gemma4:12b');
      expect(commandOf('ollama pull qwen3:4b (recommended for this PC: a small 4B model).')).toBe('ollama pull qwen3:4b');
    });
    it('rows carry a copy command only for command fixes', () => {
      const rows = findingRows([noEngine, f('act', 'advice', { kind: 'action', text: 'Open Ollama.' })]);
      expect(rows[0].copyCommand).toBe('winget install --id Ollama.Ollama -e');
      expect(rows[1].copyCommand).toBeNull(); expect(rows[1].fixText).toBe('Open Ollama.');
    });
    it('offers the Ollama install only when Core found no engine and winget exists', () => {
      expect(engineRoute([noEngine])).toBe('install');
      expect(engineRoute([f('no_engine', 'blocker', { kind: 'download', text: 'Download Ollama from https://ollama.com/download' })])).toBe('download_page');
      expect(engineRoute([f('engine_not_running', 'blocker', { kind: 'action', text: 'Open Ollama' })])).toBe('start_it');
      expect(engineRoute([f('no_model', 'blocker', { kind: 'command', text: 'ollama pull x' })])).toBe('none');
      expect(engineRoute([])).toBe('none');
    });
  });

  describe('progressive permissions (roadmap R6)', () => {
    it('the voice check line follows the readiness probe state', () => {
      expect(voiceCheckLine('ready')).toContain('Voice is set up');
      expect(voiceCheckLine('missing')).toContain('No microphone');
      expect(voiceCheckLine('unknown')).toContain('Not sure yet');
    });

    it('mic check results speak plainly in each state', () => {
      expect(micCheckResultText('idle')).toBe('');
      expect(micCheckResultText('testing')).toContain('Listening');
      expect(micCheckResultText('ok')).toContain('Microphone works');
      expect(micCheckResultText('failed', 'the microphone was not allowed')).toContain('not allowed');
      expect(micCheckResultText('failed')).toContain('could not be opened');
    });

    it('screen and computer control get a one-line deferral reason, never an upfront request', () => {
      expect(DEFERRED_PERMISSIONS_NOTE).toContain('not requested now');
      expect(DEFERRED_PERMISSIONS_NOTE).toContain('first time you use them');
    });
  });
});
