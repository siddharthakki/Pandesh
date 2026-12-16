/**
 * The Room's moving parts (Build 273): assigning a room task to a worker, mirroring the bridge task's state into the room, and
 * answering @mentions. Every worker run is an ordinary bridge task created through the internal "Pandesh Room" pairing and dispatched
 * with extension authority, so a cloud agent (Claude Code) always waits for the owner's approval card, exactly as from ChatGPT.
 *
 * Idempotency (the background-routine rules): bridge tasks are created with a request id derived from the room row
 * (`room-task-<id>-<assignment>`, `room-reply-<replyId>`), so a crash between creating one and linking it re-finds the same task;
 * transitions are keyed by the bridge checkpoint id; replies are posted with `reply:<replyId>`. Running `syncRoom` any number of times
 * with nothing changed writes nothing.
 */
import * as crypto from 'node:crypto';
import type { CoreDatabase } from '../../db/connection';
import { CoreError } from '../../domain/errors';
import { getBridgeTask, getPairing, listCheckpoints, submitBridgeTask, type BridgePairing, type BridgeTaskRecord } from '../../domain/pandaBridge';
import { listApprovalEvents, pendingApproval } from '../../domain/bridgeApprovals';
import { cancelBridgeTask, dispatchBridgeTask, redactPaths, refreshBridgeTask, type BridgeRuntime } from '../kandev/pandaBridge';
import {
  PANDESH, ROOM_MAX_DEPTH_OWNER_PRESENT, ROOM_MEMBERS, ROOM_OWNER_PRESENT_MS, STATUS_LABEL, roomLimits, beginAssignment, claimReply, expressInterest, getMessage, getRoomTask,
  linkBridgeTask, listRoomTasks, memberAuthor, openReplies, postMessage, recentMessages, recordTransition, repliesInLastHour, roomState, updateReply,
  type RoomAuthor, type RoomMessage, type RoomReply, type RoomTask, type RoomTaskStatus,
} from '../../domain/room';

export const ROOM_PAIRING_ID = 'pair_room_internal';
export const ROOM_INTENTS = ['answer', 'inspect', 'research', 'code_change'] as const;
export type RoomIntent = typeof ROOM_INTENTS[number];

