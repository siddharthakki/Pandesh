/** Build 276: pure helpers for worker-agent approval cards (no app bridge here, so tests and the Stage model can use them). */

/** An agent waiting for the owner. Everything needed to decide is here, from Core's own record. */
export interface BridgeApproval {
  requestId: string; taskId: string; executor: string; agentLabel: string; provider: string; model: string | null;
  project: { name: string; branch: string; commit: string; access: string; uncommittedFiles: number } | null;
  accessLevel: string; exposure: string[]; instruction: string; sensitivity: 'normal' | 'confidential'; sensitivityReasons: string[];
  includeContext: boolean; requestedBy: string; requestedAt: string; expiresAt: string;
}

/** True when the card holds something a one-click decision should not cover (the owner opens the full card in Work instead). */
export function needsFullCard(a: BridgeApproval): boolean { return a.sensitivity === 'confidential'; }

/** Where the work runs, in a few words. */
export function whereItRuns(a: BridgeApproval): string {
  return /^this PC\b/.test(a.provider) ? 'runs on this PC' : `sends data to ${a.provider.replace(/ \(.*\)$/, '')}`;
}

/** One line for small surfaces (Stage card, Room task): what, where, how far. */
export function approvalLine(a: BridgeApproval): string {
  const what = a.project ? `${a.accessLevel.startsWith('Read-only') ? 'read-only look at' : 'work in a private copy of'} ${a.project.name}` : 'answer only, no project shared';
  return `${a.agentLabel}: ${what} · ${whereItRuns(a)}`;
}

/**
 * Build 326: Core's or the host's refusal of a decision, in plain words. A card that expired, was replaced or was decided
 * elsewhere a moment ago is told as that; the internal wording ("no pending Core approval to resolve", "approval id does not
 * match the pending Core gate", "… is stale for attempt …") is never shown. Anything else is returned unchanged.
 */
const STALE_APPROVAL = /no longer pending|not pending|no longer actionable|already resolved|no pending (?:core )?approval|does not match the pending|approval id does not match|is stale for attempt|revision mismatch|lifecycle envelope mismatch|attempt mismatch|gate mismatch|digest mismatch|frozen-context hash mismatch|no longer matches the attempt|is terminal; approval cannot|not found|expired/i;
export function approvalRefusalText(message: string, agentLabel?: string): string {
  if (!STALE_APPROVAL.test(message)) return `Not recorded: ${message}`;
  return `This card is no longer waiting (it expired or was already decided). ${agentLabel ? `Nothing was sent to ${agentLabel}.` : 'Nothing was approved.'}`;
}
