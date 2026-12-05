/**
 * Build 288: a local service a tool needs (Image Studio, ComfyUI…) is started when it is down, and the same request
 * continues once it is ready. The owner's expectation: "if services Pandesh needs are not started, he should start and
 * execute". Only a service the owner registered with a start command (Settings → Software & Services, project-ports.json)
 * is ever started; anything else is reported as the step that failed, never guessed.
 */
export type EnsureStep = 'not_registered' | 'start_failed' | 'not_ready_in_time';
export type EnsureResult = { ok: true; started: boolean } | { ok: false; step: EnsureStep; detail: string };

export interface EnsureDeps {
  /** Is it answering and ready right now? (Must not throw; false when unreachable.) */
  healthy: () => Promise<boolean>;
  /** The registered workload to start, or null when none matches. */
  find: () => Promise<{ id: string; label: string } | null>;
  start: (id: string) => Promise<{ started: boolean; reason?: string }>;
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const inflight = new Map<string, Promise<EnsureResult>>();

export function ensureLocalService(key: string, deps: EnsureDeps): Promise<EnsureResult> {
  const running = inflight.get(key);
  if (running) return running; // two requests at once start it once
  const p = run(deps).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function run(deps: EnsureDeps): Promise<EnsureResult> {
  const safe = async () => { try { return await deps.healthy(); } catch { return false; } };
  if (await safe()) return { ok: true, started: false };
  const w = await deps.find().catch(() => null);
  if (!w) return { ok: false, step: 'not_registered', detail: 'no registered service with a start command matches' };
  const s = await deps.start(w.id).catch((e: unknown) => ({ started: false, reason: e instanceof Error ? e.message : String(e) }));
  if (!s.started && !/already/i.test(s.reason ?? '')) return { ok: false, step: 'start_failed', detail: `${w.label}: ${s.reason ?? 'did not start'}`.slice(0, 300) };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const until = now() + (deps.timeoutMs ?? 180_000);
  while (now() < until) {
    await sleep(deps.pollMs ?? 2_000);
    if (await safe()) return { ok: true, started: true };
  }
  return { ok: false, step: 'not_ready_in_time', detail: `${w.label} was started but was not ready after ${Math.round((deps.timeoutMs ?? 180_000) / 1000)} s` };
}

/** The sentence the owner sees when the service could not be made ready. */
export function ensureFailureText(service: string, r: Extract<EnsureResult, { ok: false }>): string {
  if (r.step === 'not_registered') return `${service} is not running, and it is not registered with a start command, so Pandesh cannot start it. Add it once in Settings → Software & Services (folder + start command); after that Pandesh starts it when needed.`;
  if (r.step === 'start_failed') return `${service} is not running and starting it failed (${r.detail}). Nothing was generated.`;
  return `${r.detail}. Nothing was generated.`;
}
