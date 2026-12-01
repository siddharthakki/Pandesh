import { describe, expect, it } from 'vitest';
import { AUTO_MODEL, autoModelOptionLabel, modelLabel, modelMenu, type ModelSnapshot } from '../renderer-v2/src/composerModel';

const snap = (p: Partial<ModelSnapshot>): ModelSnapshot => ({ model: null, modelIsAuto: true, installedModels: ['gemma4:26b-a4b-it-qat', 'gemma4:12b'], ...p });

describe('picker default "Auto (measured)" (owner decision D2, Build 242)', () => {
  it('names Auto "measured" only when Core routes by measurement', () => {
    expect(autoModelOptionLabel('on')).toBe('Auto (measured)');
    for (const m of ['shadow', 'off', undefined] as const) expect(autoModelOptionLabel(m)).toBe('Auto (recommended)');
    expect(modelMenu(snap({ autoRouting: 'on' })).options[0]).toEqual({ value: AUTO_MODEL, label: 'Auto (measured)', group: 'auto' });
    expect(modelMenu(snap({ autoRouting: 'shadow' })).options[0].label).toBe('Auto (recommended)');
  });

  it('fresh or unset state (host default Auto) shows Auto (measured) selected once routing is on', () => {
    expect(modelMenu(snap({ autoRouting: 'on' })).selected).toBe(AUTO_MODEL);
  });

  it('a stored explicit pick stays selected; Auto (measured) is offered next to it, never put in its place', () => {
    const menu = modelMenu(snap({ modelIsAuto: false, model: 'gemma4:12b', autoRouting: 'on' }));
    expect(menu.selected).toBe('gemma4:12b');
    expect(menu.options.map((o) => o.label)).toContain('Auto (measured)');
  });

  it('the route line says what ran and whether it was measured', () => {
    expect(modelLabel(snap({ autoRouting: 'on', model: 'gemma4:12b' }))).toBe('gemma4:12b (auto, measured)');
    expect(modelLabel(snap({ autoRouting: 'shadow', model: 'gemma4:12b' }))).toBe('gemma4:12b (auto)');
    expect(modelLabel(snap({ autoRouting: 'on' }))).toMatch(/^Auto \(measured\)/);
    expect(modelLabel(snap({ modelIsAuto: false, model: 'gemma4:12b', autoRouting: 'on' }))).toBe('gemma4:12b');
  });
});
