import { chooseEngineRoute, type EngineRoutingInput } from './engineRouting';
import type {
  ExecutionCapabilityRequirements,
  MeasuredRoutingEvidence,
  ModelSelectionEvidence,
  ResolvedMode,
} from '../shared/wireTypes';
import { AUTONOMOUS_MISSION_PROFILE } from '../runtime/missionLoop';
import { resolveContextWindowChain } from '../shared/contextBudget';
import type { InstalledModelsCatalog } from '../runtime/ollamaCatalog';
import { CoreError } from './errors';

import { APPROVED_LOCAL_MODELS } from '../shared/approvedModels';
import { MODEL_CAPABILITY_TABLE_VERSION } from '../shared/modelCapabilities';
import { estimateTaskProfile, type TaskProfile, type TaskProfileInput } from '../runtime/routing/taskProfile';
import { selectMeasured, type RoutingMode, type RoutingSnapshot } from '../runtime/routing/measuredRouting';

/** Build 242: what measured routing needs beyond the catalog. Absent → the static chain, exactly as before. */
export interface MeasuredRoutingInput {
  mode: RoutingMode;
  task: Omit<TaskProfileInput, 'mode' | 'profile'>;
  /** From buildRoutingSnapshot (the inference coordinator); undefined when none answered within its budget. */
  snapshot?: RoutingSnapshot;
}

// The approved chain lives in core/shared/approvedModels.ts (one list for routing, reroute, escalation and the desktop).
export { AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL, APPROVED_LOCAL_MODELS, isApprovedLocalModel } from '../shared/approvedModels';

function routingKind(mode: ResolvedMode, profile?: string): 'chat' | 'question' | 'mutation' {
  if (mode === 'baat_kar') return 'chat';
  if (mode === 'karke_dikha' || profile === AUTONOMOUS_MISSION_PROFILE) return 'mutation';
  return 'question';
}

function chainFor(): string[] {
  return [...APPROVED_LOCAL_MODELS];
}

function requirementsFor(
  mode: ResolvedMode,
  profile?: string,
): ExecutionCapabilityRequirements {
  const kind = routingKind(mode, profile);
  if (kind === 'chat') {
    return {
      readOnlyExplanation: true,
      repositoryExploration: false,
      toolCalling: false,
      fileModification: false,
      codingComplexity: 'none',
      contextRequirement: 'small',
      vision: false,
      validationAndRepair: false,
    };
  }
  if (kind === 'mutation') {
    return {
      readOnlyExplanation: false,
      repositoryExploration: true,
      toolCalling: true,
      fileModification: true,
      codingComplexity: 'medium',
      contextRequirement: 'large',
      vision: false,
      validationAndRepair: true,
    };
  }
  return {
    readOnlyExplanation: true,
    repositoryExploration: true,
    toolCalling: true,
    fileModification: false,
    codingComplexity: 'low',
    contextRequirement: 'medium',
    vision: false,
    validationAndRepair: false,
  };
}

/** Every model Auto routing may select or escalate to, for window introspection. */
export function autoRoutingCandidateModels(): string[] {
  return chainFor();
}

export interface RouteModelOptions {
  /** The user's explicit context window; never raised above what the provider reported. */
  contextWindowOverrideTokens?: number;
  /** Build 242 measured routing; omitted or mode 'off' keeps the static chain. */
  measured?: MeasuredRoutingInput;
  /** Test seam: the measured selector (defaults to selectMeasured). */
  select?: typeof selectMeasured;
  /** Build 252: models on the other local engines (refs listed and resident now). Omitted: Ollama only, as before. */
  engines?: EngineRoutingInput;
  /** Test seam: the capability table the engine choice reads. */
  engineTable?: Parameters<typeof chooseEngineRoute>[0]['table'];
  /** Build 262: Ollama models loaded right now (/api/ps). Omitted: residency unknown, nothing changes. */
  residentModels?: ReadonlySet<string>;
}

