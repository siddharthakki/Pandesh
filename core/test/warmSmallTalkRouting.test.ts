/**
 * Build 262: small talk never pays a model swap. Production 2026-12-04: "Hi" took 19.3 s, 18.1 s of it loading Gemma,
 * while the approved Qwen 27B was already on the GPU from an earlier task.
 */
import { describe, expect, it } from 'vitest';
import { AUTO_FALLBACK_MODEL as G12, AUTO_PRIMARY_MODEL as G26, AUTO_RETAINED_MODEL as Q27, routeModel } from '../domain/modelRouting';

const catalog = { reachable: true, models: [G26, Q27, G12] };
const shadow = (text: string) => ({ mode: 'shadow' as const, task: { text } });

describe('warm small talk', () => {
  it('answers "Hi" on the approved model that is already loaded, and says why', () => {
    const r = routeModel('saath_kar', undefined, catalog, { measured: shadow('Hi'), residentModels: new Set([Q27]) });
    expect(r.selectedModel).toBe(Q27);
    expect(r.selectionReason).toMatch(/^Warm small talk: .*already loaded/);
    expect(r.escalationCandidates.map((c) => c.model)).toEqual([G26, G12]);
  });

  it('changes nothing when the usual model is loaded, nothing is loaded, residency is unknown, or the task is not small talk', () => {
    expect(routeModel('saath_kar', undefined, catalog, { measured: shadow('Hi'), residentModels: new Set([G26, Q27]) }).selectedModel).toBe(G26);
    expect(routeModel('saath_kar', undefined, catalog, { measured: shadow('Hi'), residentModels: new Set() }).selectedModel).toBe(G26);
    expect(routeModel('saath_kar', undefined, catalog, { measured: shadow('Hi') }).selectedModel).toBe(G26);
    const work = 'Read every invoice in my Downloads folder, total them by month, and write a CSV report with a chart.';
    expect(routeModel('saath_kar', undefined, catalog, { measured: shadow(work), residentModels: new Set([Q27]) }).selectedModel).toBe(G26);
  });

  it('never uses a loaded model that is not approved for Auto', () => {
    expect(routeModel('saath_kar', undefined, catalog, { measured: shadow('Hi'), residentModels: new Set(['llama3:8b']) }).selectedModel).toBe(G26);
  });
});
