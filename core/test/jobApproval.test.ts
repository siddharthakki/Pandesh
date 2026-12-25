import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { JOB_LINE, JobApprovals, jobCovers } from '../runtime/jobApproval';
import { startScriptedOllama, type ScriptedOllama } from './support/scriptedOllama';

const here = path.resolve(os.tmpdir());
const run = (command: string, workingDirectory = here, more: Record<string, unknown> = {}) => ({ toolName: 'run_checks', command, workingDirectory, ...more });

describe('one OK for the job', () => {
  it('covers running scripts and tests, in the folder that was allowed', () => {
    const jobs = new JobApprovals();
    expect(jobs.covering(run('node check.mjs'))).toBeNull();
    jobs.approved(run('python make.py', here, { cardText: `Run it?\n${JOB_LINE}` }), 'approval_1');
    for (const c of ['node check.mjs', 'python make.py --again', 'npm test', 'npx vitest run a.test.ts']) expect(jobs.covering(run(c)), c).toBe('approval_1');
    expect(jobs.covering(run('node check.mjs', path.join(here, 'other')))).toBeNull();
  });

  // The git commands that take work back are held by the same filter as in an Auto folder (chatShellB17, workspaceAutonomy332).
  it('never covers what cannot be taken back, leaves the folder or goes online', () => {
    const jobs = new JobApprovals();
    jobs.approved(run('python make.py', here, { cardText: JOB_LINE }), 'approval_1');
    for (const c of ['del a.txt', 'cmd /c "del a.txt"', 'npm install left-pad', 'pip install requests', 'curl https://example.com', 'move a.txt ..\\b.txt', 'iex $x', '& $tool x', 'type a.txt | powershell']) expect(jobs.covering(run(c)), c).toBeNull();
    expect(jobs.covering(run('node a.mjs', here, { alwaysAsk: true }))).toBeNull();
    expect(jobs.covering({ ...run('node a.mjs'), toolName: 'desktop_act' })).toBeNull();
  });

  it('only a card that said so counts for more than itself', () => {
    const jobs = new JobApprovals();
    jobs.approved(run('python make.py', here, { cardText: 'Pandesh wants to try the command you named' }), 'approval_1');
    jobs.approved(run('del a.txt', here, { cardText: JOB_LINE }), 'approval_2');
    expect(jobs.covering(run('node check.mjs'))).toBeNull();
    expect(jobCovers(run('npm install left-pad'))).toBe(false);
  });
});

describe.runIf(process.platform === 'win32')('the cards of a whole answer', () => {
  let dir: string; let ws: string; let db: CoreDatabase; let model: ScriptedOllama; let decider: NodeJS.Timeout | undefined;
  let steps: string[]; let cards: string[];
  let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
  const saved = process.env.KARKEDIKHA_OLLAMA_URL;

  beforeAll(async () => {
    model = await startScriptedOllama(() => { const command = steps.shift(); return command ? { tool: { name: 'run_checks', args: { command } } } : { text: 'Both scripts ran.' }; });
    process.env.KARKEDIKHA_OLLAMA_URL = model.url;
    Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
  });
  afterAll(async () => { if (saved === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = saved; await model.close(); });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-job-approval-')); ws = path.join(dir, 'work'); fs.mkdirSync(ws);
    db = openCoreDatabase(path.join(dir, 'core.db')).db; cards = [];
    for (const n of ['one', 'two', 'three']) fs.writeFileSync(path.join(ws, `${n}.cjs`), `require('fs').writeFileSync('${n}.txt', 'ran')`);
    fs.writeFileSync(path.join(ws, 'keep.txt'), 'mine');
  });
  afterEach(() => { if (decider) clearInterval(decider); try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(resolve: (card: string) => 'approved' | 'rejected'): Promise<void> {
    decider = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        const card = String(a.summary.cardText ?? '');
        try {
          resolveApproval(db, a.id, { hostVerified: true, resolution: resolve(card), attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'desktop' });
          cards.push(card);
        } catch { /* asked again on the next look */ }
      }
    }, 50);
    const text = `Run the scripts in ${ws}`; const conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
    const { request, attempt } = submitRequest(db, { clientId: 'desktop', currentMessage: text, requestedMode: 'baat_kar', conversationId, workspaceRoot: ws, requestedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` });
    const fence = acquireFence(db, attempt.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: attempt.id, requestId: request.id, conversationId, workspaceRoot: ws, prompt: text, currentMessage: text, fenceToken: fence.token, model: 'fake-model' });
  }

  it('asks once for three scripts, and again before it deletes', async () => {
    steps = ['node one.cjs', 'node two.cjs', 'node three.cjs', 'del keep.txt'];
    await turn((card) => card.includes('del keep.txt') ? 'rejected' : 'approved');
    expect(['one', 'two', 'three'].map((n) => fs.existsSync(path.join(ws, `${n}.txt`)))).toEqual([true, true, true]);
    expect(fs.readFileSync(path.join(ws, 'keep.txt'), 'utf8')).toBe('mine');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain(JOB_LINE); expect(cards[1]).toContain('del keep.txt'); expect(cards[1]).not.toContain(JOB_LINE);
    // What ran without a card is written down, with the OK it rests on.
    const auto = db.all<{ summary: string }>('SELECT summary FROM approvals').map((a) => JSON.parse(a.summary)).filter((s) => s.policyDecision === 'auto_authorize');
    expect(auto.map((s) => s.command)).toEqual(['node two.cjs', 'node three.cjs']);
    expect(auto[0].policyReason).toMatch(/covered by your OK for this job/);
  }, 60_000);

  it('a no covers nothing: the next command asks for itself', async () => {
    steps = ['node one.cjs', 'node two.cjs'];
    await turn((card) => card.includes('one.cjs') ? 'rejected' : 'approved');
    expect(fs.existsSync(path.join(ws, 'one.txt'))).toBe(false);
    expect(cards).toHaveLength(2);
  }, 60_000);
});
