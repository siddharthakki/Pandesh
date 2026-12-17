import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFocusTarget, type FocusRequest } from './focusTarget';
import { api, errorText } from './bridge';
import { timeOf } from './ui';
import { AgentApprovalCard } from './AgentApprovalCard';
import { Markdown } from './markdown';
import { onAgentApprovalsChanged } from './agentApprovals';
import {
  applyMention, boardColumns, initialsOf, mentionMatches, mentionQuery, mergeMessages, newRequestId, taskActions, toneOf, workerChip, workingLine,
  type RoomData, type RoomMember, type RoomMessage, type RoomTask,
} from './roomModel';

const call = <T,>(action: string, args?: Record<string, unknown>) => api.household(action, args) as Promise<T>;
const COLUMN_TONE: Record<string, string> = {
  open: 'var(--faint)', assigned: 'var(--verified)', in_progress: 'var(--pulse)', review: 'var(--attention)', verified: 'var(--verified)', done: 'var(--pulse)', blocked: 'var(--danger)',
};
const INTENTS: Array<{ id: string; label: string }> = [
  { id: 'answer', label: 'Answer' }, { id: 'inspect', label: 'Inspect' }, { id: 'research', label: 'Research' }, { id: 'code_change', label: 'Code change' },
];

function Avatar({ id, label }: { id: string; label: string }) {
  return <span className="room-avatar" style={{ background: toneOf(id) }} aria-hidden="true">{initialsOf(label)}</span>;
}

