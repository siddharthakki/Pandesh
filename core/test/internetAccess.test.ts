/**
 * The globe next to the message box (owner, 2026-12-23). Off is a limit the person sets: these tests hold it where tools run,
 * through a whole turn with a pretend model, for helpers, and for commands. On changes nothing.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { getAttemptContext } from '../domain/attemptContext';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { createConversation } from '../domain/conversations';
import { acquireFence } from '../domain/fence';
import { commandGoesOnline, frozenInternet, internetOffRefusal, internetPolicyOf, onlyWorksOnline } from '../domain/internetAccess';
import { submitRequest } from '../domain/submission';
import { EventBroadcaster } from '../ws/broadcaster';

let dir: string; let db: CoreDatabase; let conversationId: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-internet-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const submit = (policy: Record<string, unknown>, message = `m-${Math.random()}`) => submitRequest(db, { clientId: 'desktop', currentMessage: message, requestedMode: 'baat_kar', conversationId, requestedProvider: 'ollama', selectedProvider: 'ollama', requestedModel: 'm', selectedModel: 'm', capability: { hasWorkspace: false, gitCapable: false }, correlationId: `c-${Math.random()}`, toolPermissionPolicy: policy }).attempt.id;

describe('the switch travels with the message and can only narrow', () => {
  it('is frozen as off for anything but exactly on, and leaves no trace when it is on', () => {
    expect(frozenInternet(db, [submit({ internet: 'off' })])).toBe('off');
    expect(frozenInternet(db, [submit({ internet: 'maybe' })])).toBe('off');
    const on = submit({ internet: 'on' });
    expect(frozenInternet(db, [on])).toBe('on');
    expect(getAttemptContext(db, on).approvalPolicy).not.toHaveProperty('internet');
    expect(frozenInternet(db, [submit({}), null, 'unknown'])).toBe('on');
  });
  it('one offline layer makes the action offline, and what is started from it carries it on', () => {
    const off = submit({ internet: 'off' });
    expect(frozenInternet(db, [submit({}), off])).toBe('off');
    expect(internetPolicyOf(db, off)).toEqual({ internet: 'off' });
    expect(internetPolicyOf(db, submit({}))).toEqual({});
  });
  it('is refused at dispatch too, whatever the model was shown', async () => {
    const registry = { classify: () => null, healthSnapshot: () => ({}), prepare: async (_t: string, a: Record<string, unknown>) => a } as never;
    const go = (id: string, toolName: string, args: Record<string, unknown>) => dispatchCapability(db, registry, { cwd: '', actor: 'model', clientId: 't', correlationId: `d-${Math.random()}`, scopeIdentity: id, toolName, arguments: args });
    const off = submit({ internet: 'off' });
    expect(await go(off, 'browser_open_site', { url: 'https://example.com' })).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/^Internet is off/) });
    expect((await go(off, 'browser_open_site', { url: 'http://localhost:3000' })).outcome).toBe('unknown_tool');
    expect((await go(submit({}), 'browser_open_site', { url: 'https://example.com' })).outcome).toBe('unknown_tool');
  });
});

describe('what goes online', () => {
  const ONLINE: Array<[string, Record<string, unknown>?]> = [['web_research', { query: 'x' }], ['governed_research'], ['get_weather'], ['gmail_search'], ['calendar_create_event'], ['google_tasks_list'], ['drive_search'], ['github_read_issue'], ['download_file', { url: 'https://a.example/x' }], ['media_download'],
    ['agent_reach'], ['whatsapp_send_message'], ['ollama_pull_model'], ['pc_install_utility'], ['delegate_to_coding_agent'], ['delegate_to_opencode'], ['open_in_my_browser', { url: 'https://example.com' }], ['operate_browser_open', { url: 'example.com' }], ['operate_browser_search', { query: 'x' }],
    ['browser_open_site', { url: 'https://example.com' }], ['browser_click', { linkIndex: 1 }], ['inspect_page', { url: 'https://example.com' }], ['play_media', { query: 'a song' }], ['media_produce_video', { scenes: [{ url: 'https://example.com' }] }], ['get_briefing_data'], ['run_command', { command: 'curl https://example.com' }]];
  const LOCAL: Array<[string, Record<string, unknown>?]> = [['read_file', { filePath: 'a.txt' }], ['write_file', { filePath: 'a.html', content: '<a href="https://example.com">x</a>' }], ['create_office_document'], ['search_files'], ['operate_act'], ['operate_open_app', { app: 'notepad' }], ['memory_recall'], ['create_reminder'], ['calculate'],
    ['verify_web_artifact', { path: 'index.html' }], ['inspect_page', { url: 'http://localhost:5173' }], ['open_in_my_browser', { url: 'http://127.0.0.1:8080/a' }], ['play_media', { file: 'C:/Music/a.mp3' }], ['media_produce_video', { scenes: [{ image: 'a.png' }] }], ['image_generate'], ['send_to_phone'], ['delegate_to_agent', { agent: 'coding' }], ['run_checks', { command: 'npm test' }]];
  it.each(ONLINE)('%s is refused', (tool, args) => { expect(internetOffRefusal(tool, args ?? {})).toMatch(/^Internet is off/); });
  it.each(LOCAL)('%s stays allowed', (tool, args) => { expect(internetOffRefusal(tool, args ?? {})).toBeNull(); });
  it('tools that sometimes stay on this PC are still offered', () => {
    for (const t of ['run_command', 'inspect_page', 'open_in_my_browser', 'browser_open_site', 'play_media', 'media_produce_video', 'send_to_phone']) expect(onlyWorksOnline(t), t).toBe(false);
    for (const t of ['web_research', 'gmail_search', 'get_weather', 'download_file']) expect(onlyWorksOnline(t), t).toBe(true);
  });
  it('a new tool with an online name is not forgotten', () => {
    const names = new Set<string>(); const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts')) for (const m of fs.readFileSync(p, 'utf8').matchAll(/^\s+name: '([a-z][a-z0-9_]+)'/gm)) names.add(m[1]); } };
    walk(path.join(__dirname, '..', 'runtime'));
    // Local in spite of the name: a drive of the home network, a read of what was checked before, looking at what n8n has.
    const known = new Set(['connect_network_drive', 'disconnect_network_drive', 'list_network_drives', 'list_system_drives', 'software_updates', 'n8n_find_workflows', 'n8n_workflow_details', 'n8n_execution_result', 'wish_prepare_website_offering', 'verify_web_artifact']);
    const online = [...names].filter((n) => /web|browser|gmail|mail|calendar|google|github|whatsapp|telegram|download|online|internet|weather|n8n|drive|upload|update_check|reach/.test(n) && !known.has(n));
    expect(online.length).toBeGreaterThan(20);
    expect(online.filter((n) => internetOffRefusal(n, {}) === null)).toEqual([]);
  });
});

describe('commands', () => {
  it.each(['curl https://example.com', 'Invoke-WebRequest https://x.example -OutFile a', 'git clone https://github.com/a/b', 'git -C repo push', 'npm install', 'npx cowsay hi', 'pip install requests', 'python -m pip install requests', 'winget install 7zip', 'gh pr list', 'start https://example.com', 'ollama pull gemma4'])('%s goes online', (c) => { expect(commandGoesOnline(c)).toBeTruthy(); });
  it.each(['npm test', 'npm run build', 'node app.js', 'git status', 'git commit -m "push the fix"', 'python main.py', 'curl http://localhost:3000/health', 'dir', 'echo https://example.com > link.txt', 'type install.txt'])('%s stays here', (c) => { expect(commandGoesOnline(c)).toBeNull(); });
});

describe('a whole turn', () => {
  let server: http.Server; let previous: string | undefined; let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
  let seen: Array<{ tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content: unknown }> }> = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(req.url?.startsWith('/api/generate') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const j = JSON.parse(body); if (j.tools?.length) seen.push(j); res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: 'The internet is switched off; the globe turns it on.' }, done: false })}\n`); res.end(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 })}\n`); }); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); previous = process.env.KARKEDIKHA_OLLAMA_URL; process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
  });
  afterAll(async () => { if (previous === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previous; await new Promise<void>((r) => server.close(() => r())); });
  const turn = async (policy: Record<string, unknown>) => {
    seen = []; const message = 'Search the web for the newest Ollama release and tell me the version.';
    const attemptId = submit(policy, message); const requestId = db.get<{ requestId: string }>('SELECT requestId FROM attempts WHERE id = ?', [attemptId])!.requestId;
    const fence = acquireFence(db, attemptId, { owner: 'test', actor: 'test' });
    // What the model is shown first is enough; with the internet on, the turn would go on and insist on a real search.
    const stop = new AbortController();
    const run = new Engine().executeAssistantTurn({ db, dataDir: dir, broadcaster: new EventBroadcaster(), attemptId, requestId, conversationId, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', signal: stop.signal } as never).catch(() => undefined);
    for (let i = 0; i < 1500 && !seen.length; i++) await new Promise((r) => setTimeout(r, 20));
    stop.abort(); await run;
    return { tools: (seen[0]?.tools ?? []).map((t) => t.function.name), said: JSON.stringify(seen[0]?.messages ?? []) };
  };
  it('with the internet on, the web search is offered and nothing is said about the switch', async () => {
    const t = await turn({});
    expect(t.tools).toContain('web_research');
    expect(t.said).not.toContain('THE INTERNET IS OFF');
  }, 60_000);
  it('with the internet off, nothing that only works online is offered, and the model knows why', async () => {
    const t = await turn({ internet: 'off' });
    expect(t.tools.length).toBeGreaterThan(0);
    expect(t.tools.filter((n) => onlyWorksOnline(n))).toEqual([]);
    expect(t.said).toContain('THE INTERNET IS OFF for this message');
  }, 60_000);
});
