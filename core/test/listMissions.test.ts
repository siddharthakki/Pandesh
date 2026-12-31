/**
 * Long work: a mission that is a list. The real runner and database, with a stand-in executor that leaves each item's
 * attempt, tool calls and receipt the way a real run does. No model runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { newId, nowIso } from '../domain/ids';
import { addListItems, canContinueMission, createMission, getMission, interruptRunningMissionsOnBoot, reopenMission, requestMissionCancel, MAX_LIST_ITEMS, type MissionStepInput, type OpenCause } from '../domain/missions';
import { interactiveLane, PATIENT_MAX_YIELD_MS } from '../runtime/interactiveLane';
import { claimedButOpen, openNeeds, closeItem, listContext, listSummary, listViewFile, openRunOf, MIN_FREE_BYTES, openCauseOf, outcomeOf, renderListReport, stopAfterOpen } from '../runtime/missionList';
import { filesLeftOut } from '../runtime/planRepair';
import { itemsNamedIn, needsOf } from '../runtime/itemNeeds';
import { groupsForText } from '../runtime/chatToolSelection';
import { MissionRunner } from '../runtime/missionRunner';
import { buildMissionTools, describeMission, listLimits } from '../runtime/missionTools';
import { missionView } from '../api/missionRoutes';
import { saveTurnReceipt, type ReceiptState, type TurnReceipt } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase; let n = 0;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lists-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function lead(message = 'Work through this list') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, { clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b' });
  return { conversationId: conv.id, attemptId: r.attempt.id };
}
const item = (title: string, over: Partial<MissionStepInput> = {}): MissionStepInput => ({ agentId: 'coding', title, brief: `Create the file ${title}.txt with its content`, doneWhen: `${title}.txt exists and is not empty`, ...over });
const HOURS = 3_600_000;
const list = (steps: MissionStepInput[], limits = { maxWorkMs: 8 * HOURS, until: null as string | null }) => {
  const l = lead();
  return createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'Do the jobs of the garden list', workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b', steps, list: limits });
};
const receipt = (attemptId: string, state: ReceiptState, reason = 'ok', over: Partial<TurnReceipt['dimensions']> = {}): TurnReceipt => ({
  schemaVersion: 1, attemptId, requestId: null, conversationId: null, state, judgedState: '', cause: '', reason, judgedAt: nowIso(),
  dimensions: { completion: { result: state === 'VERIFIED' || state === 'UNVERIFIED' ? 'met' : 'blocked', reason }, correctness: { result: state === 'VERIFIED' ? 'confirmed' : 'not_checked', checks: [] }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false }, ...over },
  evidence: { objective: '', toolCalls: [], filesRead: [], filesCreated: [], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [] },
});

interface Outcome { state?: ReceiptState; reason?: string; answer?: string; tools?: Array<{ name: string; status?: string; at?: string }>; status?: 'completed' | 'failed'; failureReason?: string; delayMs?: number; during?: () => void }
function runner(script: (title: string, brief: string) => Outcome, extra: Partial<ConstructorParameters<typeof MissionRunner>[0]> = {}) {
  const ran: string[] = []; const briefs: string[] = []; const facts: string[] = []; const cancelled = new Set<string>();
  const executor = {
    async execute(attemptId: string) {
      const row = db.get<{ conversationId: string; brief: string; title: string }>('SELECT q.conversationId AS conversationId, q.currentMessage AS brief, s.title AS title FROM attempts a JOIN requests q ON q.id = a.requestId JOIN mission_steps s ON s.childAttemptId = a.id WHERE a.id = ?', [attemptId])!;
      ran.push(row.title); briefs.push(row.brief);
      const out = script(row.title, row.brief);
      out.during?.();
      const until = Date.now() + (out.delayMs ?? 0);
      while (Date.now() < until && !cancelled.has(attemptId)) await new Promise((r) => setTimeout(r, 5));
      for (const t of out.tools ?? [{ name: 'write_file' }]) db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, t.name, JSON.stringify({ filePath: `${row.title}.txt` }), t.status ?? 'succeeded', nowIso(), t.at ?? nowIso(), '{}']);
      const status = cancelled.has(attemptId) ? 'cancelled' : out.status ?? 'completed';
      if (status === 'completed') { appendMessage(db, row.conversationId, { role: 'assistant', content: out.answer ?? `Wrote ${row.title}.txt.`, actor: 'test' }); if (out.state) saveTurnReceipt(db, receipt(attemptId, out.state, out.reason), null); }
      db.run('UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?', [status, out.failureReason ?? null, attemptId]);
    },
    cancel(id: string) { cancelled.add(id); },
  };
  const r = new MissionRunner({ db, executor, pollMs: 5, recoveryWaitMs: 1, quietBeforeItemMs: 0, listViewFolder: path.join(dir, 'data', 'lists'), freeBytes: () => MIN_FREE_BYTES * 5, setHandoffFacts: (_id, f) => { if (f) facts.push(f.text); }, knownToolNames: () => ['write_file', 'read_file'], ...extra });
  return { r, ran, briefs, facts };
}
async function settle(r: MissionRunner, id: string) {
  for (let i = 0; i < 1500 && (r.isRunning(id) || getMission(db, id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
  return getMission(db, id);
}
const missing = (name: string): Outcome => ({ state: 'BLOCKED', reason: `${name} could not be found, so the requested work was not done`, tools: [{ name: 'read_file', status: 'failed' }], answer: `${name} is not there.` });
const statuses = (m: ReturnType<typeof getMission>) => m.steps.map((s) => s.status);

describe('working through a list', () => {
  it('goes on after an item that cannot be done, skips only what needs it, and says what is proven', async () => {
    const m = list([item('sort'), item('invoices'), item('table'), item('chart', { dependsOn: [2], brief: 'Create the file chart.txt from the result of item 3' }), item('repair'), item('summary', { dependsOn: [1, 4], brief: 'Create the file summary.txt from jobs 2 and 5' })]);
    const { r, ran, facts } = runner((t) => (t === 'table' ? missing('prices.pdf') : t === 'repair' ? { state: 'UNVERIFIED', answer: 'Repaired.\nStill open: the slow test was not run' } : { state: 'VERIFIED' }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(statuses(done)).toEqual(['succeeded', 'succeeded', 'failed', 'skipped', 'unverified', 'succeeded']);
    expect(done.status).toBe('completed_with_issues');
    expect(done.steps[2].cause).toEqual({ kind: 'item', text: 'prices.pdf could not be found, so the requested work was not done' });
    expect(done.steps[3].cause?.text).toBe('it needs item 3 (table), which is open');
    expect(done.steps[4].open.join('|')).toMatch(/Not checked.*The agent's own note: the slow test was not run/);
    expect(ran.filter((t) => t !== 'table')).toEqual(['sort', 'invoices', 'repair', 'summary']);
    expect(listSummary(done)).toBe('4 of 6 done, 1 of them not checked, 2 open');
    expect(done.steps.every((s) => s.status === 'skipped' || s.workMs > 0)).toBe(true);
    // The last item sees the full results it needs and one line for the others.
    const last = facts.filter((f) => f.includes('item 6 of 6')).at(-1);
    expect(last).toContain('[Result of item 2 · invoices]');
    expect(last).toContain('1. sort: done');
    expect(last).not.toContain('[Result of item 1');
    const report = listMessages(db, m.conversationId).at(-1)!.content;
    expect(report).toMatch(/List worked through, with points left/);
    expect(report.indexOf('prices.pdf could not be found')).toBeLessThan(report.indexOf('**Done and checked**'));
    const view = fs.readFileSync(listViewFile(path.join(dir, 'data', 'lists'), m.id), 'utf8');
    expect(view).toContain('4 of 6 done');
    expect(view).toContain('To change the list, tell Pandesh');
  });

  it('gives an item that failed one more try when the rest is done, tells it how the first ended, and then does what waited for it', async () => {
    const m = list([item('january'), item('march'), item('april'), item('year', { dependsOn: [1], brief: 'Create the file year.txt from march.txt' })]);
    let tries = 0;
    const { r, ran, briefs } = runner((t) => (t === 'march' && ++tries === 1 ? { state: 'BLOCKED', reason: 'write_file wanted the last row with 4 fields', tools: [{ name: 'write_file', status: 'failed' }], answer: 'Not written.' } : { state: 'VERIFIED' }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('completed');
    expect(ran.slice(-3)).toEqual(['april', 'march', 'year']);
    expect(briefs.at(-2)).toMatch(/ONCE MORE.*wanted the last row with 4 fields/);
    expect(db.all('SELECT 1 FROM runtime_events WHERE eventType = ?', ['mission_items_once_more'])).toHaveLength(1);
  });

  it('gives that try once: an item that fails again stays open, and the list ends', async () => {
    const m = list([item('a'), item('b'), item('c'), item('d')]);
    const { r, ran } = runner((t) => (t === 'd' ? { state: 'VERIFIED' } : { state: 'BLOCKED', reason: 'the form was wrong', tools: [{ name: 'write_file', status: 'failed' }], answer: 'No.' }), {});
    r.start(m.id);
    const done = await settle(r, m.id);
    // three in a row with one cause stop a list before its end; then nothing is tried again
    expect(done.resultSummary).toMatch(/same reason/);
    const two = list([item('a'), item('b'), item('d')]); const second = runner((t) => (t === 'd' ? { state: 'VERIFIED' } : { state: 'BLOCKED', reason: 'the form was wrong', tools: [{ name: 'write_file', status: 'failed' }], answer: 'No.' }));
    second.r.start(two.id);
    const ended = await settle(second.r, two.id);
    expect(ended.status).toBe('completed_with_issues');
    expect(statuses(ended)).toEqual(['failed', 'failed', 'succeeded']);
    const inTheFirstRound = second.ran.indexOf('d'); const after = second.ran.slice(inTheFirstRound + 1);
    expect([...new Set(after)].sort()).toEqual(['a', 'b']);
    expect(after.length).toBeLessThanOrEqual(inTheFirstRound);
    expect(ran.length).toBeGreaterThan(0);
  });

  it('never tries again what was sent, what was declined, or what a rule refused', async () => {
    const m = list([item('mail'), item('declined'), item('rule'), item('last')]);
    const { r, ran } = runner((t) => (t === 'last' ? { state: 'VERIFIED' } : { state: 'FAILED', reason: `${t} did not work`, tools: [t === 'mail' ? { name: 'gmail_send' } : { name: 'write_file', status: 'failed' }], answer: 'No.',
      during: () => {
        const a = db.get<{ id: string }>("SELECT childAttemptId AS id FROM mission_steps WHERE title = ? AND missionId = ?", [t, m.id])!.id;
        if (t === 'declined') db.run("INSERT INTO approvals (id, attemptId, kind, summary, status, requestedAt) VALUES (?, ?, 'tool', 'x', 'rejected', ?)", [newId('appr'), a, nowIso()]);
        if (t === 'rule') db.run("UPDATE attempts SET cancelRequestedAt = ? WHERE id = ?", [nowIso(), a]);
      } }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(ran.slice(ran.indexOf('last') + 1)).toEqual([]);
    expect(statuses(done).at(-1)).toBe('succeeded');
  });

  it('runs only the open items again when it is continued', async () => {
    const m = list([item('a'), item('b'), item('c', { dependsOn: [1], brief: 'Create the file c.txt with what b.txt says' })]);
    const first = runner((t) => (t === 'b' ? missing('b.csv') : { state: 'VERIFIED' }));
    first.r.start(m.id);
    expect(canContinueMission(await settle(first.r, m.id))).toBe(true);
    reopenMission(db, m.id);
    const again = runner(() => ({ state: 'VERIFIED' }));
    again.r.start(m.id);
    const done = await settle(again.r, m.id);
    expect(again.ran).toEqual(['b', 'c']);
    expect(done.status).toBe('completed');
    expect(done.steps.every((s) => s.cause === null)).toBe(true);
    expect(canContinueMission(done)).toBe(false);
  });

  it('keeps finished items over a restart in the middle and runs the one that was cut off again', async () => {
    const m = list([item('a'), item('b'), item('c')]);
    const first = runner((t) => ({ state: 'VERIFIED', delayMs: t === 'b' ? 5_000 : 0 }));
    first.r.start(m.id);
    for (let i = 0; i < 300 && getMission(db, m.id).steps[1].status !== 'running'; i += 1) await new Promise((r) => setTimeout(r, 10));
    first.r.beginShutdown();
    const cutOff = getMission(db, m.id).steps[1].childAttemptId!;
    first.r.cancel(m.id);
    for (let i = 0; i < 300 && first.r.isRunning(m.id); i += 1) await new Promise((r) => setTimeout(r, 10));
    interruptRunningMissionsOnBoot(db);
    expect(getMission(db, m.id).status).toBe('interrupted');
    reopenMission(db, m.id);
    const again = runner(() => ({ state: 'VERIFIED' }));
    again.r.start(m.id);
    const done = await settle(again.r, m.id);
    expect(again.ran).toEqual(['b', 'c']);
    expect(done.status).toBe('completed');
    expect(db.get<{ p: string }>('SELECT predecessorAttemptId AS p FROM attempts WHERE id = ?', [done.steps[1].childAttemptId])?.p).toBe(cutOff);
  });

  it('writes nothing of its own into the chosen folder, with or without a file permission', async () => {
    const folder = path.join(dir, 'chosen'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'mine.txt'), 'x');
    const m = list([item('a'), item('b')]); db.run('UPDATE missions SET workspaceRoot = ? WHERE id = ?', [folder, m.id]);
    expect(m.fileGrantApprovalId).toBeNull();
    const { r } = runner(() => ({ state: 'VERIFIED' }));
    r.start(m.id); await settle(r, m.id);
    expect(fs.readdirSync(folder)).toEqual(['mine.txt']);
    expect(fs.readFileSync(listViewFile(path.join(dir, 'data', 'lists'), m.id), 'utf8')).toContain('2 of 2 done');
  });

  it('counts the open items over a restart: two before it and one after it stop the list', async () => {
    const same: Outcome = { state: 'BLOCKED', reason: 'the shared drive is not connected' };
    const m = list(['a', 'b', 'c', 'd'].map((t) => item(t)));
    const first = runner((t) => (t === 'c' ? { ...same, delayMs: 5_000 } : same));
    first.r.start(m.id);
    for (let i = 0; i < 300 && getMission(db, m.id).steps[2].status !== 'running'; i += 1) await new Promise((r) => setTimeout(r, 10));
    first.r.beginShutdown(); first.r.cancel(m.id);
    for (let i = 0; i < 300 && first.r.isRunning(m.id); i += 1) await new Promise((r) => setTimeout(r, 10));
    interruptRunningMissionsOnBoot(db);
    reopenMission(db, m.id, { automatic: true });
    expect(statuses(getMission(db, m.id))).toEqual(['failed', 'failed', 'pending', 'pending']);
    const again = runner(() => same);
    again.r.start(m.id);
    const done = await settle(again.r, m.id);
    expect(again.ran).toEqual(['c']);
    expect(done.resultSummary).toMatch(/3 items in a row are open for the same reason/);
    // The person has read that and continues: every open item is tried again, and the count starts anew.
    reopenMission(db, m.id);
    expect(openRunOf(getMission(db, m.id))).toEqual([]);
    const third = runner((t) => (t === 'c' ? { state: 'VERIFIED' } : same));
    third.r.start(m.id); await settle(third.r, m.id);
    expect(third.ran.slice(0, 4)).toEqual(['a', 'b', 'c', 'd']);
    expect(third.ran.slice(4)).toEqual(['a', 'b', 'd']); // the open ones once more at the end, and that is all
  });

  it('a list cut off right after its third open item does not start a fourth', async () => {
    const m = list(['a', 'b', 'c', 'd'].map((t) => item(t)));
    m.steps.slice(0, 3).forEach((s, i) => db.run("UPDATE mission_steps SET status = 'failed', causeJson = ?, completedAt = ? WHERE id = ?", [JSON.stringify({ kind: 'item', text: 'the same' }), new Date(Date.now() - 5000 + i).toISOString(), s.id]));
    db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]); reopenMission(db, m.id, { automatic: true });
    const { r, ran } = runner(() => ({ state: 'VERIFIED' }));
    r.start(m.id); await settle(r, m.id);
    expect(ran).toEqual([]);
  });

  it('does items that are added while it runs', async () => {
    const m = list([item('a')]);
    const { r, ran } = runner((t) => ({ state: 'VERIFIED', during: () => { if (t === 'a') addListItems(db, m.id, [item('late', { dependsOn: [0] })]); } }));
    r.start(m.id);
    expect((await settle(r, m.id)).status).toBe('completed');
    expect(ran).toEqual(['a', 'late']);
    expect(() => addListItems(db, m.id, [item('too late')])).toThrow(/only be added while it runs/);
  });

  it('stops at the person\'s word and keeps what is done', async () => {
    const m = list([item('a'), item('b'), item('c')]);
    const { r, ran } = runner((t) => ({ state: 'VERIFIED', delayMs: t === 'b' ? 3_000 : 0, during: () => { if (t === 'b') setTimeout(() => { requestMissionCancel(db, m.id); r.cancel(m.id); }, 20); } }));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.status).toBe('cancelled');
    expect(statuses(done)).toEqual(['succeeded', 'cancelled', 'cancelled']);
    expect(ran).toEqual(['a', 'b']);
  });
});

describe('what stops a list', () => {
  it('three different missing files do not, five open items in a row do', async () => {
    const m = list([...'abcdefg'].map((t) => item(t)));
    const { r } = runner((t) => missing(`${t}.csv`));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(statuses(done)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'skipped', 'skipped']);
    expect(done.resultSummary).toMatch(/^0 of 7 done, 5 open, 2 not started\. Stopped: 5 items in a row are open\./);
    expect(done.status).toBe('failed');
  });

  it('three open items with the same cause do; one that was done in between starts the count again', async () => {
    const same: Outcome = { state: 'FAILED', reason: 'the test tool is not installed', tools: [{ name: 'run_checks', status: 'failed' }] };
    const m = list([...'abcdef'].map((t) => item(t)));
    const { r } = runner((t) => (t === 'c' ? { state: 'VERIFIED' } : same));
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(statuses(done)).toEqual(['failed', 'failed', 'succeeded', 'failed', 'failed', 'failed']);
    expect(done.resultSummary).toMatch(/3 items in a row are open for the same reason: the test tool is not installed/);
  });

  it('decides by the cause', () => {
    const c = (kind: OpenCause['kind'], text = 'x'): OpenCause => ({ kind, text });
    expect(stopAfterOpen([])).toBeNull();
    expect(stopAfterOpen([c('model', 'no answer')])).toMatch(/not available.*paused/);
    expect(stopAfterOpen([c('disk')])).toMatch(/disk is full/);
    expect(stopAfterOpen([c('permission', 'a'), c('permission', 'b')])).toBeNull();
    expect(stopAfterOpen([c('permission', 'a'), c('permission', 'b'), c('permission', 'c')])).toMatch(/same reason/);
    expect(stopAfterOpen([c('item', 'failed after 12s'), c('item', 'failed after 9s'), c('item', 'failed after 31s')])).toMatch(/same reason/);
    expect(openCauseOf('tool_execution_failure', '', 'write failed: ENOSPC').kind).toBe('disk');
    expect(openCauseOf('engine_down', '', null).kind).toBe('model');
    expect(openCauseOf('consent_declined', '', null).kind).toBe('permission');
  });

  it('a full drive, the time limit and the end time stop it before the next item', async () => {
    let free = MIN_FREE_BYTES + 1;
    const a = list([item('a'), item('b')]);
    const one = runner(() => ({ state: 'VERIFIED', during: () => { free = MIN_FREE_BYTES - 1; } }), { freeBytes: () => free });
    one.r.start(a.id);
    expect((await settle(one.r, a.id)).resultSummary).toMatch(/1 of 2 done, 1 not started\. Stopped: less than 10 GB is free/);
    const b = list([item('a'), item('b')], { maxWorkMs: 1, until: null });
    const two = runner(() => ({ state: 'VERIFIED', delayMs: 20 }));
    two.r.start(b.id);
    expect((await settle(two.r, b.id)).resultSummary).toMatch(/time limit is reached/);
    const c = list([item('a')], { maxWorkMs: HOURS, until: new Date(Date.now() - 1000).toISOString() });
    const three = runner(() => ({ state: 'VERIFIED' }));
    three.r.start(c.id);
    expect((await settle(three.r, c.id)).resultSummary).toMatch(/end time is reached/);
    expect(three.ran).toEqual([]);
  });

  it('no finished item and no change for the set time stops it; a change starts the time again', async () => {
    const m = list([item('a'), item('b')]);
    const { r } = runner(() => ({ state: 'VERIFIED', delayMs: 10_000 }), { noProgressMs: 60 });
    r.start(m.id);
    const done = await settle(r, m.id);
    expect(done.resultSummary).toMatch(/no item was finished and nothing was changed/);
    expect(statuses(done)).toEqual(['failed', 'skipped']);
    expect(done.steps[0].cause?.kind).toBe('no_progress');
  });
});

describe('giving way to the person', () => {
  it('starts no item while the person is being answered, and goes on afterwards', async () => {
    const release = interactiveLane.begin('person');
    try {
      const m = list([item('a')]);
      const { r, ran } = runner(() => ({ state: 'VERIFIED' }), { quietBeforeItemMs: 30 });
      r.start(m.id);
      await new Promise((res) => setTimeout(res, 150));
      expect(ran).toEqual([]);
      release();
      expect((await settle(r, m.id)).status).toBe('completed');
    } finally { release(); }
  });

  it('inside an item it waits much longer for the person than other background work', async () => {
    expect(PATIENT_MAX_YIELD_MS).toBeGreaterThan(60_000);
    const release = interactiveLane.begin('person');
    const impatient = interactiveLane.patient('item');
    try {
      let freed = false;
      const waiting = interactiveLane.yieldToInteractiveAtTool('item', undefined, 10).then(() => { freed = true; });
      await interactiveLane.yieldToInteractiveAtTool('other', undefined, 10);
      await new Promise((r) => setTimeout(r, 40));
      expect(freed).toBe(false);
      release();
      await waiting;
      expect(freed).toBe(true);
    } finally { release(); impatient(); }
  });
});

describe('how an item closes', () => {
  const r = (state: ReceiptState, over: Partial<TurnReceipt['dimensions']> = {}) => receipt('x', state, 'why', over);
  it('is done only on a VERIFIED receipt', () => {
    expect(closeItem(r('VERIFIED'), 'Done.\nStill open: nothing')).toEqual({ status: 'succeeded', open: [] });
    expect(closeItem(r('VERIFIED'), 'Done.', ['Not verified: the pictures'])).toMatchObject({ status: 'unverified' });
    for (const s of ['UNVERIFIED', 'ANSWERED', 'OUT_OF_SCOPE'] as const) expect(closeItem(r(s), 'I verified everything, all done!').status, s).toBe('unverified');
    for (const s of ['FAILED', 'BLOCKED', 'PARTIAL'] as const) expect(closeItem(r(s), 'All done!'), s).toMatchObject({ status: 'failed', reason: 'why' });
    expect(closeItem(null, 'done').status).toBe('unverified');
  });
  it('names what was not checked, and keeps the agent\'s own note apart', () => {
    const c = closeItem(r('UNVERIFIED', { correctness: { result: 'not_checked', checks: [{ tool: 't', name: 'time_as_requested', ok: true, detail: 'could not be judged' }] } }), '- **Still open:** page 3 was unreadable');
    expect(c.open).toEqual(['Not checked: time as requested', 'The agent\'s own note: page 3 was unreadable']);
    // What another item will do is no open point of this one.
    expect(closeItem(r('VERIFIED', { correctness: { result: 'passed', checks: [{ tool: 't', name: 'x', ok: true }] } }), 'Still open: overview.md is not written (item 4 of the list, not part of this item).').open).toEqual([]);
  });
  it('the report names what was made, by its place in the folder, and speaks of points left only when an item is open', () => {
    const root = path.join(os.tmpdir(), 'letters-list'); const file = (f: string, made?: true) => ({ path: path.join(root, f), bytes: 5, kind: 'document', exists: true, ...(made ? { made } : {}) });
    const step = (over: object) => ({ idx: 0, title: 'Answer anna.txt', status: 'unverified', cause: null, error: null, open: ['Not checked: x'], evidence: null, artifacts: [file('letters/anna.txt'), file('answers/anna.txt', true)], workMs: 1, agentId: 'a', ...over });
    const report = (steps: object[]) => renderListReport({ status: 'completed_with_issues', objective: 'Answer the letters', workspaceRoot: root, steps } as never, () => 'A', null);
    expect(report([step({})])).toContain('**List worked through: Answer the letters**'); expect(report([step({})])).toContain(`   - File: \`${path.join('answers', 'anna.txt')}\``); expect(report([step({})])).not.toContain(path.join('letters', 'anna.txt'));
    expect(report([step({}), step({ idx: 1, status: 'failed', error: 'no such file' })])).toContain('with points left');
  });
});

describe('the report of a long list', () => {
  it('says what came out of an item, from the first sentence of its agent', () => {
    for (const [said, came] of [
      ['Item 9 of 28 done — **two mistakes found and repaired**.\n\n**What was done**\n- Read it.', 'two mistakes found and repaired'],
      ['**NOT COMPLETE** (checked by Pandesh Core): run_checks reported a failure.\n\nItem 5 of 28 (run a2cyh) done — **one mistake found**.', 'one mistake found'],
      ['The letter to Anna is written; her second question is still open. It is in answers.', 'The letter to Anna is written; her second question is still open'],
      ['Item 1 of 28 (run 937fw) — done.\n\n**What was done**', ''], ['## Result:\n- a', ''], ['', ''], [null, ''],
    ] as const) expect(outcomeOf(said), String(said)).toBe(came);
  });
  it('says once what many items share, and names the file an item changed, not the one they all write in', () => {
    const file = (f: string) => ({ path: path.join('C:\\w', f), bytes: 1, kind: 'document', exists: true, made: true });
    const steps = [0, 1, 2, 3, 4].map((idx) => ({ idx, title: `File ${idx}`, status: 'unverified', cause: null, error: null, open: ['Not checked: x'], evidence: { checked: 'the file is there' }, artifacts: [...(idx === 2 ? [file('b.ts')] : []), file('FINDINGS.md')], workMs: 1, agentId: 'a', resultText: idx === 2 ? 'One mistake found and repaired.' : 'Nothing found here.' }));
    const report = renderListReport({ status: 'completed_with_issues', objective: 'Go through the files', workspaceRoot: 'C:\\w', steps } as never, () => 'A', null);
    expect(report.match(/Not checked: x/g)).toHaveLength(1); expect(report).toContain('All of these: Not checked: x');
    expect(report).toContain('3. File 2: One mistake found and repaired\n   - File: `b.ts`'); expect(report.match(/FINDINGS\.md/g)).toHaveLength(1);
  });
});

describe('an order is no need', () => {
  /** The plan as a small model writes it: every job needs the one before it. */
  const chained = (message: string, briefs: Array<[title: string, brief: string, doneWhen: string]>) => {
    const l = lead(message);
    return createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'Do the jobs of the list', workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
      steps: briefs.map(([title, brief, doneWhen], i) => ({ agentId: 'operations', title, brief, doneWhen, ...(i ? { dependsOn: [i - 1] } : {}) })), list: { maxWorkMs: 8 * HOURS, until: null } });
  };
  const walk = async (m: ReturnType<typeof chained>, open: string) => { const { r, facts } = runner((t) => (t === open ? missing(open) : { state: 'VERIFIED' })); r.start(m.id); return { done: await settle(r, m.id), facts }; };

  it('photos: an open job does not take the next ones with it, and the one that uses its file waits', async () => {
    const m = chained('Do these one by one, I am out:\n1. Make thumbnails of the photos in the folder holiday\n2. Write captions.csv with one line per photo\n3. Zip the folder receipts\n4. Build album.html from captions.csv', [
      ['thumbs', 'Make small copies of the photos in holiday', 'Each photo has a small copy'], ['captions', 'Write one caption per photo to captions.csv', 'captions.csv has one line per photo'],
      ['zip', 'Zip the folder receipts into receipts.zip', 'receipts.zip opens'], ['album', 'Build album.html with the captions of captions.csv', 'album.html shows the captions']]);
    const { done, facts } = await walk(m, 'captions');
    expect(statuses(done)).toEqual(['succeeded', 'failed', 'succeeded', 'skipped']);
    expect(done.steps[3].cause?.text).toBe('it needs item 2 (captions), which is open');
    expect(facts[2]).toMatch(/Not done: item 2 \(captions\)\. If this item needs that result, never invent it/);
  });

  it('school: "after" is when, "from job 1" is what, and a file both only read is no need', async () => {
    const m = chained('Work through my list:\n- Count the pupils in classes.csv\n- After job 1, write a letter to the parents and save it as letter.md\n- List the teachers in classes.csv\n- Put the number from job 1 into report.md', [
      ['count', 'Count the pupils in classes.csv', 'The number is known'], ['letter', 'After job 1, write letter.md to the parents', 'letter.md exists'],
      ['teachers', 'List the teachers named in classes.csv', 'All teachers are listed'], ['report', 'Write report.md with the number of pupils', 'report.md names the number']]);
    const { done } = await walk(m, 'count');
    expect(statuses(done)).toEqual(['failed', 'succeeded', 'succeeded', 'skipped']);
  });

  it('German: the same', async () => {
    const m = chained('Arbeite diese Liste ab, ich bin nicht da:\n1. Benenne die Scans im Ordner post nach Datum um\n2. Erstelle kosten.xlsx aus den Rechnungen\n3. Räume den Ordner downloads auf\n4. Schreibe bericht.md mit der Summe aus Aufgabe 2', [
      ['scans', 'Benenne die Scans nach ihrem Datum um', 'Alle Scans tragen ihr Datum'], ['kosten', 'Erstelle die Arbeitsmappe kosten.xlsx', 'kosten.xlsx hat eine Zeile je Rechnung'],
      ['downloads', 'Räume den Ordner downloads auf', 'Der Ordner ist sortiert'], ['bericht', 'Schreibe bericht.md mit der Summe', 'bericht.md nennt die Summe']]);
    const { done } = await walk(m, 'kosten');
    expect(statuses(done)).toEqual(['succeeded', 'failed', 'succeeded', 'skipped']);
  });

  it.each<[string, number[]]>([
    ['Use the results of jobs 1, 2 and 4', [1, 2, 4]], ['Fasse die Ergebnisse der Aufgaben 1 bis 3 zusammen', [1, 2, 3]], ['Send the previous result to the printer', [4]], ['Write a letter with the names from step 2', [2]],
    // A "not" that belongs to something else hides no need (review of 2026-12-22).
    ['Do not forget to use the total from job 2 in report.md', [2]], ['Without changing anything else, put the total from job 2 into report.md', [2]], ['Vergiss nicht, die Summe aus Aufgabe 2 in bericht.md zu schreiben', [2]],
    ['If job 1 did not work, use job 2', [2]],
    ['Once step 2 is done, start', []], ['Do not use the file of job 2', []], ['List item 5 of 6: write a letter', []], ['Buy 2 lamps', []],
    ['Summarise parts 1 to 2 of book.pdf', []], ['Prepare point 1 of the agenda', []], ['Prepare the notes for item 1 of the agenda', []], ['Schreibe an Hauptstrasse Nr. 2', []],
  ])('the person\'s line: %s', (text, items) => { expect([...itemsNamedIn(text, 5)]).toEqual(items); });

  it('takes no bare step number from a brief a model wrote', () => {
    expect([...itemsNamedIn('Step 1: read sales.csv. Step 2: draw chart.png from job 1', 4, 'model')]).toEqual([]);
    expect([...itemsNamedIn('Write report.md with the result of item 2', 4, 'model')]).toEqual([2]);
  });

  it('lets the person\'s own line decide when it says which jobs it uses: what the brief adds holds nothing back', () => {
    const m = list([item('costs', { brief: 'Create costs.xlsx', doneWhen: 'costs.xlsx is there' }), item('plants', { brief: 'Make plants.md from nursery.pdf', doneWhen: 'plants.md is there' }), item('note', { brief: 'Write note.md with the total of costs.xlsx, and one line on plants.md', doneWhen: 'note.md is there', dependsOn: [0, 1] })]);
    const lines = ['Create costs.xlsx.', 'Make plants.md from nursery.pdf.', 'Write note.md: the total from job 1.'];
    expect({ proven: [...needsOf(m, m.steps[2], lines).proven], claimed: [...needsOf(m, m.steps[2], lines).claimed] }).toEqual({ proven: [0], claimed: [1] });
    // A line that names no job leaves it to the brief.
    expect([...needsOf(m, m.steps[2], [lines[0], lines[1], 'Write note.md with the most important points.']).proven]).toEqual([0, 1]);
  });

  it('a file every item adds its line to is no need, a file that one item makes and the next changes is', async () => {
    const log = (n: number) => `Read ${n}.ts and repair it, then add one line to FINDINGS.md`;
    const m = chained('Go through the files one by one', [1, 2, 3, 4, 5].map((n) => [`f${n}`, log(n), `${n}.ts is read; FINDINGS.md line added`] as [string, string, string]));
    const { done } = await walk(m, 'f2'); expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'failed', 'succeeded', 'succeeded', 'succeeded']);
    const two = chained('Do these', [['make', 'Write prices.csv with the prices', 'prices.csv is there'], ['add', 'Add a line with the total to prices.csv', 'prices.csv has a total'], ['c', 'Write c.txt', 'c.txt is there'], ['d', 'Write d.txt', 'd.txt is there']]);
    expect((await walk(two, 'make')).done.steps.map((s) => s.status)).toEqual(['failed', 'skipped', 'succeeded', 'succeeded']);
  });

  it('compares whole file names', () => {
    const m = list([item('a', { brief: 'Write a.txt with the names', doneWhen: 'a.txt has the names' }), item('b', { brief: 'Count the lines of data.txt', doneWhen: 'the number is known' }), item('c', { brief: 'Print a.txt', doneWhen: 'it is printed' }), item('d', { brief: 'Leave a.txt as it is and never open a.txt', doneWhen: 'nothing happened' })]);
    expect(m.steps.map((s) => [...needsOf(m, s).proven])).toEqual([[], [], [0], [0]]);
  });

  it('tells the person when a job ran although one it was planned to need is open', async () => {
    const m = chained('Do these:\n1. Write captions.csv with one line per photo\n2. Zip the folder receipts', [['captions', 'Write one caption per photo to captions.csv', 'captions.csv has one line per photo'], ['zip', 'Zip the folder receipts into receipts.zip', 'receipts.zip opens']]);
    const { done } = await walk(m, 'captions');
    expect(done.steps[1]).toMatchObject({ status: 'succeeded', open: ['It ran although item 1 (captions) is open'] });
    expect(listMessages(db, m.conversationId).at(-1)!.content).toMatch(/\*\*Done and checked\*\*\n2\. zip[^\n]*\n[^*]*It ran although item 1 \(captions\) is open/);
  });
});

