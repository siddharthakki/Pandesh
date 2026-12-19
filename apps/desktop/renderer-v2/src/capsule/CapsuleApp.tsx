/**
 * A task capsule's page: one chat conversation in its own floating window (host/capsuleWindows.ts).
 *
 * Shared, not copied: the body is the app's own Chat over the same snapshot, bridge, run store and Core as the main
 * window, so the conversation, its approvals and its activity are the same ones. Expanded it is a header over the chat;
 * minimized it is a small pill with the task's live state. Close forgets the window and never touches the task.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useSnapshot, type CapsuleView } from '../bridge';
import { Chat } from '../Chat';
import { PersonalApp } from '../apps/PersonalApp';
import { SpellsPanel } from '../apps/SpellsPanel';
import { ProofsPanel } from '../apps/ProofsPanel';
import { WatchesPanel } from '../apps/WatchesPanel';
import { MultiversePanel, DecisionsPanel } from '../apps/Phase3Panels';
import { ObserverPanel } from '../apps/ObserverPanel';
import { CapsulePanda3d } from './CapsulePanda3d';
import { useRuns } from '../runStore';
import { CAPSULE_STATE_WORD, capsuleRole, capsuleState, capsuleTitle, chipLabel, chipNote, planProgress } from './capsuleModel';
import { selectionPrefix } from '../../../../../core/shared/selectionRef';

const capsuleId = new URLSearchParams(location.search).get('capsule') ?? '';
const WORKSPACE = `capsule:${capsuleId}` as const;
const OWN_KEY = `pandesh.workspace.${WORKSPACE}.conversation`;

export function CapsuleApp() {
  const { snapshot, error, refresh } = useSnapshot();
  const runs = useRuns();
  const [view, setView] = useState<CapsuleView | null>(null);
  // A new chat starts with no conversation of its own: without this the chat would show whatever the host has selected.
  useState(() => { try { if (localStorage.getItem(OWN_KEY) === null) localStorage.setItem(OWN_KEY, ''); } catch { /* ignore */ } });

  useEffect(() => {
    void api.capsuleGetState?.().then(setView).catch(() => undefined);
    return api.onCapsuleState?.(setView);
  }, []);

  // A capsule that began as a new chat learns its conversation once its first message made one (the host records this
  // window as the one that chose it).
  const adopting = useRef<string | null>(null);
  useEffect(() => {
    if (!view || view.appId || view.panel || view.conversationId !== null || !snapshot) return;
    const id = snapshot.selectedConversationId;
    if (!id || snapshot.selectedBy !== WORKSPACE || adopting.current === id) return;
    adopting.current = id;
    void (async () => {
      let title = '';
      try { const list = await api.listConversations(false); const hit = list.find((c) => c.id === id); title = capsuleTitle(hit?.title ?? hit?.preview ?? ''); } catch { /* the title stays empty */ }
      await api.capsuleSetConversation?.(id, title || 'New chat').then(setView).catch(() => undefined);
    })();
  }, [view?.conversationId, snapshot?.selectedConversationId, snapshot?.selectedBy]); // eslint-disable-line react-hooks/exhaustive-deps

  // Is an approval waiting in THIS conversation? A read-only host question (the host answers for this window's own
  // conversation); focus, minimize and expand never select a conversation or touch the host's pending approval.
  const [needsYou, setNeedsYou] = useState(false);
  const conversationId = view?.conversationId ?? null;
  useEffect(() => {
    if (!conversationId) { setNeedsYou(false); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => { void api.capsulePendingApproval?.().then((r) => { if (live) setNeedsYou(r?.pending === true); }).catch(() => undefined); };
    check();
    const unsubscribe = api.onEvent((e) => {
      // Approval events often carry no conversation id (P1 scratch run: "Needs you" waited for the 15 s poll), so any approval
      // event re-reads this capsule's own state too; the read is per conversation and cheap.
      const approvalEvent = e.kind === 'approval' || e.kind === 'assistant_approval_changed' || /approval/i.test(String(e.eventType ?? ''));
      if (e.conversationId !== conversationId && !approvalEvent) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 500);
    });
    const poll = setInterval(check, 15_000);
    return () => { live = false; unsubscribe(); clearInterval(poll); if (timer) clearTimeout(timer); };
  }, [conversationId]);

  // The one explicit action that selects the conversation in the host: the owner clicking "Open approval". The main
  // window then shows the approval in its normal review UI.
  const openApproval = () => {
    if (!conversationId) return;
    void api.openConversation(conversationId, true).then(() => api.capsuleOpenMain?.()).catch(() => undefined);
  };

  const kind = needsYou ? 'needs' : capsuleState(snapshot, view?.conversationId ?? null);
  const word = view?.panel ? view.panel[0]!.toUpperCase() + view.panel.slice(1) : view?.appId ? 'App' : CAPSULE_STATE_WORD[kind];
  const title = view?.title || (view?.appId ? 'App' : view?.conversationId ? 'Chat' : 'New chat');
  // Living Desktop (owner's vision 2026-12-18): the role panda that fits what this task really does, and real progress from
  // the assistant's own step list for this conversation's live or last run (never a made-up percent).
  const mineActive = Boolean(conversationId && snapshot?.activeConversationId === conversationId);
  const run = mineActive ? runs[runs.length - 1] ?? null : null;
  const role = capsuleRole({ panel: view?.panel ?? null, appId: view?.appId ?? null, title: view?.title ?? '', tools: run?.steps.map((st) => st.toolName ?? '').filter(Boolean) });
  const progress = planProgress(run?.plan);
  const [portrait, setPortrait] = useState<string | null>(null);
  useEffect(() => { let live = true; void api.loadPortrait?.(role.panda).then((u) => { if (live) setPortrait(u ?? null); }).catch(() => undefined); return () => { live = false; }; }, [role.panda]);
  const [face3d, setFace3d] = useState(false);
  const [showPlan, setShowPlan] = useState(true);
  const statusText = kind === 'working' && progress ? `${word.replace('…', '')} · ${progress.done}/${progress.total}` : word;
  const pillRef = useRef<HTMLDivElement>(null);
  useEffect(() => { document.title = `Pandesh — ${title}`; }, [title]);
  useEffect(() => { if (view?.mode === 'pill') pillRef.current?.focus(); }, [view?.mode]);

  const expand = () => void api.capsuleExpand?.().then(setView).catch(() => undefined);
  const minimize = () => void api.capsuleMinimize?.().then(setView).catch(() => undefined);
  const close = () => { try { localStorage.removeItem(OWN_KEY); } catch { /* ignore */ } void api.capsuleClose?.(); };
  const openMainPalette = useMemo(() => () => undefined, []);

  // Magic Wand: what the owner had selected when the wand was pressed rides with the FIRST message. Files are attached by
  // the host from the refs it stored (this page names no path); selected text is quoted in front of the message.
  const selection = view?.selection ?? [];
  const stagedFiles = useRef<{ attached: string[]; notes: string[] } | null>(null);
  const beforeSend = async (goal: string): Promise<string> => {
    if (selection.length === 0) return goal;
    // A retry after a failed send must not attach the same files twice.
    if (!stagedFiles.current) {
      const r = await api.capsuleStageSelection?.();
      stagedFiles.current = { attached: r?.attached ?? [], notes: r?.notes ?? [] };
    }
    const prefix = selectionPrefix(selection, stagedFiles.current.attached, stagedFiles.current.notes);
    return prefix ? `${prefix}\n\n${goal}` : goal;
  };
  const afterSend = () => {
    if (selection.length === 0) return;
    stagedFiles.current = null;
    void api.capsuleRemoveSelection?.().then(setView).catch(() => undefined);
  };
  const chips = selection.length === 0 ? undefined : (
    <div className="pcap-chips" role="list" aria-label="Selected with the wand">
      {selection.map((ref) => {
        const note = chipNote(ref);
        return (
          <span key={ref.id} className={`pcap-selchip ${ref.kind}`} role="listitem" title={ref.kind === 'text' ? ref.text : ref.id}>
            <span className="pcap-selkind" aria-hidden="true">{ref.kind === 'text' ? '“' : ref.kind === 'folder' ? '▭' : '▤'}</span>
            <span className="pcap-sellabel">{chipLabel(ref)}</span>
            {note ? <span className="pcap-selnote">{note}</span> : null}
            <button type="button" aria-label={`Remove ${chipLabel(ref)}`} title="Remove" onClick={() => { void api.capsuleRemoveSelection?.(ref.id).then(setView).catch(() => undefined); }}>{'✕'}</button>
          </span>
        );
      })}
    </div>
  );

  if (!view) return <div className="pcap" aria-busy="true" />;

  if (view.mode === 'pill') {
    return (
      <div ref={pillRef} className="pcap-pill" role="button" tabIndex={0} aria-label={`${title}: ${word}. Press Enter to expand.`}
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); expand(); } }}
        onDoubleClick={expand}>
        {portrait ? <img className="pcap-face small" src={portrait} alt="" /> : <span className={`pcap-dot ${kind}`} aria-hidden="true" />}
        <span className="pcap-title">{title}</span>
        <span className="pcap-word" aria-live="polite">{statusText}</span>
        {progress ? <span className="pcap-bar" aria-hidden="true"><span style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></span> : null}
        <button type="button" aria-label="Expand" title="Expand" onClick={expand}>{'⤢'}</button>
        <button type="button" aria-label="Close (the task keeps going)" title="Close (the task keeps going)" onClick={close}>{'✕'}</button>
      </div>
    );
  }

  return (
    <div className={`pcap glow ${kind}`}>
      <header className="pcap-head">
        {portrait && !face3d ? <img className="pcap-face" src={portrait} alt={`Panda: ${role.role}`} title={role.role} /> : null}
        <CapsulePanda3d panda={role.panda} role={role.role} kind={kind} onReady={setFace3d} />
        <span className="pcap-titles"><span className="pcap-brand">PANDESH · {role.role}</span><span className="pcap-title">{title}</span></span>
        <span className={`pcap-chip ${kind}`} aria-live="polite"><span className={`pcap-dot ${kind}`} aria-hidden="true" />{statusText}</span>
        {needsYou && <button type="button" className="pcap-open" onClick={openApproval}>Open approval</button>}
        <button type="button" aria-label="Minimize to capsule" title="Minimize to capsule" onClick={minimize}>{'–'}</button>
        <button type="button" aria-label="Close (the task keeps going)" title="Close (the task keeps going)" onClick={close}>{'✕'}</button>
      </header>
      {run?.plan?.length ? (
        <section className="pcap-plan" aria-label="Task progress">
          <button type="button" className="pcap-plan-toggle" aria-expanded={showPlan} onClick={() => setShowPlan(!showPlan)}>Task progress {progress ? `${progress.done}/${progress.total}` : ''}</button>
          {showPlan ? <ol>{run.plan.map((p, i) => <li key={i} className={p.status}><span aria-hidden="true">{p.status === 'completed' ? '✓' : p.status === 'in_progress' ? '◌' : '○'}</span> {p.content}</li>)}</ol> : null}
        </section>
      ) : null}
      <div className="pcap-body">
        {view.panel === 'spells' ? <SpellsPanel /> : view.panel === 'proofs' ? <ProofsPanel /> : view.panel === 'watches' ? <WatchesPanel /> : view.panel === 'multiverse' ? <MultiversePanel /> : view.panel === 'decisions' ? <DecisionsPanel /> : view.panel === 'observer' ? <ObserverPanel /> : view.appId ? <PersonalApp appId={view.appId} /> : (
          <Chat snapshot={snapshot} snapshotError={error} refresh={refresh} narrow openConversationId={view.conversationId} workspace={WORKSPACE}
            onOpenPalette={openMainPalette} onOpenBoard={openMainPalette} aboveComposer={chips} onBeforeSend={beforeSend} onSent={afterSend} />
        )}
      </div>
    </div>
  );
}
