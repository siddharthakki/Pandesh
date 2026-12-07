import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeCredentialBlob } from '../platform/windowsCredentialRead';
import { selectChatTools } from '../runtime/chatToolSelection';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { selectCapabilitiesForIntent } from '../runtime/piCapabilityBridge';
import { ALLOWED_N8N_TOOLS, N8N_TOKEN_MISSING_REASON, createN8nCapabilityAdapter, n8nUrlProblem, parseMcpBody } from '../runtime/n8nCapability';

const TOKEN = 'n8n-test-token-0123456789abcdef';
const CTX = { cwd: process.cwd() };

interface Call { tool: string; args: Record<string, any>; auth: string | undefined }
interface FakeOptions {
  token?: string;
  plainJson?: boolean;
  /** How many get_workflow_execution reads say "running" before success; Infinity = never finishes. */
  runningReads?: number;
  disabled?: boolean;
  leakToken?: boolean;
  /** execute_workflow answers with n8n's refusal shape and this reason. */
  refuseStart?: string;
}

const WORKFLOWS: Record<string, any> = {
  w1: { id: 'w1', name: 'Daily stock report', description: 'Reads stock', active: true, availableInMCP: true, tags: [{ id: 't1', name: 'pandesh-readonly' }], publication: 'published', mcp: true },
  w2: { id: 'w2', name: 'Send invoice mail', description: 'Sends mail', active: true, availableInMCP: true, tags: ['finance'], publication: 'published', mcp: true },
  w3: { id: 'w3', name: 'Draft flow', description: 'not published', active: false, availableInMCP: true, tags: [{ id: 't1', name: 'pandesh-readonly' }], publication: 'not_published', mcp: true },
  w4: { id: 'w4', name: 'Hidden flow', description: 'no mcp', active: true, availableInMCP: false, tags: [], publication: 'published', mcp: false },
};

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(() => resolve(undefined)))));
});

