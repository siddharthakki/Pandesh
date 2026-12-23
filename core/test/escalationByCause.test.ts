/**
 * Build 242: escalation by the actual cause. A stronger model only for a model-capability failure; a resource failure
 * steps down (Auto) or is reported (an explicit pick is never swapped for a resource reason); a tool, policy or consent
 * failure never tries another model. Reroute declines those causes and leaves them to escalation.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation, listMessages } from '../domain/conversations';
import { getAttemptContext } from '../domain/attemptContext';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { maybeEscalate, planEscalation, type InstalledModel } from '../runtime/escalation';
import { maybeAutoReroute } from '../runtime/autoRerouteRuntime';
import { FailureCooldowns } from '../platform/autoReroute';
import { beginPracticeTurn } from '../platform/skills/practiceTurns';

const G12 = 'gemma4:12b';
const G26 = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';
const INSTALLED: InstalledModel[] = [
  { name: G12, paramsB: 11.9, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: G26, paramsB: 25.2, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: Q27, paramsB: 27.3, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
];

describe('planEscalation direction and measured order (Build 242)', () => {
  const base = { installed: INSTALLED, needsTools: true, needsVision: false, escalationsSoFar: 0, requestText: 'x' };
  it('steps down to a smaller approved model that fits, never up, never into partial offload', () => {
    expect(planEscalation({ ...base, usedModels: [G26], direction: 'smaller' })).toMatchObject({ kind: 'escalate', model: G12, reason: expect.stringMatching(/smaller approved model/) });
    expect(planEscalation({ ...base, usedModels: [G12], direction: 'smaller' })).toMatchObject({ kind: 'exhausted', reason: expect.stringMatching(/no smaller approved model/) });
    const tight = INSTALLED.map((m) => ({ ...m, estimatedBytes: m.name === G12 ? 9e9 : 17e9 }));
    expect(planEscalation({ ...base, installed: tight, usedModels: [Q27], direction: 'smaller', gpuBudgetBytes: 8e9 }).kind).toBe('exhausted');
  });
  it('follows a frozen measured order among the candidates, keeping the not-weaker rule for stronger', () => {
    expect(planEscalation({ ...base, usedModels: [G12], order: [Q27, G26] })).toMatchObject({ model: Q27 });
    expect(planEscalation({ ...base, usedModels: [G12] })).toMatchObject({ model: G26 });
    expect(planEscalation({ ...base, usedModels: [G26], order: [G12, Q27] })).toMatchObject({ model: Q27 }); // 12B is weaker: excluded
  });
});

describe('maybeEscalate / maybeAutoReroute by cause (Build 242)', () => {
  let dir: string;
  let db: CoreDatabase;
  let conversationId: string;
  let n = 0;
  // The cause gate acts only with measured routing 'on'; the shadow block below proves the default changes nothing.
  const deps = (routingMode: 'on' | 'shadow' | 'off' = 'on') => ({ db, actor: 'test', installedModels: async () => INSTALLED, isMutatingTool: (t: string) => t === 'write_file', mutate: <T,>(fn: () => T) => fn(), routingMode });
  const rerouteDeps = (routingMode: 'on' | 'shadow' | 'off') => ({
    db, actor: 'test', cooldowns: new FailureCooldowns(), isMutatingTool: () => false, routingMode,
    environment: () => ({ models: [], reachableLocalKeys: new Set<string>(), connectedProviders: new Set<string>(), catalog: undefined as never }),
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escalation-cause-'));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  function submit(message: string, model = G26, explicit = false) {
    return submitRequest(db, {
      clientId: 'test-client', currentMessage: message, requestedMode: 'saath_kar', conversationId, workspaceRoot: dir,
      capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {},
      selectedProvider: 'ollama', selectedModel: model,
      // What the desktop sends for a model picked in the picker (desktopSession: userOverrode true, "no substitution").
      ...(explicit ? { modelSelection: {
        requiredCapabilities: { readOnlyExplanation: true, repositoryExploration: true, toolCalling: true, fileModification: true, codingComplexity: 'low' as const, contextRequirement: 'medium' as const, vision: false, validationAndRepair: true },
        selectedProvider: 'ollama', selectedModel: model, selectionReason: `Operator explicitly selected local model ${model}; no substitution`,
        suitabilitySummary: `Using local ${model}.`, userOverrode: true, candidates: [], escalationCandidates: [], routingPolicy: 'local-only' as const,
      } } : {}),
    }).attempt!.id;
  }
  const tool = (a: string, name: string, status = 'succeeded', evidence = '') =>
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?)', [`t-${++n}`, a, name, '{}', status, new Date().toISOString(), evidence]);
  const event = (a: string, eventType: string, metadata: Record<string, unknown>) => recordRuntimeEvent(db, { domain: 'attempt', entityId: a, eventType, actor: 'test', metadata });
  const unfinished = (a: string) => { db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [a]); event(a, 'turn_unfinished', { reason: 'step_failed_twice' }); };
  const fail = (a: string, reason: string) => db.run("UPDATE attempts SET status = 'failed', failureReason = ? WHERE id = ?", [reason, a]);
  const skipped = (a: string) => db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_skipped_cause'", [a]);
  const chat = () => listMessages(db, conversationId).map((m: { content: string }) => m.content);

  it('a model that failed the same step twice goes to a stronger model', async () => {
    const a = submit('Remind me tomorrow at 9 to call the dentist', G12);
    unfinished(a);
    event(a, 'final_verification_recorded', { state: 'failed', cause: 'advice_instead_of_action' });
    const next = await maybeEscalate(deps(), a);
    expect(getAttemptContext(db, next!.id).selectedModel).toBe(G26);
  });

  it('an Academy practice turn stays with its model; the same turn outside practice is handed on', async () => {
    const a = submit('Write the summary to report.md', G12); unfinished(a);
    const end = beginPracticeTurn(a, { candidateDir: null, supersedes: null, onlyModel: G12 }); const before = chat().length;
    try { expect(await maybeAutoReroute(rerouteDeps('on'), a)).toBeUndefined(); expect(await maybeEscalate(deps(), a)).toBeUndefined(); } finally { end(); }
    expect(chat()).toHaveLength(before); expect(await maybeEscalate(deps(), a)).toBeTruthy();
  });

  it('a load timeout is never handed to a bigger model; the person is told why', async () => {
    const a = submit('Summarise my notes', G26);
    event(a, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true, durationMs: 180_000 });
    fail(a, `${G26} timed out loading after 180 s: the local model server is busy or out of GPU memory`);
    expect(await maybeEscalate(deps(), a)).toBeUndefined();
    expect(JSON.parse(skipped(a)!.metadata)).toMatchObject({ cause: 'load_timeout', action: 'report' });
    // One attempt, nothing freed: the line says exactly that, never "twice".
    expect(chat().at(-1)).toBe('**Not handed to another model:** the model did not finish loading.');
  });

  it('out of GPU memory steps down to the smaller model for Auto and is reported for an explicit pick', async () => {
    const auto = submit('Write the summary to notes.md', G26);
    fail(auto, `${G26} was not loaded: does not fit beside the other GPU users (oom)`);
    const next = await maybeEscalate(deps(), auto);
    expect(getAttemptContext(db, next!.id).selectedModel).toBe(G12);
    expect(chat().at(-1)).toMatch(/could not run here:.*Continuing with \*\*gemma4:12b\*\*, a smaller model/);

    // A different request: the same text would return the step-down successor that is still active (duplicate protection).
    const pick = submit('Write the agenda to agenda.md', G26, true);
    expect(getAttemptContext(db, pick).modelSelection?.userOverrode).toBe(true);
    fail(pick, `${G26} was not loaded: does not fit beside the other GPU users (oom)`);
    expect(await maybeEscalate(deps(), pick)).toBeUndefined();
    expect(JSON.parse(skipped(pick)!.metadata)).toMatchObject({ cause: 'oom', action: 'report' });
    // Nothing freed memory on this build, so the line does not say it did.
    expect(chat().at(-1)).toBe('**Not handed to another model:** the model you picked does not fit in graphics memory right now.');
  });

  it('after an out-of-memory step-down, a later capability failure never picks a model bigger than the one that could not run', async () => {
    const first = submit('Write the summary to summary.md', G26);
    fail(first, `${G26} was not loaded: does not fit beside the other GPU users (oom)`);
    const stepped = await maybeEscalate(deps(), first);
    expect(getAttemptContext(db, stepped!.id).selectedModel).toBe(G12);
    unfinished(stepped!.id); // the 12B then built nothing: a capability failure, which normally goes up
    expect(await maybeEscalate(deps(), stepped!.id)).toBeUndefined();
    const exhausted = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_exhausted'", [stepped!.id]);
    expect(JSON.parse(exhausted!.metadata).reason).toMatch(/bigger than one that already could not run/);
    expect(db.get("SELECT 1 AS x FROM attempts a JOIN attempt_contexts c ON c.attemptId = a.id WHERE a.predecessorAttemptId = ?", [stepped!.id])).toBeUndefined();
  });

  it('a connector failure and a policy refusal are not handed to another model', async () => {
    const a = submit('Read the attachment in my last invoice email', G12);
    tool(a, 'gmail_read_attachment', 'failed', '{"error":"Gmail is not connected; reconnect Google"}');
    unfinished(a);
    expect(await maybeEscalate(deps(), a)).toBeUndefined();
    expect(JSON.parse(skipped(a)!.metadata)).toMatchObject({ cause: 'tool_execution_failure', action: 'report' });

    const b = submit('Search the web for that again', G12);
    event(b, 'repeated_failed_call_refused', {});
    unfinished(b);
    expect(await maybeEscalate(deps(), b)).toBeUndefined();
    expect(JSON.parse(skipped(b)!.metadata)).toMatchObject({ cause: 'policy_block' });
  });

  it('Auto reroute declines a resource failure and leaves it to escalation; a model failure still reroutes', async () => {
    const a = submit('Summarise my notes', G26);
    event(a, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true });
    fail(a, `${G26} timed out loading after 180 s: the local model server is busy or out of GPU memory`);
    expect(await maybeAutoReroute(rerouteDeps('on'), a)).toBeUndefined();
    const declined = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'attempt_reroute_declined'", [a]);
    expect(JSON.parse(declined!.metadata).reason).toMatch(/load timeout: .*escalation decides/);
  });

  // Lead review of #168: shadow (the default) must change nothing; it only records what the gate would have done.
  describe('in shadow and off, today\'s ladder runs unchanged', () => {
    for (const mode of ['shadow', 'off'] as const) {
      // 2026-12-16: the old behaviour (up to the 26B, then the 27B, 180 s each on the same stuck Ollama) is gone; see stuckEngineFailover.test.ts.
      it(`${mode}: a load timeout no longer goes up the ladder on the engine that timed out; the gate's decision is only recorded`, async () => {
        const a = submit(`Summarise my notes (${mode})`, G26);
        event(a, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true, durationMs: 180_000 });
        fail(a, `${G26} timed out loading after 180 s: the local model server is busy or out of GPU memory`);
        const before = chat().length;
        expect(await maybeEscalate(deps(mode), a)).toBeUndefined(); // no other engine offered: reported, no Ollama model is tried again
        expect(db.get('SELECT 1 AS x FROM attempts WHERE predecessorAttemptId = ?', [a])).toBeUndefined();
        expect(skipped(a)).toBeUndefined();
        const observed = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_cause_observed'", [a]);
        expect(JSON.parse(observed!.metadata)).toMatchObject({ cause: 'load_timeout', wouldDo: 'report', mode });
        expect(chat().slice(before).join('\n')).not.toMatch(/Not handed to another model/);
      });

      it(`${mode}: Auto reroute is not declined for the cause; it is only recorded`, async () => {
        const a = submit(`Summarise my notes again (${mode})`, G26);
        event(a, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true });
        fail(a, `${G26} timed out loading after 180 s: the local model server is busy or out of GPU memory`);
        await maybeAutoReroute(rerouteDeps(mode), a);
        const declined = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'attempt_reroute_declined'", [a]);
        expect(JSON.parse(declined?.metadata ?? '{}').reason ?? '').not.toMatch(/escalation decides/);
        expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'reroute_cause_observed'", [a])).toBeTruthy();
      });

      it(`${mode}: a failed load with an outcome word ("(oom)") reaches escalation only in 'on', as before`, async () => {
        const a = submit(`Write the summary (${mode})`, G26);
        fail(a, `${G26} was not loaded: does not fit beside the other GPU users (oom)`);
        expect(await maybeEscalate(deps(mode), a)).toBeUndefined();
        expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType LIKE 'escalation%'", [a])).toBeUndefined();
        expect(db.get('SELECT 1 AS x FROM attempts WHERE predecessorAttemptId = ?', [a])).toBeUndefined();
      });
    }
  });
});
