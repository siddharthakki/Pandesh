/**
 * Standing learning policy for personal memory.
 *
 * The owner approves ONE `memory_learning_policy` call; that approval's id is kept with the policy and every fact written under it
 * records its own Core-policy approval (consentApprovalId), so each learned fact still traces to a consent and the policy can be
 * switched off at any time. Nothing here touches permissions: approvals, standing authorizations and permission modes are never
 * written by a memory call.
 *
 * Automatic only for plain facts and preferences. Sensitive/restricted facts, anything the redaction rules would change (a secret),
 * and very long values keep the per-write approval card.
 */
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { getMemoryFact, recallMemories, redactMemoryText } from './memory';

export const MEMORY_LEARNING_POLICY_KEY = 'memory.learningPolicy';
const MAX_AUTO_VALUE_CHARS = 400;
const AUTO_SENSITIVITIES: readonly string[] = ['public', 'internal'];

export interface MemoryLearningPolicy {
  enabled: boolean;
  /** The owner's approval of the policy itself (null when set by a trusted local caller, e.g. a test). */
  grantApprovalId: string | null;
  updatedAt: string;
}

export function getMemoryLearningPolicy(db: CoreDatabase): MemoryLearningPolicy {
  return getMetadata<MemoryLearningPolicy>(db, MEMORY_LEARNING_POLICY_KEY) ?? { enabled: false, grantApprovalId: null, updatedAt: '' };
}

export function setMemoryLearningPolicy(db: CoreDatabase, enabled: boolean, grantApprovalId: string | null): MemoryLearningPolicy {
  const policy: MemoryLearningPolicy = { enabled, grantApprovalId, updatedAt: new Date().toISOString() };
  setMetadata(db, MEMORY_LEARNING_POLICY_KEY, policy);
  return policy;
}

/**
 * Which stored fact a correction means. The model often has no id (a new chat) or invents one, so Core resolves it: a valid
 * memoryId wins; otherwise the words in `about` (then the new value) are matched against the active facts, and the correction
 * proceeds only when exactly one fact matches. Otherwise the candidates are returned so the model can ask or retry.
 */
export function resolveCorrectionTarget(db: CoreDatabase, args: Record<string, unknown>): { memoryId: string } | { candidates: Array<{ id: string; text: string }> } {
  const given = String(args.memoryId ?? '').trim();
  if (given) { try { if (getMemoryFact(db, given).state === 'active') return { memoryId: given }; } catch { /* unknown id: resolve by words */ } }
  for (const query of [String(args.about ?? '').trim(), String(args.value ?? '').trim()]) {
    if (!query) continue;
    const entries = recallMemories(db, { query }).entries;
    if (entries.length === 1) return { memoryId: entries[0]!.memory.id };
    if (entries.length > 1) return { candidates: entries.slice(0, 5).map((e) => ({ id: e.memory.id, text: String(e.memory.displayValue ?? '') })) };
  }
  return { candidates: [] };
}

/** True when this memory write may skip the per-write approval card because the owner switched learning on. */
export function mayLearnWithoutCard(db: CoreDatabase, toolName: string, args: Record<string, unknown>): boolean {
  if (toolName !== 'memory_remember' && toolName !== 'memory_correct') return false;
  if (!getMemoryLearningPolicy(db).enabled) return false;
  const value = String(args.value ?? args.fact ?? args.text ?? args.content ?? '');
  // A taught routine steers later behaviour, so it always shows its card, whatever the learning switch says.
  if (String(args.memoryType ?? '') === 'procedural') return false;
  if (!value.trim() || value.length > MAX_AUTO_VALUE_CHARS) return false;
  if (redactMemoryText(value).redacted) return false;
  let sensitivity = args.sensitivity === undefined ? 'internal' : String(args.sensitivity);
  if (toolName === 'memory_correct') {
    // A correction keeps the sensitivity of the fact it replaces: a restricted fact is never changed without a card.
    const target = resolveCorrectionTarget(db, args);
    if (!('memoryId' in target)) return false;
    try { sensitivity = getMemoryFact(db, target.memoryId).sensitivity; } catch { return false; }
  }
  return AUTO_SENSITIVITIES.includes(sensitivity);
}
