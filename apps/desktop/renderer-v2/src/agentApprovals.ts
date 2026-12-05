/**
 * Build 276: approval cards for worker agents (OpenCode, Claude Code…) asked for from the Room or ChatGPT.
 *
 * Until 276 these cards were drawn only by the Chat mission dock, which the current Home does not show: the owner never saw them and
 * they expired unanswered. Now the Room task, Work › Needs you and the Stage all show the same card from Core's one list
 * (GET /v1/bridge/approvals), and a decision made in any of them is announced so every other place reloads at once.
 */
import { api, errorText } from './bridge';
import { approvalLine, needsFullCard, whereItRuns, type BridgeApproval } from './agentApprovalModel';

export { approvalLine, needsFullCard, whereItRuns, type BridgeApproval };

const CHANGED = 'pandesh:agent-approvals-changed';

/** Core's list of cards still waiting (an older Core without the list: none). */
export async function loadAgentApprovals(): Promise<BridgeApproval[]> {
  try { return ((await api.household('bridgeApprovals')) as { approvals?: BridgeApproval[] } | null)?.approvals ?? []; } catch { return []; }
}

/** Every place that shows a card reloads when any of them decides one. */
export function onAgentApprovalsChanged(cb: () => void): () => void {
  window.addEventListener(CHANGED, cb);
  return () => window.removeEventListener(CHANGED, cb);
}

/** Records the owner's decision in Core and tells every surface. Returns the line to show; Core's refusal is told plainly. */
export async function decideAgentApproval(a: BridgeApproval, decision: 'approve' | 'refuse', confidentialOverride = false): Promise<{ ok: boolean; text: string }> {
  try {
    await api.household('bridgeApprove', { id: a.taskId, requestId: a.requestId, decision, confidentialOverride });
    return { ok: true, text: decision === 'approve' ? `Allowed. ${a.agentLabel} is starting on this task only.` : `Not allowed. Nothing was sent to ${a.agentLabel} and the task was stopped.` };
  } catch (err) {
    const msg = errorText(err);
    // The card expired or was decided elsewhere a moment ago: say what that means instead of Core's internal wording.
    if (/no longer pending|not pending|expired/i.test(msg)) return { ok: false, text: `This card is no longer waiting (it expired or was already decided). Nothing was sent to ${a.agentLabel}.` };
    return { ok: false, text: `Not recorded: ${msg}` };
  } finally {
    window.dispatchEvent(new Event(CHANGED));
  }
}
