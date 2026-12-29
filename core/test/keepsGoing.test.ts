/**
 * A long job keeps going by itself (keepGoing.ts, jobHandover.ts), through the real executor and the real Pi turn with
 * a scripted local model: in the person's Auto folder a job passes the step limit of one turn several times and ends
 * right, also with a failing check in the middle. It stops when nothing new comes, on Stop (between two rounds too), on a
 * new message, on an open or declined card, and when the permission is gone. Model, folder and permission are compared at
 * every boundary; no other model and no cloud takes it over. A command that finished, or whose end is not known, is not
 * run again. A restart is taken up once per round, and a claim in the model's notes that the journal does not back is named.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { type CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { createAttempt, getAttempt, requestCancelAttempt } from '../domain/attempts';
import * as attempts from '../domain/attempts';
import { createRequest } from '../domain/requests';
import * as attemptContexts from '../domain/attemptContext';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { isCheckOrReadCommand } from '../domain/mutationPolicy';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { findPriorTwin } from '../runtime/replayGuard';
import { setFolderAuto } from '../domain/permissionModes';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { drainAndSettle } from '../runtime/gracefulShutdown';
import { setQuiescing } from '../runtime/updateGate';
import { startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';
import type { RuntimeExecutor } from '../runtime/executor';
import { completeToolInvocation, startToolInvocation } from '../domain/toolInvocations';
import { MODEL_AWAY_MINUTES, JOB_WAITING_EVENT, jobsWaiting, JOB_CONTINUED_EVENT, JOB_ENDED_EVENT, JOB_MAX_MS, JOB_MAX_ROUNDS, JOB_ROUND_EVENT, asksToGoOn, carriedWork, closeJob, decideJob, nextRound, refuseLateStart, repeatedCommandRefusal, roundProgress, roundsLeftBehind } from '../runtime/keepGoing';
import { stopRunningCommands } from '../runtime/longCommand';
import { callFailedByOutage } from '../runtime/modelAway';
import { HANDOVER_MAX_CHARS, collectHandover, jobChain, renderHandover } from '../runtime/jobHandover';

const { getAttemptContext } = attemptContexts;

let model: ScriptedOllama;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: 'Done.' });
let previousUrl: string | undefined;
let Executor: typeof import('../runtime/executor').RuntimeExecutor;
let engine: typeof import('../runtime/piAgentEngine');

let db: CoreDatabase;
let dir: string;
let ws: string;
let home: string;
let executor: RuntimeExecutor;

beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Executor = (await import('../runtime/executor')).RuntimeExecutor;
  engine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-keeps-going-')));
  ws = path.join(dir, 'work');
  home = path.join(dir, 'users', 'home');
  fs.mkdirSync(ws); fs.mkdirSync(home, { recursive: true });
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  executor = new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
  model.reset();
  script = () => ({ text: 'Done.' });
});
afterEach(async () => {
  try { db.close(); } catch { /* closed by the test */ }
  for (let i = 0; i < 20; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
});

const auto = (on = true) => setFolderAuto(db, { folder: ws, on, actor: 'desktop', hostVerified: true, home });

function submit(message: string, options: { conversationId?: string; clientId?: string } = {}) {
  const conv = options.conversationId ? { id: options.conversationId } : createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
  const { attempt, request } = submitRequest(db, {
    clientId: options.clientId ?? 'desktop', currentMessage: message, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: ws,
    requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake-model',
    toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
  } as Parameters<typeof submitRequest>[1]);
  return { conversationId: conv.id, attemptId: attempt.id, requestId: request.id };
}

const roundsOf = (requestId: string) => db.all<{ id: string; status: string }>('SELECT id, status FROM attempts WHERE requestId = ? ORDER BY rowid ASC', [requestId]);
const eventsOf = (attemptId: string, type: string) => db.all<{ metadata: string }>('SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = ? ORDER BY sequence', [attemptId, type]).map((r) => JSON.parse(r.metadata) as Record<string, unknown>);
const jobEnd = (requestId: string) => roundsOf(requestId).flatMap((r) => eventsOf(r.id, JOB_ENDED_EVENT));
const chatOf = (conversationId: string) => listMessages(db, conversationId, { limit: 500 }).filter((m) => m.role === 'assistant').map((m) => String(m.content));
const tableCounts = () => ['attempts', 'runtime_events', 'conversation_messages', 'tool_invocations', 'approvals'].map((t) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)!.n).join('/');
const calc = (n: number): ScriptedReply => ({ tool: { name: 'calculate', args: { expression: `${n}+1` } } });
const write = (name: string, content: string): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath: name, content } } });
const PARTS_14 = 'Write the 14 part files part-01.txt to part-14.txt into this folder.';
const roundsConversation = (requestId: string) => db.get<{ c: string }>('SELECT conversationId AS c FROM requests WHERE id = ?', [requestId])!.c;
const freshExecutor = () => new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
type Card = ReturnType<typeof listPendingApprovals>[number];
const answer = (a: Card, resolution: 'approved' | 'rejected') => resolveApproval(db, a.id, { hostVerified: true, resolution, attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' });
const decline = (a: Card) => answer(a, 'rejected');
const userTextOf = (call: ScriptedModelCall) => JSON.stringify(call.messages.filter((m) => m.role === 'user').map((m) => m.content));

describe('a long job in an Auto folder goes on by itself', () => {
  it('a job of more than 200 steps passes the step limit several times and ends right, with one report', async () => {
    auto();
    let step = 0;
    // Like a model that looks at the folder: every tenth step writes the first part that is not there yet (about 290 steps, three rounds).
    const part = (i: number) => `part-${String(i).padStart(2, '0')}.txt`;
    script = () => {
      const missing = Array.from({ length: 29 }, (_, i) => i + 1).find((i) => !fs.existsSync(path.join(ws, part(i))));
      if (!missing) return { text: 'All parts are written.' };
      step += 1;
      return step % 10 === 0 ? write(part(missing), `part ${missing}\n`) : calc(step);
    };
    const { attemptId, requestId, conversationId } = submit('Write the 29 part files part-01.txt to part-29.txt into this folder, one after the other.');
    await executor.execute(attemptId);

    const rounds = roundsOf(requestId);
    expect(rounds.length).toBe(3);
    // A round cut at the limit keeps its own honest end (partly done); the last one ran to its end.
    expect(rounds[2].status).toBe('completed');
    expect(getAttempt(db, rounds[0].id).failureReason ?? '').toMatch(/^Partly done:|^$/);
    expect(model.calls.length).toBeGreaterThan(200);
    // Every round stayed inside the limit of one turn.
    for (const r of rounds) expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ? AND eventType = 'model_call'", [r.id])!.n).toBeLessThanOrEqual(engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER);
    for (let i = 1; i <= 29; i += 1) expect(fs.existsSync(path.join(ws, `part-${String(i).padStart(2, '0')}.txt`))).toBe(true);

    // One decision per round, written with its effect; stable round ids.
    expect(eventsOf(rounds[0].id, JOB_CONTINUED_EVENT)).toHaveLength(1);
    expect(eventsOf(rounds[1].id, JOB_CONTINUED_EVENT)).toHaveLength(1);
    expect(eventsOf(rounds[1].id, JOB_ROUND_EVENT)[0]).toMatchObject({ roundId: `${rounds[0].id}:r2`, round: 2 });
    expect(eventsOf(rounds[2].id, JOB_ROUND_EVENT)[0]).toMatchObject({ roundId: `${rounds[0].id}:r3`, round: 3 });

    // The fresh context starts from Core's handover, in front of the person's own words; the start of the prompt is unchanged.
    const firstOfRound2 = model.calls[engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER];
    const told = userTextOf(firstOfRound2);
    expect(told).toContain('HANDOVER (written by Pandesh Core');
    expect(told).toContain('part-11.txt');
    expect(told).toContain('Write the 29 part files');
    expect(firstOfRound2.messages.filter((m) => m.role === 'tool')).toHaveLength(0);
    expect(firstOfRound2.system).toBe(model.calls[0].system);

    // The replies between the rounds say that it goes on; none asks the person to say "continue".
    const chat = chatOf(conversationId);
    expect(chat.filter((m) => /Say "continue"/.test(m))).toHaveLength(0);
    expect(chat.filter((m) => /goes on with it by itself/.test(m))).toHaveLength(2);
    // One closing report, from the records.
    const reports = chat.filter((m) => m.startsWith('**Job report**'));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/It took [^.]+, in 3 rounds\./);
    expect(reports[0]).toContain('- 29 files: part-');
    expect(reports[0]).not.toMatch(/bytes|OUT_OF_SCOPE|ANSWERED|UNVERIFIED|update_plan|tool calls/);
    expect(chat[chat.length - 1]).toBe(reports[0]);
    expect(jobEnd(requestId)).toHaveLength(1);
    expect(jobEnd(requestId)[0]).toMatchObject({ cause: 'finished', rounds: 3 });

    // Running the tick and the two decisions again changes nothing: not one row is written.
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) {
      expect(executor.keepGoingTick()).toEqual([]);
      for (const r of rounds) { expect(nextRound(db, r.id)).toBeUndefined(); expect(closeJob(db, r.id)).toBeNull(); }
    }
    expect(tableCounts()).toBe(before);
  }, 240_000);
});

