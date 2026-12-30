/**
 * Long work, part 2: a list that pauses, asks for its file permission again, parks an item nobody answers, and goes on after a
 * restart. The real runner, database and approval records, with a stand-in executor. No model runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { newId, nowIso } from '../domain/ids';
import { createApproval, getApproval, listPendingApprovals, resolveApproval, expireApproval } from '../domain/approvals';
import { listCapabilityActions } from '../domain/capabilityDispatch';
import { missionFileGrantFor, missionGrantFolder } from '../domain/permissionModes';
import { addListItems, canContinueMission, createMission, getMission, interruptRunningMissionsOnBoot, missionsToResumeOnBoot, renewFileGrant, reopenMission, requestMissionCancel, requestMissionPause, RENEW_FILES_TOOL, REPEAT_ITEM_TOOL, type MissionStepInput } from '../domain/missions';
import { askToRenewFiles } from '../domain/missionRenewal';
import { MIN_FREE_BYTES, seeFiles, cardWaitMs, PARK_AFTER_MS } from '../runtime/missionList';
import { recordJournalEntry } from '../domain/toolJournal';
import { interactiveLane } from '../runtime/interactiveLane';
import { MissionRunner } from '../runtime/missionRunner';
import { findPriorTwin } from '../runtime/replayGuard';
import { buildMissionTools } from '../runtime/missionTools';
import { missionView } from '../api/missionRoutes';
import { saveTurnReceipt, type ReceiptState, type TurnReceipt } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase; let n = 0;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lists-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function lead() {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, { clientId: 'test-client', currentMessage: 'Work through this list', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b' });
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

interface Outcome { state?: ReceiptState; reason?: string; answer?: string; tools?: Array<{ name: string; status?: string; at?: string; args?: Record<string, unknown> }>; status?: 'completed' | 'failed'; failureReason?: string; delayMs?: number; during?: () => void; made?: string[] }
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
      for (const t of out.tools ?? [{ name: 'write_file' }]) db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, t.name, JSON.stringify(t.args ?? { filePath: `${row.title}.txt` }), t.status ?? 'succeeded', nowIso(), t.at ?? nowIso(), JSON.stringify({ output: (t as { said?: string }).said ?? '' })]);
      const status = cancelled.has(attemptId) ? 'cancelled' : out.status ?? 'completed';
      if (status === 'completed') { appendMessage(db, row.conversationId, { role: 'assistant', content: out.answer ?? `Wrote ${row.title}.txt.`, actor: 'test' }); if (out.state) saveTurnReceipt(db, { ...receipt(attemptId, out.state, out.reason), evidence: { ...receipt(attemptId, out.state, out.reason).evidence, filesCreated: out.made ?? [] } }, null); }
      db.run('UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?', [status, out.failureReason ?? null, attemptId]);
    },
    cancel(id: string) { cancelled.add(id); },
  };
  const r = new MissionRunner({ db, executor, pollMs: 5, recoveryWaitMs: 1, quietBeforeItemMs: 0, freeBytes: () => MIN_FREE_BYTES * 5, setHandoffFacts: (_id, f) => { if (f) facts.push(f.text); }, knownToolNames: () => ['write_file', 'read_file'], ...extra });
  return { r, ran, briefs, facts };
}
async function settle(r: MissionRunner, id: string) {
  for (let i = 0; i < 1500 && (r.isRunning(id) || getMission(db, id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
  return getMission(db, id);
}
const missing = (name: string): Outcome => ({ state: 'BLOCKED', reason: `${name} could not be found, so the requested work was not done`, tools: [{ name: 'read_file', status: 'failed' }], answer: `${name} is not there.` });
const statuses = (m: ReturnType<typeof getMission>) => m.steps.map((s) => s.status);


const HOUR = 3_600_000;
const wait = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };
/** The person answers a card in the app (host-verified), or something else tries to. */
function answer(approvalId: string, resolution: 'approved' | 'rejected' = 'approved', hostVerified = true) {
  const a = getApproval(db, approvalId);
  return resolveApproval(db, approvalId, { resolution, attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, actor: 'host:test', hostVerified });
}
/** A list whose file permission a person gave, with this much time left on it. */
function granted(items: MissionStepInput[], leftMs: number) {
  const m = list(items);
  const card = createApproval(db, { attemptId: m.parentAttemptId, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' });
  answer(card.id);
  db.run('UPDATE missions SET fileGrantApprovalId = ?, fileGrantFolder = ?, fileGrantExpiresAt = ? WHERE id = ?', [card.id, missionGrantFolder(dir), new Date(Date.now() + leftMs).toISOString(), m.id]);
  db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [m.parentAttemptId]);
  return getMission(db, m.id);
}
const renewalCard = () => listPendingApprovals(db).find((a) => (a.summary as Record<string, unknown>).toolName === RENEW_FILES_TOOL);
const done = (): Outcome => ({ state: 'VERIFIED' });
/** An item that asks something and waits until its attempt is stopped. */
const asks = (): Outcome => ({ state: 'BLOCKED', reason: 'no answer', delayMs: 4_000 });
function cardOn(title: string, m: { id: string }) {
  const step = getMission(db, m.id).steps.find((s) => s.title === title)!;
  createApproval(db, { attemptId: step.childAttemptId!, kind: 'mutation', summary: { toolName: 'run_checks', cardText: 'Run the installer?' }, actor: 'test' });
}

describe('pause after this item', () => {
  it('finishes the item it is on, keeps the rest and its permission, and goes on from there without asking', async () => {
    const m = granted([item('a'), item('bad'), item('b'), item('c')], 20 * HOUR);
    const { r } = runner((t) => (t === 'bad' ? missing('x.csv') : { state: 'VERIFIED', during: () => { if (t === 'b') requestMissionPause(db, m.id); } }));
    r.start(m.id);
    const p = await settle(r, m.id);
    expect(p.status).toBe('paused');
    expect(statuses(p)).toEqual(['succeeded', 'failed', 'succeeded', 'pending']);
    expect(p.fileGrantRevokedAt).toBeNull();
    expect(p.completedAt).toBeNull();
    expect(listMessages(db, m.conversationId).at(-1)!.content).toMatch(/List paused[\s\S]*Paused: you asked for it/);
    // While paused the permission covers nothing.
    expect(missionFileGrantFor(db, [p.steps[2].childAttemptId])).toBeNull();
    addListItems(db, m.id, [item('d')]);
    reopenMission(db, m.id);
    const again = runner(done);
    again.r.start(m.id);
    const end = await settle(again.r, m.id);
    expect(again.ran).toEqual(['c', 'd', 'bad']); // the open item waits until the list has come to its end, and gets its one more try there
    expect(end.status).toBe('completed');
    expect(renewalCard()).toBeUndefined();
  });

  it('is only for a running list, and a paused one can be stopped for good', async () => {
    const m = granted([item('a'), item('b')], 20 * HOUR);
    const { r } = runner(() => ({ state: 'VERIFIED', during: () => requestMissionPause(db, m.id) }));
    r.start(m.id);
    await settle(r, m.id);
    expect(() => requestMissionPause(db, m.id)).toThrow(/nothing to pause/);
    const stopped = requestMissionCancel(db, m.id);
    expect(stopped.status).toBe('cancelled');
    expect(stopped.fileGrantRevokedAt).not.toBeNull();
    const l = lead();
    const plain = createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'One ordinary mission', steps: [item('x')] });
    expect(() => requestMissionPause(db, plain.id)).toThrow(/only a list/);
  });

  it('the tool pauses the list of this chat', async () => {
    const m = granted([item('a'), item('b')], 20 * HOUR);
    const tools = buildMissionTools({ db, attemptId: m.parentAttemptId, conversationId: m.conversationId, clientId: 'test-client', workspaceRoot: dir, defaults: {}, runner: { start: () => undefined, cancel: () => undefined }, checkStep: () => null, askInternet: async () => ({ ok: true, approvalId: null }), record: () => undefined });
    const out = await tools.find((t) => t.name === 'mission_manage')!.execute('1', { action: 'pause' });
    expect(out.content[0].text).toMatch(/^PAUSE REQUESTED/);
    expect(getMission(db, m.id).list?.pauseRequested).toBe(true);
  });

  it('a restart does not forget that it was asked for', () => {
    const m = granted([item('a'), item('b')], 20 * HOUR);
    requestMissionPause(db, m.id);
    interruptRunningMissionsOnBoot(db);
    expect(reopenMission(db, m.id, { automatic: true }).list?.pauseRequested).toBe(true);
  });
});

