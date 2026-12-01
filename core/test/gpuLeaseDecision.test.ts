/**
 * GPU lease admission (InferenceLab GPU Lease Protocol v1.1, Core side). Pure decisions with the measured numbers
 * from 2026-12-01: 24,576 MiB card, ~6.7 GB held by other applications, gemma4:26b 16,186 MiB above baseline at 32K.
 */
import { describe, it, expect } from 'vitest';
import { COMMIT_PRESSURE_RATIO, decideAcquire, decideMemory, safetyMarginMiB, SAFETY_MEASURED_MIB, SAFETY_MIB, type ActiveLease, type MemoryView, type CoreResidentModel, type GpuView } from '../runtime/inference/gpuLeaseDecision';

const NOW = 1_000_000_000;
const gpu = (usedMiB: number, externalMiB: number, statusAgeMs = 500): GpuView => ({ totalMiB: 24_576, usedMiB, externalMiB, statusAgeMs });
const core = (modelId: string, vramMiB: number, busy = false): CoreResidentModel => ({ modelId, engine: 'ollama', vramMiB, busy });
const lease = (over: Partial<ActiveLease> = {}): ActiveLease => ({ id: 'gpul_1', holder: 'inferencelab-ninfer', priority: 'background', needMiB: 8_000, materialized: true, releaseRequested: false, ...over });

describe('decideAcquire', () => {
  it('grants when it fits beside what is there, evicting nothing', () => {
    const d = decideAcquire(gpu(6_700, 6_700), [], [], { holder: 'x', priority: 'background', needMiB: 8_581 }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'grant', evict: [] });
  });

  it('a model that is already resident is granted at no cost', () => {
    const d = decideAcquire(gpu(23_344, 6_696), [core('gemma4:26b-a4b-it-qat', 16_648)], [], { holder: 'core:a1', priority: 'interactive', needMiB: 16_186, modelId: 'gemma4:26b-a4b-it-qat', engine: 'ollama' }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'grant', needMiB: 0, evict: [] });
  });

  it('evicts only Pandesh idle models, and only as many as needed', () => {
    const d = decideAcquire(gpu(23_344, 6_696), [core('qwen3.8:27b-mtp-q4_K_M', 16_648)], [], { holder: 'core:a1', priority: 'interactive', needMiB: 8_581, modelId: 'gemma4:12b', engine: 'ollama' }, { nowMs: NOW });
    expect(d.kind).toBe('grant');
    if (d.kind === 'grant') expect(d.evict.map((m) => m.modelId)).toEqual(['qwen3.8:27b-mtp-q4_K_M']);
  });

  it('never evicts a Pandesh model a turn is using: waits instead', () => {
    const d = decideAcquire(gpu(23_344, 6_696), [core('qwen3.8:27b-mtp-q4_K_M', 16_648, true)], [], { holder: 'inferencelab-x', priority: 'background', needMiB: 8_581 }, { nowMs: NOW });
    expect(d.kind).toBe('wait');
  });

  it('refuses what cannot fit beside other applications even with every Pandesh model unloaded, and stops nothing', () => {
    // NInfer 27B needs ~19 GB; 24,576 - 6,696 external - 1,536 safety = 16,344 MiB ceiling.
    const d = decideAcquire(gpu(23_344, 6_696), [core('gemma4:26b-a4b-it-qat', 16_648)], [], { holder: 'inferencelab-ninfer', priority: 'background', needMiB: 19_000 }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'refuse', ceilingMiB: 24_576 - 6_696 - SAFETY_MIB });
    if (d.kind === 'refuse') expect(d.reason).toMatch(/Nothing was stopped/);
  });

  it('refuses when the GPU state is unknown or stale (fail closed)', () => {
    expect(decideAcquire(undefined, [], [], { holder: 'x', priority: 'background', needMiB: 1 }, { nowMs: NOW }).kind).toBe('refuse');
    expect(decideAcquire(gpu(7_000, 7_000, 30_000), [], [], { holder: 'x', priority: 'background', needMiB: 1 }, { nowMs: NOW }).kind).toBe('refuse');
  });

  it('a visible lease holder is not permanent external memory: the next request waits, not refused', () => {
    // NInfer-class lease holds 10 GB (visible in used, so counted in "external" by the status command).
    const held = lease({ needMiB: 10_000, materialized: true });
    const d = decideAcquire(gpu(16_700, 16_700), [], [held], { holder: 'core:a1', priority: 'background', needMiB: 12_000 }, { nowMs: NOW });
    expect(d.kind).toBe('wait');
  });

  it('an interactive request asks background holders to release (cooperative), once', () => {
    const held = lease({ needMiB: 10_000 });
    const d = decideAcquire(gpu(16_700, 16_700), [], [held], { holder: 'core:a1', priority: 'interactive', needMiB: 12_000 }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'wait', requestRelease: ['gpul_1'] });
    const again = decideAcquire(gpu(16_700, 16_700), [], [{ ...held, releaseRequested: true }], { holder: 'core:a1', priority: 'interactive', needMiB: 12_000 }, { nowMs: NOW });
    expect(again).toMatchObject({ kind: 'wait', requestRelease: [] });
  });

  it('a background request never preempts anyone', () => {
    const d = decideAcquire(gpu(16_700, 16_700), [], [lease({ needMiB: 10_000 })], { holder: 'other', priority: 'background', needMiB: 12_000 }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'wait', requestRelease: [] });
  });

  it('a grant whose load is not confirmed is reserved, so two holders cannot load into the same gap', () => {
    const fresh = lease({ needMiB: 9_000, materialized: false });
    const d = decideAcquire(gpu(6_700, 6_700), [], [fresh], { holder: 'other', priority: 'background', needMiB: 9_000 }, { nowMs: NOW });
    expect(d.kind).toBe('wait');
  });

  it('once that load is confirmed it is not counted twice', () => {
    const loaded = lease({ needMiB: 9_000, materialized: true });
    const d = decideAcquire(gpu(15_700, 15_700), [], [loaded], { holder: 'other', priority: 'background', needMiB: 6_000 }, { nowMs: NOW });
    expect(d.kind).toBe('grant');
  });
});

