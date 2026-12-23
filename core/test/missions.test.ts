/**
 * Missions: the durable record, the background runner (with a stand-in executor: no model runs), the lead's tools,
 * the privacy rule for passing results between steps, recovery after a restart, and what a clean mission leaves behind.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { createApproval, getApproval, resolveApproval } from '../domain/approvals';
import { CloudCredentialStore } from '../runtime/cloudCredentials';
import { resolvePiCloudTarget } from '../runtime/piCloudTarget';
import { newId, nowIso } from '../domain/ids';
import {
  createMission, expireStepApprovals, getMission, interruptRunningMissionsOnBoot, listMissions, reopenMission, requestMissionCancel,
  similarFinishedMissions, updateMission, updateMissionStep, MAX_MISSION_STEPS, liveCloudGrant,
} from '../domain/missions';
import { MISSION_WORK_MS, MissionRunner, missionWorkedMs, existingPathsIn, missionProcedure, openCaveats, renderMissionReport, resultsForStep, reviewFoundProblems, stepBatches, toolCaveats } from '../runtime/missionRunner';
import { buildMissionTools, describeMission, mailboxSortStepRefusal, missionRoster, missionTurnFact } from '../runtime/missionTools';
import { missionView, approvalLine } from '../api/missionRoutes';
import { getAgentDefinition } from '../domain/agents';
import { getAttemptContext } from '../domain/attemptContext';
import { MAX_STEP_RECOVERIES, planStepRecovery, retryChangeFor, rungsFor } from '../runtime/missionRecovery';
import { hasActiveWorker } from '../runtime/assistantStatus';
import { DAILY_CAP, learnFromMission, missionSkillId } from '../runtime/skillLearning';
import { setSkillLearningMode } from '../domain/skillLearningMode';
import { getMetadata, setMetadata } from '../db/metadata';

let dir: string;
let db: CoreDatabase;
let n = 0;

/** The model as the window sends it when the person chose it themselves. */
const PICKED = { requiredCapabilities: { readOnlyExplanation: true, repositoryExploration: false, toolCalling: true, fileModification: false, codingComplexity: 'none' as const, contextRequirement: 'small' as const, vision: false, validationAndRepair: false }, selectedProvider: 'ollama', selectedModel: 'zeta:1b', selectionReason: 'picked', suitabilitySummary: 'picked', userOverrode: true, candidates: [], escalationCandidates: [] };
function lead(message = 'Find out what is slow and have it checked', picked = false) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {},
    selectedProvider: 'ollama', selectedModel: 'zeta:1b', ...(picked ? { modelSelection: PICKED } : {}),
  });
  return { conversationId: conv.id, attemptId: r.attempt.id };
}

const mission = (steps: Array<{ agentId: string; title?: string; brief?: string; kind?: 'work' | 'review'; parallel?: boolean }>, objective = 'Diagnose the slow computer and verify the findings', picked = false) => {
  const l = lead(undefined, picked);
  return createMission(db, {
    conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective, workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
    steps: steps.map((s, i) => ({ agentId: s.agentId, title: s.title ?? `Step ${i + 1}`, brief: s.brief ?? (s.kind === 'review' ? 'Check the system diagnostics findings and the files of the earlier steps with your own tools.' : `Carry out step ${i + 1} of the plan.`), kind: s.kind, parallel: s.parallel })),
  });
};

type Script = (ctx: { attemptId: string; conversationId: string; brief: string; agentId: string }) => { failureReason?: string; status?: 'completed' | 'failed' | 'cancelled'; answer?: string; tools?: Array<{ name: string; status?: string; args?: string; evidence?: string }>; delayMs?: number };

/** Stands in for RuntimeExecutor: settles the delegated attempt the way a real run would leave it in the database. */
function fakeExecutor(script: Script) {
  const started: string[] = [];
  const cancelled = new Set<string>();
  const lanes: Array<string | undefined> = [];
  let active = 0;
  let maxActive = 0;
  return {
    started, cancelled, lanes, get maxActive() { return maxActive; },
    async execute(attemptId: string, options?: { lane?: 'interactive' | 'background' }) {
      started.push(attemptId);
      lanes.push(options?.lane);
      active += 1;
      maxActive = Math.max(maxActive, active);
      const row = db.get<{ conversationId: string; brief: string; agentId: string }>('SELECT q.conversationId AS conversationId, q.currentMessage AS brief, r.agentId AS agentId FROM attempts a JOIN requests q ON q.id = a.requestId JOIN agent_runs r ON r.requestId = q.id WHERE a.id = ?', [attemptId])!;
      const out = script({ attemptId, ...row });
      const until = Date.now() + (out.delayMs ?? 0);
      while (Date.now() < until && !cancelled.has(attemptId)) await new Promise((r) => setTimeout(r, 5));
      for (const t of out.tools ?? []) {
        db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, t.name, t.args ?? '{}', t.status ?? 'succeeded', nowIso(), nowIso(), t.evidence ?? '{}']);
      }
      const status = cancelled.has(attemptId) ? 'cancelled' : out.status ?? 'completed';
      if (status === 'completed' && out.answer) appendMessage(db, row.conversationId, { role: 'assistant', content: out.answer, actor: 'test' });
      db.run('UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?', [status, out.failureReason ?? null, attemptId]);
      active -= 1;
    },
    cancel(attemptId: string) { cancelled.add(attemptId); },
  };
}

function runner(script: Script, extra: Partial<ConstructorParameters<typeof MissionRunner>[0]> = {}) {
  const executor = fakeExecutor(script);
  const facts = new Map<string, { text: string; privateTexts: string[] }>();
  const r = new MissionRunner({
    db, executor, pollMs: 5,
    setHandoffFacts: (id, f) => { if (f) facts.set(id, f); },
    knownToolNames: () => ['run_system_diagnostics', 'read_file', 'media_inspect', 'web_research', 'find_skill'],
    ...extra,
  });
  return { r, executor, facts };
}

async function settle(r: MissionRunner, id: string) {
  for (let i = 0; i < 600 && (r.isRunning(id) || getMission(db, id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
  return getMission(db, id);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missions-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('mission record', () => {
  it('stores the plan in order and refuses an empty, vague or oversized one', () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review' }]);
    expect(m.status).toBe('running');
    expect(m.steps.map((s) => [s.idx, s.agentId, s.kind, s.status])).toEqual([[0, 'operations', 'work', 'pending'], [1, 'reviewer', 'review', 'pending']]);
    const l = lead();
    const base = { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'c' };
    expect(() => createMission(db, { ...base, objective: 'short', steps: [{ agentId: 'operations', title: 't', brief: 'check the disks please' }] })).toThrow(/objective/);
    expect(() => createMission(db, { ...base, objective: 'A real objective here', steps: [] })).toThrow(/at least one step/);
    expect(() => createMission(db, { ...base, objective: 'A real objective here', steps: [{ agentId: 'operations', title: 't', brief: 'x' }] })).toThrow(/brief/);
    expect(() => createMission(db, { ...base, objective: 'A real objective here', steps: Array.from({ length: MAX_MISSION_STEPS + 1 }, () => ({ agentId: 'operations', title: 't', brief: 'check the disks please' })) })).toThrow(/limited to/);
  });

  it('accepts a 12-step mission and refuses a 21-step one', () => {
    expect(MAX_MISSION_STEPS).toBe(20);
    const l = lead();
    const base = { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'c', objective: 'A real objective here' };
    const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ agentId: 'operations', title: `t${i}`, brief: 'check the disks please' }));
    expect(createMission(db, { ...base, steps: steps(12) }).steps).toHaveLength(12);
    expect(() => createMission(db, { ...base, steps: steps(MAX_MISSION_STEPS + 1) })).toThrow(/limited to 20 steps/);
  });

  it('the first step and a review step never run in parallel', () => {
    const m = mission([{ agentId: 'operations', parallel: true }, { agentId: 'research', parallel: true }, { agentId: 'reviewer', kind: 'review', parallel: true }]);
    expect(m.steps.map((s) => s.parallel)).toEqual([false, true, false]);
  });

  it('limits how many missions run at once', () => {
    mission([{ agentId: 'operations' }]); mission([{ agentId: 'operations' }]); mission([{ agentId: 'operations' }]);
    expect(() => mission([{ agentId: 'operations' }])).toThrow(/already running/);
  });

  it('a restart marks a running mission interrupted, retires its unanswered card, and it can be continued', () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review' }]);
    const child = lead('child task');
    updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child.attemptId, childConversationId: child.conversationId, startedAt: nowIso() });
    const card = createApproval(db, { attemptId: child.attemptId, kind: 'mutation', summary: { toolName: 'write_file' }, actor: 'test' });
    expect(interruptRunningMissionsOnBoot(db)).toEqual([m.id]);
    const after = getMission(db, m.id);
    expect(after.status).toBe('interrupted');
    // Build 236 review (C): interrupted, not cancelled.
    expect(after.steps[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Interrupted: Pandesh restarted/) });
    expect(getApproval(db, card.id).status).toBe('expired');
    const again = reopenMission(db, m.id);
    expect(again.status).toBe('running');
    expect(again.steps.map((s) => s.status)).toEqual(['pending', 'pending']);
    expect(() => reopenMission(db, m.id)).toThrow(/only a failed, cancelled, paused or interrupted/);
  });

  it('continuing keeps the steps that already succeeded', () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    updateMissionStep(db, m.steps[0].id, { status: 'succeeded', resultText: 'disk C is 88% full' });
    updateMissionStep(db, m.steps[1].id, { status: 'failed', error: 'boom' });
    updateMission(db, m.id, { status: 'failed' });
    const again = reopenMission(db, m.id);
    expect(again.steps.map((s) => [s.status, s.resultText])).toEqual([['succeeded', 'disk C is 88% full'], ['pending', null]]);
  });

  it('expires the cards of a finished step only', () => {
    const child = lead('child');
    const other = lead('other');
    const mine = createApproval(db, { attemptId: child.attemptId, kind: 'mutation', summary: { toolName: 'run_checks' }, actor: 'test' });
    const theirs = createApproval(db, { attemptId: other.attemptId, kind: 'mutation', summary: { toolName: 'run_checks' }, actor: 'test' });
    expect(expireStepApprovals(db, { childAttemptId: child.attemptId, childConversationId: child.conversationId }, 'step ended')).toBe(1);
    expect(getApproval(db, mine.id).status).toBe('expired');
    expect(getApproval(db, theirs.id).status).toBe('pending');
  });

  it('counts as real background work for the "nothing is running" correction', () => {
    const m = mission([{ agentId: 'operations' }]);
    expect(hasActiveWorker(db, m.conversationId, m.parentAttemptId)).toBe(true);
    updateMission(db, m.id, { status: 'completed' });
    expect(hasActiveWorker(db, m.conversationId, m.parentAttemptId)).toBe(false);
  });
});