describe('a restart in the middle', () => {
  it('goes on by itself with the item that was cut off; an item that is open for its own reason is not tried again first', async () => {
    const m = granted([item('a'), item('bad'), item('cut'), item('d')], 20 * HOUR);
    const first = runner((t) => (t === 'bad' ? missing('x.csv') : { state: 'VERIFIED', delayMs: t === 'cut' ? 5_000 : 0 }));
    first.r.start(m.id);
    await wait(() => getMission(db, m.id).steps[2].status === 'running');
    first.r.beginShutdown();
    first.r.cancel(m.id);
    await wait(() => !first.r.isRunning(m.id));
    interruptRunningMissionsOnBoot(db);
    expect(missionsToResumeOnBoot(db)).toEqual([m.id]);
    reopenMission(db, m.id, { automatic: true });
    const again = runner(done);
    again.r.start(m.id);
    const end = await settle(again.r, m.id);
    expect(again.ran).toEqual(['cut', 'd', 'bad']); // it comes last, once
    expect(statuses(end)).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded']);
  });

  it('retires the open question for more time, so no dead card stays behind', () => {
    const m = granted([item('a')], HOUR);
    const id = askToRenewFiles(db, m, 'Another day?');
    interruptRunningMissionsOnBoot(db);
    expect(getApproval(db, id).status).toBe('expired');
    expect(renewFileGrant(db, m.id, id)).toBe(false);
  });
});