/** Pure, deterministic request-kind routing over a Core-observed catalog. */
export function routeModel(
  resolvedMode: ResolvedMode,
  profile: string | undefined,
  catalog: InstalledModelsCatalog,
  options: RouteModelOptions = {},
): ModelSelectionEvidence {
  const kind = routingKind(resolvedMode, profile);
  const installed = new Set(catalog.models);
  // D9: an unreachable catalog never "selects" a model it cannot see installed.
  if (!catalog.reachable) {
    throw new CoreError(
      'invalid_request',
      'Ollama is not reachable, so Auto cannot choose an installed model. Start Ollama, then send again.',
    );
  }
  const chain = chainFor();
  const staticModel = chain.find((model) => installed.has(model));

  // C1: with no approved model installed, report the limitation; never pick an arbitrary installed model.
  if (!staticModel) {
    throw new CoreError(
      'invalid_request',
      `none of the approved models is installed, so Auto cannot answer this '${kind}' request; approved: ${chain.join(', ')}. Install one of them, or pick a model by hand.`,
    );
  }

  // Build 242: measured routing. 'shadow' records what it would choose; 'on' uses it. When it finds no model that can run
  // now (everything refused/excluded), the static choice stands and Build 241's admission reports the GPU state.
  let measuredRouting: MeasuredRoutingEvidence | undefined;
  let taskProfile: TaskProfile | undefined;
  if (options.measured && options.measured.mode !== 'off') {
    // Runs inside the submit transaction: it fails soft. Any error leaves the static selection and records nothing, so
    // measured routing can never stop a message from being sent.
    try {
      const measuredProfile = estimateTaskProfile({ ...options.measured.task, mode: resolvedMode, ...(profile ? { profile } : {}) });
      const choice = (options.select ?? selectMeasured)({ profile: measuredProfile, installed: catalog.models, approved: chain, tableVersion: MODEL_CAPABILITY_TABLE_VERSION, ...(options.measured.snapshot ? { snapshot: options.measured.snapshot } : {}) });
      const applied = options.measured.mode === 'on' && choice.model !== null;
      measuredRouting = {
        mode: options.measured.mode,
        taskClass: measuredProfile.taskClass,
        complexity: measuredProfile.complexity,
        signals: measuredProfile.signals,
        measuredModel: choice.model,
        staticModel,
        applied,
        why: choice.why,
        ranked: choice.ranked,
        excluded: choice.excluded,
        ...(options.measured.snapshot ? { snapshotMs: options.measured.snapshot.elapsedMs } : {}),
        policy: choice.policy,
        tableVersion: MODEL_CAPABILITY_TABLE_VERSION,
      };
      taskProfile = measuredProfile;
    } catch {
      measuredRouting = undefined;
      taskProfile = undefined;
    }
  }
  let baselineModel = measuredRouting?.applied && measuredRouting.measuredModel ? measuredRouting.measuredModel : staticModel;
  // Build 262: small talk never pays a model swap. Seen 2026-12-04: "Hi" from the phone took 19.3 s, 18.1 s of it
  // loading Gemma because an earlier task had left Qwen 27B (also approved) on the GPU. For a simple chat message an
  // approved, installed model that is already loaded answers instead; anything else keeps the normal choice.
  let warmChatReason: string | null = null;
  if (options.residentModels && !options.residentModels.has(baselineModel)) {
    try {
      const p = taskProfile ?? (options.measured ? estimateTaskProfile({ ...options.measured.task, mode: resolvedMode, ...(profile ? { profile } : {}) }) : undefined);
      if (p && p.complexity === 'simple' && p.taskClass === 'chat' && !p.needsVision) {
        const warm = chain.find((m) => installed.has(m) && options.residentModels!.has(m));
        if (warm) {
          warmChatReason = `${warm} is already loaded; a simple chat message does not wait ${baselineModel === staticModel ? 'for' : 'to swap to'} ${baselineModel}`;
          baselineModel = warm;
        }
      }
    } catch {
      warmChatReason = null;
    }
  }
  // Build 252: a qualified model on another local engine, when it is loaded already or a long task is worth the load.
  // Fails soft like measured routing: any error keeps the Ollama choice.
  let engineChoice: ReturnType<typeof chooseEngineRoute> = null;
  if (options.engines && options.measured && options.engines.available.length) {
    try {
      const p = taskProfile ?? estimateTaskProfile({ ...options.measured.task, mode: resolvedMode, ...(profile ? { profile } : {}) });
      engineChoice = chooseEngineRoute({ taskClass: p.taskClass, needsVision: p.needsVision, baseline: baselineModel, engines: options.engines, ...(options.engineTable ? { table: options.engineTable } : {}) });
    } catch {
      engineChoice = null;
    }
  }
  const selectedModel = engineChoice ? engineChoice.model : baselineModel;

  const candidates = chain.map((model, index) => {
    const available = catalog.reachable && installed.has(model);
    const contextWindowTokens = catalog.contextWindows?.[model];
    const reasoningTokens = catalog.reasoningTokens?.[model];
    return {
      provider: 'ollama',
      model,
      available,
      capable: true,
      costRank: index + 1,
      rejectionReasons: available
        ? []
        : [catalog.reachable ? 'model is not installed' : 'Ollama catalog is unreachable'],
      ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    };
  });
  // An engine pick recovers on the Ollama chain from its start; otherwise after the selected model, as before.
  const selectedIndex = engineChoice ? -1 : chain.indexOf(selectedModel);
  // Measured and applied: the recovery order is the measured ranking after the selected model (still approved-only).
  const escalationCandidates = measuredRouting?.applied
    ? measuredRouting.ranked.filter((r) => r.model !== selectedModel)
      .map((r) => ({ provider: 'ollama', model: r.model, reason: `Measured recovery model for ${measuredRouting!.taskClass} (rank ${r.rank})` }))
    : warmChatReason
      ? chain.filter((model) => model !== selectedModel && installed.has(model))
        .map((model) => ({ provider: 'ollama', model, reason: `Available recovery model for ${kind}` }))
    : catalog.reachable
      ? chain.slice(selectedIndex + 1)
        .filter((model) => installed.has(model))
        .map((model) => ({ provider: 'ollama', model, reason: `Available recovery model for ${kind}` }))
      : [];

  // Frozen with the selection, with its provenance. When nothing resolved it,
  // the fields are omitted and Core records its conservative assumption.
  const window = resolveContextWindowChain({
    explicit: options.contextWindowOverrideTokens,
    provider: catalog.contextWindows?.[selectedModel],
    reasoningTokens: catalog.reasoningTokens?.[selectedModel],
  });
  const windowEvidence = window.source === 'assumed_default'
    ? {}
    : { contextWindowTokens: window.contextTokens, contextWindowSource: window.source };
  // A reasoning model's thinking is charged against the same window as the
  // answer, so the reserve is frozen with the selection too: every turn of
  // this attempt budgets the same way, and a restart rebuilds the same
  // budget.
  const reasoningEvidence = window.reasoningTokens === undefined
    ? {}
    : { reasoningTokens: window.reasoningTokens };

  const required = requirementsFor(resolvedMode, profile);
  return {
    requiredCapabilities: measuredRouting?.applied && taskProfile?.needsVision ? { ...required, vision: true } : required,
    selectedProvider: 'ollama',
    selectedModel,
    selectionReason: engineChoice
      ? `Cross-engine routing: ${engineChoice.why}.`
      : warmChatReason
      ? `Warm small talk: ${warmChatReason}.`
      : measuredRouting?.applied
      ? `Measured routing: ${measuredRouting.why}.`
      : `Core selected the first installed model in the preference chain.`,
    suitabilitySummary: engineChoice ? `Using local ${selectedModel} (another engine) for this request.` : `Using local ${selectedModel} for ${measuredRouting?.applied ? `a ${measuredRouting.complexity} ${measuredRouting.taskClass} request` : kind}.`,
    userOverrode: false,
    candidates,
    escalationCandidates,
    routingPolicy: 'local-only',
    ...windowEvidence,
    ...reasoningEvidence,
    ...(measuredRouting ? { measuredRouting } : {}),
  };
}
