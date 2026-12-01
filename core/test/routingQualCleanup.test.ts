/**
 * The qualification harness's cleanup (Build 242, lead review of #168): after a stop because production became
 * active, it never unloads a model production may be using and never loads anything; a normal end restores residency.
 */
import { describe, expect, it } from 'vitest';
import { isProductionActivityReason, planResidencyCleanup } from '../../scripts/lib/routing-qual-cleanup.mjs';

const G12 = 'gemma4:12b';
const G26 = 'gemma4:26b-a4b-it-qat';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';

describe('routing qualification cleanup', () => {
  it('normal end: unloads what the run loaded and reloads what it displaced', () => {
    expect(planResidencyCleanup({ before: [G12], now: [Q27], runModels: [G26, Q27, G12], productionActive: false, productionModels: [] }))
      .toEqual({ unload: [Q27], reload: [G12] });
  });

  it('owner became active: never unloads the model production is using, never reloads anything', () => {
    // The run loaded the 26B; the owner's production turn is now on the 26B as well.
    expect(planResidencyCleanup({ before: [G12], now: [G26], runModels: [G26, Q27, G12], productionActive: true, productionModels: [G26] }))
      .toEqual({ unload: [], reload: [] });
  });

  it('owner became active: releases only the run\'s own scratch model that production is not using', () => {
    expect(planResidencyCleanup({ before: [], now: [Q27, G12], runModels: [Q27], productionActive: true, productionModels: [G12] }))
      .toEqual({ unload: [Q27], reload: [] });
    // A model that was resident before the run is never touched.
    expect(planResidencyCleanup({ before: [G12], now: [G12], runModels: [G12], productionActive: true, productionModels: [] }))
      .toEqual({ unload: [], reload: [] });
  });

  it('recognises the guard reasons that mean production is in use', () => {
    expect(isProductionActivityReason('production busy: 1 running attempt')).toBe(true);
    expect(isProductionActivityReason('the owner sent a message in the last 5 minutes')).toBe(true);
    expect(isProductionActivityReason('production readiness unknown (fetch failed)')).toBe(true);
    expect(isProductionActivityReason('Blender is running')).toBe(false);
    expect(isProductionActivityReason('ComfyUI queue is not empty')).toBe(false);
  });
});
