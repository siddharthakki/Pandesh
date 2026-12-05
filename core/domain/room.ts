/**
 * The Room (Build 273): one shared conversation and task board for the owner, ChatGPT (its paired connector), Claude Code, OpenCode
 * and Pandesh. Plain storage and rules live here; starting work (bridge tasks) lives in runtime/room/roomRuntime.ts.
 *
 * Identity is never chosen by the client: the Pandesh app posts as the owner, a paired client posts as ChatGPT, and only Core posts as
 * Pandesh or as a worker agent (from that agent's own bridge task result). Every write is idempotent by a request id or a transition
 * key, so a retried call or a re-run sync writes nothing new.
 */
import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { newId } from './ids';

export const ROOM = 'engineering';
export const ROOM_MAX_BODY = 8_000;
/** A mention in a message at this depth or deeper starts nothing: agents answering agents stops here and the owner is asked. */
export const ROOM_MAX_DEPTH = 3;
/** At most this many mention replies are started per hour (counted from stored rows, so a restart does not reset it). */
export const ROOM_REPLIES_PER_HOUR = 10;
/**
 * Build 278 (owner, 2026-12-05: "I am here, so please don't stop the chain"): while the owner has posted in the Room within
 * ROOM_OWNER_PRESENT_MS, agents may answer each other deeper and more often. Still bounded: the owner watching is not a reason
 * to let two agents talk forever.
 */
export const ROOM_OWNER_PRESENT_MS = 10 * 60_000;
export const ROOM_MAX_DEPTH_OWNER_PRESENT = 8;
export const ROOM_REPLIES_PER_HOUR_OWNER_PRESENT = 30;

export type RoomAuthorKind = 'owner' | 'pandesh' | 'agent' | 'advisor';
export interface RoomAuthor { kind: RoomAuthorKind; id: string; label: string }

export interface RoomMember { id: string; label: string; role: string; kind: RoomAuthorKind; executor: string | null; note?: string }
/** Who is in the room. `executor` = the bridge executor a mention starts (null: a mention only notifies). */
export const ROOM_MEMBERS: RoomMember[] = [
  { id: 'owner', label: 'You', role: 'Owner', kind: 'owner', executor: null },
  { id: 'pandesh', label: 'Pandesh', role: 'Coordinator', kind: 'pandesh', executor: null },
  { id: 'chatgpt', label: 'ChatGPT', role: 'Advisor', kind: 'advisor', executor: null },
  // Build 277: the Claude Code session that builds Pandesh with the owner. It reads and posts through its own pairing (connected by the
  // owner in the Room); a mention notifies it, it never starts a worker.
  { id: 'lead', label: 'Claude Code (lead)', role: 'Lead engineer', kind: 'advisor', executor: null, note: 'The Claude Code session that builds Pandesh with you; it answers here when it is working.' },
  { id: 'claude', label: 'Claude Code', role: 'Engineer (worker)', kind: 'agent', executor: 'claude', note: 'Runs in the cloud: each request waits for your approval card.' },
  // Measured 2026-12-05: a one-line reply took 287 s on the local Qwen3.8 27B and Kandev's no-output watchdog stops it first.
  { id: 'opencode', label: 'OpenCode', role: 'Developer', kind: 'agent', executor: 'opencode', note: "Runs on this PC's local model: a reply takes about half a minute, reading a project a minute or two." },
];
const ALIASES: Record<string, string> = {
  owner: 'owner', you: 'owner', pandesh: 'pandesh', chatgpt: 'chatgpt', gpt: 'chatgpt',
  claude: 'claude', claudecode: 'claude', 'claude-code': 'claude', opencode: 'opencode', oc: 'opencode', lead: 'lead', 'claude-lead': 'lead',
};
export const OWNER: RoomAuthor = { kind: 'owner', id: 'owner', label: 'You' };
export const PANDESH: RoomAuthor = { kind: 'pandesh', id: 'pandesh', label: 'Pandesh' };
export const CHATGPT: RoomAuthor = { kind: 'advisor', id: 'chatgpt', label: 'ChatGPT' };
export const LEAD: RoomAuthor = { kind: 'advisor', id: 'lead', label: 'Claude Code (lead)' };
export function memberAuthor(id: string): RoomAuthor {
  const m = ROOM_MEMBERS.find(x => x.id === id);
  if (!m) throw new CoreError('invalid_request', `'${id}' is not in the room`);
  return { kind: m.kind, id: m.id, label: m.label };
}

