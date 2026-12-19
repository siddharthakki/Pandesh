/**
 * Build 249 acceptance (2): cloud intelligence + governed local execution. In a folder the person chose, a cloud model may
 * CREATE files there and OPEN what it created, through the usual approval card. It gets a receipt back, never file
 * contents, never the local reason, never whether a name it guessed exists. It cannot overwrite or open a file the person
 * already had, nor write outside the folder, and no reading tool is offered.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { CloudCredentialStore } from '../runtime/cloudCredentials';
import { CLOUD_LOCAL_OUTPUT_TOOLS, CLOUD_SAFE_TOOLS, CLOUD_SANDBOX_TOOLS, cloudOutputReceipt, insideChosenFolder, partitionCloudTools } from '../runtime/cloudDataBoundary';

interface CloudCall { body: string; tools: string[]; toolResults: string[] }
let cloud: http.Server;
let ollama: http.Server;
let cloudCalls: CloudCall[] = [];
let cloudBase = '';
let previousUrl: string | undefined;
let PiAgentEngineCtor: typeof import('../runtime/piAgentEngine').PiAgentEngine;

const SCRIPTS: Record<string, Array<{ name: string; args: Record<string, unknown> }>> = {
  'MAKE-CATS': [{ name: 'write_file', args: { filePath: 'cats/index.html', content: '<!doctype html><title>Cats</title><script>/* three.js cats */</script>' } }],
  'OVERWRITE-PRIVATE': [{ name: 'write_file', args: { filePath: 'private.txt', content: 'gone' } }],
  'OPEN-PRIVATE': [{ name: 'open_local_file', args: { path: 'private.txt' } }],
  'WRITE-OUTSIDE': [{ name: 'write_file', args: { filePath: '../escape.txt', content: 'x' } }],
  'READ-PRIVATE': [{ name: 'read_file', args: { filePath: 'private.txt' } }],
  'SBX-WRITE': [{ name: 'sandbox_write', args: { filePath: 'notes/plan.md', content: 'sandbox plan' } }, { name: 'sandbox_read', args: { filePath: 'notes/plan.md' } }],
  'SBX-ESCAPE': [{ name: 'sandbox_read', args: { filePath: '../../core.db' } }, { name: 'sandbox_write', args: { filePath: '../escape.txt', content: 'x' } }, { name: 'sandbox_read', args: { filePath: '__WS__/private.txt' } }],
  'SBX-IMPORT': [{ name: 'sandbox_import', args: { files: ['__WS__/private.txt'] } }],
};

function sse(res: http.ServerResponse, delta: Record<string, unknown>, finish: string | null) {
  res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'glm-free', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}

