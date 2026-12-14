import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyWorkflowSettings, buildImageToImageWorkflow, cannyControlNetFor, checkImageOutputs, diagnoseComfyFailure, modelsByKind, neededMiB, parseApiWorkflow, pngSize, validateWorkflow, type ObjectInfo } from '../runtime/comfyWorkflows';

const info: ObjectInfo = {
  CheckpointLoaderSimple: { input: { required: { ckpt_name: [['realvisxlV50.safetensors', 'sd15.safetensors']] } } },
  CLIPTextEncode: { input: { required: { text: ['STRING', {}], clip: ['CLIP'] } } },
  EmptyLatentImage: { input: { required: { width: ['INT', {}], height: ['INT', {}], batch_size: ['INT', {}] } } },
  KSampler: { input: { required: { model: ['MODEL'], seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: [['euler', 'dpmpp_2m']], scheduler: [['normal', 'karras']], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], denoise: ['FLOAT', {}] } } },
  VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } } },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', {}] } }, output_node: true },
  LoraLoader: { input: { required: { lora_name: [['detail.safetensors']] } } },
  OpenAIDalle3: { input: { required: { prompt: ['STRING', {}] } }, api_node: true },
};
const t2i = () => ({
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'realvisxlV50.safetensors' }, _meta: { title: 'Model' } },
  5: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: 'a cat' }, _meta: { title: 'Positive' } },
  6: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: 'blurry' }, _meta: { title: 'Negative' } },
  7: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  3: { class_type: 'KSampler', inputs: { model: ['4', 0], seed: 1, steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], denoise: 1 } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'x' } },
});

describe('saved ComfyUI workflows', () => {
  it('reads the API format and refuses the editor format with how to export', () => {
    expect(typeof parseApiWorkflow(JSON.stringify(t2i()))).toBe('object');
    expect(parseApiWorkflow(JSON.stringify({ nodes: [], links: [] }))).toMatch(/Export \(API\)/);
    expect(parseApiWorkflow('{')).toMatch(/not valid JSON/);
  });

  it('sets values by node id, title or the only node of a class; never over a link', () => {
    const wf = parseApiWorkflow(JSON.stringify(t2i())) as never;
    expect(applyWorkflowSettings(wf, { '3.seed': 7, 'Positive.text': 'a red car', 'KSampler.steps': 30 })).toHaveLength(3);
    expect((wf as Record<string, { inputs: Record<string, unknown> }>)['5'].inputs.text).toBe('a red car');
    expect(applyWorkflowSettings(wf, { 'CLIPTextEncode.text': 'x' })).toMatch(/matches 2 nodes/);
    expect(applyWorkflowSettings(wf, { '3.model': 'x' })).toMatch(/connected to another node/);
    expect(applyWorkflowSettings(wf, { '3.nope': 1 })).toMatch(/has no input "nope"/);
  });

  it('checks a workflow against what this ComfyUI has: missing model, missing node, cloud node', () => {
    const ok = parseApiWorkflow(JSON.stringify(t2i())) as never;
    expect(validateWorkflow(ok, info)).toEqual([]);
    const bad = t2i() as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    bad['4'].inputs.ckpt_name = 'juggernautXL.safetensors';
    bad['20'] = { class_type: 'FaceDetailer', inputs: {} };
    bad['21'] = { class_type: 'OpenAIDalle3', inputs: { prompt: 'x' } };
    const problems = validateWorkflow(bad as never, info);
    expect(problems.join('\n')).toMatch(/model "juggernautXL\.safetensors" is not installed\. Installed: realvisxlV50\.safetensors, sd15\.safetensors/);
    expect(problems.join('\n')).toMatch(/FaceDetailer is not installed/);
    expect(problems.join('\n')).toMatch(/OpenAIDalle3 is a cloud API node/);
  });

  it('lists installed models by kind', () => {
    expect(modelsByKind(info)).toMatchObject({ checkpoints: ['realvisxlV50.safetensors', 'sd15.safetensors'], loras: ['detail.safetensors'], vaes: [] });
  });

  it('builds image to image from an uploaded picture with the batch and denoise asked for', () => {
    const wf = buildImageToImageWorkflow({ prompt: 'p', checkpoint: 'c', image: 'in.png', denoise: 0.4, batchSize: 3, width: 768, height: 768 });
    expect(wf['10'].inputs.image).toBe('in.png');
    expect(wf['3'].inputs.denoise).toBe(0.4);
    expect(wf['13'].inputs.amount).toBe(3);
  });

  it('holds the composition with a canny ControlNet of the checkpoint\'s family (creative run cs2c, 2026-12-14)', () => {
    const cns = ['controlnet-canny-sdxl-v2.safetensors', 'controlnet-openpose-sdxl.safetensors', 'control_v11p_sd15_canny.pth'];
    expect(cannyControlNetFor('Juggernaut-XL_v9.safetensors', cns)).toBe('controlnet-canny-sdxl-v2.safetensors');
    expect(cannyControlNetFor('v1-5-pruned-emaonly-fp16.safetensors', cns)).toBe('control_v11p_sd15_canny.pth');
    expect(cannyControlNetFor('flux1-dev.safetensors', cns)).toBeNull();
    const wf = buildImageToImageWorkflow({ prompt: 'p', checkpoint: 'c', image: 'in.png', denoise: 0.8, controlNet: 'controlnet-canny-sdxl-v2.safetensors' });
    expect(wf['21']).toMatchObject({ class_type: 'Canny', inputs: { image: ['11', 0] } });
    expect(wf['3'].inputs.positive).toEqual(['22', 0]);
    expect(wf['3'].inputs.negative).toEqual(['22', 1]);
  });
});

