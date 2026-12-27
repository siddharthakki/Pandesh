/** Work that is drawn gets a short text, few tools, and every picture of it at once (makerPrompt.ts, ownEyes.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig, setActiveEngineConfig } from '../runtime/inference/engineRegistry';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { makerFacts, makerPrompt } from '../runtime/makerPrompt';
import { OwnEyes, pageOf, pictureOf } from '../runtime/ownEyes';
import { afterToolResult, createPiHarness, fakeCapability, ok } from './support/piHarness';
import { startScriptedOpenAI, type ScriptedWithThought } from './support/scriptedOpenAI';

const dirs: string[] = []; afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const folder = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'maker-')); dirs.push(d); return d; };
const images = (messages: ReadonlyArray<{ content?: unknown }>): number => messages.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((p: { type?: string }) => p.type === 'image_url').length : 0), 0);

describe('the text of the workbench', () => {
  it('is short, names the folder and the ways, and leaves out what is not about the work', () => {
    const o = { folder: 'D:\\work', model: 'qwen', engine: 'Ollama', stateRule: 'RULE', blender: null };
    const page = makerPrompt({ ...o, page: true, solid: false }); expect(page.length).toBeLessThan(2_600); expect(page).toContain('D:\\work'); expect(page).toContain('verify_web_artifact'); expect(page).not.toMatch(/blender/i);
    const scene = makerPrompt({ ...o, page: false, solid: true, blender: 'C:\\b\\blender.exe' }); expect(scene).toContain('"C:\\b\\blender.exe" -b --factory-startup -P'); expect(scene).not.toContain('verify_web_artifact');
    expect(makerFacts(['Current local time: noon', 'USER FOLDERS ON THIS PC (use these', 'PLAN ONLY: change nothing', 'MODEL IN USE (Core, exact): "x"'])).toEqual(['Current local time: noon', 'PLAN ONLY: change nothing']);
  });
});

describe('the eyes of the maker', () => {
  it('finds the picture a call has made: a render of now, the screenshot of a check, a picture that is read', () => {
    const d = folder(); const old = path.join(d, 'old.png'); fs.writeFileSync(old, Buffer.alloc(300, 1)); fs.utimesSync(old, new Date(1e12), new Date(1e12)); const from = Date.now() - 50;
    expect(pictureOf({ tool: 'run_checks', args: {}, text: 'ok', from }, d)).toBeNull();
    fs.writeFileSync(path.join(d, 'new.png'), Buffer.alloc(300, 2)); expect(pictureOf({ tool: 'run_checks', args: {}, text: 'ok', from }, d)).toBe(path.join(d, 'new.png'));
    expect(pictureOf({ tool: 'read_file', args: { filePath: 'old.png' }, text: '', from }, d)).toBe(old); expect(pictureOf({ tool: 'read_file', args: { filePath: 'a.txt' }, text: '', from }, d)).toBeNull();
    expect(pictureOf({ tool: 'verify_web_artifact', args: {}, text: `PASSED\n- Screenshot: ${old}`, from }, d)).toBe(old); expect(pictureOf({ tool: 'write_file', args: {}, text: '', from }, d)).toBeNull();
  });
  it('a page is opened as soon as it is written as a whole, with what was measured first; not after a small change, and three times at most', async () => {
    const d = folder(); const shot = path.join(d, 's.png'); fs.writeFileSync(shot, Buffer.alloc(300, 1)); let opened = 0; const whole = { filePath: 'book.html', content: '<html>'.padEnd(2_500, 'x') };
    const eyes = new OwnEyes({ root: d, inspect: async () => ({ ok: true, model: 'm', text: 'book' }), page: async () => { opened += 1; return [{ file: shot, hidden: ['"a dragon" is drawn, but 100 % of it is behind the box'], moments: [{ when: '1 s after opening', text: '' }, { when: 'after pressing "Next"', text: '' }] }, { file: shot, moments: [{ when: 'after pressing "Next"', text: '' }] }]; } });
    const see = (tool: string, args: unknown) => eyes.after({ tool, args, text: '', from: 0 });
    const first = await see('write_file', whole); expect(first!.images).toHaveLength(2); expect(first!.note).toMatch(/opened book\.html[\s\S]*sheet 1: 1 1 s after opening; 2 after pressing "Next"[\s\S]*MEASURED[\s\S]*100 % of it is behind the box[\s\S]*edit_file, in small replacements\. Do not write the whole file anew/);
    expect(await see('edit_file', { filePath: 'book.html' })).toBeNull(); expect(await see('write_file', { filePath: 'notes.md', content: 'x'.repeat(3_000) })).toBeNull(); expect(opened).toBe(1);
    for (let i = 0; i < 4; i++) await see('write_file', whole); expect(opened).toBe(3);
    expect([pageOf({ tool: 'write_file', args: whole }), pageOf({ tool: 'write_file', args: { filePath: 'a.html', content: 'small' } })]).toEqual(['book.html', null]);
  });
  it('a model that cannot see gets none and is asked once; there is an end to it', async () => {
    const d = folder(); fs.writeFileSync(path.join(d, 'a.png'), Buffer.alloc(300, 1)); const call = { tool: 'read_file', args: { filePath: 'a.png' }, text: '', from: 0 }; let asked = 0;
    const blind = new OwnEyes({ root: d, inspect: async () => { asked += 1; return { ok: false, reason: 'no eyes' }; } }); expect(await blind.after(call)).toBeNull(); expect(await blind.after(call)).toBeNull(); expect(asked).toBe(1);
    const eyes = new OwnEyes({ root: d, inspect: async () => { asked += 1; return { ok: true, model: 'm', text: 'ball' }; } }); let n = 0; for (let i = 0; i < 12; i++) if (await eyes.after(call)) n += 1; expect(n).toBe(8); expect(asked).toBe(2);
  });
});

it('in a turn: few tools, a short text, and the picture comes with the result of the render', async () => {
  let system = ''; let tools: string[] = []; let withPicture = -1; let made = 0;
  const engine = await startScriptedOpenAI(['qwen-3b'], (call): ScriptedWithThought => {
    if (!call.tools.length) return { text: 'GOOD' };
    if (afterToolResult(call) === null) { system = call.system; tools = call.tools.map((t: any) => t.function?.name ?? t.name ?? String(t)); return { tool: { name: 'blender_run', args: { value: 'first' } } }; }
    if (withPicture < 0) withPicture = images(call.messages);
    return { text: 'The red ball is in ball.png.' };
  });
  const h = await createPiHarness({ answer: 'approve', capabilities: [fakeCapability([{ name: 'blender_run', risk: 'consequential', run: () => { made += 1; fs.writeFileSync(path.join(h.workspace, 'ball.png'), Buffer.alloc(600, made)); return ok('Rendered ball.png'); } }], 'blender')] });
  try {
    const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
    setActiveEngineConfig(config, []);
    setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('none'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
    const ask = 'Use blender to make a scene for me: a red ball. Save the picture as ball.png.';
    const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' }); appendMessage(h.db, conv.id, { role: 'user', content: ask, actor: 'user' });
    const { attempt } = submitRequest(h.db, { clientId: 'desktop', currentMessage: ask, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b',
      toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
    await h.executor.execute(attempt.id);
    expect(system).toMatch(/makes things on the user's own Windows PC/); expect(system.length).toBeLessThan(4_000); expect(tools).toContain('blender_run'); expect(tools.length).toBeLessThanOrEqual(12); expect(tools).not.toContain('update_plan');
    expect(withPicture).toBe(1);
  } finally { setActiveInferenceCoordinator(undefined); await h.close(); await engine.close(); }
}, 60_000);
