/**
 * Escalation (owner rule, 2026-11-12): Pandesh does not give up while a stronger model it may use has not tried; a cloud
 * model is never used without asking; when nothing stronger is left it reports from the records why the task is not done.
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
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { callsThatDecide, stepFailedTwice, classifyOfferReply, coreRuleNotice, INVENTORY_MAX_STALE_MS, invalidateLocalModelInventory, localInstalledModels, maybeEscalate, parseParamsB, sizeInName, pendingCloudOffer, permissionBlockNotice, permissionBlockOf, planEscalation, startAcceptedCloudOffer, unfinishedTurnOf, withoutWrongRemedy, type InstalledModel } from '../runtime/escalation';
import { getAttempt } from '../domain/attempts';
import { createApproval, resolveApproval } from '../domain/approvals';
import { startDelegation } from '../domain/delegation';
import { createMission, getMission, updateMission, updateMissionStep } from '../domain/missions';
import { decidePermission } from '../domain/permissionModes';
import { FailureCooldowns } from '../platform/autoReroute';
import { maybeAutoReroute } from '../runtime/autoRerouteRuntime';
import { modelsLine } from '../runtime/missionModels';

/** The owner's PC on 2026-11-12 (Ollama /api/show), trimmed. */
const INSTALLED: InstalledModel[] = [
  { name: 'gemma4:12b', paramsB: 11.9, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: 'qwen3.8:27b-mtp-q4_K_M', paramsB: 27.3, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: 'qwen3-coder:swift-27b', paramsB: 27.3, capabilities: ['tools', 'thinking', 'completion', 'vision'] },
  { name: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', paramsB: 25.2, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: 'gpt-oss:20b', paramsB: 20.9, capabilities: ['completion', 'tools', 'thinking'] },
  { name: 'qwen9b-fixed:latest', paramsB: 8.95, capabilities: ['tools', 'thinking', 'completion', 'vision'] },
  { name: 'hf.co/huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF:Q4_K_M', paramsB: 27.3, capabilities: ['completion', 'tools'] },
  { name: 'nomic-embed-text:latest', paramsB: 0.137, capabilities: ['embedding'] },
];

describe('planEscalation', () => {
  const base = { installed: INSTALLED, needsTools: true, needsVision: false, escalationsSoFar: 0 };

  // C1 (Build 236): only the approved models, in the approved order; never a larger or coder-named unapproved model.
  it('goes from gemma4:12b to the next approved model, whatever the request, never to an unapproved coder', () => {
    expect(planEscalation({ ...base, usedModels: ['gemma4:12b'], requestText: 'Go ahead and build it. I want a working widget please' }))
      .toMatchObject({ kind: 'escalate', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
    expect(planEscalation({ ...base, usedModels: ['gemma4:12b'], requestText: 'Summarise these meeting notes for me' }))
      .toMatchObject({ kind: 'escalate', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
  });

  it('never picks an unapproved model of the same size by its name (the Qwen3.8 adapter on the owner\'s PC)', () => {
    const withAdapter = [...INSTALLED, { name: 'hf.co/prithivMLmods/Qwen3.8-27B-pi-adapted-GGUF:Q4_K_M', paramsB: 27.3, capabilities: ['completion', 'vision', 'tools', 'thinking'] }];
    expect(planEscalation({ ...base, installed: withAdapter, usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], requestText: 'Summarise my week' }))
      .toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
  });

  it('never steps down; with no approved model left it reports the limitation', () => {
    const plan = planEscalation({ ...base, usedModels: ['gemma4:12b', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], escalationsSoFar: 1, requestText: 'build it' });
    expect(plan).toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(planEscalation({ ...base, usedModels: ['gemma4:12b', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', 'qwen3.8:27b-mtp-q4_K_M'], escalationsSoFar: 1, requestText: 'build it' }))
      .toEqual({ kind: 'exhausted', reason: 'qwen3.8:27b-mtp-q4_K_M was already the strongest approved model on this PC that can do this task' });
    const onlyUnapproved = INSTALLED.filter((m) => m.name === 'gemma4:12b' || m.name === 'qwen3-coder:swift-27b');
    expect(planEscalation({ ...base, installed: onlyUnapproved, usedModels: ['gemma4:12b'], requestText: 'build it' }))
      .toMatchObject({ kind: 'exhausted', reason: expect.stringMatching(/approved/) });
  });

  it('a bigger model on another engine is not replaced by an older, smaller one that is called stronger only because the size was unknown', () => {
    const main = 'llama-swap#strata-qwen4-35b-a3b-iq3xxs';
    expect(sizeInName(main)).toBe(35); expect(sizeInName('llama-swap#strata-minimax')).toBeUndefined(); expect(sizeInName('x#gemma-4-12b-it')).toBe(12); expect(sizeInName('x#model-a4b')).toBeUndefined();
    expect(planEscalation({ ...base, usedModels: [main], requestText: 'Write totals.csv', sizeFromName: true })).toEqual({ kind: 'exhausted', reason: `${main} was already the strongest approved model on this PC that can do this task` });
    // A small one there still has bigger ones to hand over to, and a model that gave no answer at all is replaced as before.
    expect(planEscalation({ ...base, usedModels: ['llama-swap#gemma-4-12b-it'], requestText: 'Write totals.csv', sizeFromName: true })).toMatchObject({ kind: 'escalate' });
    expect(planEscalation({ ...base, usedModels: [main], requestText: 'Write totals.csv' })).toMatchObject({ kind: 'escalate' });
  });

  // P1 2026-12-01: the exhausted reason states the real cause, never graphics memory when the strongest model already failed.
  it('says the failing model was already the strongest, not that others do not fit', () => {
    const GiB = 1024 ** 3;
    const sized = INSTALLED.map((m) => ({ ...m, estimatedBytes: m.paramsB > 25 ? 40 * GiB : 10 * GiB }));
    const plan = planEscalation({ ...base, installed: sized, gpuBudgetBytes: 16 * GiB, usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', 'qwen3.8:27b-mtp-q4_K_M'], escalationsSoFar: 1, requestText: 'Jot down: buy toner' });
    expect(plan).toEqual({ kind: 'exhausted', reason: 'qwen3.8:27b-mtp-q4_K_M was already the strongest approved model on this PC that can do this task' });
  });

  it('a larger model that cannot do the task (no vision) is not reported as "does not fit"', () => {
    const GiB = 1024 ** 3;
    const installed: InstalledModel[] = [
      { name: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', paramsB: 25.2, capabilities: ['completion', 'vision', 'tools'], estimatedBytes: 16 * GiB },
      { name: 'qwen3.8:27b-mtp-q4_K_M', paramsB: 27.3, capabilities: ['completion', 'tools'], estimatedBytes: 60 * GiB },
    ];
    const plan = planEscalation({ ...base, installed, needsVision: true, gpuBudgetBytes: 20 * GiB, usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], requestText: 'describe the photo' });
    expect(plan).toEqual({ kind: 'exhausted', reason: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL was already the strongest approved model on this PC that can do this task' });
  });

  it('stops at the limit and respects tools and vision needs', () => {
    expect(planEscalation({ ...base, usedModels: ['gemma4:12b'], escalationsSoFar: 2, requestText: 'x' }).kind).toBe('exhausted');
    expect(planEscalation({ ...base, needsVision: true, usedModels: ['gpt-oss:20b'], requestText: 'describe' })).toMatchObject({ model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
    expect(planEscalation({ ...base, installed: INSTALLED.filter((m) => m.name === 'gemma4:12b'), usedModels: ['gemma4:12b'], requestText: 'x' }).kind).toBe('exhausted');
  });

  it('reads Ollama parameter sizes', () => {
    expect(parseParamsB('27.3B')).toBe(27.3);
    expect(parseParamsB('137M')).toBeCloseTo(0.137);
    expect(parseParamsB('')).toBeUndefined();
  });
});

describe('C4: the inventory survives a brief Ollama outage, boundedly, and never caches a failure (Build 236)', () => {
  let server: http.Server;
  let url: string;
  let showFails = 0;
  beforeEach(async () => {
    invalidateLocalModelInventory();
    showFails = 0;
    server = http.createServer((req, res) => {
      const send = (status: number, obj: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url?.startsWith('/api/tags')) return send(200, { models: [{ name: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', size: 15e9, details: { parameter_size: '25.2B' } }] });
      if (req.url?.startsWith('/api/show')) { if (showFails > 0) { showFails -= 1; return send(500, {}); } return send(200, { capabilities: ['completion', 'tools', 'vision'], model_info: {} }); }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { if (server.listening) await new Promise<void>((r) => server.close(() => r())); invalidateLocalModelInventory(); });

  it('reuses the last list while Ollama does not answer, until the bound or an invalidation', async () => {
    const t0 = Date.now();
    expect((await localInstalledModels(url, t0))?.map((m) => m.name)).toEqual(['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL']);
    await new Promise<void>((r) => server.close(() => r()));
    expect((await localInstalledModels(url, t0 + 60_000))?.map((m) => m.name)).toEqual(['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL']);
    expect(await localInstalledModels(url, t0 + INVENTORY_MAX_STALE_MS + 1)).toBeUndefined();
    invalidateLocalModelInventory();
    expect(await localInstalledModels(url, t0 + 60_000)).toBeUndefined();
  });

  it('one failed /api/show does not hide the model\'s capabilities for the next 5 minutes', async () => {
    showFails = 1;
    expect((await localInstalledModels(url))?.[0].capabilities).toEqual([]);
    expect((await localInstalledModels(url))?.[0].capabilities).toEqual(['completion', 'tools', 'vision']);
  });
});

describe('maybeEscalate', () => {
  let dir: string;
  let db: CoreDatabase;
  let conversationId: string;
  let n = 0;
  const deps = () => ({
    db, actor: 'test', installedModels: async () => INSTALLED, isMutatingTool: (t: string) => t === 'write_file', mutate: <T,>(fn: () => T) => fn(),
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escalation-'));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  function submit(message: string, provider = 'ollama', model = 'gemma4:12b') {
    const r = submitRequest(db, {
      clientId: 'test-client', currentMessage: message, requestedMode: 'saath_kar', conversationId, workspaceRoot: dir,
      capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {},
      selectedProvider: provider, selectedModel: model,
    });
    return r.attempt!.id;
  }
  function tool(attemptId: string, toolName: string, status = 'succeeded') {
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, ?, ?, ?, ?)', [`t-${++n}`, attemptId, toolName, '{}', status, new Date().toISOString()]);
  }
  function endUnfinished(attemptId: string) {
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]);
    recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'turn_unfinished', actor: 'test', metadata: { reason: 'step_failed_twice' } });
  }
  const chat = () => listMessages(db, conversationId).map((m: { content: string }) => m.content);

  // Live 2026-12-22: a list started on a picked Gemma, one job was handed to a 27B model, and that attempt had lost the folder permission.
  describe('inside a mission step', () => {
    const PICKED = { requiredCapabilities: { readOnlyExplanation: true, repositoryExploration: false, toolCalling: true, fileModification: false, codingComplexity: 'none' as const, contextRequirement: 'small' as const, vision: false, validationAndRepair: false }, selectedProvider: 'ollama', selectedModel: 'zeta:1b', selectionReason: 'picked', suitabilitySummary: 'picked', userOverrode: true, candidates: [], escalationCandidates: [] };
    const GEMMA = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
    function step(model: 'picked' | 'auto') {
      const lead = submitRequest(db, { clientId: 'test-client', currentMessage: 'Work through my list', requestedMode: 'baat_kar', conversationId, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: GEMMA,
        ...(model === 'picked' ? { modelSelection: { ...PICKED, selectedModel: GEMMA } } : {}) } as unknown as Parameters<typeof submitRequest>[1]).attempt!.id;
      const a = createApproval(db, { attemptId: lead, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' });
      resolveApproval(db, a.id, { resolution: 'approved', attemptId: lead, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
      const folder = fs.realpathSync.native(dir);
      const m = createMission(db, { conversationId, parentAttemptId: lead, clientId: 'test-client', objective: 'Make the workbook of the invoices', workspaceRoot: folder, selectedProvider: 'ollama', selectedModel: GEMMA, fileGrant: { approvalId: a.id, folder }, list: { maxWorkMs: 3_600_000, until: null },
        steps: [{ agentId: 'operations', title: 'workbook', brief: 'Create the workbook invoices.xlsx', doneWhen: 'invoices.xlsx opens in Excel' }] });
      const child = startDelegation(db, { parentAttemptId: lead, toAgentId: 'operations', brief: 'Create the workbook invoices.xlsx', clientId: 'test-client', defaults: { selectedProvider: 'ollama', selectedModel: GEMMA }, workspaceRoot: folder, conversation: 'own' }).attemptId!;
      updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child });
      const may = (attemptId: string, file: string) => decidePermission(db, { attemptIds: [attemptId], toolName: 'authorize_mission', arguments: { digest: 'sha256:x', path: file }, mutating: true, workspaceRoot: folder }).decision;
      const ran = (attemptId: string, name: string) => db.run('INSERT INTO model_invocations (id, attemptId, requestedProvider, requestedModel, policyProvider, policyModel, actualProvider, actualModel, status, startedAt) VALUES (?,?,?,?,?,?,?,?,?,?)', [`mi-${++n}`, attemptId, 'ollama', name, 'ollama', name, 'ollama', name, 'succeeded', new Date().toISOString()]);
      endUnfinished(child); ran(child, GEMMA);
      return { m, child, may, ran, folder };
    }
    const events = (type: string) => db.all('SELECT 1 FROM runtime_events WHERE eventType = ?', [type]).length;

    it('a picked model is never replaced: no hand-over, no reroute, no other engine, no cloud offer', async () => {
      const s = step('picked');
      const more = { ...deps(), otherEngineModels: async () => { throw new Error('asked for another engine'); }, installedModels: async () => { throw new Error('asked for another model'); }, cloudOffer: () => { throw new Error('offered a cloud model'); } };
      expect(await maybeEscalate(more, s.child)).toBeUndefined();
      db.run("UPDATE attempts SET status = 'failed', failureReason = 'the model could not be loaded' WHERE id = ?", [s.child]);
      expect(await maybeAutoReroute({ db, actor: 'test', cooldowns: new FailureCooldowns(), isMutatingTool: () => false, environment: () => { throw new Error('asked for another model'); } }, s.child)).toBeUndefined();
      expect([events('attempt_escalated'), events('attempt_rerouted'), events('escalation_failed'), events('escalation_skipped_picked_model')]).toEqual([0, 0, 0, 1]);
      expect(modelsLine(db, getMission(db, s.m.id))).toBe(`Model: ${GEMMA}, for every job that ran.`);
    });

    it('with Auto the hand-over stays, keeps the folder permission as it was, and is named in the report', async () => {
      const s = step('auto');
      const next = (await maybeEscalate(deps(), s.child))!.id;
      s.ran(next, 'qwen3.8:27b-mtp-q4_K_M');
      expect(events('attempt_escalated')).toBe(1);
      expect(s.may(next, 'invoices.csv')).toBe('auto_authorize');
      expect(s.may(next, path.join(path.dirname(s.folder), 'elsewhere.csv'))).toBe('review');
      expect(modelsLine(db, getMission(db, s.m.id))).toBe(`Models: job 1: ${GEMMA}, then qwen3.8:27b-mtp-q4_K_M (handed over).`);
      updateMission(db, s.m.id, { status: 'cancelled' });
      expect(s.may(next, 'invoices.csv')).toBe('review');
    });
  });

  // Directive 2026-12-19: a missing program or service is not solved by a stronger model.
  it('the environment block: a last failure saying a program is missing stops escalation; a later success does not', async () => {
    const { environmentBlockOf } = await import('../runtime/escalation');
    const failed = (attemptId: string, output: string, at: string) => db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?)', [`t-${++n}`, attemptId, 'blender_run', '{}', 'failed', at, JSON.stringify({ output })]);
    const a1 = submit('Make a cube in Blender');
    failed(a1, 'Blender is not installed on this PC.', '2026-12-19T10:00:00.000Z');
    expect(environmentBlockOf(db, a1)).toMatch(/not available on this PC/);
    const a2 = submit('Make a cube in Blender');
    failed(a2, 'the scene is not valid: unknown material', '2026-12-19T10:00:00.000Z');
    expect(environmentBlockOf(db, a2)).toBeNull();
    const a3 = submit('Make a cube in Blender');
    failed(a3, 'Blender is not installed on this PC.', '2026-12-19T10:00:00.000Z');
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, ?, ?, ?, ?)', [`t-${++n}`, a3, 'search_files', '{}', 'succeeded', '2026-12-19T10:00:05.000Z']);
    expect(environmentBlockOf(db, a3)).toBeNull();
  });

  // Until 2026-12-23 these went to a stronger model: a word rule or a status line cost minutes for an answer that was right.
  it.each(['nothing_built', 'built_incomplete', 'not_done', 'something new'])('what only a rule or a status line says (%s) costs no second model', async (reason) => {
    const first = submit('Name three board games for four people', 'ollama', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [first]);
    recordRuntimeEvent(db, { domain: 'attempt', entityId: first, eventType: 'turn_unfinished', actor: 'test', metadata: { reason } });
    const before = chat().length;
    expect(await maybeEscalate(deps(), first)).toBeUndefined(); expect(chat()).toHaveLength(before);
  });
  it('the same step failed twice: only for a reason that is not its form, a permission or this PC', () => {
    const failed = (text: string, tool = 'make_chart') => ({ tool, status: 'failed', text });
    expect(stepFailedTwice([failed('series 2 has 3 values, 4 expected'), failed('series 2 has 5 values, 4 expected')])).toBe(true);
    for (const text of ['Validation failed for tool "make_chart": x', 'NOT DONE: the user declined this', 'spawn blender ENOENT', 'Tool make_chart not found', 'NOT DONE: trip.xlsx is open in Excel. Ask the person to save and close it there, then try again.']) expect(stepFailedTwice([failed(text), failed(text)]), text).toBe(false);
    expect(stepFailedTwice([failed('bad'), { tool: 'make_chart', status: 'completed', text: 'ok' }, failed('bad')])).toBe(false);
    expect(stepFailedTwice([failed('bad'), failed('bad'), { tool: 'write_file', status: 'completed', text: 'ok' }])).toBe(false);
  });

  it('a look-up that failed beside others that brought the answer is an extra, not a failed request', () => {
    const c = (tool: string, status: string) => ({ tool, status, text: 'could not be opened' }); const look = (t: string) => /^(?:gmail_|web_)/.test(t);
    const calls = [c('gmail_search', 'completed'), c('gmail_show_attachment', 'failed'), c('gmail_show_attachment', 'failed')];
    expect(stepFailedTwice(callsThatDecide(calls, look, true))).toBe(false);
    // "When should I leave?": the map failed twice, nothing else was found, and there is an answer.
    expect(stepFailedTwice(callsThatDecide([c('gmail_search', 'failed'), c('gmail_search', 'failed')], look, true))).toBe(false);
    // No answer (or one that says it is not done), or a step that makes something: as before.
    expect(stepFailedTwice(callsThatDecide(calls, look, false))).toBe(true); expect(stepFailedTwice(callsThatDecide(calls.slice(1), look, false))).toBe(true);
    expect(stepFailedTwice(callsThatDecide([c('gmail_search', 'completed'), c('make_chart', 'failed'), c('make_chart', 'failed')], look, true))).toBe(true);
  });

  it('a tool call written as text is described as such, not as "nothing was built"', () => {
    const first = submit('Create the file notes.txt in my folder', 'ollama', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [first]);
    recordRuntimeEvent(db, { domain: 'attempt', entityId: first, eventType: 'turn_unfinished', actor: 'test', metadata: { reason: 'tool_call_as_text' } });
    const why = unfinishedTurnOf(db, first, () => false);
    expect(why?.detail).toBe('the model wrote its tool call as text instead of issuing it; the step was not run');
    expect(why?.detail).not.toMatch(/nothing was built/);
  });

  it('a build that ended PARTLY DONE is told to the person and stays with its model', async () => {
    const first = submit('Build a single-file web page rubik_cube.html in my folder', 'ollama', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
    tool(first, 'create_design');
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'Partly done: still missing rubik_cube.html' WHERE id = ?", [first]);
    expect(await maybeEscalate(deps(), first)).toBeUndefined();
  });

  it('a doubt whether the right folder was read is no missing file: no other model is asked', async () => {
    const first = submit('Which files are in the bills folder?', 'ollama', 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
    db.run(`UPDATE attempts SET status = 'failed', failureReason = 'Partly done: still missing no successful read in this turn covered "bills", so the answer above about it was not observed and must not be trusted' WHERE id = ?`, [first]);
    expect(await maybeEscalate(deps(), first)).toBeUndefined();
  });

  it('replays the widget chat: gemma 12B built nothing → gemma 26B → qwen3.8 (approved order) → honest report', async () => {
    const first = submit('Go ahead and build it. I want a working widget please');
    tool(first, 'update_task_outcome'); tool(first, 'navigate_to'); tool(first, 'web_research'); tool(first, 'web_research');
    endUnfinished(first);

    const second = await maybeEscalate(deps(), first);
    expect(second).toBeDefined();
    const ctx2 = getAttemptContext(db, second!.id);
    expect(ctx2.selectedModel).toBe('hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
    expect(ctx2.retryGuidance).toMatch(/gemma4:12b did not finish it: the same step failed twice.*It ran: navigate_to, web_research ×2/);
    expect(chat().at(-1)).toMatch(/\*\*Gemma4 12B did not finish this:\*\* the same step failed twice\. Continuing with \*\*Gemma 4 26B\*\*/);
    // Asking again for the same attempt does not start a second successor.
    expect(await maybeEscalate(deps(), first)).toBeUndefined();

    endUnfinished(second!.id);
    const third = await maybeEscalate(deps(), second!.id);
    expect(getAttemptContext(db, third!.id).selectedModel).toBe('qwen3.8:27b-mtp-q4_K_M');

    endUnfinished(third!.id);
    expect(await maybeEscalate(deps(), third!.id)).toBeUndefined();
    const report = chat().at(-1)!;
    expect(report).toMatch(/^\*\*This is not done\.\*\*/);
    expect(report).toMatch(/\*\*Gemma4 12B\*\*: the same step failed twice\.\n- \*\*Gemma 4 26B\*\*.*\n- \*\*Qwen3.8 27B\*\*/);
    expect(report).toMatch(/A cloud model is never used without your OK/);
  });

  // 2026-11-28: a prompt that filled the window fails the same way on a stronger model, which gets the same window.
  it('a turn whose prompt filled the context window is not handed to a stronger model', async () => {
    const attempt = submit('Check my mail for the damage report');
    recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType: 'model_call', actor: 'test', metadata: { contextExhausted: true, promptTokens: 32_000 } });
    endUnfinished(attempt);
    const before = chat().length;
    expect(await maybeEscalate(deps(), attempt)).toBeUndefined();
    expect(chat().length).toBe(before);
    expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_skipped_context'", [attempt])).toBeTruthy();
  });

  // Everyday tasks, 2026-11-24: a write refused in a read-only folder was handed to two stronger models and the report
  // blamed graphics memory. A permission is not a model problem.
  it('a turn stopped by a permission is not handed to a stronger model and never blames graphics memory', async () => {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ['file_write_refused', { path: 'x.txt', reason: 'read-only folder' }, /this folder is read-only for Pandesh/],
      ['file_write_refused', { path: 'x.txt', reason: 'Plan Only' }, /Plan Only mode/],
      ['file_move_refused', { from: 'a', to: 'b', reason: 'the user declined' }, /you declined the approval/],
      ['file_write_refused', { path: 'x.txt', reason: 'approval timed_out' }, /was not answered/],
    ];
    for (const [eventType, metadata, expected] of cases) {
      const attempt = submit('Create a file shopping.txt with milk, eggs and bread');
      tool(attempt, 'write_file', 'failed');
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType, actor: 'test', metadata });
      endUnfinished(attempt);
      const before = chat().length;
      expect(await maybeEscalate(deps(), attempt)).toBeUndefined();
      // No hand-off notice, no "not done, the stronger models do not fit" report: the turn's own reply carries Core's line.
      expect(chat().slice(before)).toEqual([]);
      expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_skipped_permission'", [attempt])).toBeTruthy();
      expect(db.get('SELECT 1 AS x FROM attempts WHERE predecessorAttemptId = ?', [attempt])).toBeFalsy();
      const block = permissionBlockOf(db, attempt)!;
      expect(block).toMatch(expected);
      const line = permissionBlockNotice(block);
      expect(line).toMatch(/^\*\*Stopped by a permission, not by the model or this PC:\*\*/);
      expect(line).not.toMatch(/graphics memory|stronger models installed/i);
    }
    // The remedy is the product's real one: a read-only folder is changed in the folder menu, never by "Auto".
    expect(permissionBlockNotice('this folder is read-only for Pandesh: you allowed it to read here, not to change anything')).toMatch(/open the folder menu next to the message box.*Switching the permission mode does not change this/);
    expect(permissionBlockNotice('this chat is in Plan Only mode, where nothing is created, changed or run')).toMatch(/from "Plan only" to "Ask permission"/);
    // The model's own wrong remedy is taken out of the reply (both live replies of 2026-11-24, word for word).
    const readOnly = 'this folder is read-only for Pandesh: you allowed it to read here, not to change anything';
    const live1 = 'I could not create the file `notes-today.txt`.\n\nAs I attempted to do, the `write_file` tool returned an error because the folder `D:\\sandbox` is in **Read-only** mode. This means I am only permitted to read and list files here, not create or modify them.\n\nTo allow me to actually create the file, please use the permission menu next to the message box to change the mode to **Auto**. Once that is changed, I will be able to complete the task.';
    const cleaned1 = withoutWrongRemedy(live1, readOnly);
    expect(cleaned1.removed).toBe(2);
    expect(cleaned1.text).not.toMatch(/Auto|permission menu|Once that is changed/);
    expect(cleaned1.text).toMatch(/I could not create the file[\s\S]*not create or modify them\.$/);
    const live2 = '**Why it failed:**\nI attempted to use `write_file` to create the file, but it was blocked.\n\n**To complete this request:**\nYou must change the permission mode to **Auto** using the menu next to the model choice box at the bottom of your window. Once that is done, I will be able to create the file.';
    const cleaned2 = withoutWrongRemedy(live2, readOnly);
    expect(cleaned2.text).toBe('**Why it failed:**\nI attempted to use `write_file` to create the file, but it was blocked.');
    // Nothing else is touched: other blocks, and text that only mentions a mode.
    expect(withoutWrongRemedy(live1, 'you declined the approval')).toEqual({ text: live1, removed: 0 });
    expect(withoutWrongRemedy('This chat is in Ask permission mode. The folder is read-only.', readOnly).removed).toBe(0);
    // The block Core's own mode check records (live, 2026-11-24).
    const blocked = submit('Create a file notes-today.txt with one line');
    recordRuntimeEvent(db, { domain: 'attempt', entityId: blocked, eventType: 'permission_mode_blocked', actor: 'test', metadata: { toolName: 'write_file', reason: 'Read-only folder: the person let Pandesh read this folder but not change it, so write_file was not done.' } });
    expect(permissionBlockOf(db, blocked)).toMatch(/this folder is read-only for Pandesh/);
    // A refusal that IS the model's doing (it wrote a broken table) still goes to a stronger model.
    const modelFault = submit('Create totals.csv from the notes');
    recordRuntimeEvent(db, { domain: 'attempt', entityId: modelFault, eventType: 'file_write_refused', actor: 'test', metadata: { path: 'totals.csv', reason: 'csv not one table' } });
    endUnfinished(modelFault);
    expect(permissionBlockOf(db, modelFault)).toBeNull();
    expect(await maybeEscalate(deps(), modelFault)).toBeDefined();
  });

  // Owner's chat 2026-12-18 (Room #488/#490): "Open it, please." was refused for folder scope, recorded as unfinished and
  // handed to another model, which then tried to copy the document. Any recorded scope refusal stops the hand-off, for every
  // unfinished reason (not only nothing_built), with the real blocker in plain words.
  it('a scope refusal (open, run) is never handed to another model, whatever the unfinished reason', async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['app_open_refused', { name: 'travel-document.pdf', reason: 'outside the authorized folders: it is in a folder Pandesh may not read' }, 'nothing_built'],
      ['app_open_refused', { name: 'travel-document.pdf', reason: 'outside the authorized folders: outside the selected folder' }, 'not_done'],
      ['agent_scope_refused', { tool: 'run_checks', reason: 'outside the authorized folders' }, 'built_incomplete'],
    ];
    for (const [eventType, metadata, reason] of cases) {
      const attempt = submit('Open it, please.');
      tool(attempt, 'open_local_file', 'failed');
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType, actor: 'test', metadata });
      db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attempt]);
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType: 'turn_unfinished', actor: 'test', metadata: { reason } });
      expect(await maybeEscalate(deps(), attempt)).toBeUndefined();
      expect(db.get('SELECT 1 AS x FROM attempts WHERE predecessorAttemptId = ?', [attempt])).toBeFalsy();
      expect(permissionBlockOf(db, attempt)).toBe('the place is outside the folders Pandesh may use');
    }
  });

  // 2026-12-22: Core refused by one of its own fixed rules. A bigger model gets the same request and the same refusal.
  it('a turn left undone by a fixed Core rule is not handed to a stronger model, and the person reads the reason once', async () => {
    for (const eventType of ['office_rebuild_refused', 'operator_bypass_refused', 'office_question_redirected', 'unasked_action_refused', 'scheduled_work_done_now_refused', 'connector_action_refused_by_request_intent']) {
      const attempt = submit('Open sales.xlsx and add a totals row');
      tool(attempt, 'read_file');
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType, actor: 'test', metadata: { toolName: 'create_office_document' } });
      endUnfinished(attempt);
      const before = chat().length;
      expect(await maybeEscalate(deps(), attempt), eventType).toBeUndefined();
      expect(db.get('SELECT 1 AS x FROM attempts WHERE predecessorAttemptId = ?', [attempt])).toBeFalsy();
      expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_skipped_core_rule'", [attempt])).toBeTruthy();
      const said = chat().slice(before);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^\*\*Stopped by a Pandesh rule, not by the model or this PC:\*\*/);
      expect(said[0]).not.toMatch(/graphics memory|stronger models installed|permission/i);
      // Asked again for the same turn: nothing more is written.
      for (let i = 0; i < 20; i += 1) expect(await maybeEscalate(deps(), attempt)).toBeUndefined();
      expect(chat().length).toBe(before + 1);
    }
    expect(coreRuleNotice('the work was asked for on a schedule, so Pandesh set up the schedule and did not also do the work now')).toMatch(/set up the schedule.*No stronger model was tried/);
  });

  it('a turn that was refused by a rule and then went on another way is still handed to a stronger model', async () => {
    const attempt = submit('Open sales.xlsx and add a totals row');
    recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType: 'office_rebuild_refused', actor: 'test', metadata: { toolName: 'create_office_document' } });
    // The model took the way the refusal named; what stopped the turn afterwards was something else.
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, ?, ?, ?, ?)', [`t-${++n}`, attempt, 'office_app_edit', '{}', 'succeeded', new Date(Date.now() + 5_000).toISOString()]);
    endUnfinished(attempt);
    expect(await maybeEscalate(deps(), attempt)).toBeDefined();
    expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_skipped_core_rule'", [attempt])).toBeFalsy();
  });

  it('a scope refusal shows the reason Core recorded, not always "no folder was chosen"', () => {
    const cases: Array<[string, RegExp, RegExp]> = [
      ['the coding agent has no internet access in this task', /not allowed to do this: the coding agent has no internet access in this task/, /works without internet/],
      ['gmail_send_draft is denied by agent:personal@1', /not allowed to do this: gmail_send_draft is denied by agent:personal@1/, /does not have this tool/],
      ['D:\\Other\\a.txt is outside the folders allowed by agent:coding@1', /outside the folders allowed by agent:coding@1/, /choose that folder from the folder menu/],
      ['agent:coding@1 has no filesystem access', /no folder was chosen/, /choose a folder from the folder menu/],
      ['', /no folder was chosen/, /choose a folder from the folder menu/],
    ];
    for (const [reason, block, fix] of cases) {
      const attempt = submit('Ask Coding to do it');
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt, eventType: 'agent_scope_refused', actor: 'test', metadata: { agentId: 'coding', tool: 'x', reason } });
      expect(permissionBlockOf(db, attempt)).toMatch(block);
      expect(permissionBlockNotice(permissionBlockOf(db, attempt)!)).toMatch(fix);
    }
  });

  it('leaves finished, stopped, cloud-picked and side-effect turns alone', async () => {
    const done = submit('build it');
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [done]);
    expect(await maybeEscalate(deps(), done)).toBeUndefined();

    const stopped = submit('build it');
    endUnfinished(stopped);
    db.run("UPDATE attempts SET cancelRequestedAt = ? WHERE id = ?", [new Date().toISOString(), stopped]);
    expect(await maybeEscalate(deps(), stopped)).toBeUndefined();

    const cloud = submit('build it', 'orcarouter', 'deepseek/deepseek-v4-flash-free');
    endUnfinished(cloud);
    expect(await maybeEscalate(deps(), cloud)).toBeUndefined();

    const wrote = submit('build it');
    tool(wrote, 'write_file');
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'timeout waiting for the model' WHERE id = ?", [wrote]);
    expect(await maybeEscalate(deps(), wrote)).toBeUndefined();
  });

  it('continues a model failure with no side effect on the next approved model', async () => {
    const failed = submit('Write me a python script that lists my files');
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'timeout waiting for the model' WHERE id = ?", [failed]);
    const next = await maybeEscalate(deps(), failed);
    expect(getAttemptContext(db, next!.id).selectedModel).toBe('hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL');
  });

  it('asks before any cloud use, and hands the task over only after "yes"', async () => {
    const offer = { provider: 'orcarouter', model: 'z-ai/glm-5.3-flash-free', verifiedFree: true };
    const withOffer = () => ({ ...deps(), cloudOffer: () => offer });
    const first = submit('Go ahead and build it. I want a working widget please');
    endUnfinished(first);
    const second = await maybeEscalate(withOffer(), first);
    endUnfinished(second!.id);
    const third = await maybeEscalate(withOffer(), second!.id);
    endUnfinished(third!.id);
    expect(await maybeEscalate(withOffer(), third!.id)).toBeUndefined();

    const report = chat().at(-1)!;
    expect(report).toMatch(/Want me to hand this to the cloud model z-ai\/glm-5\.3-flash-free/);
    // The offer states the private-data boundary truthfully (audit 2026-11-12, SEC-2).
    expect(report).toMatch(/this request, and which local models tried it/);
    expect(report).toMatch(/does not receive your files, folders, attachments, email, calendar, memory or the earlier messages of this chat/);
    expect(report).toMatch(/Nothing has been sent yet\. Reply \*\*yes\*\*/);

    // The user's "yes" is the next message in the chat.
    const yes = submit('yes');
    const pending = pendingCloudOffer(db, conversationId, getAttempt(db, yes).requestId);
    expect(pending).toEqual({ offerAttemptId: third!.id, provider: 'orcarouter', model: 'z-ai/glm-5.3-flash-free' });
    expect(classifyOfferReply('yes')).toBe('yes');
    // Nothing starts until the engine has recorded the yes.
    expect(startAcceptedCloudOffer(deps(), yes)).toBeUndefined();
    recordRuntimeEvent(db, { domain: 'attempt', entityId: yes, eventType: 'cloud_offer_accepted', actor: 'test', metadata: { ...pending } });

    const cloudAttempt = startAcceptedCloudOffer(deps(), yes);
    const ctx = getAttemptContext(db, cloudAttempt!.id);
    expect(ctx.selectedProvider).toBe('orcarouter');
    expect(ctx.selectedModel).toBe('z-ai/glm-5.3-flash-free');
    expect(ctx.modelSelection).toMatchObject({ cloudChatApproved: true, cloudChatSource: 'approved_offer', cloudSpend: { mode: 'FREE_ONLY', modelFreeness: 'free' } });
    expect(ctx.retryGuidance).toMatch(/local models gemma4:12b, hf\.co\/unsloth\/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL, qwen3\.8:27b-mtp-q4_K_M did not finish it/);
    // Answered once: the offer is no longer pending.
    expect(pendingCloudOffer(db, conversationId, getAttempt(db, submit('yes')).requestId)).toBeNull();

    // The approved cloud model did not finish either: the top of the ladder, an honest report, no second offer.
    endUnfinished(cloudAttempt!.id);
    expect(await maybeEscalate(withOffer(), cloudAttempt!.id)).toBeUndefined();
    const last = chat().at(-1)!;
    expect(last).toMatch(/the cloud model you approved did not finish it either/);
    expect(last).not.toMatch(/Want me to hand this/);
  });

  it('a "no", or any other message, sends nothing', async () => {
    const a = submit('build it');
    endUnfinished(a);
    await maybeEscalate({ ...deps(), installedModels: async () => [], cloudOffer: () => ({ provider: 'orcarouter', model: 'm-free', verifiedFree: true }) }, a);
    expect(chat().at(-1)).toMatch(/Want me to hand this/);
    expect(classifyOfferReply('no')).toBe('no');
    expect(classifyOfferReply('no, keep it local')).toBe('no');
    expect(classifyOfferReply('yes but not now')).toBeNull();
    expect(classifyOfferReply('Status ?')).toBeNull();
    expect(classifyOfferReply('Yes, use the cloud model')).toBe('yes');
    // A new request in between closes the offer.
    submit('What is the weather tomorrow?');
    expect(pendingCloudOffer(db, conversationId, getAttempt(db, submit('yes')).requestId)).toBeNull();
  });

  it('offers nothing when no free cloud model is chosen', async () => {
    const a = submit('build it');
    endUnfinished(a);
    await maybeEscalate({ ...deps(), installedModels: async () => [], cloudOffer: () => undefined }, a);
    expect(chat().at(-1)).toMatch(/choose a free cloud model in Settings → Cloud/);
    expect(db.get("SELECT 1 FROM runtime_events WHERE eventType = 'cloud_offer'")).toBeUndefined();
  });

  it('reports instead of guessing when Ollama cannot list its models', async () => {
    const a = submit('build it');
    endUnfinished(a);
    expect(await maybeEscalate({ ...deps(), installedModels: async () => undefined }, a)).toBeUndefined();
    expect(chat().at(-1)).toMatch(/^\*\*This is not done\.\*\* I tried, but the same step failed twice\. Nothing is running in the background\./); expect(chat().at(-1)).not.toMatch(/Ollama|navigate_to|gemma4:/); // not a word of how it works inside
  });
});
