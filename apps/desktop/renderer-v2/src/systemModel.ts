/**
 * Build 249: Home's System panel, as plain functions over Core's GET /v1/dashboard (core/runtime/dashboard.ts).
 * Every number shown comes from that read; a value Core could not read is shown as unknown, never guessed.
 */
export interface DashboardData {
  at: string;
  engines: Array<{ id: string; label: string; kind: string; reachable: boolean; modelCount: number; loaded: string[]; residency?: 'known' | 'unknown' }>;
  engineProblems: string[];
  gpu: { name: string | null; totalMiB: number | null; freeMiB: number | null; leaseMode: string | null; statusReason: string | null };
  auto: { selectable: boolean; reason?: string };
  recent: Array<{ attemptId: string; at: string; model: string | null; engine: string | null; status: string; outcome: string | null; durationMs: number | null; stepCeiling: boolean }>;
  last24h: { turns: number; byOutcome: Record<string, number>; failed: number; stepCeilingHits: number; topFailures: Array<{ cause: string; count: number }> };
  pendingApprovals: number;
}

export type Tone = 'ok' | 'warn' | 'quiet';
export interface SystemChip { key: string; text: string; tone: Tone; title?: string }

const gb = (mib: number) => `${(mib / 1024).toFixed(1)} GB`;

/** The one line of chips: engines, GPU, Auto, the last 24 hours. */
export function systemChips(d: DashboardData): SystemChip[] {
  const chips: SystemChip[] = [];
  for (const e of d.engines) {
    // Build 249 (review): an engine with no residency report says "loaded: unknown", never "nothing loaded".
    const unknown = e.residency === 'unknown';
    const loadedText = unknown ? ', loaded: unknown' : e.loaded.length ? `, ${e.loaded.length} loaded` : '';
    const detail = e.reachable ? `${e.modelCount} model${e.modelCount === 1 ? '' : 's'}${loadedText}` : 'not running';
    const title = unknown ? 'This engine does not report which models are in memory' : e.loaded.length ? `Loaded now: ${e.loaded.join(', ')}` : undefined;
    chips.push({ key: `engine:${e.id}`, text: `${e.label}: ${detail}`, tone: e.reachable ? 'ok' : (e.id === 'ollama' ? 'warn' : 'quiet'), ...(title ? { title } : {}) });
  }
  if (d.gpu.freeMiB !== null && d.gpu.totalMiB !== null) chips.push({ key: 'gpu', text: `GPU: ${gb(d.gpu.freeMiB)} free of ${gb(d.gpu.totalMiB)}`, tone: d.gpu.freeMiB < 2048 ? 'warn' : 'ok', ...(d.gpu.name ? { title: d.gpu.name } : {}) });
  else if (d.gpu.totalMiB !== null) chips.push({ key: 'gpu', text: `GPU: ${gb(d.gpu.totalMiB)} (free memory not read)`, tone: 'quiet', ...(d.gpu.name ? { title: d.gpu.name } : {}) });
  else chips.push({ key: 'gpu', text: 'GPU: not read', tone: 'quiet', ...(d.gpu.statusReason ? { title: d.gpu.statusReason } : {}) });
  if (!d.auto.selectable) chips.push({ key: 'auto', text: 'Auto is unavailable', tone: 'warn', ...(d.auto.reason ? { title: d.auto.reason } : {}) });
  const t = d.last24h;
  const done = (t.byOutcome.satisfied ?? 0) + (t.byOutcome.answered ?? 0);
  chips.push({ key: 'day', text: t.turns ? `Last 24 h: ${t.turns} turn${t.turns === 1 ? '' : 's'}, ${done} done, ${t.failed} failed` : 'Last 24 h: no turns', tone: t.failed > 0 ? 'warn' : 'quiet', title: outcomeBreakdown(t.byOutcome) });
  if (t.stepCeilingHits > 0) chips.push({ key: 'ceiling', text: `${t.stepCeilingHits} hit the step limit`, tone: 'warn', title: 'Turns stopped at 30 model steps or 80 tool calls before finishing' });
  return chips;
}

const OUTCOME_WORDS: Record<string, string> = { satisfied: 'done (verified)', answered: 'answered', partial: 'partly done', blocked: 'blocked', failed: 'failed', in_progress: 'in progress' };

export function outcomeBreakdown(byOutcome: Record<string, number>): string {
  const parts = Object.entries(byOutcome).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${OUTCOME_WORDS[k] ?? k}`);
  return parts.length ? parts.join(', ') : 'No recorded outcomes';
}

/** What a turn ended as: the task outcome when Core recorded one, else the attempt's status. */
export function turnResult(r: DashboardData['recent'][number]): string {
  const base = r.outcome ? OUTCOME_WORDS[r.outcome] ?? r.outcome : r.status;
  return r.stepCeiling ? `${base} (step limit)` : base;
}

export function durationText(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** The engine as a person reads it: the local engine's name, or the cloud provider. */
export function engineText(engine: string | null, engines: DashboardData['engines']): string {
  if (!engine) return '—';
  if (engine.startsWith('cloud:')) return `cloud (${engine.slice(6)})`;
  return engines.find((e) => e.id === engine)?.label ?? engine;
}

/** A model reference without its engine prefix (the engine has its own column). */
export function modelText(model: string | null): string {
  if (!model) return '—';
  const i = model.indexOf('#');
  return i > 0 ? model.slice(i + 1) : model;
}
