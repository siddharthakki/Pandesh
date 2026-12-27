import type { CoreDatabase } from '../db/connection';
import type { ConversationRecord, ConversationMode, ConversationMessageRecord, MessageRole } from '../shared/wireTypes';
import { withStatus, type TurnStatus } from '../shared/receiptView';
import { REPLY_CHOICES_EVENT } from '../shared/replyChoices';
import { CoreError } from './errors';
import { newId, nowIso } from './ids';
import { recordRuntimeEvent } from './runtimeEvents';
import { stripReasoningMarkers } from '../runtime/reasoningMarkers';
import { stripInternalMarkers } from '../runtime/internalMarkers';

export interface CreateConversationInput {
  mode: ConversationMode;
  projectId?: string | null;
  repositoryId?: string | null;
  title?: string | null;
  actor: string;
  clientId?: string | null;
}

function rowToConversation(row: Record<string, unknown>): ConversationRecord {
  return {
    id: String(row.id),
    mode: row.mode as ConversationMode,
    projectId: (row.projectId as string) ?? null,
    repositoryId: (row.repositoryId as string) ?? null,
    title: (row.title as string) ?? null,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    archivedAt: (row.archivedAt as string) ?? null,
    pinnedAt: (row.pinnedAt as string) ?? null,
    revision: Number(row.revision),
  };
}

export function getConversation(db: CoreDatabase, id: string): ConversationRecord {
  const row = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
  if (!row) throw new CoreError('not_found', `conversation '${id}' not found`);
  return rowToConversation(row);
}

