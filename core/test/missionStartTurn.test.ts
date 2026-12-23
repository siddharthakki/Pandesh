/**
 * Live 2026-12-22: a chat turn that had started a mission ended "Partly done: still missing comparison.md" (the file the mission was
 * going to write), told the person it could not find the file, and was handed to a larger model that then competed with the mission.
 * The files a started mission will read and make are the mission's, not that turn's.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { listMissions } from '../domain/missions';
import { startDelegation } from '../domain/delegation';
import { transitionAttempt } from '../domain/attempts';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let dir: string; let ws: string; let db: CoreDatabase; let model: ScriptedOllama; let previousUrl: string | undefined; let decider: NodeJS.Timeout;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });
beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL; process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => { if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl; await model.close(); });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mission-turn-')); ws = path.join(dir, 'ws'); fs.mkdirSync(path.join(ws, 'notes'), { recursive: true }); fs.writeFileSync(path.join(ws, 'notes', 'quote-a.txt'), 'Price: 8450 EUR');
  db = openCoreDatabase(path.join(dir, 'core.db')).db; model.calls.length = 0;
  decider = setInterval(() => { for (const a of listPendingApprovals(db)) { try { resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, actor: 'host:test', clientId: 'host' } as never); } catch { /* answered */ } } }, 50);
});
afterEach(() => { clearInterval(decider); try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

const toolSaid: string[] = [];
const MESSAGE = 'Start a mission in the background (use mission_start). Compare the quotes in notes and leave a checked document, comparison.md, in this folder. Read notes/quote-a.txt first, then write comparison.md.';
async function turn(startMission: boolean) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: MESSAGE, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: MESSAGE, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', toolPermissionPolicy: { workspaceAccess: 'read_write' }, contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c-${startMission}` } as never);
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  let asked = false;
  script = (call) => {
    if (startMission && !asked) { asked = true; return { tool: { name: 'mission_start', args: { objective: 'Compare the quotes and leave comparison.md in the folder', steps: [{ agent: 'operations', title: 'Read the quotes', brief: 'Read notes/quote-a.txt and return every fact in it.' }, { agent: 'coding', title: 'Write the comparison', brief: 'Write comparison.md with a table of the quotes.' }] } } }; }
    const said = afterToolResult(call); if (said) toolSaid.push(said);
    return { text: 'I have started a mission in the background. You can keep talking to me.' };
  };
  const out = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: MESSAGE, currentMessage: MESSAGE, fenceToken: fence.token, model: 'fake-model', workspaceRoot: ws,
    delegation: { clientId: 'desktop', defaults: { selectedProvider: 'ollama', selectedModel: 'fake-model' }, run: async () => {}, cancel: () => {}, missions: { start: () => {}, cancel: () => {}, knownToolNames: () => ['run_system_diagnostics', 'get_system_info', 'read_file', 'list_directory', 'write_file', 'run_command'] } } } as never);
  return String((out as { reply?: string } | null)?.reply ?? '');
}

describe('the turn that starts a mission', () => {
  it('is not called partly done for the files the mission will make, and does not say it could not find them', async () => {
    const reply = await turn(true);
    expect(listMissions(db), toolSaid.join(' | ')).toHaveLength(1);
    expect(reply).toMatch(/started a mission/i);
    expect(reply).not.toMatch(/partly done|still missing|could not find/i);
    expect(model.calls.some((c) => /Check by Pandesh: the request is not finished/.test(JSON.stringify(c)))).toBe(false);
  }, 60_000);
  it('a turn that only says it started one is still judged by the missing file', async () => {
    const reply = await turn(false);
    expect(listMissions(db)).toHaveLength(0);
    expect(reply).toMatch(/partly done|still missing|missing|not done|did not|could not/i);
  }, 60_000);
});

describe('a review step', () => {
  it('is not judged by "the newly created" file it was asked to check (live: failed four times, all recoveries used up)', async () => {
    const old = new Date(Date.now() - 60_000);
    fs.writeFileSync(path.join(ws, 'comparison.md'), '| A | 8450 EUR |'); fs.utimesSync(path.join(ws, 'comparison.md'), old, old);
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'Check it', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', toolPermissionPolicy: {}, contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: 'c-review' } as never);
    const lead = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' }); transitionAttempt(db, lead.id, { toStatus: 'running', actor: 'test' });
    const brief = 'Compare the contents of the newly created comparison.md against the original quote file (quote-a.txt) to ensure every number and detail is accurate.';
    const child = startDelegation(db, { parentAttemptId: lead.id, toAgentId: 'reviewer', brief, grant: null, clientId: 'desktop', defaults: { selectedProvider: 'ollama', selectedModel: 'fake-model' }, workspaceRoot: ws, conversation: 'own' });
    const row = db.get<{ requestId: string; m: string; c: string }>('SELECT a.requestId AS requestId, r.currentMessage AS m, r.conversationId AS c FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [child.attemptId])!;
    const fence = acquireFence(db, child.attemptId!, { owner: 'test', actor: 'test' });
    let n = 0; const files = ['comparison.md', 'notes/quote-a.txt'];
    script = () => (n < files.length ? { tool: { name: 'read_file', args: { filePath: files[n++] } } } : { text: 'Verdict: ready. The price of 8450 EUR in comparison.md matches quote-a.txt.' });
    const out = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: child.attemptId, requestId: row.requestId, conversationId: row.c, prompt: row.m, currentMessage: row.m, fenceToken: fence.token, model: 'fake-model', workspaceRoot: ws } as never);
    const reply = String((out as { reply?: string } | null)?.reply ?? '');
    expect(reply).toMatch(/Verdict: ready/); expect(reply).not.toMatch(/partly done|still missing/i);
  }, 60_000);
});