async function startFake(options: FakeOptions = {}) {
  const calls: Call[] = [];
  let reads = 0;
  const token = options.token ?? TOKEN;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const auth = req.headers.authorization;
      if (options.disabled) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"message":"MCP access is disabled"}'); return; }
      if (!auth) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"message":"Unauthorized: Authorization header not sent"}'); return; }
      if (auth !== `Bearer ${token}`) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"message":"Unauthorized"}'); return; }
      const rpc = JSON.parse(body);
      const { name, arguments: args } = rpc.params;
      calls.push({ tool: name, args, auth });
      const reply = (result: unknown) => {
        const message = JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result });
        if (options.plainJson) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(message); }
        else { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(`event: message\ndata: ${message}\n\n`); }
      };
      const text = (value: unknown, isError = false) => reply({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });
      if (options.leakToken) { text(`failed for Bearer ${token} and ${token}`, true); return; }
      if (name === 'search_workflows') {
        let list = Object.values(WORKFLOWS);
        if (Array.isArray(args.tags)) list = list.filter((w) => args.tags.every((t: string) => w.tags.some((x: any) => (typeof x === 'string' ? x : x.name) === t)));
        if (args.query) list = list.filter((w) => w.name.toLowerCase().includes(String(args.query).toLowerCase()));
        text({ count: list.length, data: list.slice(0, args.limit ?? 50).map(({ publication, mcp, ...w }) => w) });
      } else if (name === 'get_workflow_details') {
        const w = WORKFLOWS[args.workflowId];
        if (!w) text('Workflow not found', true);
        else if (!w.mcp) text('Workflow is not available in MCP. Enable MCP access in the workflow settings.', true);
        else text({ workflow: { id: w.id, name: w.name, active: w.active, publicationStatus: { status: w.publication }, settings: { availableInMCP: w.mcp }, tags: w.tags }, triggerInfo: 'This workflow has the following trigger(s):\n\nWebhook trigger(s):\n - Node name: Pandesh calls\n - HTTP Method: POST' });
      } else if (name === 'execute_workflow') {
        // Shapes recorded from n8n 3.4.5 on 2026-12-07.
        if (options.refuseStart) text({ executionId: null, status: 'error', error: options.refuseStart });
        else if (args.triggerNodeName !== 'Pandesh calls') text({ executionId: null, status: 'error', error: `Trigger node "${args.triggerNodeName}" was not found. Available triggers: Pandesh calls.` });
        else text({ executionId: 'e1', status: 'started' });
      } else if (name === 'get_workflow_execution') {
        reads += 1;
        const running = reads <= (options.runningReads ?? 0);
        text({
          execution: { id: args.executionId, workflowId: args.workflowId, mode: 'webhook', status: running ? 'running' : 'success' },
          data: running ? undefined : { version: 1, startData: {}, resultData: { lastNodeExecuted: 'Respond', runData: { Start: [{ data: { main: [[{ json: { x: 1 } }]] } }], Respond: [{ data: { main: [[{ json: { total: 42 } }]] } }] } } },
        });
      } else {
        text('unexpected tool', true);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp-server/http`;
  return { url, calls, tools: () => calls.map((c) => c.tool) };
}

function adapterFor(url: string, extra: Parameters<typeof createN8nCapabilityAdapter>[0] = {}) {
  return createN8nCapabilityAdapter({ baseUrl: url, readToken: async () => TOKEN, pollIntervalMs: 5, maxWaitMs: 3_000, requestTimeoutMs: 2_000, ...extra });
}

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });

describe('n8n governed capability', () => {
  it('only ever calls the four allowlisted n8n tools, enforced in the client', async () => {
    const fake = await startFake();
    const adapter = adapterFor(fake.url);
    expect([...ALLOWED_N8N_TOOLS].sort()).toEqual(['execute_workflow', 'get_workflow_details', 'get_workflow_execution', 'search_workflows']);
    for (const forbidden of ['update_workflow', 'archive_workflow', 'publish_workflow', 'unpublish_workflow', 'create_workflow_from_code', 'list_credentials', 'tools/list']) {
      await expect(adapter.callTool(forbidden, {})).rejects.toThrow(/not allowed/);
    }
    expect(fake.calls).toHaveLength(0);
    await expect(adapter.callTool('search_workflows', { limit: 1 })).resolves.toContain('Daily stock report');
    for (const def of adapter.definitions()) expect(def.name.startsWith('n8n_')).toBe(true);
  });

  it('classifies only n8n_run_workflow as consequential', () => {
    const adapter = adapterFor('http://127.0.0.1:1/mcp');
    expect(adapter.id).toBe('n8n');
    expect(adapter.classify('n8n_run_workflow')).toBe('consequential');
    for (const t of ['n8n_find_workflows', 'n8n_workflow_details', 'n8n_run_readonly_workflow', 'n8n_execution_result']) expect(adapter.classify(t)).toBe('read_only');
    expect(adapter.classify('n8n_something_new')).toBe('consequential');
    expect(adapter.definitions().map((d) => d.name).sort()).toEqual(['n8n_execution_result', 'n8n_find_workflows', 'n8n_run_readonly_workflow', 'n8n_run_workflow', 'n8n_workflow_details']);
  });

  it('finds workflows with bounded, normalized output (tags as objects or strings)', async () => {
    const fake = await startFake();
    const result = await adapterFor(fake.url).run(call('n8n_find_workflows', { query: 'stock' }), CTX);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.workflows).toEqual([expect.objectContaining({ id: 'w1', tags: ['pandesh-readonly'], availableInMCP: true })]);
    const all = await adapterFor(fake.url).run(call('n8n_find_workflows', { limit: 500 }), CTX);
    expect(fake.calls.at(-1)!.args.limit).toBe(50);
    expect(JSON.parse(all.output).workflows.find((w: any) => w.id === 'w2').tags).toEqual(['finance']);
  });

  it('runs a workflow tagged pandesh-readonly: production mode, trigger node, polls to success, returns the last node output', async () => {
    const fake = await startFake({ runningReads: 2 });
    const result = await adapterFor(fake.url).run(call('n8n_run_readonly_workflow', { workflowId: 'w1', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX);
    expect(result.status).toBe('succeeded');
    expect(result.resultCategory).toBe('n8n_workflow_succeeded');
    expect(JSON.parse(result.output)).toMatchObject({ status: 'success', executionId: 'e1', lastNode: 'Respond', output: '[{"total":42}]' });
    const exec = fake.calls.find((c) => c.tool === 'execute_workflow')!;
    expect(exec.args).toMatchObject({ workflowId: 'w1', executionMode: 'production', triggerNodeName: 'Pandesh calls' });
    expect(fake.calls.filter((c) => c.tool === 'get_workflow_execution')).toHaveLength(3);
    expect(fake.calls.find((c) => c.tool === 'get_workflow_execution')!.args).toMatchObject({ includeData: true, executionId: 'e1' });
  });

  it('refuses an untagged or unknown workflow for the read-only tool, without executing anything (fails closed)', async () => {
    const fake = await startFake();
    const adapter = adapterFor(fake.url);
    const untagged = await adapter.run(call('n8n_run_readonly_workflow', { workflowId: 'w2' }), CTX);
    expect(untagged.status).toBe('failed');
    expect(untagged.output).toMatch(/pandesh-readonly/);
    const unknown = await adapter.run(call('n8n_run_readonly_workflow', { workflowId: 'nope' }), CTX);
    expect(unknown.status).toBe('failed');
    expect(fake.tools()).not.toContain('execute_workflow');
  });

  it('n8n_run_workflow runs any published, MCP-available workflow', async () => {
    const fake = await startFake();
    const result = await adapterFor(fake.url).run(call('n8n_run_workflow', { workflowId: 'w2', inputs: { webhookData: { method: 'POST', body: { text: 'hello' } }, evil: 1 } }), CTX);
    expect(result.status).toBe('succeeded');
    expect(fake.calls.find((c) => c.tool === 'execute_workflow')!.args).toMatchObject({ workflowId: 'w2', executionMode: 'production', inputs: { webhookData: { method: 'POST', body: { text: 'hello' } } } });
    expect(fake.calls.find((c) => c.tool === 'execute_workflow')!.args.inputs.evil).toBeUndefined();
  });

  // Live run on the scratch instance (Build 300): the model passed {chatInput} to a webhook workflow; n8n refused the start
  // with executionId null, and the adapter waited 90 s on an execution called "null".
  it('shapes the payload for the trigger: a message or a mis-wrapped chatInput reaches a webhook as {"text": ...}', async () => {
    const fake = await startFake();
    const adapter = adapterFor(fake.url);
    for (const args of [{ message: 'hello' }, { inputs: { chatInput: 'hello' } }]) {
      const result = await adapter.run(call('n8n_run_workflow', { workflowId: 'w2', ...args }), CTX);
      expect(result.status).toBe('succeeded');
    }
    const data = await adapter.run(call('n8n_run_workflow', { workflowId: 'w2', data: { amount: 84 } }), CTX);
    expect(data.status).toBe('succeeded');
    const sent = fake.calls.filter((c) => c.tool === 'execute_workflow').map((c) => c.args.inputs);
    expect(sent).toEqual([
      { webhookData: { method: 'POST', body: { text: 'hello' } } },
      { webhookData: { method: 'POST', body: { text: 'hello' } } },
      { webhookData: { method: 'POST', body: { amount: 84 } } },
    ]);
  });

  it('reports a start n8n refused (executionId null, status error) at once, with n8n\'s reason, and never polls', async () => {
    const fake = await startFake({ refuseStart: 'Webhook body is missing the field "text"' });
    const result = await adapterFor(fake.url).run(call('n8n_run_workflow', { workflowId: 'w2', inputs: { webhookData: { method: 'POST', body: {} } } }), CTX);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('n8n_tool_error');
    expect(result.output).toMatch(/did not start the workflow: Webhook body is missing the field "text"/);
    expect(result.output).not.toMatch(/null/);
    expect(fake.tools()).not.toContain('get_workflow_execution');
  });

  it('fails clearly for a workflow not available in MCP or not published, and never falls back to manual mode', async () => {
    const fake = await startFake();
    const adapter = adapterFor(fake.url);
    for (const tool of ['n8n_run_workflow', 'n8n_run_readonly_workflow']) {
      const noMcp = await adapter.run(call(tool, { workflowId: 'w4' }), CTX);
      expect(noMcp.status).toBe('failed');
      expect(noMcp.output).toBe('workflow w4 is not available in MCP; enable it in n8n workflow settings');
      const draft = await adapter.run(call(tool, { workflowId: 'w3' }), CTX);
      expect(draft.status).toBe('failed');
      expect(draft.output).toBe('workflow w3 is not published in n8n');
    }
    expect(fake.tools()).not.toContain('execute_workflow');
    expect(JSON.stringify(fake.calls)).not.toContain('manual');
  });

  it('returns status running with the execution id when the wait deadline passes', async () => {
    const fake = await startFake({ runningReads: Infinity });
    const result = await adapterFor(fake.url, { maxWaitMs: 60, pollIntervalMs: 10 }).run(call('n8n_run_workflow', { workflowId: 'w2', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX);
    expect(result.status).toBe('succeeded');
    expect(result.resultCategory).toBe('n8n_workflow_running');
    expect(JSON.parse(result.output)).toMatchObject({ status: 'running', executionId: 'e1' });
    expect(fake.tools().filter((t) => t === 'get_workflow_execution').length).toBeLessThan(15);
  });

  it('stops waiting when the caller aborts', async () => {
    const fake = await startFake({ runningReads: Infinity });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    const result = await adapterFor(fake.url, { maxWaitMs: 5_000, pollIntervalMs: 10 }).run(call('n8n_run_workflow', { workflowId: 'w2', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), { ...CTX, signal: controller.signal });
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('n8n_cancelled');
  });

  it('401: re-reads the token once; a rotated token then works', async () => {
    const fake = await startFake();
    const readToken = vi.fn().mockResolvedValueOnce('old-stale-token-value-123456').mockResolvedValue(TOKEN);
    const adapter = adapterFor(fake.url, { readToken });
    const result = await adapter.run(call('n8n_find_workflows'), CTX);
    expect(result.status).toBe('succeeded');
    expect(readToken).toHaveBeenCalledTimes(2);
    expect(adapter.health().state).toBe('available');
    await adapter.run(call('n8n_find_workflows'), CTX);
    expect(readToken).toHaveBeenCalledTimes(2); // cached after that
  });

  it('401 that persists: authorization_required, one re-read only, and the registry refuses the next dispatch with the reason', async () => {
    const fake = await startFake();
    const readToken = vi.fn(async () => 'always-wrong-token-value-123456');
    const adapter = adapterFor(fake.url, { readToken });
    const result = await adapter.run(call('n8n_find_workflows'), CTX);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('n8n_authorization_required');
    expect(readToken).toHaveBeenCalledTimes(2);
    expect(adapter.health().state).toBe('authorization_required');
    const registry = new GovernedCapabilityRegistry().register(adapter);
    const denied = await registry.run(call('n8n_find_workflows'), CTX);
    expect(denied.resultCategory).toBe('capability_unavailable');
    expect(denied.output).toMatch(/authorization_required.*pandesh\/n8n\/mcp-token/);
    expect(readToken).toHaveBeenCalledTimes(2);
  });

  it('missing token: authorization_required with an actionable reason', async () => {
    const fake = await startFake();
    const adapter = adapterFor(fake.url, { readToken: async () => null });
    const result = await adapter.run(call('n8n_find_workflows'), CTX);
    expect(result.status).toBe('failed');
    expect(result.output).toBe(N8N_TOKEN_MISSING_REASON);
    expect(adapter.health()).toMatchObject({ state: 'authorization_required', reason: N8N_TOKEN_MISSING_REASON });
    expect(fake.calls).toHaveLength(0);
  });

  it('n8n down: unavailable; the cached failure turns stale after a while so the next call can find out n8n is back', async () => {
    const dead = http.createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(dead.address() as AddressInfo).port}/mcp-server/http`;
    await new Promise((r) => dead.close(r));
    let clock = Date.parse('2026-12-07T10:00:00Z');
    const adapter = adapterFor(url, { now: () => clock });
    const result = await adapter.run(call('n8n_find_workflows'), CTX);
    expect(result.resultCategory).toBe('n8n_unavailable');
    expect(adapter.health().state).toBe('unavailable');
    clock += 31_000;
    expect(adapter.health().state).toBe('stale');
  });

  it('MCP access disabled in n8n: unavailable with the way to enable it', async () => {
    const fake = await startFake({ disabled: true });
    const adapter = adapterFor(fake.url);
    const result = await adapter.run(call('n8n_find_workflows'), CTX);
    expect(result.output).toMatch(/MCP access is disabled.*Instance-level MCP/);
    expect(adapter.health().state).toBe('unavailable');
  });

  it('refuses a non-loopback host without any network call', async () => {
    const fetchImpl = vi.fn();
    expect(n8nUrlProblem('http://127.0.0.1:5678/mcp-server/http')).toBeNull();
    expect(n8nUrlProblem('http://localhost:5678/x')).toBeNull();
    expect(n8nUrlProblem('http://[::1]:5678/x')).toBeNull();
    expect(n8nUrlProblem('http://n8n.example.com/mcp')).toMatch(/not a loopback/);
    expect(n8nUrlProblem('http://10.0.0.5:5678/mcp')).toMatch(/not a loopback/);
    expect(n8nUrlProblem('http://127.0.0.1.evil.com/mcp')).toMatch(/not a loopback/);
    const adapter = createN8nCapabilityAdapter({ baseUrl: 'http://n8n.example.com/mcp', fetchImpl: fetchImpl as unknown as typeof fetch, readToken: async () => TOKEN });
    expect(adapter.health().state).toBe('unavailable');
    const result = await adapter.run(call('n8n_run_workflow', { workflowId: 'w1', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX);
    expect(result.status).toBe('failed');
    expect(result.output).toMatch(/loopback/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never lets the token reach a result, an error, or the recorded arguments', async () => {
    const leaky = await startFake({ leakToken: true });
    const adapter = adapterFor(leaky.url);
    const results = [
      await adapter.run(call('n8n_find_workflows'), CTX),
      await adapter.run(call('n8n_run_workflow', { workflowId: 'w1', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX),
      await adapter.run(call('n8n_workflow_details', { workflowId: 'w1' }), CTX),
    ];
    for (const r of results) expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(results[0].output).toContain('[redacted]');
    const redacted = adapter.redactArguments!('n8n_run_workflow', { workflowId: 'w1', inputs: { chatInput: `use ${TOKEN} please` } });
    expect(JSON.stringify(redacted)).not.toContain(TOKEN);
    const good = await startFake();
    const ok = await adapterFor(good.url).run(call('n8n_run_workflow', { workflowId: 'w2', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX);
    expect(JSON.stringify(ok)).not.toContain(TOKEN);
  });

  it('parses SSE and plain-JSON MCP bodies', async () => {
    expect(parseMcpBody('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\n')).toEqual({ jsonrpc: '2.0', id: 1, result: { a: 1 } });
    expect(parseMcpBody('{"jsonrpc":"2.0","id":2,"result":{"b":2}}')).toEqual({ jsonrpc: '2.0', id: 2, result: { b: 2 } });
    expect(() => parseMcpBody('<html>nope</html>')).toThrow();
    const plain = await startFake({ plainJson: true });
    const result = await adapterFor(plain.url).run(call('n8n_run_readonly_workflow', { workflowId: 'w1', inputs: { webhookData: { method: 'POST', body: { text: 'hi' } } } }), CTX);
    expect(result.status).toBe('succeeded');
  });

  it('reads a finished execution later with n8n_execution_result', async () => {
    const fake = await startFake();
    const result = await adapterFor(fake.url).run(call('n8n_execution_result', { workflowId: 'w1', executionId: 'e1' }), CTX);
    expect(JSON.parse(result.output)).toMatchObject({ status: 'success', lastNode: 'Respond' });
    const bad = await adapterFor(fake.url).run(call('n8n_execution_result', { workflowId: 'w1' }), CTX);
    expect(bad.resultCategory).toBe('invalid_arguments');
  });

  it('decodes a credential blob saved as UTF-16 (Credential Manager UI) or UTF-8 (Pandesh vault)', () => {
    expect(decodeCredentialBlob(Buffer.from('abc.def-123', 'utf16le'))).toBe('abc.def-123');
    expect(decodeCredentialBlob(Buffer.from('abc.def-123', 'utf8'))).toBe('abc.def-123');
  });

  it('offers the n8n tools when the user asks for n8n or a workflow run, and not for plain chat', () => {
    const names = ['get_weather', 'n8n_find_workflows', 'n8n_run_workflow', 'resolve_time'];
    const caps = new Map([['get_weather', { capabilityId: 'weather', deferred: true }], ['n8n_find_workflows', { capabilityId: 'n8n', deferred: true }], ['n8n_run_workflow', { capabilityId: 'n8n', deferred: true }]]);
    expect(selectChatTools(names, { requestText: 'Run my n8n workflow for the daily report', capabilities: caps }).offered.has('n8n_run_workflow')).toBe(true);
    expect(selectChatTools(names, { requestText: 'Find the workflow that sends invoices', capabilities: caps }).offered.has('n8n_find_workflows')).toBe(true);
    expect(selectChatTools(names, { requestText: 'What is the weather in Ulm?', capabilities: caps }).offered.has('n8n_run_workflow')).toBe(false);
  });

  // Live run on the scratch instance (Build 300): the chat bridge never loaded the n8n capability, so the model was
  // offered no n8n tool and answered "I do not have access to any n8n workflows".
  it('the chat bridge loads the n8n capability for an n8n request, and not for plain chat', () => {
    expect(selectCapabilitiesForIntent('Which workflows do I have in n8n that you can run?')).toContain('n8n');
    expect(selectCapabilitiesForIntent('Run the summarize workflow')).toContain('n8n');
    expect(selectCapabilitiesForIntent('What is the weather in Ulm?')).not.toContain('n8n');
  });
});