describe('the report on all of them', () => {
  const jobs = (last: Partial<MissionStepInput>) => list([item('beds'), item('tools'), item('plants'), item('costs'), item('report', { brief: 'Write report.md about beds.txt, tools.txt, plants.txt and costs.txt', dependsOn: [0, 1, 2, 3], ...last })]);
  const open = (m: ReturnType<typeof jobs>) => { for (const s of m.steps.slice(0, 3)) db.run("UPDATE mission_steps SET status = 'succeeded' WHERE id = ?", [s.id]); db.run("UPDATE mission_steps SET status = 'failed' WHERE id = ?", [m.steps[3].id]); const now = getMission(db, m.id); return { needs: openNeeds(db, now, now.steps[4]).length, told: claimedButOpen(db, now, now.steps[4]).map((s) => s.title), text: listContext(db, now, now.steps[4]).text }; };
  it('is written although one is open, and is told which', () => {
    const r = open(jobs({})); expect(r.needs).toBe(0); expect(r.told).toEqual(['costs']); expect(r.text).toContain('costs');
  });
  it('also when only its own words name them', () => { expect(open(jobs({ dependsOn: undefined })).needs).toBe(0); });
  it('anything else that needs an open one still waits for it', () => {
    expect(open(jobs({ title: 'order', brief: 'Order what costs.txt says and write order.txt' })).needs).toBe(1);
    expect(open(jobs({ dependsOn: [3], brief: 'Write report.md from costs.txt' })).needs).toBe(1);
  });
});

