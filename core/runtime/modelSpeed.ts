/**
 * Build 259: "what is my tokens/s?" answered from Pandesh's own measurements.
 *
 * Every model call is recorded as a `model_call` runtime event (Ollama: promptTokens, outputTokens, generationMs,
 * firstTokenMs, loadMs; other engines and cloud: outputTokens and totalMs). This reads them back, per model, as medians
 * over a recent window. Read-only; model names and numbers only, never prompts or replies.
 */
import type { CoreDatabase } from '../db/connection';

export interface ModelSpeed {
  model: string;
  engine: string;
  calls: number;
  /** Generation speed (output tokens / generation time), median; null when the engine does not report it. */
  tokensPerSecond: number | null;
  /** Output tokens / whole call time (includes reading the prompt), median; for engines without a generation time. */
  overallTokensPerSecond: number | null;
  firstWordSeconds: number | null;
  /** Median load time of the calls that had to load the model first (null when it was always already loaded). */
  loadSeconds: number | null;
  lastUsed: string;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const round = (x: number | null, d = 1) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function measuredModelSpeeds(db: CoreDatabase, opts: { days?: number; nowMs?: number; limit?: number } = {}): ModelSpeed[] {
  const since = new Date((opts.nowMs ?? Date.now()) - (opts.days ?? 14) * 86_400_000).toISOString();
  let rows: Array<{ createdAt: string; metadata: string }> = [];
  try {
    rows = db.all("SELECT createdAt, metadata FROM runtime_events WHERE eventType = 'model_call' AND createdAt >= ? ORDER BY sequence DESC LIMIT ?", [since, opts.limit ?? 5000]);
  } catch { return []; }
  // No prompt-reading speed: Ollama's prompt cache skips most of the prompt, so tokens/promptMs reads as a fake 50,000 tok/s.
  const by = new Map<string, { model: string; engine: string; calls: number; gen: number[]; overall: number[]; first: number[]; load: number[]; last: string }>();
  for (const r of rows) {
    let m: Record<string, unknown>;
    try { m = JSON.parse(r.metadata) as Record<string, unknown>; } catch { continue; }
    const model = typeof m.model === 'string' ? m.model : null;
    if (!model) continue;
    const engine = String(m.engine ?? m.provider ?? 'ollama');
    const key = `${engine} ${model}`;
    const e = by.get(key) ?? { model, engine, calls: 0, gen: [], overall: [], first: [], load: [], last: r.createdAt };
    e.calls += 1;
    const out = num(m.outputTokens); const gen = num(m.generationMs); const total = num(m.totalMs);
    const first = num(m.firstTokenMs); const load = num(m.loadMs);
    // Very short answers (a tool call) make the rate noisy; count calls with a real answer.
    if (out !== null && out >= 20 && gen && gen > 0) e.gen.push(out / (gen / 1000));
    if (out !== null && out >= 20 && total && total > 0) e.overall.push(out / (total / 1000));
    if (first !== null && first > 0) e.first.push(first / 1000);
    if (load !== null && load > 500) e.load.push(load / 1000);
    by.set(key, e);
  }
  return [...by.values()]
    .map((e) => ({
      model: e.model, engine: e.engine, calls: e.calls,
      tokensPerSecond: round(median(e.gen)), overallTokensPerSecond: round(median(e.overall)),
      firstWordSeconds: round(median(e.first)), loadSeconds: round(median(e.load)), lastUsed: e.last,
    }))
    .sort((a, b) => b.calls - a.calls);
}

/** The block get_system_info returns: the current model first, then the others, with how to read the numbers. */
export function modelSpeedReport(db: CoreDatabase, currentModel: string | null): Record<string, unknown> {
  const all = measuredModelSpeeds(db);
  const current = currentModel ? all.find((s) => s.model === currentModel) ?? null : null;
  return {
    window: 'last 14 days of Pandesh\'s own model calls on this PC (medians)',
    currentModel: currentModel ?? null,
    current: current ?? (currentModel ? 'no measured calls for this model yet' : null),
    models: all.slice(0, 12),
    howToRead: 'tokensPerSecond = writing speed once the answer starts; overallTokensPerSecond = answer tokens over the whole call (includes reading the prompt); firstWordSeconds = wait before the first word; loadSeconds = extra wait when the model was not loaded yet. Quote these numbers; they are measured, not estimated.',
  };
}
