/**
 * A command that a restart cut off half way, through the real executor, step limit and confined runner; only the model is scripted.
 * (Dry run 2026-12-23: the job was never allowed to repeat "node check.mjs 50", and ended "without progress".)
 */
import { configureConfinedRunner, defaultCscPath, resetConfinedRunnerForTests } from '../runtime/confinedRunner';
import { setConfinedRunnerProbe } from '../domain/permissionModes';
import { staysOffTheNetwork } from '../runtime/heldCommand';
import { rerouteAttempt } from '../domain/attempts';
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
import { JOB_CONTINUED_EVENT, JOB_ENDED_EVENT, JOB_MAX_MS, JOB_MAX_ROUNDS, JOB_ROUND_EVENT, asksToGoOn, carriedWork, closeJob, decideJob, nextRound, refuseLateStart, repeatedCommandRefusal, roundProgress, roundsLeftBehind } from '../runtime/keepGoing';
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

let runnerDir = '';
beforeAll(async () => {
  runnerDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-cutoff-')));
  const status = await configureConfinedRunner({ dataDir: path.join(runnerDir, 'data') }); expect(status, status.reason).toMatchObject({ available: true });
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Executor = (await import('../runtime/executor')).RuntimeExecutor;
  engine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
  resetConfinedRunnerForTests(); setConfinedRunnerProbe(() => false); fs.rmSync(runnerDir, { recursive: true, force: true });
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
  setConfinedRunnerProbe(() => true);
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

const lastRound = (requestId: string) => { const r = roundsOf(requestId); return r[r.length - 1]; };

async function settled(run: RuntimeExecutor, requestId: string): Promise<void> {
  for (let i = 0; i < 1200; i += 1) {
    const last = lastRound(requestId);
    if (run.activeCount() === 0 && ['completed', 'failed', 'cancelled'].includes(last.status) && !roundsLeftBehind(db).length) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the job did not settle');
}


const canRun = process.platform === 'win32' && fs.existsSync(defaultCscPath());
const SLOW = "import fs from 'node:fs';\nfs.appendFileSync('runs.log', 'x\\n');\nif (fs.existsSync('hold')) await new Promise((r) => setTimeout(r, 60_000));\nconsole.log('looked at everything');\n";
const starts = () => { try { return fs.readFileSync(path.join(ws, 'runs.log'), 'utf8').split('x').length - 1; } catch { return 0; } };

/**
 * A job that runs `command` in its second round, again and again until it hears that it passed, and a Core that is cut off while it runs (`cuts`
 * times). Returns what the model heard about the command, in order.
 */
async function cutOff(command: string, cuts: number, before: () => void = () => {}) {
  auto(); fs.writeFileSync(path.join(ws, 'hold'), ''); fs.writeFileSync(path.join(ws, 'slow.mjs'), SLOW); before();
  const heard: string[] = []; let passed = false; const parts = partsScript(14); let asked = false;
  script = (call) => {
    const last = call.messages.at(-1) as { role: string; content: unknown };
    if (asked && last.role === 'tool') { heard.push(String(last.content)); if (/looked at everything/.test(String(last.content))) passed = true; }
    asked = false;
    if (!passed && model.calls.length > engine.PI_MAX_MODEL_CALLS_IN_AUTO_FOLDER) { asked = true; return { tool: { name: 'run_checks', args: { command, workspacePath: ws } } }; }
    return parts(call);
  };
  const job = submit(PARTS_14 + ' Then run the command in the terminal.');
  let running = executor; let work: Promise<unknown> = executor.execute(job.attemptId);
  for (let cut = 1; cut <= cuts; cut += 1) {
    for (let i = 0; i < 1200 && starts() < cut; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(starts()).toBe(cut);
    if (cut === cuts && cuts < 3) fs.rmSync(path.join(ws, 'hold'));
    running.beginShutdown(); await drainAndSettle({ db, executor: running, graceMs: 0, unwindMs: 4_000, capabilityInFlight: () => false, gmailInFlight: () => 0 }).finally(() => setQuiescing(false));
    await work.catch(() => undefined); for (let i = 0; i < 100 && running.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    running = freshExecutor(); running.keepGoingTick(); work = Promise.resolve();
  }
  await settled(running, job.requestId);
  return { heard, job, rounds: roundsOf(job.requestId), end: jobEnd(job.requestId)[0], report: chatOf(job.conversationId).at(-1)!, all: (type: string) => roundsOf(job.requestId).flatMap((r) => eventsOf(r.id, type)) };
}

(canRun ? describe : describe.skip)('a command that was cut off', () => {
  it('runs again when it is held in the folder and off the network, and the job goes on to its end', async () => {
    const r = await cutOff('node slow.mjs', 1);
    expect(starts()).toBe(2);
    expect(r.heard.at(-1)).toMatch(/Check passed with output:[^]*looked at everything/);
    expect(r.all('interrupted_command_repeated')).toHaveLength(1);
    expect(r.end).toMatchObject({ cause: 'finished' });
    // Later it is an ordinary finished command again: done, not cut off.
    expect(repeatedCommandRefusal(db, r.rounds.at(-1)!.id, { command: 'node slow.mjs' })?.kind ?? 'runs').toBe('runs');
  }, 240_000);

  it('does not run again when it lies outside the folder; the model hears what to do, and the job names what it is stuck over', async () => {
    const outside = path.join(dir, 'other'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'slow.mjs'), SLOW);
    const r = await cutOff('node ../other/slow.mjs', 1);
    expect(starts()).toBe(1);
    expect(r.heard[0]).toMatch(/It is not run again in these words\. Do this instead: 1\) look at what "node \.\.\/other\/slow\.mjs" should have left behind/);
    expect(r.end).toMatchObject({ cause: 'command_stuck' });
    expect(r.report).toMatch(/stuck over one command: "node \.\.\/other\/slow\.mjs" was cut off by a restart/);
    expect(r.report).not.toMatch(/brought nothing new/);
  }, 240_000);

  it('does not run again when code in the folder can reach the network', async () => {
    const r = await cutOff('node slow.mjs', 1, () => fs.writeFileSync(path.join(ws, 'send.mjs'), "await fetch('http://127.0.0.1:9/');\n"));
    expect(starts()).toBe(1); expect(r.end).toMatchObject({ cause: 'command_stuck' });
  }, 240_000);

  it('cut off every time, it is repeated twice, and then the job ends and says which command it was', async () => {
    const r = await cutOff('node slow.mjs', 3);
    expect(starts()).toBe(3);
    expect(r.end).toMatchObject({ cause: 'restarts' });
    expect(r.report).toMatch(/Stuck: the command "node slow\.mjs" was cut off 3 times before it ended/);
    // Whoever asks for it after that hears the same, and it does not start.
    const next = createAttemptAfter(r.rounds.at(-1)!.id);
    expect(repeatedCommandRefusal(db, next, { command: 'node slow.mjs' })).toMatchObject({ kind: 'stuck', reason: expect.stringMatching(/cut off 3 times before it ended, so it is not started again/) });
  }, 300_000);
});

/** A further round of the same job, as if somebody had taken it up once more. */
function createAttemptAfter(id: string): string {
  const c = getAttemptContext(db, id);
  const next = rerouteAttempt(db, { predecessorAttemptId: id, actor: 'test', provider: c.selectedProvider, model: c.selectedModel, fingerprint: 'job_round', reason: 'test', rerouteIndex: 9, continuesUnfinishedTurn: true, guidance: 'g', sameSelection: true } as Parameters<typeof rerouteAttempt>[1]);
  recordRuntimeEvent(db, { domain: 'attempt', entityId: next.id, eventType: JOB_ROUND_EVENT, actor: 'test', metadata: {} });
  return next.id;
}

describe('what counts as staying off the network', () => {
  const put = (name: string, text: string) => { fs.mkdirSync(path.dirname(path.join(ws, name)), { recursive: true }); fs.writeFileSync(path.join(ws, name), text); };
  const ok = (command: string) => staysOffTheNetwork(command, ws, ws);
  it('a script of the folder with local modules only', () => {
    put('check.mjs', "import fs from 'node:fs'; import zlib from 'node:zlib';\nconst { rule } = await import('./src/' + process.argv[2]);\nconsole.log(rule(fs.readdirSync('.').length));\n"); put('src/a.mjs', "export const rule = (x) => x;\n"); put('sum.py', 'import json, math\nfrom helper import add\nprint(add(1, 2))\n'); put('helper.py', 'def add(a, b):\n    return a + b\n');
    for (const c of ['node check.mjs 50', 'node ./check.mjs all', 'python sum.py', 'cd src && node ../check.mjs a.mjs', 'node "check.mjs" 5 > out.txt']) expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
    for (const c of ['node -e "1"', 'node missing.mjs', 'node ../x.mjs', 'npm run send', 'curl https://example.org', 'node check.mjs https://example.org', 'powershell -File a.ps1', 'node check.mjs && send.exe', 'echo hi', 'type \\\\server\\share\\a.txt', 'node %X%.mjs']) expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
  });
  it.each([['fetch', "await fetch(u);"], ['a network module', "import h from 'node:https';"], ['require of one', "const n = require('net');"], ['another program', "import { execFile } from 'node:child_process';"], ['a package nobody has read', "import axios from 'axios';"], ['a name that is only known later', 'await import(name);'], ['a share', "fs.readFileSync('\\\\\\\\server\\\\x');"]])('not with %s in any code of the folder', (_n, code) => {
    put('check.mjs', "console.log(1);\n"); expect(ok('node check.mjs')).toBe(true); put('lib/other.mjs', code + '\n'); expect(ok('node check.mjs')).toBe(false);
  });
  it.each(['import requests', 'import os\nos.system("x")', 'from urllib import request', 'import socket'])('nor in Python: %s', (code) => { put('a.py', code + '\n'); expect(ok('python a.py')).toBe(false); });
});
