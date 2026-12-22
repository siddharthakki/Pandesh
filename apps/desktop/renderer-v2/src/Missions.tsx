import React, { useEffect, useRef, useState } from 'react';
import { api, errorText, onDesktopEvent } from './bridge';
import { elapsed } from './ui';
import { canContinue, describeStep, listProgressLine, missionHeadline, missionHeartbeatMs, missionProgress, visibleMissions, type MissionView, type StepView } from './missionModel';
import { WorkerPanels } from './MissionControlPane';
import { workersInChat } from './workerModel';
import { AgentApprovalCard } from './AgentApprovalCard';
import { loadAgentApprovals, onAgentApprovalsChanged, type BridgeApproval } from './agentApprovals';

export type { BridgeApproval };

/** One task relayed from the browser (Panda bridge), as Core's activity feed reports it. Same vocabulary as missions. */
export interface BridgeActivityItem {
  id: string; origin: { kind?: string; client: string; title: string | null; via: string | null }; instruction: string; executor: string | null;
  state: string; stateLabel: string; reason: string; progress: string | null; elapsedMs: number | null; heartbeatAgeMs: number | null;
  verification: string | null; conversationId: string | null; createdAt: string;
  // The worker's own newest event and the log size (Core keeps the log); absent from Cores before the worker panels.
  latest: { at: string; kind: string; text: string } | null; lastEventAt: string | null; eventCount: number; branch: string | null;
  pendingWorkerActions: Array<{ pendingId: string; what: string }>; storyId: string | null;
  codeChange?: { project: string; baseRef: string; awaitingReview: boolean; changedFiles: string[]; deliverable: boolean; delivered: { branch: string; commit: string } | null } | null;
  /** What happened to the requested outcome (Core's BridgeTaskOutcome, summary only). */
  outcome?: { intent: string; state: string; summary: string } | null;
}
/** Tasks a Kandev worker runs get a live worker panel instead of a one-line row. */
export const isWorkerTask = (b: BridgeActivityItem) => Boolean(b.storyId) && ['claude', 'opencode', 'antigravity', 'hermes'].includes(b.executor ?? '');
const BRIDGE_DONE = new Set(['completed', 'failed', 'cancelled']);
/** An item from an older Core lacks the worker fields; give them their empty values instead of undefined. */
export const normalizeWorker = (b: BridgeActivityItem): BridgeActivityItem => ({ ...b, latest: b.latest ?? null, lastEventAt: b.lastEventAt ?? null, eventCount: b.eventCount ?? 0, branch: b.branch ?? null, pendingWorkerActions: b.pendingWorkerActions ?? [] });


/**
 * Missions in the conversation: background work Core is running (or ran) for this chat, shown where the person is
 * talking. One card per mission: which specialist is on which step, the tool it is running right now, what needs the
 * person's OK, the files it left, and Stop / Continue. Everything shown is Core's record (GET /v1/missions); the card
 * never shows an agent's own words as a status.
 */
/** Build 263: how long without a heartbeat before a running card says so (shorter gaps are normal and are not shown). */
const STALE_MS = 5 * 60_000;

