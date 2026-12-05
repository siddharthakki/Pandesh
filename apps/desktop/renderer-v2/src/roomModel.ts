/**
 * Build 273 Room: the shapes Core's /v1/room returns and the small pure rules the screen uses (merging pages of messages, the board
 * columns, avatar colours, @mention completion). No state of its own: Core is the source of truth.
 */
export interface RoomAuthor { kind: 'owner' | 'pandesh' | 'agent' | 'advisor'; id: string; label: string }
export interface RoomMessage {
  seq: number; id: string; author: RoomAuthor; body: string; replyTo: string | null; mentions: string[];
  taskId: string | null; depth: number; kind: 'message' | 'status' | 'system'; createdAt: string;
}
export type RoomTaskStatus = 'open' | 'assigned' | 'in_progress' | 'review' | 'verified' | 'done' | 'blocked';
import type { BridgeApproval } from './agentApprovalModel';

export interface RoomTask {
  id: string; title: string; detail: string; status: RoomTaskStatus; statusDetail: string | null; assignee: string | null;
  interested: string[]; proposedBy: { id: string; label: string }; assignment: number; bridgeTaskId: string | null; createdAt: string; updatedAt: string;
  /** Build 276: a worker's approval card waits on this task (the owner gets the card itself; ChatGPT only this flag). */
  approvalPending?: boolean; approval?: BridgeApproval;
}
export interface RoomMember { id: string; label: string; role: string; mention: string; note?: string }
export interface RoomData {
  room: string; state: { paused: boolean; pausedAt: string | null }; members: RoomMember[];
  columns: Array<{ id: RoomTaskStatus; label: string }>; tasks: RoomTask[]; messages: RoomMessage[]; cursor: number;
  /** Build 277 (owner only): the lead Claude Code's seat, and the approval cards the Room caused, linked to their message or task. */
  lead?: { connected: boolean; lastSeenAt: string | null };
  cards?: Array<{ approval: BridgeApproval; messageId: string | null; taskId: string | null }>;
}

/** Adds a newer page to what is shown: by seq, each message once, oldest first, at most `keep`. */
export function mergeMessages(shown: RoomMessage[], page: RoomMessage[], keep = 400): RoomMessage[] {
  if (!page.length) return shown;
  const seen = new Set(shown.map((m) => m.seq));
  const merged = [...shown, ...page.filter((m) => !seen.has(m.seq))].sort((a, b) => a.seq - b.seq);
  return merged.length > keep ? merged.slice(merged.length - keep) : merged;
}

/** Board columns in Core's order, each with its tasks (oldest first). Done keeps only the latest few so the board stays light. */
export function boardColumns(data: Pick<RoomData, 'columns' | 'tasks'>, doneShown = 5): Array<{ id: RoomTaskStatus; label: string; tasks: RoomTask[]; more: number }> {
  return data.columns.map((c) => {
    const all = data.tasks.filter((t) => t.status === c.id);
    const tasks = c.id === 'done' ? all.slice(-doneShown) : all;
    return { ...c, tasks, more: all.length - tasks.length };
  });
}

/** One steady colour per member (the same person always looks the same). */
export const MEMBER_TONE: Record<string, string> = {
  owner: '#64748b', pandesh: '#0ea5a4', chatgpt: '#10a37f', claude: '#d97757', opencode: '#6366f1', lead: '#e0a43a',
};
export const toneOf = (id: string) => MEMBER_TONE[id] ?? '#94a3b8';
export const initialsOf = (label: string) => (label === 'You' ? 'U' : label.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase());

/** The member names that complete the @word the caret is in, or null when the caret is not in an @word. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\w-]{0,20})$/.exec(before);
  return m ? { start: caret - m[2]!.length - 1, query: m[2]!.toLowerCase() } : null;
}
export function mentionMatches(members: RoomMember[], query: string): RoomMember[] {
  return members.filter((m) => m.id !== 'owner' && (m.id.startsWith(query) || m.label.toLowerCase().startsWith(query)));
}
export function applyMention(text: string, at: { start: number; query: string }, member: RoomMember): { text: string; caret: number } {
  const insert = `${member.mention} `;
  const next = text.slice(0, at.start) + insert + text.slice(at.start + 1 + at.query.length);
  return { text: next, caret: at.start + insert.length };
}

/** What the owner can do with a task card right now. */
export function taskActions(t: RoomTask): Array<'assign' | 'accept'> {
  const out: Array<'assign' | 'accept'> = [];
  if (t.status === 'open' || t.status === 'blocked' || t.status === 'verified' || t.status === 'review') out.push('assign');
  if (t.status === 'verified' || t.status === 'review') out.push('accept');
  return out;
}

/** A request id the owner's post is sent with: the same click retried never posts twice. */
export const newRequestId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
