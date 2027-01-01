/** What a job was made from changes while it stands still: noticed for a job that goes on, for its commands, and for finished items of a list. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { appendMessage, createConversation } from '../domain/conversations';
import { newId, nowIso } from '../domain/ids';
import { createMission, getMission, interruptRunningMissionsOnBoot, missionsToResumeOnBoot, reopenMission, requestMissionCancel } from '../domain/missions';
import { submitRequest } from '../domain/submission';
import { changedInputs } from '../runtime/changedInputs';
import { collectHandover, renderHandover } from '../runtime/jobHandover';
import { MIN_FREE_BYTES, REDO_MAX } from '../runtime/missionList';
import { MissionRunner } from '../runtime/missionRunner';
import { shasForRead } from '../runtime/replayGuard';
import { saveTurnReceipt, type TurnReceipt } from '../runtime/turnReceipt';

let dir: string; let work: string; let db: CoreDatabase; let n = 0;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inputs-')); work = path.join(fs.realpathSync.native(dir), 'work'); fs.mkdirSync(work); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const at = (f: string) => path.join(work, f);
/** Written "minutes" away from now, so that no test waits for a clock. */
const put = (f: string, text: string, minutes = -60) => { fs.writeFileSync(at(f), text); const t = new Date(Date.now() + minutes * 60_000); fs.utimesSync(at(f), t, t); };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function job() {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, { clientId: 'test-client', currentMessage: 'Make one table from the letters', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: work, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b' });
  return { id: r.attempt.id, conversationId: conv.id };
}
function call(attemptId: string, toolName: string, args: Record<string, unknown>, minutesAgo: number, digest = true) {
  db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, toolName, JSON.stringify(args), 'succeeded', ago(minutesAgo), ago(minutesAgo), JSON.stringify(digest && toolName === 'read_file' ? { fileSha256: shasForRead(args, work) } : {})]);
}
const seen = (id: string, folder?: string[]) => changedInputs(db, [id], { root: work, folder }).map((c) => `${path.basename(c.path)} ${c.what}`);

describe('a source that somebody changed', () => {
  it('is found by its content, even when its file time is old; an untouched and a merely touched one are not', () => {
    for (const f of ['1.txt', '2.txt', '3.txt', '4.txt']) put(f, `amount ${f}`);
    const { id } = job(); for (const f of ['1.txt', '2.txt', '3.txt', '4.txt']) call(id, 'read_file', { filePath: at(f) }, 30);
    expect(seen(id)).toEqual([]);
    put('2.txt', 'amount 99', -300); put('3.txt', 'amount 3.txt', -1); fs.rmSync(at('4.txt'));
    expect(seen(id)).toEqual(['2.txt changed', '4.txt gone']);
  });
  it('is found by its time when no digest was kept, and in a call that read several', () => {
    put('a.pdf', 'x'); put('b.txt', 'y'); put('c.txt', 'z'); const { id } = job();
    call(id, 'document_read', { path: at('a.pdf') }, 30); call(id, 'read_file', { files: [{ filePath: at('b.txt') }, { filePath: at('c.txt') }] }, 30);
    put('a.pdf', 'x2', -5); put('c.txt', 'z2', -5);
    expect(seen(id)).toEqual(['a.pdf changed', 'c.txt changed']);
  });
  it('is none when the job wrote it itself, read it again, or a command of the job ran then', () => {
    for (const f of ['own.txt', 'again.txt', 'made.csv']) put(f, 'old'); const { id } = job();
    for (const f of ['own.txt', 'again.txt', 'made.csv']) call(id, 'read_file', { filePath: at(f) }, 30);
    put('own.txt', 'new', -20); call(id, 'write_file', { filePath: 'own.txt', content: 'new' }, 20);
    put('made.csv', 'new', -15); call(id, 'run_checks', { command: 'python make.py' }, 15);
    put('again.txt', 'new', -12); call(id, 'read_file', { filePath: at('again.txt') }, 10);
    expect(seen(id)).toEqual([]);
  });
  it('also one that came while the job stood still; logs, own files and what was there before do not count', () => {
    put('old.txt', 'x'); const { id } = job(); call(id, 'read_file', { filePath: at('old.txt') }, 30); call(id, 'write_file', { filePath: 'table.csv', content: 'a' }, 29);
    put('table.csv', 'changed by hand', -1); put('server.log', 'x', -1); put('61.txt', 'late letter', -200); put('notread.txt', 'x', -1);
    expect(seen(id, ['old.txt', 'table.csv', 'server.log', '61.txt', 'notread.txt'])).toEqual(['61.txt new', 'notread.txt new']);
  });
  it('stands in what the next round is told, before what is done', () => {
    put('5.txt', 'amount 10'); const { id } = job(); call(id, 'read_file', { filePath: at('5.txt') }, 30);
    const told = () => renderHandover(collectHandover(db, id), { purpose: 'round', round: 2 });
    expect(told()).not.toContain('CHANGED BY SOMEBODY ELSE'); put('5.txt', 'amount 20', -1);
    expect(told()).toMatch(/CHANGED BY SOMEBODY ELSE[^\n]*5\.txt \(changed\)[\s\S]*do not add it a second time[\s\S]*DONE AND PROVEN/);
  });
});