export function MissionDock({ conversationId, narrow, onReport }: { conversationId: string | null; narrow: boolean; onReport: (missionId?: string) => void }) {
  const [missions, setMissions] = useState<MissionView[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string; error?: boolean } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [bridge, setBridge] = useState<BridgeActivityItem[]>([]);
  const [approvals, setApprovals] = useState<BridgeApproval[]>([]);
  const lastStatus = useRef<Record<string, string>>({});

  const load = async () => {
    try {
      const r = await api.household('missions', { conversationId: conversationId ?? undefined }) as { missions: MissionView[] };
      const list = r.missions ?? [];
      // A mission that just ended has written its report into the conversation: show it.
      for (const m of list) {
        const before = lastStatus.current[m.id];
        if (before === 'running' && m.status !== 'running' && m.conversationId === conversationId) onReport(m.id);
        lastStatus.current[m.id] = m.status;
      }
      setMissions(list);
    } catch { /* Core is restarting; the next tick reads it again */ }
    try {
      const b = await api.household('bridgeActivity') as { items: BridgeActivityItem[] };
      setBridge(b.items ?? []);
    } catch { /* an older Core has no activity feed; the missions above still show */ }
    setApprovals(await loadAgentApprovals());
  };

  const anyRunning = missions.some((m) => m.status === 'running') || bridge.some((b) => !BRIDGE_DONE.has(b.state));
  useEffect(() => { void load(); }, [conversationId]);
  useEffect(() => onAgentApprovalsChanged(() => void load()), [conversationId]);
  useEffect(() => {
    const t = setInterval(() => { setNow(Date.now()); void load(); }, anyRunning ? 2000 : 15000);
    return () => clearInterval(t);
  }, [anyRunning, conversationId]);
  useEffect(() => onDesktopEvent((e) => { if (e.kind === 'result' || e.kind === 'conversation_message' || e.kind === 'activity') void load(); }), [conversationId]);

  const act = async (m: MissionView, action: 'missionCancel' | 'missionPause' | 'missionContinue') => {
    setBusy(m.id);
    setNote(null);
    try { await api.household(action, { id: m.id }); await load(); setNote({ id: m.id, text: action === 'missionCancel' ? 'Stop requested. Steps that already finished are kept.' : action === 'missionPause' ? 'The list pauses when the item it is on is finished.' : 'Continuing from the first unfinished step.' }); }
    catch (err) { setNote({ id: m.id, text: errorText(err), error: true }); }
    finally { setBusy(null); }
  };
  const decide = async (m: MissionView, approvalId: string, resolution: 'approved' | 'rejected') => {
    setBusy(approvalId);
    try { await api.resolveAssistantApproval(approvalId, resolution); await load(); }
    catch (err) { setNote({ id: m.id, text: `Not recorded: ${errorText(err)}`, error: true }); }
    finally { setBusy(null); }
  };
  const openFile = async (m: MissionView, path: string | null, reveal: boolean) => {
    try { await api.household('missionOpen', { id: m.id, path, reveal }); } catch (err) { setNote({ id: m.id, text: errorText(err), error: true }); }
  };

  const shown = visibleMissions(missions, conversationId, now).filter((m) => !hidden[m.id]);
  // Only this chat's own tasks (live, or waiting for a decision). Finished tasks and other chats' tasks are in Work.
  const bridgeShown = bridge.filter((b) => b.conversationId !== null && b.conversationId === conversationId).filter((b) => !hidden[b.id])
    .filter((b) => !BRIDGE_DONE.has(b.state) || isWorkerTask(b) && workersInChat([normalizeWorker(b)], conversationId).length > 0);
  if (!shown.length && !bridgeShown.length && !approvals.length && !note) return null;
  const openTask = async (b: BridgeActivityItem) => {
    if (!b.conversationId) return;
    try { await api.openConversation(b.conversationId, true); } catch (err) { setNote({ id: b.id, text: errorText(err), error: true }); }
  };

  return (
    <div className="missions" aria-label="Missions">
      {approvals.map((a) => <AgentApprovalCard key={a.requestId} approval={a} origin="Asked from your browser" />)}
      {note && !approvals.length && !shown.length && !bridgeShown.length && <p className={`mission-note${note.error ? ' error' : ''}`} role="status">{note.text}</p>}
      <WorkerPanels compact items={bridgeShown.filter(isWorkerTask).map(normalizeWorker)} now={now} onChanged={() => void load()} />
      {bridgeShown.filter((b) => !isWorkerTask(b)).map((b) => (
        <section key={b.id} className={`mission bridge ${b.state}`} aria-label={`From ${b.origin.client}: ${b.instruction}`}>
          <header className="mission-head">
            <span className="mission-toggle">
              <span className={`dot ${b.state === 'failed' || b.state === 'stalled' ? 'danger' : b.state === 'completed' ? 'done' : ['running'].includes(b.state) ? 'live' : 'attention'}`} aria-hidden="true" />
              <span className="mission-title"><strong>{b.origin.kind === 'workflow' ? 'Workflow step' : 'From ChatGPT'} · {b.stateLabel}</strong><span className="mission-objective">{b.instruction}</span></span>
            </span>
            <span className="mission-meta">{b.heartbeatAgeMs !== null && b.heartbeatAgeMs > STALE_MS && !BRIDGE_DONE.has(b.state) ? `no news for ${elapsed(b.heartbeatAgeMs)}` : ''}</span>
            {b.conversationId && <button type="button" className="btn small" onClick={() => void openTask(b)}>Open</button>}
            {BRIDGE_DONE.has(b.state) && <button type="button" className="ghost-icon" title="Hide this card" aria-label="Hide task card" onClick={() => setHidden({ ...hidden, [b.id]: true })}>×</button>}
          </header>
          <div className="mission-body"><p className="mission-summary">{b.reason}{b.progress ? ` Latest: ${b.progress}` : ''}{b.verification === 'independent' ? ' Verified independently.' : b.verification === 'human-reviewed' ? ' Reviewed by a person.' : b.verification === 'worker-only' ? ' Not independently verified (the executor’s own report).' : ''}</p>{note?.id === b.id && <p className="mission-note error" role="alert">{note.text}</p>}</div>
        </section>
      ))}
      {shown.map((m) => {
        const progress = missionProgress(m);
        const listLine = listProgressLine(m);
        // A mission is one line (title, progress, Stop); its steps open on click. An approval is outside the fold, so
        // neither a collapsed card nor an earlier click can hide it.
        const expanded = open[m.id] ?? false;
        const quietMs = missionHeartbeatMs(m, now);
        const elsewhere = m.conversationId !== conversationId;
        const files = m.steps.flatMap((s) => s.artifacts.filter((a) => a.exists));
        const unique = [...new Map(files.map((f) => [f.path.toLowerCase(), f])).values()];
        const primary = unique.filter((f) => f.kind === 'video' || f.kind === 'document' || f.kind === 'subtitles' || (f.kind === 'image' && !/[\\/]assets[\\/]/i.test(f.path))).slice(0, 8);
        return (
          <section key={m.id} className={`mission ${m.status}`} aria-label={`Mission: ${m.objective}`}>
            <header className="mission-head">
              <button type="button" className="mission-toggle" aria-expanded={expanded} onClick={() => setOpen({ ...open, [m.id]: !expanded })}>
                <span className={`dot ${m.pendingApprovals.length ? 'attention' : m.status === 'failed' ? 'danger' : m.status === 'running' ? 'live' : m.status === 'completed' ? 'done' : 'attention'}`} aria-hidden="true" />
                <span className="mission-title"><strong>{missionHeadline(m)}</strong><span className="mission-objective">{listLine ?? m.objective}</span></span>
              </button>
              <span className="mission-meta">{listLine ? '' : `${progress.done}/${progress.total}`}{m.status === 'running' && quietMs > STALE_MS ? ` · no news for ${elapsed(quietMs)}` : ''}{elsewhere ? ' · other chat' : ''}</span>
              {m.status === 'running' && <button type="button" className="btn small" disabled={busy === m.id || Boolean(m.cancelRequestedAt)} onClick={() => void act(m, 'missionCancel')}>{m.cancelRequestedAt ? 'Stopping…' : 'Stop'}</button>}
              {m.status === 'running' && m.list && !m.cancelRequestedAt && <button type="button" className="btn small" disabled={busy === m.id || m.list.pauseRequested} onClick={() => void act(m, 'missionPause')}>{m.list.pauseRequested ? 'Pausing…' : 'Pause after this item'}</button>}
              {m.status === 'paused' && <button type="button" className="btn small" disabled={busy === m.id} onClick={() => void act(m, 'missionCancel')}>Stop</button>}
              {canContinue(m) && <button type="button" className="btn small" disabled={busy === m.id} onClick={() => void act(m, 'missionContinue')}>Continue</button>}
              {m.status !== 'running' && <button type="button" className="ghost-icon" title="Hide this card (the report stays in the chat)" aria-label="Hide mission card" onClick={() => setHidden({ ...hidden, [m.id]: true })}>×</button>}
            </header>
            <div className="mission-bar" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}><span style={{ width: `${progress.percent}%` }} /></div>
            {m.pendingApprovals.length > 0 && (
              <div className="mission-body">
                {m.pendingApprovals.map((a) => (
                  <div key={a.approvalId} className="mission-approval" role="group" aria-label="Needs your OK">
                    <div className="mission-approval-text"><span className="dot attention" aria-hidden="true" /><span><strong>Needs your OK{a.agentName ? ` · ${a.agentName} agent` : ''}</strong><br />{a.text}</span></div>
                    <div className="mission-approval-actions">
                      <button type="button" className="btn primary small" disabled={busy === a.approvalId} onClick={() => void decide(m, a.approvalId, 'approved')}>Allow</button>
                      <button type="button" className="btn small" disabled={busy === a.approvalId} onClick={() => void decide(m, a.approvalId, 'rejected')}>Don't allow</button>
                    </div>
                  </div>
                ))}
                {!expanded && note?.id === m.id && <p className={`mission-note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>{note.text}</p>}
              </div>
            )}
            {/* A step that failed or is not verified, and a mission that did not finish, are said without opening the card. */}
            {!expanded && !m.list && m.status === 'running' && m.steps.filter((s) => s.status === 'failed' || s.status === 'unverified').map((s) => {
              const d = describeStep(s, m, now);
              return <div key={s.id} className="mission-body"><p className="mission-summary">{s.title}: {d.state}. {d.sub}</p></div>;
            })}
            {!expanded && m.status !== 'running' && m.status !== 'completed' && m.resultSummary && <div className="mission-body"><p className="mission-summary">{m.resultSummary}</p></div>}
            {expanded && (
              <div className="mission-body">
                {listLine && <p className="mission-summary">{m.objective}</p>}
                <ol className="mission-steps">
                  {m.steps.map((s) => <StepRow key={s.id} step={s} mission={m} now={now} />)}
                </ol>
                {primary.length > 0 && (
                  <div className="mission-files">
                    <span className="label">Files on disk</span>
                    {primary.map((f) => (
                      <button key={f.path} type="button" className="mission-file" title={`${f.path}\nClick to open`} onClick={() => void openFile(m, f.path, false)}>
                        <span className={`kind ${f.kind}`} aria-hidden="true">{f.kind === 'video' ? '▶' : f.kind === 'image' ? '▣' : f.kind === 'audio' ? '♪' : '≡'}</span>{f.path.split(/[\\/]/).pop()}
                      </button>
                    ))}
                    {m.workspaceRoot && <button type="button" className="btn link" onClick={() => void openFile(m, null, true)}>Open folder</button>}
                  </div>
                )}
                {m.resultSummary && m.status !== 'running' && <p className="mission-summary">{m.resultSummary}{!narrow && m.reportMessageId ? ' The full report is in the chat above.' : ''}</p>}
                {note?.id === m.id && <p className={`mission-note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>{note.text}</p>}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function StepRow({ step, mission, now }: { step: StepView; mission: MissionView; now: number }) {
  const d = describeStep(step, mission, now);
  return (
    <li className={`mission-step ${step.status}`}>
      <span className={`step-mark ${d.mark}`} aria-hidden="true">{d.mark === 'done' ? '✓' : d.mark === 'warn' ? '!' : d.mark === 'fail' ? '×' : d.mark === 'run' ? '' : ''}</span>
      <span className="step-main">
        <span className="step-line"><span className="agent">{d.agent}</span><span className="step-title">{step.title}</span></span>
        <span className="step-sub">{d.sub}</span>
      </span>
      <span className="step-state">{d.state}</span>
    </li>
  );
}
