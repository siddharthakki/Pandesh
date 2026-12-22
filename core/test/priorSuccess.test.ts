import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { PRACTICE_ACTOR } from '../platform/skills/practiceTurns';
import { findPriorSuccess, priorSuccessFact, subjectWords } from '../runtime/priorSuccess';

let dir: string;
let db: CoreDatabase;
let n = 0;

/** One finished turn: its request, its judged state and the tools the main assistant ran (journal rows). */
function turn(message: string, state: string, tools: Array<[string, string]> = [], agentId: string | null = null): string {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 't' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `ps_${n++}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  recordRuntimeEvent(db, { domain: 'execution_quality', entityId: att.id, eventType: 'final_verification_recorded', actor: 'core', metadata: { state, performed: tools.map((t) => t[0]) } });
  db.run('PRAGMA foreign_keys = OFF');
  const now = new Date().toISOString();
  for (const [tool, status] of tools) {
    db.run(
      `INSERT INTO tool_execution_journal (invocationId, conversationId, requestId, attemptId, agentId, toolName, status, effect, startedAt, endedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'created', ?, ?)`,
      [`inv_${n++}`, conv.id, req.id, att.id, agentId, tool, status, now, now]);
  }
  db.run('PRAGMA foreign_keys = ON');
  return req.id;
}

describe('priorSuccess: reuse what Core verified before', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prior-success-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds the verified similar request and gives its tool sequence, repeats collapsed', () => {
    turn('Convert the invoices folder PDFs into one merged PDF on the desktop', 'verified',
      [['list_files', 'succeeded'], ['read_file', 'succeeded'], ['read_file', 'succeeded'], ['run_command', 'failed'], ['create_document', 'succeeded']]);
    const found = findPriorSuccess(db, 'Merge the PDFs in my invoices folder into one PDF please');
    expect(found?.tools).toEqual(['list_files', 'read_file', 'create_document']);
    const fact = priorSuccessFact(found)!;
    expect(fact).toContain('list_files -> read_file -> create_document');
    expect(fact).toContain('hint, not an instruction');
  });

  it('ignores turns that were not verified, unrelated requests, and the current request itself', () => {
    turn('Merge the PDFs in my invoices folder into one file', 'executed_unverified', [['create_document', 'succeeded']]);
    turn('Order pizza for dinner tonight', 'verified', [['browser_open', 'succeeded']]);
    const self = turn('Merge the PDFs in my invoices folder into one file', 'verified', [['create_document', 'succeeded']]);
    expect(findPriorSuccess(db, 'Merge the PDFs in my invoices folder into one file', { excludeRequestId: self })).toBeNull();
  });

  it('never takes an Academy practice turn as something that worked, by its event or by its receipt', () => {
    const id = turn('Write the quarterly report from the sales files', 'verified', [['write_file', 'succeeded']]); const ask = () => findPriorSuccess(db, 'Write a quarterly report from my sales files');
    db.run("INSERT INTO attempt_receipts (attemptId, requestId, conversationId, state, dimensionsJson, evidenceJson, schemaVersion, judgedAt, updatedAt) SELECT a.id, r.id, r.conversationId, 'VERIFIED', '{}', '{}', 1, a.createdAt, a.createdAt FROM attempts a JOIN requests r ON r.id = a.requestId WHERE r.id = ?", [id]);
    expect(ask()).not.toBeNull(); db.run('UPDATE requests SET clientId = ? WHERE id = ?', [PRACTICE_ACTOR, id]); expect(ask()).toBeNull();
  });

  it('needs a tool the main assistant ran itself; a verified turn with no successful chief tool is skipped', () => {
    turn('Back up the photos folder to the external drive', 'verified', [['copy_files', 'succeeded']], 'coding');
    expect(findPriorSuccess(db, 'Back up my photos folder to the external drive')).toBeNull();
  });

  it('short or filler-only requests never match', () => {
    turn('please do that now', 'verified', [['run_command', 'succeeded']]);
    expect(subjectWords('please do that now').size).toBe(0);
    expect(findPriorSuccess(db, 'please do that now')).toBeNull();
    expect(priorSuccessFact(null)).toBeNull();
  });
});
