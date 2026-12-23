/**
 * A list whose plan is wrong, through the real engine; only the model is scripted. Live 2026-12-23: Core refused the plan for one wrong agent, the
 * model's next answer was empty, and the person read "PARTLY DONE: still missing ..." although nothing had been started.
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
import { startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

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


const MESSAGE = 'Work through this list one after another in this folder. I will not be here.\n1. Sort the files in the folder "notes" into subfolders by type.\n2. Take the plants from nursery.pdf and save them as a table in plants.md.\n3. Write summary.md with the number of plants.';
type Step = { agent: string; title: string; brief: string; done_when: string; needs?: number[] };
const plan = (second: Partial<Step> = {}, third: Partial<Step> = {}) => ({ objective: 'Do the three jobs of the list', list: true, steps: [
  { agent: 'operations', title: 'Sort', brief: "Sort the files in the folder 'notes' into subfolders by type.", done_when: 'every file lies in a subfolder' },
  { agent: 'operations', title: 'Plants', brief: "Take the plants from 'nursery.pdf' and create a table of them in a new file named 'plants.md'.", done_when: "'plants.md' holds the plants of 'nursery.pdf'", ...second },
  { agent: 'operations', title: 'Summary', brief: 'Write summary.md with the number of plants.', done_when: 'summary.md exists', needs: [2], ...third }] as Step[] });
const NEEDS_BOTH = { agent: 'research', brief: 'Search the web for plant prices and save them as plants.md.' };

async function turn(answers: ScriptedReply[], after: ScriptedReply = { text: '' }) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: MESSAGE, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: MESSAGE, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', toolPermissionPolicy: { workspaceAccess: 'read_write' }, contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c-${Math.random()}` } as never);
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const queue = [...answers]; script = () => queue.shift() ?? after;
  const out = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: MESSAGE, currentMessage: MESSAGE, fenceToken: fence.token, model: 'fake-model', workspaceRoot: ws,
    delegation: { clientId: 'desktop', defaults: { selectedProvider: 'ollama', selectedModel: 'fake-model' }, run: async () => {}, cancel: () => {}, missions: { start: () => {}, cancel: () => {}, knownToolNames: () => ['read_file', 'list_directory', 'write_file', 'move_file', 'web_research', 'run_checks'] } } } as never);
  const events = (type: string) => db.all<{ m: string }>('SELECT metadata AS m FROM runtime_events WHERE entityId = ? AND eventType = ? ORDER BY sequence', [att.id, type]).map((x) => JSON.parse(x.m));
  const cards = db.all<{ s: string }>('SELECT summary AS s FROM approvals WHERE attemptId = ?', [att.id]).map((x) => String(JSON.parse(x.s).cardText ?? ''));
  return { reply: String((out as { reply?: string } | null)?.reply ?? ''), events, cards, missions: listMissions(db), attemptId: att.id };
}
const start = (args: unknown): ScriptedReply => ({ tool: { name: 'mission_start', args } } as ScriptedReply);
const EMPTY: ScriptedReply = { text: '' };
const STARTED: ScriptedReply = { text: 'I started your list of three jobs.' };

describe('a list whose plan has a slip', () => {
  it('starts at once when only the agent was wrong, and the card says who does the job', async () => {
    const r = await turn([start(plan({ agent: 'research' }, { needs: [3] })), STARTED]);
    expect(r.missions).toHaveLength(1);
    expect(r.missions[0].steps.map((s) => s.agentId)).toEqual(['operations', 'operations', 'operations']);
    expect(r.cards[0]).toContain('2. Plants (done by Operations: Research works in no folder)');
    expect(r.cards[0]).not.toMatch(/may use the internet/);
    expect(r.events('mission_plan_reask')).toEqual([]);
    expect(r.events('mission_plan_repaired')).toHaveLength(1);
  }, 60_000);

  it('takes an agent name that is only nearly right', async () => {
    const r = await turn([start(plan({ agent: 'Operations Agent' })), STARTED]);
    expect(r.missions).toHaveLength(1);
  }, 60_000);

  it('asks for the plan again with the reason, also after an empty answer', async () => {
    const r = await turn([start(plan(NEEDS_BOTH)), EMPTY, start(plan()), STARTED]);
    expect(r.missions).toHaveLength(1);
    expect(r.events('mission_plan_reask')).toHaveLength(1);
    expect(JSON.stringify(model.calls)).toMatch(/Your plan was refused: step 2 for the Research agent: it is to make or check the file plants\.md/);
    expect(r.reply).not.toMatch(/nothing was started|partly done|still missing/i);
  }, 60_000);

  it('asks twice at most, then says in plain words what was wrong and what to do, and nothing else', async () => {
    const r = await turn([start(plan(NEEDS_BOTH)), EMPTY, start(plan(NEEDS_BOTH)), EMPTY, start(plan(NEEDS_BOTH)), EMPTY, start(plan()), STARTED]);
    expect(r.missions).toHaveLength(0);
    expect(r.events('mission_plan_reask')).toHaveLength(2);
    expect(r.reply).toBe('**Nothing was started.** Your list was not begun, because job 2 ("Plants") needs files in your folder and something from outside it, and no agent can do both. Write it as two jobs, one that finds it out and one that saves it, and send the list again.');
    expect(r.cards).toEqual([]);
  }, 60_000);

  it('the same when the model never makes the call complete', async () => {
    const r = await turn([], start({ objective: 'Do the list', list: true, steps: [{ agent: 'operations', title: 'Sort' }] }));
    expect(r.missions).toHaveLength(0);
    expect(r.reply).toMatch(/^\*\*Nothing was started\.\*\* Your list was not begun, because the plan I made for it was not complete\./);
    expect(r.reply).not.toMatch(/partly done|missing/i);
  }, 60_000);

  it('does not ask again when the person said no', async () => {
    clearInterval(decider);
    decider = setInterval(() => { for (const a of listPendingApprovals(db)) { try { resolveApproval(db, a.id, { hostVerified: true, resolution: 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, actor: 'host:test', clientId: 'host' } as never); } catch { /* answered */ } } }, 50);
    const r = await turn([start(plan())], { text: 'You said no, so I started nothing.' });
    expect(r.missions).toHaveLength(0);
    expect(r.cards).toHaveLength(1);
    expect(r.events('mission_plan_reask')).toEqual([]);
  }, 60_000);
});
