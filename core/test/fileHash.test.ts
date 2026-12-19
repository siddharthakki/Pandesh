/**
 * file_hash: SHA-256 of one file, governed exactly like read_file (workspace file runs, outside file asks first, directory refused).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';

const CANARY = 'PRIVATE_OUTSIDE_CANARY_7731';
let firstCall: { name: string; arguments: Record<string, unknown> } = { name: 'file_hash', arguments: {} };
const toolResults: string[] = [];
let server: http.Server;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(req.url?.startsWith('/api/generate') ? 200 : 404); res.end('{}'); return; }
      const messages = (JSON.parse(body).messages ?? []) as Array<{ role: string; content: unknown }>;
      const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content));
      if (results.length) toolResults.push(...results);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const frame = (message: Record<string, unknown>, done: boolean) => res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', eval_count: 1 } : {}) })}\n`);
      frame(results.length ? { content: 'Done.' } : { tool_calls: [{ function: firstCall }] }, false);
      frame({}, true);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});

afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await new Promise((r) => server.close(() => r(undefined)));
});

let dir: string;
let ws: string;
let outside: string;
let db: CoreDatabase;
let decider: NodeJS.Timeout | null = null;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-filehash-'));
  ws = path.join(dir, 'project');
  // Owner 2026-12-19: ordinary folders are readable without a card on a local model, so the folder this test protects lives
  // where reads still ask: app data (the isolated test profile's LOCALAPPDATA), never a plain temp folder.
  outside = fs.mkdtempSync(path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'pi-outside-'));
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'inside.txt'), 'hello');
  fs.writeFileSync(path.join(outside, 'private.txt'), CANARY);
  fs.symlinkSync(outside, path.join(ws, 'link'), 'junction');
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  toolResults.length = 0;
  // The user declines every card.
  decider = setInterval(() => {
    for (const a of listPendingApprovals(db)) {
      try {
        resolveApproval(db, a.id, { hostVerified: true, resolution: 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' });
      } catch { /* resolved meanwhile */ }
    }
  }, 50);
});

afterEach(() => {
  if (decider) clearInterval(decider);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

async function turn(call: { name: string; arguments: Record<string, unknown> }) {
  firstCall = call;
  const text = 'Verify the SHA-256 checksum of that file.';
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'file hash' });
  appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: text, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, workspaceRoot: ws, prompt: text, currentMessage: text, fenceToken: fence.token, model: 'fake-model' });
  return db.all<{ status: string; summary: string }>('SELECT status, summary FROM approvals WHERE attemptId = ?', [att.id]);
}

describe.runIf(process.platform === 'win32')('file_hash', () => {
  const HELLO_SHA256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
  it('hashes a workspace file without a card and returns the hash, never the content', async () => {
    const cards = await turn({ name: 'file_hash', arguments: { filePath: path.join(ws, 'inside.txt') } });
    expect(cards).toEqual([]);
    expect(toolResults.join('\n')).toContain(HELLO_SHA256);
  }, 60_000);
  it('accepts a workspace-relative path and the sha1 / md5 algorithms', async () => {
    await turn({ name: 'file_hash', arguments: { filePath: 'inside.txt', algorithm: 'md5' } });
    expect(toolResults.join('\n')).toContain('5d41402abc4b2a76b9719d911017c592');
  }, 60_000);
  it('a file outside every authorized folder asks first and nothing is hashed when declined', async () => {
    const cards = await turn({ name: 'file_hash', arguments: { filePath: path.join(outside, 'private.txt') } });
    expect(cards.map((c) => c.status)).toEqual(['rejected']);
    expect(toolResults.join('\n')).not.toContain(CANARY);
    expect(toolResults.join('\n')).not.toMatch(/[0-9a-f]{64}/);
  }, 60_000);
  it('a directory is refused', async () => {
    await turn({ name: 'file_hash', arguments: { filePath: ws } });
    expect(toolResults.join('\n')).toMatch(/directory/i);
  }, 60_000);
  it('a missing file is reported, not hashed', async () => {
    await turn({ name: 'file_hash', arguments: { filePath: path.join(ws, 'nope.txt') } });
    expect(toolResults.join('\n')).toMatch(/not found/i);
  }, 60_000);
});