/** A model that looks at the folder: every tenth step writes the first of `count` parts that is missing; `extra` may take a step over. */
function partsScript(count: number, extra?: (step: number, call: ScriptedModelCall) => ScriptedReply | void) {
  let step = 0;
  const part = (i: number) => `part-${String(i).padStart(2, '0')}.txt`;
  return (call: ScriptedModelCall): ScriptedReply => {
    const missing = Array.from({ length: count }, (_, i) => i + 1).find((i) => !fs.existsSync(path.join(ws, part(i))));
    if (!missing) return { text: 'All parts are written.' };
    step += 1;
    const other = extra?.(step, call);
    if (other) return other;
    return step % 10 === 0 ? write(part(missing), `part ${missing}\n`) : calc(step);
  };
}
const allParts = (count: number) => Array.from({ length: count }, (_, i) => fs.existsSync(path.join(ws, `part-${String(i + 1).padStart(2, '0')}.txt`))).every(Boolean);
const lastRound = (requestId: string) => { const r = roundsOf(requestId); return r[r.length - 1]; };
async function settled(run: RuntimeExecutor, requestId: string): Promise<void> {
  for (let i = 0; i < 1200; i += 1) {
    const last = lastRound(requestId);
    if (run.activeCount() === 0 && ['completed', 'failed', 'cancelled'].includes(last.status) && !roundsLeftBehind(db).length) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the job did not settle');
}

describe('a long piece of making is looked at once by fresh eyes', () => {
  /** Makes a small program in `calls` steps; the second round finds what is wrong with it. */
  const maker = (calls: number, names = ['index.js', 'sum.js', 'notes.md'], second?: (step: number) => ScriptedReply) => { let step = 0; let later = 0; const told: string[] = [];
    script = (call) => {
      const user = userTextOf(call);
      if (/A FRESH LOOK|fresh look at it/.test(user)) { later += 1; told.push(user); return second?.(later) ?? (later === 1 ? write(names[1], '// repaired: the postage is in the sum\n') : { text: 'The sum had left out the postage; it is repaired. Everything else is right.' }); }
      step += 1; if (step <= names.length) return write(names[step - 1], `// ${names[step - 1]}\n`);
      return step < calls ? calc(step) : { text: 'The program is finished.' };
    }; return told; };
  const ORDER = 'Make me a small program that adds up my bills, in the files index.js and sum.js, with notes.md that tells how to use it.';

  it('once, told what to look for, and its answer stands last without a report under it', async () => {
    auto(); const told = maker(45); const job = submit(ORDER); await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId).map((r) => r.status)).toEqual(['completed', 'completed']);
    expect(fs.readFileSync(path.join(ws, 'sum.js'), 'utf8')).toContain('repaired');
    expect(told[0]).toMatch(/do not believe the maker/); expect(told[0]).toContain('sum.js'); expect(told[0]).toContain('adds up my bills'); expect(told[0]).not.toContain('HANDOVER');
    const chat = chatOf(job.conversationId); expect(chat[0]).toContain('The program is finished.'); expect(chat[1]).toMatch(/^That is the finished work; you can use it already\./); expect(chat[chat.length - 1]).toContain('left out the postage'); expect(chat.join('\n')).not.toContain('**Job report**');
    expect(eventsOf(job.attemptId, JOB_CONTINUED_EVENT)[0]).toMatchObject({ look: true, round: 2 }); expect(jobEnd(job.requestId)).toHaveLength(1);
    const before = tableCounts(); for (let i = 0; i < 300; i += 1) { expect(executor.keepGoingTick()).toEqual([]); for (const r of roundsOf(job.requestId)) { expect(nextRound(db, r.id)).toBeUndefined(); expect(closeJob(db, r.id)).toBeNull(); } } expect(tableCounts()).toBe(before);
  }, 240_000);

  it('not after a short one, not when it was to be quick, not for texts only, and not after a new message', async () => {
    auto();
    for (const [calls, names, ask] of [[12, undefined, ORDER], [45, undefined, `Quickly: ${ORDER}`], [45, ['a.md', 'b.md', 'c.txt'], 'Write three short texts about my shop into a.md, b.md and c.txt.']] as Array<[number, string[] | undefined, string]>) {
      maker(calls, names); const job = submit(ask); await executor.execute(job.attemptId); expect(roundsOf(job.requestId), ask).toHaveLength(1); expect(jobEnd(job.requestId)).toEqual([]);
    }
    let conversationId = ''; maker(45); const inner = script; let n = 0; script = (call) => { n += 1; if (n === 30) submit('And what is the capital of France?', { conversationId }); return inner(call); };
    const job = submit(ORDER); conversationId = job.conversationId; await executor.execute(job.attemptId); expect(roundsOf(job.requestId)).toHaveLength(1);
  }, 240_000);

  it('cut off by a restart it goes on as a look, and there is no second one', async () => {
    auto(); let cut = false;
    const told = maker(45, undefined, (later) => { if (!cut) { cut = true; executor.beginShutdown(); void drainAndSettle({ db, executor, graceMs: 0, unwindMs: 4_000, capabilityInFlight: () => false, gmailInFlight: () => 0 }).finally(() => setQuiescing(false)); return write('sum.js', '// repaired: the postage is in the sum\n'); } return later < 3 ? calc(900 + later) : { text: 'Looked at again: the postage is in the sum now.' }; });
    const job = submit(ORDER); await executor.execute(job.attemptId); for (let i = 0; i < 100 && executor.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 50)); setQuiescing(false);
    const run = freshExecutor(); run.keepGoingTick(); await settled(run, job.requestId);
    const rounds = roundsOf(job.requestId); expect(rounds.map((r) => r.status)).toEqual(['completed', 'failed', 'completed']); expect(told[told.length - 1]).toContain('THE WORK ITSELF IS FINISHED');
    expect(rounds.filter((r) => eventsOf(r.id, JOB_CONTINUED_EVENT)[0]?.look)).toHaveLength(1);
  }, 240_000);
});

