/**
 * How Pandesh treats a procedure it learned from a verified turn (skill learning directive 2026-12-14).
 *
 *   off            learns nothing; no draft is written.
 *   suggest        (default) writes a draft, offers its steps at the next request of the same kind, and once it has worked twice asks the owner
 *                  with one approval card whether to turn it into a skill.
 *   auto_low_risk  turns the draft into a skill without a card only when every step is read-only or touches files inside the
 *                  selected folder and nothing is consequential or external; any other draft still gets the card.
 *   review         writes the draft and stops: the owner reviews it in the skills list whenever they like. No card, and no use before that.
 *
 * Same pattern as memoryLearning.ts: one stored setting, read by the UI, changed only by the host. A mode never grants a
 * permission: a skill is advice text and every action it suggests still asks the way it always did.
 */
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';

export const SKILL_LEARNING_MODES = ['off', 'suggest', 'auto_low_risk', 'review'] as const;
export type SkillLearningMode = typeof SKILL_LEARNING_MODES[number];
export const DEFAULT_SKILL_LEARNING_MODE: SkillLearningMode = 'suggest';
export const SKILL_LEARNING_MODE_KEY = 'skills.learningMode';

export interface SkillLearningSetting { mode: SkillLearningMode; updatedAt: string; changedBy: string | null }

export function isSkillLearningMode(value: unknown): value is SkillLearningMode {
  return typeof value === 'string' && (SKILL_LEARNING_MODES as readonly string[]).includes(value);
}

export function getSkillLearningSetting(db: CoreDatabase): SkillLearningSetting {
  let stored: Partial<SkillLearningSetting> | undefined;
  try { stored = getMetadata<Partial<SkillLearningSetting>>(db, SKILL_LEARNING_MODE_KEY); } catch { stored = undefined; }
  return { mode: isSkillLearningMode(stored?.mode) ? stored!.mode! : DEFAULT_SKILL_LEARNING_MODE, updatedAt: stored?.updatedAt ?? '', changedBy: stored?.changedBy ?? null };
}

export function getSkillLearningMode(db: CoreDatabase): SkillLearningMode {
  return getSkillLearningSetting(db).mode;
}

export function setSkillLearningMode(db: CoreDatabase, mode: SkillLearningMode, changedBy: string | null): SkillLearningSetting {
  if (!isSkillLearningMode(mode)) throw new Error(`unknown skill learning mode '${String(mode)}'`);
  const current = getMetadata<Partial<SkillLearningSetting>>(db, SKILL_LEARNING_MODE_KEY);
  if (current?.mode === mode) return getSkillLearningSetting(db);
  const setting: SkillLearningSetting = { mode, updatedAt: new Date().toISOString(), changedBy };
  setMetadata(db, SKILL_LEARNING_MODE_KEY, setting);
  return setting;
}