/** Build 276: a worker's result is markdown (headings, bold, lists): render it, so the owner never reads "### **ROOM_MAX_DEPTH**". */
const LOOKS_MARKDOWN = /(^|\n)\s*(#{1,4} |[-*] |\d+[.)] )|\*\*[^*\n]+\*\*|```/;
/** Message text with @mentions highlighted (markdown-looking text is rendered instead). */
function Text({ body }: { body: string }) {
  if (LOOKS_MARKDOWN.test(body)) return <div className="text md"><Markdown text={body} /></div>;
  const parts = body.split(/(@[a-z][\w-]{1,20})/gi);
  return <div className="text">{parts.map((p, i) => (p.startsWith('@') ? <span key={i} className="at">{p}</span> : <React.Fragment key={i}>{p}</React.Fragment>))}</div>;
}

/**
 * The Room: one conversation and one board shared by the owner, ChatGPT (through its connector), Claude Code, OpenCode and Pandesh.
 * Everything is Core's: this screen reads /v1/room every few seconds and only ever speaks as the owner.
 */
/**
 * Build 284 (owner 2026-12-05: "make the Room a continuously running window on the right side, like a live chat"): `docked` shows
 * only the conversation, with a compact header, beside the Stage. It keeps polling while the owner talks to Pandesh.
 */
export function Room({ docked = false, onHide, onOpenFull, focus }: { narrow: boolean; docked?: boolean; onHide?: () => void; onOpenFull?: () => void; /** Room #395: open at this message (a Stage card). */ focus?: FocusRequest | null }) {
  const [data, setData] = useState<RoomData | null>(null);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<RoomMessage | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newTask, setNewTask] = useState<{ title: string; detail: string } | null>(null);
  /** Build 277: the conversation gets the whole width; the board and the members are their own tabs. */
  const [tab, setTab] = useState<'chat' | 'board' | 'members'>('chat');
  const [pick, setPick] = useState(0);
  const [caret, setCaret] = useState(0);
  const cursor = useRef(0);
  const feed = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const alive = useRef(true);
  const pending = useRef<string | null>(null);

  const load = async () => {
    try {
      const d = await call<RoomData>('room', { after: cursor.current });
      if (!alive.current) return;
      cursor.current = d.cursor;
      setData(d);
      setMessages((m) => mergeMessages(m, d.messages ?? []));
      setError(null);
    } catch (err) { if (alive.current) setError(errorText(err)); }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    const t = setInterval(() => void load(), 3000);
    const off = onAgentApprovalsChanged(() => void load());
    return () => { alive.current = false; clearInterval(t); off(); };
  }, []);
  // Room #395: a Stage card opens the Room at its message; reading it there stops the feed from jumping to the bottom.
  useEffect(() => { if (focus) { setTab('chat'); atBottom.current = false; } }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusTarget(focus, messages.length > 0, () => setError('That message is no longer in the Room. Here is the conversation.'));
  // Follow new messages only when the reader is already at the bottom.
  useEffect(() => { const el = feed.current; if (el && atBottom.current) el.scrollTop = el.scrollHeight; }, [messages.length]);

  const members = data?.members ?? [];
  const memberOf = (id: string): RoomMember | undefined => members.find((m) => m.id === id);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const q = mentionQuery(draft, caret);
  const suggestions = q ? mentionMatches(members, q.query) : [];

  const act = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try { await work(); } catch (err) { setError(errorText(err)); } finally { setBusy(null); await load(); }
  };
  const send = () => {
    const body = draft.trim();
    if (!body) return;
    // The same request id is reused if this send is retried, so it can never post twice.
    pending.current = pending.current ?? newRequestId('app-room');
    const clientRequestId = pending.current;
    void act('send', async () => {
      await call('roomPost', { body, clientRequestId, ...(replyTo ? { replyTo: replyTo.id } : {}) });
      pending.current = null; setDraft(''); setReplyTo(null); atBottom.current = true;
    });
  };
  const choose = (m: RoomMember) => {
    if (!q) return;
    const next = applyMention(draft, q, m);
    setDraft(next.text); setCaret(next.caret); setPick(0);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(next.caret, next.caret); });
  };
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % suggestions.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); choose(suggestions[Math.min(pick, suggestions.length - 1)]!); return; }
      if (e.key === 'Escape') { setCaret(-1); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const paused = data?.state.paused === true;
  const cards = data?.cards ?? [];
  const openTasks = (data?.tasks ?? []).filter((t) => t.status !== 'done').length;
  const cardsFor = (messageId: string) => cards.filter((c) => c.messageId === messageId);
  /** Cards for a board task (its assignment) or not linked to a message: shown above the composer. */
  const looseCards = cards.filter((c) => !c.messageId || !messages.some((m) => m.id === c.messageId));
  return (
    <div className={`room-wrap${docked ? ' docked' : ''}`}>
      {docked ? (
        <div className="room-dock-head">
          <span className="t">Room</span>
          {data && (() => { const c = workerChip(data.workers); return <span className={`room-chip ${c.tone}`} title={c.title} role="status">{c.tone === 'ok' ? 'Workers' : c.label}</span>; })()}
          <span className="grow" />
          {onOpenFull && <button type="button" className="btn small" onClick={onOpenFull} title="Open the whole Room: task board and members">Board{openTasks ? ` · ${openTasks}` : ''}</button>}
          {onHide && <button type="button" className="btn small" onClick={onHide} aria-label="Hide the Room" title="Hide the Room (it keeps running; the Room button brings it back)">✕</button>}
        </div>
      ) : (
      <div className="topbar">
        <span className="title" style={{ color: 'var(--ink)', fontWeight: 600 }}>Engineering Room</span>
        <span className="grow" />
        {data && (() => { const c = workerChip(data.workers); return <span className={`room-chip ${c.tone}`} title={c.title} role="status">{c.label}</span>; })()}
        {data?.limits && (
          <span className="room-chip quiet" title={data.limits.ownerPresent
            ? `You posted in the last ${data.limits.ownerPresentMinutes} minutes, so agents may answer each other up to ${data.limits.maxDepth} times (${data.limits.perHour} replies an hour).`
            : `Nobody has posted for ${data.limits.ownerPresentMinutes} minutes, so agents answer each other at most ${data.limits.maxDepth} times. Post anything to give them more room.`}>
            {data.limits.ownerPresent ? 'You are here' : 'You are away'}
          </span>
        )}
        <button type="button" className={`btn small${paused ? ' primary' : ''}`} disabled={!data || busy === 'pause'} aria-pressed={paused}
          title={paused ? 'Agents answer @mentions again' : 'Stop agents answering @mentions until you resume'}
          onClick={() => void act('pause', () => call('roomPause', { paused: !paused }))}>{paused ? 'Resume room' : 'Pause room'}</button>
      </div>
      )}
      {!docked && (
      <div className="room-tabs" role="tablist" aria-label="Room">
        {([['chat', 'Chat'], ['board', 'Task board'], ['members', 'Members']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
            {id === 'chat' && cards.length > 0 && <span className="count attention" title="Waiting for your Allow">{cards.length}</span>}
            {id === 'board' && openTasks > 0 && <span className="count">{openTasks}</span>}
          </button>
        ))}
      </div>
      )}
      {paused && <div className="room-paused" role="status">The room is paused. @mentions start nothing and ChatGPT cannot assign work until you resume it.</div>}
      {error && <div className="notice error" role="alert" style={{ margin: '0 20px 8px', maxWidth: 'none' }}>{error}</div>}
      <div className={`room tab-${docked ? 'chat' : tab}`}>
        {(docked || tab === 'chat') && (
        <section className="room-pane" aria-label="Conversation">
          {!docked && <header>Conversation<span style={{ flex: 1 }} />{data ? `${messages.length} messages` : 'Loading…'}</header>}
          <div className="room-feed" ref={feed} aria-live="polite"
            onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
            {data && messages.length === 0 && (
              <div className="room-empty" style={{ textAlign: 'center', padding: 24 }}>
                Nobody has said anything yet. Say hello, or ask <b>@claude</b> or <b>@opencode</b> something. ChatGPT joins through its Pandesh connector.
              </div>
            )}
            {messages.map((m) => {
              if (m.kind !== 'message') return <div key={m.seq} className={`room-note${m.kind === 'system' ? ' system' : ''}`}>{m.body}</div>;
              const parent = m.replyTo ? byId.get(m.replyTo) : undefined;
              return (
                <div key={m.seq} className="room-msg" data-focus-key={`message:${m.id}`}>
                  <Avatar id={m.author.id} label={m.author.label} />
                  <div style={{ minWidth: 0 }}>
                    {parent && <div className="reply-to">↳ {parent.author.label}: {parent.body}</div>}
                    <div className="who" style={{ color: toneOf(m.author.id) }}>{m.author.label}<span className="role">{memberOf(m.author.id)?.role}</span><time dateTime={m.createdAt}>{timeOf(m.createdAt)}</time><span className="seq">#{m.seq}</span></div>
                    <Text body={m.body} />
                    {data?.timings?.[m.id] && <div className="room-timing" title="Where this reply's time went (measured by Pandesh)">{data.timings[m.id]!.line}</div>}
                    <div className="acts"><button type="button" onClick={() => { setReplyTo(m); box.current?.focus(); }}>Reply</button></div>
                    {cardsFor(m.id).map((c) => <AgentApprovalCard key={c.approval.requestId} approval={c.approval} compact />)}
                  </div>
                </div>
              );
            })}
          </div>
          {(data?.working ?? []).length > 0 && (
            <div className="room-working" role="status" aria-live="polite">
              {data!.working!.map((x) => <div key={`${x.replyTo}:${x.agent}`} title={x.timing?.line}><span className="pulse" style={{ background: toneOf(x.agent) }} aria-hidden="true" />{workingLine(x)}</div>)}
            </div>
          )}
          {looseCards.length > 0 && (
            <div className="room-cards" aria-label="Waiting for your Allow">
              {looseCards.map((c) => <AgentApprovalCard key={c.approval.requestId} approval={c.approval} compact />)}
            </div>
          )}
          <div className="room-compose">
            {suggestions.length > 0 && (
              <div className="room-suggest" role="listbox" aria-label="Mention">
                {suggestions.map((m, i) => (
                  <button key={m.id} type="button" role="option" aria-selected={i === pick} onMouseDown={(e) => { e.preventDefault(); choose(m); }}>
                    <Avatar id={m.id} label={m.label} />{m.label}<span style={{ color: 'var(--faint-ink)', marginLeft: 'auto' }}>{m.role}</span>
                  </button>
                ))}
              </div>
            )}
            {replyTo && <div className="row">Replying to {replyTo.author.label}<button type="button" className="btn link" onClick={() => setReplyTo(null)}>cancel</button></div>}
            <textarea ref={box} value={draft} placeholder="Message everyone, or @mention an agent…" aria-label="Message the room"
              onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart); setPick(0); pending.current = null; }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey} />
            <div className="row">
              <span>Enter sends · Shift+Enter new line · @ to mention. Claude Code asks for your approval before it starts.</span>
              <span style={{ flex: 1 }} />
              <button type="button" className="btn small primary" disabled={!draft.trim() || busy === 'send'} onClick={send}>Send</button>
            </div>
          </div>
        </section>
        )}
        {!docked && tab === 'board' && (
        <section className="room-pane" aria-label="Task board">
          <header>Task board<span style={{ flex: 1 }} />
            <button type="button" className="btn small" onClick={() => setNewTask((v) => (v ? null : { title: '', detail: '' }))}>{newTask ? 'Close' : 'New task'}</button>
          </header>
          {newTask && (
            <form className="room-new" onSubmit={(e) => {
              e.preventDefault();
              if (!newTask.title.trim()) return;
              const clientRequestId = newRequestId('app-rtask');
              void act('propose', async () => { await call('roomPropose', { title: newTask.title, detail: newTask.detail, clientRequestId }); setNewTask(null); });
            }}>
              <input autoFocus placeholder="Task title" value={newTask.title} onChange={(e) => setNewTask({ ...newTask, title: e.target.value })} aria-label="Task title" />
              <textarea rows={3} placeholder="What should be done, and how we will know it is done (name the project for code)" value={newTask.detail} onChange={(e) => setNewTask({ ...newTask, detail: e.target.value })} aria-label="Task detail" />
              <div><button type="submit" className="btn small primary" disabled={!newTask.title.trim() || busy === 'propose'}>Add to Open</button></div>
            </form>
          )}
          <div className="room-board">
            {data && boardColumns(data).map((c) => (
              <div key={c.id} className="room-col">
                <h3><span className="dot" style={{ background: COLUMN_TONE[c.id] }} />{c.label}<span className="n">{c.tasks.length + c.more}</span></h3>
                {c.tasks.length === 0 && <div className="room-empty">Nothing</div>}
                {c.tasks.map((t) => <TaskCard key={t.id} task={t} members={members} busy={busy} act={act} />)}
                {c.more > 0 && <div className="room-empty">and {c.more} older</div>}
              </div>
            ))}
          </div>
        </section>
        )}
        {!docked && tab === 'members' && (
        <section className="room-pane room-members-tab" aria-label="Members">
          <header>Members<span style={{ flex: 1 }} />{members.length} in the room</header>
          <div className="room-member-list">
            {members.map((m) => (
              <div key={m.id} className="room-member-row">
                <Avatar id={m.id} label={m.label} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div><b style={{ color: toneOf(m.id) }}>{m.label}</b> <span style={{ color: 'var(--faint-ink)' }}>· {m.role}</span></div>
                  {m.note && <div className="note">{m.note}</div>}
                  {m.id === 'lead' && (
                    <div className="note">{data?.lead?.connected
                      ? `Connected${data.lead.lastSeenAt ? ` · last here ${timeOf(data.lead.lastSeenAt)}` : ' · has not posted yet'}. It can read, post and propose like ChatGPT; it cannot accept tasks, pause the room or decide approval cards.`
                      : 'Not connected. Connect it to let the Claude Code session that builds Pandesh talk here in its own name.'}</div>
                  )}
                </div>
                {m.id === 'lead' && (
                  <button type="button" className={`btn small${data?.lead?.connected ? '' : ' primary'}`} disabled={busy === 'lead'}
                    onClick={() => void act('lead', () => call('roomLead', { connected: !data?.lead?.connected }))}>{data?.lead?.connected ? 'Disconnect' : 'Connect Claude Code (lead)'}</button>
                )}
              </div>
            ))}
          </div>
        </section>
        )}
      </div>
    </div>
  );
}