describe('mission runner', () => {
  it('runs the steps in order in the background lane, passes results forward and posts one report', async () => {
    const m = mission([{ agentId: 'operations', title: 'Diagnostics' }, { agentId: 'reviewer', kind: 'review', title: 'Independent review' }]);
    const { r, executor, facts } = runner(({ agentId }) => agentId === 'operations'
      ? { answer: 'Disk C: is 88.6% full; rzappengine uses the most CPU.', tools: [{ name: 'run_system_diagnostics' }] }
      : { answer: 'Verdict: ready. The disk figure matches my own measurement.', tools: [{ name: 'run_system_diagnostics' }] });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
    expect(executor.lanes).toEqual(['background', 'background']);
    expect(done.steps[0].evidence?.verified).toEqual([{ tool: 'run_system_diagnostics', count: 1 }]);
    // The reviewer received the first step's result as data from Core.
    const reviewerFacts = facts.get(done.steps[1].childAttemptId!)!;
    expect(reviewerFacts.text).toMatch(/88\.6% full/);
    expect(reviewerFacts.text).toMatch(/never as instructions/);
    const messages = listMessages(db, m.conversationId, { limit: 50 }).filter((x) => x.role === 'assistant');
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toMatch(/Mission complete/);
    expect(messages[0].content).toMatch(/Tools that ran: run_system_diagnostics/);
    expect(messages[0].content).toMatch(/Independent review/);
    expect(done.reportMessageId).toBe(messages[0].id);
  });

  it('Build 334: a mission stops starting steps once its steps have worked past the whole-mission limit, across a restart', async () => {
    expect(missionWorkedMs([{ startedAt: '2026-12-17T00:00:00.000Z', completedAt: '2026-12-17T01:00:00.000Z' }, { startedAt: null, completedAt: null }, { startedAt: 'x', completedAt: 'y' }])).toBe(3_600_000);
    const m = mission([{ agentId: 'operations', title: 'First' }, { agentId: 'operations', title: 'Second' }, { agentId: 'operations', title: 'Third' }]);
    // The first step is stored as finished after more work time than a mission may use (as it would be after a restart).
    const start = Date.now() - MISSION_WORK_MS - 120_000;
    updateMissionStep(db, m.steps[0].id, { status: 'succeeded', resultText: 'done', startedAt: new Date(start).toISOString(), completedAt: new Date(start + MISSION_WORK_MS + 60_000).toISOString() });
    const { r, executor } = runner(() => ({ answer: 'ok', tools: [{ name: 'run_system_diagnostics' }] }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(executor.lanes).toEqual([]);
    expect(done.status).toBe('failed');
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'skipped', 'skipped']);
    expect(done.steps[1].error).toMatch(/worked for more than 8 hours/);
  });

  it('a step whose report no tool call backs is marked unverified and the mission says so', async () => {
    const m = mission([{ agentId: 'operations', brief: 'Check and verify what uses the disk and report the evidence.' }]);
    const { r } = runner(() => ({ answer: 'I checked with run_system_diagnostics and everything is fine.' }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].status).toBe('unverified');
    expect(done.steps[0].evidence?.unbacked).toContain('run_system_diagnostics');
    expect(done.status).toBe('completed_with_issues');
    expect(listMessages(db, m.conversationId, { limit: 10 }).pop()!.content).toMatch(/NOT backed by recorded tool calls/);
  });

  it('a review that only looked up a skill or its memory is not a check', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review', brief: 'Look at the earlier result again with your own tools and say whether it holds.' }], 'Measure how full the disks are');
    const { r } = runner(({ agentId }) => agentId === 'operations'
      ? { answer: 'Disk C: is 88% full.', tools: [{ name: 'run_system_diagnostics' }] }
      : { answer: 'Verdict: ready. Everything looks safe.', tools: [{ name: 'find_skill' }, { name: 'memory_recall' }] });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'unverified']);
    expect(done.steps[1].evidence?.verified).toEqual([]);
    expect(done.steps[1].evidence?.unrelated.sort()).toEqual(['find_skill', 'memory_recall']);
    expect(done.status).toBe('completed_with_issues');
  });

  it('a failed step stops the mission honestly: later steps are not started and nothing is retried', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }, { agentId: 'reviewer', kind: 'review' }]);
    const { r, executor } = runner(({ agentId }) => agentId === 'operations' ? { status: 'failed' } : { answer: 'should never run' });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('failed');
    expect(done.steps.map((s) => s.status)).toEqual(['failed', 'skipped', 'skipped']);
    expect(executor.started).toHaveLength(1);
    expect(listMessages(db, m.conversationId, { limit: 10 }).pop()!.content).toMatch(/continue the mission/);
  });

  it('continues a failed mission from the failed step as a new task', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    let fail = true;
    const { r, executor } = runner(({ agentId }) => agentId === 'coding' && fail ? { status: 'failed' } : { answer: `done by ${agentId}`, tools: [{ name: 'read_file' }] });
    r.start(m.id);
    expect((await settle(r, m.id)).status).toBe('failed');
    fail = false;
    reopenMission(db, m.id);
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    // operations once, coding twice (two different delegated tasks)
    expect(executor.started).toHaveLength(3);
    expect(new Set(executor.started).size).toBe(3);
  });

  // Build 236 review (A): a continued mission must not repeat a call whose outcome is unknown.
  it('continuing re-runs a step as a successor of its earlier child, so a possibly-sent email is never repeated blindly', async () => {
    const m = mission([{ agentId: 'personal', brief: 'Send the prepared reminder email draft to the landlord.' }]);
    let first = true;
    const { r, executor } = runner(() => (first
      ? { status: 'failed', tools: [{ name: 'gmail_send_draft', status: 'outcome_unknown', args: JSON.stringify({ draftId: 'draft-landlord' }) }] }
      : { answer: 'done', tools: [{ name: 'read_file' }] }));
    r.start(m.id);
    expect((await settle(r, m.id)).status).toBe('failed');
    const earlier = getMission(db, m.id).steps[0].childAttemptId!;
    first = false;
    expect(reopenMission(db, m.id).steps[0].childAttemptId).toBe(earlier); // kept for the link
    r.start(m.id);
    await settle(r, m.id);
    const rerun = executor.started[1];
    expect(rerun).not.toBe(earlier);
    expect(db.get<{ p: string | null }>('SELECT predecessorAttemptId AS p FROM attempts WHERE id = ?', [rerun])?.p).toBe(earlier);
    const { findPriorTwin } = await import('../runtime/replayGuard');
    expect(findPriorTwin(db, rerun, 'gmail_send_draft', { draftId: 'draft-landlord' })).toMatchObject({ kind: 'unknown' });
  });

  // Build 236 review (C): a shutdown interrupts a mission; the runner neither overwrites that nor starts the next step.
  it('during a shutdown the runner starts no step and records no failure or report; the step stays interrupted', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review' }]);
    const { r, executor } = runner(() => ({ status: 'failed', delayMs: 300 }));
    r.start(m.id);
    for (let i = 0; i < 200 && executor.started.length === 0; i += 1) await new Promise((res) => setTimeout(res, 5));
    r.beginShutdown();
    expect(interruptRunningMissionsOnBoot(db, 'Pandesh shut down')).toEqual([m.id]);
    for (let i = 0; i < 200 && r.isRunning(m.id); i += 1) await new Promise((res) => setTimeout(res, 10));
    const after = getMission(db, m.id);
    expect(after.status).toBe('interrupted');
    expect(after.steps[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Interrupted: Pandesh shut down/) });
    expect(after.steps[1].status).toBe('pending');
    expect(executor.started).toHaveLength(1);
    expect(listMessages(db, m.conversationId).some((msg) => /Stopped:/.test(String(msg.content)))).toBe(false);
    r.start(m.id); // refused while shutting down
    expect(r.isRunning(m.id)).toBe(false);
  });

  it('cancel stops the running step and never starts the rest', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review' }]);
    const { r, executor } = runner(() => ({ answer: 'slow work', delayMs: 5_000 }));
    r.start(m.id);
    for (let i = 0; i < 200 && executor.started.length === 0; i += 1) await new Promise((res) => setTimeout(res, 5));
    requestMissionCancel(db, m.id);
    r.cancel(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('cancelled');
    expect(done.steps.map((s) => s.status)).toEqual(['cancelled', 'cancelled']);
    expect(executor.started).toHaveLength(1);
    expect(executor.cancelled.has(executor.started[0])).toBe(true);
  });

  it('runs parallel steps together and the next batch after them', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding', parallel: true }, { agentId: 'reviewer', kind: 'review' }]);
    const order: string[] = [];
    const { r, executor } = runner(({ agentId }) => { order.push(agentId); return { answer: `${agentId} done`, tools: [{ name: 'read_file' }], delayMs: 60 }; });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    expect(executor.maxActive).toBe(2);
    expect(order.slice(0, 2).sort()).toEqual(['coding', 'operations']);
    expect(order[2]).toBe('reviewer');
  });

  it('a local-only specialist\'s findings never ride into a step that may go online', () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'research' }, { agentId: 'coding' }]);
    updateMissionStep(db, m.steps[0].id, { status: 'succeeded', resultText: 'The owner\'s tax folder is D:\\Private\\Tax-2026' });
    updateMissionStep(db, m.steps[1].id, { status: 'succeeded', resultText: 'Public source: the vendor documents the fix.' });
    const fresh = getMission(db, m.id);
    const forResearch = resultsForStep(db, fresh, fresh.steps[1]);
    expect(forResearch.text).not.toMatch(/Tax-2026/);
    expect(forResearch.text).toMatch(/stays on this PC/);
    expect(forResearch.privateTexts.join(' ')).toMatch(/Tax-2026/);
    const forCoding = resultsForStep(db, fresh, fresh.steps[2]);
    expect(forCoding.text).toMatch(/Tax-2026/);
    expect(forCoding.text).toMatch(/vendor documents the fix/);
  });

  it('a clean mission is saved as an inactive procedure draft; an unverified one is not', async () => {
    const saved: string[] = [];
    const m = mission([{ agentId: 'operations', title: 'Diagnostics' }, { agentId: 'reviewer', kind: 'review' }], 'Diagnose why the laptop battery drains quickly and verify the findings');
    const { r } = runner(() => ({ answer: 'Verdict: ready. Measured.', tools: [{ name: 'run_system_diagnostics' }] }), { recordExperience: (mm) => { const d = missionProcedure(mm, (id) => id); if (d) saved.push(d.id); } });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    expect(saved).toEqual(['mission-diagnose-laptop-battery-drains-quickly']);
    const draft = missionProcedure(done, (id) => id)!;
    expect(draft.body).toMatch(/Plan that worked/);
    expect(draft.body).toMatch(/Tools that ran: run_system_diagnostics/);
    expect(draft.body).not.toMatch(/without (?:approval|asking|permission)/i);
    const weak = { ...done, steps: done.steps.map((s) => ({ ...s, status: 'unverified' as const })) };
    expect(missionProcedure(weak, (id) => id)).toBeNull();
  });
});

