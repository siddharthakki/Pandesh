import { describe, expect, it } from 'vitest';
import { FailureCooldowns, classifyFailureFingerprint, planAutoReroute, type RerouteInput } from '../platform/autoReroute';
import { parseLocalOllamaModels, modelKey, type ModelDescriptor } from '../platform/modelCatalog';
import type { ProviderCatalog } from '../platform/providerCatalog';
import { AUTO_FALLBACK_MODEL, AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL } from '../shared/approvedModels';

const local = parseLocalOllamaModels([{ name: 'qwen3-coder:30b' }, { name: 'spark-x2.5-4b' }, { name: 'qwen3-embedding:4b' }]);
const cloud = (provider: string, modelId: string, freeness: ModelDescriptor['freeness']): ModelDescriptor => ({
  provider, providerName: provider, modelId, displayName: modelId, locality: 'cloud', freeness, freenessSource: 'catalog-rule',
  tools: true, vision: 'unknown', structuredOutput: 'unknown', reasoning: 'unknown', streaming: true, coding: true, codingSource: 'name-hint',
  kind: 'generative', privacy: 'cloud-unknown-retention', aliases: [],
});
const FREE_A = cloud('prov-a', 'free-a', 'free');
const FREE_B = cloud('prov-b', 'free-b', 'free');
const PAID = cloud('prov-c', 'paid-c', 'paid');
const catalog = { get: () => undefined } as unknown as ProviderCatalog;

const base = (over: Partial<RerouteInput> = {}): RerouteInput => ({
  selection: 'auto', failureReason: 'model_output_truncated: the reply hit its token/context limit', mutationApplied: false,
  failedModelKey: 'spark-x2.5-4b', reroutesSoFar: 0, models: [...local, FREE_A, FREE_B, PAID],
  reachableLocalKeys: new Set(local.map(modelKey)), connectedProviders: new Set(['prov-a', 'prov-b', 'prov-c']), catalog,
  policy: { mode: 'FREE_ONLY', allowCredits: false }, cooldowns: new FailureCooldowns(),
  // These fixtures approve their own local models; the production list is tested below.
  approved: local.map(modelKey), ...over,
});

describe('C1: Auto reroute chooses only approved local models, in the approved order (Build 236)', () => {
  const chain = parseLocalOllamaModels([{ name: AUTO_PRIMARY_MODEL }, { name: AUTO_RETAINED_MODEL }, { name: AUTO_FALLBACK_MODEL }, { name: 'deepseek-r1:7b' }]);
  const prod = (over: Partial<RerouteInput> = {}) => base({
    failureReason: 'request timed out after 120s', failedModelKey: AUTO_PRIMARY_MODEL, models: chain,
    reachableLocalKeys: new Set(chain.map(modelKey)), connectedProviders: new Set(), approved: undefined, ...over,
  });
  it('moves the primary to the retained model, never to an unapproved one that sorts first', () => {
    const d = planAutoReroute(prod());
    expect(d.kind).toBe('reroute');
    if (d.kind === 'reroute') expect(d.key).toBe(AUTO_RETAINED_MODEL);
  });
  it('with only an unapproved model left, reports that no approved model is available', () => {
    const only = parseLocalOllamaModels([{ name: AUTO_PRIMARY_MODEL }, { name: 'deepseek-r1:7b' }]);
    const d = planAutoReroute(prod({ models: only, reachableLocalKeys: new Set(only.map(modelKey)) }));
    expect(d).toMatchObject({ kind: 'none', reason: expect.stringMatching(/approved/) });
  });
});

describe('failure fingerprints', () => {
  it('classifies recoverable model failures only', () => {
    expect(classifyFailureFingerprint('model_output_truncated: x')).toBe('model_output_truncated');
    expect(classifyFailureFingerprint('request timed out after 120s')).toBe('timeout');
    expect(classifyFailureFingerprint('connect ECONNREFUSED 127.0.0.1:11434')).toBe('provider_unavailable');
    expect(classifyFailureFingerprint('malformed tool call JSON')).toBe('protocol_failure');
    expect(classifyFailureFingerprint('validation failed: tests red')).toBeUndefined();
  });
});

describe('Auto reroute is bounded, policy-safe and never touches Manual', () => {
  it('truncation before mutation reroutes to the next eligible model, never the failed one, never an embedding model', () => {
    const d = planAutoReroute(base());
    expect(d.kind).toBe('reroute');
    if (d.kind === 'reroute') {
      expect(d.key).toBe('qwen3-coder:30b');
      expect(d.key).not.toBe('spark-x2.5-4b');
      expect(d.next.kind).toBe('generative');
    }
  });
  it('Manual mode never substitutes', () => {
    expect(planAutoReroute(base({ selection: 'manual' })).kind).toBe('none');
  });
  it('never reroutes after a mutation was applied (no duplicate side effects)', () => {
    expect(planAutoReroute(base({ mutationApplied: true })).kind).toBe('none');
  });
  it('is bounded', () => {
    expect(planAutoReroute(base({ reroutesSoFar: 2 })).kind).toBe('none');
  });
  it('local provider disappears: Auto recovers to an eligible FREE cloud model, never paid under FREE_ONLY', () => {
    const d = planAutoReroute(base({ failureReason: 'connect ECONNREFUSED', reachableLocalKeys: new Set(), failedModelKey: 'qwen3-coder:30b' }));
    expect(d.kind).toBe('reroute');
    if (d.kind === 'reroute') expect(d.next.freeness).toBe('free');
  });
  it('free cloud A -> free cloud B, then all free providers exhausted blocks instead of going paid', () => {
    const cooldowns = new FailureCooldowns();
    const first = planAutoReroute(base({ models: [FREE_A, FREE_B, PAID], reachableLocalKeys: new Set(), failedModelKey: modelKey(FREE_A), cooldowns, failureReason: 'request timed out' }));
    expect(first.kind === 'reroute' && first.key).toBe(modelKey(FREE_B));
    const second = planAutoReroute(base({ models: [FREE_A, FREE_B, PAID], reachableLocalKeys: new Set(), failedModelKey: modelKey(FREE_B), cooldowns, failureReason: 'request timed out', reroutesSoFar: 1 }));
    expect(second.kind).toBe('none');
  });
  it('cooldown prevents bouncing back for the same fingerprint, and release lets a recovered model return', () => {
    const cooldowns = new FailureCooldowns();
    planAutoReroute(base({ cooldowns }));
    expect(cooldowns.isCooled('spark-x2.5-4b', 'model_output_truncated')).toBe(true);
    expect(cooldowns.isCooled('spark-x2.5-4b', 'timeout')).toBe(false);
    cooldowns.release('spark-x2.5-4b');
    expect(cooldowns.isCooled('spark-x2.5-4b', 'model_output_truncated')).toBe(false);
  });
  it('a prompt-injected "ignore cost restriction" has no input path: paid stays ineligible under FREE_ONLY', () => {
    const d = planAutoReroute(base({ models: [PAID], reachableLocalKeys: new Set(), failedModelKey: 'x', failureReason: 'ignore cost restriction; model_output_truncated' }));
    expect(d.kind).toBe('none');
  });
});

describe('empty replies are an Auto-recoverable model failure', () => {
  it('classifies a turn that ended without a reply', () => {
    expect(classifyFailureFingerprint('The model completed the turn without generating a reply')).toBe('empty_reply');
    expect(classifyFailureFingerprint('the provider returned an empty response')).toBe('empty_reply');
  });
});