function TaskCard({ task, members, busy, act }: { task: RoomTask; members: RoomMember[]; busy: string | null; act: (key: string, work: () => Promise<unknown>) => Promise<void> }) {
  const workers = members.filter((m) => m.id === 'claude' || m.id === 'opencode');
  const [agent, setAgent] = useState(task.interested.find((i) => workers.some((w) => w.id === i)) ?? task.assignee ?? 'opencode');
  const [intent, setIntent] = useState('answer');
  const label = (id: string | null) => members.find((m) => m.id === id)?.label ?? id ?? '';
  const actions = taskActions(task);
  return (
    <article className="room-card" aria-label={task.title}>
      <div className="t">{task.title}</div>
      <div className="meta">
        {task.assignee ? <><span className="room-avatar" style={{ width: 16, height: 16, fontSize: 8, background: toneOf(task.assignee) }} aria-hidden="true">{initialsOf(label(task.assignee))}</span>{label(task.assignee)}</> : <span>Unassigned</span>}
        <span>· from {task.proposedBy.label}</span>
        {task.interested.length > 0 && <span>· wants it: {task.interested.map(label).join(', ')}</span>}
      </div>
      {(task.statusDetail || task.detail) && <div className="detail">{task.statusDetail ?? task.detail}</div>}
      {task.timing && <div className="room-timing">{task.timing.line}</div>}
      {task.approval && <AgentApprovalCard approval={task.approval} compact />}
      {actions.length > 0 && (
        <div className="acts">
          {actions.includes('assign') && (
            <>
              <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Give it to">{workers.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select>
              <select value={intent} onChange={(e) => setIntent(e.target.value)} aria-label="Kind of work">{INTENTS.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select>
              <button type="button" className="go" disabled={busy === `assign:${task.id}`} onClick={() => void act(`assign:${task.id}`, () => call('roomAssign', { id: task.id, agent, intent }))}>{task.status === 'open' ? 'Assign' : 'Assign again'}</button>
            </>
          )}
          {actions.includes('accept') && <button type="button" disabled={busy === `accept:${task.id}`} onClick={() => void act(`accept:${task.id}`, () => call('roomAccept', { id: task.id }))}>Accept as done</button>}
        </div>
      )}
    </article>
  );
}