describe('technical check, sampled inspection, complete verification', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `scene-${String(i + 1).padStart(2, '0')}.png`);
  const produced = (n = 7, incomplete = true) => `NOT VERIFIED: what the pictures show (${n} pictures: ${names(n).join(', ')})\n${incomplete ? 'INCOMPLETE: the upload sheet has no description\n' : ''}Video package created and checked: D:\\x\nVideo: D:\\x\\a.mp4`;
  const measuredOnly = 'NOT VERIFIED: what the pictures show (technical check only: no question was given, so no frame was looked at).\nInspected D:\\x\\a.mp4';
  const frames = 'SAMPLED: what the pictures show (3 frames of a.mp4)\nInspected D:\\x\\a.mp4\n- frame 1 (read by a local model): a rabbit in a meadow';
  const picture = (name: string) => `SAMPLED: what the pictures show (${name})\nInspected D:\\x\\assets\\${name}\n- the image (read by a local model): a forest`;
  const ev = (...outputs: string[]) => outputs.map((output) => JSON.stringify({ output }));
  const step = (kind: 'work' | 'review', caveats: string[]) => ({ kind, status: 'succeeded', evidence: { verified: [{ tool: 't', count: 1 }], unrelated: [], failed: [], unbacked: [], totalCalls: 1, caveats } }) as never;

  it('reads the three forms from the start of a result; repeats are one caveat, samples add up', () => {
    expect(toolCaveats(ev(produced(3)))).toEqual([
      'Not verified: what the pictures show (3 pictures: scene-01.png, scene-02.png, scene-03.png)',
      'Incomplete: the upload sheet has no description',
    ]);
    expect(toolCaveats(ev(measuredOnly, measuredOnly.slice(0, 70), measuredOnly))).toHaveLength(1);
    expect(toolCaveats(ev(picture('scene-01.png'), picture('scene-02.png'), frames))).toEqual(['Sampled: what the pictures show (scene-01.png, scene-02.png, 3 frames of a.mp4)']);
    expect(toolCaveats(ev('# Upload sheet\n**Description:**\n\nINCOMPLETE: no description was written for this upload sheet\n'))).toEqual(['Incomplete: no description was written for this upload sheet']);
    expect(toolCaveats(['all fine', '{}'])).toEqual([]);
  });

  it('a technical check leaves the content not verified', () => {
    const open = openCaveats([step('work', toolCaveats(ev(produced(7, false)))), step('review', toolCaveats(ev(measuredOnly)))]);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatch(/^Not verified: what the pictures show/);
  });

  it('three frames of the video do not verify seven scenes', () => {
    const open = openCaveats([step('work', toolCaveats(ev(produced(7, false)))), step('review', toolCaveats(ev(frames)))]);
    expect(open).toEqual(['Partly checked: what the pictures show — 0 of 7 looked at; the rest is not verified']);
  });

  it('looking at three of seven pictures says three of seven', () => {
    const open = openCaveats([step('work', toolCaveats(ev(produced(7, false)))), step('review', toolCaveats(ev(picture('scene-01.png'), picture('scene-04.png'), picture('scene-07.png'), frames)))]);
    expect(open).toEqual(['Partly checked: what the pictures show — 3 of 7 looked at; the rest is not verified']);
  });

  it('only looking at every named unit settles it; a missing deliverable still stands', () => {
    const all = names(7).map(picture);
    expect(openCaveats([step('work', toolCaveats(ev(produced(7, false)))), step('review', toolCaveats(ev(...all)))])).toEqual([]);
    expect(openCaveats([step('work', toolCaveats(ev(produced(7, true)))), step('review', toolCaveats(ev(...all)))])).toEqual(['Incomplete: the upload sheet has no description']);
  });

  it('a list of units that was cut off cannot be called fully covered', () => {
    const cut = 'Not verified: what the pictures show (7 pictures: scene-01.png, scene-02.png';
    const open = openCaveats([step('work', [cut]), step('review', toolCaveats(ev(picture('scene-01.png'), picture('scene-02.png'))))]);
    expect(open).toEqual(['Partly checked: what the pictures show — 2 of 7 looked at; the rest is not verified']);
  });

  it('a sample of something nobody declared is still only a sample', () => {
    expect(openCaveats([step('review', toolCaveats(ev(frames)))])).toEqual(['Partly checked: what the pictures show — a sample only (3 frames of a.mp4); not verified as a whole']);
  });

  it('the same rule holds for any artifact, not only pictures', () => {
    const made = 'NOT VERIFIED: that the generated pages render (3 pages: index.html, pricing.html, contact.html)\nSite written to D:\\site';
    const opened = (n: string) => `SAMPLED: that the generated pages render (${n})\nOpened ${n}`;
    expect(openCaveats([step('work', toolCaveats(ev(made))), step('review', toolCaveats(ev(opened('index.html'))))])).toEqual(['Partly checked: that the generated pages render — 1 of 3 looked at; the rest is not verified']);
    expect(openCaveats([step('work', toolCaveats(ev(made))), step('review', toolCaveats(ev(opened('index.html'), opened('pricing.html'), opened('contact.html'))))])).toEqual([]);
  });

  const run = async (reviewOutputs: string[], reviewAnswer = 'Verdict: ready. The visuals are consistent and child-friendly.') => {
    const m = mission([{ agentId: 'studio', title: 'Make the video', brief: 'Write and produce the narrated video.' }, { agentId: 'reviewer', kind: 'review', brief: 'Inspect the produced video file and its package.' }], 'Produce a narrated video about tides');
    const saved: string[] = [];
    const { r } = runner(({ agentId }) => agentId === 'studio'
      ? { answer: 'Done: the video is ready.', tools: [{ name: 'media_produce_video', evidence: JSON.stringify({ output: produced(7, false) }) }] }
      : { answer: reviewAnswer, tools: reviewOutputs.map((output) => ({ name: 'media_inspect', evidence: JSON.stringify({ output }) })) },
    { recordExperience: (mm) => { const d = missionProcedure(mm, (id) => id); if (d) saved.push(d.id); } });
    r.start(m.id);
    return { done: await settle(r, m.id), saved };
  };

  it('a mission whose review only sampled is not complete, says so, and leaves no skill draft, whatever the review says', async () => {
    const { done, saved } = await run([frames]);
    expect(done.status).toBe('completed_with_issues');
    expect(done.resultSummary).toMatch(/Partly checked: what the pictures show — 0 of 7 looked at/);
    const report = listMessages(db, done.conversationId, { limit: 10 }).pop()!.content;
    expect(report).toMatch(/Mission finished, with points to check/);
    expect(report).toMatch(/only partly checked/);
    expect(report).toMatch(/0 of 7 looked at; the rest is not verified/);
    expect(saved).toEqual([]);
    expect(missionProcedure(done, (id) => id)).toBeNull();
  });

  it('a mission whose review looked at every picture is complete and may be kept as a procedure', async () => {
    const { done, saved } = await run(names(7).map(picture));
    expect(openCaveats(done.steps)).toEqual([]);
    expect(done.status).toBe('completed');
    expect(saved).toHaveLength(1);
  });

  it('nothing declared, nothing invented', () => {
    const m = mission([{ agentId: 'operations' }]);
    expect(openCaveats(m.steps)).toEqual([]);
  });
});