describe('the file permission before it ends', () => {
  it('is asked for once while the list works on, and a yes gives it another day', async () => {
    const m = granted([item('a'), item('b'), item('c')], 1.5 * HOUR);
    const { r, ran } = runner((t) => ({ state: 'VERIFIED', during: () => {
      if (t === 'a') {
        const card = renewalCard()!;
        // It shows in the chat the list came from, and on the list's own card.
        expect(listCapabilityActions(db, { correlationId: m.conversationId, clientId: 'test-client' }).actions.map((x) => x.approvalId)).toContain(card.id);
        expect(missionView(db, getMission(db, m.id), 'test-client').pendingApprovals.map((x) => x.approvalId)).toEqual([card.id]);
        answer(card.id);
      }
    } }));
    r.start(m.id);
    const end = await settle(r, m.id);
    expect(ran).toEqual(['a', 'b', 'c']);
    expect(end.status).toBe('completed');
    expect(end.fileGrantApprovalId).not.toBe(m.fileGrantApprovalId);
    expect(Date.parse(end.fileGrantExpiresAt!)).toBeGreaterThan(Date.now() + 23 * HOUR);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE json_extract(summary, '$.toolName') = ?", [RENEW_FILES_TOOL])!.n).toBe(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM attempts a JOIN requests q ON q.id = a.requestId WHERE q.routeReason = 'm38_capability_dispatch' AND a.status = 'running'")!.n).toBe(0);
  });

  it('without an answer the list pauses before an item it would not cover, extends nothing and leaves no card', async () => {
    const m = granted([item('a'), item('b')], 0.5 * HOUR);
    const { r, ran } = runner(done, { renewAnswerMs: 40 });
    r.start(m.id);
    const p = await settle(r, m.id);
    expect(p.status).toBe('paused');
    expect(ran).toEqual([]);
    expect(p.fileGrantExpiresAt).toBe(m.fileGrantExpiresAt);
    expect(p.resultSummary).toMatch(/nobody answered/);
    expect(renewalCard()).toBeUndefined();
  });

  it('a no lets it work on while the permission lasts, then it pauses', async () => {
    const m = granted([item('a'), item('b')], 1.5 * HOUR);
    const { r, ran } = runner((t) => ({ state: 'VERIFIED', during: () => { if (t === 'a') { answer(renewalCard()!.id, 'rejected'); db.run('UPDATE missions SET fileGrantExpiresAt = ? WHERE id = ?', [new Date(Date.now() + 0.5 * HOUR).toISOString(), m.id]); } } }));
    r.start(m.id);
    const p = await settle(r, m.id);
    expect(ran).toEqual(['a']);
    expect(p.status).toBe('paused');
    expect(p.resultSummary).toMatch(/was not extended/);
  });

  it('only the person\'s own yes for this list and folder counts', () => {
    const m = granted([item('a')], HOUR);
    const other = granted([item('z')], HOUR);
    const card = askToRenewFiles(db, m, 'Another day?');
    expect(() => answer(card, 'approved', false)).toThrow(/person/);
    expect(renewFileGrant(db, m.id, card)).toBe(false); // not answered
    answer(card);
    expect(renewFileGrant(db, other.id, card)).toBe(false);
    expect(renewFileGrant(db, m.id, m.fileGrantApprovalId!)).toBe(false); // the first card is not a renewal
    db.run("UPDATE missions SET fileGrantFolder = 'C:\\Elsewhere' WHERE id = ?", [m.id]);
    expect(renewFileGrant(db, m.id, card)).toBe(false);
  });

  it('a list that never had one is not asked', async () => {
    const m = list([item('a')]);
    const { r } = runner(done);
    r.start(m.id);
    expect((await settle(r, m.id)).status).toBe('completed');
    expect(renewalCard()).toBeUndefined();
  });

  it('a list that had stopped asks once when it is continued, not once per file', async () => {
    const m = granted([item('a'), item('b')], 20 * HOUR);
    db.run("UPDATE missions SET status = 'failed', fileGrantRevokedAt = ? WHERE id = ?", [nowIso(), m.id]);
    reopenMission(db, m.id);
    const { r, ran } = runner(done);
    r.start(m.id);
    await wait(() => renewalCard() !== undefined);
    expect(ran).toEqual([]);
    answer(renewalCard()!.id);
    const end = await settle(r, m.id);
    expect(end.status).toBe('completed');
    expect(ran).toEqual(['a', 'b']);
  });
});

