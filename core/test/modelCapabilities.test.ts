import { describe, expect, it } from 'vitest';
import { APPROVED_LOCAL_MODELS } from '../shared/approvedModels';
import { MODEL_CAPABILITIES, TASK_CLASSES, capabilityOf, footprintMiB, typicalCallMs } from '../shared/modelCapabilities';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

describe('measured capability table (Build 242)', () => {
  it('covers every approved model, and only approved models', () => {
    for (const m of APPROVED_LOCAL_MODELS) expect(capabilityOf(m), m).toBeDefined();
    for (const e of MODEL_CAPABILITIES) expect(APPROVED_LOCAL_MODELS).toContain(e.model);
  });

  it('carries provenance (source, ISO date, conditions) on every number', () => {
    for (const e of MODEL_CAPABILITIES) {
      const provs = [
        ...e.footprints.map((f) => f.provenance),
        ...(e.latency ? [e.latency.provenance] : []),
        e.complexPrior.provenance,
        ...Object.values(e.classes).map((c) => c!.provenance),
        ...(e.general ? [e.general.provenance] : []),
      ];
      expect(provs.length).toBeGreaterThan(0);
      for (const p of provs) {
        expect(p.source.length, e.model).toBeGreaterThan(5);
        expect(p.date, e.model).toMatch(ISO_DATE);
        expect(p.conditions.length, e.model).toBeGreaterThan(5);
      }
      for (const k of Object.keys(e.classes)) expect(TASK_CLASSES as readonly string[]).toContain(k);
    }
  });

  it('keeps evidence internally consistent', () => {
    for (const e of MODEL_CAPABILITIES) {
      for (const c of [...Object.values(e.classes), e.general].filter(Boolean)) {
        expect(c!.passCount).toBeLessThanOrEqual(c!.sampleCount);
        expect(c!.scenarioCount).toBeLessThanOrEqual(c!.sampleCount);
        if (c!.toolSelectionTotal !== undefined) expect(c!.toolSelectionCorrect ?? 0).toBeLessThanOrEqual(c!.toolSelectionTotal);
      }
      expect(e.maxContextTokens).toBeGreaterThanOrEqual(32_768);
      expect(footprintMiB(e, 32_768)).toBeGreaterThan(0);
    }
  });

  it('looks up footprints by covering context and estimates call time from measured speed', () => {
    const small = capabilityOf('gemma4:12b');
    expect(footprintMiB(small, 32_768)).toBe(8_581);
    expect(footprintMiB(small, 40_000)).toBe(9_474);
    expect(footprintMiB(small, 100_000)).toBeUndefined();
    expect(typicalCallMs(capabilityOf('qwen3.8:27b-mtp-q4_K_M'))).toBeGreaterThan(typicalCallMs(capabilityOf('hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'))!);
    expect(typicalCallMs(undefined)).toBeUndefined();
  });
});