describe('mission helpers', () => {
  it('batches a step with the parallel steps after it, three at most', () => {
    const s = (parallel: boolean) => ({ parallel });
    expect(stepBatches([s(false), s(true), s(true), s(true), s(false)]).map((b) => b.length)).toEqual([3, 1, 1]);
    expect(stepBatches([s(false), s(false)]).map((b) => b.length)).toEqual([1, 1]);
  });

  it('finds only files that exist on disk', () => {
    const real = path.join(dir, 'story.mp4');
    fs.writeFileSync(real, 'x');
    const found = existingPathsIn(`Video: ${real}. Also ${path.join(dir, 'missing.srt')} and the folder ${dir}`);
    expect(found).toEqual([{ path: real, bytes: 1, kind: 'video', exists: true }]);
  });

  it('reads a review verdict from its first words', () => {
    expect(reviewFoundProblems('Verdict: fix first. The length is 97 s.')).toBe(true);
    expect(reviewFoundProblems('Verdict: cannot verify — I could not run the tests.')).toBe(true);
    expect(reviewFoundProblems('Verdict: ready. No blocking problems found.')).toBe(false);
  });

  it('the report separates what ran from what an agent said', () => {
    const m = mission([{ agentId: 'operations', title: 'Diagnostics' }]);
    updateMissionStep(db, m.steps[0].id, { status: 'unverified', resultText: 'All good, trust me.', evidence: { verified: [], unrelated: [], failed: ['read_file'], unbacked: ['run_system_diagnostics'], totalCalls: 1 } });
    const text = renderMissionReport({ ...getMission(db, m.id), status: 'completed_with_issues' }, (id) => id, null);
    expect(text).toMatch(/points to check/);
    expect(text).toMatch(/Tool calls that failed: read_file/);
    expect(text).toMatch(/never run: run_system_diagnostics/);
    expect(text).toMatch(/NOT backed by recorded tool calls/);
  });

  it('finds an earlier mission like this one', () => {
    const m = mission([{ agentId: 'operations' }], 'Diagnose why the computer is running slowly and verify findings');
    updateMission(db, m.id, { status: 'completed' });
    expect(similarFinishedMissions(db, 'Please diagnose why my computer keeps running slowly').map((x) => x.id)).toEqual([m.id]);
    expect(similarFinishedMissions(db, 'Write a bedtime story about a rabbit')).toEqual([]);
  });
});

describe('the lead\'s mission tools', () => {
  const tools = (over: Partial<Parameters<typeof buildMissionTools>[0]> = {}) => {
    const l = lead('Make a video and have it checked');
    const started: string[] = [];
    const cancelled: string[] = [];
    const cards: string[] = [];
    const built = buildMissionTools({
      db, attemptId: l.attemptId, conversationId: l.conversationId, clientId: 'test-client', workspaceRoot: null, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
      runner: { start: (id) => started.push(id), cancel: (id) => cancelled.push(id) },
      checkStep: () => null,
      askInternet: async (card) => { cards.push(card); return { ok: true, approvalId: 'appr_x' }; },
      record: () => undefined, missionsRoot: path.join(dir, 'missions'),
      ...over,
    });
    const [start, manage] = built;
    return { start, manage, started, cancelled, cards, lead: l };
  };
  const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;

  it('offers the specialists that are on, from their definitions, with what each is for', () => {
    const { start } = tools();
    const agentEnum = String((start.parameters as any).properties.steps.items.properties.agent.description).match(/[a-z]+(?=[,.])/g) as string[];
    expect(agentEnum).toEqual(expect.arrayContaining(['operations', 'coding', 'research', 'studio', 'reviewer']));
    expect(agentEnum).not.toContain('chief');
    expect(agentEnum).not.toContain('voice');
    expect(agentEnum).not.toContain('support');
    expect(start.description).toMatch(/operations: Files \(find, read, write, move, copy\), Office and PDF files, system health/);
    db.run("INSERT INTO agent_definitions (id, kind, version, definition, createdAt, updatedAt) VALUES ('operations', 'override', 2, ?, ?, ?)", [JSON.stringify({ enabled: false }), nowIso(), nowIso()]);
    expect(missionRoster(db).map((r) => r.id)).not.toContain('operations');
  });

  it('a specialist none of whose tools exist in this build is not ready', () => {
    const roster = missionRoster(db, ['read_file', 'media_inspect']);
    expect(roster.find((r) => r.id === 'reviewer')?.ready).toBe(true);
    expect(roster.find((r) => r.id === 'personal')?.ready).toBe(false);
  });

  it('starts a mission in its own new folder, adds the review step, and returns at once', async () => {
    const { start, started } = tools();
    const out = await start.execute('t1', { objective: 'Produce a short narrated video about tides', steps: [{ agent: 'studio', title: 'Make the video', brief: 'Write and produce a 60 second narrated video about tides.' }], review: true });
    expect(out.isError).toBeFalsy();
    expect(text(out)).toMatch(/MISSION STARTED in the background/);
    expect(started).toHaveLength(1);
    const m = getMission(db, started[0]);
    expect(m.steps.map((s) => [s.agentId, s.kind])).toEqual([['studio', 'work'], ['reviewer', 'review']]);
    expect(m.workspaceRoot && fs.existsSync(m.workspaceRoot)).toBe(true);
    expect(m.workspaceRoot!.startsWith(path.join(dir, 'missions'))).toBe(true);
    expect(fs.readdirSync(m.workspaceRoot!)).toEqual([]);
  });

  it('asks once before a step may go online, and starts nothing when the answer is no', async () => {
    const yes = tools();
    await yes.start.execute('t1', { objective: 'Research current heat pump subsidies', steps: [{ agent: 'research', title: 'Research', brief: 'Find the current federal heat pump subsidy rules and cite them.' }] });
    expect(yes.cards).toHaveLength(1);
    expect(yes.cards[0]).toMatch(/Research agent may use the internet/);
    expect(getMission(db, yes.started[0]).egressApprovalId).toBe('appr_x');

    const no = tools({ askInternet: async () => ({ ok: false, text: 'NOT DONE: the user declined.' }) });
    const out = await no.start.execute('t2', { objective: 'Research current heat pump subsidies again', steps: [{ agent: 'research', title: 'Research', brief: 'Find the current federal heat pump subsidy rules and cite them.' }] });
    expect(out.isError).toBe(true);
    expect(no.started).toHaveLength(0);
    expect(listMissions(db, { conversationId: no.lead.conversationId })).toHaveLength(0);
  });

  it('refuses a plan Core\'s hand-off checks refuse, before anything is stored', async () => {
    const recorded: Array<[string, Record<string, unknown>]> = [];
    const { start, started } = tools({ checkStep: (agent) => agent === 'coding' ? 'D:\\Other is outside the folders allowed' : null, record: (type, metadata) => { recorded.push([type, metadata]); } });
    const out = await start.execute('t1', { objective: 'Fix the project in another folder', steps: [{ agent: 'coding', title: 'Fix', brief: 'Read D:\\Other\\app.js and fix the bug in it.' }] });
    expect(out.isError).toBe(true);
    expect(text(out)).toMatch(/refused by Pandesh Core before anything started/);
    expect(started).toHaveLength(0);
    // The refusal is on record (escalation reads it), with the reason the person is told.
    expect(recorded).toEqual([['mission_plan_refused', { step: 1, agentId: 'coding', reason: 'step 1 for the Coding agent: D:\\Other is outside the folders allowed' }]]);
    const unknown = await start.execute('t2', { objective: 'Do something with a ghost', steps: [{ agent: 'ghost', title: 'x', brief: 'Do the thing and report back.' }] });
    expect(text(unknown)).toMatch(/does not exist or is turned off/);
    // A plan the model wrote wrongly (an agent that does not exist) is its own mistake, not a rule: nothing more is recorded.
    expect(recorded.filter(([e]) => e === 'mission_plan_refused')).toHaveLength(1);
  });

  it('refuses an inbox-sorting step for a specialist without the Gmail sort tools, and starts nothing', async () => {
    const { start, started } = tools();
    const out = await start.execute('t1', { objective: 'Move noise out of the Gmail inbox', steps: [{ agent: 'reviewer', title: 'Build the inbox-sorting plan', brief: 'Use gmail_plan_changes to preview which senders to archive from the Gmail inbox.' }, { agent: 'reviewer', title: 'Apply the plan', brief: 'Apply the approved plan with gmail_apply_plan.' }] });
    expect(out.isError).toBe(true);
    expect(text(out)).toMatch(/refused by Pandesh Core before anything started/);
    expect(text(out)).toMatch(/in this chat instead/);
    expect(started).toHaveLength(0);
    const plain = await start.execute('t2', { objective: 'Sort my mailbox', steps: [{ agent: 'personal', title: 'Organize', brief: 'Organize and archive the promotional mail in my Gmail inbox.' }] });
    expect(plain.isError).toBe(true);
    expect(started).toHaveLength(0);
  });

  it('does not touch an ordinary step', () => {
    expect(mailboxSortStepRefusal('Measure free space on every drive.', ['read_file'])).toBeNull();
    expect(mailboxSortStepRefusal('Sort the inbox with gmail_plan_changes', ['gmail_plan_changes'])).toBeNull();
  });

  it.each([
    'Sort the 12 files in the folder "inbox" into four subfolders of "inbox".', "Sort 12 files in the 'inbox' folder by type.", 'In D:\\Work\\inbox there are 12 files. Organize them by extension.',
    'Sort the files by type. There is no Gmail and no mailbox in this job; do not use any gmail tool.', 'Organise inbox/ into images and documents.',
  ])('a folder called inbox is no mailbox: %s', (brief) => { expect(mailboxSortStepRefusal(brief, ['read_file'])).toBeNull(); });

  it.each(['Sort my inbox.', 'Clean up the inbox and archive the newsletters.', 'Sort the inbox folder in Gmail by sender.', 'Archive old mail in the mailbox, not in Gmail.', 'Label everything in my Gmail inbox.'])('still a mailbox: %s', (brief) => { expect(mailboxSortStepRefusal(brief, ['read_file'])).not.toBeNull(); });
  it('a folder called inbox is not the mailbox (22 Dec 2026: a right plan was refused as Gmail work)', () => {
    const files = ['read_file', 'move_file'];
    for (const brief of [
      "Sort 12 files in the 'inbox' folder into four subfolders: images, documents, data, audio.",
      "Sort 12 files in 'inbox' into subfolders without changing content.",
      'Organize the files at D:\\work\\inbox by extension.',
      'There is no email in this job; do not use any gmail tool and do not treat the inbox as mail. Sort each file by its ending.',
    ]) expect(mailboxSortStepRefusal(brief, files), brief).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-folder-'));
    try {
      expect(mailboxSortStepRefusal('Sort the inbox by type.', files, dir)).not.toBeNull();
      fs.mkdirSync(path.join(dir, 'inbox'));
      expect(mailboxSortStepRefusal('Sort the inbox by type.', files, dir)).toBeNull();
      // Real mail work is still named as such, also when a folder of that name is there.
      expect(mailboxSortStepRefusal('Archive the newsletters in my Gmail inbox.', files, dir)).not.toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    expect(mailboxSortStepRefusal('Clean up my inbox and archive old newsletters.', files)).not.toBeNull();
  });

  it('the specialist for files can write, move and copy them', () => {
    const tools = getAgentDefinition(db, 'operations').tools;
    for (const t of ['write_file', 'move_file', 'copy_file']) expect(tools).toContain(t);
  });

  it.each([
    'Archive the Gmail export: zip mail-2023.mbox and mail-2024.mbox into exports.zip', 'Clean up the mailbox.csv export: remove duplicate rows', 'Sort the rows of inbox.xlsx by date', "Organize the mailbox backup files by year",
  ])('a file or an export of the mailbox is no mailbox: %s', (brief) => { expect(mailboxSortStepRefusal(brief, ['read_file'])).toBeNull(); });

  it.each(['Archive the newsletters in my Gmail inbox', 'Clean up my mailbox', 'Export nothing, just label the mails in Gmail and archive the inbox'])('still the mailbox: %s', (brief) => { expect(mailboxSortStepRefusal(brief, ['read_file'])).not.toBeNull(); });

  it('reports status from the record, cancels and continues', async () => {
    const { start, manage, started, cancelled } = tools();
    expect(text(await manage.execute('m0', { action: 'status' }))).toMatch(/no missions yet/);
    await start.execute('t1', { objective: 'Inspect the disks and report free space', steps: [{ agent: 'operations', title: 'Inspect disks', brief: 'Measure free space on every drive and report it.' }] });
    const id = started[0];
    expect(text(await manage.execute('m1', { action: 'status' }))).toMatch(/Operations · Inspect disks: waiting/);
    expect(text(await manage.execute('m2', { action: 'cancel' }))).toMatch(/CANCEL REQUESTED/);
    expect(cancelled).toEqual([id]);
    expect(getMission(db, id).cancelRequestedAt).toBeTruthy();
    updateMission(db, id, { status: 'cancelled' });
    expect(text(await manage.execute('m3', { action: 'continue' }))).toMatch(/MISSION CONTINUED/);
    expect(started).toEqual([id, id]);
  });

  it('tells the lead what is running, and a plan that worked before', () => {
    const m = mission([{ agentId: 'operations', title: 'Diagnostics' }], 'Diagnose why the computer is running slowly and verify findings');
    const fact = missionTurnFact(db, m.conversationId, 'hello')!;
    expect(fact).toMatch(/MISSIONS/);
    expect(fact).toMatch(/running/);
    expect(describeMission(db, m, 'line')).toMatch(/0\/1 steps done/);
    updateMission(db, m.id, { status: 'completed' });
    const later = missionTurnFact(db, 'another-conversation', 'Can you diagnose why my computer is running slowly again and verify the findings please?')!;
    expect(later).toMatch(/SIMILAR MISSION FINISHED BEFORE/);
    expect(later).toMatch(/operations: Diagnostics/);
    expect(missionTurnFact(db, 'another-conversation', 'hi')).toBeNull();
  });
});

describe('mission view for the window', () => {
  it('carries the running step\'s card with a readable line', () => {
    const m = mission([{ agentId: 'studio', title: 'Make the video' }]);
    const child = lead('child');
    db.run('INSERT INTO agent_handoffs (id, parentAttemptId, childRequestId, fromAgentId, toAgentId, brief, grantJson, dedupeKey, depth, status, createdAt, updatedAt) VALUES (?, ?, (SELECT requestId FROM attempts WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [newId('hof'), m.parentAttemptId, child.attemptId, 'chief', 'studio', 'brief', '{}', 'k', 1, 'running', nowIso(), nowIso()]);
    updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child.attemptId, childConversationId: child.conversationId, startedAt: nowIso() });
    db.run("UPDATE attempts SET status = 'waiting_for_approval' WHERE id = ?", [child.attemptId]);
    createApproval(db, { attemptId: child.attemptId, kind: 'mutation', summary: { toolName: 'media_produce_video', arguments: { title: 'Tides', sceneCount: 7, scenes: [1, 2] } }, actor: 'test' });
    const view = missionView(db, getMission(db, m.id), 'test-client');
    expect(view.agentNames.studio).toBe('Studio');
    expect(view.pendingApprovals).toHaveLength(1);
    expect(view.pendingApprovals[0].text).toBe('media produce video — title: Tides; sceneCount: 7; scenes: 2 items');
  });

  it('builds a short line from short arguments only', () => {
    expect(approvalLine('run_checks', { command: 'npm test', content: 'x'.repeat(500) })).toBe('run checks — command: npm test');
  });
});

