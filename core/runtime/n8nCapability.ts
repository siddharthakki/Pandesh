/**
 * Governed capability 'n8n': find and run workflows in the owner's local n8n through its instance-level MCP server.
 *
 * n8n exposes ~65 MCP tools, many of which change or delete workflows, list credentials and edit data tables. This
 * adapter can call exactly four of them (`ALLOWED_N8N_TOOLS`), enforced in one place (`callTool`): search, read the
 * trigger details, execute, read an execution. Running a workflow goes through Pandesh's normal approval path
 * (`n8n_run_workflow` is consequential); only a workflow the owner tagged `pandesh-readonly` in n8n runs without a card
 * (`n8n_run_readonly_workflow`), and that tag is verified against n8n at run time, failing closed.
 *
 * The bearer token lives in Windows Credential Manager (`pandesh/n8n/mcp-token`); it is read in Core, cached in memory,
 * re-read once after a 401, and never placed in a result, an argument record or an error. Business data stays local: the
 * endpoint must be a loopback address.
 */
import type { CapabilityHealth, CapabilityRisk, GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall, ModelToolDefinition } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import { redactSecrets } from '../platform/credentialStore';
import { credentialNamespace, readWindowsCredential } from '../platform/windowsCredentialRead';

/** The only n8n MCP tools this adapter will ever call. Everything else (update/archive/publish, credentials, data tables, agents) is refused. */
export const ALLOWED_N8N_TOOLS: ReadonlySet<string> = new Set(['search_workflows', 'get_workflow_details', 'execute_workflow', 'get_workflow_execution']);
export const READONLY_TAG = 'pandesh-readonly';
export const DEFAULT_N8N_MCP_URL = 'http://127.0.0.1:5678/mcp-server/http';

const REQUEST_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 1_000;
const MAX_WAIT_MS = 90_000;
const RECHECK_AFTER_MS = 30_000;
const MAX_OUTPUT_CHARS = 6_000;
const MAX_FIND_ITEMS = 50;
const MAX_INPUT_CHARS = 20_000;
const TERMINAL_STATUSES = new Set(['success', 'error', 'crashed', 'canceled', 'cancelled', 'failed']);

export const N8N_TOKEN_MISSING_REASON = 'n8n token missing: save it in Windows Credential Manager as the generic credential pandesh/n8n/mcp-token';

export interface N8nCapabilityOptions {
  fetchImpl?: typeof fetch;
  /** MCP endpoint; default PANDESH_N8N_MCP_URL, then the local n8n. Must be a loopback address. */
  baseUrl?: string;
  /** Returns the bearer token, or null when none is saved. Default: Windows Credential Manager. */
  readToken?: () => Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  requestTimeoutMs?: number;
}

export type N8nCapabilityAdapter = GovernedCapabilityAdapter & {
  /** One cheap read through the allowlisted search to learn the real health (never called by health() itself). */
  probeHealth(): Promise<void>;
  /** The single door to n8n (used by the tools and by tests): throws for any tool outside ALLOWED_N8N_TOOLS. Returns the tool's text. */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>;
};

class N8nAuthError extends Error {}
class N8nUnavailableError extends Error {}
class N8nToolError extends Error {}
class N8nCancelled extends Error {}

/** A loopback-only check on the endpoint; returns the problem, or null when the URL is acceptable. */
export function n8nUrlProblem(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return 'the n8n MCP URL is not a valid URL'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'the n8n MCP URL must be http or https';
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return null;
  return 'refused: the n8n MCP URL is not a loopback address (business data stays on this PC)';
}

