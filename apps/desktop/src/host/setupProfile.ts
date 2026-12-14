/**
 * Which profiles see the first-run wizard on their own. An install that already works (a model is usable) must never be
 * interrupted: its missing `setupCompletedAt` is recorded once as "migrated:<iso>" and the question is settled for good.
 */
/** A profile is new when, at this start, it had no saved model choice and no conversation. Decided once per start. */
export function isNewProfile(facts: { selectedModelAtStart: string | null; conversationCount: number }): boolean {
  return facts.selectedModelAtStart === null && facts.conversationCount === 0;
}

export const MIGRATED_PREFIX = 'migrated:';
export function migrationStamp(now: Date = new Date()): string { return `${MIGRATED_PREFIX}${now.toISOString()}`; }

/** Write the migration stamp only for an existing profile whose model works and that has no record yet (so a second start writes nothing). */
export function shouldMigrateSetup(s: { modelUsable: boolean; setupCompletedAt: string | null; newProfile: boolean }): boolean {
  return s.modelUsable && s.setupCompletedAt === null && !s.newProfile;
}

/** Accepts an ISO time or "migrated:<iso>"; anything else reads as never completed. */
export function parseSetupCompletedAt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const iso = value.startsWith(MIGRATED_PREFIX) ? value.slice(MIGRATED_PREFIX.length) : value;
  return Number.isNaN(Date.parse(iso)) ? null : value;
}
