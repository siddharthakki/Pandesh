/**
 * Skill learning on the production chat path (piAgentEngine.executeAssistantTurn), end to end with a scripted local model:
 * a verified three-step file task becomes a draft, one approval card promotes it, and a paraphrased request with different
 * file names selects the skill (skills_selected), gets its steps as guidance, and is VERIFIED again with a ledger row.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import type { RunningApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { setSkillLearningMode } from '../domain/skillLearningMode';
import { getTurnReceipt } from '../runtime/turnReceipt';
import type { RuntimeExecutor } from '../runtime/executor';
import { startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const TOKEN = generateToken();
const toolResults = (call: ScriptedModelCall) => call.messages.filter((m) => m.role === 'tool').length;
const userText = (call: ScriptedModelCall) => JSON.stringify([...call.messages].reverse().find((m) => m.role === 'user')?.content ?? '').toLowerCase();
const everything = (call: ScriptedModelCall) => `${call.system}\n${JSON.stringify(call.messages)}`;

let model: ScriptedOllama;
let previousUrl: string | undefined;
let dir: string;
let ws: string;
let db: CoreDatabase;
let api: RunningApiServer;
let executor: RuntimeExecutor;
let Executor: typeof import('../runtime/executor').RuntimeExecutor;
let startApiServer: typeof import('../api/server').startApiServer;
let decider: NodeJS.Timeout | null = null;
const cards: string[] = [];

/** The script: the same three tools, in the same order, for both requests; only the file names differ. */
function script(call: ScriptedModelCall): ScriptedReply {
  const text = userText(call);
  // Causality probe (Build 324): this request follows the learned steps ONLY when Core put them in the prompt.
  if (text.includes('quarterly')) {
    const guided = everything(call).includes('WHAT WORKED BEFORE');
    const n = toolResults(call);
    if (guided) {
      if (n === 0) return { tool: { name: 'read_file', args: { filePath: 'layout.txt' } } };
      if (n === 1) return { tool: { name: 'write_file', args: { filePath: 'quarter.txt', content: 'Quarterly figures: fine.\n' } } };
      if (n === 2) return { tool: { name: 'copy_file', args: { from: 'quarter.txt', to: 'backup/quarter.txt' } } };
      return { text: 'I wrote quarter.txt and copied it to backup/quarter.txt.' };
    }
    if (n === 0) return { tool: { name: 'write_file', args: { filePath: 'quarter.txt', content: 'Quarterly figures: fine.\n' } } };
    return { text: 'I wrote quarter.txt.' };
  }
  const first = text.includes('weekly notes');
  const n = toolResults(call);
  if (n === 0) return { tool: { name: 'read_file', args: { filePath: first ? 'template.txt' : 'layout.txt' } } };
  if (n === 1) return { tool: { name: 'write_file', args: { filePath: first ? 'notes.txt' : 'summary.txt', content: first ? 'Weekly notes: all good.\n' : 'Budget summary: all good.\n' } } };
  if (n === 2) return { tool: { name: 'copy_file', args: { from: first ? 'notes.txt' : 'summary.txt', to: first ? 'backup/notes.txt' : 'backup/summary.txt' } } };
  return { text: first ? 'I wrote notes.txt and copied it to backup/notes.txt.' : 'I wrote summary.txt and copied it to backup/summary.txt.' };
}

beforeAll(async () => {
  model = await startScriptedOllama(script);
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Executor = (await import('../runtime/executor')).RuntimeExecutor;
  startApiServer = (await import('../api/server')).startApiServer;
}, 60_000);
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-pi-'));
  ws = path.join(dir, 'project');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'template.txt'), 'Template: heading, body.\n');
  fs.writeFileSync(path.join(ws, 'layout.txt'), 'Layout: title, figures.\n');
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  const broadcaster = new EventBroadcaster();
  executor = new Executor(db, broadcaster, { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
  api = await startApiServer({
    db, token: TOKEN, broadcaster, dataDir: dir, executor, onShutdown: () => {},
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 'skill-pi', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
  });
  cards.length = 0;
  // The person answers every card: file writes, the copy, and (in suggest mode) the one promotion card.
  decider = setInterval(() => {
    for (const a of listPendingApprovals(db)) {
      try {
        const raw = (a as unknown as { summary?: unknown }).summary;
        const summary = (typeof raw === 'string' ? JSON.parse(raw) : raw ?? {}) as Record<string, unknown>;
        resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' });
        cards.push(String(summary.toolName ?? ''));
      } catch { /* resolved meanwhile */ }
    }
  }, 50);
});
afterEach(async () => {
  if (decider) clearInterval(decider);
  await api.close();
  db.close();
  for (let i = 0; i < 20; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
});

async function ask(text: string): Promise<string> {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user' });
  appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
  const { attempt } = submitRequest(db, {
    clientId: 'desktop', currentMessage: text, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: ws,
    requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'confirm-mutations' },
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
  } as Parameters<typeof submitRequest>[1]);
  await executor.execute(attempt.id);
  return attempt.id;
}

const events = (attemptId: string, type: string) => db.all<{ metadata: string }>('SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = ?', [attemptId, type]);