describe('a card nobody answers', () => {
  it('parks its item, the next one starts, and it is tried once more at the end when the person was here again', async () => {
    const m = granted([item('ask'), item('b'), item('c', { dependsOn: [0], brief: 'Create the file c.txt from the result of item 1' })], 20 * HOUR);
    let tries = 0;
    const { r, ran } = runner((t) => {
      if (t === 'ask' && (tries += 1) === 1) return { ...asks(), during: () => cardOn('ask', m) };
      return { state: 'VERIFIED', during: () => { if (t === 'b') setTimeout(() => appendMessage(db, m.conversationId, { role: 'user', content: 'I am back', actor: 'test' }), 5); }, delayMs: 30 };
    }, { parkAfterMs: 50 });
    r.start(m.id);
    const end = await settle(r, m.id);
    expect(ran).toEqual(['ask', 'b', 'ask', 'c']);
    expect(end.status).toBe('completed');
  });

  it('is not tried again while nobody has been here, and says what it waited for', async () => {
    const m = granted([item('ask'), item('b')], 20 * HOUR);
    const { r, ran } = runner((t) => (t === 'ask' ? { ...asks(), during: () => cardOn('ask', m) } : { state: 'VERIFIED' }), { parkAfterMs: 50 });
    r.start(m.id);
    const end = await settle(r, m.id);
    expect(ran).toEqual(['ask', 'b']);
    expect(end.steps[0].cause).toEqual({ kind: 'permission', text: 'nobody answered its question: Run the installer?', parked: true });
    expect(listPendingApprovals(db)).toEqual([]);
  });

  it('a card that ended without an answer leaves only its step out: the item does the rest, says what it asked, and is tried once more later', async () => {
    const m = granted([item('ask'), item('b')], 20 * HOUR);
    const { r, ran } = runner((t) => (t === 'ask' ? { state: 'PARTIAL', reason: 'run_checks did not happen', answer: 'The table is written.\nStill open: the old note is still there.', during: () => {
      cardOn('ask', m); expireApproval(db, listPendingApprovals(db)[0].id, { actor: 'test', reason: 'no answer' });
    } } : { state: 'VERIFIED' }));
    r.start(m.id); const end = await settle(r, m.id);
    expect(ran).toEqual(['ask', 'b']); expect(end.steps[0].resultText).toContain('The table is written.');
    expect(end.steps[0].cause).toEqual({ kind: 'permission', text: 'nobody answered its question: Run the installer?', parked: true, restDone: true });
    // Shorter than the parking of an item, and a minute once it is known that nobody is there. Outside of a list nothing changes.
    expect(cardWaitMs(15 * 60_000, true, false)).toBeLessThan(PARK_AFTER_MS); expect(cardWaitMs(15 * 60_000, true, true)).toBe(60_000); expect(cardWaitMs(15 * 60_000, false, true)).toBe(15 * 60_000);
  });

  it('three in a row that did their rest do not pause the list', async () => {
    const m = granted(['a', 'b', 'c', 'd'].map((t) => item(t)), 20 * HOUR);
    const { r, ran } = runner((t) => ({ state: 'PARTIAL', reason: 'run_checks did not happen', during: () => { cardOn(t, m); expireApproval(db, listPendingApprovals(db)[0].id, { actor: 'test', reason: 'no answer' }); } }));
    r.start(m.id); const end = await settle(r, m.id);
    expect(ran).toEqual(['a', 'b', 'c', 'd']); expect(end.status).toBe('completed_with_issues');
  });

  it('three in a row pause the list; continuing tries those again', async () => {
    const m = granted(['a', 'b', 'c', 'd'].map((t) => item(t)), 20 * HOUR);
    const { r } = runner((t) => ({ ...asks(), during: () => cardOn(t, m) }), { parkAfterMs: 30 });
    r.start(m.id);
    const p = await settle(r, m.id);
    expect(p.status).toBe('paused');
    expect(statuses(p)).toEqual(['failed', 'failed', 'failed', 'pending']);
    reopenMission(db, m.id);
    const again = runner(done);
    again.r.start(m.id);
    expect((await settle(again.r, m.id)).status).toBe('completed');
    expect(again.ran).toEqual(['a', 'b', 'c', 'd']);
  });
});

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

