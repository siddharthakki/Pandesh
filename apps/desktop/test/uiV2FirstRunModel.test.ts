import { describe, it, expect } from 'vitest';
import { initialStep, PRIVACY_POINTS, STEPS, canFinish, engineSummaries, hardwareLines, modelOffers, nextStep, noEngineHelp, prevStep, readyRows, shouldShowWizard, speedNote, type SetupReadiness } from '../renderer-v2/src/firstRunModel';

const base = (over: Partial<SetupReadiness> = {}): SetupReadiness => ({
  at: '', verdict: 'not_ready',
  hardware: { gpu: { vendor: 'nvidia', name: 'RTX 4090', vramMb: 24576 }, ramTotalMb: 32768, ramFreeMb: 16384, diskFreeBytes: 200 * 1024 ** 3, cpuLogicalCores: 16, cpuOnly: false },
  engines: [], usableModels: [], model: { selected: null, usable: false, auto: false },
  workspace: { folder: null, exists: false, suggested: 'C:\\Users\\x\\Documents\\Pandesh' }, computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [], ...over,
});

describe('first-run wizard model', () => {
  it('walks the four steps in order and stops at the ends', () => {
    expect(STEPS.map((s) => s.id)).toEqual(['pc', 'engine', 'workspace', 'ready']);
    expect(nextStep('pc')).toBe('engine'); expect(nextStep('engine')).toBe('workspace'); expect(nextStep('workspace')).toBe('ready'); expect(nextStep('ready')).toBe('ready');
    expect(prevStep('ready')).toBe('workspace'); expect(prevStep('pc')).toBe('pc');
  });

  it('opens for an unusable model or a new profile; a working existing install is never interrupted', () => {
    const usable = base({ model: { selected: 'qwen3:4b', usable: true, auto: false } });
    expect(shouldShowWizard(null, null, true)).toBe(false);
    expect(shouldShowWizard(base(), '2026-12-14T00:00:00Z', false)).toBe(true);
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
    expect(hardwareLines(cpu)).toContain('Graphics: no dedicated graphics card found');
    expect(hardwareLines(cpu)).toContain('Free disk space: could not be read');
    expect(speedNote(base())).toMatch(/quickly/);
  });

  it('a non-NVIDIA graphics card is named and still treated as processor speed', () => {
    const amd = base({ hardware: { gpu: { vendor: 'amd', name: 'AMD Radeon RX 7800', vramMb: null }, ramTotalMb: 16384, ramFreeMb: 8000, diskFreeBytes: 50 * 1024 ** 3, cpuLogicalCores: 12, cpuOnly: true } });
    expect(speedNote(amd)).toMatch(/AMD graphics card/);
    expect(hardwareLines(amd)[0]).toBe('Graphics: AMD Radeon RX 7800');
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
