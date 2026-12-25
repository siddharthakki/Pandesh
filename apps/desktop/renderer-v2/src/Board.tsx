import React, { useEffect, useRef, useState } from 'react';
import { useFocusTarget, type FocusRequest } from './focusTarget';
import { api, errorText, onDesktopEvent, type QueuedCommand, type Snapshot, type TaskRow } from './bridge';
import { Icon, elapsed, timeOf } from './ui';
import { ageText, columnOf, isStaleWorker, needsYouCount as countNeeds, shortReason, type Column } from './boardModel';
import { AgentApprovalCard } from './AgentApprovalCard';
import { loadAgentApprovals, onAgentApprovalsChanged, type BridgeApproval } from './agentApprovals';
import { BOARD_COLUMNS, type BoardShow } from './placesModel';
import { isWorkerTask, normalizeWorker, type BridgeActivityItem } from './Missions';
import { WorkerPanels } from './MissionControlPane';
import { workersInWork } from './workerModel';
import { dueWords, splitOpenItems, type OpenItem } from './openItemsModel';

/** A worker task (Claude Code, OpenCode…) that failed or waits for review, as Core records it. */
export interface WorkerAttention {
  storyId: string; title: string; agent: string; state: 'failed' | 'awaiting_review'; reason: string; since: string;
  conversationId: string | null; timeline: Array<{ at: string; event: string; text: string }>; canRetry: boolean;
}

export interface Overview { data: { tasks: TaskRow[]; queued: QueuedCommand[]; workers?: WorkerAttention[]; workerTasks?: BridgeActivityItem[]; approvals?: BridgeApproval[]; openItems?: OpenItem[] } | null; error: string | null; loadedAt: number | null; refresh: () => void }

/** Core's task overview, refreshed on Core events (coalesced) and every 5 s. */
export function useTaskOverview(): Overview {
  const [data, setData] = useState<Overview['data']>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const pending = useRef(false);
  const refresh = () => {
    if (pending.current) return;
    pending.current = true;
    setTimeout(async () => {
      pending.current = false;
      try {
        // A failed worker task is told to its chat once; this is where it stays visible until someone acts on it.
        const [tasks, workers, workerTasks, approvals, openItems] = await Promise.all([
          api.getTaskOverview(),
          api.household('workerAttention').then((r) => ((r as { items?: WorkerAttention[] } | null)?.items ?? [])).catch(() => [] as WorkerAttention[]),
          // The worker tasks themselves (Claude Code, OpenCode…): their execution details are shown here, not in the chat.
          api.household('bridgeActivity').then((r) => ((r as { items?: BridgeActivityItem[] } | null)?.items ?? []).filter(isWorkerTask).map(normalizeWorker)).catch(() => [] as BridgeActivityItem[]),
          // Build 276: worker agents waiting for the owner's Allow (asked from the Room or ChatGPT).
          loadAgentApprovals(),
          api.household('openItems').then((r) => ((r as { items?: OpenItem[] } | null)?.items ?? [])).catch(() => [] as OpenItem[]),
        ]);
        setData({ ...tasks, workers, workerTasks, approvals, openItems }); setError(null); setLoadedAt(Date.now());
      } catch (err) { setError(errorText(err)); }
    }, 120);
  };
  useEffect(() => {
    refresh();
    const off = onDesktopEvent((e) => { if (e.kind !== 'token') refresh(); });
    const t = setInterval(refresh, 5000);
    const offApprovals = onAgentApprovalsChanged(refresh);
    return () => { off(); offApprovals(); clearInterval(t); };
  }, []);
  return { data, error, loadedAt, refresh };
}

export function needsYouCount(tasks: TaskRow[], snapshot: Snapshot | null): number {
  return countNeeds(tasks, Boolean(snapshot?.pendingApproval || snapshot?.pendingImageApproval || snapshot?.pendingWeatherApproval));
}

