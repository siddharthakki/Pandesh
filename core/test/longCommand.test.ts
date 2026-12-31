/**
 * A command that hits its time: the model is told what it printed, that a server never ends by itself and how to give it more time;
 * in a conversation it goes on in the background under an id, is never started a second time, and is ended by command_stop, by
 * Stop-all, by its last limit and by the end of the app, and only it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import * as longCommand from '../runtime/longCommand';

type Engine = typeof import('../runtime/piAgentEngine');
interface ModelCall { tools: string[]; messages: Array<{ role: string; content: unknown }> }
type Step = { name: string; args: Record<string, unknown> } | ((lastResult: string) => { name: string; args: Record<string, unknown> });

let engine: Engine;
let server: http.Server;
let previousUrl: string | undefined;
let modelCalls: ModelCall[] = [];
let plan: Step[] = [];
/** GitHub's Windows machine needs seconds to start or to end a program: twice in a row a test here was red for that alone (26 Dec 2026). */
const SLOW = process.env.CI ? 6 : 1;
const textOf = (content: unknown): string => (typeof content === 'string' ? content : JSON.stringify(content));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      const payload = JSON.parse(body);
      const call: ModelCall = { messages: payload.messages.filter((m: any) => m.role !== 'system' && m.role !== 'developer'), tools: (payload.tools ?? []).map((t: any) => t.function.name) };
      modelCalls.push(call);
      const frame = (message: Record<string, unknown>, done: boolean) => res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
      const last = call.messages[call.messages.length - 1];
      const step = plan.shift();
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (step) { const s = typeof step === 'function' ? step(textOf(last.content)) : step; frame({ tool_calls: [{ function: { name: s.name, arguments: s.args } }] }, false); }
      else frame({ content: 'The program is running.' }, false);
      frame({}, true);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  engine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await new Promise<void>((r) => server.close(() => r()));
});

let dir: string;
let ws: string;
let db: CoreDatabase;
let approver: NodeJS.Timeout;
let cards = 0;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-long-')));
  ws = path.join(dir, 'work');
  fs.mkdirSync(ws);
  // A server: it prints that it is ready and writes its process id down. It never ends within a test; should the test run itself be
  // killed, it is gone after a minute.
  fs.writeFileSync(path.join(ws, 'server.js'), "const fs = require('fs'); fs.appendFileSync('pids.txt', process.pid + '\\n'); console.log('ready on 5123'); setTimeout(() => {}, 60_000);");
  fs.writeFileSync(path.join(ws, 'build.js'), "console.log('step one'); setTimeout(() => { console.log('build done'); }, " + 4_000 * SLOW + ");");
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  LocalAutonomySecurityKernel.setInstance(null);
  modelCalls = []; plan = []; cards = 0;
  approver = setInterval(() => {
    for (const a of listPendingApprovals(db)) {
      try {
        resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' } as never);
        cards += 1;
      } catch { /* the next tick tries again */ }
    }
  }, 50);
});
afterEach(async () => {
  clearInterval(approver);
  await longCommand.stopRunningCommands();
  // Whatever a test did: no process it started is left.
  const left = pids().filter(alive);
  for (const pid of left) process.kill(pid);
  LocalAutonomySecurityKernel.setInstance(null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  expect(left, 'processes left behind by the test').toEqual([]);
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond: () => boolean, ms = process.env.CI ? 30_000 : 15_000) { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return cond(); }
const pids = (): number[] => { try { return fs.readFileSync(path.join(ws, 'pids.txt'), 'utf8').trim().split('\n').map(Number); } catch { return []; } };
const idIn = (text: string): string => /cmd_[0-9a-f]+/.exec(text)?.[0] ?? 'no-id';

async function turn(text: string, conversationId = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'c' }).id) {
  modelCalls = [];
  appendMessage(db, conversationId, { role: 'user', content: text, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId, currentMessage: text, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `t_${Math.random()}` } as never);
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 't', actor: 't' });
  await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId, prompt: text, currentMessage: text, fenceToken: fence.token, model: 'fake-model', dataDir: dir, workspaceRoot: ws } as never);
  const results = modelCalls.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => textOf(m.content));
  return { conversationId, results, calls: modelCalls.slice() };
}

