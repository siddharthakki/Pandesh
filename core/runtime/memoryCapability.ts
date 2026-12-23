/**
 * M39 — Core-owned governed memory capability adapter.
 *
 * Registered in the existing `GovernedCapabilityRegistry` beside the M38
 * workspace/research/GitHub adapters, so every memory tool call travels the
 * exact same path: model tool call -> ToolExecutor/RuntimeExecutor ->
 * `POST /v1/capabilities/dispatch` -> capability classification -> the
 * existing 'mutation' approval envelope -> the existing approval restoration
 * -> the existing `tool_invocations` evidence -> this adapter -> one Core
 * SQLite domain transaction (`core/domain/memory.ts`).
 *
 * There is deliberately NO `memory_approvals` table, no second approval-card
 * protocol, and no memory-owned runtime. Consequential memory operations
 * (`memory_remember`, `memory_forget`, `memory_resolve_contradiction`) are
 * classified 'consequential' and therefore inherit the existing capability
 * mutation approval as their explicit user-consent step; read-only ones
 * (`memory_recall`, `memory_impact`, `memory_export`) run without one.
 */
import { SOURCE_LABEL, factSourceClass } from '../domain/personalContext';
import type { CoreDatabase } from '../db/connection';
import type { ModelToolDefinition, ModelToolCall } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import type { CapabilityHealth, GovernedCapabilityAdapter } from './governedCapability';
import { CoreError } from '../domain/errors';
import {
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_RELATIONSHIP_TYPES,
  MAX_AFFECTED_ENTITIES,
  MAX_PREDICATE_CHARS,
  MAX_SUBJECT_CHARS,
  MAX_VALUE_CHARS,
  MEMORY_RESOLUTION_POLICIES,
  MEMORY_SCOPE_TYPES,
  MEMORY_SENSITIVITIES,
  MEMORY_TYPES,
  analyzeMemoryImpact,
  correctMemory,
  exportMemory,
  forgetMemory,
  recallMemories,
  redactMemoryArguments,
  rememberMemory,
  resolveMemoryContradiction,
} from '../domain/memory';
import { MEMORY_SCOPE_FILTER_ARG } from '../domain/memory';
import { resolveCorrectionTarget, setMemoryLearningPolicy } from '../domain/memoryLearning';
import { resolveForgetTarget } from './memoryForget';
import { getMemoryFact } from '../domain/memory';
import type { AffectedEntityInput } from '../domain/memory';

export const MEMORY_CAPABILITY_ID = 'memory';

export const MEMORY_CONSEQUENTIAL_TOOLS = ['memory_remember', 'memory_correct', 'memory_resolve_contradiction', 'memory_forget', 'memory_learning_policy'] as const;
export const MEMORY_READ_ONLY_TOOLS = ['memory_recall', 'memory_impact', 'memory_export'] as const;
export const MEMORY_TOOL_NAMES: readonly string[] = [...MEMORY_CONSEQUENTIAL_TOOLS, ...MEMORY_READ_ONLY_TOOLS];

/** Bounded, and comfortably under `tool_invocations`' durable evidence bound
 * so a memory result is stored complete rather than replaced by a truncation
 * marker. */
const MAX_OUTPUT_CHARS = 32_000;