export type RoomTaskStatus = 'open' | 'assigned' | 'in_progress' | 'review' | 'verified' | 'done' | 'blocked';
export const ROOM_COLUMNS: RoomTaskStatus[] = ['open', 'assigned', 'in_progress', 'review', 'verified', 'done', 'blocked'];
export const STATUS_LABEL: Record<RoomTaskStatus, string> = {
  open: 'Open', assigned: 'Assigned', in_progress: 'In progress', review: 'Review', verified: 'Verified', done: 'Done', blocked: 'Blocked',
};

export interface RoomMessage {
  seq: number; id: string; author: RoomAuthor; body: string; replyTo: string | null; mentions: string[];
  taskId: string | null; depth: number; kind: 'message' | 'status' | 'system'; createdAt: string;
}
export interface RoomTask {
  id: string; title: string; detail: string; status: RoomTaskStatus; statusDetail: string | null; assignee: string | null;
  interested: string[]; proposedBy: { id: string; label: string }; assignment: number; bridgeTaskId: string | null;
  createdAt: string; updatedAt: string;
}
export interface RoomReply {
  id: string; messageId: string; agent: string; depth: number; bridgeTaskId: string | null;
  state: 'pending' | 'running' | 'answered' | 'failed' | 'skipped'; detail: string | null; replyMessageId: string | null; createdAt: string;
}

const parse = <T>(raw: unknown, fallback: T): T => { try { return typeof raw === 'string' ? JSON.parse(raw) as T : fallback; } catch { return fallback; } };
const REQ_ID = /^[\w.:-]{6,120}$/;
function requestId(v: unknown): string {
  const s = String(v ?? '');
  if (!REQ_ID.test(s)) throw new CoreError('invalid_request', "'clientRequestId' is required (6-120 letters, digits, '.', ':', '_' or '-')");
  return s;
}

/** Member ids mentioned with @name, in order, once each. Unknown names are ignored. */
export function parseMentions(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/(^|[^\w@])@([a-z][\w-]{1,20})/gi)) {
    const id = ALIASES[m[2]!.toLowerCase()];
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

function toMessage(r: Record<string, unknown>): RoomMessage {
  return {
    seq: Number(r.seq), id: String(r.id), author: { kind: r.authorKind as RoomAuthorKind, id: String(r.authorId), label: String(r.authorLabel) },
    body: String(r.body), replyTo: (r.replyTo as string) ?? null, mentions: parse<string[]>(r.mentions, []), taskId: (r.taskId as string) ?? null,
    depth: Number(r.depth), kind: r.kind as RoomMessage['kind'], createdAt: String(r.createdAt),
  };
}
function toTask(r: Record<string, unknown>): RoomTask {
  return {
    id: String(r.id), title: String(r.title), detail: String(r.detail ?? ''), status: r.status as RoomTaskStatus, statusDetail: (r.statusDetail as string) ?? null,
    assignee: (r.assignee as string) ?? null, interested: parse<string[]>(r.interested, []), proposedBy: { id: String(r.proposedById), label: String(r.proposedByLabel) },
    assignment: Number(r.assignment), bridgeTaskId: (r.bridgeTaskId as string) ?? null, createdAt: String(r.createdAt), updatedAt: String(r.updatedAt),
  };
}
function toReply(r: Record<string, unknown>): RoomReply {
  return {
    id: String(r.id), messageId: String(r.messageId), agent: String(r.agent), depth: Number(r.depth), bridgeTaskId: (r.bridgeTaskId as string) ?? null,
    state: r.state as RoomReply['state'], detail: (r.detail as string) ?? null, replyMessageId: (r.replyMessageId as string) ?? null, createdAt: String(r.createdAt),
  };
}

export function getMessage(db: CoreDatabase, id: string): RoomMessage {
  const r = db.get<Record<string, unknown>>('SELECT * FROM room_messages WHERE id = ?', [id]);
  if (!r) throw new CoreError('not_found', `message '${id}' not found`);
  return toMessage(r);
}

export interface PostInput { body: unknown; clientRequestId: unknown; replyTo?: unknown; taskId?: string | null; depth?: number; kind?: RoomMessage['kind'] }

/**
 * Posts a message. Depth: a reply to another message is one deeper than it; Core passes the depth for agent replies. The same
 * clientRequestId returns the stored message (duplicate) and changes nothing.
 */
export function postMessage(db: CoreDatabase, author: RoomAuthor, input: PostInput, now = new Date()): { message: RoomMessage; duplicate: boolean } {
  const crid = requestId(input.clientRequestId);
  const existing = db.get<Record<string, unknown>>('SELECT * FROM room_messages WHERE clientRequestId = ?', [crid]);
  if (existing) return { message: toMessage(existing), duplicate: true };
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) throw new CoreError('invalid_request', 'the message is empty');
  if (body.length > ROOM_MAX_BODY) throw new CoreError('invalid_request', `the message is longer than ${ROOM_MAX_BODY} characters`);
  let replyTo: string | null = null; let depth = input.depth ?? 0;
  if (input.replyTo !== undefined && input.replyTo !== null && input.replyTo !== '') {
    const parent = getMessage(db, String(input.replyTo));
    replyTo = parent.id;
    if (input.depth === undefined) depth = author.kind === 'owner' ? 0 : parent.depth + 1;
  }
  const id = newId('rmsg');
  db.run(
    'INSERT INTO room_messages (id, room, authorKind, authorId, authorLabel, body, replyTo, mentions, taskId, depth, kind, clientRequestId, createdAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [id, ROOM, author.kind, author.id, author.label, body, replyTo, JSON.stringify(parseMentions(body)), input.taskId ?? null, depth, input.kind ?? 'message', crid, now.toISOString()],
  );
  return { message: getMessage(db, id), duplicate: false };
}