describe('what stops a list at once', () => {
  const out = (name: string) => path.join(dir, name);
  const makes = (name: string, over: Partial<Outcome> = {}): Outcome => ({ state: 'VERIFIED', made: [out(name)], during: () => fs.writeFileSync(out(name), `${name} by the list`), ...over });

  it.each([
    ['a send that timed out', { name: 'gmail_send_draft', status: 'failed', said: 'Request timed out' }, 'gmail send draft'],
    ['a command that was cut off', { name: 'run_command', status: 'outcome_unknown', said: '' }, 'run command'],
    ['a click without an end', { name: 'operate_act', status: 'cancelled', said: '' }, 'operate act'],
  ])('%s: no next item, also when the item itself was done', async (_n, t, words) => {
    for (const state of ['VERIFIED', 'BLOCKED'] as ReceiptState[]) {
      const m = granted([item('a'), item('b')], 20 * HOUR);
      const { r, ran } = runner(() => ({ state, reason: 'x', tools: [{ name: t.name, status: t.status, said: t.said } as never] }));
      r.start(m.id);
      const p = await settle(r, m.id);
      expect(ran).toEqual(['a']);
      expect(p.status).toBe('paused');
      expect(p.resultSummary).toContain(`it is not known whether this happened in item 1: ${words}`);
      requestMissionCancel(db, m.id);
    }
  });

  it('a call that never ran because nobody answered its card is no unknown outcome', async () => {
    const m = granted([item('ask'), item('b')], 20 * HOUR);
    const { r, ran } = runner((t) => (t === 'ask' ? { ...asks(), during: () => {
      const step = getMission(db, m.id).steps[0];
      db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, evidence) VALUES (?, ?, 'run_checks', ?, 'cancelled', ?, '{}')", [newId('tinv'), step.childAttemptId, '{"command":"setup.exe"}', nowIso()]);
      cardOn('ask', m);
    } } : { state: 'VERIFIED' }), { parkAfterMs: 50 });
    r.start(m.id); await settle(r, m.id);
    expect(ran).toEqual(['ask', 'b']);
  });

  it('nor is one whose first card Core approved itself and whose second nobody answered; a command that did start stays unknown', async () => {
    for (const [statuses, goesOn] of [[['approved', 'pending'], true], [['approved'], false], [['approved', 'other'], false]] as Array<[string[], boolean]>) {
      const m = granted([item('ask'), item('b')], 20 * HOUR); const command = 'del note.txt';
      const { r, ran } = runner((t) => (t === 'ask' ? { ...asks(), during: () => {
        const step = getMission(db, m.id).steps[0];
        db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, evidence) VALUES (?, ?, 'run_checks', ?, 'cancelled', ?, '{}')", [newId('tinv'), step.childAttemptId, JSON.stringify({ command }), nowIso()]);
        for (const s of statuses) { const a = createApproval(db, { attemptId: step.childAttemptId!, kind: 'mutation', summary: { toolName: 'run_checks', command: s === 'other' ? 'del other.txt' : command, cardText: 'Delete?' }, actor: 'test' }); if (s === 'approved') db.run("UPDATE approvals SET status = 'approved' WHERE id = ?", [a.id]); }
        if (!statuses.includes('pending') && !statuses.includes('other')) cardOn('ask', m);
      } } : { state: 'VERIFIED' }), { parkAfterMs: 50 });
      r.start(m.id); await settle(r, m.id);
      expect(ran, statuses.join()).toEqual(goesOn ? ['ask', 'b'] : ['ask']); requestMissionCancel(db, m.id);
    }
  });

  it('a file somebody changed or removed between two items; one that was only touched, or moved by a later item, is fine', async () => {
    for (const [act, stops] of [
      [() => fs.writeFileSync(out('a.txt'), 'my own words'), true], [() => fs.rmSync(out('a.txt')), true], [() => fs.utimesSync(out('a.txt'), new Date(), new Date(Date.now() + 9_000)), false],
    ] as Array<[() => void, boolean]>) {
      const m = granted([item('a'), item('b'), item('c')], 20 * HOUR);
      let acted = false;
      // The person writes in the chat after item a and changes the file; the list gives way and looks again before it goes on.
      const freeBytes = () => {
        const [a, b] = getMission(db, m.id).steps;
        if (!acted && a.status === 'succeeded' && b.status === 'pending') { acted = true; act(); const leave = interactiveLane.begin('person'); setTimeout(leave, 30); }
        return MIN_FREE_BYTES * 5;
      };
      const { r, ran } = runner((t) => (t === 'a' ? makes('a.txt') : { state: 'VERIFIED', ...(t === 'b' ? { during: () => fs.renameSync(out('a.txt'), out('moved.txt')), tools: [{ name: 'move_file', args: { from: 'a.txt', to: 'moved.txt' } }] } : {}) }), { freeBytes, quietBeforeItemMs: 10 });
      r.start(m.id);
      const end = await settle(r, m.id);
      expect(acted).toBe(true);
      expect(ran).toEqual(stops ? ['a'] : ['a', 'b', 'c']);
      expect(end.status).toBe(stops ? 'paused' : 'completed');
      if (stops) { expect(end.resultSummary).toMatch(/somebody else.*a\.txt/); requestMissionCancel(db, m.id); }
    }
  });

  describe('a file of the list that changes while a later item runs', () => {
    const a = () => out('a.txt');
    const ago = (s: number) => new Date(Date.now() - s * 1000);
    const put = (text: string, s = 0, file = a()) => { fs.writeFileSync(file, text); if (s) fs.utimesSync(file, ago(s), ago(s)); };
    /** Records a finished call of item b, as Core does. */
    const call = (id: string, tool: string, over: { args?: Record<string, unknown>; evidence?: unknown; from?: number; until?: number; status?: string } = {}) => {
      const attemptId = getMission(db, id).steps[1].childAttemptId!; const invocationId = newId('tinv');
      const at = { startedAt: ago(over.from ?? 0).toISOString(), endedAt: ago(over.until ?? 0).toISOString() }; const status = over.status ?? 'succeeded';
      db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [invocationId, attemptId, tool, JSON.stringify(over.args ?? {}), status, at.startedAt, at.endedAt, JSON.stringify(over.evidence ?? {})]);
      recordJournalEntry(db, { invocationId, attemptId, toolName: tool, args: over.args ?? {}, status, resultText: 'ok', ...at });
    };
    const writes = (id: string, text: string) => { put(text); call(id, 'write_file', { args: { filePath: a() }, evidence: { fileSha256: { [a().toLowerCase()]: sha(text) } } }); };
    const build = { args: { command: 'node build.mjs' }, from: 90, until: 60 };
    const card = (id: string, answeredAgo: number) => db.run("INSERT INTO approvals (id, attemptId, kind, status, requestedAt, resolvedAt, summary, envelopeVersion, expectedAttemptRevision, expectedAttemptStatus, requestedActionDigest, frozenContextHash, revision) VALUES (?, ?, 'mutation', 'approved', ?, ?, ?, 1, 1, 'running', 'd', 'h', 1)",
      [newId('appr'), getMission(db, id).steps[1].childAttemptId, ago(89).toISOString(), ago(answeredAgo).toISOString(), JSON.stringify({ toolName: 'run_checks' })]);

    it.each<[string, (id: string) => void, boolean]>([
      ['the person changes it, b does not touch it', () => put('my own words'), true],
      ['the person removes it', () => fs.rmSync(a()), true],
      ['b writes it itself', (id) => writes(id, 'by b'), false],
      ['b writes it twice', (id) => { writes(id, 'by b'); writes(id, 'by b again'); }, false],
      ['the person changes it right after b wrote it', (id) => { writes(id, 'by b'); put('my own words'); }, true],
      ['b changes it with a tool that leaves no digest', (id) => { put('by b', 30); call(id, 'create_document', { args: { path: a() }, from: 40, until: 30 }); }, false],
      ['the person changes what b made, which b named by its place in the folder', (id) => { fs.writeFileSync(path.join(path.dirname(a()), 'costs.xlsx'), 'mine'); call(id, 'create_office_document', { args: { output: 'costs.xlsx' }, from: 40, until: 30 }); }, true],
      ['the person changes it after such a tool', (id) => { put('my own words', 10); call(id, 'create_document', { args: { path: a() }, from: 40, until: 30 }); }, true],
      ['a command of b changes it', (id) => { put('formatted', 75); call(id, 'run_checks', build); }, false],
      ['a command that failed had changed it', (id) => { put('formatted', 75); call(id, 'run_checks', { ...build, status: 'failed' }); }, false],
      ['the person changes it while b thinks after its command', (id) => { put('my own words', 20); call(id, 'run_checks', build); }, true],
      ['the person changes it while the card of the command waits', (id) => { put('my own words', 80); card(id, 65); call(id, 'run_checks', build); }, true],
      ['the person changes it while b only reads', (id) => { put('my own words', 75); call(id, 'read_file', { ...build, args: { filePath: a() } }); }, true],
      ['it is gone and b only ran a command', (id) => { fs.rmSync(a()); call(id, 'run_checks', build); }, true],
    ])('%s', async (_name, act, pauses) => {
      const m = granted([item('a'), item('b'), item('c')], 20 * HOUR);
      const { r, ran } = runner((t) => (t === 'a' ? makes('a.txt') : { state: 'VERIFIED', ...(t === 'b' ? { tools: [], during: () => act(m.id) } : {}) }));
      r.start(m.id);
      const end = await settle(r, m.id);
      expect(ran).toEqual(pauses ? ['a', 'b'] : ['a', 'b', 'c']);
      expect(end.status).toMatch(pauses ? /^paused$/ : /^completed/); // an item without a successful call ends with a note
      if (!pauses) return;
      expect(end.resultSummary).toMatch(/somebody else.*(?:a\.txt|costs\.xlsx)/);
      // The person has looked and continues: what is there now counts.
      reopenMission(db, m.id); const again = runner(done); again.r.start(m.id);
      expect((await settle(again.r, m.id)).status).toMatch(/^completed/);
      expect(again.ran).toEqual(['c']);
    });
  });

  it('continuing by itself after a restart: not over an unknown outcome, not over somebody else\'s change', async () => {
    const cut = (): ReturnType<typeof granted> => {
      const m = granted([item('a'), item('cut'), item('c')], 20 * HOUR);
      const parent = (id: string) => db.run("UPDATE mission_steps SET childAttemptId = ? WHERE id = ?", [m.parentAttemptId, id]);
      fs.writeFileSync(out('a.txt'), 'a.txt by the list');
      db.run("UPDATE mission_steps SET status = 'succeeded', completedAt = ? WHERE id = ?", [nowIso(), m.steps[0].id]);
      parent(m.steps[1].id);
      db.run('UPDATE missions SET listJson = ? WHERE id = ?', [JSON.stringify({ ...m.list, files: seeFiles([out('a.txt')]) }), m.id]);
      db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]);
      return getMission(db, m.id);
    };
    const call = (m: { parentAttemptId: string }, tool: string, status: string, args = '{}', evidence = '{}') => db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), m.parentAttemptId, tool, args, status, nowIso(), nowIso(), evidence]);
    const goOn = async (m: { id: string }) => { reopenMission(db, m.id, { automatic: true }); const x = runner(done); x.r.start(m.id); const end = await settle(x.r, m.id); return { ran: x.ran, end }; };

    const unknown = cut(); call(unknown, 'gmail_send_draft', 'outcome_unknown');
    const a = await goOn(unknown);
    expect(a.ran).toEqual([]); expect(a.end.status).toBe('paused'); expect(a.end.steps[1].cause?.kind).toBe('unknown');
    // The person continues: the others go on, that one is not begun again.
    reopenMission(db, unknown.id); const again = runner(done, { renewAnswerMs: 30 }); again.r.start(unknown.id); await settle(again.r, unknown.id);
    expect(again.ran).toEqual(['c']);

    const changed = cut(); fs.writeFileSync(out('a.txt'), 'my own words');
    const b = await goOn(changed);
    expect(b.ran).toEqual([]); expect(b.end.resultSummary).toMatch(/a file of this list was changed or removed by somebody else.*a\.txt/);

    // The cut-off item changed that file itself: its own work.
    const own = cut(); fs.writeFileSync(out('a.txt'), 'by the cut-off item'); call(own, 'write_file', 'succeeded', '{}', JSON.stringify({ fileSha256: { [out('a.txt').toLowerCase()]: sha('by the cut-off item') } }));
    expect((await goOn(own)).ran).toEqual(['cut', 'c']);

    // A command Windows held inside the list's own folder does not stop it.
    const held = cut(); call(held, 'run_checks', 'outcome_unknown', '{"command":"node test.mjs"}');
    db.run("INSERT INTO approvals (id, attemptId, kind, status, requestedAt, summary, envelopeVersion, expectedAttemptRevision, expectedAttemptStatus, requestedActionDigest, frozenContextHash, revision) VALUES (?, ?, 'mutation', 'approved', ?, ?, 1, 1, 'running', 'd', 'h', 1)", [newId('appr'), held.parentAttemptId, new Date(Date.now() + 5).toISOString(), JSON.stringify({ toolName: 'run_checks', command: 'node test.mjs', standingAuthorizationCategory: 'mission_files' })]);
    expect((await goOn(held)).ran).toEqual(['cut', 'c']);
  });
});

