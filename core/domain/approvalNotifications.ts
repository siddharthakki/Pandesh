/**
 * "Pandesh needs your OK" notifications (audit B-03). One outbox row per approval, ever.
 *
 * The row is queued where the approval is created (`createApproval`, `requestApproval`), never in an engine, and is keyed
 * `(approval_needed, <approval id>)`: the outbox's UNIQUE (kind, sourceId) key is what makes a retry, a poll or a restart
 * unable to queue a second one. The text is a fixed phrase plus the task title: never an argument, a file body or a mail body.
 *
 * Staleness is decided in ONE place, `retireStaleApprovalNotifications`, which Core runs when the host asks what is
 * deliverable: an approval that is no longer waiting for a person is marked `skipped` (not `failed`) and never shown.
 * Whether the owner is already looking at the window is the host's call (it alone knows), reported back as `skipped` too.
 */
import type { CoreDatabase } from '../db/connection';
import type { ApprovalRecord } from '../shared/wireTypes';
import { maskSecrets } from '../shared/secretMask';
import { isEverythingStopped } from '../security/kernel';
import { approvalOwnerEnded } from './approvals';
import { describeApprovalIntent } from './approvalIntent';
import { listPendingApprovals as listPendingBridgeApprovals, type ExternalApprovalRequest } from './bridgeApprovals';
import { enqueueNotification, recordDelivery, type NotificationRecord } from './notificationOutbox';

const KIND = 'approval_needed' as const;
const GENERIC_BODY = 'Open Pandesh to review.';

function oneLine(text: string, max: number): string {
  const flat = maskSecrets(text).text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function conversationTitle(db: CoreDatabase, attemptId: string): string {
  try {
    const row = db.get<{ title: string | null }>(
      `SELECT c.title AS title FROM attempts a JOIN requests r ON r.id = a.requestId LEFT JOIN conversations c ON c.id = r.conversationId WHERE a.id = ?`,
      [attemptId],
    );
    return row?.title ? oneLine(row.title, 40) : '';
  } catch { return ''; }
}

/** The notification text for a Core approval. Pure apart from the title lookup; exported for tests. */
export function approvalNotificationText(db: CoreDatabase, approval: ApprovalRecord): { title: string; body: string } {
  const summary = (approval.summary ?? {}) as Record<string, unknown>;
  const presentation = (approval.presentation ?? {}) as Record<string, unknown>;
  if (summary.sensitivity === 'confidential' || presentation.confidential === true) {
    return { title: 'Pandesh needs your OK', body: GENERIC_BODY };
  }
  const paths = Array.isArray(presentation.paths) ? presentation.paths.length : 0;
  const intent = `${describeApprovalIntent(approval)}${paths > 1 ? ` (${paths} files)` : ''}`;
  const task = conversationTitle(db, approval.attemptId);
  return { title: `Pandesh needs your OK: ${oneLine(intent, 70)}`, body: task ? `For “${task}”. ${GENERIC_BODY}` : GENERIC_BODY };
}

/** Queues the one notification for a newly pending Core approval. Advisory: a failure here never blocks the approval. */
export function notifyApprovalNeeded(db: CoreDatabase, approval: ApprovalRecord): void {
  if (approval.status !== 'pending') return; // born decided (policy veto, auto-approval): nobody is being asked
  try {
    // Stop-all: nothing is queued while everything is stopped; the attempts it cancels would only produce stale toasts.
    if (isEverythingStopped(db)) return;
    enqueueNotification(db, { kind: KIND, sourceId: approval.id, ...approvalNotificationText(db, approval) });
  } catch { /* advisory */ }
}

/** The same for a request to start an outside agent (stored in the bridge approval ledger). */
export function notifyBridgeApprovalNeeded(db: CoreDatabase, request: ExternalApprovalRequest): void {
  try {
    if (isEverythingStopped(db)) return;
    const text = request.sensitivity === 'confidential'
      ? { title: 'Pandesh needs your OK', body: GENERIC_BODY }
      : { title: `Pandesh needs your OK: send a task to ${oneLine(request.agentLabel, 40)}`, body: request.project ? `Project ${oneLine(request.project.name, 40)}. ${GENERIC_BODY}` : GENERIC_BODY };
    enqueueNotification(db, { kind: KIND, sourceId: request.requestId, ...text });
  } catch { /* advisory */ }
}

function stillWaiting(db: CoreDatabase, sourceId: string, bridgePending: Set<string>): boolean {
  if (sourceId.startsWith('apr_')) return bridgePending.has(sourceId);
  const row = db.get<{ attemptId: string; summary: string | null; status: string }>('SELECT attemptId, summary, status FROM approvals WHERE id = ?', [sourceId]);
  if (!row || row.status !== 'pending') return false;
  let summary: unknown = {};
  try { summary = JSON.parse(String(row.summary ?? '{}')); } catch { /* no owner recorded */ }
  return approvalOwnerEnded(db, { attemptId: row.attemptId, summary }) === null;
}

/**
 * Marks every not-yet-shown `approval_needed` row whose approval is no longer waiting for a person (decided, expired,
 * superseded, withdrawn, or its request ended, which includes everything Stop-all cancelled) as `skipped`. Idempotent:
 * a second call finds nothing to do and writes nothing.
 */
export function retireStaleApprovalNotifications(db: CoreDatabase): NotificationRecord[] {
  const open = db.all<{ id: string; sourceId: string }>(`SELECT id, sourceId FROM notification_outbox WHERE kind = ? AND status IN ('pending', 'failed')`, [KIND]);
  if (open.length === 0) return [];
  const bridgePending = new Set(listPendingBridgeApprovals(db).map((r) => r.requestId));
  const retired: NotificationRecord[] = [];
  for (const row of open) {
    if (stillWaiting(db, row.sourceId, bridgePending)) continue;
    retired.push(recordDelivery(db, row.id, { status: 'skipped', via: 'core', error: 'the approval is no longer waiting for an answer' }));
  }
  return retired;
}
