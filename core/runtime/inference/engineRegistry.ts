/**
 * Build 249: local inference engines from configuration. Ollama and llama-swap are built in; any OpenAI-compatible
 * local server (LocalAI, llama.cpp `llama-server`, vLLM-style) is added with one config entry, without a Core change:
 *
 *   <dataDir>/engines.json   { "engines": [ { "id": "localai", "kind": "openai", "baseUrl": "http://127.0.0.1:18082" } ] }
 *   PANDESH_ENGINES          the same JSON (array or { engines: [...] }), read after the file
 *
 * Engines are local by construction (loopback only); an entry that is not is left out with the reason, never a startup
 * failure. A local model reference names its engine as `<engine>#<model>`; a bare model id is Ollama, so every stored
 * pick keeps working.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertLoopbackUrl, LlamaSwapAdapter, OllamaAdapter, OpenAICompatibleAdapter, type EngineAdapter } from './engineAdapters';
import { defaultOllamaUrl } from './gatewayConfig';

export type EngineKind = 'ollama' | 'llama-swap' | 'openai';
export const ENGINE_KINDS: readonly EngineKind[] = ['ollama', 'llama-swap', 'openai'];

export interface EngineConfigEntry {
  id: string;
  kind: EngineKind;
  baseUrl: string;
  /** Shown in the model menu and dashboard; defaults to the id. */
  label?: string;
  source: 'builtin' | 'file' | 'env';
}

export interface EngineConfig {
  entries: EngineConfigEntry[];
  /** Entries left out, with the reason (shown on the dashboard). */
  problems: string[];
}

/** '#' never appears in an Ollama model name, and '::' already means a cloud pick (provider::model). */
export const ENGINE_REF_SEPARATOR = '#';
const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const DEFAULT_LOCAL_ENGINE = 'ollama';

/** `llama-swap#qwen-3b` -> { engine: 'llama-swap', model: 'qwen-3b' }; a bare id is Ollama. */
export function parseLocalModelRef(ref: string): { engine: string; model: string } {
  const i = ref.indexOf(ENGINE_REF_SEPARATOR);
  if (i <= 0) return { engine: DEFAULT_LOCAL_ENGINE, model: ref };
  const engine = ref.slice(0, i);
  const model = ref.slice(i + ENGINE_REF_SEPARATOR.length);
  if (!ENGINE_ID.test(engine) || !model) return { engine: DEFAULT_LOCAL_ENGINE, model: ref };
  return { engine, model };
}

/** The reference a picker stores: Ollama models stay bare. */
export function localModelRef(engine: string, model: string): string {
  return engine === DEFAULT_LOCAL_ENGINE ? model : `${engine}${ENGINE_REF_SEPARATOR}${model}`;
}

/** True when the reference names a local engine other than Ollama. */
export function isNonOllamaLocalRef(ref: string | null | undefined): boolean {
  return Boolean(ref) && parseLocalModelRef(String(ref)).engine !== DEFAULT_LOCAL_ENGINE;
}

function parseEntries(raw: unknown, source: 'file' | 'env', problems: string[]): EngineConfigEntry[] {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { engines?: unknown }).engines) ? (raw as { engines: unknown[] }).engines : null);
  if (!list) { problems.push(`${source}: expected an array of engines or { "engines": [...] }`); return []; }
  const out: EngineConfigEntry[] = [];
  for (const item of list) {
    const e = (item ?? {}) as Record<string, unknown>;
    const id = String(e.id ?? '').trim().toLowerCase();
    const kind = String(e.kind ?? 'openai').trim().toLowerCase() as EngineKind;
    const baseUrl = String(e.baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
    if (!ENGINE_ID.test(id)) { problems.push(`${source}: engine id "${String(e.id ?? '')}" must be 1-32 lowercase letters, digits or dashes`); continue; }
    if (!ENGINE_KINDS.includes(kind)) { problems.push(`${source}: engine ${id} has unknown kind "${kind}" (use ${ENGINE_KINDS.join(', ')})`); continue; }
    try { assertLoopbackUrl(baseUrl); } catch (err) { problems.push(`${source}: engine ${id} left out: ${(err as Error).message}`); continue; }
    out.push({ id, kind, baseUrl, label: typeof e.label === 'string' && e.label.trim() ? e.label.trim().slice(0, 40) : undefined, source });
  }
  return out;
}

