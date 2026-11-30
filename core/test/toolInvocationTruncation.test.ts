/**
 * Acceptance 476 (2026-11-30): a large Gmail document collection was stored as a bare {truncated, originalBytes} stub, so
 * the model reading its result never saw any of it. The head of an over-long output is now kept, with a plain marker.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { completeToolInvocation, startToolInvocation } from '../domain/toolInvocations';

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinv-trunc-'));
  const db = openCoreDatabase(path.join(dir, 'core.db')).db;
  const conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  const attemptId = submitRequest(db, { clientId: 'desktop', currentMessage: 'x', requestedMode: 'saath_kar', conversationId, requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: 'c1' } as never).attempt.id;
  return { dir, db, attemptId };
}

describe('an over-long tool output keeps its head for the model', () => {
  it('stores the first part of the output with a TRUNCATED marker instead of a bare stub', () => {
    const { dir, db, attemptId } = seed();
    try {
      const inv = startToolInvocation(db, { attemptId, toolName: 'gmail_collect_documents', argsSummary: { query: 'has:attachment' }, actor: 'test' } as never);
      const big = Array.from({ length: 4000 }, (_, i) => `invoice ${i}: vendor V${i % 7}, amount ${i}.00 EUR`).join('\n');
      const done = completeToolInvocation(db, inv.id, { status: 'succeeded', exitCode: 0, evidence: { output: big, resultCategory: 'gmail_documents' }, actor: 'test' } as never);
      const ev = done.evidence as Record<string, unknown>;
      expect(ev.truncated).toBe(true);
      expect(String(ev.output)).toContain('invoice 0: vendor V0');
      expect(String(ev.output)).toContain('[TRUNCATED by Pandesh');
      expect(String(ev.output).length).toBeLessThan(25_000);
      expect(ev.resultCategory).toBe('gmail_documents');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('a small output is stored unchanged', () => {
    const { dir, db, attemptId } = seed();
    try {
      const inv = startToolInvocation(db, { attemptId, toolName: 'read_file', argsSummary: {}, actor: 'test' } as never);
      const done = completeToolInvocation(db, inv.id, { status: 'succeeded', exitCode: 0, evidence: { output: 'hello' }, actor: 'test' } as never);
      expect(done.evidence).toEqual({ output: 'hello' });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
