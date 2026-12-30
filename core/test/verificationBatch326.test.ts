/**
 * Build 326, verification / skills / workflows audit (2026-12-16): outcomes are proven by evidence, not by a lifecycle
 * that ended. Each block names the audit item it covers. Every check is deterministic (no model call).
 *   V1 mission step success needs the child's own evidence (C1)   V2 one bookkeeping predicate (A4)
 *   V3 mission_manage without an id stays in this conversation (C2)   V4 claim support by exact tool (A2)
 *   V5 an input-only file is not "the thing asked for" (A3)   V6 emails, domains, versions are not files (A6)
 *   V7 a spent time budget says TIMED OUT, a user Stop says Stopped (C4)   (V8 lives in skillLearning.test.ts)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation } from '../domain/conversations';
import { newId, nowIso } from '../domain/ids';
import { createMission, getMission, updateMission, updateMissionStep } from '../domain/missions';
import { MissionRunner, HELPER_TOOLS, judgeStepWork, renderMissionReport } from '../runtime/missionRunner';
import { buildMissionTools } from '../runtime/missionTools';
import { buildOutcomeReceipt } from '../runtime/outcomeReceipt';
import { saveTurnReceipt, INTERNAL_BOOKKEEPING_TOOLS, namedInputs, partitionScope, type TurnReceipt, type TurnEvidence } from '../runtime/turnReceipt';
import { PLAN_RECORD_TOOL_NAMES, SELF_LOOKUP_TOOL_NAMES, isBookkeepingTool } from '../runtime/bookkeepingTools';
import { NOT_A_STEP } from '../runtime/skillLearning';
import { LOOKUP_ONLY_TOOL } from '../runtime/piAgentEngine';
import { evaluateTurnOutcome, isConsequentialTool, judgeTurn, type TurnToolCall } from '../runtime/turnOutcome';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { fileRoleInRequest, verifyFileWrite } from '../runtime/callVerifiers';
import { stoppedWorkerReply } from '../runtime/opencodeEngine';

let dir: string;
let db: CoreDatabase;
let n = 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verification326-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function lead(message = 'Write the summary and have it checked') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {},
    selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  });
  return { conversationId: conv.id, attemptId: r.attempt.id };
}

// ---------------------------------------------------------------------------------------------------------------------
// V1: a mission step is not succeeded because its child's lifecycle ended with some answer

type Rec = { toolName: string; status: string };
const WRITE_BRIEF = 'Write the summary of the findings to summary.md in the working folder.';
const rec = (toolName: string, status = 'succeeded'): Rec => ({ toolName, status });

describe('V1 judgeStepWork (audit C1)', () => {
  it('the brief really is an action (the rules below depend on it)', () => {
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [], receiptState: null }).verdict).not.toBe('ok');
  });

  it('an action step with no tool call at all is unverified; failed when its own receipt says FAILED or BLOCKED', () => {
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [], receiptState: null })).toMatchObject({ verdict: 'unverified' });
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [], receiptState: 'UNVERIFIED' }).verdict).toBe('unverified');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [], receiptState: 'FAILED' }).verdict).toBe('failed');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [], receiptState: 'BLOCKED' }).verdict).toBe('failed');
  });

  it('bookkeeping calls (find_skill, update_plan, ...) are not work: an action step that only ran those is not done', () => {
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('find_skill'), rec('read_skill'), rec('update_plan')], receiptState: null }).verdict).toBe('unverified');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('find_skill'), rec('write_file', 'failed')], receiptState: null }).verdict).toBe('failed');
  });

  it('every real tool call failed -> failed, whatever the answer said', () => {
    const verdict = judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file', 'failed'), rec('write_file', 'failed')], receiptState: 'UNVERIFIED' });
    expect(verdict.verdict).toBe('failed');
    expect(verdict.reason).toMatch(/every tool call it made failed \(write_file\)/);
  });

  it('REGRESSION: at least one successful real call, or a verified receipt, keeps the step succeeded', () => {
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file')], receiptState: null }).verdict).toBe('ok');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file'), rec('write_file', 'failed')], receiptState: 'UNVERIFIED' }).verdict).toBe('ok');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file')], receiptState: 'VERIFIED' }).verdict).toBe('ok');
    expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file')], receiptState: 'OUT_OF_SCOPE' }).verdict).toBe('ok');
  });

  it('a successful call does not hide that the step\'s own check judged it failed, blocked or only partly done', () => {
    for (const state of ['FAILED', 'BLOCKED', 'PARTIAL']) {
      expect(judgeStepWork({ kind: 'work', brief: WRITE_BRIEF, records: [rec('write_file')], receiptState: state }).verdict).toBe('unverified');
    }
  });

  it('REGRESSION: answer-only steps (research, review, explain, summarise) still succeed with no tool and nothing written', () => {
    for (const brief of ['Summarise what you found about the disk usage.', 'Explain why the build is slow.', 'Which of the two options is cheaper? Compare them.', 'Carry out step 1 of the plan.']) {
      expect(judgeStepWork({ kind: 'work', brief, records: [], receiptState: null })).toEqual({ verdict: 'ok', reason: null });
      expect(judgeStepWork({ kind: 'work', brief, records: [], receiptState: 'ANSWERED' }).verdict).toBe('ok');
    }
    expect(judgeStepWork({ kind: 'review', brief: WRITE_BRIEF, records: [], receiptState: 'FAILED' }).verdict).toBe('ok');
  });
});

describe('V1 the runner and the headline (audit C1)', () => {
  const mission = (steps: Array<{ agentId: string; title?: string; brief: string; kind?: 'work' | 'review' }>, objective = 'Write the findings summary and check it') => {
    const l = lead();
    return createMission(db, {
      conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective, workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
      steps: steps.map((s, i) => ({ agentId: s.agentId, title: s.title ?? `Step ${i + 1}`, brief: s.brief, kind: s.kind })),
    });
  };
  type Out = { answer?: string; tools?: Array<{ name: string; status?: string; evidence?: string }>; receipt?: TurnReceipt['state']; correctness?: Partial<TurnReceipt['dimensions']['correctness']> };
  function runnerFor(script: (ctx: { attemptId: string; brief: string }) => Out) {
    const executor = {
      async execute(attemptId: string) {
        const row = db.get<{ conversationId: string; brief: string }>('SELECT q.conversationId AS conversationId, q.currentMessage AS brief FROM attempts a JOIN requests q ON q.id = a.requestId WHERE a.id = ?', [attemptId])!;
        const out = script({ attemptId, brief: row.brief });
        for (const t of out.tools ?? []) db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, t.name, '{}', t.status ?? 'succeeded', nowIso(), nowIso(), t.evidence ?? '{}']);
        if (out.answer) appendMessage(db, row.conversationId, { role: 'assistant', content: out.answer, actor: 'test' });
        if (out.receipt) saveTurnReceipt(db, receiptOf(attemptId, out.receipt, out.correctness), null);
        db.run('UPDATE attempts SET status = ? WHERE id = ?', ['completed', attemptId]);
      },
      cancel() { /* nothing runs long here */ },
    };
    return new MissionRunner({ db, executor, pollMs: 5, setHandoffFacts: () => undefined, knownToolNames: () => ['write_file', 'read_file', 'find_skill'] });
  }
  async function settle(r: MissionRunner, id: string) {
    for (let i = 0; i < 600 && (r.isRunning(id) || getMission(db, id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
    return getMission(db, id);
  }

  it('a step that asked for a file but ran only find_skill and answered is unverified: the mission is "with issues", never "Mission complete"', async () => {
    const m = mission([{ agentId: 'coding', brief: WRITE_BRIEF }]);
    const r = runnerFor(() => ({ answer: 'I wrote summary.md with the findings.', tools: [{ name: 'find_skill' }] }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].status).toBe('unverified');
    expect(done.status).toBe('completed_with_issues');
    expect(done.steps[0].evidence?.caveats?.join(' ')).toMatch(/no tool call that does it was recorded/);
    expect(renderMissionReport(done, (id) => id, null)).not.toMatch(/Mission complete/);
    expect(buildOutcomeReceipt(db, m.id).headline).toBe('Done, with points to check');
  });

  it('a step whose every tool call failed is failed and the mission stops there', async () => {
    const m = mission([{ agentId: 'coding', brief: WRITE_BRIEF }, { agentId: 'coding', brief: 'Write a second file other.md with the figures.' }]);
    const r = runnerFor(() => ({ answer: 'Done, the file is written.', tools: [{ name: 'write_file', status: 'failed' }] }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].status).toBe('failed');
    expect(done.steps[0].error).toMatch(/every tool call it made failed/);
    expect(done.steps[1].status).toBe('skipped');
    expect(done.status).toBe('failed');
  });

  it('a step whose own receipt says FAILED after the model answered is failed (advice instead of action)', async () => {
    const m = mission([{ agentId: 'coding', brief: WRITE_BRIEF }]);
    const r = runnerFor(() => ({ answer: 'You could write summary.md like this: ...', receipt: 'FAILED' }));
    r.start(m.id);
    expect((await settle(r, m.id)).steps[0].status).toBe('failed');
  });

  it('a written file nobody checked: the step stays done, and the mission says so instead of "checked"', async () => {
    const m = mission([{ agentId: 'coding', brief: WRITE_BRIEF }]);
    const r = runnerFor(() => ({ answer: 'summary.md is written.', tools: [{ name: 'write_file' }], receipt: 'UNVERIFIED' }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].status).toBe('succeeded');
    expect(done.status).toBe('completed');
    const card = buildOutcomeReceipt(db, m.id);
    expect(card.headline).toBe('Done, but not checked');
    expect(card.proof).toEqual({ proven: false, checked: [], notChecked: ['whether the result is what you asked for'] });
    expect(renderMissionReport(done, (id) => id, null)).toMatch(/Mission done, not checked[\s\S]*\*\*Not checked\*\*\n- whether the result is what you asked for/);
  });

  it('"done and checked" names the check, and figures nobody compared take it away', async () => {
    const wrote = { tool: 'write_file', name: 'content_as_written', ok: true };
    const run = async (correctness: Partial<TurnReceipt['dimensions']['correctness']>) => {
      const m = mission([{ agentId: 'coding', brief: WRITE_BRIEF }, { agentId: 'reviewer', kind: 'review', brief: 'Look at the file.' }]);
      const r = runnerFor(({ brief }) => /Look at the file/.test(brief) ? { answer: 'Verdict: ready.', tools: [{ name: 'read_file' }] } : { answer: 'summary.md is written.', tools: [{ name: 'write_file' }], receipt: 'VERIFIED', correctness });
      r.start(m.id);
      const done = await settle(r, m.id);
      return { card: buildOutcomeReceipt(db, m.id), report: renderMissionReport(done, (id) => id, null), summary: done.resultSummary };
    };
    const good = await run({ result: 'confirmed', checks: [wrote] });
    expect(good.card.headline).toBe('Done and checked');
    expect(good.card.proof.checked).toEqual(['it holds what was written']);
    expect(good.report).toMatch(/Mission done and checked/);
    const figures = await run({ result: 'confirmed', checks: [wrote], notCompared: 'whether the figures are right' });
    expect(figures.card.headline).toBe('Done, but not checked');
    expect(figures.card.proof).toEqual({ proven: false, checked: ['it holds what was written'], notChecked: ['whether the figures are right'] });
    expect(figures.summary).toBe('All steps are done. Not checked: whether the figures are right.');
  });

  it('REGRESSION: an answer-only step with no tool still succeeds (no false failure), but it is not called checked', async () => {
    const m = mission([{ agentId: 'research', brief: 'Summarise the disk usage in two sentences.' }]);
    const r = runnerFor(() => ({ answer: 'Most of the space is used by the downloads folder.' }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].status).toBe('succeeded');
    expect(done.status).toBe('completed');
    expect(buildOutcomeReceipt(db, m.id).headline).toBe('Done, but not checked');
    expect(renderMissionReport(done, (id) => id, null)).not.toMatch(/Mission complete\b/);
  });
});

function receiptOf(attemptId: string, state: TurnReceipt['state'], correctness: Partial<TurnReceipt['dimensions']['correctness']> = {}): TurnReceipt {
  const evidence: TurnEvidence = { objective: '', toolCalls: [], filesRead: [], filesCreated: [], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [] };
  return {
    schemaVersion: 1, attemptId, requestId: null, conversationId: null, state, judgedState: '', cause: '', reason: 'test', judgedAt: nowIso(), evidence,
    dimensions: { completion: { result: 'unknown', reason: 'test' }, correctness: { result: 'not_checked', checks: [], ...correctness }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// V2: one definition of "lookup / bookkeeping, not real work"

describe('V2 shared bookkeeping predicate (audit A4)', () => {
  const SHARED = ['find_skill', 'read_skill', 'capability_explain', 'provider_readiness', 'recall_execution'];

  it('find_skill, read_skill, capability_explain, provider_readiness and recall_execution are treated the same in all four lists', () => {
    for (const tool of SHARED) {
      expect(isBookkeepingTool(tool), tool).toBe(true);
      expect(LOOKUP_ONLY_TOOL.test(tool), `LOOKUP_ONLY_TOOL ${tool}`).toBe(true);
      expect(INTERNAL_BOOKKEEPING_TOOLS.has(tool), `INTERNAL_BOOKKEEPING_TOOLS ${tool}`).toBe(true);
      expect(HELPER_TOOLS.has(tool), `HELPER_TOOLS ${tool}`).toBe(true);
      expect(NOT_A_STEP.has(tool), `NOT_A_STEP ${tool}`).toBe(true);
    }
  });

  it('every shared name is in each derived list; the plan-record tools are bookkeeping and "lookup only" too', () => {
    for (const tool of [...SELF_LOOKUP_TOOL_NAMES, ...PLAN_RECORD_TOOL_NAMES]) {
      expect(LOOKUP_ONLY_TOOL.test(tool), tool).toBe(true);
      expect(INTERNAL_BOOKKEEPING_TOOLS.has(tool), tool).toBe(true);
      expect(NOT_A_STEP.has(tool), tool).toBe(true);
    }
  });

  it('the documented differences stay: a memory write or skill proposal is a helper for missions, but not bookkeeping', () => {
    for (const tool of ['memory_remember', 'propose_skill']) {
      expect(HELPER_TOOLS.has(tool)).toBe(true);
      expect(isBookkeepingTool(tool)).toBe(false);
      expect(INTERNAL_BOOKKEEPING_TOOLS.has(tool)).toBe(false);
    }
  });

  it('REGRESSION: real work is never bookkeeping', () => {
    for (const tool of ['write_file', 'gmail_send_draft', 'create_reminder', 'copy_file', 'run_checks', 'calendar_create_event']) {
      expect(isBookkeepingTool(tool), tool).toBe(false);
      expect(LOOKUP_ONLY_TOOL.test(tool) && !isConsequentialTool(tool), tool).toBe(false);
    }
  });

  /** The engine's own feed into judgeTurn (otherWork), reproduced from piAgentEngine. */
  const judged = (tools: string[], requestKind: 'action' | 'answer' = 'action') => {
    const calls: TurnToolCall[] = tools.map((tool) => ({ tool, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } }));
    const others = calls.filter((t) => t.status !== 'running' && !LOOKUP_ONLY_TOOL.test(t.tool) && !isConsequentialTool(t.tool));
    return judgeTurn({
      calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind, asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0,
      otherWork: others.some((t) => t.status === 'completed'),
    });
  };

  it('an action request whose only tool was find_skill, followed by advice, is failed / advice_instead_of_action', () => {
    for (const tool of SHARED) {
      const j = judged([tool]);
      expect({ tool, state: j.state, cause: j.cause }).toEqual({ tool, state: 'failed', cause: 'advice_instead_of_action' });
    }
    expect(judged(['find_skill', 'read_skill', 'update_plan', 'todo_write']).state).toBe('failed');
  });

  it('REGRESSION: the same request with a real tool is not judged advice; an answer request stays answered', () => {
    expect(judged(['find_skill', 'write_file']).state).toBe('executed_unverified');
    expect(judged(['find_skill'], 'answer').state).toBe('answered');
    expect(judged(['open_local_file']).state).toBe('executed_unverified');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V3: mission_manage with no id acts on THIS conversation only

describe('V3 mission_manage scoping (audit C2)', () => {
  const setup = () => {
    const here = lead('Write the weekly notes');
    const other = lead('A mission in another chat');
    const started: string[] = [];
    const cancelled: string[] = [];
    const make = (l: { conversationId: string; attemptId: string }, status: 'failed' | 'running') => {
      const m = createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'A real objective for this mission', workspaceRoot: dir, steps: [{ agentId: 'operations', title: 't', brief: 'check the disks please' }] });
      if (status === 'failed') updateMission(db, m.id, { status: 'failed' });
      return m;
    };
    const [, manage] = buildMissionTools({
      db, attemptId: here.attemptId, conversationId: here.conversationId, clientId: 'test-client', workspaceRoot: null, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
      runner: { start: (id) => started.push(id), cancel: (id) => cancelled.push(id) }, checkStep: () => null,
      askInternet: async () => ({ ok: true, approvalId: 'appr_x' }), record: () => undefined, missionsRoot: path.join(dir, 'missions'),
    });
    return { manage, here, other, make, started, cancelled };
  };
  const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;

  it('"continue" with no id never resumes another conversation\'s mission: nothing changes and the reply names it', async () => {
    const { manage, other, make, started } = setup();
    const theirs = make(other, 'failed');
    const res = await manage.execute('t', { action: 'continue' });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/another conversation/);
    expect(text(res)).toContain(theirs.id);
    expect(started).toEqual([]);
    expect(getMission(db, theirs.id).status).toBe('failed');
  });

  it('"cancel" with no id never cancels another conversation\'s running mission', async () => {
    const { manage, other, make, cancelled } = setup();
    const theirs = make(other, 'running');
    const res = await manage.execute('t', { action: 'cancel' });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/another conversation/);
    expect(cancelled).toEqual([]);
    expect(getMission(db, theirs.id).cancelRequestedAt).toBeFalsy();
  });

  it('REGRESSION: with an explicit id the other conversation\'s mission is continued / cancelled as before', async () => {
    const { manage, other, make, started, cancelled } = setup();
    const failed = make(other, 'failed');
    expect(text(await manage.execute('t', { action: 'continue', mission: failed.id }))).toMatch(/MISSION CONTINUED/);
    expect(started).toEqual([failed.id]);
    const running = getMission(db, failed.id);
    expect(running.status).toBe('running');
    expect(text(await manage.execute('t', { action: 'cancel', mission: running.id }))).toMatch(/CANCEL REQUESTED/);
    expect(cancelled).toEqual([running.id]);
  });

  it('REGRESSION: with no id, a resumable / running mission of THIS conversation is still found', async () => {
    const { manage, here, other, make, started, cancelled } = setup();
    make(other, 'failed');
    const mine = make(here, 'failed');
    expect(text(await manage.execute('t', { action: 'continue' }))).toMatch(/MISSION CONTINUED/);
    expect(started).toEqual([mine.id]);
    await new Promise((r) => setTimeout(r, 5)); appendMessage(db, here.conversationId, { role: 'user', content: 'stop it', actor: 'test' }); // the model stops nothing it started in the same answer
    expect(text(await manage.execute('t', { action: 'cancel' }))).toMatch(/CANCEL REQUESTED/);
    expect(cancelled).toEqual([mine.id]);
  });

  it('REGRESSION: "status" with no id still shows the most recent mission anywhere', async () => {
    const { manage, other, make } = setup();
    const theirs = make(other, 'running');
    expect(text(await manage.execute('t', { action: 'status' }))).toContain(theirs.id.slice(0, 12));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V4: claim support by exact tool

describe('V4 claim support (audit A2)', () => {
  const withheld = (reply: string, tools: string[]) => withholdUnsupportedActionClaims(reply, tools).withheld.map((w) => w.kind);

  it('"I emailed Bob" is not supported by send_to_phone or any tool with "post" in its name', () => {
    expect(withheld('I emailed it to Bob.', ['send_to_phone'])).toEqual(['message']);
    expect(withheld('I have sent the email to Bob.', ['send_to_phone', 'whatsapp_send_message'])).toEqual(['message']);
    expect(withheld('I emailed it to Bob.', ['compost_report', 'postmortem_read', 'list_posts'])).toEqual(['message']);
    expect(withheld('I have sent the email to Bob.', ['compost_report', 'postmortem_read', 'list_posts'])).toEqual(['message']);
  });

  it('"I sent it to your phone" is not supported by an email tool', () => {
    expect(withheld('I sent it to your phone.', ['gmail_send_draft'])).toEqual(['message']);
  });

  it('"I completed the tasks" is not supported by a read-only or bookkeeping tool', () => {
    expect(withheld('I have completed the tasks you asked for.', ['read_file', 'list_directory', 'web_research'])).toEqual(['execution']);
    expect(withheld('I have completed the tasks you asked for.', ['find_skill', 'update_plan', 'update_task_outcome'])).toEqual(['execution']);
    expect(withheld('I have completed the tasks you asked for.', [])).toEqual(['execution']);
  });

  it('REGRESSION: each genuine pairing still supports its claim', () => {
    expect(withheld('I emailed it to Bob.', ['gmail_send_draft'])).toEqual([]);
    expect(withheld('I have sent the email to Bob.', ['gmail_send_draft'])).toEqual([]);
    expect(withheld('I sent it to your phone.', ['send_to_phone'])).toEqual([]);
    expect(withheld('I sent it to your phone via WhatsApp.', ['whatsapp_send_message'])).toEqual([]);
    expect(withheld("I've saved the report to summary.md.", ['write_file'])).toEqual([]);
    expect(withheld("I've set a reminder for Tuesday at 14:00.", ['create_reminder'])).toEqual([]);
    expect(withheld("I've added the meeting to your calendar.", ['calendar_create_event'])).toEqual([]);
    expect(withheld('I have sent the message.', ['github_comment_on_issue'])).toEqual([]);
    expect(withheld('I have sent it.', ['operate_send'])).toEqual([]);
  });

  it('REGRESSION: "I completed the tasks" after a tool that acted is still supported', () => {
    expect(withheld('I have completed the tasks you asked for.', ['read_file', 'write_file'])).toEqual([]);
    expect(withheld('I have completed the tasks you asked for.', ['create_reminder'])).toEqual([]);
    expect(withheld('I have completed the tasks you asked for.', ['run_checks'])).toEqual([]);
    expect(withheld('I have completed the tasks you asked for.', ['open_local_file'])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V5: an input-only file is not "the artifact asked for"

describe('V5 file role (audit A3)', () => {
  const write = (name: string, text: string) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

  it('a file the request names only as INPUT, overwritten, does not cover the objective', () => {
    const f = write('data.csv', 'a,b\n');
    const request = 'Write a summary of data.csv into summary.md';
    expect(fileRoleInRequest(request, f)).toBe('input');
    expect(verifyFileWrite(f, 'a,b\n', undefined, request)).toMatchObject({ ok: true });
    expect(verifyFileWrite(f, 'a,b\n', undefined, request).coversObjective).toBeUndefined();
    expect(verifyFileWrite(f, 'a,b\n', undefined, 'Please summarise the sales figures from data.csv for me.').coversObjective).toBeUndefined();
  });

  it('the output file of the same request is covered', () => {
    const f = write('summary.md', '# s\n');
    const request = 'Write a summary of data.csv into summary.md';
    expect(fileRoleInRequest(request, f)).toBe('output');
    expect(verifyFileWrite(f, '# s\n', undefined, request).coversObjective).toBe(true);
  });

  it('an unclear role leaves it undefined, never false', () => {
    const f = write('notes.txt', 'x');
    expect(fileRoleInRequest('Please look at notes.txt', f)).toBe('unknown');
    expect(verifyFileWrite(f, 'x', undefined, 'Please look at notes.txt').coversObjective).toBeUndefined();
  });

  it('REGRESSION: files named as the thing to make or change still verify', () => {
    const notes = write('notes.txt', 'weekly');
    expect(verifyFileWrite(notes, 'weekly', undefined, 'Write the weekly notes to notes.txt please').coversObjective).toBe(true);
    expect(fileRoleInRequest('Fix the typo in notes.txt', notes)).toBe('output');
    expect(verifyFileWrite(notes, 'weekly', undefined, 'Fix the typo in notes.txt').coversObjective).toBe(true);
    expect(verifyFileWrite(notes, 'weekly', undefined, 'Could you look at layout.txt, store the budget figures in notes.txt and keep a backup copy of that file in the backup folder?').coversObjective).toBe(true);
    expect(verifyFileWrite(notes, 'weekly', undefined, 'Update notes.txt from data.csv').coversObjective).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V6: emails, domains and versions are not file names

describe('V6 named inputs (audit A6, safe part)', () => {
  it('an email address, a bare domain, a URL host and a version number are not files', () => {
    expect(namedInputs('Send the report to bob@acme.com')).toEqual([]);
    expect(namedInputs('Check acme.com and www.acme.co.uk for the price')).toEqual([]);
    expect(namedInputs('Upgrade to v1.2.3 or 3.10 and then 2.0')).toEqual([]);
    expect(namedInputs('Open https://acme.com/docs/readme.html and tell me what it says')).toEqual([]);
  });

  it('REGRESSION: real files and paths are still named, next to those tokens', () => {
    expect(namedInputs('Email bob@acme.com the file notes.txt and report.pdf')).toEqual(['notes.txt', 'report.pdf']);
    expect(namedInputs('Read C:\\work\\data.csv and v2.0 notes in plan.md')).toEqual(['C:\\work\\data.csv', 'plan.md']);
    expect(namedInputs('Open logo.ai and archive.zip and clip.mov and run.sh')).toEqual(['logo.ai', 'archive.zip', 'clip.mov', 'run.sh']);
  });

  it('reading a file is not out of scope when the request only named an email / domain', () => {
    const evidence: TurnEvidence = { objective: '', toolCalls: [], filesRead: ['C:\\ws\\prices.txt'], filesCreated: [], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [] };
    expect(partitionScope(evidence, 'Look up the prices and email them to bob@acme.com').extras).toEqual([]);
    // Naming a different real file still makes the read an extra (the scope rule itself is unchanged).
    expect(partitionScope(evidence, 'Email bob@acme.com the file notes.txt').extras.map((e) => e.kind)).toEqual(['read']);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V7: a spent time budget is a timeout, a user Stop is a Stop

describe('V7 worker timeout wording (audit C4)', () => {
  it('budget ended the worker: TIMED OUT after N minutes, with what was kept', () => {
    const budget = { minutes: 6, expired: () => true };
    expect(stoppedWorkerReply(3, budget)).toMatch(/^TIMED OUT after 6 minutes/);
    expect(stoppedWorkerReply(3, budget)).toMatch(/3 file\(s\) written before it ended were kept/);
    expect(stoppedWorkerReply(0, budget)).toMatch(/TIMED OUT after 6 minutes.*No files had been written/);
    expect(stoppedWorkerReply(3, budget)).not.toMatch(/Stopped/);
  });

  it('REGRESSION: a real user Stop keeps today\'s wording', () => {
    expect(stoppedWorkerReply(2)).toBe('Stopped. 2 file(s) written before the stop were kept.');
    expect(stoppedWorkerReply(0)).toBe('Stopped before any files were written.');
    expect(stoppedWorkerReply(2, { minutes: 6, expired: () => false })).toBe('Stopped. 2 file(s) written before the stop were kept.');
  });
});