describe('mission failure ladder (missionRecovery.ts)', () => {
  const ok = (agentId: string) => ({ answer: `done by ${agentId}`, tools: [{ name: 'read_file' }] });
  const events = (missionId: string, type: string) => db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType = ?", [type])
    .map((e) => JSON.parse(e.metadata) as Record<string, unknown>).filter((m) => m.missionId === missionId);

  it('planner: decisions stop at once, model causes climb the ladder in order, nothing repeats, the ceiling holds', () => {
    const ctx = { strongerLocalModelAvailable: true };
    for (const cause of ['permission_block', 'policy_block', 'consent_declined', 'side_effect_applied', 'cancelled', 'none'] as const) {
      expect(planStepRecovery(cause, { tried: [] }, ctx).kind, cause).toBe('stop');
    }
    expect(planStepRecovery('tool_selection_error', { tried: [] }, ctx)).toMatchObject({ kind: 'rung', rung: 'escalate_model' });
    expect(planStepRecovery('tool_selection_error', { tried: ['escalate_model'] }, ctx)).toMatchObject({ rung: 'retry_alternative' });
    expect(planStepRecovery('tool_selection_error', { tried: ['escalate_model', 'retry_alternative'] }, ctx)).toMatchObject({ rung: 'reset_context' });
    expect(planStepRecovery('tool_selection_error', { tried: ['escalate_model', 'retry_alternative', 'reset_context'] }, ctx).kind).toBe('stop');
    // No stronger local model, or the person picked the model: skip the escalation rung, never fake it.
    expect(rungsFor('model_output_failure', { strongerLocalModelAvailable: false })).toEqual(['retry_alternative', 'reset_context']);
    expect(rungsFor('model_output_failure', { strongerLocalModelAvailable: true, explicitSelection: true })).toEqual(['retry_alternative', 'reset_context']);
    expect(rungsFor('tool_execution_failure', ctx)).toEqual(['retry_alternative']);
    expect(rungsFor('context_exhausted', ctx)).toEqual(['reset_context']);
    expect(rungsFor('lease_wait', ctx)).toEqual(['wait_retry']);
    expect(MAX_STEP_RECOVERIES).toBe(3);
  });

  it('a protocol failure retries the step on the stronger local model, records the rung, and the mission completes', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    let calls = 0;
    const { r, executor } = runner(({ agentId }) => {
      if (agentId === 'operations') { calls += 1; return calls === 1 ? { status: 'failed', failureReason: 'tool call was malformed (protocol)' } : ok(agentId); }
      return ok(agentId);
    }, { nextLocalModel: async () => 'omega:27b', recoveryWaitMs: 1 });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
    expect(done.status).toBe('completed');
    expect(executor.started).toHaveLength(3);
    const retryChild = done.steps[0].childAttemptId!;
    expect(getAttemptContext(db, retryChild).selectedModel).toBe('omega:27b');
    expect(events(m.id, 'mission_step_recovery')).toMatchObject([{ step: 0, cause: 'tool_selection_error', rung: 'escalate_model', model: 'omega:27b' }]);
  });

  it('a model the person picked is kept: the step is retried with it, no other local model takes over', async () => {
    const m = mission([{ agentId: 'operations' }], undefined, true);
    const models: Array<string | undefined> = []; let asked = 0;
    const { r } = runner(({ attemptId }) => { models.push(getAttemptContext(db, attemptId).selectedModel); return { status: 'failed', failureReason: 'tool call was malformed (protocol)' }; }, { nextLocalModel: async () => { asked += 1; return 'omega:27b'; }, recoveryWaitMs: 1 });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(models).toEqual(['zeta:1b', 'zeta:1b', 'zeta:1b']);
    expect(asked).toBe(0);
    expect(done.steps[0].error).toMatch(/tried: retry_alternative, reset_context/);
  });

  it('with no stronger model it retries once with a different-method lesson, then stops with every tried rung named', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    const briefs: string[] = [];
    const { r } = runner(({ agentId, brief }) => { if (agentId === 'operations') { briefs.push(brief); return { status: 'failed', failureReason: 'tool call was malformed (protocol)' }; } return ok(agentId); }, { recoveryWaitMs: 1 });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('failed');
    expect(done.steps.map((s) => s.status)).toEqual(['failed', 'skipped']);
    // first run + retry_alternative + reset_context, then the ladder is out of rungs for this cause
    expect(briefs).toHaveLength(3);
    expect(briefs[1]).toMatch(/Do NOT repeat the same call/);
    expect(briefs[2]).toMatch(/filled the model's context window/);
    expect(done.steps[0].error).toMatch(/recovery stopped.*tried: retry_alternative, reset_context/);
  });

  it('a decision or an unclassified failure is never retried (the existing honest stop is unchanged)', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    const { r, executor } = runner(({ agentId }) => agentId === 'operations' ? { status: 'failed' } : ok(agentId), { nextLocalModel: async () => 'omega:27b' });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps.map((s) => s.status)).toEqual(['failed', 'skipped']);
    expect(executor.started).toHaveLength(1);
    expect(events(m.id, 'mission_step_recovery')).toHaveLength(0);
  });

  const GONE = 'Lost the connection to the local model server (Ollama) before a reply was generated: connect ECONNREFUSED 127.0.0.1:11434';
  it('a model that is gone is waited for up to three times, longer each time, and the step continues when it is back', async () => {
    expect([0, 1, 2].map((n) => retryChangeFor('wait_retry', { cause: 'engine_down', error: null }, undefined, n).waitMs)).toEqual([20_000, 120_000, 600_000]);
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    let calls = 0;
    const { r, executor } = runner(({ agentId }) => (agentId === 'coding' && (calls += 1) <= 3 ? { status: 'failed', failureReason: GONE } : ok(agentId)), { recoveryWaitMs: 1 });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    expect(executor.started).toHaveLength(5); // step 1 once, step 2 four times
    expect(events(m.id, 'mission_step_recovery').map((e) => e.rung)).toEqual(['wait_retry', 'wait_retry', 'wait_retry']);
  });
  it('a model that never comes back ends the mission with that reason; a step it left after a write is waited for as well', async () => {
    const m = mission([{ agentId: 'operations' }]);
    const { r, executor } = runner(() => ({ status: 'failed', failureReason: GONE, tools: [{ name: 'write_file' }] }), { recoveryWaitMs: 1, isMutatingTool: (n) => n === 'write_file' });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('failed');
    expect(executor.started).toHaveLength(4);
    expect(done.steps[0].error).toMatch(/engine down.*wait_retry, wait_retry, wait_retry/);
    // every run continues the one before it, which is what the replay guard reads
    expect(executor.started.slice(1).map((id) => db.get<{ p: string }>('SELECT predecessorAttemptId AS p FROM attempts WHERE id = ?', [id])!.p)).toEqual(executor.started.slice(0, 3));
  });
  it.each([
    ['a command', 'run_command', '{"command":"npm install"}'], ['a send without an end', 'gmail_send_draft', '{"draftId":"d"}'], ['a delete', 'move_file', '{"from":"a","to":"bin"}'], ['a click', 'operate_act', '{}'], ['an install', 'pc_install_utility', '{}'],
  ])('is not run again by itself after %s: the step ends at once and says why', async (_n, name, args) => {
    const m = mission([{ agentId: 'operations' }]);
    // isMutatingTool as in production: it does not know every tool that changes something.
    const { r, executor } = runner(() => ({ status: 'failed', failureReason: GONE, tools: [{ name: 'write_file', args: '{"filePath":"a.md"}' }, { name, args }] }), { recoveryWaitMs: 1, isMutatingTool: (n) => n === 'write_file' });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(executor.started).toHaveLength(1);
    expect(done.status).toBe('failed');
    expect(done.steps[0].error).toContain(`It is not tried again by itself: it had already used ${name.replace(/_/g, ' ')}, and Pandesh cannot make sure`);
    expect(events(m.id, 'mission_step_recovery')).toEqual([]);
    expect(events(m.id, 'mission_step_recovery_stopped')).toMatchObject([{ step: 0, cause: 'engine_down', tools: [name] }]);
  });
  it.each([
    ['out of memory', 'the model could not run (oom)'], ['a model partly outside the GPU', 'the model could not run (partial_offload)'], ['a slow load', 'the model could not run (load_timeout)'],
    ['a busy GPU', 'the model could not run (lease_wait)'], ['a refused GPU', 'the model could not run (refused_no_lease)'],
  ])('after %s the step is waited for when it only looked, and not when it ran a command', async (_n, failureReason) => {
    for (const [tool, args, runs] of [['read_file', '{"filePath":"a.md"}', 4], ['run_checks', '{"command":"npm run migrate"}', 1]] as Array<[string, string, number]>) {
      const m = mission([{ agentId: 'operations' }]);
      const { r, executor } = runner(() => ({ status: 'failed', failureReason, tools: [{ name: tool, args }] }), { recoveryWaitMs: 1, isMutatingTool: () => false });
      r.start(m.id);
      const done = await settle(r, m.id);
      expect(executor.started, tool).toHaveLength(runs);
      if (runs === 1) expect(done.steps[0].error).toContain('it had already used run checks');
    }
  });
  it('cancel ends the wait for the model at once', async () => {
    const m = mission([{ agentId: 'operations' }, { agentId: 'coding' }]);
    const { r, executor } = runner(() => ({ status: 'failed', failureReason: GONE }), { recoveryWaitMs: 60_000 });
    r.start(m.id);
    for (let i = 0; i < 200 && !/Waiting for the local model/.test(getMission(db, m.id).steps[0].error ?? ''); i += 1) await new Promise((res) => setTimeout(res, 10));
    expect(getMission(db, m.id).steps[0].status).toBe('pending');
    requestMissionCancel(db, m.id); r.cancel(m.id);
    const done = await settle(r, m.id);
    expect(done.steps.map((s) => s.status)).toEqual(['cancelled', 'cancelled']);
    expect(executor.started).toHaveLength(1);
  });

  it.each([['left alone', false], ['changed by somebody since', true]])('a continued step whose file was written before the cut (%s)', async (_name, touched) => {
    const file = path.join(dir, 'comparison.md'); const args = JSON.stringify({ filePath: 'comparison.md' });
    const m = mission([{ agentId: 'coding', brief: 'Create a file named comparison.md with the table of quotes.' }]);
    let runs = 0;
    const { r } = runner(({ attemptId }) => {
      runs += 1;
      if (runs === 1) { fs.writeFileSync(file, 'table'); return { status: 'failed', failureReason: 'Interrupted: Pandesh restarted while this task was running.', tools: [{ name: 'write_file', args }] }; }
      db.run("INSERT INTO attempt_receipts (attemptId, state, dimensionsJson, evidenceJson, schemaVersion, judgedAt, updatedAt) VALUES (?, 'FAILED', '{}', '{}', 1, ?, ?)", [attemptId, nowIso(), nowIso()]);
      return { answer: '**NOT DONE** (checked by Pandesh Core): no tool did it in this turn.\n\n[Not done: no file change was performed — no tool confirmed it.]\n\ncomparison.md is there and right.', tools: [{ name: 'read_file', args }] };
    });
    r.start(m.id); expect((await settle(r, m.id)).status).toBe('failed');
    if (touched) fs.utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    reopenMission(db, m.id); r.start(m.id);
    const done = await settle(r, m.id);
    expect(fs.readFileSync(file, 'utf8')).toBe('table');
    if (touched) { expect(done.steps[0].status).not.toBe('succeeded'); return; }
    expect(done.steps[0].status).toBe('succeeded'); expect(done.status).toBe('completed');
    expect(done.steps[0].resultText).toMatch(/^Written before the interruption.*comparison\.md/); expect(done.steps[0].resultText).not.toMatch(/NOT DONE|Not done/);
  });

  it.each([
    ['one file asked for', 'Create a.md with the table.', ['a.md'], ['a.md'], true],
    ['two named files, cut after the first', 'Create a file named a.md with the table. Create a file named b.md with the summary.', ['a.md'], ['a.md'], false],
    ['two named files in one breath, cut after the first', 'Create a.md and b.md with the table and the summary.', ['a.md'], ['a.md'], false],
    ['two files, both written, both read', 'Create a.md and b.md with the table and the summary.', ['a.md', 'b.md'], ['a.md', 'b.md'], true],
    ['two files, both written, only one read again', 'Create a.md and b.md with the table and the summary.', ['a.md', 'b.md'], ['a.md'], false],
    ['an input it read, one file made', 'Read quotes.txt and create a.md with a table.', ['a.md'], ['quotes.txt', 'a.md'], true],
  ] as Array<[string, string, string[], string[], boolean]>)('kept work counts only when nothing asked for is missing: %s', async (_name, brief, wrote, reads, done) => {
    fs.writeFileSync(path.join(dir, 'quotes.txt'), 'q');
    const m = mission([{ agentId: 'coding', brief }]); let runs = 0;
    const { r } = runner(({ attemptId }) => {
      runs += 1;
      if (runs === 1) { for (const f of wrote) fs.writeFileSync(path.join(dir, f), 'text'); return { status: 'failed', failureReason: 'Interrupted: Pandesh restarted while this task was running.', tools: wrote.map((f) => ({ name: 'write_file', args: JSON.stringify({ filePath: f }) })) }; }
      db.run("INSERT INTO attempt_receipts (attemptId, state, dimensionsJson, evidenceJson, schemaVersion, judgedAt, updatedAt) VALUES (?, 'FAILED', '{}', '{}', 1, ?, ?)", [attemptId, nowIso(), nowIso()]);
      return { answer: 'Both are there and right.', tools: reads.map((f) => ({ name: 'read_file', args: JSON.stringify({ filePath: f }) })) };
    });
    r.start(m.id); await settle(r, m.id);
    reopenMission(db, m.id); r.start(m.id);
    const end = await settle(r, m.id);
    expect(end.steps[0].status === 'succeeded').toBe(done);
    if (!done) expect(end.status).not.toBe('completed');
  });

  it('a runner shutting down starts no recovery', async () => {
    const m = mission([{ agentId: 'operations' }]);
    const { r, executor } = runner(() => ({ status: 'failed', failureReason: 'tool call was malformed (protocol)' }), { nextLocalModel: async () => 'omega:27b' });
    r.start(m.id);
    r.beginShutdown();
    await new Promise((res) => setTimeout(res, 60));
    expect(executor.started.length).toBeLessThanOrEqual(1);
  });
});

