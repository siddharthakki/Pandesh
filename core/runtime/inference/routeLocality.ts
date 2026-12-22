/**
 * Whether a turn's model calls stay on this PC, judged from the address they really go to, never from the provider or model name.
 * Anything that cannot be established counts as not local, so Full Access then asks as usual. Reading anywhere without a card
 * stops only for a route known to leave this PC (turnRouteIsRemote).
 *
 *  - ollama:     a loopback address whose own /api/show says the model is stored there (Ollama names the other machine in
 *                remote_host / remote_model for its cloud models, under any local name).
 *  - llama-swap: a loopback gateway, the model loaded there (/running), forwarding to a loopback address that itself answers
 *                like a llama.cpp-style server (/props). A forward to Ollama, to a remote host or to another proxy does not.
 *  - openai:     another configured engine: a loopback server that answers /props the same way.
 *  - cloud:      never.
 *
 * Limit: a loopback port that tunnels to another machine and speaks the same protocol looks the same from here.
 *
 * The verdict is frozen per attempt, so the chat engine and the capability bridge read one and the same fact.
 */

export type InferenceRoute =
  | { kind: 'cloud' }
  | { kind: 'ollama' | 'llama-swap' | 'openai'; baseUrl: string; model: string; headers?: Record<string, string> };

/** 'unknown' may be asked again (the model is not loaded yet, the server did not answer); the other two are final. */
export type RouteVerdict = 'local' | 'remote' | 'unknown';

const PROBE_MS = 2_000;
const MAX_REMEMBERED = 500;

export function isLoopbackAddress(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const root = (url: string): string => url.replace(/\/+$/, '').replace(/\/v1$/, '');

async function json(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Record<string, unknown> | null> {
  try {
    // A redirect could lead off this PC, so it counts as no answer.
    const res = await fetchFn(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(PROBE_MS) });
    if (!res.ok) return null;
    const body = await res.json() as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function servesModelItself(fetchFn: typeof fetch, base: string): Promise<boolean> {
  const props = await json(fetchFn, `${root(base)}/props`, {});
  return Boolean(props && props.default_generation_settings && typeof props.default_generation_settings === 'object');
}

export async function checkRoute(route: InferenceRoute, fetchFn: typeof fetch = fetch): Promise<RouteVerdict> {
  if (route.kind === 'cloud') return 'remote';
  if (/[:-]cloud$/i.test(route.model) || !isLoopbackAddress(route.baseUrl)) return 'remote';
  const base = root(route.baseUrl);
  if (route.kind === 'ollama') {
    const show = await json(fetchFn, `${base}/api/show`, { method: 'POST', headers: { 'content-type': 'application/json', ...route.headers }, body: JSON.stringify({ model: route.model }) });
    if (!show) return 'unknown';
    if (show.remote_host || show.remote_model) return 'remote';
    return (show.details && typeof show.details === 'object') || typeof show.modelfile === 'string' ? 'local' : 'unknown';
  }
  if (route.kind === 'llama-swap') {
    const running = await json(fetchFn, `${base}/running`, { headers: route.headers });
    const list = Array.isArray(running?.running) ? running.running as Array<{ model?: unknown; state?: unknown; proxy?: unknown }> : [];
    const entry = list.find((m) => m.model === route.model && m.state === 'ready');
    if (!entry || typeof entry.proxy !== 'string') return 'unknown';
    if (!isLoopbackAddress(entry.proxy)) return 'remote';
    return (await servesModelItself(fetchFn, entry.proxy)) ? 'local' : 'unknown';
  }
  return (await servesModelItself(fetchFn, base)) ? 'local' : 'unknown';
}

const verdicts = new Map<string, 'local' | 'remote'>();

/** Establishes the attempt's fact once; a final verdict is never re-judged. */
export async function settleTurnRoute(attemptId: string, route: InferenceRoute, fetchFn: typeof fetch = fetch): Promise<RouteVerdict> {
  const known = verdicts.get(attemptId);
  if (known) return known;
  const verdict = await checkRoute(route, fetchFn);
  if (verdict === 'unknown') return verdicts.get(attemptId) ?? verdict;
  if (!verdicts.has(attemptId)) verdicts.set(attemptId, verdict);
  while (verdicts.size > MAX_REMEMBERED) verdicts.delete(verdicts.keys().next().value!);
  return verdicts.get(attemptId)!;
}

/** Known to leave this PC: another machine's address, or a model its server forwards elsewhere. */
export function turnRouteIsRemote(attemptId: string): boolean {
  return verdicts.get(attemptId) === 'remote';
}

/** Nothing established (also after a restart) is not local. */
export function turnRouteIsLocal(attemptId: string): boolean {
  return verdicts.get(attemptId) === 'local';
}