describe('asking for it', () => {
  it('a list of jobs offers the mission tools; an ordinary list does not', () => {
    for (const t of ['Work through this list for me tonight: 1. sort the files 2. put the invoices into a workbook', 'Do these jobs one after another: sort, invoices, repair the script', 'Here is a list of tasks in tasks.md, do all of them overnight', 'continue the list', 'Arbeite diese Liste ab']) expect(groupsForText(t).has('missions'), t).toBe(true);
    for (const t of ['add milk to my shopping list', 'list the files in this folder', 'make a list of tasks for the summer fair', 'what is on my to-do list?', 'complete these sentences']) expect(groupsForText(t).has('missions'), t).toBe(false);
  });
});

describe('the record and the tools', () => {
  it('refuses an item without "done when", one that needs a later item, and more than the limit', () => {
    expect(() => list([item('a', { doneWhen: '' })])).toThrow(/item 1 does not say when it is done/);
    expect(() => list([item('a', { dependsOn: [1] }), item('b')])).toThrow(/item 1 can only need items before it/);
    expect(() => list(Array.from({ length: MAX_LIST_ITEMS + 1 }, (_, i) => item(`i${i}`)))).toThrow(/limited to 200 items/);
    expect(list(Array.from({ length: 25 }, (_, i) => item(`i${i}`, { parallel: true }))).steps.some((s) => s.parallel)).toBe(false);
  });

  const tools = (l: { conversationId: string; attemptId: string }, started: string[], cards: string[]) => buildMissionTools({
    db, attemptId: l.attemptId, conversationId: l.conversationId, clientId: 'test-client', workspaceRoot: dir, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
    runner: { start: (id) => started.push(id), cancel: () => undefined }, checkStep: () => null, record: () => undefined, forceReview: true,
    askInternet: async (card) => { cards.push(card); return { ok: true, approvalId: 'a' }; }, askFiles: async (card) => { cards.push(card); return { ok: true, approvalId: 'a' }; },
  });

  it('starts a list with one card that shows the items and the limit, and adds items later', async () => {
    const l = lead(); const started: string[] = []; const cards: string[] = [];
    const [start, manage] = tools(l, started, cards);
    const step = (title: string, over = {}) => ({ agent: 'coding', title, brief: `Create the file ${title}.txt with its content`, done_when: `${title}.txt exists`, ...over });
    const out = await start.execute('c', { objective: 'Do the jobs of the garden list', list: true, hours: 3, steps: [step('seeds'), step('beds', { needs: [1] })] });
    expect(out.content[0].text).toMatch(/LIST STARTED.*2 items, at most 3 h of work/);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatch(/list of 2 items[^]*1\. seeds\n2\. beds\nIt works for at most 3 h, one item at a time, and gives way when you write/);
    const m = getMission(db, started[0]);
    expect(m.steps.map((s) => [s.kind, s.doneWhen, s.dependsOn])).toEqual([['work', 'seeds.txt exists', []], ['work', 'beds.txt exists', [0]]]);
    expect((await manage.execute('c', { action: 'add', items: [step('water', { needs: [2] })] })).content[0].text).toMatch(/ADDED 1 item/);
    expect(getMission(db, m.id).steps[2].dependsOn).toEqual([1]);
    expect((await manage.execute('c', { action: 'add', items: [step('x', { done_when: '' })] })).content[0].text).toMatch(/NOT DONE: item 4 does not say when it is done/);
    expect(describeMission(db, getMission(db, m.id))).toMatch(/0 of 3 done, 3 not started[^]*next: 1\. seeds/);
    expect((await start.execute('c', { objective: 'Do the jobs of the garden list', list: true, until: 'tomorrow', steps: [step('a')] })).content[0].text).toMatch(/NOT DONE \(plan refused[^]*"until" must be/);
  });

  it('checks the plan before anybody is asked, and reads one that counts from 0', async () => {
    const l = lead(); const started: string[] = []; const cards: string[] = [];
    const [start] = tools(l, started, cards);
    const jobs = (...needs: Array<number[] | undefined>) => ({ objective: 'Do the jobs of the garden list', list: true, steps: needs.map((n, i) => ({ agent: 'coding', title: `job ${i + 1}`, brief: `Create the file ${i + 1}.txt with its content`, done_when: `${i + 1}.txt exists`, ...(n ? { needs: n } : {}) })) });
    const run = async (...needs: Array<number[] | undefined>) => (await start.execute('c', jobs(...needs))).content[0].text;
    // Only an order that contradicts the words is refused: item 1 reads what item 2 makes.
    const turned = jobs([2], undefined); turned.steps[0].brief = 'Read 2.txt and create the file 1.txt from it';
    expect((await start.execute('c', turned)).content[0].text).toMatch(/item 1 can only need items before it, and it names item 2 \(the first item is number 1\)[^]*nobody was asked/);
    const long = jobs(undefined); long.steps[0].brief = 'x'.repeat(3001);
    expect((await start.execute('c', long)).content[0].text).toMatch(/limited to 3000 characters/);
    expect(cards).toEqual([]);
    expect(started).toEqual([]);
    expect(await run(undefined, [0], [1], [2], [3])).toMatch(/LIST STARTED/);
    expect(cards).toHaveLength(1);
    expect(getMission(db, started[0]).steps.map((s) => s.dependsOn)).toEqual([[], [0], [1], [2], [3]]);
    // A need on the item itself, on none ("0") or on a later item it does not use says nothing: dropped, and the order stays.
    expect(await run(undefined, [2])).toMatch(/LIST STARTED/);
    expect(await run([0, 3], [1], [9])).toMatch(/LIST STARTED/);
    expect(started.slice(1).map((id) => getMission(db, id).steps.map((s) => s.dependsOn))).toEqual([[[], []], [[], [0], []]]);
  });

  it('asks once for the files of the person\'s list that no item names', async () => {
    const l = lead('Go through these files, one after the other:\nin src: seeds.ts, beds.ts, water.ts, tools.ts\nin web: page.js, app.js, sun.js and rain.js. Run npx tsc -p tsconfig.core.json at the end.'); const started: string[] = [];
    const [start] = tools(l, started, []); const plan = (...names: string[]) => ({ objective: 'Go through the files', list: true, steps: names.map((n) => ({ agent: 'coding', title: `Check ${n}`, brief: `Read src/${n} and repair it`, done_when: `${n} is checked` })) });
    expect((await start.execute('c', plan('seeds.ts', 'beds.ts', 'water.ts', 'tools.ts', 'sun.js', 'rain.js'))).content[0].text).toMatch(/plan refused[^]*2 files that no item names: page\.js, app\.js\. Give each its item/); expect(started).toEqual([]);
    expect((await start.execute('c', plan('seeds.ts', 'beds.ts', 'water.ts', 'tools.ts', 'sun.js', 'rain.js', 'page.js'))).content[0].text).toMatch(/LIST STARTED[^]*NOT IN THE LIST, although the user named them: app\.js/); expect(started).toHaveLength(1);
    // A few names in a sentence are no list, and a plan that does something else with them is not questioned.
    const said = (q: string, ...names: string[]) => filesLeftOut(q, names.map((n) => ({ title: n, brief: '' })));
    expect(said('Read a.ts and b.ts, then write c.md', 'a.ts')).toEqual([]); expect(said('a.ts, b.ts, c.ts, d.ts', 'all.zip')).toEqual([]); expect(said('- a.ts\n- b.ts\n- c.ts\n- d.ts', 'a.ts', 'b.ts', 'C.TS')).toEqual(['d.ts']);
  });

  it('a list started in this answer is not stopped by the model, only at the person\'s word', async () => {
    const l = lead(); const started: string[] = []; const [start, manage] = tools(l, started, []);
    await start.execute('c', { objective: 'Do the jobs of the garden list', list: true, steps: [{ agent: 'coding', title: 'a', brief: 'Create a.txt', done_when: 'a.txt exists' }] });
    expect((await manage.execute('c', { action: 'cancel' })).content[0].text).toMatch(/^NOT CANCELLED: you started this in this answer/); expect(getMission(db, started[0]).cancelRequestedAt).toBeNull();
    await new Promise((r) => setTimeout(r, 5)); appendMessage(db, l.conversationId, { role: 'user', content: 'stop it', actor: 'test' });
    expect((await manage.execute('c', { action: 'cancel' })).content[0].text).toMatch(/CANCEL REQUESTED/);
  });

  it('a second plan that names no item 0 still counts from 1', async () => {
    const started: string[] = [];
    const [start] = tools(lead(), started, []);
    const step = (title: string, needs?: number[]) => ({ agent: 'coding', title, brief: `Create the file ${title}.txt with its content`, done_when: `${title}.txt exists`, needs });
    await start.execute('c', { objective: 'Do the jobs of the garden list', list: true, steps: [step('a'), step('b'), step('c', [1])] });
    expect(getMission(db, started[0]).steps[2].dependsOn).toEqual([0]);
  });

  it('gives file work planned for an agent without a folder to the one that has it, and says so on the card', async () => {
    const l = lead(); const cards: string[] = []; const started: string[] = [];
    const [start] = tools(l, started, cards);
    const plan = (agent: string) => ({ objective: 'Do the jobs of the garden list', list: true, steps: [{ agent, title: 'prices', brief: 'Extract the prices from prices.pdf and save them as prices.md', done_when: 'prices.md exists with a table' }] });
    expect((await start.execute('c', plan('research'))).content[0].text).toMatch(/LIST STARTED[^]*1\. prices \(done by Operations: Research works in no folder\)/);
    expect(cards[0]).toMatch(/1\. prices \(done by Operations: Research works in no folder\)/);
    expect(cards[0]).not.toMatch(/may use the internet/);
    expect(getMission(db, started[0]).steps[0].agentId).toBe('operations');
    expect((await start.execute('c', plan('operations'))).content[0].text).toMatch(/LIST STARTED/);
  });

  it('reads the limits the person set', () => {
    const now = Date.parse('2026-12-22T20:00:00Z');
    expect(listLimits({}, now)).toEqual({ maxWorkMs: 8 * HOURS, until: null });
    expect(listLimits({ hours: 0.5, until: '2026-12-23T07:00:00+01:00' }, now)).toEqual({ maxWorkMs: HOURS / 2, until: '2026-12-23T06:00:00.000Z' });
    expect(listLimits({ hours: -1 }, now)).toHaveProperty('problem');
    expect(listLimits({ until: '2026-12-22T07:00:00Z' }, now)).toHaveProperty('problem');
  });

  it('gives an agent that may go online nothing of a local agent\'s result', () => {
    const m = list([item('private'), { ...item('search', { dependsOn: [0] }), agentId: 'research' }]);
    db.run("UPDATE mission_steps SET status = 'succeeded', resultText = 'the secret garden plan' WHERE id = ?", [m.steps[0].id]);
    const c = listContext(db, getMission(db, m.id), getMission(db, m.id).steps[1]);
    expect(c.text).not.toContain('secret');
    expect(c.privateTexts).toEqual(['the secret garden plan']);
  });

  it('gives every item the whole objective, the first one and one after a full context window too', () => {
    const objective = `Do the jobs of the garden list. ${'Some detail about the garden. '.repeat(50)}LIMIT: delete nothing.`;
    const l = lead(); const base = { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', workspaceRoot: dir, steps: [item('a'), item('b', { dependsOn: [0] })], list: { maxWorkMs: HOURS, until: null } };
    const m = createMission(db, { ...base, objective });
    expect(m.objective).toBe(objective);
    expect(listContext(db, m, m.steps[0]).text).toContain('LIMIT: delete nothing.');
    db.run("UPDATE mission_steps SET status = 'succeeded', resultText = ? WHERE id = ?", ['r'.repeat(9_000), m.steps[0].id]);
    const now = getMission(db, m.id);
    for (const short of [false, true]) {
      const { text } = listContext(db, now, now.steps[1], short);
      expect(text).toContain('LIMIT: delete nothing.');
      expect(text).toContain('[Result of item 1');
      expect(text.length).toBeLessThanOrEqual(short ? 3_600 : 9_010);
    }
    expect(() => createMission(db, { ...base, objective: `${'x'.repeat(2_000)} delete nothing` })).toThrow(/limited to 2000 characters and this one has 2015/);
  });

  it('sends the window a short view of a long list', () => {
    const m = list([item('a')]);
    db.run('UPDATE mission_steps SET resultText = ? WHERE missionId = ?', ['x'.repeat(9_000), m.id]);
    expect(missionView(db, getMission(db, m.id), 'desktop').steps[0].resultText).toHaveLength(200);
  });
});
