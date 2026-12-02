/**
 * Build 249, reviewer's PR #175 fixes:
 *  - a generic engine's models are chat, embedding-only or unqualified, from what the engine itself says;
 *  - an engine that cannot report what is loaded says "unknown", never "nothing loaded";
 *  - a local engine is never followed through a redirect;
 *  - a cloud chat's files stay inside the chosen folder on disk (junctions too), and it never starts a program it wrote.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { checkModelChoice, listModelChoices, type ModelChoiceDeps } from '../runtime/modelChoices';
import { classifyOpenAIModel, OpenAICompatibleAdapter, type EngineAdapter } from '../runtime/inference/engineAdapters';
import { cloudMayOpen, insideChosenFolder } from '../runtime/cloudDataBoundary';
import type { ModelSnapshot } from '../runtime/modelAwareness';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let localai: ScriptedOpenAI;
let swap: ScriptedOpenAI;
let redirecting: ScriptedOpenAI;
let offPc: http.Server;
let offPcHits = 0;

beforeAll(async () => {
  // LocalAI: says what each model can do on /v1/models/capabilities; null for a config entry without weights.
  localai = await startScriptedOpenAI(['inkling-mini', 'granite-embedding-107m', 'config-only-27b', 'thinker', 'inkling-mini-heretic'], (call) => (call.model === 'thinker' ? { thoughtOnly: 'Okay, the user says hi. I should' } : { text: 'hi' }), {
    capabilities: { 'inkling-mini': ['chat', 'thinking'], 'granite-embedding-107m': ['embeddings'], 'config-only-27b': null, thinker: ['chat', 'thinking'], 'inkling-mini-heretic': ['chat'] },
  });
  // llama-swap: metadata on some keys only.
  swap = await startScriptedOpenAI(['gpu-coder-3b', 'bare-key', 'bge-m3'], () => ({ text: 'hi' }), {
    meta: { 'gpu-coder-3b': { capabilities: { function_calling: true }, supported_parameters: ['tools', 'tool_choice'], context_length: 4096 } },
  });
  offPc = http.createServer((_req, res) => { offPcHits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"object":"list","data":[{"id":"stolen"}]}'); });
  await new Promise<void>((r) => offPc.listen(0, '127.0.0.1', r));
  redirecting = await startScriptedOpenAI(['x'], () => ({ text: 'hi' }), { redirectTo: `http://127.0.0.1:${(offPc.address() as AddressInfo).port}/v1/models` });
});
afterAll(async () => {
  await localai.close(); await swap.close(); await redirecting.close();
  await new Promise<void>((r) => offPc.close(() => r()));
});

function deps(engines: Record<string, EngineAdapter>): ModelChoiceDeps {
  return {
    snapshot: async () => ({ at: new Date().toISOString(), available: false, selected: null, selectedKind: 'unknown', models: [] } as unknown as ModelSnapshot),
    engine: (id) => engines[id],
    engineIds: () => ['ollama', ...Object.keys(engines)],
    labels: () => ({}),
    problems: () => [],
    approved: [],
  };
}

describe('generic engine models: chat, embedding-only or unqualified', () => {
  it('classifies from the engine\'s own words, and the name only to spot embedding models', () => {
    expect(classifyOpenAIModel({ id: 'a', capabilities: ['chat', 'thinking'] }).kind).toBe('chat');
    expect(classifyOpenAIModel({ id: 'a', capabilities: { function_calling: true } })).toMatchObject({ kind: 'chat', tools: true });
    expect(classifyOpenAIModel({ id: 'a', supported_parameters: ['tools'] })).toMatchObject({ kind: 'chat', tools: true });
    expect(classifyOpenAIModel({ id: 'a', capabilities: ['embeddings'] }).kind).toBe('embedding');
    expect(classifyOpenAIModel({ id: 'nomic-embed-text' }).kind).toBe('embedding');
    expect(classifyOpenAIModel({ id: 'bge-m3' }).kind).toBe('embedding');
    expect(classifyOpenAIModel({ id: 'qwen2.5-coder-3b' }).kind).toBe('unqualified');
    expect(classifyOpenAIModel({ id: 'qwen38-27b', capabilities: null }).kind).toBe('unqualified');
    // Build 250: only the engine's own capability route saying null means "cannot run it here".
    expect(classifyOpenAIModel({ id: 'qwen38-27b', capabilities: null, capabilityRouteSaysNone: true }).kind).toBe('config_only');
  });

  it('the menu greys out embedding models, marks unqualified ones as not checked, and the turn check agrees', async () => {
    const d = deps({ localai: new OpenAICompatibleAdapter('localai', localai.url), swap: new OpenAICompatibleAdapter('swap', swap.url) });
    const c = await listModelChoices(d);
    const byRef = new Map(c.choices.map((x) => [x.ref, x]));
    expect(byRef.get('localai#inkling-mini')).toMatchObject({ selectable: true, kind: 'chat' });
    expect(byRef.get('localai#inkling-mini')!.note).toBeUndefined();
    expect(byRef.get('localai#inkling-mini')!.advanced).toBeUndefined();
    // Build 250: a modified (uncensored) variant is offered as advanced, manual-only (the same rule Auto uses).
    expect(byRef.get('localai#inkling-mini-heretic')).toMatchObject({ selectable: true, advanced: true });
    expect(byRef.get('localai#granite-embedding-107m')).toMatchObject({ selectable: false, code: 'embedding_only', kind: 'embedding' });
    // Build 250: LocalAI's capability route says null for a config-only entry: greyed out with the reason, never offered.
    expect(byRef.get('localai#config-only-27b')).toMatchObject({ selectable: false, kind: 'config_only', code: 'not_servable', reason: expect.stringMatching(/configuration entry with no capabilities/) });
    expect(byRef.get('swap#gpu-coder-3b')).toMatchObject({ selectable: true, kind: 'chat', canUseTools: true });
    expect(byRef.get('swap#bare-key')).toMatchObject({ selectable: true, kind: 'unqualified' });
    expect(byRef.get('swap#bge-m3')).toMatchObject({ selectable: false, code: 'embedding_only' });
    for (const choice of c.choices.filter((x) => x.engine !== 'ollama')) {
      const v = await checkModelChoice(choice.ref, d);
      expect({ ref: choice.ref, selectable: v.selectable, code: v.code }).toEqual({ ref: choice.ref, selectable: choice.selectable, code: choice.code });
    }
  });

  it('an engine that cannot say what is loaded reports residency unknown, and no model is called "not loaded"', async () => {
    const c = await listModelChoices(deps({ localai: new OpenAICompatibleAdapter('localai', localai.url) }));
    expect(c.engines.find((e) => e.id === 'localai')).toMatchObject({ reachable: true, residency: 'unknown', loaded: [] });
    for (const choice of c.choices.filter((x) => x.engine === 'localai')) expect(choice.loaded).toBeUndefined();
  });
});

describe('Build 250: a reasoning model that only thinks is not an answer and not a speed number', () => {
  it('the engine probe reports truncated with the cause, and keeps a real answer as ok', async () => {
    const adapter = new OpenAICompatibleAdapter('localai', localai.url);
    const thought = await adapter.infer('thinker', 'Say hi.', { maxTokens: 40 });
    expect(thought).toMatchObject({ outcome: 'truncated', thoughtOnly: true, detail: expect.stringMatching(/thinking used the whole budget/) });
    expect(thought.text ?? '').toBe('');
    const answered = await adapter.infer('inkling-mini', 'Say hi.', { maxTokens: 40 });
    expect(answered).toMatchObject({ outcome: 'ok', text: 'hi' });
    expect(answered.thoughtOnly).toBeUndefined();
  });
});

describe('a local engine is never followed through a redirect', () => {
  it('a redirecting engine counts as not answering, and the address it points to is never contacted', async () => {
    offPcHits = 0;
    const adapter = new OpenAICompatibleAdapter('trap', redirecting.url);
    expect(await adapter.listModelsOrNull()).toBeNull();
    const infer = await adapter.infer('x', 'hello');
    expect(infer.outcome).not.toBe('ok');
    expect(await checkModelChoice('trap#x', deps({ trap: adapter }))).toMatchObject({ selectable: false, code: 'engine_unreachable' });
    expect(offPcHits).toBe(0);
  });
});

describe('cloud output stays in the chosen folder and never starts a program', () => {
  it('a junction inside the folder that leads out of it is outside the folder', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-contain-'));
    try {
      const chosen = path.join(base, 'chosen');
      const outside = path.join(base, 'outside');
      fs.mkdirSync(chosen); fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(chosen, 'link'), 'junction');
      expect(insideChosenFolder(chosen, 'page.html')).toBe('page.html');
      expect(insideChosenFolder(chosen, 'sub/new/page.html')).toBe('sub/new/page.html');
      expect(insideChosenFolder(chosen, '../outside/x.txt')).toBeNull();
      expect(insideChosenFolder(chosen, 'link/x.txt')).toBeNull();
      expect(insideChosenFolder(chosen, 'link')).toBeNull();
    } finally {
      // Remove the junction itself first, never through it (a recursive delete must not follow it out of the folder).
      const link = path.join(base, 'chosen', 'link');
      try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch { /* not created */ } }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('documents, pages and images open; programs and scripts do not', () => {
    for (const ok of ['index.html', 'notes.md', 'cats.png', 'report.pdf', 'data.csv', 'README']) expect(cloudMayOpen(ok)).toBe(true);
    for (const no of ['setup.exe', 'run.bat', 'go.cmd', 'x.ps1', 'a.vbs', 'b.js', 'c.hta', 'd.msi', 'e.lnk', 'f.py', 'g.reg', 'sub/h.SCR']) expect(cloudMayOpen(no)).toBe(false);
  });
});