describe('the job stops when it should', () => {
  it('outside an Auto folder everything is as before: one turn, "say continue", no job record', async () => {
    let n = 0;
    script = () => calc(++n);
    const { attemptId, requestId, conversationId } = submit('Keep adding one to numbers, one at a time.');
    await executor.execute(attemptId);
    expect(roundsOf(requestId)).toHaveLength(1);
    expect(model.calls.length).toBe(engine.PI_MAX_MODEL_CALLS_PER_TURN);
    expect(chatOf(conversationId).filter((m) => /Say "continue"/.test(m))).toHaveLength(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE eventType LIKE 'job_%'")!.n).toBe(0);
  }, 120_000);

  it('outside an Auto folder a turn that got work done goes on after the step limit; one that sent something waits', async () => {
    let n = 0;
    script = () => calc(++n);
    const { attemptId } = submit('Keep adding one to numbers, one at a time.');
    await executor.execute(attemptId);
    const first = (tool: string, status: string, args = '{}') => db.run('UPDATE tool_invocations SET toolName = ?, status = ?, argsSummary = ? WHERE rowid = (SELECT MIN(rowid) FROM tool_invocations)', [tool, status, args]);
    const wrote = () => db.run("UPDATE tool_execution_journal SET toolName = 'write_file', status = 'succeeded' WHERE seq = (SELECT MIN(seq) FROM tool_execution_journal)");
    expect(decideJob(db, attemptId).action, 'nothing new').toBe('none');
    wrote(); first('write_file', 'succeeded', '{"filePath":"a.txt","content":"x"}'); expect(decideJob(db, attemptId)).toMatchObject({ action: 'continue', round: 2 });
    first('write_file', 'outcome_unknown', '{"filePath":"a.txt","content":"x"}'); expect(decideJob(db, attemptId).action).toBe('none');
    for (const t of ['gmail_send_draft', 'delete_file', 'create_reminder', 'a_tool_nobody_knows']) { first(t, 'succeeded'); expect(decideJob(db, attemptId).action, t).toBe('none'); }
    // A loop that a guard ended is no long job here.
    first('write_file', 'succeeded', '{"filePath":"a.txt","content":"x"}'); expect(decideJob(db, attemptId, { ending: 'guard' }).action).toBe('none');
  }, 120_000);

  it('two rounds in a row that bring nothing new end the job with an honest report', async () => {
    auto();
    let n = 0;
    script = () => calc(++n); // works and works, and nothing lasts
    const { attemptId, requestId, conversationId } = submit('Keep adding one to numbers and write the results into results.txt.');
    await executor.execute(attemptId);
    const rounds = roundsOf(requestId);
    expect(rounds).toHaveLength(2);
    expect(roundProgress(db, rounds[0].id)).toBe(0);
    expect(jobEnd(requestId)).toHaveLength(1);
    expect(jobEnd(requestId)[0]).toMatchObject({ cause: 'no_progress', rounds: 2 });
    const chat = chatOf(conversationId);
    const report = chat[chat.length - 1];
    expect(report).toMatch(/^\*\*Job report\*\*/);
    expect(report).toContain('2 rounds in a row brought nothing new');
    expect(report).toContain('**There now:** nothing.');
    // The second round did not promise to go on.
    expect(chat.filter((m) => /goes on with it by itself/.test(m))).toHaveLength(1);
    expect(model.calls.length).toBeLessThanOrEqual(2 * engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER);
  }, 240_000);

  it('a call that failed three times ends the round, and the next round is told which one and takes another way', async () => {
    auto();
    script = (call) => {
      if (fs.existsSync(path.join(ws, 'result.txt'))) return { text: 'result.txt is written.' };
      if (!userTextOf(call).includes('CORE ENDED THE LAST ROUND EARLY')) return { tool: { name: 'read_file', args: { filePath: 'does-not-exist.txt' } } };
      return write('result.txt', 'made another way\n');
    };
    const { attemptId, requestId, conversationId } = submit('Read does-not-exist.txt and write what you find into result.txt.');
    await executor.execute(attemptId);
    const rounds = roundsOf(requestId);
    expect(rounds).toHaveLength(2);
    expect(eventsOf(rounds[0].id, 'progress_guard_stopped')).toHaveLength(1);
    const handover = String(getAttemptContext(db, rounds[1].id).retryGuidance ?? '');
    expect(handover).toMatch(/- read_file does-not-exist\.txt[^\n]*File not found/);
    expect(handover).toMatch(/read_file failed \d+ times? with the same arguments/);
    expect(handover).toContain('do not repeat it, another way is needed');
    expect(handover).toContain('CORE ENDED THE LAST ROUND EARLY');
    expect(fs.readFileSync(path.join(ws, 'result.txt'), 'utf8')).toBe('made another way\n');
    expect(chatOf(conversationId).filter((m) => m.startsWith('**Job report**'))).toHaveLength(1);
    expect(jobEnd(requestId)[0]).toMatchObject({ cause: 'finished', rounds: 2 });
  }, 120_000);

  it('Stop in the middle of a round ends the job: no further round, and the report says so', async () => {
    auto();
    let requestId = '';
    let stoppedAt = 0;
    script = partsScript(40, (step) => {
      if (step === 150 && !stoppedAt) {
        stoppedAt = model.calls.length;
        const live = lastRound(requestId);
        requestCancelAttempt(db, live.id, { actor: 'client:desktop' });
        executor.cancel(live.id);
      }
    });
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder.');
    requestId = job.requestId;
    await executor.execute(job.attemptId);
    const rounds = roundsOf(requestId);
    expect(rounds).toHaveLength(2);
    expect(rounds[1].status).toBe('cancelled');
    expect(model.calls.length).toBeLessThanOrEqual(stoppedAt + 2);
    expect(jobEnd(requestId)[0]).toMatchObject({ cause: 'stopped', rounds: 2 });
    const chat = chatOf(job.conversationId);
    expect(chat[chat.length - 1]).toContain('**Ended:** You pressed Stop.');
    expect(executor.keepGoingTick()).toEqual([]);
  }, 240_000);

  it('a new message of the person ends the job at the next round boundary', async () => {
    auto();
    let conversationId = '';
    script = partsScript(40, (step) => { if (step === 150) submit('Wait, what is the capital of France?', { conversationId }); });
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder.');
    conversationId = job.conversationId;
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'new_message', rounds: 2 });
    expect(allParts(40)).toBe(false);
  }, 240_000);

  it('when the Auto permission of the folder ends, the job ends with it', async () => {
    auto();
    let off = false;
    let n = 1000;
    script = partsScript(40, (step) => {
      if (step === 150) { auto(false); off = true; }
      if (off) return calc(++n); // what it writes now would ask for a card: this model only calculates from here
    });
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder.');
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'permission_ended', rounds: 2 });
    const chat = chatOf(job.conversationId);
    expect(chat[chat.length - 1]).toContain('**Ended:** The Auto permission for this folder is no longer in force.');
  }, 240_000);

  it('the model the person picked stays the model of every round, and no reroute is recorded', async () => {
    auto();
    script = partsScript(14);
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    const message = 'Write the 14 part files part-01.txt to part-14.txt into this folder.';
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const { attempt, request } = submitRequest(db, {
      clientId: 'desktop', currentMessage: message, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: ws,
      requestedProvider: 'ollama', selectedProvider: 'ollama', requestedModel: 'picked-model:7b', selectedModel: 'picked-model:7b',
      toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
    } as Parameters<typeof submitRequest>[1]);
    await executor.execute(attempt.id);
    const rounds = roundsOf(request.id);
    expect(rounds).toHaveLength(2);
    expect(allParts(14)).toBe(true);
    for (const r of rounds) {
      const context = getAttemptContext(db, r.id);
      expect(context.selectedModel).toBe('picked-model:7b');
      expect(context.selectedProvider).toBe('ollama');
      expect(context.modelSelection?.userOverrode).toBe(true);
      expect(eventsOf(r.id, 'attempt_rerouted')).toHaveLength(0);
      expect(eventsOf(r.id, 'attempt_escalated')).toHaveLength(0);
      for (const call of eventsOf(r.id, 'model_call')) expect(call.model).toBe('picked-model:7b');
    }
    // The permission of the next round is the one frozen into the request: the same request, nothing new granted.
    expect(new Set(db.all<{ requestId: string }>('SELECT requestId FROM attempts').map((a) => a.requestId)).size).toBe(1);
    // No card was needed and none was answered for the person: the only approval rows are the Auto folder's own record of what it covered.
    expect(db.all<{ status: string; summary: string }>('SELECT status, summary FROM approvals').every((a) => a.status === 'approved' && /"toolName":"authorize_mission"/.test(a.summary))).toBe(true);
  }, 240_000);
});

describe('a restart in the middle', () => {
  it('a round that was announced and never started is started by the tick, once', async () => {
    auto();
    script = partsScript(14, (step) => { if (step === engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER) executor.beginShutdown(); });
    const job = submit('Write the 14 part files part-01.txt to part-14.txt into this folder.');
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(1);
    expect(eventsOf(job.attemptId, JOB_CONTINUED_EVENT)).toHaveLength(0);
    expect(chatOf(job.conversationId).some((m) => /goes on with it by itself/.test(m))).toBe(true);

    const afterRestart = new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
    const started = afterRestart.keepGoingTick();
    expect(started).toHaveLength(1);
    expect(afterRestart.keepGoingTick()).toEqual([]); // it is running: a second tick starts nothing
    await settled(afterRestart, job.requestId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(allParts(14)).toBe(true);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) expect(afterRestart.keepGoingTick()).toEqual([]);
    expect(tableCounts()).toBe(before);
    expect(chatOf(job.conversationId).filter((m) => m.startsWith('**Job report**'))).toHaveLength(1);
  }, 240_000);

  it('a round that Core was cut off in is taken up again in a fresh context, and nothing done is done twice', async () => {
    auto();
    let cut = false;
    script = partsScript(20, (step) => {
      if (step === 150 && !cut) {
        cut = true;
        executor.beginShutdown();
        void drainAndSettle({ db, executor, graceMs: 0, unwindMs: 4_000, capabilityInFlight: () => false, gmailInFlight: () => 0 }).finally(() => setQuiescing(false));
      }
    });
    const job = submit('Write the 20 part files part-01.txt to part-20.txt into this folder.');
    await executor.execute(job.attemptId);
    for (let i = 0; i < 100 && executor.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    setQuiescing(false);
    const cutRounds = roundsOf(job.requestId);
    expect(cutRounds).toHaveLength(2);
    expect(getAttempt(db, cutRounds[1].id).failureReason ?? '').toMatch(/^Interrupted:/);
    expect(jobEnd(job.requestId)).toHaveLength(0);
    const writesBefore = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE toolName = 'write_file' AND status = 'succeeded'")!.n;

    const afterRestart = new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
    expect(afterRestart.keepGoingTick()).toHaveLength(1);
    await settled(afterRestart, job.requestId);
    const rounds = roundsOf(job.requestId);
    expect(rounds).toHaveLength(3);
    expect(allParts(20)).toBe(true);
    expect(String(getAttemptContext(db, rounds[2].id).retryGuidance ?? '')).toContain('HANDOVER (written by Pandesh Core');
    // Every part was written exactly once across the restart.
    const writes = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE toolName = 'write_file' AND status = 'succeeded'")!.n;
    expect(writes).toBe(20);
    expect(writes).toBeGreaterThan(writesBefore);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'finished', rounds: 3 });
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) expect(afterRestart.keepGoingTick()).toEqual([]);
    expect(tableCounts()).toBe(before);
  }, 240_000);
});

