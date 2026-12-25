/** The maker of a picture gets to see it, and not only what is said about it (ownLook.ts, turnEndGate.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig, setActiveEngineConfig } from '../runtime/inference/engineRegistry';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { dimPicture, lookMessage, picturesToShow } from '../runtime/ownLook';
import { encodePng } from '../runtime/visualTarget';
import { createPiHarness, fakeCapability, ok } from './support/piHarness';
import { startScriptedOpenAI, type ScriptedWithThought } from './support/scriptedOpenAI';

const dirs: string[] = []; afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const imagesIn = (content: unknown): string[] => (Array.isArray(content) ? content.flatMap((p: { type?: string; image_url?: { url?: string } }) => (p.type === 'image_url' ? [String(p.image_url?.url)] : [])) : []);

describe('the picture goes to its maker', () => {
  it('at most two, only pictures, none too large; the message speaks of it only then', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pics-')); dirs.push(d);
    const file = (n: string, size = 10): string => { fs.writeFileSync(path.join(d, n), Buffer.alloc(size)); return path.join(d, n); };
    const look = (picture: string) => ({ file: picture, picture, faults: ['a'] });
    const [a, b, c, big, svg] = [file('a.png'), file('b.jpg'), file('c.png'), file('big.png', 5 * 1024 * 1024), file('d.svg')];
    expect(picturesToShow([big, svg, path.join(d, 'gone.png'), a, b, c].map(look))).toEqual([a, b]);
    expect(lookMessage([look(a)], false)).toContain('The picture is attached'); expect(lookMessage([look(big)], false)).not.toContain('attached');
  });

  it('a night that is plain black is measured, a dark blue one with a lamp is fine', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pics-')); dirs.push(d);
    const night = (sky: number[], lamp: number): string => { const data = Buffer.alloc(200 * 100 * 4, 255); for (let i = 0; i < 20_000; i++) { const c = i / 20_000 < lamp ? [240, 200, 140] : sky; data[i * 4] = c[0]; data[i * 4 + 1] = c[1]; data[i * 4 + 2] = c[2]; } const f = path.join(d, `n${sky.join('-')}-${lamp}.png`); fs.writeFileSync(f, encodePng({ width: 200, height: 100, data })); return f; };
    expect(dimPicture(night([2, 2, 4], 0.3))).toMatch(/^70 % of the picture is plain black/); expect(dimPicture(night([24, 34, 70], 0.1))).toBeNull(); expect(dimPicture(night([2, 2, 4], 0.45))).toBeNull(); expect(dimPicture(night([30, 40, 70], 0))).toMatch(/murky/);
  });

  it('in a turn: it is sent once with what was seen, and the picture is made again', async () => {
    const bytes = [Buffer.alloc(600, 1), Buffer.alloc(600, 2)]; let made = 0; let lookedAt = 0; const shown: string[][] = [];
    const engine = await startScriptedOpenAI(['qwen-3b'], (call): ScriptedWithThought => {
      const last = call.messages.at(-1); const said = JSON.stringify(last?.content ?? '');
      if (/strict eye of a maker/.test(call.system)) { lookedAt += 1; return { text: lookedAt === 1 ? '- the ball: it is green -> it must be red' : 'GOOD' }; }
      if (!call.tools.length) return { text: said.includes('it is green') ? '1. a green ball | agrees' : 'A ball.\\nGOOD' };
      if (said.includes('Pandesh looked at what you made')) { shown.push(imagesIn(last?.content)); return { tool: { name: 'blender_run', args: { value: 'red' } } }; }
      // Behind the result of a render stands its picture, in a message of its own (ownEyes.ts).
      return !call.messages.some((m: { role?: string }) => m.role === 'tool') ? { tool: { name: 'blender_run', args: { value: 'first' } } } : { text: 'The red ball is in ball.png.' };
    });
    const h = await createPiHarness({ answer: 'approve', capabilities: [fakeCapability([{ name: 'blender_run', risk: 'consequential', run: () => { fs.writeFileSync(path.join(h.workspace, 'ball.png'), bytes[Math.min(made, 1)]); made += 1; return ok('Rendered ball.png'); } }], 'blender')] });
    try {
      const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
      setActiveEngineConfig(config, []);
      setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('none'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
      const ask = 'Use blender to make a scene for me: a red ball. Save the picture as ball.png.';
      const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' }); appendMessage(h.db, conv.id, { role: 'user', content: ask, actor: 'user' });
      const { attempt } = submitRequest(h.db, { clientId: 'desktop', currentMessage: ask, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b',
        toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
      await h.executor.execute(attempt.id);
      expect(shown).toEqual([[`data:image/png;base64,${bytes[0].toString('base64')}`]]); expect(made).toBe(2);
    } finally { setActiveInferenceCoordinator(undefined); await h.close(); await engine.close(); }
  }, 60_000);
});
