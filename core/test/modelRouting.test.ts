import { describe, expect, it } from 'vitest';
import {
  AUTO_FALLBACK_MODEL,
  AUTO_PRIMARY_MODEL,
  AUTO_RETAINED_MODEL,
  routeModel,
} from '../domain/modelRouting';
import { LOCAL_CORE_QUESTION_PROFILE } from '../runtime/localCoreQuestion';
import { AUTONOMOUS_MISSION_PROFILE } from '../runtime/missionLoop';
import { CoreError } from '../domain/errors';

const reachable = (models: string[]) => ({ reachable: true, models });

describe('Core-owned local model routing', () => {
  it('selects the primary for every request kind', () => {
    const catalog = reachable([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL]);
    expect(routeModel('baat_kar', undefined, catalog).selectedModel).toBe(AUTO_PRIMARY_MODEL);
    expect(routeModel('saath_kar', LOCAL_CORE_QUESTION_PROFILE, catalog).selectedModel).toBe(AUTO_PRIMARY_MODEL);
    expect(routeModel('saath_kar', AUTONOMOUS_MISSION_PROFILE, catalog).selectedModel).toBe(AUTO_PRIMARY_MODEL);
    expect(routeModel('karke_dikha', undefined, catalog).selectedModel).toBe(AUTO_PRIMARY_MODEL);
  });

  it('falls back to the light model when the primary and the retained model are not installed', () => {
    const result = routeModel('saath_kar', LOCAL_CORE_QUESTION_PROFILE, reachable([AUTO_FALLBACK_MODEL]));
    expect(result.selectedModel).toBe(AUTO_FALLBACK_MODEL);
    expect(result.candidates.find((candidate) => candidate.model === AUTO_PRIMARY_MODEL)).toMatchObject({ available: false });
    expect(result.candidates.find((candidate) => candidate.model === AUTO_FALLBACK_MODEL)).toMatchObject({ available: true });
  });

  // C1 (Build 236): only an approved model is ever selected; with none installed, the limitation is reported.
  it('fails closed with the approved list named when no approved model is installed, whatever else is installed', () => {
    expect(() => routeModel('karke_dikha', AUTONOMOUS_MISSION_PROFILE, reachable(['nomic-embed-text:latest'])))
      .toThrow(CoreError);
    expect(() => routeModel('karke_dikha', AUTONOMOUS_MISSION_PROFILE, reachable(['unrelated:model']))).toThrow(/approved/);
    expect(() => routeModel('baat_kar', undefined, reachable(['gemma4:e4b', 'gemma3:4b']))).toThrow(/approved/);
    // A newly installed, unapproved model never becomes a candidate next to an approved one.
    const result = routeModel('baat_kar', undefined, reachable(['hf.co/prithivMLmods/Qwen3.8-27B-pi-adapted-GGUF:Q4_K_M', AUTO_FALLBACK_MODEL]));
    expect(result.selectedModel).toBe(AUTO_FALLBACK_MODEL);
    expect(result.candidates.map((c) => c.model)).toEqual([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL]);
  });

  // D9: an unreachable catalog never "selects" a model it cannot see installed.
  it('refuses to select a model when catalog discovery is unreachable', () => {
    expect(() => routeModel('saath_kar', LOCAL_CORE_QUESTION_PROFILE, { reachable: false, models: [] })).toThrow(/not reachable/);
  });

  it('freezes the introspected window of the selected model with its provenance', () => {
    const catalog = { reachable: true, models: [AUTO_PRIMARY_MODEL, AUTO_FALLBACK_MODEL], contextWindows: { [AUTO_PRIMARY_MODEL]: 16_384 } };
    expect(routeModel('baat_kar', undefined, catalog)).toMatchObject({
      contextWindowTokens: 16_384,
      contextWindowSource: 'provider_introspection',
    });
  });

  it('omits the window when introspection returned nothing, so Core records its assumption', () => {
    const result = routeModel('baat_kar', undefined, reachable([AUTO_PRIMARY_MODEL]));
    expect(result).not.toHaveProperty('contextWindowTokens');
    expect(result).not.toHaveProperty('contextWindowSource');
    // Only the *selected* model's window matters, not another model's.
    const other = routeModel('baat_kar', undefined, { reachable: true, models: [AUTO_PRIMARY_MODEL], contextWindows: { [AUTO_FALLBACK_MODEL]: 65_536 } });
    expect(other).not.toHaveProperty('contextWindowTokens');
  });

  it('honours an explicit override but never above the introspected window', () => {
    const catalog = { reachable: true, models: [AUTO_PRIMARY_MODEL], contextWindows: { [AUTO_PRIMARY_MODEL]: 16_384 } };
    expect(routeModel('baat_kar', undefined, catalog, { contextWindowOverrideTokens: 8192 }))
      .toMatchObject({ contextWindowTokens: 8192, contextWindowSource: 'explicit_config' });
    expect(routeModel('baat_kar', undefined, catalog, { contextWindowOverrideTokens: 65_536 }))
      .toMatchObject({ contextWindowTokens: 16_384, contextWindowSource: 'explicit_config' });
    expect(routeModel('baat_kar', undefined, reachable([AUTO_PRIMARY_MODEL]), { contextWindowOverrideTokens: 12_000 }))
      .toMatchObject({ contextWindowTokens: 12_000, contextWindowSource: 'explicit_config' });
  });

  it('records accurate capability requirements for read-only questions and mutations', () => {
    const catalog = reachable([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL]);
    expect(routeModel('saath_kar', LOCAL_CORE_QUESTION_PROFILE, catalog).requiredCapabilities).toMatchObject({
      readOnlyExplanation: true,
      repositoryExploration: true,
      toolCalling: true,
      fileModification: false,
      validationAndRepair: false,
    });
    expect(routeModel('saath_kar', AUTONOMOUS_MISSION_PROFILE, catalog).requiredCapabilities).toMatchObject({
      fileModification: true,
      validationAndRepair: true,
    });
  });
});
