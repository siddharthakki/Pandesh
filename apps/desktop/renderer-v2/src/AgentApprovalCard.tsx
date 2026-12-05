/**
 * Build 276: the one approval card for a worker agent, used on the Room task, in Work › Needs you and in the Chat mission dock.
 * Allow starts exactly this agent for exactly this task; Don't allow ends the task and nothing else runs in its place.
 */
import { useState } from 'react';
import { approvalLine, decideAgentApproval, type BridgeApproval } from './agentApprovals';

export function AgentApprovalCard({ approval: a, compact = false, origin = 'Asked from the Room or ChatGPT' }: { approval: BridgeApproval; compact?: boolean; origin?: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [override, setOverride] = useState(false);
  const [open, setOpen] = useState(!compact);
  const decide = async (decision: 'approve' | 'refuse') => {
    setBusy(true); setNote(null);
    const r = await decideAgentApproval(a, decision, override);
    setNote({ text: r.text, error: !r.ok }); setBusy(false);
  };
  const confidential = a.sensitivity === 'confidential';
  return (
    <section className={`mission bridge attention approval-card${compact ? ' compact' : ''}`} aria-label={`Approval needed: ${a.agentLabel} for this task`}>
      <header className="mission-head">
        <span className="mission-toggle">
          <span className="dot attention" aria-hidden="true" />
          <span className="mission-title"><strong>Allow {a.agentLabel} to work on this task?</strong><span className="mission-objective">{compact ? approvalLine(a) : `${origin} · nothing has been sent yet`}</span></span>
        </span>
      </header>
      <div className="mission-body">
        {open ? (
          <dl className="approval-facts">
            <dt>Agent</dt><dd>{a.agentLabel}{a.model ? ` (${a.model})` : ''}</dd>
            <dt>Receives your data</dt><dd>{a.provider}</dd>
            <dt>Project</dt><dd>{a.project ? `${a.project.name} · branch ${a.project.branch} at ${a.project.commit}` : 'none (an empty isolated workspace)'}</dd>
            <dt>What it may do</dt><dd>{a.accessLevel}</dd>
            <dt>What leaves this PC</dt><dd><ul>{a.exposure.map((line, i) => <li key={i}>{line}</li>)}</ul></dd>
            <dt>Task</dt><dd><pre className="approval-instruction">{a.instruction}</pre></dd>
          </dl>
        ) : (
          <button type="button" className="btn small link" onClick={() => setOpen(true)}>Details: what it may do and what leaves this PC</button>
        )}
        <p className="mission-summary">For this task only · expires {new Date(a.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. If you don't allow it, the task stops and no other agent is tried.</p>
        {confidential && (
          <label className="approval-override"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> This task looks confidential ({a.sensitivityReasons.join(', ')}). I confirm sending it to {a.provider}.</label>
        )}
        {note && <p className={`mission-note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>{note.text}</p>}
        {!note?.text.startsWith('Allowed') && !note?.text.startsWith('Not allowed') && (
          <div className="mission-approval-actions">
            <button type="button" className="btn primary small" disabled={busy || (confidential && !override)} onClick={() => void decide('approve')}>Allow {a.agentLabel}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => void decide('refuse')}>Don't allow</button>
          </div>
        )}
      </div>
    </section>
  );
}