/** Messages after `after` (a seq), oldest first. `cursor` is the last seq returned, or `after` when nothing is new. */
export function listMessages(db: CoreDatabase, opts: { after?: number; limit?: number } = {}): { messages: RoomMessage[]; cursor: number } {
  const after = Number.isFinite(opts.after) ? Math.max(0, Math.floor(opts.after!)) : 0;
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 100), 1), 300);
  const rows = after > 0
    ? db.all<Record<string, unknown>>('SELECT * FROM room_messages WHERE room = ? AND seq > ? ORDER BY seq ASC LIMIT ?', [ROOM, after, limit])
    // First read: the latest `limit` messages, still oldest first.
    : db.all<Record<string, unknown>>('SELECT * FROM (SELECT * FROM room_messages WHERE room = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC', [ROOM, limit]);
  const messages = rows.map(toMessage);
  return { messages, cursor: messages.length ? messages[messages.length - 1]!.seq : after };
}

export function recentMessages(db: CoreDatabase, beforeSeqInclusive: number, count: number): RoomMessage[] {
  return db.all<Record<string, unknown>>('SELECT * FROM (SELECT * FROM room_messages WHERE room = ? AND seq <= ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC', [ROOM, beforeSeqInclusive, count]).map(toMessage);
}

// ------------------------------------------------------------------ pause

export function roomState(db: CoreDatabase): { paused: boolean; pausedAt: string | null } {
  const r = db.get<{ paused: number; pausedAt: string | null }>('SELECT paused, pausedAt FROM room_state WHERE room = ?', [ROOM]);
  return { paused: Boolean(r?.paused), pausedAt: r?.pausedAt ?? null };
}

/** Owner only (checked by the caller). Writes once per real change; setting the same value again writes nothing. */
export function setPaused(db: CoreDatabase, paused: boolean, now = new Date()): { paused: boolean; changed: boolean } {
  if (roomState(db).paused === paused) return { paused, changed: false };
  const at = now.toISOString();
  db.transaction(() => {
    db.run('INSERT INTO room_state (room, paused, pausedAt, updatedAt) VALUES (?, ?, ?, ?) ON CONFLICT(room) DO UPDATE SET paused = excluded.paused, pausedAt = excluded.pausedAt, updatedAt = excluded.updatedAt',
      [ROOM, paused ? 1 : 0, paused ? at : null, at]);
    postMessage(db, PANDESH, { body: paused ? 'Room paused by the owner. Mentions start nothing until it is resumed.' : 'Room resumed by the owner.', clientRequestId: `pause:${at}:${paused ? 1 : 0}`, kind: 'system' }, now);
  });
  return { paused, changed: true };
}

// ------------------------------------------------------------------ tasks

export function getRoomTask(db: CoreDatabase, id: string): RoomTask {
  const r = db.get<Record<string, unknown>>('SELECT * FROM room_tasks WHERE id = ?', [id]);
  if (!r) throw new CoreError('not_found', `room task '${id}' not found`);
  return toTask(r);
}
export function listRoomTasks(db: CoreDatabase): RoomTask[] {
  return db.all<Record<string, unknown>>("SELECT * FROM room_tasks WHERE room = ? AND (status != 'done' OR updatedAt > ?) ORDER BY createdAt ASC", [ROOM, new Date(Date.now() - 14 * 86_400_000).toISOString()]).map(toTask);
}
export function roomTaskByBridgeTask(db: CoreDatabase, bridgeTaskId: string): RoomTask | null {
  const r = db.get<Record<string, unknown>>('SELECT * FROM room_tasks WHERE bridgeTaskId = ?', [bridgeTaskId]);
  return r ? toTask(r) : null;
}

