/** The card that asks for a list's file permission again. Apart from missions.ts, which capabilityDispatch.ts depends on through attempts.ts. */
import type { CoreDatabase } from '../db/connection';
import { createApproval } from './approvals';
import { ensureCapabilityAttempt } from './capabilityDispatch';
import { newId } from './ids';
import { RENEW_FILES_TOOL, type Mission } from './missions';

/**
 * Asks the person to give a list its file permission for another day. The card sits on an anchor of its own (a card on a shared
 * one would be replaced by the chat's next card) that belongs to the turn the list came from, so it shows in that chat.
 */
export function askToRenewFiles(db: CoreDatabase, m: Mission, cardText: string): string {
  const attemptId = ensureCapabilityAttempt(db, { correlationId: `${RENEW_FILES_TOOL}:${newId('ask')}`, actor: 'core:mission', clientId: m.clientId, ownerAttemptId: m.parentAttemptId });
  const summary = { toolName: RENEW_FILES_TOOL, missionId: m.id, workspaceRoot: m.fileGrantFolder, cardText };
  return createApproval(db, { attemptId, kind: 'mutation', summary, presentation: summary, actor: 'core:mission', clientId: m.clientId }).id;
}
