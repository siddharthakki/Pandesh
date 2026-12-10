/**
 * One inference gateway (llama-swap) is the only scheduler for local models (owner decision 2026-12-10).
 * Ollama, llama.cpp, LocalAI and ComfyUI are engines behind it; Pandesh is a consumer.
 *
 * Gateway mode is explicit (`PANDESH_GATEWAY_MODE=on`). While it is off nothing in this file changes behaviour, so the
 * installed build keeps working until the production cutover flips it. While it is on:
 *   - every local model address resolves to the gateway (no 127.0.0.1:11434 default anywhere),
 *   - a gateway that answers 404/503 is reported, never answered by switching to another engine or to the cloud.
 *
 * No imports on purpose: this module is read by almost every runtime file.
 */

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:18090';
export const LEGACY_OLLAMA_URL = 'http://127.0.0.1:11434';

type Env = Record<string, string | undefined>;

export function gatewayModeEnabled(env: Env = process.env): boolean {
  return /^(on|1|true|yes)$/i.test((env.PANDESH_GATEWAY_MODE ?? '').trim());
}

/** The gateway address (no trailing slash, no /v1). */
export function gatewayUrl(env: Env = process.env): string {
  const raw = (env.PANDESH_GATEWAY_URL ?? env.PANDESH_LLAMA_SWAP_URL ?? '').trim() || DEFAULT_GATEWAY_URL;
  return raw.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** Where the local model server lives: the gateway in gateway mode, otherwise the Ollama address the app was configured with. */
export function defaultOllamaUrl(env: Env = process.env): string {
  if (gatewayModeEnabled(env)) return gatewayUrl(env);
  return (env.KARKEDIKHA_OLLAMA_URL ?? '').trim().replace(/\/+$/, '') || LEGACY_OLLAMA_URL;
}

/** Optional shared key the gateway may require (`apiKeys` in its config). */
export function gatewayAuthHeaders(env: Env = process.env): Record<string, string> {
  const key = (env.PANDESH_GATEWAY_KEY ?? '').trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

export type GatewayProfileName = 'gpu-hold' | 'boot-hold' | 'admin-hold' | 'comfy-busy' | (string & {});

/** Why the gateway is not serving a model right now. */
export type GatewayRefusal =
  | { kind: 'hold'; profile: GatewayProfileName }   // a runtime profile pins the model: temporary, wait
  | { kind: 'missing' }                              // the gateway has no such model id: a real error
  | { kind: 'queued' }                               // 503/429: the gateway is busy, back off
  | { kind: 'unreachable' };

/** Reads the active runtime profile (`GET /api/profiles`); undefined when the gateway cannot say. */
export async function activeGatewayProfile(options: { env?: Env; fetchFn?: typeof fetch; signal?: AbortSignal } = {}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const timeout = AbortSignal.timeout(2_000);
  try {
    const res = await fetchFn(`${gatewayUrl(env)}/api/profiles`, { headers: gatewayAuthHeaders(env), signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    if (!res.ok) return undefined;
    const body = await res.json() as { active?: unknown };
    return typeof body.active === 'string' && body.active ? body.active : '';
  } catch {
    return undefined;
  }
}

/**
 * 404 while a profile is active = the model is pinned (temporary hold). 404 with no profile = the id does not exist.
 * The profile read is only made after a 404, so the normal path costs nothing.
 */
export async function classifyGatewayRefusal(status: number | undefined, options: { env?: Env; fetchFn?: typeof fetch; signal?: AbortSignal } = {}): Promise<GatewayRefusal> {
  if (status === undefined) return { kind: 'unreachable' };
  if (status === 503 || status === 429) return { kind: 'queued' };
  if (status === 404) {
    const active = await activeGatewayProfile(options);
    return active ? { kind: 'hold', profile: active } : { kind: 'missing' };
  }
  return { kind: 'unreachable' };
}

/** Bounded wait for a temporary hold (20 x 3 s = 1 minute): after that the person is told, never a fallback engine. */
export const GATEWAY_HOLD_RETRIES = 20;
export const GATEWAY_HOLD_WAIT_MS = 3_000;

export class GatewayHoldError extends Error {
  constructor(readonly profile: string, readonly waitedMs: number) {
    super(`The local GPU is being coordinated (${profile}); the model could not start within ${Math.round(waitedMs / 1000)} s. Nothing was sent to another engine or the cloud.`);
    this.name = 'GatewayHoldError';
  }
}

/** Sets or clears a runtime profile (`PUT /api/profiles/active`). Returns whether the gateway accepted it. */
export async function setGatewayProfile(name: string, options: { env?: Env; fetchFn?: typeof fetch } = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${gatewayUrl(env)}/api/profiles/active`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...gatewayAuthHeaders(env) },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
