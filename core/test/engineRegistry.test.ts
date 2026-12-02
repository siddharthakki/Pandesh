/** Build 249: local engines come from configuration (built-ins, engines.json, PANDESH_ENGINES), loopback only. */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildEngineAdapters, isNonOllamaLocalRef, localModelRef, parseLocalModelRef, readEngineConfig } from '../runtime/inference/engineRegistry';
import { LlamaSwapAdapter, OllamaAdapter, OpenAICompatibleAdapter } from '../runtime/inference/engineAdapters';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-engines-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('local model references', () => {
  it('a bare id is Ollama; <engine>#<model> names another engine', () => {
    expect(parseLocalModelRef('qwen3.8:27b-mtp-q4_K_M')).toEqual({ engine: 'ollama', model: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(parseLocalModelRef('hf.co/org/Model-GGUF:Q4_K_M')).toEqual({ engine: 'ollama', model: 'hf.co/org/Model-GGUF:Q4_K_M' });
    expect(parseLocalModelRef('llama-swap#llamacpp-gpu-qwen2.5-coder-3b')).toEqual({ engine: 'llama-swap', model: 'llamacpp-gpu-qwen2.5-coder-3b' });
    expect(localModelRef('ollama', 'gemma4:12b')).toBe('gemma4:12b');
    expect(localModelRef('localai', 'inkling-2-mini')).toBe('localai#inkling-2-mini');
  });

  it('never mistakes a cloud pick (provider::model) or a malformed prefix for an engine', () => {
    expect(isNonOllamaLocalRef('groq::llama-3.3-70b')).toBe(false);
    expect(parseLocalModelRef('Bad Engine#x').engine).toBe('ollama');
    expect(parseLocalModelRef('#x').engine).toBe('ollama');
    expect(isNonOllamaLocalRef('llama-swap#x')).toBe(true);
    expect(isNonOllamaLocalRef(null)).toBe(false);
  });
});

describe('engine configuration', () => {
  it('has Ollama and llama-swap built in', () => {
    const c = readEngineConfig({ env: {} });
    expect(c.entries.map((e) => [e.id, e.kind])).toEqual([['ollama', 'ollama'], ['llama-swap', 'llama-swap']]);
    const { engines } = buildEngineAdapters(c);
    expect(engines.ollama).toBeInstanceOf(OllamaAdapter);
    expect(engines['llama-swap']).toBeInstanceOf(LlamaSwapAdapter);
  });

  it('adds an OpenAI-compatible engine from engines.json, then PANDESH_ENGINES, with no Core change', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'engines.json'), JSON.stringify({ engines: [{ id: 'localai', kind: 'openai', baseUrl: 'http://127.0.0.1:18082/v1/', label: 'LocalAI' }] }));
    const c = readEngineConfig({ dataDir: dir, env: { PANDESH_ENGINES: JSON.stringify([{ id: 'llamacpp', baseUrl: 'http://localhost:18084' }]) } });
    const localai = c.entries.find((e) => e.id === 'localai')!;
    expect(localai).toMatchObject({ kind: 'openai', baseUrl: 'http://127.0.0.1:18082', label: 'LocalAI', source: 'file' });
    expect(c.entries.find((e) => e.id === 'llamacpp')).toMatchObject({ kind: 'openai', source: 'env' });
    const { engines, problems } = buildEngineAdapters(c);
    expect(problems).toEqual([]);
    expect(engines.localai).toBeInstanceOf(OpenAICompatibleAdapter);
    expect(engines.localai.baseUrl).toBe('http://127.0.0.1:18082');
  });

  it('leaves out an engine that is not on this PC, with the reason, and never fails startup', () => {
    const c = readEngineConfig({ env: { PANDESH_ENGINES: JSON.stringify([{ id: 'remote', kind: 'openai', baseUrl: 'https://api.example.com' }, { id: 'BAD ID', baseUrl: 'http://127.0.0.1:1' }, { id: 'x', kind: 'vllm-magic', baseUrl: 'http://127.0.0.1:2' }]) } });
    expect(c.entries.map((e) => e.id)).toEqual(['ollama', 'llama-swap']);
    expect(c.problems.join('\n')).toMatch(/remote left out: engine URL must be loopback/);
    expect(c.problems.join('\n')).toMatch(/must be 1-32 lowercase/);
    expect(c.problems.join('\n')).toMatch(/unknown kind "vllm-magic"/);
  });

  it('keeps "ollama" for Ollama, and reports a broken file instead of failing', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'engines.json'), '{ not json');
    const c = readEngineConfig({ dataDir: dir, env: { PANDESH_ENGINES: JSON.stringify([{ id: 'ollama', kind: 'openai', baseUrl: 'http://127.0.0.1:9999' }]) } });
    expect(c.entries.find((e) => e.id === 'ollama')!.kind).toBe('ollama');
    expect(c.problems.join('\n')).toMatch(/not valid JSON/);
    expect(c.problems.join('\n')).toMatch(/reserved for Ollama/);
  });
});
