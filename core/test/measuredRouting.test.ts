import { describe, expect, it } from 'vitest';
import { AUTO_FALLBACK_MODEL as G12, AUTO_PRIMARY_MODEL as G26, AUTO_RETAINED_MODEL as Q27 } from '../shared/approvedModels';
import { MODEL_CAPABILITIES, type ModelCapabilityEntry } from '../shared/modelCapabilities';
import { rankForEscalation, resolveRoutingMode, selectMeasured, type FitView, type RoutingSnapshot } from '../runtime/routing/measuredRouting';
import type { TaskProfile } from '../runtime/routing/taskProfile';

const ALL = [G26, Q27, G12];
const profile = (p: Partial<TaskProfile> = {}): TaskProfile => ({ taskClass: 'chat', complexity: 'simple', needsTools: false, needsVision: false, contextTokens: 50, signals: [], ...p });
const snap = (fit: Record<string, FitView['verdict']>, resident?: string[]): RoutingSnapshot => ({
  fit: new Map(Object.entries(fit).map(([m, verdict]) => [m, { verdict, ...(verdict === 'refuse' ? { reason: 'need 16186 MiB, at most 15770 MiB' } : {}) }])),
  ...(resident ? { resident: new Set(resident) } : {}),
  elapsedMs: 40,
});
const withEntry = (model: string, patch: Partial<ModelCapabilityEntry>): ModelCapabilityEntry[] =>
  MODEL_CAPABILITIES.map((e) => (e.model === model ? { ...e, ...patch } : e));