describe('a restart in the first turn, before it came to any limit', () => {
  const freshRun = () => new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws });
  /** Core goes away at this model step of the first turn. */
  async function cutAt(at: number, inAuto = true, extra?: (step: number) => ScriptedReply | void, ask = 'Write the 6 part files part-01.txt to part-06.txt into this folder.') {
    if (inAuto) auto();
    let cut = false;
    script = partsScript(6, (step) => {
      if (step === at && !cut) {
        cut = true;
        executor.beginShutdown();
        void drainAndSettle({ db, executor, graceMs: 0, unwindMs: 4_000, capabilityInFlight: () => false, gmailInFlight: () => 0 }).finally(() => setQuiescing(false));
      }
      return extra?.(step);
    });
    const job = submit(ask);
    await executor.execute(job.attemptId);
    for (let i = 0; i < 100 && executor.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    setQuiescing(false);
    expect(getAttempt(db, job.attemptId).failureReason ?? '').toMatch(/^Interrupted:/);
    return job;
  }

  it('outside an Auto folder it goes on when it had only looked, and adds no report', async () => {
    fs.writeFileSync(path.join(ws, 'letter.txt'), 'Dear shop'); let step = 0; let cut = false; const seen: string[] = [];
    script = (call) => {
      step += 1; seen.push(userTextOf(call));
      if (step === 1) return { tool: { name: 'read_file', args: { filePath: 'letter.txt' } } };
      if (step === 2 && !cut) { cut = true; executor.beginShutdown(); void drainAndSettle({ db, executor, graceMs: 0, unwindMs: 4_000, capabilityInFlight: () => false, gmailInFlight: () => 0 }).finally(() => setQuiescing(false)); return { tool: { name: 'read_file', args: { filePath: 'letter.txt', offset: 1 } } }; }
      if (step === 3) return { tool: { name: 'read_file', args: { filePath: 'letter.txt' } } };
      return { text: 'The letter greets the shop.' };
    };
    const job = submit('What does letter.txt say?'); await executor.execute(job.attemptId);
    for (let i = 0; i < 100 && executor.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    setQuiescing(false); expect(getAttempt(db, job.attemptId).failureReason ?? '').toMatch(/^Interrupted:/);
    const run = freshRun(); expect(run.keepGoingTick()).toHaveLength(1); expect(run.keepGoingTick()).toEqual([]); await settled(run, job.requestId);
    expect(roundsOf(job.requestId).map((r) => r.status)).toEqual(['failed', 'completed']); expect(seen[seen.length - 1]).toContain('HANDOVER (written by Pandesh Core');
    expect(chatOf(job.conversationId).join('\n')).toContain('greets the shop'); expect(chatOf(job.conversationId).join('\n')).not.toContain('Job report'); expect(jobEnd(job.requestId)).toHaveLength(1);
    const before = tableCounts(); for (let i = 0; i < 300; i += 1) expect(run.keepGoingTick()).toEqual([]); expect(tableCounts()).toBe(before);
  }, 240_000);

  it('it is taken up once by the tick, goes on from where it was, and ends with one report', async () => {
    const job = await cutAt(35);
    expect(roundsOf(job.requestId)).toHaveLength(1);
    expect(allParts(6)).toBe(false);
    const run = freshRun();
    expect(run.keepGoingTick()).toHaveLength(1);
    expect(run.keepGoingTick()).toEqual([]);
    await settled(run, job.requestId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(allParts(6)).toBe(true);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE toolName = 'write_file' AND status = 'succeeded'")!.n).toBe(6);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'finished', rounds: 2 })]);
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) { expect(run.keepGoingTick()).toEqual([]); expect(freshRun().keepGoingTick()).toEqual([]); }
    expect(tableCounts()).toBe(before);
  }, 240_000);

  it('what the person changed before the restart is still known after it', async () => {
    const job = await cutAt(35);
    const said = appendMessage(db, job.conversationId, { role: 'user', content: 'actually put the word blue into the last one', actor: 'user' });
    recordRuntimeEvent(db, { domain: 'attempt', entityId: job.attemptId, eventType: 'attempt_corrected', actor: 'user', metadata: { chars: 44, messageId: said.id, mode: 'steered' } });
    const before = model.calls.length;
    const run = freshRun();
    expect(run.keepGoingTick()).toHaveLength(1);
    await settled(run, job.requestId);
    const told = userTextOf(model.calls[before]);
    expect(told).toContain('SAID BY THE PERSON WHILE IT RAN');
    expect(told).toContain('put the word blue into the last one');
    expect(allParts(6)).toBe(true);
  }, 240_000);

  // Packaged app, 27 Dec 2026: seven of fourteen files were there, and the eighth was held back until the seven "documents of the user" had been read.
  it('what it had written before the restart is its own work, no document it must read first', async () => {
    const job = await cutAt(35, true, (step) => (step === 36 ? { tool: { name: 'list_directory', args: { dirPath: ws } } } : undefined), 'Write the 6 part files part-01.txt to part-06.txt into this folder. Every file in this folder has one line with its number.');
    const run = freshRun(); expect(run.keepGoingTick()).toHaveLength(1); await settled(run, job.requestId);
    expect(allParts(6)).toBe(true);
    expect(db.all("SELECT id FROM runtime_events WHERE eventType = 'write_held_for_source_evidence'")).toEqual([]);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE toolName = 'write_file' AND status = 'succeeded'")!.n).toBe(6);
  });

  // Packaged app, 27 Dec 2026: 120 of 120 pieces done, a last look waited for a yes, Core went away, and the job stayed dead.
  it('a card that the restart took away does not end it; one the person left unanswered does', async () => {
    const job = await cutAt(35);
    const card = (actor: string) => { const id = `appr_${actor.replace(/\W/g, '_')}`; const at = new Date().toISOString();
      db.run("INSERT INTO approvals (id, attemptId, kind, status, summary, requestedAt, resolvedAt, revision) VALUES (?, ?, 'mutation', 'expired', '{}', ?, ?, 2)", [id, job.attemptId, at, at]);
      recordRuntimeEvent(db, { domain: 'approval', entityId: id, eventType: 'approval_expired', actor }); return id; };
    card('core:shutdown'); card('core:boot-reconciliation'); expect(decideJob(db, job.attemptId, { afterRestart: true })).toMatchObject({ action: 'continue' }); expect(roundsLeftBehind(db)).toHaveLength(1);
    card('karkedikha:pi'); expect(decideJob(db, job.attemptId, { afterRestart: true })).toMatchObject({ action: 'none' }); expect(roundsLeftBehind(db)).toEqual([]);
  }, 240_000);

  it('it is left alone outside an Auto folder when it had acted, or when nobody knows how a step ended', async () => {
    const job = await cutAt(6, false); const first = (tool: string, status: string, args = '{}') => db.run('UPDATE tool_invocations SET toolName = ?, status = ?, argsSummary = ? WHERE rowid = (SELECT MIN(rowid) FROM tool_invocations)', [tool, status, args]);
    const decision = () => decideJob(db, job.attemptId, { afterRestart: true }).action;
    // Finished work on files and finished commands do not hold it back; what acts outside, or has no known end, does.
    for (const t of ['write_file', 'copy_file', 'run_checks']) { first(t, 'succeeded', '{"command":"for /L %i in (1,1,9) do @type %i.txt"}'); expect(decision(), t).toBe('continue'); first(t, 'outcome_unknown', '{"command":"node build.mjs"}'); expect(decision(), t).toBe('none'); }
    first('run_checks', 'outcome_unknown', '{"command":"dir"}'); expect(decision()).toBe('continue');
    for (const t of ['gmail_send_draft', 'delete_file', 'create_reminder', 'schedule_task', 'calendar_create_event', 'a_tool_nobody_knows']) { first(t, 'succeeded'); expect(decision(), t).toBe('none'); }
    const before = tableCounts();
    for (let i = 0; i < 50; i += 1) expect(freshRun().keepGoingTick()).toEqual([]);
    expect(tableCounts()).toBe(before);
    expect(roundsOf(job.requestId)).toHaveLength(1);
  }, 240_000);

  it('a turn that had done nothing yet stays as it was', async () => {
    const job = await cutAt(1);
    db.run("UPDATE tool_invocations SET status = 'failed' WHERE attemptId = ?", [job.attemptId]);
    expect(freshRun().keepGoingTick()).toEqual([]);
    expect(roundsOf(job.requestId)).toHaveLength(1);
  }, 240_000);

  it('a job whose hours are over, or that the person wrote after, is not taken up', async () => {
    const job = await cutAt(35);
    const createdAt = getAttempt(db, job.attemptId).createdAt;
    db.run('UPDATE attempts SET createdAt = ? WHERE id = ?', [new Date(Date.now() - JOB_MAX_MS - 1_000).toISOString(), job.attemptId]);
    expect(roundsLeftBehind(db)).toEqual([]);
    db.run('UPDATE attempts SET createdAt = ? WHERE id = ?', [createdAt, job.attemptId]);
    expect(roundsLeftBehind(db)).toHaveLength(1);
    const again = submit('Leave the files, tell me the time.', { conversationId: job.conversationId });
    db.run('UPDATE requests SET createdAt = ? WHERE id = ?', [new Date(Date.now() + 1_000).toISOString(), again.requestId]);
    expect(roundsLeftBehind(db)).toEqual([]);
  }, 240_000);
});

/** One round up to the limit, and Core stops before it decides about the next one: the state between two rounds. */
async function endedBetweenRounds() {
  auto();
  executor = freshExecutor();
  for (const f of fs.readdirSync(ws)) fs.rmSync(path.join(ws, f));
  script = partsScript(14, (step) => { if (step === engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER) executor.beginShutdown(); });
  const job = submit(PARTS_14);
  await executor.execute(job.attemptId);
  expect(roundsOf(job.requestId)).toHaveLength(1);
  model.reset();
  return job;
}