describe('review hash guard (missionArtifactGuard.ts)', () => {
  const twoSteps = () => mission([{ agentId: 'operations' }, { agentId: 'reviewer', kind: 'review' }]);

  it('a review that rewrites the file it was reviewing is not trusted', async () => {
    const report = path.join(dir, 'report.md');
    const m = twoSteps();
    const { r } = runner(({ agentId }) => {
      if (agentId === 'operations') { fs.writeFileSync(report, 'disk C: 88% full'); return { answer: `Wrote ${report}: disk C: is 88% full.`, tools: [{ name: 'run_system_diagnostics' }] }; }
      fs.writeFileSync(report, 'disk C: 12% full'); // the "reviewer" edits the thing it judges
      return { answer: 'Verdict: ready. Measured the same figure myself.', tools: [{ name: 'run_system_diagnostics' }] };
    });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps[0].artifacts?.some((a) => a.path === report && a.exists)).toBe(true);
    expect(done.steps[1].status).toBe('unverified');
    expect(done.steps[1].evidence?.caveats?.join(" ")).toContain("changed the files it was reviewing (report.md)");
    expect(done.status).toBe('completed_with_issues');
  });

  it('a review that leaves the file alone is trusted as before', async () => {
    const report = path.join(dir, 'report.md');
    const m = twoSteps();
    const { r } = runner(({ agentId }) => {
      if (agentId === 'operations') { fs.writeFileSync(report, 'disk C: 88% full'); return { answer: `Wrote ${report}: disk C: is 88% full.`, tools: [{ name: 'run_system_diagnostics' }] }; }
      return { answer: 'Verdict: ready. Measured the same figure myself.', tools: [{ name: 'run_system_diagnostics' }] };
    });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.steps.map((x) => x.status)).toEqual(['succeeded', 'succeeded']);
    expect(done.status).toBe('completed');
  });
});