export function createConversation(db: CoreDatabase, input: CreateConversationInput): ConversationRecord {
  return db.transaction(() => {
    const id = newId('conv');
    const now = nowIso();
    db.run(
      `INSERT INTO conversations (id, mode, projectId, repositoryId, title, createdAt, updatedAt, archivedAt, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
      [id, input.mode, input.projectId ?? null, input.repositoryId ?? null, input.title ?? null, now, now],
    );
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_created',
      actor: input.actor,
      clientId: input.clientId,
      metadata: { mode: input.mode },
      resultingRevision: 1,
    });
    return getConversation(db, id);
  });
}

export interface ListConversationsFilter {
  mode?: ConversationMode;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
}

const MAX_PAGE_SIZE = 200;

export function listConversations(db: CoreDatabase, filter: ListConversationsFilter = {}): ConversationRecord[] {
  const limit = Math.min(filter.limit ?? 50, MAX_PAGE_SIZE);
  const offset = filter.offset ?? 0;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.mode) {
    clauses.push('mode = ?');
    params.push(filter.mode);
  }
  if (!filter.includeArchived) {
    clauses.push('archivedAt IS NULL');
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM conversations ${where} ORDER BY updatedAt DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return rows.map(rowToConversation);
}

export function archiveConversation(
  db: CoreDatabase,
  id: string,
  input: { actor: string; clientId?: string | null },
): ConversationRecord {
  return db.transaction(() => {
    const existing = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
    if (!existing) throw new CoreError('not_found', `conversation '${id}' not found`);
    if (existing.archivedAt) throw new CoreError('invalid_transition', `conversation '${id}' is already archived`);
    const now = nowIso();
    const newRevision = Number(existing.revision) + 1;
    db.run('UPDATE conversations SET archivedAt = ?, updatedAt = ?, revision = ? WHERE id = ?', [now, now, newRevision, id]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_archived',
      actor: input.actor,
      clientId: input.clientId,
      resultingRevision: newRevision,
    });
    return getConversation(db, id);
  });
}

/** Jarvis Conversations rail Checkpoint 1 — reverses `archiveConversation`.
 * Archiving in this checkpoint must be recoverable, never a dead end. */
export function unarchiveConversation(
  db: CoreDatabase,
  id: string,
  input: { actor: string; clientId?: string | null },
): ConversationRecord {
  return db.transaction(() => {
    const existing = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
    if (!existing) throw new CoreError('not_found', `conversation '${id}' not found`);
    if (!existing.archivedAt) throw new CoreError('invalid_transition', `conversation '${id}' is not archived`);
    const now = nowIso();
    const newRevision = Number(existing.revision) + 1;
    db.run('UPDATE conversations SET archivedAt = NULL, updatedAt = ?, revision = ? WHERE id = ?', [now, newRevision, id]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_unarchived',
      actor: input.actor,
      clientId: input.clientId,
      resultingRevision: newRevision,
    });
    return getConversation(db, id);
  });
}

const MAX_TITLE_CHARS = 200;

export function renameConversation(
  db: CoreDatabase,
  id: string,
  input: { title: string; actor: string; clientId?: string | null },
): ConversationRecord {
  const title = input.title.trim();
  if (!title) throw new CoreError('invalid_request', 'title must be a non-empty string');
  if (title.length > MAX_TITLE_CHARS) throw new CoreError('invalid_request', `title exceeds ${MAX_TITLE_CHARS} characters`);
  return db.transaction(() => {
    const existing = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
    if (!existing) throw new CoreError('not_found', `conversation '${id}' not found`);
    const now = nowIso();
    const newRevision = Number(existing.revision) + 1;
    db.run('UPDATE conversations SET title = ?, updatedAt = ?, revision = ? WHERE id = ?', [title, now, newRevision, id]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_renamed',
      actor: input.actor,
      clientId: input.clientId,
      metadata: { title },
      resultingRevision: newRevision,
    });
    return getConversation(db, id);
  });
}

/** Idempotent: pinning an already-pinned conversation just refreshes
 * `pinnedAt`/`updatedAt` rather than throwing — the rail's pin toggle has no
 * meaningful "already in that state" error case worth surfacing. */
export function pinConversation(
  db: CoreDatabase,
  id: string,
  input: { actor: string; clientId?: string | null },
): ConversationRecord {
  return db.transaction(() => {
    const existing = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
    if (!existing) throw new CoreError('not_found', `conversation '${id}' not found`);
    const now = nowIso();
    const newRevision = Number(existing.revision) + 1;
    db.run('UPDATE conversations SET pinnedAt = ?, updatedAt = ?, revision = ? WHERE id = ?', [now, now, newRevision, id]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_pinned',
      actor: input.actor,
      clientId: input.clientId,
      resultingRevision: newRevision,
    });
    return getConversation(db, id);
  });
}

export function unpinConversation(
  db: CoreDatabase,
  id: string,
  input: { actor: string; clientId?: string | null },
): ConversationRecord {
  return db.transaction(() => {
    const existing = db.get<Record<string, unknown>>('SELECT * FROM conversations WHERE id = ?', [id]);
    if (!existing) throw new CoreError('not_found', `conversation '${id}' not found`);
    const now = nowIso();
    const newRevision = Number(existing.revision) + 1;
    db.run('UPDATE conversations SET pinnedAt = NULL, updatedAt = ?, revision = ? WHERE id = ?', [now, newRevision, id]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: id,
      eventType: 'conversation_unpinned',
      actor: input.actor,
      clientId: input.clientId,
      resultingRevision: newRevision,
    });
    return getConversation(db, id);
  });
}

const MAX_MESSAGE_CHARS = 100_000;

export interface AppendMessageInput {
  role: MessageRole;
  content: string;
  modelInvocationId?: string | null;
  actor: string;
  clientId?: string | null;
}

/**
 * Appends a message to a conversation. Messages are append-only (no update/delete
 * route) — this is the durable substitute for the old file-based SessionStore
 * transcript, now Core-owned and shared across VS Code windows.
 */
export function appendMessage(db: CoreDatabase, conversationId: string, rawInput: AppendMessageInput): ConversationMessageRecord {
  // A model's raw thought/channel markers are never part of what the operator is shown or what is stored.
  // Build 309: nor are Core's own turn-state markers (execution metadata, never part of an answer).
  const input = rawInput.role === 'assistant' ? { ...rawInput, content: stripInternalMarkers(stripReasoningMarkers(rawInput.content)) } : rawInput;
  if (input.content.length > MAX_MESSAGE_CHARS) {
    throw new CoreError('invalid_request', `message content exceeds ${MAX_MESSAGE_CHARS} characters`);
  }
  return db.transaction(() => {
    const conversation = db.get<{ id: string; revision: number }>('SELECT id, revision FROM conversations WHERE id = ?', [conversationId]);
    if (!conversation) throw new CoreError('not_found', `conversation '${conversationId}' not found`);
    // A message's origin decides what a cloud model may later see (cloudVisibleHistory keeps only assistant messages linked to a
    // cloud model call). A CLIENT (a caller that passes clientId; the engine does not) may not label text as model output: the
    // link is accepted only for an assistant message whose model call ran in THIS conversation, is not linked yet and is the
    // attempt's LAST call (an intermediate tool-loop call never carries a reply; verifier finding).
    if (input.modelInvocationId && input.clientId) {
      const owned = input.role === 'assistant' && db.get<{ id: string }>(
        `SELECT mi.id FROM model_invocations mi JOIN attempts a ON a.id = mi.attemptId JOIN requests r ON r.id = a.requestId
         WHERE mi.id = ? AND r.conversationId = ?
           AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.modelInvocationId = mi.id)
           AND NOT EXISTS (SELECT 1 FROM model_invocations later WHERE later.attemptId = mi.attemptId AND (later.startedAt > mi.startedAt OR (later.startedAt = mi.startedAt AND later.id > mi.id)))`, [input.modelInvocationId, conversationId]);
      if (!owned) throw new CoreError('invalid_request', 'modelInvocationId is accepted only on an assistant message whose model call ran in this conversation');
    }
    const id = newId('msg');
    const now = nowIso();
    const result = db.run(
      `INSERT INTO conversation_messages (id, conversationId, role, content, modelInvocationId, createdAt)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, conversationId, input.role, input.content, input.modelInvocationId ?? null, now],
    );
    db.run('UPDATE conversations SET updatedAt = ? WHERE id = ?', [now, conversationId]);
    recordRuntimeEvent(db, {
      domain: 'conversation',
      entityId: conversationId,
      eventType: 'message_appended',
      actor: input.actor,
      clientId: input.clientId,
      metadata: { messageId: id, role: input.role },
      resultingRevision: conversation.revision,
    });
    return {
      seq: Number(result.lastInsertRowid),
      id,
      conversationId,
      role: input.role,
      content: input.content,
      modelInvocationId: input.modelInvocationId ?? null,
      createdAt: now,
    };
  });
}