function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}... [truncated ${text.length - max} characters]` : text;
}

function tryJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Breadth-first search for a key, so the shallowest match wins and a node's own `status` field never shadows the execution's. */
function findKey(root: unknown, key: string, maxDepth: number): unknown {
  let level: unknown[] = [root];
  for (let depth = 0; depth <= maxDepth && level.length; depth += 1) {
    const next: unknown[] = [];
    for (const node of level) {
      if (!isObject(node)) continue;
      if (key in node) return node[key];
      next.push(...Object.values(node).filter(isObject));
    }
    level = next;
  }
  return undefined;
}

/** Parses an MCP HTTP body: SSE (`event: message` / `data: {json}`) or a plain JSON body. */
export function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const plain = tryJson(trimmed);
    if (plain !== undefined) return plain;
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const parsed = tryJson(line.slice(5).trim());
      if (parsed !== undefined) return parsed;
    }
  }
  throw new N8nUnavailableError('n8n returned a reply that is not a JSON-RPC message');
}

function deepRedact(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((v) => deepRedact(v, secrets));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepRedact(v, secrets)]));
  return value;
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function workflowIdOf(args: Record<string, unknown>): string | null {
  const id = typeof args.workflowId === 'string' ? args.workflowId.trim() : typeof args.workflowId === 'number' ? String(args.workflowId) : '';
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

interface WorkflowItem { id?: unknown; name?: unknown; description?: unknown; active?: unknown; availableInMCP?: unknown; tags?: unknown }

function extractItems(text: string): WorkflowItem[] {
  const parsed = tryJson(text);
  if (Array.isArray(parsed)) return parsed.filter(isObject);
  if (isObject(parsed)) {
    for (const key of ['data', 'workflows', 'results', 'items']) {
      const candidate = parsed[key];
      if (Array.isArray(candidate)) return candidate.filter(isObject);
    }
  }
  return [];
}

function tagNames(tags: unknown): string[] {
  return Array.isArray(tags) ? tags.map((t) => (typeof t === 'string' ? t : isObject(t) && typeof t.name === 'string' ? t.name : '')).filter(Boolean) : [];
}

interface ExecutionView { status?: string; lastNode?: string; output?: unknown; error?: string }

function viewExecution(text: string): ExecutionView {
  const parsed = tryJson(text);
  if (parsed === undefined) return {};
  let status = findKey(parsed, 'status', 2);
  if (typeof status !== 'string') status = findKey(parsed, 'finished', 2) === true ? 'success' : undefined;
  const resultData = findKey(parsed, 'resultData', 4);
  const view: ExecutionView = { status: typeof status === 'string' ? status.toLowerCase() : undefined };
  if (isObject(resultData)) {
    const runData = isObject(resultData.runData) ? resultData.runData : {};
    const nodes = Object.keys(runData);
    const last = typeof resultData.lastNodeExecuted === 'string' && resultData.lastNodeExecuted in runData ? resultData.lastNodeExecuted : nodes[nodes.length - 1];
    if (last) {
      view.lastNode = last;
      const runs = runData[last];
      const run = Array.isArray(runs) ? runs[runs.length - 1] : undefined;
      const main = isObject(run) && isObject(run.data) && Array.isArray(run.data.main) ? run.data.main : [];
      const items = main.flatMap((branch) => (Array.isArray(branch) ? branch : [])).slice(0, 5).map((item) => (isObject(item) && 'json' in item ? item.json : item));
      if (items.length) view.output = items;
    }
    const err = resultData.error;
    if (isObject(err) && typeof err.message === 'string') view.error = err.message;
  }
  return view;
}

function schema(properties: Record<string, unknown>, required: string[] = []): ModelToolDefinition['parameters'] {
  return { type: 'object', properties, ...(required.length ? { required } : {}) } as ModelToolDefinition['parameters'];
}

export function createN8nCapabilityAdapter(options: N8nCapabilityOptions = {}): N8nCapabilityAdapter {
  const fetcher = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepFor;
  const baseUrl = options.baseUrl ?? process.env.PANDESH_N8N_MCP_URL?.trim() ?? DEFAULT_N8N_MCP_URL;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const readToken = options.readToken ?? (() => readWindowsCredential(`${credentialNamespace()}/n8n/mcp-token`));
  const urlProblem = n8nUrlProblem(baseUrl);

  let tokenCache: string | null = null;
  let rpcId = 0;
  let cached: CapabilityHealth = urlProblem
    ? { state: 'unavailable', reason: urlProblem, checkedAt: new Date(now()).toISOString() }
    : { state: 'available', checkedAt: new Date(now()).toISOString() };

  const setHealth = (state: CapabilityHealth['state'], reason?: string) => {
    cached = { state, ...(reason ? { reason } : {}), checkedAt: new Date(now()).toISOString() };
  };
  /** Never put the token, or anything shaped like one, in text that leaves this adapter. */
  const safe = (text: string): string => redactSecrets(text, tokenCache ? [tokenCache] : []);

  async function getToken(reread = false): Promise<string> {
    if (!reread && tokenCache) return tokenCache;
    let token: string | null;
    try { token = await readToken(); } catch (error) {
      throw new N8nAuthError(`n8n token could not be read from Windows Credential Manager (${error instanceof Error ? error.message : String(error)}); save it as pandesh/n8n/mcp-token`);
    }
    if (!token) { tokenCache = null; throw new N8nAuthError(N8N_TOKEN_MISSING_REASON); }
    tokenCache = token;
    return token;
  }

  async function post(token: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    let text: string;
    try {
      response = await fetcher(baseUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify(body),
        signal: combined,
      });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw new N8nCancelled('cancelled');
      const timedOut = timeout.aborted;
      throw new N8nUnavailableError(timedOut ? 'n8n did not answer in time (is it running?)' : `n8n is not reachable at ${new URL(baseUrl).host} (is the container running?)`);
    }
    if (response.status === 401) throw new N8nAuthError('n8n rejected the token (401): create a new MCP access token in n8n and save it as pandesh/n8n/mcp-token');
    if (/MCP access is disabled/i.test(text)) throw new N8nUnavailableError('n8n MCP access is disabled: enable it in n8n Settings > Instance-level MCP');
    if (!response.ok) throw new N8nUnavailableError(`n8n MCP request failed (HTTP ${response.status})`);
    return parseMcpBody(text);
  }

  /** The one door to n8n: only the four allowlisted tools pass, the token is re-read once after a 401, every request has a timeout. */
  async function callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    if (!ALLOWED_N8N_TOOLS.has(name)) throw new Error(`n8n tool '${name}' is not allowed: Pandesh may only call ${[...ALLOWED_N8N_TOOLS].join(', ')}`);
    if (urlProblem) throw new N8nUnavailableError(urlProblem);
    rpcId += 1;
    const body = { jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name, arguments: args } };
    let reply: unknown;
    try {
      reply = await post(await getToken(), body, signal);
    } catch (error) {
      // A 401 may only mean the owner just saved a new token: read it once more, then give up.
      if (!(error instanceof N8nAuthError) || !tokenCache) throw error;
      tokenCache = null;
      reply = await post(await getToken(true), body, signal);
    }
    setHealth('available');
    const rpc = isObject(reply) ? reply : {};
    if (isObject(rpc.error)) throw new N8nToolError(safe(String(rpc.error.message ?? 'n8n returned an error')));
    const result = isObject(rpc.result) ? rpc.result : {};
    const parts = Array.isArray(result.content) ? result.content : [];
    let text = parts.map((p) => (isObject(p) && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
    if (!text && result.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
    if (result.isError === true) throw new N8nToolError(truncate(safe(text || 'n8n reported an error'), 1_000));
    return text;
  }

  function failure(output: string, category: string): ToolExecutionResult {
    return { status: 'failed', exitCode: null, output: safe(truncate(output)), resultCategory: category };
  }

  function failureFor(error: unknown): ToolExecutionResult {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof N8nCancelled) return failure('The n8n call was cancelled.', 'n8n_cancelled');
    if (error instanceof N8nAuthError) { setHealth('authorization_required', safe(message)); return failure(message, 'n8n_authorization_required'); }
    if (error instanceof N8nUnavailableError) { setHealth('unavailable', safe(message)); return failure(message, 'n8n_unavailable'); }
    if (error instanceof N8nToolError) return failure(`n8n said: ${message}`, 'n8n_tool_error');
    return failure(message, 'n8n_error');
  }

  function ok(output: string, category: string, normalizedArguments: Record<string, unknown>): ToolExecutionResult {
    return { status: 'succeeded', exitCode: 0, output: safe(output), resultCategory: category, normalizedArguments };
  }

  // ── tools ──────────────────────────────────────────────────────────────────────────────────

  async function findWorkflows(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const query = typeof call.arguments.query === 'string' ? call.arguments.query.trim().slice(0, 200) : '';
    const tags = Array.isArray(call.arguments.tags) ? call.arguments.tags.filter((t): t is string => typeof t === 'string').slice(0, 10) : [];
    const requested = Number(call.arguments.limit);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), MAX_FIND_ITEMS) : 25;
    const args: Record<string, unknown> = { limit };
    if (query) args.query = query;
    if (tags.length) args.tags = tags;
    const text = await callTool('search_workflows', args, ctx.signal);
    const items = extractItems(text);
    const shown = items.slice(0, limit).map((w) => ({
      id: w.id, name: typeof w.name === 'string' ? w.name.slice(0, 120) : w.name,
      description: typeof w.description === 'string' ? truncate(w.description, 160) : w.description,
      active: w.active, availableInMCP: w.availableInMCP, tags: tagNames(w.tags),
    }));
    const output = items.length || tryJson(text) !== undefined ? JSON.stringify({ count: items.length, workflows: shown }) : truncate(text);
    return ok(truncate(output), 'n8n_workflows_found', { query, tags, limit });
  }

  async function workflowDetails(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const workflowId = workflowIdOf(call.arguments);
    if (!workflowId) return failure('workflowId must be 1-64 letters, digits, - or _', 'invalid_arguments');
    const text = await callTool('get_workflow_details', { workflowId, detailLevel: 'execution' }, ctx.signal);
    return ok(truncate(text), 'n8n_workflow_details', { workflowId });
  }

  /**
   * One get_workflow_details read before any run: the workflow must be available in MCP and published (never falls back to a
   * manual run), and for the read-only tool it must carry the tag. Returns the problem, or the trigger node name to use.
   */
  async function preflight(workflowId: string, readonly: boolean, signal?: AbortSignal): Promise<{ problem: string } | { triggerNodeName?: string; triggerKind?: string; httpMethod?: string }> {
    let text: string;
    try {
      text = await callTool('get_workflow_details', { workflowId, detailLevel: 'execution' }, signal);
    } catch (error) {
      if (error instanceof N8nToolError && /not available in MCP/i.test(error.message)) return { problem: `workflow ${workflowId} is not available in MCP; enable it in n8n workflow settings` };
      throw error;
    }
    const parsed = tryJson(text);
    const workflow = isObject(parsed) && isObject(parsed.workflow) ? parsed.workflow : undefined;
    if (!workflow) return { problem: `n8n returned no details for workflow ${workflowId}; it was not run` };
    const settings = isObject(workflow.settings) ? workflow.settings : {};
    if (settings.availableInMCP === false || workflow.availableInMCP === false) return { problem: `workflow ${workflowId} is not available in MCP; enable it in n8n workflow settings` };
    const publication = isObject(workflow.publicationStatus) && typeof workflow.publicationStatus.status === 'string' ? workflow.publicationStatus.status : undefined;
    if ((publication !== undefined && publication !== 'published') || workflow.active === false) return { problem: `workflow ${workflowId} is not published in n8n` };
    if (readonly && !tagNames(workflow.tags).some((t) => t.toLowerCase() === READONLY_TAG)) {
      return { problem: `workflow ${workflowId} does not carry the n8n tag '${READONLY_TAG}' (or is unknown); it was not run. Use n8n_run_workflow, which asks for approval` };
    }
    const triggerInfo = String(isObject(parsed) ? parsed.triggerInfo ?? '' : '');
    const names = [...triggerInfo.matchAll(/Node name:\s*([^\r\n]+)/g)].map((m) => m[1].trim());
    // n8n groups triggers under headings such as "Webhook trigger(s):", "Chat trigger(s):", "Form trigger(s):".
    const kinds = [...triggerInfo.matchAll(/^\s*(\w+) trigger\(s\):/gim)].map((m) => m[1].toLowerCase());
    const method = /HTTP Method:\s*([A-Z]+)/.exec(triggerInfo)?.[1];
    return names.length === 1 ? { triggerNodeName: names[0], triggerKind: kinds.length === 1 ? kinds[0] : undefined, httpMethod: method } : {};
  }

  /**
   * The model gives the payload (`message` and/or `data`); the adapter wraps it for the workflow's trigger, because a
   * local model picks n8n's transport shape wrongly (live 2026-12-07: {chatInput} sent twice to a webhook workflow).
   * Webhook: data is the JSON body, a message alone becomes {"text": message}. Chat: the message. Form: the fields.
   * Shapes the model already wrapped correctly (inputs.webhookData / chatInput / formData) pass through.
   */
  function triggerPayload(args: Record<string, unknown>, kind: string | undefined, httpMethod: string | undefined): Record<string, unknown> | undefined {
    const raw = isObject(args.inputs) ? args.inputs : {};
    const message = typeof args.message === 'string' ? args.message : typeof raw.chatInput === 'string' ? raw.chatInput : undefined;
    const webhookBody = isObject(raw.webhookData) && isObject(raw.webhookData.body) ? raw.webhookData.body : undefined;
    const data = isObject(args.data) ? args.data : isObject(raw.formData) ? raw.formData : webhookBody;
    if (kind === 'webhook') {
      if (isObject(raw.webhookData) && !isObject(args.data) && typeof args.message !== 'string') return { webhookData: raw.webhookData };
      return { webhookData: { method: httpMethod ?? 'POST', body: data ?? (message !== undefined ? { text: message } : {}) } };
    }
    if (kind === 'chat') return message !== undefined || data ? { chatInput: message ?? JSON.stringify(data) } : undefined;
    if (kind === 'form') return data || message !== undefined ? { formData: data ?? { text: message } } : undefined;
    // Unknown or several triggers: pass what the model wrapped itself, nothing else.
    const passed: Record<string, unknown> = {};
    for (const key of ['chatInput', 'formData', 'webhookData']) if (key in raw) passed[key] = raw[key];
    return Object.keys(passed).length ? passed : undefined;
  }

  function summarize(workflowId: string, executionId: string, view: ExecutionView, status: string, note?: string): string {
    const body: Record<string, unknown> = { workflowId, executionId, status };
    if (view.lastNode) body.lastNode = view.lastNode;
    if (view.output !== undefined) body.output = truncate(JSON.stringify(view.output), 3_500);
    if (view.error) body.error = truncate(view.error, 500);
    if (note) body.note = note;
    return JSON.stringify(body);
  }

  async function readExecution(workflowId: string, executionId: string, signal?: AbortSignal): Promise<ExecutionView> {
    const text = await callTool('get_workflow_execution', { workflowId, executionId, includeData: true, truncateData: 5 }, signal);
    return viewExecution(text);
  }

  async function runWorkflow(call: ModelToolCall, ctx: ToolExecutionContext, readonly: boolean): Promise<ToolExecutionResult> {
    const workflowId = workflowIdOf(call.arguments);
    if (!workflowId) return failure('workflowId must be 1-64 letters, digits, - or _', 'invalid_arguments');
    const normalized = { workflowId };
    const check = await preflight(workflowId, readonly, ctx.signal);
    if ('problem' in check) return failure(check.problem, readonly && /tag/.test(check.problem) ? 'n8n_not_readonly' : 'n8n_not_runnable');
    const execArgs: Record<string, unknown> = { workflowId, executionMode: 'production' };
    if (check.triggerNodeName) execArgs.triggerNodeName = check.triggerNodeName;
    if (JSON.stringify([call.arguments.inputs, call.arguments.message, call.arguments.data]).length > MAX_INPUT_CHARS) return failure(`inputs are larger than ${MAX_INPUT_CHARS} characters`, 'invalid_arguments');
    const inputs = triggerPayload(call.arguments, check.triggerKind, check.httpMethod);
    if (inputs) execArgs.inputs = inputs;
    const started = await callTool('execute_workflow', execArgs, ctx.signal);
    const parsed = tryJson(started);
    // A refused start comes back as {"executionId":null,"status":"error","error":"..."} (n8n 3.4, live 2026-12-07).
    if (isObject(parsed) && (parsed.success === false || parsed.status === 'error' || parsed.executionId === null)) {
      return failure(`n8n did not start the workflow: ${truncate(String(parsed.error ?? parsed.message ?? started), 500)}`, 'n8n_tool_error');
    }
    const idValue = findKey(parsed, 'executionId', 3) ?? /executionId"?\s*[:=]\s*"?(?!null\b)([A-Za-z0-9_-]+)/.exec(started)?.[1];
    const executionId = typeof idValue === 'string' || typeof idValue === 'number' ? String(idValue) : '';
    if (!executionId) return failure(`n8n did not return an execution id: ${truncate(started, 300)}`, 'n8n_tool_error');

    const deadline = now() + maxWaitMs;
    let view: ExecutionView = {};
    let toolErrors = 0;
    for (;;) {
      if (ctx.signal?.aborted) return failure(`The wait was cancelled; execution ${executionId} may still be running in n8n.`, 'n8n_cancelled');
      try {
        view = await readExecution(workflowId, executionId, ctx.signal);
        toolErrors = 0;
      } catch (error) {
        if (!(error instanceof N8nToolError) || (toolErrors += 1) >= 3) throw error;
      }
      if (view.status && TERMINAL_STATUSES.has(view.status)) break;
      if (now() + pollIntervalMs > deadline) {
        return ok(summarize(workflowId, executionId, view, view.status ?? 'running', `Still running after ${Math.round(maxWaitMs / 1000)} s. Check it later with n8n_execution_result.`), 'n8n_workflow_running', normalized);
      }
      await sleep(pollIntervalMs, ctx.signal);
    }
    const status = view.status!;
    const text = summarize(workflowId, executionId, view, status);
    return status === 'success' ? ok(text, 'n8n_workflow_succeeded', normalized) : { ...failure(text, 'n8n_workflow_failed'), normalizedArguments: normalized };
  }

  async function executionResult(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const workflowId = workflowIdOf(call.arguments);
    const executionId = typeof call.arguments.executionId === 'string' || typeof call.arguments.executionId === 'number' ? String(call.arguments.executionId).trim() : '';
    if (!workflowId || !/^[A-Za-z0-9_-]{1,64}$/.test(executionId)) return failure('workflowId and executionId are required (letters, digits, - or _)', 'invalid_arguments');
    const view = await readExecution(workflowId, executionId, ctx.signal);
    return ok(summarize(workflowId, executionId, view, view.status ?? 'unknown'), 'n8n_execution_read', { workflowId, executionId });
  }

  const RUN_PARAMETERS = schema({
    workflowId: { type: 'string' },
    message: { type: 'string', description: 'Text to hand to the workflow (a webhook receives it as {"text": message})' },
    data: { type: 'object', description: 'Structured fields to hand to the workflow (a webhook receives them as its JSON body, a form as its fields)' },
  }, ['workflowId']);

  const definitions: ModelToolDefinition[] = [
    {
      name: 'n8n_find_workflows',
      description: "List workflows in the owner's local n8n automation (id, name, description, active, availableInMCP, tags). Read-only. Use it first to find the workflowId before details or a run.",
      parameters: schema({ query: { type: 'string', description: 'Words from the workflow name or description' }, tags: { type: 'array', items: { type: 'string' }, description: 'Only workflows that carry all of these n8n tags' }, limit: { type: 'number', description: 'At most this many (max 50)' } }),
    },
    {
      name: 'n8n_workflow_details',
      description: "Show how an n8n workflow is triggered and what inputs it expects. Read-only. Needs the workflowId from n8n_find_workflows.",
      parameters: schema({ workflowId: { type: 'string' } }, ['workflowId']),
    },
    {
      name: 'n8n_run_readonly_workflow',
      description: `Run an n8n workflow that the owner tagged '${READONLY_TAG}' (safe, read-only automations) and return its result. Refuses any workflow without that tag; for those use n8n_run_workflow. Give the payload as message and/or data; Pandesh shapes it for the workflow's trigger.`,
      parameters: RUN_PARAMETERS,
    },
    {
      name: 'n8n_run_workflow',
      description: 'Run any n8n workflow that is available in MCP and return its result. This can have side effects (send mail, change records), so the owner is asked to approve each run. Give the payload as message and/or data; Pandesh shapes it for the workflow trigger.',
      parameters: RUN_PARAMETERS,
    },
    {
      name: 'n8n_execution_result',
      description: 'Read the status and last output of an n8n execution that was started earlier (for a run that was still running). Read-only.',
      parameters: schema({ workflowId: { type: 'string' }, executionId: { type: 'string' } }, ['workflowId', 'executionId']),
    },
  ];

  async function run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      switch (call.name) {
        case 'n8n_find_workflows': return await findWorkflows(call, ctx);
        case 'n8n_workflow_details': return await workflowDetails(call, ctx);
        case 'n8n_run_readonly_workflow': return await runWorkflow(call, ctx, true);
        case 'n8n_run_workflow': return await runWorkflow(call, ctx, false);
        case 'n8n_execution_result': return await executionResult(call, ctx);
        default: return failure(`unknown n8n tool '${call.name}'`, 'capability_unknown_tool');
      }
    } catch (error) {
      return failureFor(error);
    }
  }

  return {
    id: 'n8n',
    definitions: () => definitions,
    classify: (toolName): CapabilityRisk => (['n8n_find_workflows', 'n8n_workflow_details', 'n8n_run_readonly_workflow', 'n8n_execution_result'].includes(toolName) ? 'read_only' : 'consequential'),
    // Cached only. A failure older than RECHECK_AFTER_MS reports 'stale', which the registry lets through, so the next call
    // finds out whether n8n is back (or the token was saved) and updates this record; no timer is needed.
    health: () => {
      if (cached.state === 'available' || urlProblem) return cached;
      return now() - Date.parse(cached.checkedAt) >= RECHECK_AFTER_MS
        ? { state: 'stale', reason: `${cached.state}: ${cached.reason ?? ''} (checking again on the next call)`.trim(), checkedAt: cached.checkedAt }
        : cached;
    },
    redactArguments: (_toolName, args) => deepRedact(args, tokenCache ? [tokenCache] : []) as Record<string, unknown>,
    run,
    callTool,
    async probeHealth() {
      if (urlProblem) return;
      try { await callTool('search_workflows', { limit: 1 }); } catch (error) { failureFor(error); }
    },
  };
}