describe('an item that may have sent something', () => {
  const repeatCard = () => listPendingApprovals(db).find((a) => (a.summary as Record<string, unknown>).toolName === REPEAT_ITEM_TOOL);
  const SEND = { to: ['anna@example.test'], subject: 'Invoice 7' };
  let sent: number;
  beforeEach(() => { sent = 0; });
  /** Item "send" sends a mail and its end is not seen the first time; "after" needs it. */
  const world = () => {
    const m = granted([item('a'), item('send'), item('b'), item('after', { dependsOn: [1], brief: 'Create the file after.txt with the answer from job 2' })], 20 * HOUR);
    const run = (extra = {}, second: Partial<Outcome> = { state: 'VERIFIED' }) => runner((t) => {
      if (t !== 'send') return { state: 'VERIFIED' };
      sent += 1;
      return sent === 1 ? { state: 'BLOCKED', reason: 'no answer', tools: [{ name: 'gmail_send_draft', status: 'outcome_unknown', args: SEND }] } : { ...second, tools: [{ name: 'gmail_send_draft', args: SEND }] };
    }, { renewAnswerMs: 30, ...extra });
    return { m, run };
  };
  const paused = async () => { const w = world(); const x = w.run(); x.r.start(w.m.id); expect((await settle(x.r, w.m.id)).status).toBe('paused'); reopenMission(db, w.m.id); return w; };

  it('"continue" is no yes: the call is made once, the others go on, what needs it stays open', async () => {
    const { m, run } = await paused();
    const x = run(); x.r.start(m.id);
    const end = await settle(x.r, m.id);
    expect(sent).toBe(1);
    expect(x.ran).toEqual(['b']);
    expect(end.status).toBe('completed_with_issues');
    expect(statuses(end)).toEqual(['succeeded', 'failed', 'succeeded', 'skipped']);
    expect(end.steps[1].cause?.kind).toBe('unknown');
    expect(repeatCard()).toBeUndefined(); // nobody answered: no dead card stays behind
    // Also not after its end, and not after a restart in between.
    reopenMission(db, m.id); interruptRunningMissionsOnBoot(db); reopenMission(db, m.id);
    const y = run(); y.r.start(m.id); await settle(y.r, m.id);
    expect(sent).toBe(1);
  });

  it('a yes in the app to the card that names it: done again, and then what needs it', async () => {
    const { m, run } = await paused();
    const x = run({ renewAnswerMs: 5_000 }); x.r.start(m.id);
    await wait(() => Boolean(repeatCard()));
    const card = repeatCard()!;
    expect((card.summary as { cardText: string }).cardText).toMatch(/item 2 \(send\).*gmail send draft \(to: anna@example\.test; subject: Invoice 7\)/);
    expect(missionView(db, getMission(db, m.id), 'test-client').pendingApprovals.map((a) => a.approvalId)).toEqual([card.id]);
    // The replay guard of the item's next try lets this call through after the yes, and only then.
    const first = getMission(db, m.id).steps[1].childAttemptId!;
    const next = lead().attemptId; db.run('UPDATE attempts SET predecessorAttemptId = ? WHERE id = ?', [first, next]);
    expect(findPriorTwin(db, next, 'gmail_send_draft', SEND)?.kind).toBe('unknown');
    answer(card.id);
    expect(findPriorTwin(db, next, 'gmail_send_draft', SEND)).toBeNull();
    const end = await settle(x.r, m.id);
    expect(sent).toBe(2);
    expect(x.ran.sort()).toEqual(['after', 'b', 'send']);
    expect(end.status).toBe('completed');
  });

  it.each([['a no', 'rejected', true], ['a yes that no person gave', 'approved', false]] as const)('%s: not done again', async (_n, resolution, person) => {
    const { m, run } = await paused();
    const x = run({ renewAnswerMs: 5_000 }); x.r.start(m.id);
    await wait(() => Boolean(repeatCard()));
    try { answer(repeatCard()!.id, resolution, person); } catch { requestMissionCancel(db, m.id); } // refused at the door is as good
    await settle(x.r, m.id);
    expect(sent).toBe(1);
  });

  it('when the second try has no known end either, the list pauses again and asks again', async () => {
    const { m, run } = await paused();
    const x = runner((t) => { if (t === 'send') sent += 1; return t === 'send' ? { state: 'BLOCKED', reason: 'x', tools: [{ name: 'gmail_send_draft', status: 'outcome_unknown', args: SEND }] } : { state: 'VERIFIED' }; }, { renewAnswerMs: 5_000 });
    x.r.start(m.id); await wait(() => Boolean(repeatCard())); answer(repeatCard()!.id);
    expect((await settle(x.r, m.id)).status).toBe('paused');
    reopenMission(db, m.id); const y = run(); y.r.start(m.id); await settle(y.r, m.id);
    expect(sent).toBe(2);
  });

  it('a person who continues after a crash: the item that was cut off in a send is not begun again', async () => {
    const m = granted([item('a'), item('b')], 20 * HOUR);
    db.run('UPDATE mission_steps SET childAttemptId = ? WHERE id = ?', [m.parentAttemptId, m.steps[0].id]);
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, 'gmail_send_draft', '{}', 'outcome_unknown', ?, ?, '{}')", [newId('tinv'), m.parentAttemptId, nowIso(), nowIso()]);
    db.run("UPDATE mission_steps SET status = 'running' WHERE id = ?", [m.steps[0].id]);
    interruptRunningMissionsOnBoot(db); reopenMission(db, m.id);
    const x = runner(done, { renewAnswerMs: 30 }); x.r.start(m.id);
    const end = await settle(x.r, m.id);
    expect(x.ran).toEqual(['b']);
    expect(end.steps[0].cause?.kind).toBe('unknown');
  });
});