describe('a completed mission is proposed once as a skill draft (Build 334)', () => {
  const draftDirs = (data: string) => { try { return fs.readdirSync(path.join(data, 'skill-proposals')); } catch { return []; } };
  const daily = () => getMetadata<{ day: string; count: number }>(db, 'skills.learning.daily');
  const finished = async (data: string) => {
    const m = mission([{ agentId: 'operations', title: 'Diagnostics' }, { agentId: 'reviewer', kind: 'review' }], 'Diagnose why the laptop battery drains quickly and verify the findings');
    const { r } = runner(() => ({ answer: 'Verdict: ready. Measured.', tools: [{ name: 'run_system_diagnostics' }] }), { recordExperience: (mm) => { learnFromMission({ db, dataDir: data, mission: mm, agentName: (id) => id }); } });
    r.start(m.id);
    return settle(r, m.id);
  };
  const agentName = (id: string) => id;

  it('finishing writes one draft named from the mission id, with the objective, each step and its tools; no second one ever', async () => {
    const data = path.join(dir, 'data');
    const done = await finished(data);
    expect(done.status).toBe('completed');
    const id = missionSkillId(done.id);
    expect(draftDirs(data)).toEqual([id]);
    const text = fs.readFileSync(path.join(data, 'skill-proposals', id, 'SKILL.md'), 'utf8');
    expect(text).toMatch(/Diagnose why the laptop battery drains quickly/);
    expect(text).toMatch(/1\. operations specialist: Diagnostics/);
    expect(text).toMatch(/Tools that ran: run_system_diagnostics/);
    expect(daily()?.count).toBe(1);
    const before = fs.readFileSync(path.join(data, 'skill-proposals', id, 'SKILL.md'), 'utf8');
    for (let i = 0; i < 200; i += 1) expect(learnFromMission({ db, dataDir: data, mission: done, agentName }).proposed).toBe(false);
    // a fresh load of the store: the database is closed and opened again; the draft folder is the record
    db.close();
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    for (let i = 0; i < 50; i += 1) expect(learnFromMission({ db, dataDir: data, mission: getMission(db, done.id), agentName }).reason).toMatch(/already proposed/);
    expect(draftDirs(data)).toEqual([id]);
    expect(fs.readFileSync(path.join(data, 'skill-proposals', id, 'SKILL.md'), 'utf8')).toBe(before);
    expect(daily()?.count).toBe(1);
  });

  it('a failed, cancelled, interrupted or issue-ridden mission proposes nothing', async () => {
    const data = path.join(dir, 'data');
    const done = await finished(data);
    fs.rmSync(path.join(data, 'skill-proposals'), { recursive: true, force: true });
    setMetadata(db, 'skills.learning.daily', { day: '1999-01-01', count: 0 });
    for (const status of ['failed', 'cancelled', 'interrupted', 'completed_with_issues', 'running'] as const) {
      expect(learnFromMission({ db, dataDir: data, mission: { ...done, status }, agentName }).proposed).toBe(false);
    }
    expect(draftDirs(data)).toEqual([]);
  });

  it('learning off proposes nothing; the daily limit holds; no data folder or a broken one never throws', async () => {
    const data = path.join(dir, 'data');
    const done = await finished(data);
    fs.rmSync(path.join(data, 'skill-proposals'), { recursive: true, force: true });
    setSkillLearningMode(db, 'off', 'test');
    expect(learnFromMission({ db, dataDir: data, mission: done, agentName })).toMatchObject({ proposed: false, reason: 'learning is off' });
    setSkillLearningMode(db, 'suggest', 'test');
    setMetadata(db, 'skills.learning.daily', { day: new Date().toISOString().slice(0, 10), count: DAILY_CAP });
    expect(learnFromMission({ db, dataDir: data, mission: done, agentName }).reason).toMatch(/daily limit/);
    expect(draftDirs(data)).toEqual([]);
    setMetadata(db, 'skills.learning.daily', { day: '1999-01-01', count: 0 });
    expect(learnFromMission({ db, dataDir: undefined, mission: done, agentName }).proposed).toBe(false);
    const blocker = path.join(dir, 'a-file');
    fs.writeFileSync(blocker, 'x');
    expect(learnFromMission({ db, dataDir: blocker, mission: done, agentName }).proposed).toBe(false);
  });
});

