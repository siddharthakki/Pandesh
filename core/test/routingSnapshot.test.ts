import { describe, expect, it } from 'vitest';
import { buildRoutingSnapshot, fitVerdictOf, type FitOracle } from '../runtime/routing/routingSnapshot';

const oracle = (over: Partial<FitOracle> = {}): FitOracle => ({
  previewFit: async (models) => new Map(models.map((m) => [m.model, m.model === 'big' ? { kind: 'refuse' as const, needMiB: 16186, reason: 'no room' } : { kind: 'grant' as const, needMiB: 8581, evict: [], reason: 'fits' }])),
  residentModels: async () => new Set(['small']),
  ...over,
});

describe('routing snapshot from the Build 241 coordinator', () => {
  it('maps dry-run decisions to fit verdicts', () => {
    expect(fitVerdictOf(undefined)).toBe('unknown');
    expect(fitVerdictOf({ kind: 'grant', needMiB: 1, evict: [], reason: '' })).toBe('fits');
    expect(fitVerdictOf({ kind: 'grant', needMiB: 1, evict: [{ modelId: 'x' }], reason: '' })).toBe('fits_after_evicting_idle');
    expect(fitVerdictOf({ kind: 'wait', needMiB: 1, reason: '' })).toBe('wait');
    expect(fitVerdictOf({ kind: 'refuse', needMiB: 1, reason: '' })).toBe('refuse');
  });

  it('collects fit and residency for every candidate', async () => {
    const s = await buildRoutingSnapshot(oracle(), ['big', 'small'], { numCtx: 32_768 });
    expect(s?.fit?.get('big')).toEqual({ verdict: 'refuse', needMiB: 16186, reason: 'no room' });
    expect(s?.fit?.get('small')?.verdict).toBe('fits');
    expect(s?.resident?.has('small')).toBe(true);
  });

  it('no coordinator, unknown status, a throwing oracle or a slow one → undefined (today\'s behaviour), never a delay past the budget', async () => {
    expect(await buildRoutingSnapshot(undefined, ['x'], { numCtx: 32_768 })).toBeUndefined();
    expect(await buildRoutingSnapshot(oracle({ previewFit: async () => undefined, residentModels: async () => undefined }), ['x'], { numCtx: 32_768 })).toBeUndefined();
    expect(await buildRoutingSnapshot(oracle({ previewFit: async () => { throw new Error('boom'); }, residentModels: async () => { throw new Error('boom'); } }), ['x'], { numCtx: 32_768 })).toBeUndefined();
    const t0 = Date.now();
    const slow = oracle({ previewFit: () => new Promise((r) => setTimeout(() => r(new Map()), 5_000)), residentModels: () => new Promise((r) => setTimeout(() => r(new Set()), 5_000)) });
    expect(await buildRoutingSnapshot(slow, ['x'], { numCtx: 32_768, budgetMs: 100 })).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  // Lead review of #168: a synchronous throw (not a rejected promise) inside the oracle must not reject the submit.
  it('an oracle that throws synchronously yields no snapshot instead of an error', async () => {
    const sync = oracle({
      previewFit: (() => { throw new Error('sync boom'); }) as FitOracle['previewFit'],
      residentModels: (() => { throw new Error('sync boom'); }) as FitOracle['residentModels'],
    });
    await expect(buildRoutingSnapshot(sync, ['x'], { numCtx: 32_768 })).resolves.toBeUndefined();
    const half = oracle({ previewFit: (() => { throw new Error('sync boom'); }) as FitOracle['previewFit'] });
    expect((await buildRoutingSnapshot(half, ['small'], { numCtx: 32_768 }))?.resident?.has('small')).toBe(true);
  });
});