describe('nothing goes on past a Stop, a card or a change', () => {
  it('a Stop between two rounds is kept: no further round, one report, and a second Stop writes nothing', async () => {
    const job = await endedBetweenRounds();
    requestCancelAttempt(db, job.attemptId, { actor: 'client:desktop' }); // the attempt on the screen has already ended
    const written = tableCounts();
    requestCancelAttempt(db, job.attemptId, { actor: 'client:desktop' });
    expect(tableCounts()).toBe(written);
    const later = freshExecutor();
    expect(later.keepGoingTick()).toEqual([]);
    expect(roundsOf(job.requestId)).toHaveLength(1);
    expect(model.calls).toHaveLength(0);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'stopped', rounds: 1 });
    const before = tableCounts();
    for (let i = 0; i < 50; i += 1) { later.keepGoingTick(); requestCancelAttempt(db, job.attemptId, { actor: 'client:desktop' }); }
    expect(tableCounts()).toBe(before);
  }, 120_000);

  it('a Stop on the round before (an old screen) reaches the round that is running', async () => {
    auto();
    let stopped = 0;
    let first = '';
    script = partsScript(40, (step) => {
      if (step !== 150 || stopped) return;
      stopped = model.calls.length;
      const reached: string[] = [];
      expect(requestCancelAttempt(db, first, { actor: 'client:desktop', reached }).id).toBe(first);
      expect(reached).toHaveLength(1);
      for (const id of reached) executor.cancel(id);
    });
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder.');
    first = job.attemptId;
    await executor.execute(first);
    expect(roundsOf(job.requestId).map((r) => r.status)[1]).toBe('cancelled');
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(model.calls.length).toBeLessThanOrEqual(stopped + 2);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'stopped' });
  }, 120_000);

  it('a round that was made before a restart does not start when the person has written meanwhile, or when its time is over', async () => {
    const job = await endedBetweenRounds();
    const made = nextRound(db, job.attemptId)!; // decided and made, and then Core died
    expect(made.status).toBe('created');
    expect(roundsLeftBehind(db)).toEqual([{ attemptId: made.id, state: 'not_started' }]);
    submit('Forget that. What is the capital of France?', { conversationId: job.conversationId });
    const later = freshExecutor();
    expect(later.keepGoingTick()).toEqual([]);
    expect(model.calls).toHaveLength(0);
    expect(getAttempt(db, made.id)).toMatchObject({ status: 'failed', failureReason: 'Not started: you wrote a new message in this chat.' });
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'new_message' });
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) expect(later.keepGoingTick()).toEqual([]);
    expect(tableCounts()).toBe(before);

    const second = await endedBetweenRounds();
    const late = nextRound(db, second.attemptId)!;
    expect(refuseLateStart(db, late.id)).toBe(false);
    expect(refuseLateStart(db, late.id, Date.now() + JOB_MAX_MS)).toBe(true);
    expect(jobEnd(second.requestId)[0]).toMatchObject({ cause: 'time' });
  }, 120_000);

  it('while a card is open nothing goes on: not the round, not a tick, not a second Core', async () => {
    auto();
    let n = 7000;
    script = partsScript(40, (step) => (step === 135 ? { tool: { name: 'run_checks', args: { command: 'del part-01.txt' } } } : step > 135 ? calc(++n) : undefined));
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder, then run the command "del part-01.txt" in the terminal.');
    const run = executor.execute(job.attemptId);
    for (let i = 0; i < 1200 && !listPendingApprovals(db).length; i += 1) await new Promise((r) => setTimeout(r, 25));
    const [card] = listPendingApprovals(db);
    expect(card.attemptId).toBe(roundsOf(job.requestId)[1].id);
    const calls = model.calls.length;
    const before = tableCounts();
    const other = freshExecutor();
    for (let i = 0; i < 20; i += 1) { expect(executor.keepGoingTick()).toEqual([]); expect(other.keepGoingTick()).toEqual([]); await new Promise((r) => setTimeout(r, 25)); }
    expect(nextRound(db, card.attemptId)).toBeUndefined();
    expect(model.calls.length).toBe(calls);
    expect(tableCounts()).toBe(before);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    decline(card);
    await run;
    expect(fs.existsSync(path.join(ws, 'part-01.txt'))).toBe(true);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'card', rounds: 2 });
  }, 120_000);

  it("a card on the chat's own capability anchor counts as open too", async () => {
    const job = await endedBetweenRounds();
    const anchor = createRequest(db, { clientId: 'desktop', currentMessage: 'anchor', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'm38_capability_dispatch', correlationId: job.conversationId, contextPolicy: { includeConversationHistory: false, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false } } as Parameters<typeof createRequest>[1]);
    const carrier = createAttempt(db, { requestId: anchor.id, kind: 'saath_kar', actor: 'test' });
    db.run("INSERT INTO approvals (id, attemptId, kind, status, requestedAt) VALUES ('ap_open', ?, 'mutation', 'pending', ?)", [carrier.id, new Date().toISOString()]);
    expect(decideJob(db, job.attemptId)).toMatchObject({ action: 'end', cause: 'card' });
    db.run("UPDATE approvals SET status = 'approved' WHERE id = 'ap_open'");
    expect(decideJob(db, job.attemptId)).toMatchObject({ action: 'continue', round: 2 });
  }, 120_000);

  it('a job that ends is not handed to a stronger model', async () => {
    auto();
    executor = new Executor(db, new EventBroadcaster(), {
      defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws,
      escalationInventory: async () => [{ name: 'qwen3.8:27b-mtp-q4_K_M', paramsB: 27.3, capabilities: ['completion', 'vision', 'tools', 'thinking'] }],
    });
    let n = 0;
    script = () => calc(++n);
    const job = submit('Create results.txt with the results of adding one to numbers.');
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(db.all<{ m: string }>('SELECT DISTINCT selectedModel AS m FROM attempt_contexts').map((r) => r.m)).toEqual(['fake-model']);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'no_progress' });
  }, 120_000);

  it('a scheduled run is no job of this kind: one turn, as before', async () => {
    auto();
    let n = 0;
    script = () => calc(++n);
    const job = submit('Keep adding one to numbers.', { clientId: 'core:scheduler' });
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE eventType LIKE 'job_%'")!.n).toBe(0);
  }, 120_000);
});

describe('bounds and double work', () => {
  it('a job that makes a little progress in every round ends at the round limit', async () => {
    auto();
    // Each round writes one new file and then runs into the loop guard: always something new, never done.
    const before = () => fs.readdirSync(ws).length;
    let failing = 0;
    script = (call) => {
      const tools = call.messages.filter((m) => m.role === 'tool').length;
      if (tools === 0) { failing += 1; return write(`round-${before() + 1}.txt`, `round ${before() + 1}\n`); }
      return { tool: { name: 'read_file', args: { filePath: `missing-${failing}.txt` } } };
    };
    const job = submit('Collect everything there is into files, one after the other.');
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(JOB_MAX_ROUNDS);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'rounds', rounds: JOB_MAX_ROUNDS });
    const last = roundsOf(job.requestId)[JOB_MAX_ROUNDS - 1].id;
    expect(jobChain(db, last)).toHaveLength(JOB_MAX_ROUNDS);
    // The handover stays in its bound with sixteen rounds behind it, and its last sentence is never cut off.
    const text = renderHandover(collectHandover(db, last), { purpose: 'round', round: 17 });
    expect(text.length).toBeLessThanOrEqual(HANDOVER_MAX_CHARS);
    expect(text).toMatch(/say exactly what exists\.$/);
  }, 120_000);

  it('a command that finished is not run again by a round that forgot it; a check may run, and so may a script that was changed', async () => {
    auto();
    const source = "require('node:fs').appendFileSync('sent.log', 'sent\\n');\n";
    let round2 = false;
    let asked = 0;
    script = partsScript(14, (step, call) => {
      if (step === 1) return write('send.js', source);
      if (step === 2) return { tool: { name: 'run_checks', args: { command: 'node send.js' } } };
      if (!round2 && userTextOf(call).includes('HANDOVER (written by Pandesh Core')) { round2 = true; asked = model.calls.length; return { tool: { name: 'run_checks', args: { command: 'node send.js' } } }; }
    });
    const decider = setInterval(() => { for (const a of listPendingApprovals(db)) { try { answer(a, 'approved'); } catch { /* answered meanwhile */ } } }, 25);
    let job: ReturnType<typeof submit>;
    try { job = submit(`${PARTS_14} Before that write send.js and run the command "node send.js" in the terminal.`); await executor.execute(job.attemptId); } finally { clearInterval(decider); }
    const rounds = roundsOf(job.requestId);
    expect(rounds).toHaveLength(2);
    expect(asked).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(ws, 'sent.log'), 'utf8')).toBe('sent\n');
    expect(eventsOf(rounds[1].id, 'replay_prevented')).toEqual([{ toolName: 'run_checks', policy: 'command-of-an-earlier-round', verdict: 'done', kind: 'done' }]);
    const again = (command: string, round = 1) => repeatedCommandRefusal(db, rounds[round].id, { command })?.kind ?? 'runs';
    expect(again('node send.js')).toBe('done');
    expect(again('node  send.js ')).toBe('done');
    expect(again('node other.js')).toBe('runs'); // never ran
    expect(again('node send.js', 0)).toBe('runs'); // the first turn: as before
    // The script was changed after it ran: that is a new action, as it would be inside one turn.
    const ran = db.get<{ endedAt: string }>("SELECT endedAt FROM tool_invocations WHERE toolName = 'run_checks' AND status = 'succeeded'")!.endedAt;
    db.run("UPDATE tool_invocations SET startedAt = '2000-01-01T00:00:00.000Z', endedAt = '2000-01-01T00:00:00.000Z' WHERE toolName = 'run_checks'");
    expect(again('node send.js')).toBe('runs');
    db.run("UPDATE tool_invocations SET startedAt = ?, endedAt = ? WHERE toolName = 'run_checks'", [ran, ran]);
    // Another folder is another command.
    const inFolder = (workspacePath: string) => repeatedCommandRefusal(db, rounds[1].id, { command: 'node send.js', workspacePath })?.kind ?? 'runs';
    expect(inFolder('other-app')).toBe('runs');
    expect(inFolder('.')).toBe('done');
    expect(inFolder(ws)).toBe('done');
    // Coding: a program runs again after a file it uses was changed, named in the command or not. The 14 texts written since were no reason.
    const wrote = db.get<{ id: string; refs: string }>("SELECT invocationId AS id, refsJson AS refs FROM tool_execution_journal WHERE toolName = 'write_file' AND refsJson LIKE '%part-14%'")!;
    db.run('UPDATE tool_execution_journal SET refsJson = ? WHERE invocationId = ?', [wrote.refs.replaceAll('part-14.txt', 'helper.js'), wrote.id]);
    expect(again('node send.js')).toBe('runs');
    db.run('UPDATE tool_execution_journal SET refsJson = ? WHERE invocationId = ?', [wrote.refs, wrote.id]);
    expect(again('node send.js')).toBe('done');
    // Started once without a recorded end: never by itself, changed script or not. A check with the same history may run.
    for (const [id, command] of [['ti_a', 'node send.js'], ['ti_b', 'npm test']]) db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, 'run_checks', ?, 'outcome_unknown', '2000-01-01T00:00:00.000Z')", [id, rounds[0].id, JSON.stringify({ command })]);
    expect(again('node send.js')).toBe('unknown');
    expect(again('npm test')).toBe('runs');
    expect(again('npm test && node send.js')).toBe('runs'); // another command line: never ran as such
    expect(isCheckOrReadCommand('npm test && node send.js')).toBe(false);
    expect(isCheckOrReadCommand('node -e "send()"')).toBe(false);
    expect(isCheckOrReadCommand('cd app && npx tsc --noEmit')).toBe(true);
  }, 120_000);

  it('two callers at once make one round: ticks and a second start during a round change nothing', async () => {
    auto();
    script = partsScript(14, (step) => {
      if (step !== 130) return;
      const live = lastRound(requestId).id;
      expect(executor.keepGoingTick()).toEqual([]);
      void executor.execute(live);
      expect(nextRound(db, attemptId)).toBeUndefined();
      expect(nextRound(db, live)).toBeUndefined();
    });
    const { attemptId, requestId } = submit(PARTS_14);
    await executor.execute(attemptId);
    expect(roundsOf(requestId)).toHaveLength(2);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE toolName = 'write_file'")!.n).toBe(14);
    expect(chatOf(roundsConversation(requestId)).filter((m) => m.startsWith('**Job report**'))).toHaveLength(1);
  }, 120_000);
});