export interface ListMessagesFilter {
  limit?: number;
  afterSeq?: number;
  /** The answers as stored, with what Pandesh says about each turn in `status` beside it: for a view that shows the receipt. */
  statusApart?: boolean;
}

/** What Pandesh recorded about the turns of these conversations, by the message that answered. */
function statusByMessage(db: CoreDatabase, conversationIds: Iterable<string>): Map<string, TurnStatus> {
  const out = new Map<string, TurnStatus>();
  for (const id of conversationIds) {
    try {
      for (const r of db.all<{ messageId: string; status: string }>("SELECT messageId, json_extract(evidenceJson, '$.status') AS status FROM attempt_receipts WHERE conversationId = ? AND messageId IS NOT NULL AND json_extract(evidenceJson, '$.status') IS NOT NULL", [id])) out.set(r.messageId, JSON.parse(r.status) as TurnStatus);
    } catch { /* no receipts here: the answers stand as they are */ }
  }
  return out;
}

/**
 * Returns messages for exactly one conversation, in order. This is the only
 * supported way to read conversation history — callers must never concatenate
 * messages across conversations, which is the M32 "context isolation" guarantee
 * for Baat Kar (see docs/m32-architecture.md).
 */
export function listMessages(db: CoreDatabase, conversationId: string, filter: ListMessagesFilter = {}): ConversationMessageRecord[] {
  const limit = Math.min(filter.limit ?? 500, 2000);
  const afterSeq = filter.afterSeq ?? 0;
  // A branch stores only its later messages.  Its immutable ancestry is
  // projected here, so inherited messages retain their original identities,
  // attachment links, citations, and hashes without copying any evidence.
  // The recursive relation is bounded by the database shape (one parent per
  // conversation) and depth-capped defensively for corrupt legacy data.
  const rows = db.all<Record<string, unknown>>(
    `WITH RECURSIVE lineage(conversationId, branchPointMessageId, depth) AS (
       SELECT ? AS conversationId, NULL AS branchPointMessageId, 0 AS depth
       UNION ALL
       SELECT b.parentConversationId, b.branchPointMessageId, lineage.depth + 1
       FROM conversation_branches b JOIN lineage ON b.conversationId = lineage.conversationId
       WHERE lineage.depth < 32
     )
     SELECT m.*,
            COALESCE(
              mi.actualModel,
              mi.requestedModel,
              (SELECT ac.selectedModel FROM attempts a
               JOIN requests r ON r.id = a.requestId
               JOIN attempt_contexts ac ON ac.attemptId = a.id
               WHERE r.conversationId = m.conversationId AND a.createdAt <= m.createdAt
               ORDER BY a.createdAt DESC LIMIT 1)
            ) AS resolvedModel,
            COALESCE(
              mi.actualProvider,
              mi.requestedProvider,
              (SELECT ac.selectedProvider FROM attempts a
               JOIN requests r ON r.id = a.requestId
               JOIN attempt_contexts ac ON ac.attemptId = a.id
               WHERE r.conversationId = m.conversationId AND a.createdAt <= m.createdAt
               ORDER BY a.createdAt DESC LIMIT 1)
            ) AS resolvedProvider,
            mi.usageMetadata AS modelUsageMetadata,
            (SELECT a.id FROM attempts a
             JOIN requests r ON r.id = a.requestId
             WHERE r.conversationId = m.conversationId AND a.createdAt <= m.createdAt
             ORDER BY a.createdAt DESC LIMIT 1) AS fallbackAttemptId,
            (SELECT r.id FROM attempts a
             JOIN requests r ON r.id = a.requestId
             WHERE r.conversationId = m.conversationId AND a.createdAt <= m.createdAt
             ORDER BY a.createdAt DESC LIMIT 1) AS fallbackRequestId,
            (SELECT ac.workspaceRoot FROM attempts a
             JOIN requests r ON r.id = a.requestId
             JOIN attempt_contexts ac ON ac.attemptId = a.id
             WHERE r.conversationId = m.conversationId AND a.createdAt <= m.createdAt
             ORDER BY a.createdAt DESC LIMIT 1) AS fallbackWorkspace
     FROM conversation_messages m JOIN lineage l ON l.conversationId = m.conversationId
     LEFT JOIN model_invocations mi ON mi.id = m.modelInvocationId
     WHERE m.seq > ?
       AND (l.depth = 0 OR m.seq <= (SELECT seq FROM conversation_messages WHERE id = l.branchPointMessageId))
     ORDER BY m.seq ASC LIMIT ?`,
    [conversationId, afterSeq, limit],
  );
  // Messages Core itself posted (e.g. dev-story reports, actor `kkd:*`) were written by no model: they carry no model
  // badge and no model diagnostics, whatever attempt happened to run before them.
  const coreAuthored = new Set<string>();
  for (const cid of new Set(rows.filter((r) => r.role === 'assistant' && !r.modelInvocationId).map((r) => String(r.conversationId)))) {
    for (const e of db.all<{ messageId: string | null }>(
      "SELECT json_extract(metadata, '$.messageId') AS messageId FROM runtime_events WHERE domain = 'conversation' AND entityId = ? AND eventType = 'message_appended' AND actor LIKE 'kkd:%'",
      [cid],
    )) if (e.messageId) coreAuthored.add(e.messageId);
  }
  const status = statusByMessage(db, new Set(rows.filter((r) => r.role === 'assistant').map((r) => String(r.conversationId))));
  // Answers to tap belong to the last message only: once something follows it, the question is answered or gone.
  const last = rows[rows.length - 1];
  const choices = last?.role === 'assistant' && rows.length < limit ? choicesOf(db, String(last.id), last.fallbackAttemptId as string | null) : [];
  return rows.map((row) => {
    let diagnostics: any = null;
    if (row.modelUsageMetadata) {
      try {
        const parsed = JSON.parse(String(row.modelUsageMetadata));
        if (parsed && typeof parsed === 'object' && parsed.requestId) {
          diagnostics = parsed;
        }
      } catch {}
    }
    const byCore = coreAuthored.has(String(row.id));
    const resolvedModel = byCore ? null : ((row.resolvedModel as string) ?? null);
    const resolvedProvider = byCore ? null : ((row.resolvedProvider as string) ?? null);
    if (!diagnostics && !byCore && row.role === 'assistant' && (row.fallbackAttemptId || resolvedModel)) {
      diagnostics = {
        conversationId: String(row.conversationId),
        requestId: (row.fallbackRequestId as string) || 'req_legacy',
        attemptId: (row.fallbackAttemptId as string) || 'att_legacy',
        model: resolvedModel || 'unknown',
        provider: resolvedProvider || 'ollama',
        currentUserMessage: '',
        selectedWorkspace: (row.fallbackWorkspace as string) ?? null,
        messageHistoryCount: 0,
        contextTruncation: {
          truncated: false,
          omittedCount: 0,
        },
        toolInvocationIds: [],
        outputAssociation: {
          assistantMessageId: String(row.id),
          modelInvocationId: (row.modelInvocationId as string) ?? null,
        },
      };
    }
    return {
      seq: Number(row.seq),
      id: String(row.id),
      conversationId: String(row.conversationId),
      role: row.role as MessageRole,
      content: filter.statusApart ? String(row.content) : withStatus(String(row.content), status.get(String(row.id))),
      ...(filter.statusApart && status.has(String(row.id)) ? { status: status.get(String(row.id)) } : {}),
      modelInvocationId: (row.modelInvocationId as string) ?? null,
      createdAt: String(row.createdAt),
      model: resolvedModel,
      provider: resolvedProvider,
      diagnostics,
      ...(row === last && choices.length ? { choices } : {}),
    };
  });
}

function choicesOf(db: CoreDatabase, messageId: string, attemptId: string | null): string[] {
  if (!attemptId) return [];
  const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = ? ORDER BY sequence DESC LIMIT 1", [attemptId, REPLY_CHOICES_EVENT]);
  if (!row) return [];
  try { const m = JSON.parse(row.metadata) as { messageId?: string; choices?: unknown }; return m.messageId === messageId && Array.isArray(m.choices) ? m.choices.map(String) : []; } catch { return []; }
}
