/**
 * Production 2026-12-16: Ollama was stuck (answered /api/version, hung on any load). One chat turn waited 180 s for
 * gemma4:12b, then 180 s for the 26B, then 180 s for the 27B, all on the same Ollama, while a model on llama-swap was
 * loaded and ready and was never tried. After an engine timed out loading, no other model of that engine is tried in the
 * chain, and a model on another local engine (loaded ones first) takes over. Local only; never a cloud model.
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
import { localOtherEngineModels, maybeEscalate, type InstalledModel, type OtherEngineModel } from '../runtime/escalation';
import { maybeAutoReroute } from '../runtime/autoRerouteRuntime';
import { FailureCooldowns } from '../platform/autoReroute';
import { parseLocalOllamaModels } from '../platform/modelCatalog';
import { ProviderCatalog } from '../platform/providerCatalog';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';

const G12 = 'gemma4:12b';
const G26 = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';
const QWEN4 = 'llama-swap#strata-qwen4-35b-a3b-iq3xxs';
const INSTALLED: InstalledModel[] = [
  { name: G12, paramsB: 11.9, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: G26, paramsB: 25.2, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
  { name: Q27, paramsB: 27.3, capabilities: ['completion', 'vision', 'tools', 'thinking'] },
];
const TIMEOUT = (m: string) => `${m} timed out loading after 180 s: the local model server is busy or out of GPU memory`;

describe('a stuck engine is not asked to load a second model', () => {
  let dir: string;
  let db: CoreDatabase;
  let conversationId: string;
  let n = 0;
  const other = (models: OtherEngineModel[]) => async () => models;
  const deps = (over: Record<string, unknown> = {}, routingMode: 'on' | 'shadow' | 'off' = 'shadow') => ({
    db, actor: 'test', installedModels: async () => INSTALLED, isMutatingTool: () => false, mutate: <T,>(fn: () => T) => fn(), routingMode, ...over,
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-engine-'));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  function submit(message: string, model = G12) {
    return submitRequest(db, {
      clientId: 'test-client', currentMessage: message, requestedMode: 'saath_kar', conversationId, workspaceRoot: dir,
      capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {},
      selectedProvider: 'ollama', selectedModel: model,
    }).attempt!.id;
  }
  const event = (a: string, eventType: string, metadata: Record<string, unknown>) => recordRuntimeEvent(db, { domain: 'attempt', entityId: a, eventType, actor: 'test', metadata });
  const timedOut = (a: string, model: string) => {
    event(a, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true, durationMs: 180_000 });
    db.run("UPDATE attempts SET status = 'failed', failureReason = ? WHERE id = ?", [TIMEOUT(model), a]);
  };
  const successors = (a: string) => db.all<{ id: string }>('SELECT id FROM attempts WHERE predecessorAttemptId = ?', [a]);
  const chat = () => listMessages(db, conversationId).map((m: { content: string }) => m.content);

  for (const mode of ['shadow', 'off', 'on'] as const) {
    it(`${mode}: after an Ollama load timeout a loaded model on another engine takes over, and no Ollama model is tried`, async () => {
      const a = submit(`Summarise my notes (${mode})`);
      timedOut(a, G12);
      const next = await maybeEscalate(deps({ otherEngineModels: other([{ ref: QWEN4, ready: true }]) }, mode), a);
      expect(next).toBeDefined();
      const ctx = getAttemptContext(db, next!.id);
      expect(ctx.selectedModel).toBe(QWEN4);
      expect(ctx.selectedProvider).toBe('ollama'); // an engine ref runs under the local provider, never a cloud one
      expect(chat().at(-1)).toMatch(/could not load here:.*Continuing with \*\*Qwen4 35B\*\*, which is ready/);
    });
  }

  it('prefers the loaded model, never an embedding model, and a vision request needs a model known to see', async () => {
    const a = submit('Summarise my notes');
    timedOut(a, G12);
    const next = await maybeEscalate(deps({ otherEngineModels: other([
      { ref: 'llama-swap#listed-tools', ready: false, tools: true },
      { ref: 'llama-swap#no-tools', ready: true, tools: false },
      { ref: QWEN4, ready: true },
    ]) }), a);
    expect(getAttemptContext(db, next!.id).selectedModel).toBe(QWEN4);

    const b = submit('What is on my screen right now?');
    timedOut(b, G12);
    expect(await maybeEscalate(deps({ otherEngineModels: other([{ ref: QWEN4, ready: true }]) }), b)).toBeUndefined(); // no evidence it sees
    expect(successors(b)).toEqual([]);
  });

  it('with no other engine model, Ollama is not asked for a second and third model: the request is reported, not retried', async () => {
    const a = submit('Summarise my notes');
    timedOut(a, G12);
    expect(await maybeEscalate(deps({ otherEngineModels: other([]) }), a)).toBeUndefined();
    expect(successors(a)).toEqual([]);
    expect(chat().at(-1)).toMatch(/did not finish loading a model in time, and no model on another local engine is ready/);
    expect(db.get("SELECT 1 AS x FROM runtime_events WHERE entityId = ? AND eventType = 'escalation_exhausted'", [a])).toBeTruthy();
    // Without the dependency at all (an older host) the same holds.
    const b = submit('Summarise my other notes');
    timedOut(b, G12);
    expect(await maybeEscalate(deps(), b)).toBeUndefined();
    expect(successors(b)).toEqual([]);
  });

  it('the engine that already timed out is skipped again later in the chain, and a model is never used twice', async () => {
    const a = submit('Summarise my notes');
    timedOut(a, G12);
    const second = (await maybeEscalate(deps({ otherEngineModels: other([{ ref: QWEN4, ready: true }]) }), a))!;
    // The engine model also failed to load: the chain has no engine left that has not timed out, and QWEN4 was used.
    event(second.id, 'model_loading_finished', { phase: 'loading', ok: false, outcome: 'load_timeout' });
    db.run("UPDATE attempts SET status = 'failed', failureReason = ? WHERE id = ?", [`strata-qwen4 could not be loaded on llama-swap (load_timeout)`, second.id]);
    expect(await maybeEscalate(deps({ otherEngineModels: other([{ ref: QWEN4, ready: true }, { ref: 'llama-swap#second', ready: true }]) }), second.id)).toBeUndefined();
    expect(successors(second.id)).toEqual([]);
  });

  it('Auto reroute no longer hands a load timeout to another model of the engine that timed out, in any mode', async () => {
    const models = parseLocalOllamaModels(INSTALLED.map((m) => ({ name: m.name })));
    for (const mode of ['shadow', 'off'] as const) {
      const a = submit(`Reroute check (${mode})`);
      timedOut(a, G12);
      const env = () => ({ models, reachableLocalKeys: new Set(models.map((m) => `local::${m.modelId}`)), connectedProviders: new Set<string>(), catalog: new ProviderCatalog() });
      const r = await maybeAutoReroute({ db, actor: 'test', cooldowns: new FailureCooldowns(), isMutatingTool: () => false, routingMode: mode, environment: env }, a);
      expect(r).toBeUndefined();
      expect(successors(a)).toEqual([]);
    }
  });
});

describe('localOtherEngineModels', () => {
  const adapter = (over: Partial<EngineAdapter>): EngineAdapter => ({ id: 'llama-swap', baseUrl: 'http://127.0.0.1:18090', listModels: async () => [], resident: async () => [], ...over }) as unknown as EngineAdapter;
  const coordinator = (engines: Record<string, EngineAdapter>) => ({ engineIds: () => Object.keys(engines), engine: (id: string) => engines[id] });

  it('lists loaded models and tool-capable listed ones, never Ollama, embeddings or an engine that is down', async () => {
    const swap = adapter({
      resident: async () => [{ model: 'qwen4' }, { model: 'embed-small' }],
      listModelInfoOrNull: async () => [
        { id: 'qwen4', kind: 'unqualified' }, { id: 'embed-small', kind: 'embedding' },
        { id: 'coder', kind: 'chat', tools: true }, { id: 'plain', kind: 'chat' }, { id: 'ghost', kind: 'config_only' },
      ],
    });
    const down = adapter({ id: 'localai', listModelInfoOrNull: async () => null, resident: async () => undefined });
    const ollama = adapter({ id: 'ollama', resident: async () => [{ model: G12 }] });
    const got = await localOtherEngineModels(coordinator({ ollama, 'llama-swap': swap, localai: down }));
    expect(got).toEqual([{ ref: 'llama-swap#qwen4', ready: true, tools: undefined }, { ref: 'llama-swap#coder', ready: false, tools: true }]);
    expect(await localOtherEngineModels(undefined)).toEqual([]);
  });
});