describe('the handover says what is on record', () => {
  it("a claim in the model's notes that the journal does not back is named, and is not listed as done", async () => {
    auto();
    const claim = 'I created summary.md and all tests pass.';
    const job = await endedBetweenRounds();
    db.run("UPDATE conversation_messages SET content = ? || char(10) || content WHERE conversationId = ? AND role = 'assistant'", [claim, job.conversationId]);
    const next = nextRound(db, job.attemptId)!;
    const text = String(getAttemptContext(db, next.id).retryGuidance);
    expect(text.slice(text.indexOf("THE MODEL'S OWN NOTES"))).not.toContain('checked by Pandesh Core');
    expect(text).toContain("- Core's check after the last round: still missing part-14.txt");
    if (process.env.SHOW_HANDOVER) fs.writeFileSync(process.env.SHOW_HANDOVER, text);
    const part = (from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));
    expect(part('DONE AND PROVEN', "CORE'S CHECK")).not.toContain('summary.md');
    expect(text).toContain('The notes say summary.md was made: Core has no record of a write to it and it is not on disk.');
    expect(text).toContain('The notes say a check passes: Core recorded no check at all in this job.');
    expect(text.indexOf("CORE'S CHECK")).toBeLessThan(text.indexOf("THE MODEL'S OWN NOTES"));
    expect(text).toContain('part-11.txt');
    expect(text).not.toContain('part-12.txt');
    // Records of the job hold ids and numbers, never what the person or the model wrote, and no file names.
    const events = db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType LIKE 'job_%'").map((e) => e.metadata).join('\n');
    expect(events).not.toMatch(/part-|summary|Write the|HANDOVER|pressed/);
  }, 120_000);

  it('a check that passed before the last write is not handed over as passed without a word', async () => {
    auto();
    script = partsScript(14, (step) => (step === 15 ? { tool: { name: 'run_checks', args: { command: 'node --version' } } } : step === 25 ? { tool: { name: 'run_checks', args: { command: 'node not-there.js' } } }
      : step === 18 ? { tool: { name: 'run_checks', args: { command: 'node -e "process.exit(3)"' } } } : step === 20 ? { tool: { name: 'run_checks', args: { command: 'node site.js', timeoutSeconds: 30 } } } : undefined));
    fs.writeFileSync(path.join(ws, 'site.js'), "console.log('http://localhost:4173/'); setTimeout(() => {}, 30_000);"); // a server: up, and nothing that failed or passed
    const decider = setInterval(() => { for (const a of listPendingApprovals(db)) { try { answer(a, 'approved'); } catch { /* answered meanwhile */ } } }, 25);
    const job = submit(`${PARTS_14} Also run the command "node --version" in the terminal.`);
    try { await executor.execute(job.attemptId); } finally { clearInterval(decider); await stopRunningCommands(); }
    const told = String(getAttemptContext(db, roundsOf(job.requestId)[1].id).retryGuidance);
    expect(told).not.toMatch(/check failing now: run_checks node (?:-e|site)/); expect(told.slice(told.indexOf('ended without an error'), told.indexOf('ended without an error') + 400)).not.toContain('site.js'); expect(told).toMatch(/node -e/);
    expect(told).toMatch(/- check failing now: run_checks node not-there\.js — [^\n]*Cannot find module/);
    expect(String(getAttemptContext(db, roundsOf(job.requestId)[1].id).retryGuidance)).toMatch(/node --version \(files were written after it: run it again before relying on it\)/);
  }, 120_000);
});