describe('through the real turn', () => {
  it('a server goes on under an id, is not started twice, can be looked at and stopped, and asked for one card', async () => {
    const run = { name: 'run_checks', args: { command: 'node server.js', timeoutSeconds: 3 } };
    let id = '';
    plan = [run, (r) => { id = idIn(r); return { name: 'run_checks', args: { command: 'node  server.js', timeoutSeconds: 60 } }; }, () => ({ name: 'command_status', args: { id } }), () => ({ name: 'command_stop', args: { id } }), () => ({ name: 'command_status', args: { id } })];
    const t = await turn('Run the command node server.js in the terminal');
    const [first, second, look, stop, after] = t.results;
    expect(first).toMatch(/STILL RUNNING after 3 s/);
    expect(first).toContain('ready on 5123');
    expect(first).toMatch(/server .*never ends by itself/i);
    expect(first).toContain(`command_status {"id":"${id}"}`);
    expect(second).toMatch(/^"?Not run: .*already running/);
    expect(second).toContain(id);
    expect(look).toContain('still running');
    expect(look).toContain('ready on 5123');
    expect(stop).toMatch(/stopped/i);
    expect(after).toMatch(/stopped/i);
    expect(pids()).toHaveLength(1);
    expect(await until(() => !alive(pids()[0]))).toBe(true);
    expect(cards).toBe(1);
    expect(t.calls[0].tools).not.toContain('command_status'); // offered only once something runs
    expect(t.calls[1].tools).toEqual(expect.arrayContaining(['command_status', 'command_stop']));
  }, 60_000);

  it('a server that says where it is counts as up at once: no failure, no second one, and no check that passed', async () => {
    fs.writeFileSync(path.join(ws, 'site.js'), "const fs = require('fs'); fs.appendFileSync('pids.txt', process.pid + '\\n'); console.log('  \\u001b[32mLocal\\u001b[39m:   \\u001b[36mhttp://localhost:\\u001b[1m4173\\u001b[22m/\\u001b[39m'); setTimeout(() => {}, 60_000);");
    const run = { name: 'run_checks', args: { command: 'node site.js', timeoutSeconds: 50 } }; let id = '';
    plan = [run, (r) => { id = idIn(r); return run; }, () => ({ name: 'command_stop', args: { id } }), run];
    const from = Date.now(); const t = await turn('Run the command node site.js in the terminal'); const [first, second, , again] = t.results;
    expect(Date.now() - from).toBeLessThan(40_000); // not the 50 seconds of the command
    expect(first).toMatch(/^"?SERVER RUNNING as cmd_/); expect(first).toContain('http://localhost:4173/'); expect(first).not.toMatch(/fail/i);
    expect(second).toMatch(/^"?SERVER RUNNING as cmd_.*not started/); expect(second).toContain(id); expect(again).toMatch(/^"?SERVER RUNNING as cmd_/); expect(idIn(again)).not.toBe(id); expect(pids()).toHaveLength(2);
    const facts = db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType = 'final_verification_recorded'").map((r) => r.metadata).join(); expect(facts).toContain('"passed":true'); expect(facts).not.toMatch(/could not do it/);
  }, 90_000);

  it('the address of a server is read from what it printed, and not for a test or a build', () => {
    const at = longCommand.serverAddress;
    expect(at('npx vite preview', '  Local:   http://localhost:4173/')).toBe('http://localhost:4173/'); expect(at('python -m http.server 8000', 'Serving HTTP on :: port 8000 (http://[::]:8000/) ...')).toMatch(/^http:\/\/127\.0\.0\.1:8000\/?$/);
    expect(at('node server.js', 'Listening on http://0.0.0.0:3000')).toBe('http://127.0.0.1:3000'); expect(at('npx playwright test', 'http://localhost:4173/')).toBeNull(); expect(at('npm run build', 'http://localhost:4173/')).toBeNull(); expect(at('node a.js', 'see https://example.com/')).toBeNull();
  });

  it('a build that needs longer ends in the background, and its end is seen; the next message knows what still runs', async () => {
    plan = [{ name: 'run_checks', args: { command: 'node build.js', timeoutSeconds: SLOW } }, (r) => ({ name: 'command_status', args: { id: idIn(r), waitSeconds: 30 } })];
    const t = await turn('Run the command node build.js in the terminal');
    expect(t.results[0]).toContain('step one');
    expect(t.results[1]).toMatch(/ended .*exit code 0/);
    expect(t.results[1]).toContain('build done');

    plan = [{ name: 'run_checks', args: { command: 'node server.js', timeoutSeconds: 2 } }];
    const started = await turn('Run the command node server.js in the terminal', t.conversationId);
    const id = idIn(started.results.at(-1)!);
    const next = await turn('Which files are in the folder?', t.conversationId);
    const state = JSON.stringify(next.calls[0].messages);
    expect(state).toContain(id);
    expect(state).toContain('node server.js');
    expect(next.calls[0].tools).toEqual(expect.arrayContaining(['command_status', 'command_stop']));
    const other = await turn('Which files are in the folder?');
    expect(JSON.stringify(other.calls[0].messages)).not.toContain(id); // another conversation has nothing to do with it
  }, 90_000);
});

describe('what still ends it', () => {
  const start = async (limitMs?: number, kernel?: LocalAutonomySecurityKernel, signal?: AbortSignal) => {
    const run = await engine.runShellCommand('node server.js', ws, 2_000, signal, kernel, false, (p) => longCommand.keepRunning('conv_x', p, limitMs));
    expect(run.timedOut).toBe(true);
    expect(run.runningAs).toMatch(/^cmd_/);
    expect(await until(() => alive(pids()[0]))).toBe(true); // on a slow machine node needs more than the two seconds to start
    return run.runningAs!;
  };

  it('Stop-all', async () => {
    const kernel = LocalAutonomySecurityKernel.getInstance(db);
    await start(undefined, kernel);
    expect(kernel.getSafeModeManager().getTrackedProcessCount()).toBe(1);
    kernel.getSafeModeManager().enterSafeMode({ reason: 'test stop', actor: 'host:jarvis' });
    expect(await until(() => !alive(pids()[0]))).toBe(true);
    expect(await until(() => longCommand.runningCommandsFact('conv_x') === '' || /ended|stopped/.test(longCommand.runningCommandsFact('conv_x')))).toBe(true);
  }, 80_000);

  it('Stop of the turn that started it', async () => {
    const controller = new AbortController();
    await start(undefined, undefined, controller.signal);
    controller.abort();
    expect(await until(() => !alive(pids()[0]))).toBe(true);
  }, 80_000);

  it('its last limit, counted from its start', async () => {
    await start(5_000);
    expect(await until(() => !alive(pids()[0]))).toBe(true);
  }, 80_000);

  it('the end of the app, and nothing else that runs', async () => {
    const mine = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
    try {
      await start();
      await longCommand.stopRunningCommands();
      expect(await until(() => !alive(pids()[0]))).toBe(true);
      expect(alive(mine.pid!)).toBe(true);
    } finally { mine.kill(); }
  }, 80_000);

  it('a command whose time is already the last limit, or one too many, is stopped as before', async () => {
    const run = await engine.runShellCommand('node server.js', ws, 2_000, undefined, undefined, false, (p) => longCommand.keepRunning('conv_x', p, 2_000));
    expect(run.runningAs).toBeUndefined();
    expect(run.timedOut).toBe(true);
    expect(await until(() => !alive(pids()[0]))).toBe(true);
  }, 80_000);
});

describe('the words', () => {
  it('a stopped command: how to give it more time, what it printed, and that a server never ends', () => {
    const said = longCommand.timeLimitText({ seconds: 120, maxSeconds: 1_800, printed: true });
    expect(said).toContain('timeoutSeconds');
    expect(said).toContain('1800');
    expect(said).toMatch(/server .*never ends by itself/i);
    expect(said).toMatch(/printed so far/);
    expect(longCommand.timeLimitText({ seconds: 120, maxSeconds: 1_800, printed: false })).toMatch(/printed nothing/);
  });
});