describe('ComfyUI failures and outputs', () => {
  it('diagnoses out of memory and a missing model from ComfyUI\'s own history record', () => {
    const oom = { status: { messages: [['execution_start', {}], ['execution_error', { node_type: 'KSampler', exception_type: 'torch.OutOfMemoryError', exception_message: 'CUDA out of memory. Tried to allocate 2.00 GiB' }]] } };
    expect(diagnoseComfyFailure(oom)).toEqual({ kind: 'out_of_memory', message: 'the GPU ran out of memory in KSampler' });
    const missing = { status: { messages: [['execution_error', { node_type: 'CheckpointLoaderSimple', exception_message: 'File not found: x.safetensors' }]] } };
    expect(diagnoseComfyFailure(missing).kind).toBe('missing_model');
  });

  it('a VRAM estimate grows with size and model family', () => {
    expect(neededMiB('sd15.safetensors', 512, 512)).toBeLessThan(neededMiB('realvisxlV50.safetensors', 1024, 1024));
    expect(neededMiB('flux1-dev.safetensors', 1024, 1024)).toBeGreaterThan(10000);
  });

  it('checks each picture: on disk, the size asked for, not blank', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-out-'));
    const png = (w: number, h: number, extra: number) => { const b = Buffer.alloc(33 + extra); b.writeUInt32BE(0x89504e47, 0); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
    fs.writeFileSync(path.join(dir, 'busy.png'), png(512, 512, 40_000));
    fs.writeFileSync(path.join(dir, 'flat.png'), png(512, 512, 200));
    fs.writeFileSync(path.join(dir, 'small.png'), png(256, 256, 40_000));
    expect(pngSize(fs.readFileSync(path.join(dir, 'busy.png')))).toEqual({ width: 512, height: 512 });
    const checks = checkImageOutputs(['busy.png', 'flat.png', 'small.png'].map((f) => path.join(dir, f)), { width: 512, height: 512, count: 3 });
    expect(checks.map((c) => c.ok)).toEqual([true, true, false, false]);
  });
});

describe('set written as nested objects (creative run cs3b, 2026-12-14)', () => {
  it('{"3": {"seed": 7}} sets 3.seed', () => {
    const wf = parseApiWorkflow(JSON.stringify(t2i())) as never;
    expect(applyWorkflowSettings(wf, { 3: { seed: 7 }, 5: { text: 'mutton biryani' } } as never)).toHaveLength(2);
    expect((wf as Record<string, { inputs: Record<string, unknown> }>)['3'].inputs.seed).toBe(7);
  });
});