describe('checked again at every continuation, not only copied', () => {
  /** The context of one attempt with a field changed, as if something else had written it. */
  function tamper(attemptId: string, change: { selectedModel?: string; selectedProvider?: string; workspaceRoot?: string }) {
    const real = attemptContexts.getAttemptContext;
    return vi.spyOn(attemptContexts, 'getAttemptContext').mockImplementation((d, id) => ({ ...real(d, id), ...(id === attemptId ? change : {}) }));
  }

  it.each([['somebody changed the file in round 2: the right text is written back in round 3', true], ['nobody touched it: it is not written again', false]])('a finished file, word for word the same again; %s', async (_name, touched) => {
    auto();
    const file = path.join(ws, 'rule.txt'); const text = 'the right rule\n'; let step = 0; let wrote = 0; let seen = 0;
    const parts = partsScript(27);
    script = (call) => {
      step += 1;
      if (step === 5) return write('rule.txt', text);
      if (step === 130) { expect(fs.readFileSync(file, 'utf8')).toBe(text); if (touched) fs.writeFileSync(file, 'broken\n'); wrote = fs.statSync(file).mtimeMs; }
      if (step === 250) return { tool: { name: 'read_file', args: { filePath: 'rule.txt' } } };
      if (step === 251) { seen = model.calls.length; return write('rule.txt', text); }
      return parts(call);
    };
    const job = submit('Write rule.txt and the 27 part files part-01.txt to part-27.txt into this folder.');
    await executor.execute(job.attemptId);
    const rounds = roundsOf(job.requestId); expect(rounds.length).toBeGreaterThanOrEqual(3);
    const answer = JSON.stringify(model.calls[seen].messages.at(-1));
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    const writes = db.all<{ attemptId: string }>("SELECT attemptId FROM tool_invocations WHERE toolName = 'write_file' AND status = 'succeeded' AND argsSummary LIKE '%rule.txt%'").map((w) => w.attemptId);
    if (touched) { expect(answer).toMatch(/Successfully wrote/); expect(writes).toEqual([rounds[0].id, rounds[2].id]); }
    else { expect(answer).toMatch(/Already in place|Already done/); expect(writes).toEqual([rounds[0].id]); expect(fs.statSync(file).mtimeMs).toBe(wrote); }
  }, 180_000);

  it('another model, another folder or a cloud provider in a later round ends the job, and a round that differs is not made', async () => {
    const job = await endedBetweenRounds();
    const second = nextRound(db, job.attemptId)!;
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [second.id]);
    const goesOn = () => decideJob(db, second.id, { ending: 'step_limit' });
    expect(goesOn()).toMatchObject({ action: 'continue', round: 3 });
    const elsewhere = path.join(ws, 'inside'); fs.mkdirSync(elsewhere); // still inside the Auto folder, and still not the job's folder
    for (const [change, cause] of [[{ selectedModel: 'other:7b' }, 'changed'], [{ workspaceRoot: elsewhere }, 'changed'], [{ selectedProvider: 'openrouter' }, 'cloud'], [{ selectedProvider: 'groq' }, 'cloud'], [{ selectedModel: 'big-model:cloud' }, 'cloud']] as const) {
      const spy = tamper(second.id, change);
      try { expect(goesOn(), JSON.stringify(change)).toMatchObject({ action: 'end', cause }); } finally { spy.mockRestore(); }
    }
    expect(goesOn()).toMatchObject({ action: 'continue' });
  }, 120_000);

  it('a next round that cannot be made closes the job with a word, and no other model takes it over', async () => {
    const job = await endedBetweenRounds();
    const made = vi.spyOn(attempts, 'rerouteAttempt').mockImplementation(() => { throw new Error('disk full'); });
    try {
      expect(nextRound(db, job.attemptId)).toBeUndefined();
      expect(closeJob(db, job.attemptId)).not.toBeNull();
    } finally { made.mockRestore(); }
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'not_made', rounds: 1 })]);
    expect(chatOf(roundsConversation(job.requestId)).at(-1)).toMatch(/could not be started/);
    const before = tableCounts();
    expect(freshExecutor().keepGoingTick()).toEqual([]);
    expect(tableCounts()).toBe(before);
  }, 120_000);

  it('a job the person takes up again after a Stop is not held back by the old Stop or the old hours', async () => {
    const job = await endedBetweenRounds();
    requestCancelAttempt(db, job.attemptId, { actor: 'user' } as Parameters<typeof requestCancelAttempt>[2]); // Stop between two rounds
    expect(closeJob(db, job.attemptId)).not.toBeNull();
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'stopped' })]);
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'Partly done: part-14.txt is missing', createdAt = '2000-01-01T00:00:00.000Z' WHERE id = ?", [job.attemptId]);
    const again = attempts.retryAttempt(db, { predecessorAttemptId: job.attemptId, actor: 'user' });
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [again.id]);
    expect(decideJob(db, again.id, { ending: 'step_limit' })).toMatchObject({ action: 'continue' });
    requestCancelAttempt(db, again.id, { actor: 'user' } as Parameters<typeof requestCancelAttempt>[2]);
    db.run('UPDATE attempts SET cancelRequestedAt = ? WHERE id = ?', [new Date().toISOString(), again.id]);
    expect(decideJob(db, again.id, { ending: 'step_limit' })).toEqual({ action: 'none' }); // a new Stop still ends it, as it ends any first turn
  }, 120_000);

  it('a cloud run the person allowed is not continued by itself', async () => {
    auto();
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    const { attempt } = submitRequest(db, {
      clientId: 'desktop', currentMessage: PARTS_14, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: ws,
      requestedProvider: 'openrouter', selectedProvider: 'openrouter', requestedModel: 'some/model:free', selectedModel: 'some/model:free',
      toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'c-cloud',
    } as Parameters<typeof submitRequest>[1]);
    expect(decideJob(db, attempt.id, { ending: 'step_limit' })).toEqual({ action: 'none' });
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attempt.id]);
    for (const eventType of ['step_ceiling_reached', 'turn_unfinished']) recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt.id, eventType, actor: 'test', metadata: {} });
    expect(nextRound(db, attempt.id)).toBeUndefined();
  });

  it('a round whose model fails is not taken over by another model or the cloud', async () => {
    auto();
    let asked = 0;
    executor = new Executor(db, new EventBroadcaster(), { defaultModel: 'fake-model', dataDir: dir, defaultWorkingDirectory: ws, rerouteEnvironment: async () => { asked += 1; return undefined; } });
    let broken = false;
    script = partsScript(40, (step) => { if (step === 130) broken = true; if (broken) return { status: 500, body: 'model crashed' }; });
    const job = submit('Write the 40 part files part-01.txt to part-40.txt into this folder.');
    await executor.execute(job.attemptId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(lastRound(job.requestId).status).toBe('failed');
    expect(asked).toBe(0);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'failed', rounds: 2 })]);
  }, 120_000);

  it('a permission withdrawn between two rounds, also while Core was down, ends the job', async () => {
    const job = await endedBetweenRounds();
    auto(false);
    auto(true); // a new permission is not the one the job was given
    expect(freshExecutor().keepGoingTick()).toEqual([]);
    expect(model.calls).toHaveLength(0);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'permission_ended' })]);
  }, 120_000);

  it('Stop-all between two rounds holds the job too', async () => {
    const job = await endedBetweenRounds();
    LocalAutonomySecurityKernel.getInstance(db).getSafeModeManager().enterSafeMode({ reason: 'test stop', actor: 'host:jarvis' });
    expect(freshExecutor().keepGoingTick()).toEqual([]);
    expect(model.calls).toHaveLength(0);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'stopped' })]);
  }, 120_000);

  it('a job is taken up after two restarts, not after a third', async () => {
    const job = await endedBetweenRounds();
    let last = job.attemptId;
    for (let i = 1; i <= 3; i += 1) {
      last = nextRound(db, last, { afterRestart: true })!.id;
      db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: Pandesh was closed while this task was running.' WHERE id = ?", [last]);
      expect(nextRound(db, last), 'only the tick after a start decides').toBeUndefined();
      db.run('UPDATE runtime_events SET metadata = json_set(metadata, \'$.progress\', 1) WHERE eventType = ?', [JOB_CONTINUED_EVENT]); // each of them had done something
    }
    expect(freshExecutor().keepGoingTick()).toEqual([]);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'restarts' })]);
  }, 120_000);

  it('a job that gets something done between the restarts is taken up six times, not a seventh', async () => {
    const job = await endedBetweenRounds();
    let last = job.attemptId;
    for (let i = 1; i <= 7; i += 1) {
      const next = nextRound(db, last, { afterRestart: true });
      expect(next, `restart ${i - 1}`).toBeDefined(); last = next!.id;
      const step = startToolInvocation(db, { attemptId: last, toolName: 'write_file', argsSummary: { filePath: `new-${i}.txt`, content: String(i) }, actor: 'test' });
      completeToolInvocation(db, step.id, { actor: 'test', status: 'succeeded', exitCode: 0, result: { text: 'Written.' } });
      db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: Pandesh was closed while this task was running.' WHERE id = ?", [last]);
    }
    expect(freshExecutor().keepGoingTick()).toEqual([]);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'restarts' })]);
  }, 120_000);

  it('eight hours count from the first round, whatever was restarted in between', async () => {
    const job = await endedBetweenRounds();
    db.run('UPDATE attempts SET createdAt = ? WHERE id = ?', [new Date(Date.now() - JOB_MAX_MS + 60_000).toISOString(), job.attemptId]);
    const made = nextRound(db, job.attemptId)!; // one minute is left: the round is made, and Core stops
    db.run('UPDATE attempts SET createdAt = ? WHERE id = ?', [new Date(Date.now() - JOB_MAX_MS - 1_000).toISOString(), job.attemptId]);
    expect(freshExecutor().keepGoingTick()).toEqual([]); // the start is over a minute later
    expect(getAttempt(db, made.id).failureReason).toMatch(/^Not started: it ran for 8 hours/);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'time', rounds: 2 })]);
  }, 120_000);

  it('a round that ends while work it started is still running is not a round without progress', async () => {
    auto();
    let n = 0;
    script = () => calc(++n);
    const now = new Date().toISOString();
    const job = submit('Start the long render, and wait for it.');
    const rounds: number[] = [];
    script = () => {
      if (n === 0) db.run("INSERT INTO missions (id, conversationId, parentAttemptId, clientId, objective, status, createdAt, updatedAt) VALUES ('m_long', ?, ?, 'desktop', 'render', 'running', ?, ?)", [job.conversationId, job.attemptId, now, now]);
      rounds.push(roundsOf(job.requestId).length);
      if (rounds[rounds.length - 1] === 3) db.run("UPDATE missions SET status = 'completed' WHERE id = 'm_long'"); // it ends in the third round
      return calc(++n);
    };
    await executor.execute(job.attemptId);
    // Two quiet rounds while it ran did not end the job; after its end two quiet rounds do.
    expect(roundsOf(job.requestId)).toHaveLength(4);
    expect(jobEnd(job.requestId)).toEqual([expect.objectContaining({ cause: 'no_progress', rounds: 4 })]);
  }, 120_000);

  it('done, failed and unverified stand under headings of their own, and an uncertain step is not listed as done or as open work', async () => {
    const job = await endedBetweenRounds();
    const at = new Date().toISOString();
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES ('ti_mail', ?, 'gmail_send_draft', ?, 'outcome_unknown', ?)", [job.attemptId, JSON.stringify({ to: ['a@example.com'], subject: 'Offer' }), at]);
    const text = renderHandover(collectHandover(db, job.attemptId), { purpose: 'round', round: 2 });
    const section = (name: string) => text.split('\n\n').find((p) => p.startsWith(name)) ?? '';
    expect(section('UNVERIFIED')).toContain('Offer');
    expect(section('DONE AND PROVEN')).not.toContain('Offer');
    expect(section('OPEN')).not.toContain('Offer');
    // And the call itself stays refused in the next round: uncertain is never done again by itself.
    const next = nextRound(db, job.attemptId)!;
    expect(findPriorTwin(db, next.id, 'gmail_send_draft', { subject: 'Offer', to: ['a@example.com'] }, ws)).toMatchObject({ kind: 'unknown' });
  }, 120_000);
});