const receipt = (attemptId: string): TurnReceipt => ({ schemaVersion: 1, attemptId, requestId: null, conversationId: null, state: 'VERIFIED', judgedState: '', cause: '', reason: 'ok', judgedAt: nowIso(), dimensions: { completion: { result: 'met', reason: 'ok' }, correctness: { result: 'confirmed', checks: [] }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } }, evidence: { objective: '', toolCalls: [], filesRead: [], filesCreated: [], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [] } });
/** A list "letter N -> N.out", and at its end the sum of what the items made. The stand-in agent really reads and writes. */
function garden(during: (title: string, run: number) => void = () => {}) {
  const j = job(); const ran: string[] = []; const facts: string[] = [];
  const steps = [...[1, 2, 3].map((i) => ({ agentId: 'coding', title: `letter ${i}`, brief: `Read ${i}.txt and write its amount to ${i}.out`, doneWhen: `${i}.out holds the amount` })), { agentId: 'coding', title: 'sum', brief: 'Add up 1.out, 2.out and 3.out and write the sum to sum.out', doneWhen: 'sum.out holds the sum of items 1, 2 and 3' }];
  const m = createMission(db, { conversationId: j.conversationId, parentAttemptId: j.id, clientId: 'test-client', objective: 'Do the letters', workspaceRoot: work, selectedProvider: 'ollama', selectedModel: 'zeta:1b', steps, list: { maxWorkMs: 3_600_000, until: null } });
  const executor = {
    async execute(attemptId: string) {
      const row = db.get<{ conversationId: string; title: string }>('SELECT q.conversationId AS conversationId, s.title AS title FROM attempts a JOIN requests q ON q.id = a.requestId JOIN mission_steps s ON s.childAttemptId = a.id WHERE a.id = ?', [attemptId])!;
      ran.push(row.title); const i = row.title.split(' ')[1]; const out = i ? `${i}.out` : 'sum.out';
      const from = i ? [`${i}.txt`] : ['1.out', '2.out', '3.out']; let sum = 0;
      for (const f of from) { call(attemptId, 'read_file', { filePath: at(f) }, 0); sum += Number(fs.readFileSync(at(f), 'utf8')); }
      fs.writeFileSync(at(out), String(sum)); call(attemptId, 'write_file', { filePath: at(out), content: String(sum) }, 0);
      during(row.title, ran.filter((t) => t === row.title).length);
      appendMessage(db, row.conversationId, { role: 'assistant', content: `Wrote ${out}.`, actor: 'test' }); saveTurnReceipt(db, receipt(attemptId), null); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]);
    }, cancel() { /* not used */ },
  };
  const make = () => new MissionRunner({ db, executor, pollMs: 5, recoveryWaitMs: 1, quietBeforeItemMs: 0, listViewFolder: path.join(dir, 'lists'), freeBytes: () => MIN_FREE_BYTES * 5, setHandoffFacts: (_id, f) => { if (f) facts.push(f.text); }, knownToolNames: () => ['write_file', 'read_file'] });
  const end = async (r: MissionRunner) => { for (let k = 0; k < 1500 && (r.isRunning(m.id) || getMission(db, m.id).status === 'running'); k += 1) await new Promise((res) => setTimeout(res, 10)); return getMission(db, m.id); };
  return { m, ran, facts, make, end };
}
describe('a list', () => {
  beforeEach(() => { put('1.txt', '10'); put('2.txt', '20'); put('3.txt', '30'); });
  it('does nothing twice when nothing changed', async () => {
    const g = garden(); const r = g.make(); r.start(g.m.id); const m = await g.end(r);
    expect([m.status, g.ran, fs.readFileSync(at('sum.out'), 'utf8')]).toEqual(['completed', ['letter 1', 'letter 2', 'letter 3', 'sum'], '60']);
  });
  it('does the changed letter and the sum again, and no other, when it goes on after a restart', async () => {
    const g = garden((t) => { if (t === 'letter 3') throw new Error('the PC goes off'); });
    let r = g.make(); r.start(g.m.id); await g.end(r).catch(() => null);
    db.run("UPDATE missions SET status = 'running' WHERE id = ?", [g.m.id]); db.run("UPDATE mission_steps SET status = 'running' WHERE missionId = ? AND idx = 2", [g.m.id]); interruptRunningMissionsOnBoot(db); g.ran.length = 0;
    put('1.txt', '11', -500); const g2 = g; r = g2.make(); reopenMission(db, g.m.id);
    const again = garden; void again; // the same stand-in, now without the cut
    fs.writeFileSync(at('go'), ''); r.start(g.m.id); const m = await g.end(r);
    expect(g.ran.filter((t) => t === 'letter 1')).toHaveLength(1); expect(g.ran).not.toContain('letter 2'); expect(m.list?.redone).toMatchObject({ [m.steps[0].id]: { times: 1 } });
    expect(g.facts.join('\n')).toMatch(/THIS ITEM WAS DONE BEFORE[\s\S]*1\.txt \(changed\)/);
  }, 40_000); // it waits out a mission that went off in the middle: 15 s here
  it('has the right sum when a letter changes after its item, and stops doing it again when somebody never stops editing', async () => {
    const once = garden((t, run) => { if (t === 'sum' && run === 1) put('2.txt', '25', -500); }); let r = once.make(); r.start(once.m.id); await once.end(r);
    expect([once.ran, fs.readFileSync(at('sum.out'), 'utf8')]).toEqual([['letter 1', 'letter 2', 'letter 3', 'sum', 'letter 2', 'sum'], '65']);
    let k = 100; const never = garden((t) => { if (t === 'letter 2') put('2.txt', String(k++), -500); }); r = never.make(); r.start(never.m.id); const m = await never.end(r);
    expect(m.status).not.toBe('running'); expect(never.ran.filter((t) => t === 'letter 2')).toHaveLength(1 + REDO_MAX);
  });
  it('that the person stopped is not taken up again after a restart, whatever changed', () => {
    const g = garden(); db.run("UPDATE missions SET status = 'running' WHERE id = ?", [g.m.id]); requestMissionCancel(db, g.m.id); interruptRunningMissionsOnBoot(db); put('1.txt', '11', -1);
    expect(missionsToResumeOnBoot(db)).toEqual([]);
  });
});
