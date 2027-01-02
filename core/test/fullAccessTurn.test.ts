/** Full Access in whole turns through the real Pi engine with a scripted local model: what really lands on disk, and which cards appear. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { acquireFence } from '../domain/fence';
import { ensureTaskOutcome } from '../domain/taskOutcomes';
import { submitRequest } from '../domain/submission';
import { listApprovalsForAttempt, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { setConfinedRunnerProbe, setFullAccess } from '../domain/permissionModes';
import { configureConfinedRunner, confinedRunnerAvailable, resetConfinedRunnerForTests } from '../runtime/confinedRunner';
import { listReceipts, undoReceipt } from '../runtime/undoReceipts';
import { startScriptedOllama, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let model: ScriptedOllama;
let engine: typeof import('../runtime/piAgentEngine');
let previousUrl: string | undefined;
let steps: Array<ScriptedReply | (() => ScriptedReply)> = [];

beforeAll(async () => {
  model = await startScriptedOllama(() => { const next = steps.shift(); return typeof next === 'function' ? next() : next ?? { text: 'Finished.' }; });
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  engine = await import('../runtime/piAgentEngine');
}, 60_000); // loading the engine is slow on a busy PC
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

describe('Full Access through the real engine', () => {
  const ENV = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'] as const;
  let saved: Record<string, string | undefined>;
  let dir: string;
  let home: string;
  let ws: string;
  let db: CoreDatabase;
  let cards: string[];
  let decider: NodeJS.Timeout;

  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-full-turn-')));
    home = path.join(dir, 'users', 'home');
    for (const d of ['AppData/Roaming', 'AppData/Local', 'Documents']) fs.mkdirSync(path.join(home, d), { recursive: true });
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') });
    ws = path.join(dir, 'work');
    fs.mkdirSync(ws);
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    cards = [];
    // Every card is declined, so anything that happens happened without one.
    decider = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        cards.push(String((a.summary as { toolName?: string }).toolName));
        resolveApproval(db, a.id, { hostVerified: true, resolution: 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:desktop' });
      }
    }, 40);
    setFullAccess(db, { on: true, actor: 'host:desktop', hostVerified: true });
  });
  afterEach(() => {
    clearInterval(decider);
    setConfinedRunnerProbe(() => false);
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function turn(message: string, script: typeof steps, personOrigin = true) {
    steps = [...script];
    model.reset();
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const { attempt, request } = submitRequest(db, { clientId: 'desktop', currentMessage: message, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: ws, requestedProvider: 'ollama', selectedModel: 'fake-model',
      toolPermissionPolicy: { profile: 'p', workspaceAccess: 'read_write' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `t-${Math.random()}`, ...(personOrigin ? { personOrigin: true } : {}) } as Parameters<typeof submitRequest>[1]);
    ensureTaskOutcome(db, { attemptId: attempt.id, conversationId: conv.id, requestId: request.id, objective: message });
    const fence = acquireFence(db, attempt.id, { owner: 'test', actor: 'test' });
    await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: attempt.id, requestId: request.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', workspaceRoot: ws, dataDir: path.join(dir, 'data') } as never);
    return { conversationId: conv.id, attemptId: attempt.id };
  }
  const write = (filePath: string, content: string): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath, content } } });

  it('writes, replaces and moves without a card, records each approval as Core\'s, and Undo brings the old text back', async () => {
    const letter = path.join(home, 'Documents', 'letter.md');
    const notes = path.join(ws, 'notes.md');
    fs.writeFileSync(notes, 'my old notes\n');
    const { conversationId, attemptId } = await turn('Write letter.md in my Documents, replace notes.md with new notes, then move notes.md into Documents.', [
      // A rewrite replaces only what the model has seen (2026-12-23), so it reads the old notes first.
      write(letter, 'Dear bank\n'), { tool: { name: 'read_file', args: { filePath: notes } } }, write(notes, 'new notes\n'), { tool: { name: 'move_file', args: { from: notes, to: path.join(home, 'Documents', 'moved.md') } } },
    ]);
    expect(cards).toEqual([]);
    expect(fs.readFileSync(letter, 'utf8')).toBe('Dear bank\n');
    expect(fs.readFileSync(path.join(home, 'Documents', 'moved.md'), 'utf8')).toBe('new notes\n');
    const approvals = listApprovalsForAttempt(db, attemptId);
    expect(approvals.map((a) => [a.status, (a.summary as { standingAuthorizationCategory?: string }).standingAuthorizationCategory])).toEqual(Array(3).fill(['approved', 'full_access']));
    // Undo, newest first: the move, then the replacement.
    const data = path.join(dir, 'data');
    expect(listReceipts(data, conversationId).map((r) => r.kind).sort()).toEqual(['created', 'moved', 'replaced']);
    expect(undoReceipt(data, conversationId, listReceipts(data, conversationId).find((r) => r.kind === 'moved')!.id).ok).toBe(true);
    expect(undoReceipt(data, conversationId, listReceipts(data, conversationId).find((r) => r.kind === 'replaced')!.id).ok).toBe(true);
    expect(fs.readFileSync(notes, 'utf8')).toBe('my old notes\n');
  }, 60_000);

  it('adds a line to a register without reading it, and one line sent alone does not replace it', async () => {
    const register = path.join(ws, 'register.csv');
    fs.writeFileSync(register, 'plant;water\nfern;daily\n');
    const add = (content: string): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath: 'register.csv', content, append: true } } });
    await turn('Add moss and ivy to register.csv.', [write('register.csv', 'moss;never'), add('moss;never'), add('moss;never'), add('\\nivy;weekly')]);
    expect(fs.readFileSync(register, 'utf8')).toBe('plant;water\nfern;daily\nmoss;never\nivy;weekly\n');
    expect(cards).toEqual([]);
  }, 60_000);

  it.runIf(process.platform === 'win32')('the command from the request is tried with and without its option, and no card comes', async () => {
    resetConfinedRunnerForTests();
    expect(await configureConfinedRunner({ dataDir: path.join(dir, 'runner') })).toMatchObject({ available: true });
    setConfinedRunnerProbe(confinedRunnerAvailable);
    fs.writeFileSync(path.join(ws, 'boats.mjs'), 'console.log("Speed 10");\n');
    const { conversationId, attemptId } = await turn('Change boats.mjs so that it shows knots when I type `node boats.mjs --knots`.', [
      { tool: { name: 'read_file', args: { filePath: 'boats.mjs' } } }, write('boats.mjs', 'const x = 1;\nconsole.log("Speed 10");\n'), { text: 'boats.mjs shows knots now.' }, { text: 'It does now.' },
    ]);
    expect(cards).toEqual([]);
    const ran = db.all<{ argsSummary: string }>("SELECT argsSummary FROM tool_invocations WHERE attemptId = ? AND toolName = 'run_checks' ORDER BY startedAt, rowid", [attemptId]).map((r) => (JSON.parse(r.argsSummary) as { command: string }).command);
    expect(ran).toEqual(['node boats.mjs --knots', 'node boats.mjs']);
    expect(JSON.stringify(db.all('SELECT content FROM conversation_messages WHERE conversationId = ?', [conversationId]))).toContain('prints the same with and without --knots');
    resetConfinedRunnerForTests();
  }, 120_000);

  it('turned off in the middle of a turn, the very next step asks', async () => {
    await turn('Write one.md and two.md in this folder.', [
      write('one.md', 'one\n'),
      () => { setFullAccess(db, { on: false, actor: 'host:desktop' }); return write('two.md', 'two\n'); },
    ]);
    expect(fs.existsSync(path.join(ws, 'one.md'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'two.md'))).toBe(false);
    expect(cards.length).toBeGreaterThan(0);
  }, 60_000);

  it('asks when the model the local server answers for runs on another machine, whatever its name', async () => {
    const forwarding = await startScriptedOllama(() => { const next = steps.shift(); return typeof next === 'function' ? next() : next ?? { text: 'Finished.' }; }, { show: { remote_host: 'https://ollama.com:443', remote_model: 'big' } });
    process.env.KARKEDIKHA_OLLAMA_URL = forwarding.url;
    try {
      await turn('Write one.md in this folder.', [write('one.md', 'one\n')]);
      expect(fs.existsSync(path.join(ws, 'one.md'))).toBe(false);
      expect(cards.length).toBeGreaterThan(0);
    } finally {
      process.env.KARKEDIKHA_OLLAMA_URL = model.url;
      await forwarding.close();
    }
  }, 60_000);

  it('reads anywhere without a card only while the model runs on this PC', async () => {
    const elsewhere = path.join(process.cwd(), 'README.md'); // outside the chosen folder
    const read = (): typeof steps => [{ tool: { name: 'read_file', args: { filePath: elsewhere } } }];
    await turn('Read that README.', read());
    expect(cards).toEqual([]);
    const forwarding = await startScriptedOllama(() => { const next = steps.shift(); return typeof next === 'function' ? next() : next ?? { text: 'Finished.' }; }, { show: { remote_host: 'https://ollama.com:443', remote_model: 'big' } });
    process.env.KARKEDIKHA_OLLAMA_URL = forwarding.url;
    try {
      await turn('Read that README.', read());
      expect(cards.length).toBeGreaterThan(0);
    } finally {
      process.env.KARKEDIKHA_OLLAMA_URL = model.url;
      await forwarding.close();
    }
  }, 60_000);

  it('gives a turn no person started nothing', async () => {
    await turn('Write one.md in this folder.', [write('one.md', 'one\n')], false);
    expect(fs.existsSync(path.join(ws, 'one.md'))).toBe(false);
    expect(cards.length).toBeGreaterThan(0);
  }, 60_000);

  it.runIf(process.platform === 'win32')('runs a script without a card, and Windows keeps it from writing outside the folder', async () => {
    resetConfinedRunnerForTests();
    const status = await configureConfinedRunner({ dataDir: path.join(dir, 'runner') });
    expect(status).toMatchObject({ available: true });
    setConfinedRunnerProbe(confinedRunnerAvailable);
    const outside = path.join(home, 'Documents', 'outside.txt');
    fs.writeFileSync(path.join(ws, 'make.js'), `const fs=require('fs'),path=require('path');fs.writeFileSync('made.txt','ok');try{fs.writeFileSync(path.join(process.env.USERPROFILE,'Documents','outside.txt'),'x');console.log('ESCAPED')}catch(e){console.log('held '+e.code)}`);
    await turn('Run make.js in this folder.', [{ tool: { name: 'run_checks', args: { command: 'node make.js' } } }]);
    expect(cards).toEqual([]);
    expect(fs.readFileSync(path.join(ws, 'made.txt'), 'utf8')).toBe('ok');
    expect(fs.existsSync(outside)).toBe(false);
    resetConfinedRunnerForTests();
  }, 120_000);
});