/** The internal pairing room tasks are created under. Its token is random and never stored, so nobody can authenticate as it. */
export function roomPairing(db: CoreDatabase): BridgePairing {
  db.run('INSERT OR IGNORE INTO bridge_pairings (id, label, extensionId, tokenHash, createdAt) VALUES (?, ?, NULL, ?, ?)',
    [ROOM_PAIRING_ID, 'Pandesh Room', crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex'), new Date().toISOString()]);
  return getPairing(db, ROOM_PAIRING_ID);
}

const executorOf = (memberId: string): string => {
  const m = ROOM_MEMBERS.find(x => x.id === memberId);
  if (!m?.executor) throw new CoreError('invalid_request', `'${memberId}' cannot be given work in the room (choose ${ROOM_MEMBERS.filter(x => x.executor).map(x => x.id).join(' or ')})`);
  return m.executor;
};
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** Starts the bridge task once: an existing executor or a pending approval means it was already started (a retry starts nothing). */
async function dispatchOnce(rt: BridgeRuntime, task: BridgeTaskRecord, executor: string, by: string): Promise<void> {
  if (task.executor || pendingApproval(rt.db, task.id)) return;
  if (task.status !== 'awaiting_executor' && task.status !== 'received') return;
  await dispatchBridgeTask(rt, task.id, { executor, model: null, decidedBy: `room:${by}`, authority: 'extension' });
}

// ------------------------------------------------------------------ assignment

export async function assignRoomTask(rt: BridgeRuntime, taskId: string, agent: string, by: RoomAuthor, intent: RoomIntent = 'answer'): Promise<RoomTask> {
  const { db } = rt;
  if (by.kind !== 'owner' && roomState(db).paused) throw new CoreError('forbidden', 'the room is paused; only the owner can assign work until it is resumed');
  if (!ROOM_INTENTS.includes(intent)) throw new CoreError('invalid_request', `intent must be one of ${ROOM_INTENTS.join(', ')}`);
  const executor = executorOf(agent);
  const before = getRoomTask(db, taskId);
  const task = beginAssignment(db, taskId, agent);
  const pairing = roomPairing(db);
  const label = memberAuthor(agent).label;
  const instruction = [
    `Room task: ${task.title}`,
    task.detail ? `\n${task.detail}` : '',
    `\n(From the Pandesh Room. Proposed by ${task.proposedBy.label}; assigned to ${label} by ${by.label}. Report what you did and the evidence.)`,
  ].join('');
  const { task: bridge } = submitBridgeTask(db, pairing, {
    clientRequestId: `room-task-${task.id}-${task.assignment}`, instruction, intent,
    sourceRef: { kind: 'chatgpt', title: 'Pandesh Room', via: 'panda_mode' },
  });
  linkBridgeTask(db, task.id, task.assignment, bridge.id);
  if (before.assignee !== agent || before.assignment !== task.assignment) {
    recordTransition(db, task.id, `assign:${task.id}:${task.assignment}`, 'assigned', null, `${by.label} asked ${label} to take "${task.title}".`);
  }
  try {
    await dispatchOnce(rt, getBridgeTask(db, bridge.id), executor, by.id);
  } catch (err) {
    recordTransition(db, task.id, `assign-failed:${task.id}:${task.assignment}`, 'blocked', errMsg(err), `"${task.title}" could not start on ${label}: ${errMsg(err)}`);
  }
  await syncTask(rt, getRoomTask(db, task.id));
  return getRoomTask(db, task.id);
}

// ------------------------------------------------------------------ status mirror

/** What a bridge task's state means on the room board. */
export function roomStatusOf(db: CoreDatabase, t: BridgeTaskRecord): { status: RoomTaskStatus; detail: string | null } {
  const summary = t.result?.outcome?.summary ?? null;
  switch (t.status) {
    case 'received': case 'dispatching': return { status: 'assigned', detail: null };
    // Only the approval wait is worth telling; the bridge's own wording while it picks an executor is not.
    // Build 276: a card that expired or was declined is not "Assigned": nothing runs until someone assigns again, so the board says why.
    case 'awaiting_executor': {
      if (pendingApproval(db, t.id)) return { status: 'assigned', detail: 'waiting for your approval (Allow / Don\'t allow is on this task)' };
      if (t.statusDetail && /expired|declined|not allowed|refused/i.test(t.statusDetail)) return { status: 'blocked', detail: `${t.statusDetail.replace(/ Submit the task again to show a new card\.?$/, '')} Assign it again to show a new card.` };
      return { status: 'assigned', detail: null };
    }
    case 'running': case 'verifying': return { status: 'in_progress', detail: null };
    // The bridge's own line says what is waited for ("a worker action needs your decision", a change to review); the outcome summary
    // can be from before the wait ("Working.").
    case 'awaiting_approval': return { status: 'review', detail: t.statusDetail ?? summary ?? 'waiting for your review' };
    case 'paused': return { status: 'blocked', detail: 'paused' };
    case 'needs_attention': case 'failed': return { status: 'blocked', detail: summary ?? t.statusDetail ?? t.status };
    // A stopped task's last outcome summary is from before it stopped ("Working."): say it was stopped, and why when known.
    case 'cancelled': return { status: 'blocked', detail: t.statusDetail && t.statusDetail !== 'Cancelled.' ? `stopped: ${t.statusDetail}` : 'stopped' };
    case 'completed': {
      const outcome = t.result?.outcome?.state;
      const verified = outcome === 'outcome_completed' || outcome === 'delivered' || t.result?.verification === 'independent' || t.result?.verification === 'human-reviewed';
      return verified ? { status: 'verified', detail: summary } : { status: 'review', detail: summary ?? 'finished; not independently verified, please review' };
    }
    default: return { status: 'in_progress', detail: null };
  }
}

async function syncTask(rt: BridgeRuntime, task: RoomTask): Promise<void> {
  if (!task.bridgeTaskId || task.status === 'done') return;
  let bridge: BridgeTaskRecord;
  try { bridge = await refreshBridgeTask(rt, task.bridgeTaskId); } catch { bridge = getBridgeTask(rt.db, task.bridgeTaskId); }
  const latest = listCheckpoints(rt.db, bridge.id, 1000).reduce<{ id: number } | null>((a, c) => (!a || c.id > a.id ? c : a), null);
  const { status, detail } = roomStatusOf(rt.db, bridge);
  const postResult = () => {
    // Build 276: the result itself, in the worker's own words, posted once as that worker. Before, the board said only "Inspection
    // finished… the findings are the worker's own report" and the owner never saw the findings.
    const words = (status === 'review' || status === 'verified') && task.assignee ? workerOwnWords(bridge) : null;
    if (words) postMessage(rt.db, memberAuthor(task.assignee!), { body: `Result for "${task.title}":\n${redactPaths(words).slice(0, 4_000)}`, clientRequestId: `result:${bridge.id}`, taskId: task.id });
  };
  if (status === task.status && (detail ?? null) === (task.statusDetail ?? null)) { postResult(); return; }
  const who = task.assignee ? memberAuthor(task.assignee).label : 'the worker';
  const body = `"${task.title}" (${who}): ${STATUS_LABEL[status]}${detail ? ` - ${detail.slice(0, 400)}` : ''}`;
  // Keyed by the bridge checkpoint behind this state plus what the board shows (a result can turn Review into Verified, or an approval
  // card appear, without a new checkpoint), so the same state is told once, and a task that comes back after Blocked is told again.
  const shown = crypto.createHash('sha256').update(`${status}|${detail ?? ''}`).digest('hex').slice(0, 12);
  recordTransition(rt.db, task.id, `cp:${bridge.id}:${latest?.id ?? 0}:${shown}`, status, detail, body);
  postResult();
}

// ------------------------------------------------------------------ mentions

function replyInstruction(db: CoreDatabase, msg: RoomMessage, agent: string): string {
  const me = memberAuthor(agent);
  const lines = recentMessages(db, msg.seq, 12).filter(m => m.kind !== 'status' || m.taskId).map(m => `${m.author.label}: ${m.body.replace(/\s+/g, ' ').slice(0, 500)}`);
  const open = listRoomTasks(db).filter(t => t.status === 'open').slice(0, 8).map(t => `- ${t.id}: ${t.title}`);
  return redactPaths([
    `You are ${me.label} in the Pandesh Room, an engineering chat on the owner's PC with the owner, ChatGPT (advisor), Claude Code, OpenCode and Pandesh (coordinator).`,
    `${msg.author.label} addressed you. Reply briefly and concretely in plain text. You may @mention another member (@claude, @opencode, @chatgpt, @owner) if you need them.`,
    open.length ? `If you want to take one of these open tasks, add a line "I'd like to take: <task id>".\nOpen tasks:\n${open.join('\n')}` : '',
    `\nRecent conversation:\n${lines.join('\n')}`.slice(0, 7_000),
    `\nMessage to you, from ${msg.author.label}:\n${msg.body.slice(0, 2_000)}`,
  ].filter(Boolean).join('\n'));
}

/** Starts a reply for each mentioned worker, within the depth limit, the hourly budget and Pause. Safe to call again for the same message. */
export async function triggerMentions(rt: BridgeRuntime, msg: RoomMessage): Promise<void> {
  const { db } = rt;
  for (const agent of msg.mentions) {
    const member = ROOM_MEMBERS.find(m => m.id === agent);
    if (!member?.executor || agent === msg.author.id) continue;
    // Build 278: deeper and more often while the owner is active in the Room; the short limits when nobody is watching.
    const limits = roomLimits(db);
    let skip: string | null = null;
    if (roomState(db).paused) skip = `The room is paused, so @${agent} was not started.`;
    else if (msg.depth >= limits.maxDepth) {
      skip = limits.ownerPresent
        ? `The agents have answered each other ${limits.maxDepth} times (the limit while you are here), so I stopped the chain. Reply to continue.`
        : `The agents have answered each other ${limits.maxDepth} times and you have not posted in the last ${ROOM_OWNER_PRESENT_MS / 60_000} minutes, so I stopped the chain. Reply to continue (while you are here they may go up to ${ROOM_MAX_DEPTH_OWNER_PRESENT}).`;
    } else if (repliesInLastHour(db) >= limits.perHour) skip = `${limits.perHour} agent replies were started in the last hour, so @${agent} waits. Mention again later.`;
    const { reply, created } = claimReply(db, msg.id, agent, msg.depth + 1, skip ? 'skipped' : 'pending', skip);
    if (skip) {
      if (created) postMessage(db, PANDESH, { body: skip, clientRequestId: `skip:${reply.id}`, replyTo: msg.id, depth: msg.depth, kind: 'system' });
      continue;
    }
    if (created || (reply.state === 'pending' && !reply.bridgeTaskId)) await startReply(rt, reply, msg);
  }
}

async function startReply(rt: BridgeRuntime, reply: RoomReply, msg: RoomMessage): Promise<void> {
  const { db } = rt;
  try {
    const { task } = submitBridgeTask(db, roomPairing(db), {
      clientRequestId: `room-reply-${reply.id}`, instruction: replyInstruction(db, msg, reply.agent), intent: 'answer',
      sourceRef: { kind: 'chatgpt', title: 'Pandesh Room', via: 'panda_mode' },
    });
    updateReply(db, reply.id, { bridgeTaskId: task.id, state: 'running' });
    await dispatchOnce(rt, getBridgeTask(db, task.id), executorOf(reply.agent), msg.author.id);
  } catch (err) {
    updateReply(db, reply.id, { state: 'failed', detail: errMsg(err) });
    postMessage(db, PANDESH, { body: `${memberAuthor(reply.agent).label} could not be asked: ${errMsg(err)}`, clientRequestId: `reply-failed:${reply.id}`, replyTo: msg.id, depth: msg.depth, kind: 'system' });
  }
}

/** The worker's own words from its evidence ("--- worker answer|report (its own words…) ---"), or null when it left none. */
export function workerOwnWords(t: BridgeTaskRecord): string | null {
  const evidence = t.result?.evidence && !t.result.evidence.startsWith('{') ? t.result.evidence : null;
  // Build 276: an inspection's section is "worker report", an answer's "worker answer".
  // The section runs to the next "--- … ---" header or the end of the text. (Not `$` with /m: that is the end of a LINE, and it cut every
  // multi-line answer to its first line.)
  return evidence?.match(/^--- worker (?:answer|report)[^\n]*---\n([\s\S]*?)(?=\n--- [^\n]+ ---(?:\n|(?![\s\S]))|(?![\s\S]))/m)?.[1]?.trim() || null;
}

/** The worker's words from a finished answer task: its own evidence text, else the outcome summary. */
export function answerText(t: BridgeTaskRecord): string | null {
  const evidence = t.result?.evidence && !t.result.evidence.startsWith('{') ? t.result.evidence : null;
  // A Kandev worker's evidence is KKD's check, then "--- worker answer (its own words…) ---", then other sections: the room gets
  // the worker's own words only (Build 274: the check line was posted as OpenCode's reply).
  const own = workerOwnWords(t);
  const raw = own || evidence || t.result?.outcome?.summary || null;
  return raw ? raw.replace(/^\[kkd-dev:[\w-]+\]\s*/, '').trim().slice(0, 4_000) || null : null;
}

async function syncReply(rt: BridgeRuntime, reply: RoomReply): Promise<void> {
  const { db } = rt;
  const msg = getMessage(db, reply.messageId);
  if (!reply.bridgeTaskId) { if (reply.state === 'pending') await startReply(rt, reply, msg); return; }
  let t: BridgeTaskRecord;
  try { t = await refreshBridgeTask(rt, reply.bridgeTaskId); } catch { t = getBridgeTask(db, reply.bridgeTaskId); }
  const label = memberAuthor(reply.agent).label;
  if (t.status === 'completed') {
    const text = answerText(t);
    if (!text) {
      updateReply(db, reply.id, { state: 'failed', detail: 'finished without a reply' });
      postMessage(db, PANDESH, { body: `${label} finished without a reply.`, clientRequestId: `reply-failed:${reply.id}`, replyTo: msg.id, depth: msg.depth, kind: 'system' });
      return;
    }
    const { message } = postMessage(db, memberAuthor(reply.agent), { body: text, clientRequestId: `reply:${reply.id}`, replyTo: msg.id, depth: reply.depth });
    updateReply(db, reply.id, { state: 'answered', replyMessageId: message.id });
    for (const m of text.matchAll(/I'd like to take:\s*(rtask_[\w-]+)/gi)) {
      try { expressInterest(db, m[1]!, reply.agent); } catch { /* an unknown task id is ignored */ }
    }
    await triggerMentions(rt, message); // agents answering agents, within the depth limit and the budget
  } else if (t.status === 'failed' || t.status === 'cancelled' || t.status === 'needs_attention') {
    updateReply(db, reply.id, { state: 'failed', detail: t.statusDetail });
    // A reply nobody will retry is not something for the owner's "Needs you": close it (and with it any hold on a worker slot).
    if (t.status === 'needs_attention') await cancelBridgeTask(rt, t.id, 'room').catch(() => undefined);
    postMessage(db, PANDESH, { body: `${label} could not answer: ${(t.result?.outcome?.summary ?? t.statusDetail ?? t.status).slice(0, 300)}`, clientRequestId: `reply-failed:${reply.id}`, replyTo: msg.id, depth: msg.depth, kind: 'system' });
  } else if (t.status === 'awaiting_executor' && !pendingApproval(db, t.id)) {
    // 2026-12-06: a card that expired (or was declined) leaves the bridge task waiting for an executor, which is not an end state,
    // so the reply read "in the queue" for 12 hours. Nobody resubmits a mention reply: close it once and say why.
    const events = listApprovalEvents(db, t.id);
    const last = events[events.length - 1];
    if (last?.event !== 'expired' && last?.event !== 'refused') return;
    const why = last.event === 'expired' ? 'the approval card expired without an answer' : 'the approval card was declined';
    updateReply(db, reply.id, { state: 'failed', detail: t.statusDetail ?? why });
    await cancelBridgeTask(rt, t.id, 'room').catch(() => undefined);
    postMessage(db, PANDESH, { body: `${label} did not answer: ${why}, so nothing was sent. Mention ${label} again to ask once more.`, clientRequestId: `reply-failed:${reply.id}`, replyTo: msg.id, depth: msg.depth, kind: 'system' });
  }
}

// ------------------------------------------------------------------ sync

let running: Promise<void> | null = null;
let lastSyncAt = 0;
const SYNC_EVERY_MS = 3_000;

/** Brings the room up to date with its bridge tasks. Serialized and throttled; nothing changed means nothing is written. */
export function syncRoom(rt: BridgeRuntime, opts: { force?: boolean } = {}): Promise<void> {
  if (running) return running;
  if (!opts.force && Date.now() - lastSyncAt < SYNC_EVERY_MS) return Promise.resolve();
  const run = (async () => {
    try {
      for (const task of listRoomTasks(rt.db).filter(t => t.bridgeTaskId && t.status !== 'done').slice(-10)) {
        try { await syncTask(rt, task); } catch (err) { console.error(`[room] sync task ${task.id}: ${errMsg(err)}`); }
      }
      for (const reply of openReplies(rt.db)) {
        try { await syncReply(rt, reply); } catch (err) { console.error(`[room] sync reply ${reply.id}: ${errMsg(err)}`); }
      }
    } finally { lastSyncAt = Date.now(); }
  })();
  // Build 330: the run is cleared AFTER it is stored. A run with nothing to await (an empty room) used to finish before the
  // assignment below, so clearing it inside the run left a settled promise in `running` for good and no later sync ran.
  running = run;
  const clear = () => { if (running === run) running = null; };
  run.then(clear, clear);
  return run;
}

/** For tests: forget the throttle. */
export function resetRoomSyncThrottle(): void { lastSyncAt = 0; running = null; }
