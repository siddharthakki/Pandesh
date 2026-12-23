import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLocalVisionInspector, irrelevantDescription } from '../runtime/localVisionInspector';
import type { ModelSnapshot } from '../runtime/modelAwareness';

const png = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vision-')), 'cabin.png');
fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
const QWEN = 'llama-swap#strata-qwen4-35b-a3b-iq3xxs';
const ollamaSnap = async (): Promise<ModelSnapshot> => ({ at: '', available: true, gpu: null, selected: null, selectedKind: 'unknown', models: [{ name: 'gemma3:12b', canSee: true, canUseTools: true, isEmbedding: false, autoEligible: true, loaded: false, selected: false, fitsGpu: true, estimatedBytes: 8e9 } as never] });

function fakeFetch(engine: (body: any) => { status: number; body: string }) {
  const calls: Array<{ url: string; body: any }> = [];
  const fn = (async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    if (url.endsWith('/v1/chat/completions')) { const r = engine(body); return new Response(r.body, { status: r.status }); }
    return new Response(JSON.stringify({ message: { content: 'YES. A wooden cabin in a summer forest.' } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('the vision check reads with the model running the turn (owner review of q12-s2, 2026-12-14)', () => {
  it('Qwen4 on llama-swap is asked directly, with the image inline and the instruction for a generated picture; no Ollama model is loaded', async () => {
    const f = fakeFetch(() => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: 'YES. A log cabin among green trees in daylight.' } }] }) }));
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: QWEN, kind: 'local' }), engineUrl: () => 'http://127.0.0.1:18090', snapshot: ollamaSnap, baseUrl: 'http://127.0.0.1:11434' });
    const r = await inspect({ path: png, question: 'Does it show a summer cabin?', kind: 'generated' });
    expect(r).toMatchObject({ ok: true, model: QWEN });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe('http://127.0.0.1:18090/v1/chat/completions');
    expect(f.calls[0].body.model).toBe('strata-qwen4-35b-a3b-iq3xxs');
    expect(f.calls[0].body.messages[0].content).toMatch(/image generator made/);
    expect(f.calls[0].body.messages[1].content[1].image_url.url).toMatch(/^data:image\/png;base64,/);
  });
  it('an engine model that takes no images falls back to an Ollama vision model, and says which one read it', async () => {
    const f = fakeFetch(() => ({ status: 400, body: '{"error":"image input is not supported by this model"}' }));
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: 'llama-swap#qwen-3b', kind: 'local' }), engineUrl: () => 'http://127.0.0.1:18090', snapshot: ollamaSnap, baseUrl: 'http://127.0.0.1:11434' });
    const r = await inspect({ path: png, question: 'What is in it?', kind: 'generated' });
    expect(r).toMatchObject({ ok: true, model: 'gemma3:12b' });
    expect(f.calls.map((c) => c.url)).toEqual(['http://127.0.0.1:18090/v1/chat/completions', 'http://127.0.0.1:11434/api/chat']);
  });
  it('a desktop described for a generated picture or a render is refused as evidence; a screenshot may describe a desktop', async () => {
    const f = fakeFetch(() => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: 'The screenshot shows a Windows desktop with a taskbar and several browser windows.' } }] }) }));
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: QWEN, kind: 'local' }), engineUrl: () => 'http://127.0.0.1:18090', snapshot: ollamaSnap, baseUrl: 'http://127.0.0.1:11434' });
    const r = await inspect({ path: png, question: 'Does it show a summer cabin?', kind: 'generated' });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/not used as evidence/);
    expect(irrelevantDescription('render', 'A desktop background with icons and the taskbar')).not.toBeNull();
    expect(irrelevantDescription('screenshot', 'A Windows desktop with a taskbar')).toBeNull();
    expect(irrelevantDescription('generated', 'YES. A cabin in a snowy forest at dusk.')).toBeNull();
  });
  it('a cloud turn never sends the picture to an engine; the local Ollama path is used', async () => {
    const f = fakeFetch(() => ({ status: 200, body: '{}' }));
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: 'openrouter::x', kind: 'cloud' }), engineUrl: () => 'http://127.0.0.1:18090', snapshot: ollamaSnap, baseUrl: 'http://127.0.0.1:11434' });
    const r = await inspect({ path: png, question: 'q', kind: 'image' });
    expect(r).toMatchObject({ ok: true, model: 'gemma3:12b' });
    expect(f.calls.every((c) => c.url.includes('11434'))).toBe(true);
  });
  it('asked for another opinion, it leaves out the models that have looked, the one of the chat too', async () => {
    const f = fakeFetch(() => ({ status: 200, body: '{}' }));
    const fact = (name: string, selected: boolean) => ({ name, canSee: true, canUseTools: true, isEmbedding: false, autoEligible: true, loaded: selected, selected, fitsGpu: true, estimatedBytes: 8e9 });
    const snapshot = async () => ({ ...(await ollamaSnap()), models: [fact('gemma4:26b', true), fact('gemma4:12b', false)] as never });
    const engine = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: QWEN, kind: 'local' }), engineUrl: () => 'http://127.0.0.1:18090', snapshot, baseUrl: 'http://127.0.0.1:11434' });
    expect(await engine({ path: png, question: 'q', kind: 'image', not: [QWEN] })).toMatchObject({ ok: true, model: 'gemma4:26b' });
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: 'gemma4:26b', kind: 'local' }), snapshot, baseUrl: 'http://127.0.0.1:11434' });
    expect(await inspect({ path: png, question: 'q', kind: 'image' })).toMatchObject({ model: 'gemma4:26b' });
    expect(await inspect({ path: png, question: 'q', kind: 'image', not: ['gemma4:26b'] })).toMatchObject({ ok: true, model: 'gemma4:12b' });
    const none = await inspect({ path: png, question: 'q', kind: 'image', not: ['gemma4:26b', 'gemma4:12b'] });
    expect(!none.ok && none.reason).toMatch(/no other installed local model can read images/);
  });
  it('an engine that is not on this PC is never used', async () => {
    const f = fakeFetch(() => ({ status: 200, body: '{}' }));
    const inspect = createLocalVisionInspector({ fetchFn: f.fn, active: () => ({ name: QWEN, kind: 'local' }), engineUrl: () => 'http://192.168.1.5:18090', snapshot: ollamaSnap });
    await inspect({ path: png, question: 'q', kind: 'image' });
    expect(f.calls.some((c) => c.url.includes('192.168'))).toBe(false);
  });
});

describe('live: Qwen4 on Strata reads a generated picture (PANDESH_LIVE_VISION=1)', () => {
  it.runIf(process.env.PANDESH_LIVE_VISION === '1')('answers YES for the summer cabin and names itself', async () => {
    const file = path.resolve('.tmp/cu-test/creative-ws-gemma-f12/comfy-s1/cabin-summer.png');
    const inspect = createLocalVisionInspector({ active: () => ({ name: QWEN, kind: 'local' }), engineUrl: () => 'http://127.0.0.1:18090' });
    const r = await inspect({ path: file, kind: 'generated', question: 'This is a generated picture. Does it clearly show this: "a wooden cabin in a summer forest with green trees, grass and bright daylight"? Answer YES or NO first, then one short sentence describing what the picture actually shows.' });
    console.log(JSON.stringify(r).slice(0, 400));
    expect(r).toMatchObject({ ok: true, model: QWEN });
    expect(r.ok && r.text).toMatch(/^\W*yes\b/i);
  }, 240_000);
});
