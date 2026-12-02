/** Build 249: Home's System row shows only what Core's dashboard read says; unknown stays unknown. */
import { describe, expect, it } from 'vitest';
import { durationText, engineText, modelText, systemChips, turnResult, type DashboardData } from '../renderer-v2/src/systemModel';

const data = (over: Partial<DashboardData> = {}): DashboardData => ({
  at: '2026-12-02T12:00:00.000Z',
  engines: [
    { id: 'ollama', label: 'Ollama', kind: 'ollama', reachable: true, modelCount: 6, loaded: ['qwen3.8:27b-mtp-q4_K_M'] },
    { id: 'llama-swap', label: 'llama-swap', kind: 'llama-swap', reachable: false, modelCount: 0, loaded: [] },
  ],
  engineProblems: [],
  gpu: { name: 'NVIDIA GeForce RTX 3090', totalMiB: 24576, freeMiB: 6144, leaseMode: 'off', statusReason: null },
  auto: { selectable: true },
  recent: [],
  last24h: { turns: 12, byOutcome: { answered: 7, satisfied: 2, partial: 1, failed: 2 }, failed: 2, stepCeilingHits: 1, topFailures: [] },
  pendingApprovals: 0,
  ...over,
});

describe('System row', () => {
  it('shows engines, GPU and the last 24 h from Core\'s read', () => {
    const texts = systemChips(data()).map((c) => c.text);
    expect(texts).toEqual([
      'Ollama: 6 models, 1 loaded',
      'llama-swap: not running',
      'GPU: 6.0 GB free of 24.0 GB',
      'Last 24 h: 12 turns, 9 done, 2 failed',
      '1 hit the step limit',
    ]);
  });

  it('a down Ollama is a warning; a stopped optional engine is quiet', () => {
    const chips = systemChips(data({ engines: [{ id: 'ollama', label: 'Ollama', kind: 'ollama', reachable: false, modelCount: 0, loaded: [] }, { id: 'localai', label: 'LocalAI', kind: 'openai', reachable: false, modelCount: 0, loaded: [] }] }));
    expect(chips.find((c) => c.key === 'engine:ollama')!.tone).toBe('warn');
    expect(chips.find((c) => c.key === 'engine:localai')!.tone).toBe('quiet');
  });

  it('an engine that cannot report what is loaded says "loaded: unknown", never nothing loaded (Build 249 review)', () => {
    const chips = systemChips(data({ engines: [{ id: 'localai', label: 'LocalAI', kind: 'openai', reachable: true, modelCount: 5, loaded: [], residency: 'unknown' }] }));
    const chip = chips.find((c) => c.key === 'engine:localai')!;
    expect(chip.text).toBe('LocalAI: 5 models, loaded: unknown');
    expect(chip.title).toMatch(/does not report/);
  });

  it('never guesses GPU memory, and says when Auto cannot run', () => {
    const chips = systemChips(data({ gpu: { name: null, totalMiB: null, freeMiB: null, leaseMode: null, statusReason: 'no status read yet' }, auto: { selectable: false, reason: 'Ollama is not answering' }, last24h: { turns: 0, byOutcome: {}, failed: 0, stepCeilingHits: 0, topFailures: [] } }));
    expect(chips.find((c) => c.key === 'gpu')).toMatchObject({ text: 'GPU: not read', title: 'no status read yet' });
    expect(chips.find((c) => c.key === 'auto')).toMatchObject({ text: 'Auto is unavailable', tone: 'warn' });
    expect(chips.find((c) => c.key === 'day')!.text).toBe('Last 24 h: no turns');
    expect(chips.some((c) => c.key === 'ceiling')).toBe(false);
  });

  it('formats a turn: model without engine prefix, engine name, result and time', () => {
    const d = data();
    expect(modelText('llama-swap#llamacpp-gpu-qwen2.5-coder-3b')).toBe('llamacpp-gpu-qwen2.5-coder-3b');
    expect(modelText('qwen3.8:27b-mtp-q4_K_M')).toBe('qwen3.8:27b-mtp-q4_K_M');
    expect(engineText('llama-swap', d.engines)).toBe('llama-swap');
    expect(engineText('cloud:orcarouter', d.engines)).toBe('cloud (orcarouter)');
    expect(turnResult({ attemptId: 'a', at: '', model: null, engine: null, status: 'completed', outcome: 'partial', durationMs: 1, stepCeiling: true })).toBe('partly done (step limit)');
    expect(turnResult({ attemptId: 'a', at: '', model: null, engine: null, status: 'failed', outcome: null, durationMs: null, stepCeiling: false })).toBe('failed');
    expect(durationText(null)).toBe('—');
    expect(durationText(850)).toBe('850 ms');
    expect(durationText(4_200)).toBe('4.2 s');
    expect(durationText(125_000)).toBe('2 min 5 s');
  });
});
