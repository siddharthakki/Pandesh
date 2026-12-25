/** A result that had to be worked out is worked out a second time by somebody who has not seen how it was made (freshEyes.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { freshCase, freshMessage, freshQuestion, HARD_FROM, lookWithFreshEyes, verdictIn } from '../runtime/freshEyes';
import type { Call } from '../runtime/turnFacts';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig, setActiveEngineConfig } from '../runtime/inference/engineRegistry';
import { afterToolResult, createPiHarness } from './support/piHarness';
import { startScriptedOpenAI, type ScriptedWithThought } from './support/scriptedOpenAI';

const dirs: string[] = []; afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const folder = (files: Record<string, string>): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-')); dirs.push(d); for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(d, n), t); return d; };
const read = (filePath: string, over: Partial<Call> = {}): Call => ({ tool: 'read_file', args: { filePath }, status: 'completed', result: { content: [{ type: 'text', text: '1: x' }] }, ...over });
const say = (thought: string, content: string): string => [{ reasoning_content: thought }, { content }].map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join('') + 'data: [DONE]\n\n';
const model = 'llama-swap#some-model'; const engineUrl = () => 'http://127.0.0.1:1/v1';

describe('what is given to the second one', () => {
  const root = () => folder({ 'plan.txt': 'IC 24 10:58 a)\na) not on Sundays', 'trip.csv': 'IC 24', 'run.js': '1', 'old.txt': 'x' });
  const q = (r: string, over: Partial<Parameters<typeof freshCase>[0]> = {}) => ({ requestText: 'find the best train, make trip.csv', root: r, calls: [read('plan.txt')], made: [path.join(r, 'trip.csv')], isNew: () => true, thought: HARD_FROM, ...over });
  it('the request, the files that were read and the new file, and nothing about how it was made', () => {
    const c = freshCase(q(root()))!;
    expect(c.from.map((f) => f.name)).toEqual(['plan.txt']); expect(c.made.map((f) => f.name)).toEqual(['trip.csv']);
    const said = freshQuestion(c); for (const part of ['find the best train', 'not on Sundays', '=== trip.csv\nIC 24']) expect(said).toContain(part);
  });
  it('nothing when it was easy, when no source was read, or when it could not be judged this way', () => {
    const r = root();
    for (const over of [{ thought: HARD_FROM - 1 }, { calls: [] }, { calls: [read('trip.csv')] }, { calls: [read('plan.txt', { status: 'failed' })] }, { calls: [read(path.join(os.tmpdir(), 'elsewhere.txt'))] },
      { made: [] }, { made: [path.join(r, 'run.js')] }, { made: [path.join(r, 'trip.csv'), path.join(r, 'run.js')] }, { isNew: () => false }, { made: [path.join(os.tmpdir(), 'trip.csv')] }]) expect(freshCase(q(r, over)), JSON.stringify(over)).toBeNull();
    fs.writeFileSync(path.join(r, 'plan.txt'), 'x'.repeat(41_000)); expect(freshCase(q(r))).toBeNull();
  });
});

describe('the verdict', () => {
  it('is the last line that has one', () => {
    expect(verdictIn('I looked.\nVERDICT: RIGHT')).toBe(''); expect(verdictIn('**VERDICT: RIGHT**')).toBe('');
    expect(verdictIn('The words VERDICT: RIGHT come later.\nVERDICT: WRONG - IC 24 does not run on Sundays; IC 26 at 11:00')).toBe('IC 24 does not run on Sundays; IC 26 at 11:00');
    for (const none of ['', 'It is wrong.', 'VERDICT: maybe', 'VERDICT: WRONG', 'VERDICT: WRONG - ']) expect(verdictIn(none), none).toBeNull();
  });
  const c = { order: 'o', from: [{ name: 'a.txt', text: 'a' }], made: [{ name: 'b.csv', text: 'b' }] };
  it('comes from the loaded model through its own engine', async () => {
    const sent: Array<{ url: string; body: any }> = [];
    const fetchFn = (async (url: any, init: any) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(say('hm', 'So.\nVERDICT: WRONG - 13:40')); }) as typeof fetch;
    expect(await lookWithFreshEyes(c, { model, engineUrl, fetchFn })).toBe('13:40');
    expect(sent[0].url).toBe('http://127.0.0.1:1/v1/chat/completions'); expect(sent[0].body).toMatchObject({ model: 'some-model', stream: true });
  });
  it('thoughts in circles are ended, and it is asked for its verdict', async () => {
    let n = 0; let cut = 0;
    const fetchFn = (async (_u: any, init: any) => { n += 1; if (n === 1) return new Response(say('x'.repeat(30_000), '')); expect(JSON.parse(init.body).reasoning_effort).toBe('none'); return new Response(say('', 'VERDICT: RIGHT')); }) as typeof fetch;
    expect(await lookWithFreshEyes(c, { model, engineUrl, fetchFn, onCut: () => { cut += 1; } })).toBe(''); expect([n, cut]).toEqual([2, 1]);
  });
  it('none at all leaves the work as it is: an error, another PC, an Ollama model, no time left', async () => {
    const never = (async () => { throw new Error('must not be asked'); }) as unknown as typeof fetch;
    expect(await lookWithFreshEyes(c, { model, engineUrl, fetchFn: (async () => new Response('busy', { status: 503 })) as typeof fetch })).toBeNull();
    expect(await lookWithFreshEyes(c, { model, engineUrl: () => 'http://192.168.1.5:1', fetchFn: never })).toBeNull();
    expect(await lookWithFreshEyes(c, { model: 'gemma4:26b', engineUrl, fetchFn: never })).toBeNull();
    const slow = ((_u: any, init: any) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('time'))))) as typeof fetch;
    expect(await lookWithFreshEyes(c, { model, engineUrl, fetchFn: slow, timeoutMs: 50 })).toBeNull();
  });
  it('is handed over as an opinion, not as an order', () => { expect(freshMessage('IC 24 does not run')).toMatch(/IC 24 does not run[\s\S]*mistaken too[\s\S]*leave the file as it is/); });
});

describe('in a turn', () => {
  const ASK = 'Find the best train in plan.txt for sunday and make trip.csv with it.';
  const csv = (train: string) => ({ tool: { name: 'write_file', args: { filePath: 'trip.csv', content: `train,leaves\n${train},11:00\n` } } });
  /** The maker reads, thinks, writes IC 24 and says so; told of a fault it writes IC 26. The second one says `verdict`. */
  async function run(thought: string, verdict: string) {
    let asked = 0; let told = 0;
    const engine = await startScriptedOpenAI(['qwen-3b'], (call): ScriptedWithThought => {
      const last = JSON.stringify(call.messages.at(-1)?.content ?? '');
      if (last.includes('You check a finished piece of work')) { asked += 1; expect(last).toContain('not on Sundays'); expect(last).toContain('IC 24'); expect(call.tools).toEqual([]); return { text: verdict }; }
      if (last.includes('has worked it out again')) { told += 1; return csv('IC 26'); }
      const said = afterToolResult(call);
      if (said === null) return { tool: { name: 'read_file', args: { filePath: 'plan.txt' } } };
      if (/not on Sundays/.test(said)) return { ...csv('IC 24'), thought };
      return { text: told ? 'It is IC 26. trip.csv is written.' : 'It is IC 24. trip.csv is written.' };
    });
    const h = await createPiHarness({ answer: 'approve', files: { 'plan.txt': 'IC 24 10:58 a)\nIC 26 11:10\na) not on Sundays\n' } });
    try {
      const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
      setActiveEngineConfig(config, []);
      setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('none'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
      const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' }); appendMessage(h.db, conv.id, { role: 'user', content: ASK, actor: 'user' });
      const { attempt } = submitRequest(h.db, { clientId: 'desktop', currentMessage: ASK, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b',
        toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
      await h.executor.execute(attempt.id); const r = h.collect(attempt.id, conv.id);
      return { asked, told, file: fs.readFileSync(path.join(h.workspace, 'trip.csv'), 'utf8'), reply: r.reply, looks: r.events.filter((e) => e.eventType === 'worked_out_again').map((e) => (e.metadata as { verdict: string }).verdict) };
    } finally { setActiveInferenceCoordinator(undefined); await h.close(); await engine.close(); }
  }
  it('a fault it finds is put right, once', async () => {
    const t = await run('t'.repeat(HARD_FROM), 'VERDICT: WRONG - IC 24 has a), not on Sundays; IC 26');
    expect(t).toMatchObject({ asked: 1, told: 1, file: 'train,leaves\nIC 26,11:00\n', looks: ['wrong'] }); expect(t.reply).toContain('IC 26'); expect(t.reply).not.toContain('IC 24');
  }, 60_000);
  it('a right result stays, and easy work is not checked at all', async () => {
    expect(await run('t'.repeat(HARD_FROM), 'VERDICT: RIGHT')).toMatchObject({ asked: 1, told: 0, file: 'train,leaves\nIC 24,11:00\n', looks: ['right'] });
    expect(await run('t'.repeat(500), 'VERDICT: WRONG - x')).toMatchObject({ asked: 0, told: 0, file: 'train,leaves\nIC 24,11:00\n', looks: [] });
  }, 90_000);
});
