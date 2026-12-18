/**
 * The create_personal_app tool, through a whole Pi turn against a scripted local model: an invalid spec is refused (and
 * nothing is stored), a valid one is stored under an id Core made, and the tool result names the app. Nothing leaves the machine.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { appsDir, listApps } from '../runtime/personalApps';
import { PERSONAL_APP_DESCRIPTION } from '../runtime/personalAppTool';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';
import { badmintonData, badmintonSpec } from './personalAppFixtures';

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

describe('create_personal_app', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-appool-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', dataDir: dir } as never);
    return { toolResults: model.calls.map((c) => afterToolResult(c)).filter((x): x is string => !!x) };
  }
  const ASK = 'Make me an app to track our family badminton tournament with players, fixtures and standings.';

  it('refuses an invalid spec: the model is told NOT DONE with the reasons, and nothing is stored', async () => {
    const bad = { ...badmintonSpec(), views: [{ kind: 'script', body: 'alert(1)' }] };
    script = (call) => afterToolResult(call) ? { text: 'It failed.' } : { tool: { name: 'create_personal_app', args: { spec: bad } } };
    const t = await turn(ASK);
    expect(t.toolResults.join('\n')).toContain('NOT DONE');
    expect(t.toolResults.join('\n')).toContain('is not a view');
    expect(fs.existsSync(appsDir(dir)) ? fs.readdirSync(appsDir(dir)) : []).toEqual([]);
  });

  it('stores a valid app under an id Core made and returns its title and tables', async () => {
    script = (call) => afterToolResult(call) ? { text: 'Done.' } : { tool: { name: 'create_personal_app', args: { spec: { ...badmintonSpec(), id: 'app_modelmadeid1' }, data: badmintonData() } } };
    const t = await turn(ASK);
    const apps = listApps(dir);
    expect(apps).toHaveLength(1);
    expect(apps[0].id).toMatch(/^app_[a-z2-7]{12}$/);
    expect(apps[0].id).not.toBe('app_modelmadeid1');
    expect(apps[0]).toMatchObject({ title: 'Family badminton tournament', rowCounts: { players: 4, fixtures: 5 } });
    const text = t.toolResults.join('\n');
    expect(text).toContain(apps[0].id);
    expect(text).toContain('Family badminton tournament');
    expect(text).not.toContain('NOT DONE');
    expect(model.calls[0].tools).toContain('create_personal_app');
  });

  it('describes the whole catalog to the model', () => {
    for (const needle of ['table', 'form', 'stats', 'aggregate', 'if_gt', 'if_eq', 'concat', 'add', 'ref', 'compute', 'never write JS']) expect(PERSONAL_APP_DESCRIPTION).toContain(needle);
  });
});
