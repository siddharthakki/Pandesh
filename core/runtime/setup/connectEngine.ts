/**
 * Connect an engine Pandesh does not know yet (first-run setup): LM Studio, llama.cpp server, vLLM, Jan or any other
 * OpenAI-compatible local server. Uses the existing engine configuration (`<dataDir>/engines.json`, read by
 * engineRegistry.readEngineConfig), validates it the same way (loopback only) and, when a coordinator is running,
 * registers the adapter in it so the engine's models appear without a restart. Idempotent: the same engine twice writes once.
 */
import * as fs from 'node:fs';
import { renameWithRetrySync } from '../../platform/renameRetry';
import * as path from 'node:path';
import { assertLoopbackUrl } from '../inference/engineAdapters';
import { buildEngineAdapters, readEngineConfig, setActiveEngineConfig } from '../inference/engineRegistry';
import { getActiveInferenceCoordinator } from '../inference/activeCoordinator';

/** `kind` is 'llama-swap' when the probe saw its /running endpoint; anything else is a plain OpenAI-compatible server. */
export interface ConnectEngineInput { id: string; baseUrl: string; label?: string; kind?: string }
export interface ConnectEngineResult { connected: boolean; changed: boolean; restartNeeded: boolean; reason?: string }

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RESERVED = new Set(['ollama', 'llama-swap']);
/** localhost and 127.0.0.1 are one address. */
const sameAddress = (url: unknown) => String(url ?? '').replace(/\/+$/, '').replace(/\/v1$/, '').replace('//localhost', '//127.0.0.1');

export function connectEngine(dataDir: string, input: ConnectEngineInput): ConnectEngineResult {
  const id = String(input.id ?? '').trim().toLowerCase();
  const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  const fail = (reason: string): ConnectEngineResult => ({ connected: false, changed: false, restartNeeded: false, reason });
  if (!ID.test(id)) return fail('that engine name is not valid');
  if (RESERVED.has(id)) return fail(`${id} is built in and cannot be replaced here`);
  try { assertLoopbackUrl(baseUrl); } catch (err) { return fail(`only an engine on this PC can be connected (${(err as Error).message})`); }

  const file = path.join(dataDir, 'engines.json');
  let raw: unknown = { engines: [] };
  if (fs.existsSync(file)) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fail('the engine settings file is damaged, so Pandesh left it alone'); }
  }
  const list: Array<Record<string, unknown>> | null = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { engines?: unknown }).engines) ? (raw as { engines: Array<Record<string, unknown>> }).engines : null);
  if (!list) return fail('the engine settings file has an unexpected shape, so Pandesh left it alone');

  const kind = input.kind === 'llama-swap' ? 'llama-swap' : 'openai';
  const existing = list.find((e) => String(e?.id ?? '').toLowerCase() === id);
  // The same server already saved under another name is already connected: it is not listed twice.
  if (!existing && list.some((e) => sameAddress(e?.baseUrl) === sameAddress(baseUrl) && String(e?.kind ?? 'openai') === kind)) return { connected: true, changed: false, restartNeeded: false };
  const label = input.label?.trim().slice(0, 40) || id;
  let changed = false;
  if (!existing || sameAddress(existing.baseUrl) !== sameAddress(baseUrl) || String(existing.kind ?? 'openai') !== kind) {
    const entry = { id, kind, baseUrl, label };
    if (existing) Object.assign(existing, entry); else list.push(entry);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(Array.isArray(raw) ? list : { ...(raw as object), engines: list }, null, 2)}\n`, 'utf8');
    renameWithRetrySync(tmp, file);
    changed = true;
  }

  // Make it live now. A coordinator that cannot take a new engine means Core must restart to see it.
  const config = readEngineConfig({ dataDir });
  const built = buildEngineAdapters(config);
  setActiveEngineConfig(config, built.problems);
  const coordinator = getActiveInferenceCoordinator();
  // An engine id that is already live with a different address cannot be swapped under running work: that needs a restart.
  if (coordinator && changed && existing && coordinator.engine(id)) return { connected: true, changed, restartNeeded: true };
  if (coordinator && typeof coordinator.registerEngine === 'function' && built.engines[id]) {
    coordinator.registerEngine(id, built.engines[id]);
    return { connected: true, changed, restartNeeded: false };
  }
  return { connected: true, changed, restartNeeded: Boolean(coordinator) };
}