describe('skill learning on the Pi chat path', () => {
  it('verified 3-step file task -> draft -> given first at the next job of that kind -> verified again -> card -> skill', async () => {
    const first = await ask('Please read template.txt, then write the weekly notes to notes.txt and make a backup copy of it in the backup folder.');
    const receipt = getTurnReceipt(db, first);
    expect({ state: receipt?.state, reason: receipt?.reason }).toEqual({ state: 'VERIFIED', reason: expect.any(String) });
    expect(fs.readFileSync(path.join(ws, 'backup', 'notes.txt'), 'utf8')).toContain('Weekly notes');

    // Learned: one draft with the steps, no values, nothing asked for. After one run nobody is asked anything.
    const learned = events(first, 'skill_learned');
    expect(learned).toHaveLength(1);
    const id = String(JSON.parse(learned[0].metadata).id);
    expect(cards).not.toContain('promote_skill');
    const files = (folder: string) => ['SKILL.md', 'workflow.json'].map((f) => fs.readFileSync(path.join(dir, folder, id, f), 'utf8'));
    expect(files('skill-proposals').join('')).not.toMatch(/notes\.txt|Weekly notes|backup\/notes/);
    const workflow = JSON.parse(files('skill-proposals')[1]!);
    expect(workflow.steps.map((s: { tool: string }) => s.tool)).toEqual(['read_file', 'write_file', 'copy_file']);
    expect(workflow).toMatchObject({ requires: [], needs: { folder: true, tools: ['read_file', 'write_file', 'copy_file'] } });

    // Reuse: another wording, other file names. Its writes still ask, each with its own card.
    const callsBefore = model.calls.length; const cardsBefore = cards.length;
    const second = await ask('Please read layout.txt, write the budget summary to summary.txt and make a backup copy in the backup folder.');
    expect(JSON.parse(events(second, 'skills_selected')[0]!.metadata).ids).toEqual([id]);
    expect(model.calls.slice(callsBefore).some((c) => everything(c).includes('WHAT WORKED BEFORE'))).toBe(true);
    expect(getTurnReceipt(db, second)?.state).toBe('VERIFIED');
    // The ledger has the use, once. Nobody compared the summary with its sources, so the skill gets no success for it: the person decides on the card.
    expect(db.all<{ skillId: string; outcome: string }>('SELECT skillId, outcome FROM skill_uses WHERE attemptId = ?', [second])).toEqual([{ skillId: id, outcome: 'UNVERIFIED' }]);
    // It worked twice: now one card, approved here, and it is a skill. Counted, not written a second time.
    expect(cards.slice(cardsBefore)).toContain('promote_skill');
    expect(cards.slice(cardsBefore)).toContain('copy_file');
    expect(fs.readdirSync(path.join(dir, 'skills'))).toEqual([id]);
    expect(JSON.parse(files('skills')[1]!)).toMatchObject({ version: 1, counters: { learned: 2 } });
  }, 120_000);

  it('REVIEW 2026-12-14 causality: the same request does the backup step only when the learned skill guides it, and only then is it a use', async () => {
    // Without a skill: no guidance, the model skips the backup copy, nothing is recorded as a skill use.
    const before = await ask('Please read layout.txt, write the quarterly figures to quarter.txt and make a backup copy of it in the backup folder.');
    expect(events(before, 'skills_selected')).toHaveLength(0);
    expect(fs.existsSync(path.join(ws, 'backup', 'quarter.txt'))).toBe(false);
    expect(db.all('SELECT skillId FROM skill_uses WHERE attemptId = ?', [before])).toEqual([]);
    fs.rmSync(path.join(ws, 'quarter.txt'), { force: true });
    // Learn the procedure from a verified turn.
    const teach = await ask('Please read template.txt, then write the weekly notes to notes.txt and make a backup copy of it in the backup folder.');
    const id = String(JSON.parse(events(teach, 'skill_learned')[0].metadata).id);
    // The same request again: guided, so it now makes the backup copy; the lifecycle says applied, and the ledger has it once.
    const after = await ask('Please read layout.txt, write the quarterly figures to quarter.txt and make a backup copy of it in the backup folder.');
    expect(JSON.parse(events(after, 'skills_selected')[0].metadata).ids).toContain(id);
    expect(fs.readFileSync(path.join(ws, 'backup', 'quarter.txt'), 'utf8')).toContain('Quarterly');
    const life = JSON.parse(events(after, 'skill_lifecycle')[0].metadata);
    expect(life.applied).toContain(id);
    expect(life.followed[id]).toEqual({ matched: 2, of: 2 }); // the changing steps: write, copy
    expect(db.all('SELECT skillId FROM skill_uses WHERE attemptId = ?', [after])).toEqual([{ skillId: id }]);
  }, 180_000);

  it('mode off: the same verified task leaves nothing behind', async () => {
    setSkillLearningMode(db, 'off', 'test');
    const first = await ask('Please read template.txt, then write the weekly notes to notes.txt and make a backup copy of it in the backup folder.');
    expect(getTurnReceipt(db, first)?.state).toBe('VERIFIED');
    expect(events(first, 'skill_learned')).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, 'skill-proposals'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
    expect(cards).not.toContain('promote_skill');
  }, 120_000);
});