describe('measured routing (Build 242)', () => {
  it('defaults to shadow; only "on"/"off" change it', () => {
    expect(resolveRoutingMode(undefined)).toBe('shadow');
    expect(resolveRoutingMode('ON')).toBe('on');
    expect(resolveRoutingMode('off')).toBe('off');
    expect(resolveRoutingMode('bogus')).toBe('shadow');
  });

  it('without a GPU snapshot it agrees with the static chain (the 26B) for a simple chat', () => {
    const c = selectMeasured({ profile: profile(), installed: ALL });
    expect(c.model).toBe(G26);
    expect(c.ranked.map((r) => r.model)).toEqual([G26, G12, Q27]);
    expect(c.ranked.find((r) => r.model === Q27)?.behindBecauseOf).toBe('latency');
  });

  it('picks the small model when the primary cannot fit beside the other GPU users (ComfyUI resident)', () => {
    const c = selectMeasured({ profile: profile({ taskClass: 'everyday_action', needsTools: true }), installed: ALL, snapshot: snap({ [G26]: 'refuse', [Q27]: 'refuse', [G12]: 'fits' }) });
    expect(c.model).toBe(G12);
    expect(c.excluded.map((e) => e.model)).toEqual([G26, Q27]);
    expect(c.excluded[0].reason).toMatch(/does not fit beside the other GPU users/);
    expect(c.why).toMatch(/GPU: fits/);
  });

  it('keeps a simple request on the resident small model instead of paying a swap', () => {
    const c = selectMeasured({ profile: profile(), installed: ALL, snapshot: snap({ [G26]: 'fits_after_evicting_idle', [Q27]: 'fits_after_evicting_idle', [G12]: 'fits' }, [G12]) });
    expect(c.model).toBe(G12);
    expect(c.ranked[1].behindBecauseOf).toBe('residency');
  });

  it('moves a complex request to the stronger model even when the small one is resident', () => {
    const c = selectMeasured({ profile: profile({ taskClass: 'build', complexity: 'complex', needsTools: true }), installed: ALL, snapshot: snap({ [G26]: 'fits_after_evicting_idle', [Q27]: 'fits_after_evicting_idle', [G12]: 'fits' }, [G12]) });
    expect(c.model).toBe(G26);
    expect(c.ranked[0].taskFit).toBe('comfortable');
    expect(c.ranked[1].behindBecauseOf).toBe('task_fit');
  });

  // Lead review of #168: with the 26B missing, complex work must go to the 27B, not the 12B the table calls weaker.
  it('without the primary, complex work goes to the 27B; the 12B (weaker on complex work) only when nothing else can run', () => {
    const complex = profile({ taskClass: 'build', complexity: 'complex', needsTools: true });
    const c = selectMeasured({ profile: complex, installed: [Q27, G12] });
    expect(c.model).toBe(Q27);
    expect(c.ranked.find((r) => r.model === G12)).toMatchObject({ taskFit: 'below', behindBecauseOf: 'task_fit' });
    expect(selectMeasured({ profile: complex, installed: [Q27, G12], snapshot: snap({ [Q27]: 'refuse', [G12]: 'fits' }) }).model).toBe(G12);
    // Simple work is unaffected: every qualified model is comfortable and cost decides.
    expect(selectMeasured({ profile: profile(), installed: [Q27, G12] }).model).toBe(G12);
  });

  it('puts a model that would have to wait for the GPU behind every model that can run now', () => {
    const c = selectMeasured({ profile: profile({ taskClass: 'build', complexity: 'complex', needsTools: true }), installed: ALL, snapshot: snap({ [G26]: 'wait', [Q27]: 'refuse', [G12]: 'fits' }) });
    expect(c.ranked.map((r) => [r.model, r.behindBecauseOf])).toEqual([[G12, null], [G26, 'gpu_wait']]);
  });

  it('excludes models whose context cannot hold the request', () => {
    const c = selectMeasured({ profile: profile({ contextTokens: 20_000, complexity: 'standard', taskClass: 'lookup', needsTools: true }), installed: ALL });
    expect(c.model).toBe(G12);
    expect(c.excluded.find((e) => e.model === G26)?.reason).toMatch(/32K is the most/);
  });

  it('excludes a model without sight for an image request', () => {
    const table = withEntry(G26, { vision: false });
    const c = selectMeasured({ profile: profile({ needsVision: true }), installed: ALL, table });
    expect(c.model).not.toBe(G26);
    expect(c.excluded).toContainEqual({ model: G26, reason: 'cannot see images' });
  });

  it('a measured poor record excludes the model while another remains, never otherwise', () => {
    const poorBuild = { passCount: 1, sampleCount: 6, scenarioCount: 3, provenance: { source: 'qualification:test', date: '2026-12-01', conditions: 'test' } };
    const table = withEntry(G26, { classes: { build: poorBuild } });
    const p = profile({ taskClass: 'build', complexity: 'complex', needsTools: true });
    const c = selectMeasured({ profile: p, installed: ALL, table });
    expect(c.model).not.toBe(G26);
    expect(c.excluded.find((e) => e.model === G26)?.reason).toMatch(/poor record for build/);
    const only = selectMeasured({ profile: p, installed: [G26], table });
    expect(only.model).toBe(G26);
  });

  it('a strong measured class record beats the declared prior on complex work', () => {
    const strong = { passCount: 9, sampleCount: 10, scenarioCount: 5, provenance: { source: 'qualification:test', date: '2026-12-01', conditions: 'test' } };
    const table = withEntry(G12, { classes: { multi_step: strong } });
    const c = selectMeasured({ profile: profile({ taskClass: 'multi_step', complexity: 'complex', needsTools: true }), installed: ALL, table, snapshot: snap({ [G26]: 'fits', [Q27]: 'fits', [G12]: 'fits' }, [G12]) });
    expect(c.ranked.filter((r) => r.taskFit === 'comfortable').map((r) => r.model).sort()).toEqual([G26, G12].sort());
    expect(c.model).toBe(G12); // both comfortable; strong tier and residency
  });

  it('an anecdote below the evidence policy neither helps nor hurts', () => {
    const c = selectMeasured({ profile: profile({ taskClass: 'everyday_action', needsTools: true }), installed: ALL });
    const q = c.ranked.find((r) => r.model === Q27)!;
    expect(q.evidence).toMatch(/anecdote 1\/3/);
    expect(q.tier).toBe('strong'); // from the general record, not lowered by 1/3
  });

  it('never routes to an unapproved model, whatever is installed; no approved model → null with reasons', () => {
    const c = selectMeasured({ profile: profile(), installed: ['hf.co/prithivMLmods/Qwen3.8-27B-pi-adapted-GGUF:Q4_K_M', G12] });
    expect(c.model).toBe(G12);
    expect(c.ranked.map((r) => r.model)).toEqual([G12]);
    const none = selectMeasured({ profile: profile(), installed: ALL, snapshot: snap({ [G26]: 'refuse', [Q27]: 'refuse', [G12]: 'refuse' }) });
    expect(none.model).toBeNull();
    expect(none.why).toMatch(/no approved model can take this/);
  });

  it('ranks escalation by the record for the task, excluding models that already tried', () => {
    // The 12B's complex prior is 'below' (weaker on complex work), so after the 26B the 27B comes first.
    expect(rankForEscalation({ profile: profile({ taskClass: 'build', needsTools: true }), installed: ALL, usedModels: [G26] })).toEqual([Q27, G12]);
  });
});