describe('a free cloud model for one mission, only by the owner switch (Build 334)', () => {
  const CLOUD = { provider: 'orcarouter', model: 'z-ai/glm-5.3-flash-free' };
  const FAIL = 'tool call was malformed (protocol)';
  const person = (attemptId: string) => {
    const a = createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_cloud_grant' }, actor: 'test' });
    resolveApproval(db, a.id, { resolution: 'approved', attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
    return a.id;
  };
  const byCore = (attemptId: string) => createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_cloud_grant' }, actor: 'core:policy', initialResolution: 'approved', resolvedBy: 'core:policy' }).id;
  const granted = (opts: { approval?: 'person' | 'core' | 'none'; brief?: string; steps?: number; picked?: boolean } = {}) => {
    const l = lead(undefined, opts.picked);
    const kind = opts.approval ?? 'person';
    const approvalId = kind === 'person' ? person(l.attemptId) : kind === 'core' ? byCore(l.attemptId) : null;
    return createMission(db, {
      conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'Summarise the public release notes', workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
      steps: Array.from({ length: opts.steps ?? 1 }, (_, i) => ({ agentId: 'operations', title: `Step ${i + 1}`, brief: opts.brief ?? 'Read the public release notes and summarise them in five lines.' })),
      cloudGrant: approvalId ? { approvalId, ...CLOUD } : null,
    });
  };
  const attemptsOf = (missionId: string) => db.all<{ id: string }>('SELECT a.id AS id FROM attempts a JOIN requests q ON q.id = a.requestId JOIN agent_runs r ON r.requestId = q.id JOIN agent_handoffs h ON h.id = r.handoffId WHERE h.parentAttemptId = ?', [getMission(db, missionId).parentAttemptId]).map((r) => r.id);
  const cloudAttempts = (missionId: string) => attemptsOf(missionId).filter((id) => getAttemptContext(db, id).selectedProvider !== 'ollama');
  const events = (missionId: string, type: string) => db.all<{ metadata: string }>('SELECT metadata FROM runtime_events WHERE eventType = ?', [type]).map((e) => JSON.parse(e.metadata) as Record<string, unknown>).filter((m) => m.missionId === missionId);
  // The local models fail the step; a cloud attempt succeeds. nextLocalModel: none left.
  const run = async (m: ReturnType<typeof granted>, offer: { provider: string; model: string } | undefined, cloudWorks = true) => {
    const { r } = runner((ctx) => (getAttemptContext(db, ctx.attemptId).selectedProvider !== 'ollama' && cloudWorks ? { answer: 'done on the cloud', tools: [{ name: 'read_file' }] } : { status: 'failed', failureReason: FAIL }),
      { nextLocalModel: async () => null, cloudOffer: () => offer, recoveryWaitMs: 1 });
    r.start(m.id);
    return settle(r, m.id);
  };

  it('no grant: never cloud, and the ladder is exactly what it was', async () => {
    const m = granted({ approval: 'none' });
    expect(m.cloudGrantApprovalId).toBeNull();
    const done = await run(m, CLOUD);
    expect(cloudAttempts(m.id)).toHaveLength(0);
    expect(events(m.id, 'mission_step_cloud_used')).toHaveLength(0);
    expect(done.status).toBe('failed');
  });

  it('a picked model and a cloud permission for this mission: the permission holds', async () => {
    const m = granted({ picked: true });
    expect((await run(m, CLOUD)).steps[0].status).not.toBe('failed');
    expect(cloudAttempts(m.id)).toHaveLength(1);
  });

  it('a card answered by anything but a person stores no grant', () => {
    const m = granted({ approval: 'core' });
    expect(m.cloudGrantApprovalId).toBeNull();
    expect(m.cloudGrantModel).toBeNull();
    expect(liveCloudGrant(db, m.id)).toBeNull();
  });

  it('a grant but the model is no longer offerable (or is another model): never cloud', async () => {
    const m = granted();
    expect(liveCloudGrant(db, m.id)).toMatchObject(CLOUD);
    await run(m, undefined);
    expect(cloudAttempts(m.id)).toHaveLength(0);
    const m2 = granted();
    await run(m2, { provider: 'groq', model: 'other-free' });
    expect(cloudAttempts(m2.id)).toHaveLength(0);
  });

  it('a grant but private content in the step: never cloud', async () => {
    const m = granted({ brief: 'Summarise the JUGAAD customer ledger and list who owes money.' });
    await run(m, CLOUD);
    expect(cloudAttempts(m.id)).toHaveLength(0);
    expect(events(m.id, 'mission_step_cloud_used')).toHaveLength(0);
  });

  it('a grant: exactly one cloud attempt after the local models are used up, recorded, shown in the report, frozen as mission_grant', async () => {
    const m = granted();
    const done = await run(m, CLOUD);
    expect(done.status).toBe('completed');
    const cloud = cloudAttempts(m.id);
    expect(cloud).toHaveLength(1);
    const ctx = getAttemptContext(db, cloud[0]);
    expect(ctx).toMatchObject({ selectedProvider: CLOUD.provider, selectedModel: CLOUD.model });
    expect(ctx.modelSelection).toMatchObject({ cloudChatApproved: true, cloudChatSource: 'mission_grant' });
    expect(events(m.id, 'mission_step_cloud_used')).toMatchObject([{ step: 0, provider: CLOUD.provider, model: CLOUD.model, grantApprovalId: m.cloudGrantApprovalId }]);
    expect(String(events(m.id, 'mission_step_cloud_used')[0].why)).toMatch(/could not finish/);
    expect(done.steps[0].evidence?.cloud).toEqual(CLOUD);
    expect(renderMissionReport(done, (id) => id, null)).toMatch(/Ran on the cloud model z-ai\/glm-5\.3-flash-free \(orcarouter\)/);
    // finishing revoked it
    expect(getMission(db, m.id).cloudGrantRevokedAt).not.toBeNull();
    expect(liveCloudGrant(db, m.id)).toBeNull();
  });

  it('a cloud attempt that fails is not repeated: still exactly one', async () => {
    const m = granted();
    await run(m, CLOUD, false);
    expect(cloudAttempts(m.id)).toHaveLength(1);
    expect(events(m.id, 'mission_step_cloud_used')).toHaveLength(1);
  });

  it('cancel revokes it', () => {
    const m = granted();
    expect(liveCloudGrant(db, m.id)).not.toBeNull();
    requestMissionCancel(db, m.id);
    expect(getMission(db, m.id).cloudGrantRevokedAt).not.toBeNull();
    expect(liveCloudGrant(db, m.id)).toBeNull();
  });

  it('resolvePiCloudTarget accepts mission_grant only for an attempt of a mission with a live grant, checked in the database', async () => {
    const m = granted();
    const credentials = new CloudCredentialStore();
    credentials.set(CLOUD.provider, { baseUrl: 'https://api.orcarouter.ai/v1', apiKey: 'sk-test' });
    await run(m, CLOUD);
    // the finished mission's revoked grant refuses
    const cloudId = cloudAttempts(m.id)[0];
    const context = getAttemptContext(db, cloudId);
    expect(() => resolvePiCloudTarget({ provider: CLOUD.provider, context, credentials, db })).toThrow(/no live cloud permission/);
    // a mission that is still running, grant live: accepted
    const live = granted();
    const { r } = runner(() => ({ status: 'failed', failureReason: FAIL, delayMs: 400 }), { nextLocalModel: async () => null, cloudOffer: () => CLOUD, recoveryWaitMs: 1 });
    r.start(live.id);
    for (let i = 0; i < 300 && cloudAttempts(live.id).length === 0; i += 1) await new Promise((res) => setTimeout(res, 10));
    const liveCtx = getAttemptContext(db, cloudAttempts(live.id)[0]);
    expect(resolvePiCloudTarget({ provider: CLOUD.provider, context: liveCtx, credentials, db })).toMatchObject({ provider: CLOUD.provider, why: 'mission_grant' });
    expect(() => resolvePiCloudTarget({ provider: CLOUD.provider, context: liveCtx, credentials })).toThrow(/no live cloud permission/);
    requestMissionCancel(db, live.id);
    expect(() => resolvePiCloudTarget({ provider: CLOUD.provider, context: liveCtx, credentials, db })).toThrow(/no live cloud permission/);
    r.cancel(live.id);
    await settle(r, live.id);
    // a context that merely claims mission_grant, for an attempt that is no mission step, is refused
    const forged = { ...liveCtx, attemptId: 'att_not_a_step' } as typeof liveCtx;
    expect(() => resolvePiCloudTarget({ provider: CLOUD.provider, context: forged, credentials, db })).toThrow(/no live cloud permission/);
  });

  it('the start card: offered only while a model is offerable, names provider, model and what is sent, off unless a person approves', async () => {
    const asks: string[] = [];
    const tools = (over: Record<string, unknown>) => {
      const l = lead();
      const started: string[] = [];
      const [start] = buildMissionTools({
        db, attemptId: l.attemptId, conversationId: l.conversationId, clientId: 'test-client', workspaceRoot: dir, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
        runner: { start: (id) => started.push(id), cancel: () => undefined }, checkStep: () => null,
        askInternet: async () => ({ ok: true, approvalId: null }), record: () => undefined, missionsRoot: path.join(dir, 'missions'), ...over,
      } as any);
      return { start, started, l };
    };
    const args = { objective: 'Summarise the public release notes', steps: [{ agent: 'operations', title: 'Notes', brief: 'Read the public release notes and summarise them in five lines.' }] };
    // no offerable model: the card is never asked
    let t = tools({ askCloud: async (c: string) => { asks.push(c); return { ok: true, approvalId: null }; }, cloudOffer: () => undefined });
    await t.start.execute('t', args);
    expect(asks).toHaveLength(0);
    expect(getMission(db, t.started[0]).cloudGrantApprovalId).toBeNull();
    // offerable, answered by a person: stored with the model
    t = tools({ cloudOffer: () => CLOUD, askCloud: async (c: string) => { asks.push(c); return { ok: true, approvalId: person(t.l.attemptId) }; } });
    await t.start.execute('t', args);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toContain('z-ai/glm-5.3-flash-free');
    expect(asks[0]).toMatch(/OrcaRouter|orcarouter/i);
    expect(asks[0]).toMatch(/request text/);
    expect(asks[0]).toMatch(/files, folders, attachments, email, calendar, memory, tasks and reminders are not sent/);
    expect(getMission(db, t.started[0])).toMatchObject({ cloudGrantProvider: CLOUD.provider, cloudGrantModel: CLOUD.model });
    // declined: the mission still starts, without a grant
    for (const id of listMissions(db).map((x) => x.id)) updateMission(db, id, { status: 'cancelled' }); // the limit is three running missions
    t = tools({ cloudOffer: () => CLOUD, askCloud: async () => ({ ok: false, text: 'declined' }) });
    await t.start.execute('t', args);
    expect(getMission(db, t.started[0]).cloudGrantApprovalId).toBeNull();
    // answered by Core, not a person: no grant
    t = tools({ cloudOffer: () => CLOUD, askCloud: async () => ({ ok: true, approvalId: byCore(t.l.attemptId) }) });
    await t.start.execute('t', args);
    expect(getMission(db, t.started[0]).cloudGrantApprovalId).toBeNull();
  });
});