describe('the report and the end are one write', () => {
  const reports = (id: string) => listMessages(db, getMission(db, id).conversationId).filter((x) => x.role === 'assistant' && /^\*\*(?:List|Mission)/.test(x.content)).length;
  const plain = () => { const l = lead(); return createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'One ordinary mission', steps: [item('x')] }); };
  /** The database refuses one kind of write, as if Core had died at that point. */
  const refuse = (on: string) => db.raw.exec(`CREATE TRIGGER cut BEFORE ${on} BEGIN SELECT RAISE(ABORT, 'cut off here'); END`);
  const works = () => db.raw.exec('DROP TRIGGER cut');

  it.each([
    ['the message', "INSERT ON conversation_messages WHEN NEW.content LIKE '**%'"],
    ['the state', "UPDATE OF status ON missions WHEN NEW.status LIKE 'completed%'"],
  ])('%s cannot be written: neither is there; continuing brings one report and does no work twice', async (_n, on) => {
    for (const make of [() => granted([item('a')], 20 * HOUR), plain]) {
      const m = make(); const x = runner(done);
      refuse(on); x.r.start(m.id); const held = await settle(x.r, m.id); works();
      expect(held.status).toBe('interrupted');
      expect(held.resultSummary).toMatch(/report could not be written/);
      expect(held.reportMessageId).toBeNull();
      expect(reports(m.id)).toBe(0);
      reopenMission(db, m.id); const y = runner(done); y.r.start(m.id);
      const end = await settle(y.r, m.id);
      expect(y.ran).toEqual([]);
      expect(end.status).toMatch(/^completed/);
      expect(end.reportMessageId).not.toBeNull();
      expect(reports(m.id)).toBe(1);
      // Starting an ended mission's runner again posts nothing.
      const z = runner(done); z.r.start(m.id); await settle(z.r, m.id); await wait(() => !z.r.isRunning(m.id));
      expect(reports(m.id)).toBe(1);
    }
  });
});

