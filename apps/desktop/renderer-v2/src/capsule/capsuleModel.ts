/** Task Capsule: the one state word a capsule shows, computed from the same snapshot every window reads. */
import type { Snapshot } from '../bridge';
import { excerpt, type SelectionRef } from '../../../../../core/shared/selectionRef';

export type CapsuleStateKind = 'idle' | 'working' | 'needs' | 'done' | 'failed' | 'stopped';

export const CAPSULE_STATE_WORD: Record<CapsuleStateKind, string> = {
  idle: 'Idle', working: 'Working…', needs: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped',
};

type SnapshotLike = Pick<Snapshot, 'running' | 'awaitingApproval' | 'activeConversationId' | 'lastTurnOutcome'> & { pendingApproval?: { conversationId?: string } | null };

/**
 * Core runs one turn at a time, so "the active conversation" is the one the live or last turn belongs to. A capsule
 * shows a state only for its own conversation; a new chat that has no conversation yet is idle.
 */
export function capsuleState(snapshot: SnapshotLike | null | undefined, conversationId: string | null): CapsuleStateKind {
  if (!snapshot || !conversationId) return 'idle';
  const mine = snapshot.activeConversationId === conversationId;
  const approvalFor = snapshot.pendingApproval?.conversationId;
  if (snapshot.awaitingApproval && (approvalFor ? approvalFor === conversationId : mine)) return 'needs';
  if (snapshot.running && mine) return 'working';
  if (mine && snapshot.lastTurnOutcome === 'completed') return 'done';
  if (mine && snapshot.lastTurnOutcome === 'failed') return 'failed';
  if (mine && snapshot.lastTurnOutcome === 'cancelled') return 'stopped';
  return 'idle';
}

/** What one Magic Wand chip says: the file or folder name, or the first ~60 characters of the selected text. */
export function chipLabel(ref: SelectionRef): string {
  return ref.kind === 'text' ? excerpt(ref.text ?? ref.name, 60) : ref.name;
}

/** The small note under a chip, when there is one. */
export function chipNote(ref: SelectionRef): string {
  if (ref.kind === 'folder') return 'folders are listed, not attached';
  if (ref.kind === 'text' && ref.meta.truncated) return 'cut to the first 8000 characters';
  return '';
}

/** The title a capsule gets from its chat: the first message, at most 60 characters. */
export function capsuleTitle(text: string | null | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 59).trimEnd()}…` : t;
}