function bound(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[truncated]` : text;
}

/**
 * Structured results are NEVER truncated mid-JSON: a half-serialized payload
 * is unparseable both for the model and for the product UI that renders the
 * evidence. An oversized result is replaced by a smaller, still-valid JSON
 * object that says so — the complete record always remains queryable from
 * Core's own tables.
 */
function ok(payload: unknown, resultCategory: string, normalizedArguments: Record<string, unknown>): ToolExecutionResult {
  const json = JSON.stringify(payload);
  const output = json.length <= MAX_OUTPUT_CHARS
    ? json
    : JSON.stringify({
      truncated: true,
      originalChars: json.length,
      resultCategory,
      note: 'The result exceeded the governed memory result bound; narrow the query (scope, subject, or memoryId) to retrieve it.',
    });
  return { status: 'succeeded', exitCode: 0, output, resultCategory, normalizedArguments };
}

function fail(message: string, resultCategory: string, normalizedArguments: Record<string, unknown>): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output: bound(message), resultCategory, normalizedArguments };
}

function asString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function parseAffectedEntities(raw: unknown): AffectedEntityInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new CoreError('invalid_request', 'affectedEntities must be an array');
  if (raw.length > MAX_AFFECTED_ENTITIES) {
    throw new CoreError('invalid_request', `affectedEntities must contain at most ${MAX_AFFECTED_ENTITIES} entries`);
  }
  return raw.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new CoreError('invalid_request', 'each affectedEntities entry must be an object');
    }
    const record = entry as Record<string, unknown>;
    return {
      type: asString(record.type) as AffectedEntityInput['type'],
      canonicalKey: asString(record.canonicalKey ?? record.key),
      label: record.label === undefined ? undefined : asString(record.label),
      relationship: record.relationship === undefined ? undefined : asString(record.relationship) as AffectedEntityInput['relationship'],
    };
  });
}

/**
 * The durable evidence source for a remembered fact. The model may name a
 * conversation/message explicitly, but the default — and the one the packaged
 * product uses — is Core resolving the correlated conversation's latest user
 * message itself. Core always re-reads the source row and computes the hash;
 * a caller-supplied hash is never accepted.
 */
function resolveSource(
  db: CoreDatabase,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
): { conversationId: string; messageId: string } {
  const conversationId = asString(args.sourceConversationId) || asString(ctx.correlationId);
  if (!conversationId) {
    throw new CoreError('invalid_request', 'memory_remember could not resolve a durable source conversation');
  }
  const messageId = asString(args.sourceMessageId);
  if (messageId) return { conversationId, messageId };
  const latest = db.get<{ id: string }>(
    "SELECT id FROM conversation_messages WHERE conversationId = ? AND role = 'user' ORDER BY seq DESC LIMIT 1",
    [conversationId],
  );
  if (!latest) {
    throw new CoreError('invalid_request', `no durable user message exists in conversation '${conversationId}' to evidence this memory`);
  }
  return { conversationId, messageId: latest.id };
}

const definitions: ModelToolDefinition[] = [
  {
    name: 'memory_remember',
    description:
      'Durably remember one explicitly authorized fact or decision, with source evidence, scope, and sensitivity. '
      + 'Consequential — the user must approve the exact proposed memory before anything is written. '
      + 'Never call this for ordinary conversation; only when the user has asked for something to be remembered. '
      + 'Store the user\'s own words: never add a date, time or detail they did not give ("Monday" stays "Monday").',
    parameters: {
      type: 'object',
      properties: {
        memoryType: { type: 'string', enum: [...MEMORY_TYPES], description: 'Kind of memory being written.' },
        scopeType: { type: 'string', enum: [...MEMORY_SCOPE_TYPES], description: 'What the memory is scoped to.' },
        scopeId: { type: 'string', maxLength: 200, description: 'Concrete owning scope, e.g. the project name.' },
        subject: { type: 'string', maxLength: MAX_SUBJECT_CHARS, description: 'What the fact is about.' },
        predicate: { type: 'string', maxLength: MAX_PREDICATE_CHARS, description: 'The property being asserted.' },
        value: { type: 'string', maxLength: MAX_VALUE_CHARS, description: 'The asserted value.' },
        sensitivity: { type: 'string', enum: [...MEMORY_SENSITIVITIES], description: 'Sensitivity classification.' },
        sourceConversationId: { type: 'string', maxLength: 100, description: 'Optional durable Core conversation id; Core resolves the correlated conversation when omitted.' },
        sourceMessageId: { type: 'string', maxLength: 100, description: 'Optional durable Core message id; Core resolves the latest user message when omitted.' },
        expiresAt: { type: 'string', maxLength: 40, description: 'Optional ISO-8601 expiry.' },
        affectedEntities: {
          type: 'array',
          maxItems: MAX_AFFECTED_ENTITIES,
          description: 'Repository files, GitHub issues, and product records this decision affects.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: [...KNOWLEDGE_ENTITY_TYPES] },
              canonicalKey: { type: 'string', maxLength: 300, description: 'Repository-relative path, owner/repository#number, or a Core project/product-request/story identity.' },
              label: { type: 'string', maxLength: 200 },
              relationship: { type: 'string', enum: [...KNOWLEDGE_RELATIONSHIP_TYPES] },
            },
            required: ['type', 'canonicalKey'],
          },
        },
      },
      // Only the fact itself is required: the adapter defaults the rest (user scope, internal sensitivity). A small model that has to fill
      // seven fields fails the schema check before the call ever runs, and then says it saved something.
      required: ['value'],
    },
  },
  {
    name: 'memory_recall',
    description: 'Retrieve durable remembered facts for a scope, with their evidence and any unresolved contradictions. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        scopeType: { type: 'string', enum: [...MEMORY_SCOPE_TYPES] },
        scopeId: { type: 'string', maxLength: 200 },
        subject: { type: 'string', maxLength: MAX_SUBJECT_CHARS },
        predicate: { type: 'string', maxLength: MAX_PREDICATE_CHARS },
        query: { type: 'string', maxLength: 200, description: 'Key words to look for in any remembered fact (e.g. "coffee", "database choice"). Prefer this over subject unless you know the exact subject.' },
        includeHistorical: { type: 'boolean', description: 'Include historical/expired facts as well as active ones.' },
      },
      required: [],
    },
  },
  {
    name: 'memory_resolve_contradiction',
    description: 'Resolve a detected contradiction between two remembered facts using an explicit policy. Consequential — requires approval. Both facts are always preserved.',
    parameters: {
      type: 'object',
      properties: {
        contradictionId: { type: 'string', maxLength: 100 },
        policy: { type: 'string', enum: [...MEMORY_RESOLUTION_POLICIES] },
      },
      required: ['contradictionId', 'policy'],
    },
  },
  {
    name: 'memory_impact',
    description: 'Identify the repository files, GitHub issues, and product records a remembered decision affects, with relationship paths and evidence. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        memoryId: { type: 'string', maxLength: 100 },
        entityId: { type: 'string', maxLength: 100 },
        maxDepth: { type: 'number', description: 'Bounded traversal depth (1-4).' },
      },
      required: [],
    },
  },
  {
    name: 'memory_export',
    description: 'Export an auditable JSON representation of remembered facts, their evidence chain, contradictions, entities, and relationships. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        memoryId: { type: 'string', maxLength: 100 },
        scopeType: { type: 'string', enum: [...MEMORY_SCOPE_TYPES] },
        scopeId: { type: 'string', maxLength: 200 },
      },
      required: [],
    },
  },
  {
    name: 'memory_correct',
    description:
      'Correct one stored fact in a single step: Core saves the complete corrected value (same scope and subject, with this '
      + 'conversation as its source) and retires the old fact, so the old value is no longer recalled. Use it to change part of '
      + 'a fact, and to forget PART of a fact (e.g. "forget the colour" on "meeting Tuesday 14:30; colour orange" -> value '
      + '"meeting Tuesday 14:30"). Say which fact with `about` (a few words from the OLD fact, e.g. "graphics card"); Core finds it, so no '
      + 'memory_recall is needed first. Consequential: the user approves the exact new value (learning mode skips the card for plain facts). '
      + 'Use the user\'s own words: never add a date, time or detail they did not give ("Monday" stays "Monday").',
    parameters: {
      type: 'object',
      properties: {
        about: { type: 'string', maxLength: 200, description: 'A few words from the OLD fact that is being corrected (for example "graphics card" or "RTX 3090").' },
        memoryId: { type: 'string', maxLength: 100, description: 'Optional: the exact id from memory_recall, when you have it.' },
        value: { type: 'string', maxLength: MAX_VALUE_CHARS, description: 'The COMPLETE corrected value, with every part that should remain and nothing that should be forgotten.' },
      },
      required: ['value'],
    },
  },
  {
    name: 'memory_learning_policy',
    description:
      'Switch automatic learning on or off. Call it ONLY when the user says so (for example "learn what I tell you without asking each time" or "ask me before remembering again"). Consequential: the user approves this one call. While on, plain facts and preferences the user states are remembered and corrected without a card each time; sensitive information and anything that looks like a secret still asks, and permissions are never changed by memory.',
    parameters: {
      type: 'object',
      properties: { enabled: { type: 'boolean', description: 'true = learn plain facts and preferences automatically; false = ask for each one.' } },
      required: ['enabled'],
    },
  },
  {
    name: 'memory_forget',
    description: 'Forget one remembered fact ("forget my ..."). Say which with `about`, a few words from the fact; Core finds it, so no memory_recall is needed first. The user approves the exact fact on a card. Nothing is forgotten until this tool has succeeded.',
    parameters: {
      type: 'object',
      properties: {
        about: { type: 'string', maxLength: 600, description: 'A few words from the fact to forget, in the user\'s words.' },
        memoryId: { type: 'string', maxLength: 100, description: 'Optional: the exact id from memory_recall, when you have it.' },
      },
      required: [],
    },
  },
];

export interface MemoryCapabilityOptions {
  db: CoreDatabase;
  actor?: string;
}

export function createMemoryCapabilityAdapter(options: MemoryCapabilityOptions): GovernedCapabilityAdapter {
  const db = options.db;
  const actor = options.actor ?? 'core:memory';
  const health: CapabilityHealth = { state: 'available', checkedAt: new Date().toISOString() };

  async function run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    // Every result echoes REDACTED arguments so a secret can never reach
    // `tool_invocations.evidence` even on the failure path.
    const safeArgs = redactMemoryArguments(args);
    // Cancellation must fence the write before it is attempted: an adapter
    // that observes an aborted signal performs zero M39 writes.
    if (ctx.signal?.aborted) {
      return fail('memory action was cancelled before any durable write occurred', 'memory_cancelled', safeArgs);
    }
    try {
      switch (call.name) {
        case 'memory_remember': {
          const source = resolveSource(db, args, ctx);
          const rawValue = asString(args.value || args.fact || args.text || args.content || '');
          const rawSubject = asString(args.subject || 'user');
          const rawPredicate = asString(args.predicate || 'preference_or_fact');
          const requestedScopeType = asString(args.scopeType);
          const rawScopeType = ((MEMORY_SCOPE_TYPES as readonly string[]).includes(requestedScopeType) ? requestedScopeType : 'user') as never;
          const rawScopeId = asString(args.scopeId || 'user_profile');
          const requestedMemoryType = asString(args.memoryType);
          const rawMemoryType = ((MEMORY_TYPES as readonly string[]).includes(requestedMemoryType) ? requestedMemoryType : 'user') as never;
          const requestedSensitivity = asString(args.sensitivity);
          const rawSensitivity = ((MEMORY_SENSITIVITIES as readonly string[]).includes(requestedSensitivity) ? requestedSensitivity : 'internal') as never;
          const result = rememberMemory(db, {
            memoryType: rawMemoryType,
            scopeType: rawScopeType,
            scopeId: rawScopeId,
            subject: rawSubject,
            predicate: rawPredicate,
            value: rawValue,
            sensitivity: rawSensitivity,
            sourceConversationId: source.conversationId,
            sourceMessageId: source.messageId,
            expiresAt: args.expiresAt === undefined ? null : asString(args.expiresAt) || null,
            affectedEntities: parseAffectedEntities(args.affectedEntities),
            consentApprovalId: ctx.approvalId ?? null,
            toolInvocationId: ctx.invocationId ?? null,
            attemptId: ctx.attemptId ?? null,
            actor,
          });
          return ok({
            memoryId: result.memory.id,
            deduplicated: result.deduplicated,
            memory: result.memory,
            evidence: result.evidence,
            entities: result.entities,
            relationships: result.relationships,
            contradictions: result.contradictions,
            redaction: result.redaction,
          }, result.deduplicated ? 'memory_remember_deduplicated' : 'memory_remember_succeeded', safeArgs);
        }
        case 'memory_recall': {
          const input = {
            scopeType: args.scopeType === undefined ? undefined : asString(args.scopeType) as never,
            scopeId: args.scopeId === undefined ? undefined : asString(args.scopeId),
            subject: args.subject === undefined ? undefined : asString(args.subject),
            predicate: args.predicate === undefined ? undefined : asString(args.predicate),
            query: args.query === undefined ? undefined : asString(args.query),
            includeHistorical: Boolean(args.includeHistorical),
          };
          // Live demo 2026-11-09: "our flour supplier delivers on Wednesdays" was stored in project scope "Bakery"; a later
          // user-scope recall never saw it ("I don't have that information"), and a fallback that only widened on zero
          // results still missed it when one word ("cost") matched an unrelated user fact. A keyword recall at user/global
          // scope (no scopeId/subject) therefore includes the user's project facts, and the best-match ranking in
          // recallMemories picks the facts that match most of the words. Task and repository scopes stay out.
          const keywordAtUserScope = Boolean(input.query) && !input.scopeId && !input.subject
            && (input.scopeType === 'user' || input.scopeType === 'global');
          const result = keywordAtUserScope
            ? { ...recallMemories(db, { ...input, scopeType: 'project' as never }), includedScopes: ['user', 'global', 'project'] }
            : recallMemories(db, input);
          // An agent run's readable scopes (set by Core's agent-scope gate, never widened here): a specialist sees only
          // facts in those scope types, whatever the recall itself would have included.
          const readable = Array.isArray(args[MEMORY_SCOPE_FILTER_ARG]) ? (args[MEMORY_SCOPE_FILTER_ARG] as unknown[]).map(String) : null;
          // Where each fact came from (you told me / you confirmed / from a document / inference), decided from its
          // evidence rows, so an imported or inferred fact is never presented as something the user confirmed.
          result.entries = result.entries.map((e) => ({ ...e, source: SOURCE_LABEL[factSourceClass(db, e.memory as never)] })) as typeof result.entries;
          if (readable) {
            const entries = result.entries.filter((e) => readable.includes(e.memory.scopeType));
            return ok({ ...result, entries, includedScopes: readable }, 'memory_recall_succeeded', safeArgs);
          }
          return ok(result, 'memory_recall_succeeded', safeArgs);
        }
        case 'memory_resolve_contradiction': {
          const result = resolveMemoryContradiction(db, {
            contradictionId: asString(args.contradictionId),
            policy: asString(args.policy) as never,
            approvalId: ctx.approvalId ?? null,
            toolInvocationId: ctx.invocationId ?? null,
            actor,
          });
          return ok(result, result.alreadyResolved ? 'memory_resolution_deduplicated' : 'memory_resolution_succeeded', safeArgs);
        }
        case 'memory_impact': {
          const result = analyzeMemoryImpact(db, {
            memoryId: args.memoryId === undefined ? undefined : asString(args.memoryId),
            entityId: args.entityId === undefined ? undefined : asString(args.entityId),
            maxDepth: args.maxDepth === undefined ? undefined : Number(args.maxDepth),
          });
          return ok(result, 'memory_impact_succeeded', safeArgs);
        }
        case 'memory_export': {
          const result = exportMemory(db, {
            memoryId: args.memoryId === undefined ? undefined : asString(args.memoryId),
            scopeType: args.scopeType === undefined ? undefined : asString(args.scopeType) as never,
            scopeId: args.scopeId === undefined ? undefined : asString(args.scopeId),
          });
          return ok(result, 'memory_export_succeeded', safeArgs);
        }
        case 'memory_correct': {
          const source = resolveSource(db, args, ctx);
          const target = resolveCorrectionTarget(db, args);
          if (!('memoryId' in target)) {
            return ok({ changed: false, candidates: target.candidates, note: target.candidates.length ? 'Several stored facts match: say which one with `about` (or memoryId) and call again, or ask the user.' : 'No stored fact matches: use memory_remember to save it as new, or ask the user which fact they mean.' }, 'memory_correct_ambiguous', safeArgs);
          }
          const result = correctMemory(db, {
            memoryId: target.memoryId,
            value: asString(args.value),
            sourceConversationId: source.conversationId,
            sourceMessageId: source.messageId,
            consentApprovalId: ctx.approvalId ?? null,
            toolInvocationId: ctx.invocationId ?? null,
            attemptId: ctx.attemptId ?? null,
            actor,
          });
          return ok({
            memoryId: result.memory.id,
            changed: result.changed,
            previous: result.previous,
            memory: result.memory,
            evidence: result.evidence,
            note: result.changed ? `Corrected: the old fact ${result.previous.id} is forgotten; the active fact is now ${result.memory.id}.` : 'Nothing changed: the stored value already equals the correction.',
          }, result.changed ? 'memory_correct_succeeded' : 'memory_correct_deduplicated', safeArgs);
        }
        case 'memory_learning_policy': {
          const policy = setMemoryLearningPolicy(db, args.enabled === true, ctx.approvalId ?? null);
          return ok({ enabled: policy.enabled, note: policy.enabled ? 'Automatic learning is on: plain facts and preferences are remembered without a card each time. Sensitive information still asks.' : 'Automatic learning is off: every memory write asks first.' }, 'memory_learning_policy_set', safeArgs);
        }
        case 'memory_forget': {
          let already = '';
          try { if (args.memoryId && getMemoryFact(db, asString(args.memoryId)).state === 'forgotten') already = asString(args.memoryId); } catch { /* found by words */ }
          const target = already ? { memoryId: already } : resolveForgetTarget(db, args);
          if (!('memoryId' in target)) {
            return ok({ forgotten: false, candidates: target.candidates, note: target.candidates.length ? 'Several stored facts match and nothing was forgotten: ask the user which one.' : 'No stored fact matches, so nothing was forgotten.' }, 'memory_forget_ambiguous', safeArgs);
          }
          const result = forgetMemory(db, {
            memoryId: target.memoryId,
            approvalId: ctx.approvalId ?? null,
            toolInvocationId: ctx.invocationId ?? null,
            actor,
          });
          return ok(result, result.alreadyForgotten ? 'memory_forget_deduplicated' : 'memory_forget_succeeded', safeArgs);
        }
        default:
          return fail(`unknown memory tool '${call.name}'`, 'memory_invalid_arguments', safeArgs);
      }
    } catch (error) {
      const message = error instanceof CoreError || error instanceof Error ? error.message : String(error);
      const category = error instanceof CoreError && error.code === 'not_found' ? 'memory_not_found' : 'memory_invalid_arguments';
      // The message itself is redacted: a validation failure must never echo
      // a raw secret back into durable tool evidence.
      return fail(redactMemoryArguments({ message }).message as string, category, safeArgs);
    }
  }

  return {
    id: MEMORY_CAPABILITY_ID,
    definitions: () => definitions,
    classify: (toolName) => ((MEMORY_CONSEQUENTIAL_TOOLS as readonly string[]).includes(toolName) ? 'consequential' : 'read_only'),
    health: () => health,
    // Applied by `dispatchCapability` before the approval summary and the
    // `tool_invocations.argsSummary` are written, so a raw secret never lands
    // in the approval envelope or in governed evidence.
    redactArguments: (_toolName, args) => redactMemoryArguments(args),
    run,
  };
}