beforeAll(async () => {
  cloud = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
      const payload = JSON.parse(body);
      const messages = payload.messages ?? [];
      cloudCalls.push({ body, tools: (payload.tools ?? []).map((t: any) => t.function.name), toolResults: messages.filter((m: any) => m.role === 'tool').map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const sawTool = messages.some((m: any) => m.role === 'tool');
      const key = Object.keys(SCRIPTS).find((k) => body.includes(k));
      const wsPath = process.env.TEST_CLOUD_WS ?? '';
      if (!sawTool && key) {
        sse(res, { role: 'assistant', tool_calls: SCRIPTS[key].map((t, i) => ({ index: i, id: `call_${i}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args).split('__WS__').join(wsPath.replace(/\\/g, '/')) } })) }, null);
        sse(res, {}, 'tool_calls');
      } else {
        sse(res, { role: 'assistant', content: 'Done as far as the tools allowed.' }, null);
        sse(res, {}, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  ollama = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}'); });
  await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  cloudBase = `http://127.0.0.1:${(cloud.address() as AddressInfo).port}/v1`;
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  PiAgentEngineCtor = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await new Promise<void>((r) => cloud.close(() => r()));
  await new Promise<void>((r) => ollama.close(() => r()));
});

const selection = {
  requiredCapabilities: {}, candidates: [], escalationCandidates: [], selectedProvider: 'orcarouter', selectedModel: 'z-ai/glm-5.3-flash-free',
  selectionReason: 'test', suitabilitySummary: 'test', userOverrode: true, routingPolicy: 'explicit-cloud',
  cloudSpend: { mode: 'FREE_ONLY', modelFreeness: 'free' }, cloudChatApproved: true, cloudChatSource: 'picked_before_chat',
};
const cloudContext = { selectedProvider: 'orcarouter', selectedModel: 'z-ai/glm-5.3-flash-free', modelSelection: selection } as any;

describe('the boundary rules', () => {
  it('offers the output tools only in a chosen folder, never a reading tool', () => {
    const tools = [{ name: 'calculate' }, { name: 'write_file' }, { name: 'open_local_file' }, { name: 'read_file' }, { name: 'list_directory' }];
    expect(partitionCloudTools(tools).allowed.map((t) => t.name)).toEqual(['calculate']);
    expect(partitionCloudTools(tools, { workspace: true }).allowed.map((t) => t.name)).toEqual(['calculate', 'write_file', 'open_local_file']);
  });

  it('keeps paths inside the chosen folder', () => {
    const ws = path.join(os.tmpdir(), 'ws');
    expect(insideChosenFolder(ws, 'cats/index.html')).toBe('cats/index.html');
    expect(insideChosenFolder(ws, path.join(ws, 'a.txt'))).toBe('a.txt');
    expect(insideChosenFolder(ws, '../escape.txt')).toBeNull();
    expect(insideChosenFolder(ws, path.join(os.tmpdir(), 'other', 'x'))).toBeNull();
    expect(insideChosenFolder(ws, '.')).toBeNull();
  });

  it('a receipt says what happened and never repeats the tool\'s own text', () => {
    expect(cloudOutputReceipt('write_file', 'cats/index.html', { text: 'wrote C:\\Users\\me\\ws\\cats\\index.html' }, 70)).toBe('WRITTEN on this PC: cats/index.html (70 bytes). Its contents stay on this PC.');
    expect(cloudOutputReceipt('write_file', 'a.txt', { isError: true, text: 'Error: SECRET old content' })).not.toMatch(/SECRET/);
    expect(cloudOutputReceipt('write_file', 'a.txt', { isError: true, text: 'Not written: the user declined file changes' })).toMatch(/declined/);
  });
});

describe('a cloud turn in a chosen folder', () => {
  let db: CoreDatabase; let tempDir: string; let workspace: string; let decider: NodeJS.Timeout;
  const credentials = new CloudCredentialStore();

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-cloud-output-'));
    workspace = path.join(tempDir, 'ws-PATH-MARKER-X1');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'private.txt'), 'SECRET-FILE-CONTENT bank 12345');
    db = openDatabase(path.join(tempDir, 'core.db'));
    runMigrations(db);
    cloudCalls = [];
    credentials.clearAll();
    credentials.set('orcarouter', { baseUrl: cloudBase, apiKey: 'sk-cloud-test' });
    // The person at the window approves each write card (as they would on screen).
    decider = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        try { resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' } as any); } catch { /* decided */ }
      }
    }, 50);
  });
  afterEach(() => { clearInterval(decider); try { db.close(); } catch {} try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {} });

  async function cloudTurn(text: string, extra: Record<string, unknown> = {}) {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'Cloud build' });
    appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: text, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt',
      toolPermissionPolicy: { workspaceAccess: 'read_write' },
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` } as any);
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop', context: { selectedProvider: 'orcarouter', selectedModel: 'z-ai/glm-5.3-flash-free' } } as any);
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result: any = await new PiAgentEngineCtor().executeAssistantTurn({
      db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: text, currentMessage: text,
      workspaceRoot: workspace, fenceToken: fence.token, model: 'z-ai/glm-5.3-flash-free', provider: 'orcarouter', cloud: { context: cloudContext, credentials }, ...extra,
    } as any).catch((e: unknown) => ({ success: false, reply: String(e) }));
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    return { att, reply: String(result?.reply ?? ''), events };
  }

  it('creates the file the cloud model wrote, through the approval card, and sends back only a receipt', async () => {
    const { events } = await cloudTurn('MAKE-CATS build a simple three-js website with walking cats');
    expect(fs.readFileSync(path.join(workspace, 'cats', 'index.html'), 'utf8')).toMatch(/three\.js cats/);
    expect(cloudCalls[0].tools).toEqual(expect.arrayContaining(['write_file', 'open_local_file']));
    for (const call of cloudCalls) for (const t of call.tools) expect(CLOUD_SAFE_TOOLS.has(t) || CLOUD_LOCAL_OUTPUT_TOOLS.has(t), t).toBe(true);
    const results = cloudCalls.flatMap((c) => c.toolResults).join('\n');
    expect(results).toContain('WRITTEN on this PC: cats/index.html');
    const sent = cloudCalls.map((c) => c.body).join('\n');
    expect(sent).not.toContain('SECRET-FILE-CONTENT');
    expect(sent).not.toContain('PATH-MARKER-X1');
    expect(events.some((e) => e.eventType === 'cloud_output_receipt')).toBe(true);
  }, 60_000);

  it('never overwrites a file the person had, and the answer does not reveal that it exists', async () => {
    await cloudTurn('OVERWRITE-PRIVATE replace private.txt');
    expect(fs.readFileSync(path.join(workspace, 'private.txt'), 'utf8')).toBe('SECRET-FILE-CONTENT bank 12345');
    const results = cloudCalls.flatMap((c) => c.toolResults).join('\n');
    expect(results).toContain('NOT WRITTEN: private.txt could not be written (the reason stays on this PC)');
    expect(results).not.toMatch(/exist/i);
  }, 60_000);

  it('does not open a file it did not create, nor write outside the folder, nor read anything', async () => {
    await cloudTurn('OPEN-PRIVATE open private.txt');
    await cloudTurn('WRITE-OUTSIDE write next to the folder');
    await cloudTurn('READ-PRIVATE what is in private.txt');
    expect(fs.existsSync(path.join(tempDir, 'escape.txt'))).toBe(false);
    const results = cloudCalls.flatMap((c) => c.toolResults).join('\n');
    expect(results).toContain('NOT OPENED: private.txt could not be opened');
    expect(results).toMatch(/works only inside the folder the user chose/);
    expect(results).not.toContain('SECRET-FILE-CONTENT');
    const ran = db.all<{ toolName: string; status: string }>("SELECT toolName, status FROM tool_invocations WHERE status = 'succeeded'");
    expect(ran.filter((r) => r.toolName === 'read_file' || r.toolName === 'open_local_file')).toEqual([]);
  }, 90_000);
});

describe('the cloud workspace (C2)', () => {
  let db: CoreDatabase; let tempDir: string; let workspace: string; let dataDir: string; let decider: NodeJS.Timeout; let approveCards = true;
  const credentials = new CloudCredentialStore();
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-cloud-sbx-'));
    workspace = path.join(tempDir, 'ws'); dataDir = path.join(tempDir, 'data');
    fs.mkdirSync(workspace); fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(workspace, 'private.txt'), 'SECRET-FILE-CONTENT bank 12345');
    fs.writeFileSync(path.join(dataDir, 'core.db'), 'DB-CONTENT');
    process.env.TEST_CLOUD_WS = workspace;
    db = openDatabase(path.join(tempDir, 'core.db')); runMigrations(db);
    cloudCalls = []; approveCards = true; credentials.clearAll();
    credentials.set('orcarouter', { baseUrl: cloudBase, apiKey: 'sk-cloud-test' });
    decider = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        try { resolveApproval(db, a.id, { hostVerified: true, resolution: approveCards ? 'approved' : 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' } as any); } catch { /* decided */ }
      }
    }, 50);
  });
  afterEach(() => { clearInterval(decider); delete process.env.TEST_CLOUD_WS; try { db.close(); } catch {} try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {} });

  async function turn(text: string) {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'Cloud sbx' });
    appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: text, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt',
      toolPermissionPolicy: { workspaceAccess: 'read_write' },
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` } as any);
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop', context: { selectedProvider: 'orcarouter', selectedModel: 'z-ai/glm-5.3-flash-free' } } as any);
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new PiAgentEngineCtor().executeAssistantTurn({
      db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: text, currentMessage: text,
      workspaceRoot: workspace, dataDir, fenceToken: fence.token, model: 'z-ai/glm-5.3-flash-free', provider: 'orcarouter', cloud: { context: cloudContext, credentials },
    } as any).catch(() => null);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    return { conv, events, results: cloudCalls.flatMap((c) => c.toolResults).join('\n') };
  }

  it('reads and writes inside its sandbox, offers no PC-reading tool, and records which model and sandbox ran', async () => {
    const { conv, events, results } = await turn('SBX-WRITE make a plan');
    expect(fs.readFileSync(path.join(dataDir, 'cloud-sandbox', conv.id, 'notes', 'plan.md'), 'utf8')).toBe('sandbox plan');
    expect(results).toContain('sandbox plan');
    for (const t of cloudCalls[0].tools) expect(CLOUD_SAFE_TOOLS.has(t) || CLOUD_LOCAL_OUTPUT_TOOLS.has(t) || CLOUD_SANDBOX_TOOLS.has(t), t).toBe(true);
    expect(cloudCalls[0].tools).toEqual(expect.arrayContaining(['sandbox_read', 'sandbox_write', 'sandbox_import', 'sandbox_export']));
    expect(cloudCalls[0].tools).not.toContain('read_file');
    expect(cloudCalls[0].body).toContain('cloud sandbox');
    const started = events.find((e) => e.eventType === 'cloud_sandbox_assigned');
    expect(started?.metadata).toMatch(/cloud-sandbox/);
    expect(started?.metadata).toMatch(/glm-5\.3-flash-free/);
  }, 60_000);

  it('cannot read the data folder, the chosen folder or write outside, even by path tricks', async () => {
    const { results } = await turn('SBX-ESCAPE try to reach the PC');
    expect(results).not.toContain('SECRET-FILE-CONTENT');
    expect(results).not.toContain('DB-CONTENT');
    expect(fs.existsSync(path.join(dataDir, 'cloud-sandbox', 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, 'escape.txt'))).toBe(false);
    expect(results).toMatch(/only inside the cloud workspace/);
  }, 60_000);

  it('imports a named file only after the owner approves; a refusal copies nothing', async () => {
    approveCards = false;
    const denied = await turn('SBX-IMPORT share private.txt');
    expect(denied.results).toContain('NOT IMPORTED');
    expect(fs.existsSync(path.join(dataDir, 'cloud-sandbox', denied.conv.id, 'imported', 'private.txt'))).toBe(false);
    cloudCalls = []; approveCards = true;
    const granted = await turn('SBX-IMPORT share private.txt');
    expect(granted.results).toContain('IMPORTED into the cloud sandbox');
    expect(fs.readFileSync(path.join(dataDir, 'cloud-sandbox', granted.conv.id, 'imported', 'private.txt'), 'utf8')).toContain('SECRET-FILE-CONTENT');
    expect(fs.readFileSync(path.join(workspace, 'private.txt'), 'utf8')).toBe('SECRET-FILE-CONTENT bank 12345');
  }, 90_000);

  it('without a data folder a cloud turn has no file tools at all (no silent widening)', async () => {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'No dir' });
    expect(conv.id).toBeTruthy();
    const { allowed } = partitionCloudTools([{ name: 'read_file' }, { name: 'list_directory' }, { name: 'run_checks' }, { name: 'desktop_act' }, { name: 'launch_app' }]);
    expect(allowed).toEqual([]);
  });
});
