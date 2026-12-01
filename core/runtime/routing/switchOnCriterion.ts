/**
 * The switch-on criterion for measured routing (owner decision D2, 2026-12-01): `PANDESH_MEASURED_ROUTING=on`, and with
 * it the "Auto (measured)" picker default, only when, on the 30 qualification prompts, the model the measured policy
 * would choose does not do worse than the model the static chain chooses.
 *
 * Pure and offline. Input: the qualification rows (`results.jsonl`, one per pinned-model turn), the prompt set, and the
 * capability table updated with that run's class records. For each prompt, both policies pick a model under a stated GPU
 * scenario, and the pick is scored with what that model measurably did on that prompt.
 *
 * Gate (scenario "gpu_free", the state the static chain assumes; every check must hold):
 *   1. overall success (mean per-prompt success rate of the chosen model): measured ≥ static;
 *   2. per task class: measured ≥ static (no class gets worse);
 *   3. tool-selection accuracy: measured ≥ static;
 *   4. latency: median turn time of the measured picks ≤ 1.10 × the static picks;
 *   5. no prompt where the measured pick has a `poor` record for its class;
 *   6. completeness: every prompt has ≥ 2 rows for every model the policies chose (no verdict from gaps).
 * Other scenarios (ComfyUI resident, small model resident) are reported, not gated: the static chain ignores the GPU
 * there, so its numbers would come from a different load state.
 */
import { estimateTaskProfile, type TaskProfile } from './taskProfile';
import { selectMeasured, type RoutingSnapshot } from './measuredRouting';
import { APPROVED_LOCAL_MODELS } from '../../shared/approvedModels';
import type { ModelCapabilityEntry, TaskClass } from '../../shared/modelCapabilities';
import { assessQualification } from '../../domain/empiricalRouting';
import { isMemorySaveIntent } from '../piAgentEngine';

export interface QualRow { model: string; id: string; class: string; success: boolean; toolSelectionOk: boolean; totalMs?: number | null; error?: string }
export interface QualPrompt { id: string; class: string; complexity: string; text: string }
export interface Scenario { name: string; gated: boolean; snapshot?: RoutingSnapshot; /** Installed approved models in this scenario; defaults to the run's. */ installed?: readonly string[] }

export interface PolicyScore { success: number; toolSelection: number; medianMs: number | null; perClass: Record<string, number> }
export interface ScenarioResult {
  scenario: string;
  gated: boolean;
  static: PolicyScore;
  measured: PolicyScore;
  picks: Array<{ id: string; static: string; measured: string | null }>;
  failures: string[];
  pass: boolean;
}