describe('ordinary chats', () => {
  it('a new message after finished work in an Auto folder is told nothing extra', async () => {
    auto();
    script = partsScript(1);
    const first = submit('Write part-01.txt into this folder.');
    await executor.execute(first.attemptId);
    model.reset();
    script = () => ({ text: 'Paris.' });
    for (const message of ['Now list what is in this folder and read part-01.txt.', 'continue']) {
      const next = submit(message, { conversationId: first.conversationId });
      await executor.execute(next.attemptId);
      expect(eventsOf(next.attemptId, 'earlier_work_carried')).toHaveLength(0);
      expect(roundsOf(next.requestId)).toHaveLength(1);
    }
    expect(model.calls.length).toBeGreaterThan(0);
    for (const call of model.calls) expect(JSON.stringify(call.messages) + call.system).not.toMatch(/HANDOVER|EARLIER WORK/);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE eventType LIKE 'job_%'")!.n).toBe(0);
    expect(chatOf(first.conversationId).some((m) => m.includes('Job report'))).toBe(false);
  }, 120_000);

  it('"continue" after a turn that hit the limit gets the handover; another message does not', async () => {
    let n = 0;
    script = () => calc(++n);
    const first = submit('Keep adding one to numbers, one at a time.');
    await executor.execute(first.attemptId);
    model.reset();
    script = () => ({ text: 'All right.' });
    const go = submit('continue please', { conversationId: first.conversationId });
    const about = (message: string) => carriedWork(db, { attemptId: go.attemptId, conversationId: first.conversationId, message });
    expect(about('What is the capital of France?')).toBeNull();
    expect(about('Resume for a nurse, please')).toBeNull();
    expect(about('continue')!.tokens).toBeLessThanOrEqual(HANDOVER_MAX_CHARS / 4);
    await executor.execute(go.attemptId);
    expect(eventsOf(go.attemptId, 'earlier_work_carried')).toHaveLength(1);
    expect(userTextOf(model.calls[0])).toContain('The person asks to go on with the job below');
  }, 120_000);

  it('only a message that asks to go on with the same work counts as "continue"', () => {
    for (const yes of ['continue', 'Continue.', 'ok, go on please', 'keep going', 'please continue with it', 'carry on where you left off', 'finish the rest', 'weiter', 'mach weiter bitte', 'continue until it is done']) expect(asksToGoOn(yes), yes).toBe(true);
    for (const no of ['resume for a nurse', 'continue the story with a dragon', 'go ahead and delete the folder', 'finish my essay about Rome', 'Do not continue', 'what does continue do in C?', '']) expect(asksToGoOn(no), no).toBe(false);
  });
});

describe('the local model goes away in the middle of a job', () => {
  const WAITS = /The local model is not answering/;
  /** Ten good steps (one part file is written), then the server refuses every call while `away.now` is true. */
  const away = { now: false };
  const awayAfter = (steps: number) => { away.now = false; return partsScript(3, (step) => { if (step === steps + 1) away.now = true; return away.now ? { status: 503 } : undefined; }); };
  const waiting = (now?: number) => jobsWaiting(db, now);
  const quiet = async (run: RuntimeExecutor) => { for (let i = 0; i < 600 && run.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 25)); };

  it('waits, says so once, writes nothing while it waits (also after a restart), and goes on when the model is back', async () => {
    auto();
    script = awayAfter(12);
    const job = submit('Write the 3 part files part-01.txt to part-03.txt into this folder.');
    await executor.execute(job.attemptId);
    expect(getAttempt(db, job.attemptId).status).toBe('failed');
    expect(roundsOf(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)).toHaveLength(0);
    expect(eventsOf(job.attemptId, JOB_WAITING_EVENT)).toHaveLength(1);
    const said = chatOf(job.conversationId);
    expect(said.filter((m) => WAITS.test(m))).toHaveLength(1);
    expect(said.join('\n')).toContain('Pandesh goes on with it by itself when the model answers again.');
    expect(said.join('\n')).not.toContain('Ask me to continue');

    executor.beginShutdown();
    const run = freshExecutor();
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) { expect(run.keepGoingTick()).toEqual([]); expect(run.waitingJobsTick()).toEqual([]); }
    expect(tableCounts()).toBe(before);

    away.now = false;
    script = partsScript(3);
    const later = waiting()[0].untilMs + 1_000;
    expect(run.waitingJobsTick(later)).toHaveLength(1);
    expect(run.waitingJobsTick(later)).toEqual([]); // it is running: not started twice
    await settled(run, job.requestId);
    expect(roundsOf(job.requestId)).toHaveLength(2);
    expect(allParts(3)).toBe(true);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'finished' });
    expect(waiting(later)).toEqual([]);
    const after = tableCounts();
    for (let i = 0; i < 300; i += 1) { run.keepGoingTick(); run.waitingJobsTick(later + 86_400_000 * (i % 2)); }
    expect(tableCounts()).toBe(after);
    run.beginShutdown();
  }, 120_000);

  it('what an earlier round only read is no result of the job: a link in it that leads nowhere is not missing', async () => {
    auto();
    fs.writeFileSync(path.join(ws, 'guide.md'), 'See [the licence](LICENSE) and [the docs](doc/setup.md).\n');
    let step = 0; away.now = false;
    script = () => { step += 1; if (step === 1) return { tool: { name: 'read_file', args: { filePath: 'guide.md' } } }; if (step === 2) return { tool: { name: 'read_file', args: { filePath: 'nowhere.md' } } }; if (step === 3) return write('card.md', 'The guide names a licence.\n'); return { status: 503 }; };
    const job = submit('Write card.md about guide.md and then done.md with the word done.');
    await executor.execute(job.attemptId);
    script = () => (fs.existsSync(path.join(ws, 'done.md')) ? { text: 'card.md and done.md are there.' } : write('done.md', 'done\n'));
    executor.waitingJobsTick(waiting()[0].untilMs + 1_000);
    await settled(executor, job.requestId);
    expect(lastRound(job.requestId).status).toBe('completed');
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'finished' });
    const report = chatOf(job.conversationId).find((m) => m.startsWith('**Job report**'))!;
    expect(report).toContain('**Still open:** nothing');
    expect(report).not.toMatch(/LICENSE|setup\.md|nowhere\.md|\$bytes/);
    executor.beginShutdown();
  }, 60_000);

  it('gives up after the last try, with one report and one notice', async () => {
    auto();
    script = awayAfter(12);
    const job = submit('Write the 3 part files part-01.txt to part-03.txt into this folder.');
    await executor.execute(job.attemptId);
    let tries = 1;
    for (; tries < 20 && waiting().length; tries += 1) { executor.waitingJobsTick(waiting()[0].untilMs + 1_000); await quiet(executor); }
    expect(tries).toBe(MODEL_AWAY_MINUTES.length + 1);
    expect(roundsOf(job.requestId)).toHaveLength(MODEL_AWAY_MINUTES.length + 1);
    expect(jobEnd(job.requestId)).toHaveLength(1);
    expect(jobEnd(job.requestId)[0]).toMatchObject({ cause: 'model_away' });
    const chat = chatOf(job.conversationId);
    expect(chat.filter((m) => WAITS.test(m))).toHaveLength(1);
    expect(chat.filter((m) => m.startsWith('**Job report**'))).toHaveLength(1);
    executor.beginShutdown();
  }, 120_000);

  it.each([
    ['a new message', (j: { conversationId: string }) => { submit('Leave it, thanks.', { conversationId: j.conversationId }); }],
    ['Auto switched off', () => { auto(false); }],
  ])('%s ends the waiting: nothing starts, and it is not looked at again', async (_name, change) => {
    auto();
    script = awayAfter(12);
    const job = submit('Write the 3 part files part-01.txt to part-03.txt into this folder.');
    await executor.execute(job.attemptId);
    const later = waiting()[0].untilMs + 1_000;
    change(job);
    expect(executor.waitingJobsTick(later)).toEqual([]);
    expect(waiting(later)).toEqual([]);
    const before = tableCounts();
    for (let i = 0; i < 300; i += 1) { expect(executor.waitingJobsTick(later)).toEqual([]); expect(executor.keepGoingTick()).toEqual([]); }
    expect(tableCounts()).toBe(before);
    expect(roundsOf(job.requestId)).toHaveLength(1);
    executor.beginShutdown();
  }, 60_000);

  it('only a server that is gone counts, not a call it could not do', () => {
    for (const gone of ['scripted 503', 'fetch failed', 'connect ECONNREFUSED 127.0.0.1:18080', 'no healthy upstream', 'terminated']) expect(callFailedByOutage(gone)).toBe(true);
    for (const other of ['', undefined, '400 request exceeds the available context size', 'model "x" not found', 'HTTP 500 invalid tool call']) expect(callFailedByOutage(other)).toBe(false);
  });

  it('outside an Auto folder nothing waits: the turn ends as before', async () => {
    let n = 0;
    script = () => (++n > 5 ? { status: 503 } : calc(n));
    const job = submit('Keep adding one to numbers, one at a time.');
    await executor.execute(job.attemptId);
    expect(waiting()).toEqual([]);
    const said = chatOf(job.conversationId).join('\n');
    expect(said).not.toMatch(WAITS);
    expect(said).toContain('Ask me to continue, or to try again.');
  }, 60_000);
});
