import React, { useState } from 'react';
import {
  stampKind, stampLabel, stampClass, formatDuration, formatTokens,
  visibleOps, hasPartial, shareable, stateWords, dimensionLines, retryEligible, showsReceipt, durationWords, type Receipt, type ReceiptLike,
} from './receiptModel';

interface Props { receipt: Receipt; onReviewDiff?: () => void; onUndo?: () => void; onShare?: () => void; onNext?: () => void;
  /** In the chat: the result only (state, what was not done, what next); the evidence opens in Activity. */
  onDetails?: () => void; }

export function OutcomeReceipt({ receipt, onReviewDiff, onUndo, onShare, onNext, onDetails }: Props) {
  const kind = stampKind(receipt.status);
  const ops = visibleOps(receipt);
  const [confirmShare, setConfirmShare] = useState(false);
  const handleShare = () => {
    // One sanitized text (receiptModel.shareable): structured fields only, no free text. The clipboard is written here unless
    // the caller takes over; an empty caller no longer swallows the click.
    if (onShare) onShare(); else if (navigator.clipboard) void navigator.clipboard.writeText(shareable(receipt));
    setConfirmShare(false);
  };
  if (onDetails) {
    return (
      <div className="receipt compact" role="article" aria-label={`Outcome receipt: ${receipt.objective}`}>
        <div className="stamp-row"><span className={`stamp ${stampClass(kind)}`}>{stampLabel(kind)}</span></div>
        <div className="objective serif">{receipt.objective}</div>
        {hasPartial(receipt) && (
          <div className="not-changed"><strong>Not completed</strong><ul>{receipt.partialOrFailed.map((p, i) => <li key={i}>step {p.step}: {p.status} — {p.reason}</li>)}</ul></div>
        )}
        {receipt.verifiedOutputs.length === 0 && <div className="muted">Not checked: Pandesh has no tool record backing this result.</div>}
        {receipt.nextAction && <div className="muted">{receipt.nextAction}</div>}
        <div className="actions"><button type="button" className="btn link small" onClick={onDetails}>Details</button></div>
      </div>
    );
  }
  return (
    <div className="receipt" role="article" aria-label={`Outcome receipt: ${receipt.objective}`}>
      <div className="stamp-row">
        <span className={`stamp ${stampClass(kind)}`}>{stampLabel(kind)}</span>
        <span className="muted" style={{ fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
          {receipt.completedAt ? new Date(receipt.completedAt).toLocaleString() : ''} · {formatDuration(receipt.durationMs)}
        </span>
      </div>
      <div className="objective serif">{receipt.objective}</div>
      {receipt.nextAction && <div className="muted" style={{ fontSize: '13px', marginBottom: '12px' }}>{receipt.nextAction}</div>}

      <div className="h3">Operations performed</div>
      <div className="ops">
        {ops.map((o) => (
          <div className="op" key={o.label}><span className="n">{o.count}</span> {o.label}</div>
        ))}
        {ops.length === 0 && <div className="muted" style={{ fontSize: '13px' }}>No operations recorded.</div>}
      </div>
      <div className="muted" style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', marginBottom: '8px' }}>
        Counts are tool-observed. "files written" counts write calls, not necessarily committed changes.
      </div>

      {receipt.artifacts.length > 0 && (
        <>
          <div className="h3">Artifacts</div>
          <div className="artifacts">
            {receipt.artifacts.map((a, i) => (
              <span className="artifact" key={i}>{a.kind === 'file' ? '{}' : ' '} {a.path.split(/[\\/]/).pop()}</span>
            ))}
          </div>
        </>
      )}

      {receipt.verifiedOutputs.length > 0 && (
        <>
          <div className="h3">Verified outputs</div>
          {receipt.verifiedOutputs.map((v, i) => (
            <div className="evidence-row" key={i}><span>{v.label}</span><span className={`level ${v.level}`}>{v.level}</span></div>
          ))}
          <div className="muted" style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', marginTop: '4px' }}>
            observed = Core saw the output · checked = Core re-ran/re-statted · reviewed = independent Reviewer.
          </div>
        </>
      )}
      {receipt.verifiedOutputs.length === 0 && (
        <div className="muted" style={{ fontSize: '12px', marginTop: '8px' }}>
          No verified outputs recorded. Core did not observe a backing tool call for this mission's claims.
        </div>
      )}

      {hasPartial(receipt) && (
        <>
          <div className="h3" style={{ color: 'var(--danger-ink)', marginTop: '12px' }}>Not completed</div>
          <div className="not-changed">
            <ul>
              {receipt.partialOrFailed.map((p, i) => (
                <li key={i}>step {p.step}: {p.status} — {p.reason}</li>
              ))}
            </ul>
          </div>
        </>
      )}

      <div className="meta-row">
        <span>Model: {receipt.model ?? '—'}</span>
        <span>Provider: {receipt.provider ?? '—'}</span>
        <span>Approvals used: {receipt.approvalsUsed}</span>
        <span>{formatTokens(receipt.tokens)}</span>
        {receipt.independentlyReviewed && <span>Independently reviewed</span>}
      </div>

      <div className="h3">Next action</div>
      <div className="muted" style={{ fontSize: '13px', marginBottom: '10px' }}>{receipt.nextAction ?? 'No further action recorded.'}</div>

      <div className="actions">
        {/* Directive P7: no control without a working action. Review diff and Undo appear only when their handler exists. */}
        {onReviewDiff && <button className="btn btn-ghost" onClick={onReviewDiff}>Review diff</button>}
        {receipt.undoAvailable && onUndo && <button className="btn btn-ghost" onClick={onUndo}>{receipt.undoHint ?? 'Undo'}</button>}
        {!confirmShare
          ? <button className="btn btn-ghost" onClick={() => setConfirmShare(true)}>Share (sanitized)</button>
          : <span style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
              <span className="muted" style={{ fontSize: '11px' }}>Copy sanitized summary?</span>
              <button className="btn btn-primary" style={{ fontSize: '12px', padding: '4px 8px' }} onClick={handleShare}>Copy</button>
              <button className="btn btn-ghost" style={{ fontSize: '12px', padding: '4px 8px' }} onClick={() => setConfirmShare(false)}>Cancel</button>
            </span>}
      </div>
      <div className="muted" style={{ fontSize: '10px', marginTop: '10px', fontFamily: 'var(--font-mono)' }}>
        Share copies only structured fields (counts, status, model, duration, evidence levels). Free-text fields (objective, next action) are excluded. Confirm before copying.
      </div>
    </div>
  );
}
/** A turn receipt as the chat shows it under a reply: one summary line, the four dimensions, evidence and the controls that have a handler. */
export interface TurnReceiptHandlers {
  onOpen?: (path: string, reveal: boolean) => void;
  onRecheck?: () => void;
  onExport?: () => void;
  onCopy?: () => void;
  /** Retry incomplete work; shown only for PARTIAL, FAILED and UNVERIFIED turns. */
  onRetry?: () => void;
}

const leaf = (p: string) => p.split(/[\\/]/).pop() || p;

export function TurnReceiptCard({ receipt, handlers, note, onDetails, defaultOpen }: { receipt: ReceiptLike; handlers: TurnReceiptHandlers; note?: string | null;
  /** In the chat: the state and anything that went wrong or was not checked; the rest opens in Activity. */
  onDetails?: () => void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  if (!showsReceipt(receipt.state)) return null;
  const lines = dimensionLines(receipt);
  const e = receipt.evidence;
  const created = e.filesCreated ?? []; const modified = e.filesModified ?? [];
  const checks = receipt.dimensions.correctness.checks;
  const missing = [...(e.deliverables?.missing ?? []), ...(e.unfinished ?? [])];
  const extras = receipt.dimensions.scope.extras;
  const approvalsUsed = (e.approvals ?? []).filter((a) => a.status === 'approved').length;
  // Unchecked alone is not unfinished: retry is offered only when something failed, is missing or was not finished.
  const unfinished = receipt.dimensions.completion.result !== 'met' || receipt.dimensions.correctness.result === 'contradicted' || checks.some((c) => !c.ok) || missing.length > 0;
  const canRetry = retryEligible(receipt.state) && (receipt.state !== 'UNVERIFIED' || unfinished);
  const tone = receipt.state === 'VERIFIED' && !receipt.dimensions.correctness.notCompared ? 'verified' : receipt.state === 'FAILED' || receipt.state === 'CANCELLED' || receipt.state === 'BLOCKED' ? 'failed' : 'attention';
  if (onDetails) {
    const d = receipt.dimensions;
    const problems = [
      d.completion.result !== 'met' ? `${lines.completion}${d.completion.reason ? `: ${d.completion.reason}` : ''}` : '',
      // The stamp of an unchecked turn already says so.
      d.correctness.notCompared || (d.correctness.result !== 'confirmed' && !(receipt.state === 'UNVERIFIED' && d.correctness.result === 'not_checked')) ? lines.correctness : '',
      d.scope.result !== 'within' ? lines.scope : '',
      d.honesty.result === 'corrected' ? lines.honesty : '',
      ...checks.filter((c) => !c.ok).map((c) => `FAILED: ${c.name}${c.detail ? ` (${c.detail})` : ''}`),
      ...missing.map((m) => `Missing: ${m}`),
    ].filter(Boolean);
    return (
      <div className="receipt turn-receipt compact" role="group" aria-label={`Receipt: ${stateWords(receipt)}`} data-state={receipt.state}>
        <div className="stamp-row">
          <span className={`stamp ${tone}`}>{stateWords(receipt)}</span>
          <button type="button" className="btn link small" onClick={onDetails}>Details</button>
          {handlers.onOpen && (created.length + modified.length > 0) && <button type="button" className="btn small" onClick={() => handlers.onOpen!((created[0] ?? modified[0]), true)}>Open folder</button>}
          {handlers.onRetry && canRetry && <button type="button" className="btn small" onClick={handlers.onRetry}>Retry the unfinished work</button>}
        </div>
        {problems.length > 0 && <ul className="receipt-problems">{problems.slice(0, 8).map((p, i) => <li key={i}>{p}</li>)}{problems.length > 8 && <li>{problems.length - 8} more in Details</li>}</ul>}
        {note && <div className="muted" role="status">{note}</div>}
      </div>
    );
  }
  return (
    <div className="receipt turn-receipt" role="group" aria-label={`Receipt: ${stateWords(receipt)}`} data-state={receipt.state}>
      <div className="stamp-row">
        <span className={`stamp ${tone}`}>{stateWords(receipt)}</span>
        <span className="muted" style={{ fontSize: '12px' }}>{[lines.correctness, lines.scope, lines.honesty].join(' · ')}</span>
      </div>
      <button type="button" className="btn link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
      {open && (
        <div className="receipt-details">
          <ul className="muted" style={{ fontSize: '12px' }}>
            <li>Completion: {lines.completion}{receipt.dimensions.completion.reason ? ` (${receipt.dimensions.completion.reason})` : ''}</li>
            <li>Correctness: {lines.correctness}</li>
            <li>Scope: {lines.scope}</li>
            <li>Honesty: {lines.honesty}</li>
          </ul>
          {(created.length > 0 || modified.length > 0) && (
            <div className="artifacts">
              {created.map((p) => handlers.onOpen
                ? <button type="button" key={`c${p}`} className="artifact btn link small" title={p} onClick={() => handlers.onOpen!(p, false)}>Created: {leaf(p)}</button>
                : <span key={`c${p}`} className="artifact" title={p}>Created: {leaf(p)}</span>)}
              {modified.map((p) => handlers.onOpen
                ? <button type="button" key={`m${p}`} className="artifact btn link small" title={p} onClick={() => handlers.onOpen!(p, false)}>Changed: {leaf(p)}</button>
                : <span key={`m${p}`} className="artifact" title={p}>Changed: {leaf(p)}</span>)}
            </div>
          )}
          {checks.length > 0 && (
            <ul style={{ fontSize: '12px' }}>{checks.slice(0, 12).map((c, i) => <li key={i}>{c.ok ? 'Passed' : 'FAILED'}: {c.name}{c.detail ? ` (${c.detail})` : ''}</li>)}</ul>
          )}
          {missing.length > 0 && <div className="not-changed"><strong>Missing</strong><ul>{missing.slice(0, 8).map((m, i) => <li key={i}>{m}</li>)}</ul></div>}
          {extras.length > 0 && <div className="not-changed"><strong>Outside your request</strong><ul>{extras.slice(0, 8).map((x, i) => <li key={i}>{x.kind === 'read' ? 'Read' : x.kind === 'modify' ? 'Changed' : x.kind === 'create' ? 'Made' : 'Did'} {x.target ? leaf(x.target) : x.tool}: {x.reason}</li>)}</ul></div>}
          <div className="meta-row">
            <span>Model: {[e.model, e.provider].filter(Boolean).join(' · ') || '—'}</span>
            <span>Time: {durationWords(e.durationMs) || '—'}</span>
            <span>Approvals used: {approvalsUsed}</span>
          </div>
        </div>
      )}
      {note && <div className="muted" role="status" style={{ fontSize: '12px' }}>{note}</div>}
      <div className="actions">
        {handlers.onOpen && (created.length + modified.length > 0) && <button type="button" className="btn small" onClick={() => handlers.onOpen!((created[0] ?? modified[0]), true)}>Open folder</button>}
        {handlers.onRecheck && (created.length + modified.length > 0) && <button type="button" className="btn small" onClick={handlers.onRecheck}>Re-run checks</button>}
        {handlers.onRetry && canRetry && <button type="button" className="btn small" onClick={handlers.onRetry}>Retry the unfinished work</button>}
        {handlers.onCopy && <button type="button" className="btn small" onClick={handlers.onCopy}>Copy report</button>}
        {handlers.onExport && <button type="button" className="btn small" onClick={handlers.onExport}>Export…</button>}
      </div>
    </div>
  );
}
