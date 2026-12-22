/** The cards a list itself asks with: for its file permission again, and whether an item may be done again. Apart from missions.ts, which capabilityDispatch.ts depends on through attempts.ts. */
import type { CoreDatabase } from '../db/connection';
import { createApproval } from './approvals';
import { ensureCapabilityAttempt } from './capabilityDispatch';
import { newId } from './ids';
import { grantAllowsNewDocuments, NEW_DOCUMENTS_LINE, newDocumentsIn } from './permissionModes';
import { RENEW_FILES_TOOL, REPEAT_ITEM_TOOL, type Mission } from './missions';

/**
 * Asks the person to give a list its file permission for another day. The card sits on an anchor of its own (a card on a shared
 * one would be replaced by the chat's next card) that belongs to the turn the list came from, so it shows in that chat.
 */
export function askToRenewFiles(db: CoreDatabase, m: Mission, cardText: string): string {
  // Another day of the same permission: new documents only when the first card said so, and then this one says it too.
  const text = grantAllowsNewDocuments(db, m.fileGrantApprovalId) ? `${cardText}\n${NEW_DOCUMENTS_LINE}` : cardText;
  return ask(db, m, { toolName: RENEW_FILES_TOOL, missionId: m.id, workspaceRoot: m.fileGrantFolder, cardText: text, ...newDocumentsIn(text) });
}

/** Asks whether an item may be done again. The yes covers exactly these calls, whose outcome nobody knows. */
export function askToRepeatItem(db: CoreDatabase, m: Mission, itemIdx: number, invocationIds: string[], cardText: string): string {
  return ask(db, m, { toolName: REPEAT_ITEM_TOOL, missionId: m.id, item: itemIdx + 1, invocationIds, workspaceRoot: m.workspaceRoot, cardText });
}

function ask(db: CoreDatabase, m: Mission, summary: Record<string, unknown> & { toolName: string }): string {
  const attemptId = ensureCapabilityAttempt(db, { correlationId: `${summary.toolName}:${newId('ask')}`, actor: 'core:mission', clientId: m.clientId, ownerAttemptId: m.parentAttemptId });
  return createApproval(db, { attemptId, kind: 'mutation', summary, presentation: summary, actor: 'core:mission', clientId: m.clientId }).id;
}
