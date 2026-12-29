/** A page that is opened to look at is seen, also when nothing is drawn: the picture comes with the result (ownEyes.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig, setActiveEngineConfig } from '../runtime/inference/engineRegistry';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { OwnEyes, pictureOf } from '../runtime/ownEyes';
import { createPiHarness, fakeCapability, ok } from './support/piHarness';
import { startScriptedOpenAI, type ScriptedWithThought } from './support/scriptedOpenAI';

const dirs: string[] = []; afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const folder = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'page-eyes-')); dirs.push(d); return d; };
const images = (messages: ReadonlyArray<{ content?: unknown }>): number => messages.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((p: { type?: string }) => p.type === 'image_url').length : 0), 0);

describe('the picture of a page', () => {
  it('is found in the answer of inspect_page, also when its text was cut behind the path', () => {
    const d = folder(); const shot = path.join(d, 'inspect.png'); fs.writeFileSync(shot, Buffer.alloc(300, 1));
    const text = JSON.stringify({ title: 'Shop', screenshotPath: shot, snapshot: 'x'.repeat(200) });
    for (const t of [text, text.slice(0, 180 + shot.length)]) expect(pictureOf({ tool: 'inspect_page', args: {}, text: t, from: 0 }, d)).toBe(shot);
    expect(pictureOf({ tool: 'inspect_page', args: {}, text: '{"title":"Shop"}', from: 0 }, d)).toBeNull();
    expect(pictureOf({ tool: 'inspect_page', args: {}, text: JSON.stringify({ screenshotPath: path.join(d, 'gone.png') }), from: 0 }, d)).toBeNull();
  });

  it('is shown up to sixteen times, with what to look for; other calls show nothing, and a photo is not called a page', async () => {
    const d = folder(); const shot = path.join(d, 'a.png'); fs.writeFileSync(shot, Buffer.alloc(300, 1));
    const eyes = new OwnEyes({ root: d, inspect: async () => ({ ok: true, model: 'm', text: 'page' }), only: ['inspect_page', 'read_file'] });
    expect(await eyes.after({ tool: 'run_checks', args: {}, text: 'ok', from: 0 })).toBeNull(); expect(eyes.looks).toBe(0);
    expect((await eyes.after({ tool: 'read_file', args: { filePath: 'a.png' }, text: '', from: 0 }))!.note).toMatch(/only what you see in it/);
    let n = 0; for (let i = 0; i < 30; i++) { const e = await eyes.after({ tool: 'inspect_page', args: {}, text: JSON.stringify({ screenshotPath: shot }), from: 0 }); if (e) { n += 1; expect(e.images).toHaveLength(1); expect(e.note).toMatch(/cover something else/); } }
    expect(n).toBe(15);
  });
});

it('in a turn about a website the model gets the picture with the result, and an ordinary text file brings none', async () => {
  const seen: number[] = []; const steps = ['read_file', 'inspect_page'];
  const engine = await startScriptedOpenAI(['qwen-3b'], (call): ScriptedWithThought => {
    if (!call.tools.length) return { text: 'GOOD' };
    seen.push(images(call.messages));
    const next = steps.shift(); return next ? { tool: { name: next, args: next === 'read_file' ? { filePath: 'App.jsx' } : { path: 'index.html' } } } : { text: 'The page of the shop is fine: its name can be read.' };
  });
  const h = await createPiHarness({ answer: 'approve', capabilities: [fakeCapability([{ name: 'inspect_page', risk: 'read_only', run: () => { const shot = path.join(h.workspace, 'shot.png'); fs.writeFileSync(shot, Buffer.alloc(600, 1)); return ok(JSON.stringify({ title: 'Shop', screenshotPath: shot })); } }], 'browser')] });
  try {
    fs.writeFileSync(path.join(h.workspace, 'App.jsx'), 'export default () => null'); fs.writeFileSync(path.join(h.workspace, 'index.html'), '<h1>Shop</h1>');
    const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
    setActiveEngineConfig(config, []);
    setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('none'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
    const ask = 'Open the page of my shop in App.jsx with inspect_page and tell me whether its name can be read.';
    const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' }); appendMessage(h.db, conv.id, { role: 'user', content: ask, actor: 'user' });
    const { attempt } = submitRequest(h.db, { clientId: 'desktop', currentMessage: ask, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b',
      toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
    await h.executor.execute(attempt.id);
    expect(seen.slice(0, 3)).toEqual([0, 0, 1]); // asked, after the text file, after the page
  } finally { setActiveInferenceCoordinator(undefined); await h.close(); await engine.close(); }
}, 60_000);
