/**
 * Long work, part 2: a list that pauses, asks for its file permission again, parks an item nobody answers, and goes on after a
 * restart. The real runner, database and approval records, with a stand-in executor. No model runs.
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
import { createApproval, getApproval, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { listCapabilityActions } from '../domain/capabilityDispatch';
import { missionFileGrantFor, missionGrantFolder } from '../domain/permissionModes';
import { addListItems, canContinueMission, createMission, getMission, interruptRunningMissionsOnBoot, missionsToResumeOnBoot, renewFileGrant, reopenMission, requestMissionCancel, requestMissionPause, RENEW_FILES_TOOL, type MissionStepInput } from '../domain/missions';
import { askToRenewFiles } from '../domain/missionRenewal';
import { MIN_FREE_BYTES, seeFiles } from '../runtime/missionList';
import { interactiveLane } from '../runtime/interactiveLane';
import { MissionRunner } from '../runtime/missionRunner';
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

interface Outcome { state?: ReceiptState; reason?: string; answer?: string; tools?: Array<{ name: string; status?: string; at?: string }>; status?: 'completed' | 'failed'; failureReason?: string; delayMs?: number; during?: () => void; made?: string[] }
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
      for (const t of out.tools ?? [{ name: 'write_file' }]) db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, t.name, JSON.stringify({ filePath: `${row.title}.txt` }), t.status ?? 'succeeded', nowIso(), t.at ?? nowIso(), JSON.stringify({ output: (t as { said?: string }).said ?? '' })]);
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
    expect(again.ran).toEqual(['c', 'd']); // the open item stays open until the list has come to its end
    expect(end.status).toBe('completed_with_issues');
    expect(canContinueMission(end)).toBe(true);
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
    expect(again.ran).toEqual(['cut', 'd']);
    expect(statuses(end)).toEqual(['succeeded', 'failed', 'succeeded', 'succeeded']);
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
    const m = granted([item('ask'), item('b'), item('c', { dependsOn: [0] })], 20 * HOUR);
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
      const { r, ran } = runner((t) => (t === 'a' ? makes('a.txt') : { state: 'VERIFIED', during: () => { if (t === 'b') fs.renameSync(out('a.txt'), out('moved.txt')); } }), { freeBytes, quietBeforeItemMs: 10 });
      r.start(m.id);
      const end = await settle(r, m.id);
      expect(acted).toBe(true);
      expect(ran).toEqual(stops ? ['a'] : ['a', 'b', 'c']);
      expect(end.status).toBe(stops ? 'paused' : 'completed');
      if (stops) { expect(end.resultSummary).toMatch(/somebody else.*a\.txt/); requestMissionCancel(db, m.id); }
    }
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
    // The person has looked and continues: it goes on.
    reopenMission(db, unknown.id); const again = runner(done); again.r.start(unknown.id); await settle(again.r, unknown.id);
    expect(again.ran).toEqual(['cut', 'c']);

    const changed = cut(); fs.writeFileSync(out('a.txt'), 'my own words');
    const b = await goOn(changed);
    expect(b.ran).toEqual([]); expect(b.end.resultSummary).toMatch(/a file of this list was changed or removed by somebody else.*a\.txt/);

    // The cut-off item changed that file itself: its own work.
    const own = cut(); fs.writeFileSync(out('a.txt'), 'by the cut-off item'); call(own, 'write_file', 'succeeded', '{}', JSON.stringify({ fileSha256: { [out('a.txt').toLowerCase()]: 'x' } }));
    expect((await goOn(own)).ran).toEqual(['cut', 'c']);

    // A command Windows held inside the list's own folder does not stop it.
    const held = cut(); call(held, 'run_checks', 'outcome_unknown', '{"command":"node test.mjs"}');
    db.run("INSERT INTO approvals (id, attemptId, kind, status, requestedAt, summary, envelopeVersion, expectedAttemptRevision, expectedAttemptStatus, requestedActionDigest, frozenContextHash, revision) VALUES (?, ?, 'mutation', 'approved', ?, ?, 1, 1, 'running', 'd', 'h', 1)", [newId('appr'), held.parentAttemptId, new Date(Date.now() + 5).toISOString(), JSON.stringify({ toolName: 'run_checks', command: 'node test.mjs', standingAuthorizationCategory: 'mission_files' })]);
    expect((await goOn(held)).ran).toEqual(['cut', 'c']);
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
