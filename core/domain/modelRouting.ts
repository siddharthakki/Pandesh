import type {
  ExecutionCapabilityRequirements,
  ModelSelectionEvidence,
  ResolvedMode,
} from '../shared/wireTypes';
import { AUTONOMOUS_MISSION_PROFILE } from '../runtime/missionLoop';
import { resolveContextWindowChain } from '../shared/contextBudget';
import type { InstalledModelsCatalog } from '../runtime/ollamaCatalog';
import { CoreError } from './errors';

import { APPROVED_LOCAL_MODELS } from '../shared/approvedModels';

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
  const selectedModel = chain.find((model) => installed.has(model));

  // C1: with no approved model installed, report the limitation; never pick an arbitrary installed model.
  if (!selectedModel) {
    throw new CoreError(
      'invalid_request',
      `none of the approved models is installed, so Auto cannot answer this '${kind}' request; approved: ${chain.join(', ')}. Install one of them, or pick a model by hand.`,
    );
  }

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
  const selectedIndex = chain.indexOf(selectedModel);
  const escalationCandidates = catalog.reachable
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

  return {
    requiredCapabilities: requirementsFor(resolvedMode, profile),
    selectedProvider: 'ollama',
    selectedModel,
    selectionReason: catalog.reachable
      ? `Core selected the first installed model in the preference chain.`
      : `Ollama catalog was unreachable; Core retained the historic local fallback for ${kind}.`,
    suitabilitySummary: catalog.reachable
      ? `Using local ${selectedModel} for ${kind}.`
      : `Catalog unavailable; execution will verify whether local fallback ${selectedModel} is reachable.`,
    userOverrode: false,
    candidates,
    escalationCandidates,
    routingPolicy: 'local-only',
    ...windowEvidence,
    ...reasoningEvidence,
  };
}
