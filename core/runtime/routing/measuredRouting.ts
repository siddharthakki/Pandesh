/**
 * Measured, capability-based selection of the first model for an Auto turn (Build 242).
 *
 * Pure. Inputs: the task profile (taskProfile.ts), the approved models that are installed, the measured capability table
 * (modelCapabilities.ts) and, when Build 241's coordinator answered in time, a fit snapshot (what fits beside the other
 * GPU users right now, and what is resident). Output: the chosen model with a ranked, explained candidate list.
 *
 * Rules, in order:
 *   1. Candidates are the owner-approved local models that are installed (C1). Never an unapproved model, never cloud.
 *   2. Hard limits exclude: a missing capability (vision/tools), a context the model cannot hold on this GPU, a fit
 *      verdict of `refuse` (it cannot fit beside the applications Pandesh does not manage), and a measured `poor` record
 *      for this task class (only while another candidate remains: evidence never leaves the turn with no model).
 *   3. The rest is ordered by the existing M50 ladder (empiricalRouting.rankCandidates): task fit, qualification tier,
 *      residency, latency, configured default, smaller size. Candidates that would have to WAIT for the GPU come after
 *      every candidate that can run now.
 *   Task fit: for simple and standard tasks every qualified model is `comfortable`, so cost decides (residency first: a
 *   swap costs 10-23 s of loading, 84 s for the 27B in production). For complex tasks only meaningful `strong` evidence,
 *   or the model's declared prior, makes it `comfortable`.
 *
 * Explicit operator selection never reaches this function (submission.ts routes only when nothing was selected).
 */
import { APPROVED_LOCAL_MODELS, approvedRank } from '../../shared/approvedModels';
import { MODEL_CAPABILITIES, capabilityOf, typicalCallMs, type ModelCapabilityEntry } from '../../shared/modelCapabilities';
import { assessQualification, rankCandidates, type LadderCandidate, type LadderRung, type TaskFit } from '../../domain/empiricalRouting';
import type { TaskProfile } from './taskProfile';
import type { MeasuredRoutingMode } from '../../shared/wireTypes';

export const MEASURED_ROUTING_POLICY = 'measured-v1' as const;

export type RoutingMode = MeasuredRoutingMode;
/** `off`: the static chain only. `shadow`: the static chain decides, the measured choice is recorded next to it. `on`: measured decides. */
export function resolveRoutingMode(raw: string | undefined = process.env.PANDESH_MEASURED_ROUTING): RoutingMode {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'on' || v === 'off' ? v : 'shadow';
}

export type FitVerdict = 'fits' | 'fits_after_evicting_idle' | 'wait' | 'refuse' | 'unknown';
export interface FitView { verdict: FitVerdict; needMiB?: number; reason?: string }

/** What the coordinator (Build 241) said about the GPU when the request arrived. Absent: fit unknown, rungs skipped. */
export interface RoutingSnapshot {
  fit?: ReadonlyMap<string, FitView>;
  resident?: ReadonlySet<string>;
  /** How long the coordinator took to answer. */
  elapsedMs: number;
}

export interface RankedModel {
  model: string;
  rank: number;
  behindBecauseOf: LadderRung | 'gpu_wait' | null;
  taskFit: TaskFit;
  tier: string;
  evidence: string;
  fit: FitVerdict;
  resident?: boolean;
  typicalCallMs?: number;
}

export interface MeasuredChoice {
  policy: typeof MEASURED_ROUTING_POLICY;
  tableVersion?: string;
  model: string | null;
  ranked: RankedModel[];
  excluded: Array<{ model: string; reason: string }>;
  why: string;
}

export interface SelectMeasuredInput {
  profile: TaskProfile;
  installed: readonly string[];
  approved?: readonly string[];
  table?: readonly ModelCapabilityEntry[];
  tableVersion?: string;
  snapshot?: RoutingSnapshot;
}

interface Working extends LadderCandidate { entry?: ModelCapabilityEntry; tierLabel: string; evidence: string; fit: FitVerdict }