const COLUMNS: Array<{ id: Column; label: string }> = [
  { id: 'needs', label: 'Needs you' },
  { id: 'running', label: 'Running' },
  { id: 'queued', label: 'Queued' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed or stopped' },
];

function blockedReason(t: TaskRow): string {
  if (t.interrupted || ((t.status === 'running' || t.status === 'validating') && !t.live)) return 'The worker holding this task is gone; it is not making progress.';
  if (t.status === 'recovery_required') return 'Needs recovery before it can continue.';
  if (t.status === 'paused') return 'Paused.';
  return t.failureReason ?? 'Blocked.';
}

export function Board({ overview, narrow, show, onOpenPalette, onOpenConversation, focus }: { overview: Overview; narrow: boolean; /** Which half of the board: tasks still open, or tasks that ended. Absent: all six columns. */ show?: BoardShow; onOpenPalette: () => void; onOpenConversation: (id: string) => void; /** Room #395: show this item (a Stage card or row). */ focus?: FocusRequest | null }) {
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => setGone(null), [focus?.n]);
  useFocusTarget(focus, Boolean(overview.data), () => setGone('That item is no longer on the board. It may have been closed or cleared.'));
  const columns = show ? COLUMNS.filter((c) => BOARD_COLUMNS[show].includes(c.id)) : COLUMNS;
  const [notes, setNotes] = useState<Record<string, string>>({});
  // While Core is not answering, the last read is history, not live state:
  // nothing may still claim to be running.
  const stale = Boolean(overview.error);
  const tasks = (overview.data?.tasks ?? []).map((t) => (stale ? { ...t, live: false, cancellable: false } : t));
  const queued = overview.data?.queued ?? [];
  const byCol = (c: Column) => tasks.filter((t) => columnOf(t) === c);

  const stop = async (t: TaskRow) => {
    try {
      const r = await api.cancelTask(t.attemptId);
      setNotes((n) => ({ ...n, [t.attemptId]: r.requested ? 'Stop requested — waiting for Core to confirm.' : 'Core says it can no longer be stopped.' }));
    } catch (err) { setNotes((n) => ({ ...n, [t.attemptId]: errorText(err) })); }
    overview.refresh();
  };
  /** Reminders and promises are done or cancelled; work that is over leaves the lists. Its chat and its record stay. */
  const [closing, setClosing] = useState(false);
  const [closeNote, setCloseNote] = useState<string | null>(null);
  const close = async (ids: string[], how: 'done' | 'cancel', said: string) => {
    setClosing(true); setCloseNote(null);
    try {
      const r = await api.household('itemsClose', { ids, how }) as { closed: string[]; refused: Array<{ reason: string }> };
      setCloseNote(r.refused.length ? `${r.closed.length ? `${said} ` : ''}${r.refused.length === 1 ? r.refused[0]!.reason : `${r.refused.length} could not be closed: ${r.refused[0]!.reason}`}` : said);
    } catch (err) { setCloseNote(`Not closed: ${errorText(err)}`); }
    setClosing(false); overview.refresh();
  };
  const workers = overview.data?.workers ?? [];
  const workerWork = workersInWork(overview.data?.workerTasks ?? []);
  const [workerNow, setWorkerNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setWorkerNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  // What a retry did, remembered with the failure it was pressed on: when the task comes back with a NEW failure, the
  // card says the retry failed again instead of repeating "retry started" beside the new reason.
  const [retried, setRetried] = useState<Record<string, { since: string; text: string }>>({});
  const retryNote = (w: WorkerAttention): string | null => {
    const r = retried[w.storyId];
    if (!r) return null;
    return r.since === w.since ? r.text : `You retried this; the worker failed again at ${timeOf(w.since)}. The reason above is the new one.`;
  };
  const retryWorker = async (w: WorkerAttention) => {
    const note = (text: string) => setRetried((n) => ({ ...n, [w.storyId]: { since: w.since, text } }));
    note('Retry requested…');
    try {
      // Core says what really happened: started, recorded but not started yet, or nothing changed.
      const r = await api.household('devStoryRetry', { storyId: w.storyId }) as { detail?: string } | null;
      note(r?.detail ?? 'Retry requested.');
    } catch (err) { note(`Retry was refused: ${errorText(err)}`); }
    overview.refresh();
  };
  /** Build 276: done with a stopped worker task; Core records it like a person's stop, so it leaves Needs you everywhere. */
  const closeWorker = async (w: WorkerAttention) => {
    try { const r = await api.household('devStoryClose', { storyId: w.storyId }) as { detail?: string } | null; setRetried((n) => ({ ...n, [w.storyId]: { since: w.since, text: r?.detail ?? 'Closed.' } })); }
    catch (err) { setRetried((n) => ({ ...n, [w.storyId]: { since: w.since, text: `Not closed: ${errorText(err)}` } })); }
    overview.refresh();
  };
  const resume = async (t: TaskRow) => {
    try { await api.resumeTask(t.attemptId); setNotes((n) => ({ ...n, [t.attemptId]: 'Resume requested.' })); } catch (err) { setNotes((n) => ({ ...n, [t.attemptId]: errorText(err) })); }
    overview.refresh();
  };

  // Build 263 "Simple Pandesh": one stacked list. Empty groups are left out, worker tasks waiting over a week go to a
  // collapsed "Older" group, and each card says its state in one line with the reason's first sentence ("Why" for more).
  const now = workerNow;
  const freshWorkers = workers.filter((w) => !isStaleWorker(w, now));
  const oldWorkers = workers.filter((w) => isStaleWorker(w, now));
  const approvals = overview.data?.approvals ?? [];
  const reason = (text: string | null | undefined, cls = 'failure') => {
    const r = shortReason(text);
    if (!r.short) return null;
    return r.more
      ? <details className="why"><summary className={cls}>{r.short} <span className="muted">Why</span></summary><span className="evidence" style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{String(text)}</span></details>
      : <span className={cls}>{r.short}</span>;
  };
  const workerCard = (w: WorkerAttention) => (
    <article key={w.storyId} className="card needs-you" data-story-id={w.storyId} data-status={w.state}>
      <span className="title clamp-2">{w.title || 'Worker task'}</span>
      <span className="meta"><span>{w.state === 'failed' ? 'Stopped' : 'Waiting for your review'} · {ageText(w.since, now)}</span><span>· {w.agent}</span></span>
      {reason(w.reason)}
      {retryNote(w) && <span className="meta" role="status">{retryNote(w)}</span>}
      <div className="actions">
        {w.canRetry && w.state === 'failed' && <button type="button" className="btn small" onClick={() => void retryWorker(w)}>Retry</button>}
        {w.state === 'failed' && <button type="button" className="btn small" title="You're done with it: it leaves Needs you. Retry still works later." onClick={() => void closeWorker(w)}>Close task</button>}
        {w.conversationId && <button type="button" className="btn small" onClick={() => onOpenConversation(w.conversationId!)}>{w.state === 'failed' ? 'Open chat' : 'Review in chat'}</button>}
      </div>
    </article>
  );
  const groupSize = (c: Column) => byCol(c).length + (c === 'queued' ? queued.length : 0) + (c === 'needs' ? freshWorkers.length + approvals.length : 0)
    + (c === 'running' ? workerWork.running.length : c === 'completed' ? workerWork.completed.length : c === 'failed' ? workerWork.failed.length : 0);
  const shownColumns = columns.filter((c) => groupSize(c.id) > 0);
  const isOver = (t: TaskRow) => ['completed', 'failed', 'blocked'].includes(columnOf(t)) && !t.live;
  const over = columns.flatMap((c) => [...byCol(c.id).filter(isOver).map((t) => t.attemptId), ...(c.id === 'completed' ? workerWork.completed : c.id === 'failed' ? workerWork.failed : []).map((w) => w.id)]);
  const openItems = show === 'completed' ? { soon: [], later: [] } : splitOpenItems(overview.data?.openItems ?? [], now);
  const openCard = (i: OpenItem) => (
    <article key={i.id} className="card" data-open-item={i.id}>
      <span className="title clamp-2">{i.title}</span>
      <span className="meta"><span>{i.kind === 'reminder' ? 'Reminder' : 'Promise'} · {dueWords(i, now)}</span></span>
      {i.detail && i.detail !== i.title && <span className="meta">{shortReason(i.detail).short}</span>}
      <div className="actions">
        <button type="button" className="btn small" disabled={closing} onClick={() => void close([i.id], 'done', 'Done.')}>Done</button>
        <button type="button" className="btn small" disabled={closing} onClick={() => void close([i.id], 'cancel', 'Cancelled.')}>Cancel {i.kind}</button>
      </div>
    </article>
  );

  return (
    <>
      <div className="topbar">
        <span className="title" style={{ color: 'var(--ink)', fontWeight: 600 }} title={overview.loadedAt ? `From Core task records, updated ${timeOf(new Date(overview.loadedAt).toISOString())}` : undefined}>{show === 'completed' ? 'Tasks that ended' : show === 'active' ? 'Tasks still open' : 'Board'}</span>
        {/* In the bar, so that nothing below moves under the next click. */}
        <span className="grow" role="status" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>{closeNote}</span>
        {over.length > 1 && <button type="button" className="btn small" disabled={closing || stale} title="Takes everything that is over off this page. Chats and results stay." onClick={() => void close(over, 'cancel', `${over.length} closed. Their chats are still there.`)}>Clear {over.length} that ended</button>}
        <button type="button" className="search-btn" title="Search everything (Ctrl K)" onClick={onOpenPalette}><Icon name="search" size={16} /><span>Search</span>{!narrow && <kbd>Ctrl K</kbd>}</button>
      </div>
      <div className="board">
        {gone && <p className="board-gone" role="status">{gone}</p>}
        {overview.error && <div className="notice error" role="alert" style={{ marginBottom: 12 }}>Could not read tasks from Core: {overview.error} Showing the last known state; nothing below is confirmed as running.</div>}
        {!overview.data && !overview.error && <div className="notice" role="status">Reading tasks from Core…</div>}
        {overview.data && shownColumns.length === 0 && openItems.soon.length + openItems.later.length === 0 && <p className="muted" role="status">{show === 'completed' ? 'Nothing has ended yet.' : 'Nothing open right now.'}</p>}
        {overview.data && (
          <div className="columns stacked">
            {shownColumns.map((c) => {
              const items = byCol(c.id);
              const extra = c.id === 'queued' ? queued : [];
              const waiting = c.id === 'needs' ? freshWorkers : [];
              const workerCards = c.id === 'running' ? workerWork.running : c.id === 'completed' ? workerWork.completed : c.id === 'failed' ? workerWork.failed : [];
              return (
                <section key={c.id} className="column" aria-label={c.label}>
                  <h2>{c.label} <span className="count">{groupSize(c.id)}</span></h2>
                  <WorkerPanels items={workerCards} now={workerNow} onChanged={overview.refresh} />
                  {c.id === 'needs' && approvals.map((a) => <AgentApprovalCard key={a.requestId} approval={a} compact />)}
                  {waiting.map(workerCard)}
                  {items.map((t) => (
                    <article key={t.attemptId} className={`card${c.id === 'needs' ? ' needs-you' : ''}`} data-attempt-id={t.attemptId} data-status={t.status}>
                      <span className="title clamp-2">{t.title || 'Untitled task'}</span>
                      <span className="meta" title={[t.worker, t.model].filter(Boolean).join(' · ')}>
                        <span>{c.id === 'running' ? `Running · ${elapsed(t.elapsedMs)}` : c.id === 'completed' ? `Done · ${ageText(t.completedAt, now)}` : c.id === 'failed' ? `${t.status === 'cancelled' ? 'Stopped' : 'Did not finish'} · ${ageText(t.completedAt, now)}` : c.id === 'needs' ? `Waiting for your OK · ${ageText(t.createdAt, now)}` : `${c.id === 'queued' ? 'Queued' : 'Stuck'} · ${ageText(t.lastEventAt ?? t.createdAt, now)}`}</span>
                      </span>
                      {c.id === 'running' && t.activity && t.activity.toLowerCase() !== t.status && <span className="evidence">{shortReason(t.activity, 100).short}</span>}
                      {c.id === 'blocked' && (stale && ['running', 'validating', 'cancelling'].includes(t.status)
                        ? <span className="failure">Core is not answering; status unknown until it reconnects.</span>
                        : reason(blockedReason(t)))}
                      {c.id === 'failed' && t.failureReason && reason(t.failureReason)}
                      {t.receipt && <span className="evidence" title="The job receipt for this task">{t.receipt.line}</span>}
                      {notes[t.attemptId] && <span className="meta" role="status">{notes[t.attemptId]}</span>}
                      <div className="actions">
                        {t.conversationId && <button type="button" className="btn small" onClick={() => onOpenConversation(t.conversationId!)}>{c.id === 'needs' ? 'Review in chat' : c.id === 'failed' || c.id === 'blocked' ? 'View details' : c.id === 'completed' ? 'Open result' : 'Open chat'}</button>}
                        {isOver(t) && <button type="button" className="btn small" disabled={closing || stale} title="Takes it off this page. The chat stays." onClick={() => void close([t.attemptId], 'cancel', 'Closed. The chat is still there.')}>Close</button>}
                        {t.cancellable && !t.cancelRequestedAt && !isOver(t) && <button type="button" className="btn small" onClick={() => void stop(t)}>Stop</button>}
                        {t.cancelRequestedAt && c.id !== 'failed' && <span className="meta">Stop requested {timeOf(t.cancelRequestedAt)}</span>}
                        {(t.resumable || t.status === 'recovery_required' || t.interrupted) && <button type="button" className="btn small" onClick={() => void resume(t)}>Resume</button>}
                      </div>
                    </article>
                  ))}
                  {extra.map((q) => (
                    <article key={q.id} className="card" data-command-id={q.id}>
                      <span className="title">{String(q.instruction ?? q.title ?? 'Queued command')}</span>
                      <span className="meta">Command queue{q.state ? ` · ${String(q.state)}` : ''}</span>
                      <div className="actions"><button type="button" className="btn small" onClick={() => { void api.skipCommand(q.id).then(() => overview.refresh()).catch((err) => setCloseNote(`Not cancelled: ${errorText(err)}`)); }}>Cancel</button></div>
                    </article>
                  ))}
                </section>
              );
            })}
            {openItems.soon.length > 0 && (
              <section className="column" aria-label="Reminders and promises">
                <h2>Reminders and promises <span className="count">{openItems.soon.length}</span></h2>
                {openItems.soon.map(openCard)}
              </section>
            )}
            {openItems.later.length > 0 && (
              <details className="column older" aria-label="Later reminders and promises">
                <summary><h2 style={{ display: 'inline-flex' }}>Later <span className="count">{openItems.later.length}</span></h2></summary>
                {openItems.later.map(openCard)}
              </details>
            )}
            {oldWorkers.length > 0 && show !== 'completed' && (
              <details className="column older" aria-label="Older tasks">
                <summary><h2 style={{ display: 'inline-flex' }}>Older <span className="count">{oldWorkers.length}</span></h2></summary>
                {oldWorkers.map(workerCard)}
              </details>
            )}
          </div>
        )}
      </div>
    </>
  );
}