export function proposeTask(db: CoreDatabase, author: RoomAuthor, input: { title: unknown; detail?: unknown; clientRequestId: unknown }, now = new Date()): { task: RoomTask; duplicate: boolean } {
  const crid = requestId(input.clientRequestId);
  const existing = db.get<Record<string, unknown>>('SELECT * FROM room_tasks WHERE clientRequestId = ?', [crid]);
  if (existing) return { task: toTask(existing), duplicate: true };
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 160) : '';
  if (!title) throw new CoreError('invalid_request', 'the task needs a title');
  const detail = typeof input.detail === 'string' ? input.detail.trim().slice(0, 6_000) : '';
  const id = newId('rtask'); const at = now.toISOString();
  db.transaction(() => {
    db.run('INSERT INTO room_tasks (id, room, title, detail, status, proposedById, proposedByLabel, clientRequestId, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, ROOM, title, detail, 'open', author.id, author.label, crid, at, at]);
    postMessage(db, PANDESH, { body: `${author.label} proposed a task: "${title}".`, clientRequestId: `task-proposed:${id}`, taskId: id, kind: 'status' }, now);
  });
  return { task: getRoomTask(db, id), duplicate: false };
}

/** A member says it would like to take a task. Only Pandesh (on the owner's or ChatGPT's request) actually assigns it. */
export function expressInterest(db: CoreDatabase, taskId: string, memberId: string, now = new Date()): RoomTask {
  const task = getRoomTask(db, taskId);
  const m = memberAuthor(memberId);
  if (task.interested.includes(m.id)) return task;
  db.transaction(() => {
    db.run('UPDATE room_tasks SET interested = ?, updatedAt = ? WHERE id = ?', [JSON.stringify([...task.interested, m.id]), now.toISOString(), taskId]);
    postMessage(db, PANDESH, { body: `${m.label} would like to take "${task.title}".`, clientRequestId: `task-interest:${taskId}:${m.id}`, taskId, kind: 'status' }, now);
  });
  return getRoomTask(db, taskId);
}

/** Starts a new assignment number (so a re-assignment after Blocked gets a new bridge task, a retried one reuses it). */
export function beginAssignment(db: CoreDatabase, taskId: string, assignee: string, now = new Date()): RoomTask {
  const task = getRoomTask(db, taskId);
  if (task.status === 'done') throw new CoreError('conflict', 'this task is done');
  // Already given to the same agent and still under way: a retry of the same assignment (even if a crash happened before its bridge
  // task was linked: the retry re-creates it with the same request id and so finds the same task).
  if (task.assignee === assignee && (task.status === 'assigned' || task.status === 'in_progress' || task.status === 'review')) return task;
  db.run("UPDATE room_tasks SET assignee = ?, assignment = assignment + 1, bridgeTaskId = NULL, status = 'assigned', statusDetail = NULL, updatedAt = ? WHERE id = ?", [assignee, now.toISOString(), taskId]);
  return getRoomTask(db, taskId);
}
export function linkBridgeTask(db: CoreDatabase, taskId: string, assignment: number, bridgeTaskId: string): void {
  db.run('UPDATE room_tasks SET bridgeTaskId = ? WHERE id = ? AND assignment = ? AND bridgeTaskId IS NULL', [bridgeTaskId, taskId, assignment]);
}

/**
 * Records one status transition, keyed by the bridge checkpoint that caused it (or another stable key). Returns false and writes
 * nothing when that transition was already recorded.
 */
export function recordTransition(db: CoreDatabase, taskId: string, transitionKey: string, status: RoomTaskStatus, detail: string | null, body: string, now = new Date()): boolean {
  return db.transaction(() => {
    if (db.get('SELECT 1 AS x FROM room_task_events WHERE transitionKey = ?', [transitionKey])) return false;
    const at = now.toISOString();
    db.run('INSERT INTO room_task_events (transitionKey, roomTaskId, status, detail, createdAt) VALUES (?,?,?,?,?)', [transitionKey, taskId, status, detail, at]);
    db.run('UPDATE room_tasks SET status = ?, statusDetail = ?, updatedAt = ? WHERE id = ?', [status, detail, at, taskId]);
    postMessage(db, PANDESH, { body, clientRequestId: `transition:${transitionKey}`, taskId, kind: 'status' }, now);
    return true;
  });
}

