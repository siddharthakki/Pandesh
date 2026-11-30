/**
 * Test support: the owner's consent for cloud dev-story workers, recorded exactly as the chat card records it (an approval of
 * `CLOUD_DISPATCH_CONSENT_TOOL` listing each story's scope digest, resolved by a person). Tests that exercise what a Claude
 * worker does after it was allowed to start use this; the consent gate itself is tested in devStoriesCloudConsent.test.ts.
 */
import type { CoreDatabase } from '../../db/connection';
import { createAttempt, transitionAttempt } from '../../domain/attempts';
import { acquireFence } from '../../domain/fence';
import { createRequest } from '../../domain/requests';
import { createApproval, resolveApproval } from '../../domain/approvals';
import { getStory } from '../../domain/stories';
import { CLOUD_CONSENT_CARD_ACTOR, CLOUD_DISPATCH_CONSENT_TOOL, cloudConsentScope } from '../../runtime/kandev/devStories';

export function grantCloudConsent(db: CoreDatabase, storyIds: string[]): string | null {
  const scopes = storyIds.map((id) => cloudConsentScope(getStory(db, id))).filter((s): s is NonNullable<typeof s> => s !== null);
  if (!scopes.length) return null;
  const request = createRequest(db, {
    clientId: 'desktop_test', currentMessage: 'Run the stories', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test',
    correlationId: `corr-consent-${scopes[0].storyId}-${Math.random()}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  const card = createApproval(db, {
    attemptId: attempt.id, kind: 'mutation',
    summary: { toolName: CLOUD_DISPATCH_CONSENT_TOOL, consents: scopes.map((s) => ({ storyId: s.storyId, digest: s.digest, agent: s.agent, model: s.model })) },
    // Raised by Core's chat engine, as the dev_stories_dispatch tool does (a card a client created would not count).
    presentation: { cardText: 'cloud workers' }, actor: CLOUD_CONSENT_CARD_ACTOR,
  });
  resolveApproval(db, card.id, {
    resolution: 'approved', attemptId: attempt.id, gate: 'mutation', expectedAttemptRevision: card.expectedAttemptRevision, expectedAttemptStatus: card.expectedAttemptStatus,
    requestedActionDigest: card.requestedActionDigest, frozenContextHash: card.frozenContextHash, actor: 'client:desktop_test', clientId: 'desktop_test', idempotencyKey: `k-${card.id}`,
    hostVerified: true,
  });
  return card.id;
}