/** Built-ins, then `<dataDir>/engines.json`, then PANDESH_ENGINES. A later entry with the same id replaces the earlier one. */
export function readEngineConfig(options: { dataDir?: string; env?: NodeJS.ProcessEnv } = {}): EngineConfig {
  const env = options.env ?? process.env;
  const problems: string[] = [];
  const byId = new Map<string, EngineConfigEntry>();
  const add = (e: EngineConfigEntry) => byId.set(e.id, e);
  add({ id: 'ollama', kind: 'ollama', baseUrl: (defaultOllamaUrl(env)).replace(/\/+$/, '').replace(/\/v1$/, ''), label: 'Ollama', source: 'builtin' });
  add({ id: 'llama-swap', kind: 'llama-swap', baseUrl: (env.PANDESH_LLAMA_SWAP_URL || 'http://127.0.0.1:18090').replace(/\/+$/, ''), label: 'llama-swap', source: 'builtin' });
  if (options.dataDir) {
    const file = path.join(options.dataDir, 'engines.json');
    if (fs.existsSync(file)) {
      try { for (const e of parseEntries(JSON.parse(fs.readFileSync(file, 'utf8')), 'file', problems)) add(e); }
      catch (err) { problems.push(`file: ${file} is not valid JSON (${(err as Error).message})`); }
    }
  }
  if (env.PANDESH_ENGINES?.trim()) {
    try { for (const e of parseEntries(JSON.parse(env.PANDESH_ENGINES), 'env', problems)) add(e); }
    catch (err) { problems.push(`env: PANDESH_ENGINES is not valid JSON (${(err as Error).message})`); }
  }
  // The built-in Ollama entry must stay Ollama: every bare model id means it.
  const ollama = byId.get(DEFAULT_LOCAL_ENGINE);
  if (ollama && ollama.kind !== 'ollama') { problems.push('the engine id "ollama" is reserved for Ollama; the override was ignored'); byId.set(DEFAULT_LOCAL_ENGINE, { id: 'ollama', kind: 'ollama', baseUrl: ollama.baseUrl, label: 'Ollama', source: 'builtin' }); }
  return { entries: [...byId.values()], problems };
}

let activeConfig: EngineConfig & { disabled: string[] } = { entries: [], problems: [], disabled: [] };
/** Set once at Core start (server.ts): what the dashboard and the model choices report. */
export function setActiveEngineConfig(config: EngineConfig, problems: string[]): void {
  activeConfig = { entries: config.entries, problems, disabled: problems };
}
export function getActiveEngineConfig(): EngineConfig {
  return { entries: activeConfig.entries, problems: activeConfig.problems };
}

/** One adapter per configured engine; an entry whose adapter cannot be built is left out with the reason. */
export function buildEngineAdapters(config: EngineConfig): { engines: Record<string, EngineAdapter>; problems: string[] } {
  const engines: Record<string, EngineAdapter> = {};
  const problems = [...config.problems];
  for (const e of config.entries) {
    try {
      engines[e.id] = e.kind === 'ollama' ? new OllamaAdapter(e.baseUrl)
        : e.kind === 'llama-swap' ? new LlamaSwapAdapter(e.baseUrl, undefined, e.id)
        : new OpenAICompatibleAdapter(e.id, e.baseUrl);
    } catch (err) {
      problems.push(`engine ${e.id} disabled: ${(err as Error).message}`);
    }
  }
  return { engines, problems };
}