export function selectMeasured(input: SelectMeasuredInput): MeasuredChoice {
  const approved = input.approved ?? APPROVED_LOCAL_MODELS;
  const table = input.table ?? MODEL_CAPABILITIES;
  const { profile } = input;
  const installed = new Set(input.installed);
  const excluded: MeasuredChoice['excluded'] = [];
  const pool: Working[] = [];

  for (const model of [...approved].sort((a, b) => approvedRank(a, approved) - approvedRank(b, approved))) {
    if (!installed.has(model)) { excluded.push({ model, reason: 'not installed' }); continue; }
    const entry = capabilityOf(model, table);
    if (entry && profile.needsVision && !entry.vision) { excluded.push({ model, reason: 'cannot see images' }); continue; }
    if (entry && profile.needsTools && !entry.tools) { excluded.push({ model, reason: 'cannot call tools' }); continue; }
    if (entry && profile.contextTokens > entry.maxContextTokens * 0.5) {
      // The request itself may use at most half the window: the system prompt and ~35 tool schemas need the rest.
      excluded.push({ model, reason: `request needs ~${profile.contextTokens} tokens; ${Math.round(entry.maxContextTokens / 1024)}K is the most that fits this GPU` });
      continue;
    }
    const fit = input.snapshot?.fit?.get(model)?.verdict ?? 'unknown';
    if (fit === 'refuse') {
      excluded.push({ model, reason: `does not fit beside the other GPU users${input.snapshot?.fit?.get(model)?.reason ? `: ${input.snapshot.fit.get(model)!.reason}` : ''}` });
      continue;
    }
    // Class evidence counts once it meets the M50 policy; an anecdote below it neither helps nor hurts, so the general
    // (mixed-class) record decides the tier until the class is measured.
    const classRecord = entry?.classes[profile.taskClass];
    const classAssessed = assessQualification(classRecord);
    const classEvidence = classAssessed.meaningful ? classRecord : undefined;
    const assessed = classEvidence ? classAssessed : assessQualification(entry?.general);
    const source = classEvidence ? profile.taskClass
      : `${entry?.general ? 'general' : 'none'}${classRecord ? ` (${profile.taskClass} anecdote ${classRecord.passCount}/${classRecord.sampleCount})` : ''}`;
    const taskFit: TaskFit = assessed.tier === 'poor' ? 'below'
      : profile.complexity !== 'complex' ? 'comfortable'
        : classEvidence && assessed.meaningful && assessed.tier === 'strong' ? 'comfortable'
          : entry?.complexPrior.fit ?? 'adequate';
    pool.push({
      provider: 'ollama', model, entry, fit,
      taskFit,
      // General (mixed-class) evidence fills the tier only when the class has none; it can never vouch for "strong" on a complex task by itself.
      qualificationTier: assessed.tier,
      tierLabel: assessed.tier,
      evidence: `${source}: ${assessed.summary}`,
      resident: input.snapshot?.resident ? input.snapshot.resident.has(model) : undefined,
      latencyMs: typicalCallMs(entry),
      configuredDefault: model === approved[0],
      parameterBillions: entry?.paramsB,
    });
  }

  // A measured poor record excludes the model while a better-evidenced one remains.
  const notPoor = pool.filter((c) => c.qualificationTier !== 'poor');
  if (notPoor.length > 0 && notPoor.length < pool.length) {
    for (const c of pool) if (c.qualificationTier === 'poor') excluded.push({ model: c.model, reason: `poor record for ${profile.taskClass} (${c.evidence})` });
  }
  const usable = notPoor.length > 0 ? notPoor : pool;
  const now = usable.filter((c) => c.fit !== 'wait');
  const waiting = usable.filter((c) => c.fit === 'wait');
  const ranked: RankedModel[] = [];
  const push = (group: Working[], offset: number, firstBehind: RankedModel['behindBecauseOf']) => {
    rankCandidates(group).forEach((r, i) => ranked.push({
      model: r.candidate.model,
      rank: offset + r.rank,
      behindBecauseOf: i === 0 ? firstBehind : r.behindBecauseOf,
      taskFit: r.candidate.taskFit,
      tier: r.candidate.tierLabel,
      evidence: r.candidate.evidence,
      fit: r.candidate.fit,
      ...(r.candidate.resident !== undefined ? { resident: r.candidate.resident } : {}),
      ...(r.candidate.latencyMs !== undefined ? { typicalCallMs: r.candidate.latencyMs } : {}),
    }));
  };
  push(now, 0, null);
  push(waiting, now.length, now.length > 0 ? 'gpu_wait' : null);

  const top = ranked[0];
  const why = !top
    ? `no approved model can take this ${profile.taskClass} request now (${excluded.map((e) => `${e.model}: ${e.reason}`).join('; ') || 'none installed'})`
    : `${top.model} for a ${profile.complexity} ${profile.taskClass} request: ${describeTop(top, ranked[1])}`;
  return { policy: MEASURED_ROUTING_POLICY, ...(input.tableVersion ? { tableVersion: input.tableVersion } : {}), model: top?.model ?? null, ranked, excluded, why };
}

function describeTop(top: RankedModel, next: RankedModel | undefined): string {
  const facts = [`task fit ${top.taskFit}`, top.evidence];
  if (top.resident) facts.push('already loaded');
  if (top.fit !== 'unknown') facts.push(`GPU: ${top.fit.replace(/_/g, ' ')}`);
  if (top.typicalCallMs) facts.push(`~${(top.typicalCallMs / 1000).toFixed(1)} s per call measured`);
  const versus = next ? `; ahead of ${next.model} on ${String(next.behindBecauseOf ?? 'identity').replace(/_/g, ' ')}` : '';
  return facts.join(', ') + versus;
}

/**
 * Escalation order for a turn that failed for a model-capability cause: the remaining candidates ranked for the same task
 * as if it were complex, so the model with the better record for this class comes first (not simply the next on the list).
 */
export function rankForEscalation(input: Omit<SelectMeasuredInput, 'profile'> & { profile: TaskProfile; usedModels: readonly string[] }): string[] {
  const remaining = input.installed.filter((m) => !input.usedModels.includes(m));
  const choice = selectMeasured({ ...input, installed: remaining, profile: { ...input.profile, complexity: 'complex' } });
  return choice.ranked.map((r) => r.model);
}
