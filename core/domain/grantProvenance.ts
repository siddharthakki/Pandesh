/**
 * Build 235: authority whose human provenance cannot be established is not grandfathered.
 *
 * Until Build 235 any holder of the Core API token could approve cards and create or widen grants (the desktop app itself sent
 * them with its plain bearer token, indistinguishable from a script). From 235 only a person on a device (the app's host
 * transport, recorded as a `host:` / `operator:` actor) can. Standing authority recorded by any other actor is withdrawn at start,
 * so it needs a fresh decision in the app:
 * - connector tiers granted (Gmail, Calendar ...),
 * - chats left in Auto,
 * - active standing authorizations,
 * - authorized hands-off missions whose attempt is still running, when the authorization came from a client or from a card
 *   or standing grant without a person's verified decision.
 * Narrowing only: nothing is granted, widened or deleted; every change is a runtime event. Idempotent and bounded: a second run
 * finds nothing (the rows it changed now carry Core's actor and a narrowed state), and new grants can no longer be created
 * without a person.
 */
import type { CoreDatabase } from '../db/connection';
import { nowIso } from './ids';
import { recordRuntimeEvent } from './runtimeEvents';
import { isPersonActor } from './personDecision';
import { listStandingAuthorizations, revokeStandingAuthorization, setConversationPermissionMode, isActive } from './permissionModes';
import { isTerminalAttemptStatus } from './attemptTransitions';
import type { AttemptStatus } from '../shared/wireTypes';

export const GRANT_PROVENANCE_ACTOR = 'core:grant-provenance';
const REASON = 'no person decision on record (granted before Build 235 by a client that was not the app); decide again in Pandesh';
/** The read-only Gmail fixture of a scratch test instance (KARKEDIKHA_TEST_GMAIL_FIXTURE_PATH) grants itself with this actor. */
const TEST_FIXTURE_ACTOR = 'test:fixture';

export interface ProvenanceSweep { connectorPermissions: string[]; autoChats: string[]; standingAuthorizations: string[]; missionAuthorizations: string[] }

/** The approval behind an authorization was decided by a person in the app (host-verified). */
function approvalByPerson(db: CoreDatabase, approvalId: string): boolean {
  const row = db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ? AND eventType = 'approval_resolved' AND json_extract(metadata, '$.resolution') = 'approved' AND json_extract(metadata, '$.hostVerified') = 1`,
    [approvalId],
  );
  return (row?.n ?? 0) > 0;
}

export function retireUnprovenGrants(db: CoreDatabase): ProvenanceSweep {
  const out: ProvenanceSweep = { connectorPermissions: [], autoChats: [], standingAuthorizations: [], missionAuthorizations: [] };
  db.transaction(() => {
    for (const row of db.all<{ connectorId: string; tier: string; updatedBy: string | null }>('SELECT connectorId, tier, updatedBy FROM connector_permissions WHERE granted = 1')) {
      if (isPersonActor(row.updatedBy) || row.updatedBy === TEST_FIXTURE_ACTOR) continue;
      db.run('UPDATE connector_permissions SET granted = 0, updatedAt = ?, updatedBy = ? WHERE connectorId = ? AND tier = ?', [nowIso(), GRANT_PROVENANCE_ACTOR, row.connectorId, row.tier]);
      recordRuntimeEvent(db, { domain: 'connector', entityId: row.connectorId, eventType: 'connector_permission_revoked', actor: GRANT_PROVENANCE_ACTOR, metadata: { connectorId: row.connectorId, tier: row.tier, grantedBy: row.updatedBy, reason: REASON } });
      out.connectorPermissions.push(`${row.connectorId}:${row.tier}`);
    }
    for (const row of db.all<{ conversationId: string; updatedBy: string | null }>("SELECT conversationId, updatedBy FROM conversation_permission_modes WHERE mode = 'auto'")) {
      if (isPersonActor(row.updatedBy)) continue;
      // Narrowing to Ask also revokes the chat's standing authorizations (setConversationPermissionMode does both).
      setConversationPermissionMode(db, row.conversationId, 'ask', GRANT_PROVENANCE_ACTOR);
      out.autoChats.push(row.conversationId);
    }
    for (const auth of db.all<{ conversationId: string }>('SELECT DISTINCT conversationId FROM standing_authorizations WHERE revokedAt IS NULL')) {
      for (const a of listStandingAuthorizations(db, auth.conversationId)) {
        if (!isActive(a) || isPersonActor(a.createdBy)) continue;
        revokeStandingAuthorization(db, a.id, GRANT_PROVENANCE_ACTOR, REASON);
        out.standingAuthorizations.push(a.id);
      }
    }
    const missions = db.all<{ id: string; attemptId: string; authorizedBy: string | null; status: AttemptStatus | null }>(
      `SELECT m.id, m.attemptId, m.authorizedBy, a.status FROM mission_authorizations m LEFT JOIN attempts a ON a.id = m.attemptId WHERE m.status = 'authorized'`,
    );
    for (const m of missions) {
      if (!m.status || isTerminalAttemptStatus(m.status)) continue; // a finished mission authorizes nothing any more
      const by = m.authorizedBy ?? '';
      const proven = isPersonActor(by)
        || (by.startsWith('approval:') && approvalByPerson(db, by.slice('approval:'.length)))
        || (by.startsWith('standing_grant:') && isPersonActor(db.get<{ createdBy: string }>('SELECT createdBy FROM standing_authorizations WHERE id = ? AND revokedAt IS NULL', [by.slice('standing_grant:'.length)])?.createdBy))
        || by.startsWith('core:');
      if (proven) continue;
      db.run("UPDATE mission_authorizations SET status = 'rejected' WHERE id = ?", [m.id]);
      recordRuntimeEvent(db, { domain: 'attempt', entityId: m.attemptId, eventType: 'mission_authorization_withdrawn', actor: GRANT_PROVENANCE_ACTOR, metadata: { authorizationId: m.id, authorizedBy: by, reason: REASON } });
      out.missionAuthorizations.push(m.id);
    }
  });
  return out;
}
