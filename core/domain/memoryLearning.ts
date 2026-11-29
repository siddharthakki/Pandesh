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
import { getMemoryFact, redactMemoryText } from './memory';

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

/** True when this memory write may skip the per-write approval card because the owner switched learning on. */
export function mayLearnWithoutCard(db: CoreDatabase, toolName: string, args: Record<string, unknown>): boolean {
  if (toolName !== 'memory_remember' && toolName !== 'memory_correct') return false;
  if (!getMemoryLearningPolicy(db).enabled) return false;
  const value = String(args.value ?? args.fact ?? args.text ?? args.content ?? '');
  if (!value.trim() || value.length > MAX_AUTO_VALUE_CHARS) return false;
  if (redactMemoryText(value).redacted) return false;
  let sensitivity = args.sensitivity === undefined ? 'internal' : String(args.sensitivity);
  if (toolName === 'memory_correct') {
    // A correction keeps the sensitivity of the fact it replaces: a restricted fact is never changed without a card.
    try { sensitivity = getMemoryFact(db, String(args.memoryId ?? '')).sensitivity; } catch { return false; }
  }
  return AUTO_SENSITIVITIES.includes(sensitivity);
}