/** Owner only: accept a verified (or review) task as done. */
export function acceptTask(db: CoreDatabase, taskId: string, now = new Date()): RoomTask {
  const task = getRoomTask(db, taskId);
  if (task.status === 'done') return task;
  if (task.status !== 'verified' && task.status !== 'review') throw new CoreError('conflict', `only a verified task can be accepted (this one is ${STATUS_LABEL[task.status]})`);
  recordTransition(db, taskId, `accept:${taskId}:${task.assignment}`, 'done', null, `You accepted "${task.title}". Done.`, now);
  return getRoomTask(db, taskId);
}

// ------------------------------------------------------------------ mention replies

export function getReply(db: CoreDatabase, messageId: string, agent: string): RoomReply | null {
  const r = db.get<Record<string, unknown>>('SELECT * FROM room_replies WHERE messageId = ? AND agent = ?', [messageId, agent]);
  return r ? toReply(r) : null;
}
export function openReplies(db: CoreDatabase): RoomReply[] {
  return db.all<Record<string, unknown>>("SELECT * FROM room_replies WHERE room = ? AND state IN ('pending','running') ORDER BY createdAt ASC LIMIT 20", [ROOM]).map(toReply);
}
/** Mention replies started in the last hour (skipped ones did not start anything and do not count). */
export function repliesInLastHour(db: CoreDatabase, now = new Date()): number {
  const r = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM room_replies WHERE room = ? AND state != 'skipped' AND createdAt > ?", [ROOM, new Date(now.getTime() - 3_600_000).toISOString()]);
  return Number(r?.n ?? 0);
}
/** Did the owner post a message in the Room within ROOM_OWNER_PRESENT_MS (stored rows, so a restart changes nothing)? */
export function ownerPresent(db: CoreDatabase, now = new Date()): boolean {
  return Boolean(db.get("SELECT 1 AS x FROM room_messages WHERE room = ? AND authorKind = 'owner' AND kind = 'message' AND createdAt > ? LIMIT 1",
    [ROOM, new Date(now.getTime() - ROOM_OWNER_PRESENT_MS).toISOString()]));
}
/** How far agents may answer each other right now. */
export function roomLimits(db: CoreDatabase, now = new Date()): { ownerPresent: boolean; maxDepth: number; perHour: number } {
  const present = ownerPresent(db, now);
  return { ownerPresent: present, maxDepth: present ? ROOM_MAX_DEPTH_OWNER_PRESENT : ROOM_MAX_DEPTH, perHour: present ? ROOM_REPLIES_PER_HOUR_OWNER_PRESENT : ROOM_REPLIES_PER_HOUR };
}
/** Creates the reply row once; a second call for the same (message, agent) returns the existing row. */
export function claimReply(db: CoreDatabase, messageId: string, agent: string, depth: number, state: RoomReply['state'], detail: string | null, now = new Date()): { reply: RoomReply; created: boolean } {
  const existing = getReply(db, messageId, agent);
  if (existing) return { reply: existing, created: false };
  const at = now.toISOString();
  db.run('INSERT INTO room_replies (id, room, messageId, agent, depth, state, detail, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?)', [newId('rrep'), ROOM, messageId, agent, depth, state, detail, at, at]);
  return { reply: getReply(db, messageId, agent)!, created: true };
}
export function updateReply(db: CoreDatabase, id: string, patch: { state?: RoomReply['state']; bridgeTaskId?: string; detail?: string | null; replyMessageId?: string }, now = new Date()): void {
  const sets: string[] = []; const vals: unknown[] = [];
  if (patch.state) { sets.push('state = ?'); vals.push(patch.state); }
  if (patch.bridgeTaskId) { sets.push('bridgeTaskId = COALESCE(bridgeTaskId, ?)'); vals.push(patch.bridgeTaskId); }
  if (patch.detail !== undefined) { sets.push('detail = ?'); vals.push(patch.detail); }
  if (patch.replyMessageId) { sets.push('replyMessageId = ?'); vals.push(patch.replyMessageId); }
  if (!sets.length) return;
  sets.push('updatedAt = ?'); vals.push(now.toISOString(), id);
  db.run(`UPDATE room_replies SET ${sets.join(', ')} WHERE id = ?`, vals);
}