/** A missing timing is no timing: never Number(null) = 0 ms. */
const median = (xs: ReadonlyArray<number | null | undefined>) => {
  const s = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function defaultScenarios(models: readonly string[] = APPROVED_LOCAL_MODELS): Scenario[] {
  const [primary, retained, small] = models;
  return [
    { name: 'gpu_free', gated: true },
    { name: 'comfyui_resident', gated: false, snapshot: { fit: new Map([[primary, { verdict: 'refuse' }], [retained, { verdict: 'refuse' }], [small, { verdict: 'fits' }]]), elapsedMs: 0 } },
    { name: 'small_model_resident', gated: false, snapshot: { fit: new Map([[primary, { verdict: 'fits_after_evicting_idle' }], [retained, { verdict: 'fits_after_evicting_idle' }], [small, { verdict: 'fits' }]]), resident: new Set([small]), elapsedMs: 0 } },
    // The primary not installed (or removed): complex work must go to the retained model, not the small one.
    { name: 'primary_missing', gated: false, installed: [retained, small] },
  ];
}

export function evaluateSwitchOn(input: {
  rows: readonly QualRow[];
  prompts: readonly QualPrompt[];
  table: readonly ModelCapabilityEntry[];
  installed?: readonly string[];
  scenarios?: readonly Scenario[];
  sandbox?: string;
}): { pass: boolean; scenarios: ScenarioResult[] } {
  const runInstalled = input.installed ?? APPROVED_LOCAL_MODELS;
  // A row whose turn errored is a failed turn, never dropped (dropping it would make a crashing model look better).
  const rowsFor = (model: string, id: string) => input.rows.filter((r) => r.model === model && r.id === id);
  const scorePick = (model: string | null, id: string) => {
    const rs = model ? rowsFor(model, id) : [];
    return {
      n: rs.length,
      success: rs.length ? rs.filter((r) => r.success && !r.error).length / rs.length : 0,
      toolSelection: rs.length ? rs.filter((r) => r.toolSelectionOk && !r.error).length / rs.length : 0,
      ms: median(rs.map((r) => r.totalMs)),
    };
  };
  const results = (input.scenarios ?? defaultScenarios()).map((sc): ScenarioResult => {
    const picks: ScenarioResult['picks'] = [];
    const failures: string[] = [];
    const installed = sc.installed ?? runInstalled;
    const staticModel = APPROVED_LOCAL_MODELS.find((m) => installed.includes(m)) ?? null;
    const acc = { static: [] as Array<ReturnType<typeof scorePick> & { cls: string }>, measured: [] as Array<ReturnType<typeof scorePick> & { cls: string }> };
    for (const p of input.prompts) {
      const text = p.text.replace(/\{SANDBOX\}/g, input.sandbox ?? 'D:\\PandeshP0Dev\\routing-qual\\run\\sandbox');
      // Profiled exactly as /v1/submit profiles a request (routes.ts: hasWorkspace defaults to true; isMemorySaveIntent).
      const profile: TaskProfile = estimateTaskProfile({ text, mode: 'baat_kar', hasWorkspace: true, memorySave: isMemorySaveIntent(text) });
      const choice = selectMeasured({ profile, installed, table: input.table, ...(sc.snapshot ? { snapshot: sc.snapshot } : {}) });
      picks.push({ id: p.id, static: staticModel ?? 'none', measured: choice.model });
      const s = scorePick(staticModel, p.id);
      const m = scorePick(choice.model, p.id);
      acc.static.push({ ...s, cls: p.class });
      acc.measured.push({ ...m, cls: p.class });
      if (sc.gated) {
        if (s.n < 2 || (choice.model && m.n < 2)) failures.push(`${p.id}: fewer than 2 qualification rows for the chosen model`);
        if ((s.n > 0 && s.ms === null) || (choice.model && m.n > 0 && m.ms === null)) failures.push(`${p.id}: no turn timing recorded for the chosen model`);
        const entry = input.table.find((e) => e.model === choice.model);
        const rec = entry?.classes[p.class as TaskClass];
        if (rec && assessQualification(rec).tier === 'poor') failures.push(`${p.id}: measured pick ${choice.model} has a poor ${p.class} record`);
      }
    }
    const score = (xs: typeof acc.static): PolicyScore => {
      const perClass: Record<string, number> = {};
      for (const cls of new Set(xs.map((x) => x.cls))) perClass[cls] = mean(xs.filter((x) => x.cls === cls).map((x) => x.success));
      return { success: mean(xs.map((x) => x.success)), toolSelection: mean(xs.map((x) => x.toolSelection)), medianMs: median(xs.map((x) => x.ms)), perClass };
    };
    const st = score(acc.static);
    const me = score(acc.measured);
    if (sc.gated) {
      const eps = 1e-9;
      if (me.success + eps < st.success) failures.push(`overall success: measured ${pct(me.success)} < static ${pct(st.success)}`);
      for (const [cls, v] of Object.entries(st.perClass)) if ((me.perClass[cls] ?? 0) + eps < v) failures.push(`${cls}: measured ${pct(me.perClass[cls] ?? 0)} < static ${pct(v)}`);
      if (me.toolSelection + eps < st.toolSelection) failures.push(`tool selection: measured ${pct(me.toolSelection)} < static ${pct(st.toolSelection)}`);
      if (st.medianMs !== null && me.medianMs !== null && me.medianMs > st.medianMs * 1.1) failures.push(`median turn time: measured ${me.medianMs} ms > 1.10 × static ${st.medianMs} ms`);
    }
    return { scenario: sc.name, gated: sc.gated, static: st, measured: me, picks, failures, pass: !sc.gated || failures.length === 0 };
  });
  return { pass: results.every((r) => r.pass), scenarios: results };
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

/** Markdown for the run folder: the decision and its numbers, no prompt text. */
export function switchOnReport(r: ReturnType<typeof evaluateSwitchOn>, runId: string): string {
  const L = [`# Measured routing switch-on check (${runId})`, '', `**Verdict: ${r.pass ? 'PASS: measured routing may be switched on (owner OK still required)' : 'NOT YET: stay in shadow'}**`, ''];
  for (const s of r.scenarios) {
    L.push(`## ${s.scenario}${s.gated ? ' (gated)' : ' (reported only)'}`, '');
    L.push('| Policy | Success | Tool selection | Median turn |', '|---|---|---|---|');
    L.push(`| static | ${pct(s.static.success)} | ${pct(s.static.toolSelection)} | ${s.static.medianMs ?? '–'} ms |`);
    L.push(`| measured | ${pct(s.measured.success)} | ${pct(s.measured.toolSelection)} | ${s.measured.medianMs ?? '–'} ms |`, '');
    L.push(`Per class (static → measured): ${Object.keys(s.static.perClass).map((c) => `${c} ${pct(s.static.perClass[c])} → ${pct(s.measured.perClass[c] ?? 0)}`).join('; ')}`);
    const differ = s.picks.filter((p) => p.measured !== p.static);
    L.push(`Different picks: ${differ.length ? differ.map((p) => `${p.id}: ${p.measured ?? 'none'}`).join(', ') : 'none'}`);
    if (s.failures.length) L.push('', 'Failures:', ...s.failures.map((f) => `- ${f}`));
    L.push('');
  }
  return L.join('\n');
}

/** Merge a qualification run's class records (capability-table.json) into the table, run id as provenance. */
export function withQualification(table: readonly ModelCapabilityEntry[], run: Record<string, Record<string, ModelCapabilityEntry['classes'][TaskClass]>>): ModelCapabilityEntry[] {
  return table.map((e) => (run[e.model] ? { ...e, classes: { ...e.classes, ...run[e.model] } } : e));
}