it('a parked item gets one more try in all, not one per start', async () => {
  const m = granted([item('ask'), item('b'), item('c')], 20 * HOUR);
  const back = () => appendMessage(db, m.conversationId, { role: 'user', content: 'I am here', actor: 'test' });
  const first = runner((t) => (t === 'ask' ? { ...asks(), during: () => cardOn('ask', m) } : { state: 'VERIFIED', delayMs: t === 'c' ? 5_000 : 20, during: () => { if (t === 'b') setTimeout(back, 5); } }), { parkAfterMs: 50 });
  first.r.start(m.id);
  await wait(() => getMission(db, m.id).steps[2].status === 'running');
  first.r.beginShutdown(); first.r.cancel(m.id); await wait(() => !first.r.isRunning(m.id));
  interruptRunningMissionsOnBoot(db); reopenMission(db, m.id, { automatic: true });
  expect(getMission(db, m.id).steps[0].cause?.parked).toBe(true);
  const second = runner((t) => (t === 'ask' ? { ...asks(), during: () => cardOn('ask', m) } : { state: 'VERIFIED' }), { parkAfterMs: 50 });
  second.r.start(m.id);
  await settle(second.r, m.id);
  expect(second.ran).toEqual(['c', 'ask']); // its one more try, at the end
  expect(getMission(db, m.id).list?.triedAgain).toEqual([m.steps[0].id]);
  db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]); back(); reopenMission(db, m.id, { automatic: true });
  const third = runner(done); third.r.start(m.id); await settle(third.r, m.id);
  expect(third.ran).toEqual([]);
});

it('continuing after the time limit gives the time again; a restart does not', async () => {
  const m = list([item('a'), item('b')], { maxWorkMs: 1, until: new Date(Date.now() - 1000).toISOString() });
  db.run('UPDATE mission_steps SET workMs = 500 WHERE id = ?', [m.steps[0].id]);
  db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]);
  expect(reopenMission(db, m.id, { automatic: true }).list).toEqual({ ...m.list, byItself: true });
  db.run("UPDATE missions SET status = 'failed' WHERE id = ?", [m.id]);
  expect(reopenMission(db, m.id).list).toEqual({ maxWorkMs: 1, until: null, workedBefore: 500, continuedAt: expect.any(String) });
});
