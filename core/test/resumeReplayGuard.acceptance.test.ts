/**
 * M2 acceptance through the real Pi engine: a task interrupted by a restart is resumed as a successor attempt, told what the
 * journal says was already done, and can never repeat a consequential call that attempt already made.
 *
 *   1. attempt 1 writes a.txt (journalled), then "dies": it is failed `Interrupted:` and a started-but-unfinished write of
 *      b.txt is left pending (the process died mid-call)
 *   2. resume -> successor of the same request; its prompt carries ALREADY DONE (a.txt) and STARTED BUT OUTCOME UNKNOWN (b.txt)
 *   3. the resumed model re-emits write a.txt (identical)  -> blocked: replay_prevented kind=done, the file is not rewritten
 *      and re-emits write b.txt (identical)               -> blocked: kind=unknown, told to check the real state first
 *      writes c.txt                                       -> runs normally
 *   4. a cancelled task and a completed task are not resumable
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { createConversation, appendMessage } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt, getAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { getAttemptContext } from '../domain/attemptContext';
import { startToolInvocation } from '../domain/toolInvocations';
import { deriveResultStatus } from '../domain/resultStatus';
import { listTaskOverview } from '../domain/taskOverview';
import { resumeInterruptedAttempt, resumeGuidance, summarizeForResume } from '../runtime/resumeAttempt';

interface ModelCall { messages: Array<{ role: string; content: unknown }>; system: string }
type Reply = { text?: string; tool?: { name: string; args: Record<string, unknown> } };
let server: http.Server; let previousUrl: string | undefined; let PiAgentEngineCtor: any;
let script: (call: ModelCall, toolResults: number) => Reply; let calls: ModelCall[] = [];
const textOf = (c: unknown): string => (typeof c === 'string' ? c : JSON.stringify(c ?? ''));
const frame = (res: http.ServerResponse, message: Record<string, unknown>, done: boolean) => res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (req.url?.startsWith('/api/chat')) {
        const payload = JSON.parse(body); const messages = payload.messages as ModelCall['messages'];
        const call: ModelCall = { system: textOf(messages.find((m) => m.role === 'system')?.content), messages: messages.filter((m) => m.role !== 'system' && m.role !== 'developer') };
        calls.push(call);
        let reply: Reply; try { reply = script(call, call.messages.filter((m) => m.role === 'tool').length); } catch (err) { reply = { text: `script error ${String(err)}` }; }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        if (reply.tool) frame(res, { tool_calls: [{ function: { name: reply.tool.name, arguments: reply.tool.args } }] }, false); else frame(res, { content: reply.text ?? '' }, false);
        frame(res, {}, true); res.end(); return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  PiAgentEngineCtor = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await new Promise<void>((r) => server.close(() => r()));
});

describe('resume after an interruption, with a replay guard', () => {
  let tempDir: string; let ws: string; let db: CoreDatabase; let decider: NodeJS.Timeout;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-resume-')); ws = path.join(tempDir, 'ws'); fs.mkdirSync(ws, { recursive: true });
    db = openDatabase(path.join(tempDir, 'core.db')); runMigrations(db); calls = [];
    decider = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        try { resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' }); } catch { /* decided */ }
      }
    }, 50);
  });
  afterEach(() => { clearInterval(decider); try { db.close(); } catch { /* closed */ } try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ } });

  const PROMPT = 'Create a.txt, b.txt and c.txt in this folder, each containing its own letter.';
  async function runAttempt(attemptId: string, requestId: string, conversationId: string, prompt = PROMPT) {
    const fence = acquireFence(db, attemptId, { owner: 'test', actor: 'test' });
    return new PiAgentEngineCtor().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId, requestId, conversationId, prompt, currentMessage: PROMPT, fenceToken: fence.token, model: 'fake-model', workspaceRoot: ws } as any);
  }
  function startTask() {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'resume' });
    appendMessage(db, conv.id, { role: 'user', content: PROMPT, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: PROMPT, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt',
      toolPermissionPolicy: { profile: 'local-core-question', worker: 'local-core', workspaceAccess: 'read_write' },
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` } as any);
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
    return { conv, req, att };
  }
  const events = (attemptId: string, type: string) => db.all<{ metadata: string }>('SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = ?', [attemptId, type]).map((e) => JSON.parse(e.metadata));

  it('resumes, tells the model what is done, and refuses identical repeats', async () => {
    const { conv, req, att } = startTask();
    // attempt 1: writes a.txt, then the process "dies" with a started-but-unfinished write of b.txt
    script = (_c, n) => (n === 0 ? { tool: { name: 'write_file', args: { filePath: 'a.txt', content: 'a' } } } : { text: 'Wrote a.txt.' });
    await runAttempt(att.id, req.id, conv.id);
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('a');
    startToolInvocation(db, { attemptId: att.id, toolName: 'write_file', argsSummary: { content: 'b', filePath: 'b.txt' }, actor: 'test' }); // never completed
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: KarkeDikha restarted while this task was running. It was not replayed automatically.' WHERE id = ?", [att.id]);
    expect(deriveResultStatus(db, att.id).status).toBe('interrupted');

    // Nothing resumes by itself: the task is listed as resumable (the Resume button), and stays untouched until the owner presses it.
    const listed = () => listTaskOverview(db, 50).find((r) => r.attemptId === att.id);
    expect(listed()?.resultStatus).toBe('interrupted');
    expect(listed()?.resumable).toBe(true);
    expect(db.get('SELECT 1 FROM attempts WHERE predecessorAttemptId = ?', [att.id])).toBeFalsy();

    const summary = summarizeForResume(db, att.id);
    expect(summary.done.join('\n')).toMatch(/write_file/);
    expect(summary.unknown.join('\n')).toMatch(/b\.txt/);
    expect(resumeGuidance(summary)).toMatch(/ALREADY DONE[\s\S]*STARTED BUT OUTCOME UNKNOWN/);

    const successor = resumeInterruptedAttempt(db, att.id, 'test');
    expect(successor.predecessorAttemptId).toBe(att.id);
    expect(resumeInterruptedAttempt(db, att.id, 'test').id).toBe(successor.id); // idempotent
    expect(listed()?.resumable).toBe(false); // already continued

    // the resumed model re-emits a.txt and b.txt (same args, other key order), then writes c.txt
    fs.writeFileSync(path.join(ws, 'a.txt'), 'a-before-resume-marker');
    // crash between the side effect and the journal commit: b.txt IS on disk although its invocation never completed
    fs.writeFileSync(path.join(ws, 'b.txt'), 'b');
    calls = [];
    script = (_c, n) => n === 0 ? { tool: { name: 'write_file', args: { content: 'a', filePath: 'a.txt' } } }
      : n === 1 ? { tool: { name: 'write_file', args: { content: 'b', filePath: 'b.txt' } } }
      : n === 2 ? { tool: { name: 'write_file', args: { filePath: 'c.txt', content: 'c' } } } : { text: 'a.txt existed already; I did not rewrite it. c.txt is created. b.txt needs a check.' };
    // The executor prefixes the request with the successor's stored guidance (executor.ts: retryGuidance + attempt_escalated).
    const guidance = getAttemptContext(db, successor.id).retryGuidance;
    expect(guidance).toMatch(/INTERRUPTED[\s\S]*ALREADY DONE/);
    const { reply } = await runAttempt(successor.id, req.id, conv.id, `${guidance}

The request:
${PROMPT}`) as { reply: string };

    expect(calls[0].messages.map((m) => textOf(m.content)).join('\n')).toMatch(/INTERRUPTED[\s\S]*ALREADY DONE[\s\S]*write_file/);
    const prevented = events(successor.id, 'replay_prevented');
    // a.txt holds something else now: not "already done" (the disk decides), but somebody's change, to be read before it is written over.
    expect(prevented.map((p) => p.kind).sort()).toEqual(['done', 'read_first']);
    // b.txt was begun and never confirmed; the disk holds exactly its content, so it is done, not unknown.
    expect(prevented.find((p) => p.kind === 'done')?.inPlace).toBe(true); // reconciled against the real file   // a.txt: journal says done (and the file was edited since: never clobbered)
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('a-before-resume-marker'); // not rewritten
    expect(fs.readFileSync(path.join(ws, 'b.txt'), 'utf8')).toBe('b');                        // already in place: not written again
    expect(db.all("SELECT 1 FROM tool_invocations WHERE attemptId = ? AND toolName = 'write_file' AND argsSummary LIKE '%b.txt%'", [successor.id])).toHaveLength(0);
    expect(fs.readFileSync(path.join(ws, 'c.txt'), 'utf8')).toBe('c');                        // new work ran
    expect(typeof reply).toBe('string');
    expect(getAttempt(db, successor.id).status).not.toBe('running');
  }, 90_000);

  it.each([['whole', false], ['changed once more after the read', true]])('a file the person edited after the cut is not overwritten unread (%s)', async (_n, again) => {
    const { conv, req, att } = startTask(); const a = path.join(ws, 'a.txt'); const gone = path.join(ws, 'b.txt');
    script = (_c, n) => (n === 0 ? { tool: { name: 'write_file', args: { filePath: 'a.txt', content: 'a' } } } : n === 1 ? { tool: { name: 'write_file', args: { filePath: 'b.txt', content: 'b' } } } : { text: 'Wrote both.' });
    await runAttempt(att.id, req.id, conv.id);
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: restarted while this task was running.' WHERE id = ?", [att.id]);
    fs.writeFileSync(a, 'a\nmy own line'); fs.rmSync(gone);
    const successor = resumeInterruptedAttempt(db, att.id, 'test');
    const mine = { tool: { name: 'write_file', args: { filePath: 'a.txt', content: 'a, in other words' } } }; const read = { tool: { name: 'read_file', args: { filePath: 'a.txt' } } };
    const seen: string[] = []; const last = (c: ModelCall) => textOf(c.messages.filter((m) => m.role === 'tool').at(-1)?.content);
    script = (c, n) => {
      if (n === 0) return mine;                                  // tries to write over the person's change at once
      seen[n] = last(c); if (n <= 2) expect(fs.readFileSync(a, 'utf8')).toBe('a\nmy own line');
      if (n === 1) return read;
      if (n === 2) { if (again) fs.writeFileSync(a, 'a\nmy own line\nand one more'); return { tool: { name: 'write_file', args: { filePath: 'a.txt', content: 'a, in other words\nmy own line' } } }; }
      if (n === 3) return { tool: { name: 'write_file', args: { filePath: 'b.txt', content: 'b' } } }; // the same text again, for a file that is gone
      return { text: 'Done.' };
    };
    await runAttempt(successor.id, req.id, conv.id);
    expect(seen[1]).toMatch(/a\.txt was written by this same task before, and it was changed since by somebody else/);
    expect(seen[2]).toMatch(/my own line/);
    if (again) { expect(seen[3]).toMatch(/changed again after you read it/); expect(fs.readFileSync(a, 'utf8')).toBe('a\nmy own line\nand one more'); }
    else expect(fs.readFileSync(a, 'utf8')).toBe('a, in other words\nmy own line');
    expect(fs.readFileSync(gone, 'utf8')).toBe('b');
    expect(events(successor.id, 'replay_prevented').map((p) => p.kind)).toEqual(again ? ['read_first', 'read_first'] : ['read_first']);
  }, 90_000);

  it("a reworded repeat of a consequential action is caught by meaning; an unknown outcome is settled by Core's own records", async () => {
    const { conv, req, att } = startTask();
    script = (_c, n) => (n === 0 ? { tool: { name: 'create_reminder', args: { title: 'Call Dr. Keller about the invoice', date: '2026-11-20', time: '09:00' } } } : { text: 'Reminder created.' });
    await runAttempt(att.id, req.id, conv.id);
    expect(db.all('SELECT 1 FROM everyday_reminders')).toHaveLength(1);
    // two calls were started and never finished: a note that DID land in Core's store, and a promise that did not
    startToolInvocation(db, { attemptId: att.id, toolName: 'create_note', argsSummary: { title: 'Parking', body: 'Ask the city office about parking permits before Friday' }, actor: 'test' });
    db.run("INSERT INTO everyday_notes (id, title, body, createdAt, updatedAt) VALUES ('n1', 'Parking', 'Ask the city office about parking permits before Friday', ?, ?)", [new Date().toISOString(), new Date().toISOString()]);
    startToolInvocation(db, { attemptId: att.id, toolName: 'create_commitment', argsSummary: { title: 'Send the signed contract to Priya' }, actor: 'test' });
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: KarkeDikha restarted while this task was running. It was not replayed automatically.' WHERE id = ?", [att.id]);
    const successor = resumeInterruptedAttempt(db, att.id, 'test');
    script = (_c, n) => n === 0 ? { tool: { name: 'create_reminder', args: { title: 'call dr keller about invoice', dueAt: new Date('2026-11-20T09:01').toISOString() } } }
      : n === 1 ? { tool: { name: 'create_note', args: { title: 'parking', body: 'Ask the city office about the parking permits before Friday.' } } }
      : n === 2 ? { tool: { name: 'create_commitment', args: { title: 'Send signed contract to Priya' } } } : { text: 'Done as far as possible.' };
    await runAttempt(successor.id, req.id, conv.id);
    const prevented = events(successor.id, 'replay_prevented');
    expect(prevented.map((p) => `${p.toolName}:${p.kind}`).sort()).toEqual(['create_note:done', 'create_reminder:done']);
    expect(db.all('SELECT 1 FROM everyday_reminders')).toHaveLength(1); // not created twice
    expect(db.all('SELECT 1 FROM everyday_notes')).toHaveLength(1);     // the note that landed was recognised, not duplicated
    expect(db.all('SELECT 1 FROM commitments')).toHaveLength(1);        // the promise that never landed ran once
  }, 90_000);

  it('does not resume a cancelled or a completed task', () => {
    const a = startTask().att; db.run("UPDATE attempts SET status = 'cancelled' WHERE id = ?", [a.id]);
    expect(() => resumeInterruptedAttempt(db, a.id, 'test')).toThrow(/stopped/);
    const b = startTask().att; db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [b.id]);
    expect(() => resumeInterruptedAttempt(db, b.id, 'test')).toThrow(/cannot be resumed/);
  });
});

// Build 326 (audit 2026-12-16, B2/B3): resuming an attempt that was already resumed, and the lists in the resume guidance.
import { recordJournalEntry } from '../domain/toolJournal';
import { resolveResume } from '../runtime/resumeAttempt';

describe('Build 326: resume resolves to the tail of the chain, and the guidance says what it cuts', () => {
  let tempDir: string; let db: CoreDatabase;
  beforeEach(() => { tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-resume-tail-')); db = openDatabase(path.join(tempDir, 'core.db')); runMigrations(db); });
  afterEach(() => { try { db.close(); } catch { /* closed */ } try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ } });

  const INTERRUPTED = "Interrupted: KarkeDikha restarted while this task was running. It was not replayed automatically.";
  function interruptedAttempt() {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'resume' });
    appendMessage(db, conv.id, { role: 'user', content: 'do it', actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'do it', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt',
      toolPermissionPolicy: { profile: 'local-core-question', worker: 'local-core', workspaceAccess: 'read_write' },
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` } as any);
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
    db.run("UPDATE attempts SET status = 'failed', failureReason = ? WHERE id = ?", [INTERRUPTED, att.id]);
    return att;
  }
  const interrupt = (id: string) => db.run("UPDATE attempts SET status = 'failed', failureReason = ? WHERE id = ?", [INTERRUPTED, id]);
  const attemptCount = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attempts')!.n;

  it('an already-resumed attempt whose successor was interrupted again is resumed from the tail, once', () => {
    const a = interruptedAttempt();
    const b = resolveResume(db, a.id, 'test');
    expect(b.outcome).toBe('created');
    interrupt(b.attempt.id); // the resumed run was interrupted too
    const c = resolveResume(db, a.id, 'test');
    expect(c.outcome).toBe('created');
    expect(c.attempt.predecessorAttemptId).toBe(b.attempt.id); // from the tail, not from A
    expect(attemptCount()).toBe(3);
    // asking again (same key / double click): the tail is C, which has not run yet -> no fourth attempt
    const again = resolveResume(db, a.id, 'test');
    expect(again.outcome).toBe('active');
    expect(again.attempt.id).toBe(c.attempt.id);
    expect(attemptCount()).toBe(3);
    expect(db.all('SELECT 1 FROM attempts WHERE predecessorAttemptId = ?', [a.id])).toHaveLength(1);
    expect(db.all('SELECT 1 FROM attempts WHERE predecessorAttemptId = ?', [b.attempt.id])).toHaveLength(1);
  });

  it('a running tail is reported as already running; nothing new is created', () => {
    const a = interruptedAttempt();
    const b = resolveResume(db, a.id, 'test').attempt;
    db.run("UPDATE attempts SET status = 'running' WHERE id = ?", [b.id]);
    const r = resolveResume(db, a.id, 'test');
    expect(r.outcome).toBe('active');
    expect(r.startable).toBeFalsy();
    expect(r.attempt.id).toBe(b.id);
    expect(attemptCount()).toBe(2);
  });

  it('a tail that finished or was stopped is an honest refusal, never "resumed"', () => {
    const a = interruptedAttempt();
    const b = resolveResume(db, a.id, 'test').attempt;
    db.run("UPDATE attempts SET status = 'completed', failureReason = NULL WHERE id = ?", [b.id]);
    const done = resolveResume(db, a.id, 'test');
    expect(done.outcome).toBe('not_resumable');
    expect(done.reason).toMatch(/finished|nothing to resume/);
    db.run("UPDATE attempts SET status = 'cancelled', failureReason = NULL WHERE id = ?", [b.id]);
    const stopped = resolveResume(db, a.id, 'test');
    expect(stopped.outcome).toBe('not_resumable');
    expect(stopped.reason).toMatch(/stopped/);
    expect(attemptCount()).toBe(2);
    expect(() => resumeInterruptedAttempt(db, a.id, 'test')).toThrow(/stopped/); // the legacy form refuses
  });

  const finishedInvocation = (tool: string, file: string): string => {
    const inv = startToolInvocation(db, { attemptId: currentAttemptId, toolName: tool, argsSummary: { filePath: file }, actor: 'test' });
    db.run("UPDATE tool_invocations SET status = 'succeeded' WHERE id = ?", [inv.id]);
    return inv.id;
  };
  let currentAttemptId = '';
  it('the guidance never cuts the OUTCOME UNKNOWN list and says how many done/read steps it does not list', () => {
    const a = interruptedAttempt(); currentAttemptId = a.id;
    for (let i = 0; i < 30; i += 1) {
      recordJournalEntry(db, { invocationId: finishedInvocation('write_file', `f${i}.txt`), attemptId: a.id, toolName: 'write_file', args: { filePath: `f${i}.txt`, content: 'x' }, status: 'succeeded', resultText: 'ok', startedAt: new Date().toISOString(), endedAt: new Date().toISOString() });
    }
    for (let i = 0; i < 15; i += 1) {
      recordJournalEntry(db, { invocationId: finishedInvocation('read_file', `r${i}.txt`), attemptId: a.id, toolName: 'read_file', args: { filePath: `r${i}.txt` }, status: 'succeeded', resultText: 'ok', startedAt: new Date().toISOString(), endedAt: new Date().toISOString() });
    }
    for (let i = 0; i < 14; i += 1) startToolInvocation(db, { attemptId: a.id, toolName: 'write_file', argsSummary: { content: 'u', filePath: `u${i}.txt` }, actor: 'test' });
    const summary = summarizeForResume(db, a.id);
    expect(summary.done).toHaveLength(25);
    expect(summary.doneOmitted).toBe(5);
    expect(summary.unknown).toHaveLength(14); // was cut to 10
    expect(summary.read).toHaveLength(12);
    expect(summary.readOmitted).toBe(3);
    const text = resumeGuidance(summary);
    expect(text).toMatch(/5 earlier completed steps are not listed/);
    for (let i = 0; i < 14; i += 1) expect(text).toContain(`u${i}.txt`);
    expect(resumeGuidance({ done: [], unknown: [], read: [] })).not.toMatch(/not listed/);
  });
});
