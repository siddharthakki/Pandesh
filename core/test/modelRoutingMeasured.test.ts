import { describe, expect, it } from 'vitest';
import { AUTO_FALLBACK_MODEL as G12, AUTO_PRIMARY_MODEL as G26, AUTO_RETAINED_MODEL as Q27, routeModel } from '../domain/modelRouting';
import type { RoutingSnapshot } from '../runtime/routing/measuredRouting';

const catalog = { reachable: true, models: [G26, Q27, G12] };
const comfyResident: RoutingSnapshot = {
  fit: new Map([[G26, { verdict: 'refuse' as const }], [Q27, { verdict: 'refuse' as const }], [G12, { verdict: 'fits' as const }]]),
  elapsedMs: 30,
};
const text = 'Remind me tomorrow at 9 to call the dentist';

describe('routeModel with measured routing (Build 242)', () => {
  it('without the option it is exactly the static chain', () => {
    const r = routeModel('baat_kar', undefined, catalog);
    expect(r.selectedModel).toBe(G26);
    expect(r.selectionReason).toBe('Core selected the first installed model in the preference chain.');
    expect('measuredRouting' in r).toBe(false);
    expect(routeModel('baat_kar', undefined, catalog, { measured: { mode: 'off', task: { text } } })).not.toHaveProperty('measuredRouting');
  });

  it('shadow: the static choice runs, the measured one is recorded next to it', () => {
    const r = routeModel('baat_kar', undefined, catalog, { measured: { mode: 'shadow', task: { text }, snapshot: comfyResident } });
    expect(r.selectedModel).toBe(G26);
    expect(r.measuredRouting).toMatchObject({ mode: 'shadow', applied: false, measuredModel: G12, staticModel: G26, taskClass: 'everyday_action', complexity: 'simple', snapshotMs: 30 });
    expect(r.escalationCandidates.map((c) => c.model)).toEqual([Q27, G12]);
  });

  it('on: the measured choice runs, with its reason and a measured recovery order', () => {
    const r = routeModel('baat_kar', undefined, catalog, { measured: { mode: 'on', task: { text }, snapshot: comfyResident } });
    expect(r.selectedModel).toBe(G12);
    expect(r.selectionReason).toMatch(/^Measured routing: gemma4:12b for a simple everyday_action request/);
    expect(r.userOverrode).toBe(false);
    expect(r.routingPolicy).toBe('local-only');
    expect(r.escalationCandidates).toEqual([]); // 26B and 27B cannot fit now
  });

  it('on, but nothing fits: the static choice stands (Build 241 admission reports the GPU state)', () => {
    const none: RoutingSnapshot = { fit: new Map([[G26, { verdict: 'refuse' as const }], [Q27, { verdict: 'refuse' as const }], [G12, { verdict: 'refuse' as const }]]), elapsedMs: 10 };
    const r = routeModel('baat_kar', undefined, catalog, { measured: { mode: 'on', task: { text }, snapshot: none } });
    expect(r.selectedModel).toBe(G26);
    expect(r.measuredRouting?.applied).toBe(false);
  });

  it('the frozen evidence holds no request text', () => {
    const r = routeModel('baat_kar', undefined, catalog, { measured: { mode: 'on', task: { text: 'Remind me to pay invoice 4711 to Zebulon GmbH' } } });
    expect(JSON.stringify(r)).not.toMatch(/4711|Zebulon/);
  });

  it('an image request in "on" mode freezes the vision requirement', () => {
    const r = routeModel('baat_kar', undefined, catalog, { measured: { mode: 'on', task: { text: 'What is in this picture?', hasImage: true } } });
    expect(r.requiredCapabilities.vision).toBe(true);
  });

  // Lead review of #168: the measured work runs inside the submit transaction and must fail soft.
  it('an error in measured routing leaves the static selection and records nothing, in shadow and on', () => {
    const boom = () => { throw new Error('selector bug'); };
    for (const mode of ['shadow', 'on'] as const) {
      const r = routeModel('baat_kar', undefined, catalog, { measured: { mode, task: { text } }, select: boom });
      expect(r.selectedModel).toBe(G26);
      expect(r.selectionReason).toBe('Core selected the first installed model in the preference chain.');
      expect(r).not.toHaveProperty('measuredRouting');
    }
  });
});