describe('D1 safety margin: 1,024 MiB only for an exact measured footprint', () => {
  // gemma4:26b@32K peaks at 16,186 MiB; the 11-30 baseline had ~7,270 MiB held by other applications.
  const req = { holder: 'core:a1', priority: 'interactive' as const, needMiB: 16_186, modelId: 'gemma4:26b-a4b-it-qat', engine: 'ollama' };

  it('refuses Pandesh\'s primary model at the default 1,536 MiB margin, by the ceiling (24,576 - 7,270 - 1,536 = 15,770 < 16,186)', () => {
    expect(decideAcquire(gpu(7_270, 7_270), [], [], req, { nowMs: NOW })).toMatchObject({ kind: 'refuse', ceilingMiB: 15_770 });
  });

  it('grants it at 1,024 MiB when the footprint was measured at this context and KV type', () => {
    expect(decideAcquire(gpu(7_270, 7_270), [], [], req, { nowMs: NOW, safetyMiB: safetyMarginMiB({ exact: true }) }).kind).toBe('grant');
  });

  it('anything not exact keeps 1,536', () => {
    expect(safetyMarginMiB({ exact: false })).toBe(SAFETY_MIB);
    expect(safetyMarginMiB(undefined)).toBe(SAFETY_MIB);
    expect(SAFETY_MEASURED_MIB).toBe(1024);
  });
});

describe('refuse ceiling counts only confirmed leases (qualification run 4)', () => {
  it('a 19,000 MiB request is refused, not "wait", while an unconfirmed 10,000 MiB lease holds nothing', () => {
    const unconfirmed = lease({ needMiB: 10_000, materialized: false });
    const d = decideAcquire(gpu(9_300, 9_300), [], [unconfirmed], { holder: 'other', priority: 'background', needMiB: 19_000 }, { nowMs: NOW });
    expect(d).toMatchObject({ kind: 'refuse', ceilingMiB: 24_576 - 9_300 - SAFETY_MIB });
  });
});

describe('system memory admission (RAM, commit, page file; owner requirement 2026-12-01)', () => {
  // The incident: CPU-only engines committed 124.4 of 154.3 GB and grew the page file to 92.5 GB with almost no VRAM.
  const incident: MemoryView = { availableRamMiB: 9_000, commitLimitMiB: 158_003, commitUsedMiB: 127_385, pageFileUsedMiB: 94_720 };
  const roomy: MemoryView = { availableRamMiB: 40_000, commitLimitMiB: 158_003, commitUsedMiB: 60_000 };

  it('refuses a CPU-only load (no VRAM) that does not fit the remaining commit, and stops nothing', () => {
    const d = decideAcquire(gpu(6_700, 6_700), [], [], { holder: 'inferencelab-cpu', priority: 'background', needMiB: 0, needRamMiB: 40_000 }, { nowMs: NOW, memory: incident });
    expect(d.kind).toBe('refuse');
    if (d.kind === 'refuse') expect(d.reason).toMatch(/not enough system memory.*page file in use 94720 MiB.*Nothing was stopped/);
  });

  it('at 90 % of the commit limit every new load waits, even one that needs only VRAM', () => {
    const tight: MemoryView = { availableRamMiB: 20_000, commitLimitMiB: 100_000, commitUsedMiB: 90_000 };
    const d = decideAcquire(gpu(6_700, 6_700), [], [], { holder: 'x', priority: 'background', needMiB: 4_000 }, { nowMs: NOW, memory: tight });
    expect(d).toMatchObject({ kind: 'wait' });
    if (d.kind === 'wait') expect(d.reason).toMatch(/commit pressure/);
  });

  it('memory unknown: a load that declares RAM is refused (fail closed); a VRAM-only load is decided on VRAM as before', () => {
    expect(decideAcquire(gpu(6_700, 6_700), [], [], { holder: 'x', priority: 'background', needMiB: 0, needRamMiB: 8_000 }, { nowMs: NOW }).kind).toBe('refuse');
    expect(decideAcquire(gpu(6_700, 6_700), [], [], { holder: 'x', priority: 'background', needMiB: 4_000 }, { nowMs: NOW }).kind).toBe('grant');
  });

  it('an unconfirmed lease reserves its RAM: the second holder waits rather than overcommitting', () => {
    // RAM free after safety 35,904; commit free after safety 89,811. 20,000 fits alone, not beside a 20,000 reservation.
    const other = lease({ needMiB: 0, needRamMiB: 20_000, materialized: false });
    const req = { holder: 'second', priority: 'background' as const, needMiB: 0, needRamMiB: 20_000 };
    expect(decideAcquire(gpu(6_700, 6_700), [], [], req, { nowMs: NOW, memory: roomy }).kind).toBe('grant');
    expect(decideAcquire(gpu(6_700, 6_700), [], [other], req, { nowMs: NOW, memory: roomy }).kind).toBe('wait');
  });

  it('decideMemory has no objection when there is room', () => {
    expect(decideMemory(roomy, [], 10_000)).toBeUndefined();
    expect(roomy.commitUsedMiB / roomy.commitLimitMiB).toBeLessThan(COMMIT_PRESSURE_RATIO);
  });
});
