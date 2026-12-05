/**
 * Migration 57 (Build 273): the Room. One shared conversation where the owner, ChatGPT (through its paired connector), Claude Code,
 * OpenCode and Pandesh talk, propose tasks and follow them. Core stays the only source of truth: a room task that is assigned becomes
 * an ordinary bridge task (same approvals, same evidence), the room only links to it.
 *
 * - `seq` is the stable, monotonic cursor readers page by (never a clock).
 * - `clientRequestId` makes every post idempotent: the same request posts once, however often it is retried.
 * - Status changes are recorded per bridge checkpoint (`transitionKey` = bridge task + checkpoint id), so a task that goes
 *   Blocked -> In progress -> Review again is told each time, and re-reading the same history writes nothing.
 * - Mention replies are one row per (message, agent): a retried trigger reuses the row and its bridge task.
 * - Pause lives in room_state, so it survives a restart; the hourly reply budget is counted from room_replies, so it does too.
 */
export const MIGRATION_57_ROOM = `
CREATE TABLE IF NOT EXISTS room_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  room TEXT NOT NULL DEFAULT 'engineering',
  authorKind TEXT NOT NULL CHECK (authorKind IN ('owner','pandesh','agent','advisor')),
  authorId TEXT NOT NULL,
  authorLabel TEXT NOT NULL,
  body TEXT NOT NULL,
  replyTo TEXT,
  mentions TEXT NOT NULL DEFAULT '[]',
  taskId TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message','status','system')),
  clientRequestId TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_messages_room_seq ON room_messages(room, seq);
CREATE TABLE IF NOT EXISTS room_tasks (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL DEFAULT 'engineering',
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('open','assigned','in_progress','review','verified','done','blocked')),
  statusDetail TEXT,
  assignee TEXT,
  interested TEXT NOT NULL DEFAULT '[]',
  proposedById TEXT NOT NULL,
  proposedByLabel TEXT NOT NULL,
  assignment INTEGER NOT NULL DEFAULT 0,
  bridgeTaskId TEXT,
  clientRequestId TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_tasks_room ON room_tasks(room, updatedAt);
CREATE TABLE IF NOT EXISTS room_task_events (
  transitionKey TEXT PRIMARY KEY,
  roomTaskId TEXT NOT NULL REFERENCES room_tasks(id),
  status TEXT NOT NULL,
  detail TEXT,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS room_replies (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL DEFAULT 'engineering',
  messageId TEXT NOT NULL,
  agent TEXT NOT NULL,
  depth INTEGER NOT NULL,
  bridgeTaskId TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending','running','answered','failed','skipped')),
  detail TEXT,
  replyMessageId TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  UNIQUE (messageId, agent)
);
CREATE INDEX IF NOT EXISTS idx_room_replies_created ON room_replies(room, createdAt);
CREATE TABLE IF NOT EXISTS room_state (
  room TEXT PRIMARY KEY,
  paused INTEGER NOT NULL DEFAULT 0,
  pausedAt TEXT,
  updatedAt TEXT NOT NULL
);
`;
