/**
 * Jarvis Connector Foundation — one generic `ConnectorCapabilityAdapter`
 * factory shared by Gmail, Google Calendar, WhatsApp, and Printer (see
 * `connectorDefinitions.ts` for the four per-connector configs). Mirrors
 * `githubCapability.ts`'s shape (injectable executor, cached health, bounded
 * timeout, redaction) rather than inventing a new adapter pattern.
 *
 * Foundation-slice honesty (requirement #8, no live email/calendar/WhatsApp/
 * print action): `probe`/`executor` are optional. Production wiring
 * (`connectorDefinitions.ts`) supplies neither, so `health()` can never report
 * `available` (there is no real probe to succeed) and `run()` can never
 * perform a live action — both fail closed with a typed, evidence-safe reason
 * rather than a silent no-op. Tests inject a fake `probe`/`executor` to prove
 * the governed mechanism (permission gate, approval, idempotency, cancellation)
 * works once a real integration is wired in behind the same seam.
 */
import type { ModelToolDefinition, ModelToolCall } from '../modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from '../toolRunner';
import type { CapabilityHealth, CapabilityRisk } from '../governedCapability';
import type { ConnectorId, ConnectorActionTier, ConnectorCapabilityAdapter } from './connectorTypes';

const MAX_ARG_STRING_CHARS = 4_000;

/** Last line of defense: bounds long text fields and strips anything shaped
 * like a credential/token before arguments can ever reach durable evidence.
 * Real secrets never flow through tool arguments in this design (they live in
 * `process.env[credentialEnvVar]`, read only inside the adapter), but this
 * keeps the guarantee structural rather than trusting every future caller. */
function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== 'string') {
      out[key] = value;
      continue;
    }
    let text = value
      .replace(/(bearer\s+)\S+/gi, '$1[redacted]')
      .replace(/(-{5}BEGIN[\s\S]*?-{5}END[^-]*-{5})/g, '[redacted-key-block]');
    if (text.length > MAX_ARG_STRING_CHARS) text = `${text.slice(0, MAX_ARG_STRING_CHARS)}\n…[truncated]`;
    out[key] = text;
  }
  return out;
}

function deniedResult(resultCategory: string, message: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output: message, resultCategory };
}

/** Connector tools Core still dispatches and governs but never offers to the model. */
export const MODEL_HIDDEN_CONNECTOR_TOOLS: ReadonlySet<string> = new Set(['calendar_draft_event', 'gmail_fetch_attachment']);

export interface ConnectorToolSpec {
  name: string;
  tier: ConnectorActionTier;
  /** The tool changes nothing anywhere (a dry-run check), so it runs like a read: no approval card. Its `tier` still decides
   * which permission grant it needs. Calendar's calendar_draft_event is the only one: Gmail's draft tool really creates a draft. */
  readOnly?: boolean;
  description: string;
  parameters: ModelToolDefinition['parameters'];
}

export interface ConnectorProbeResult {
  ok: boolean;
  reason?: string;
}

export type ConnectorProbe = (signal: AbortSignal) => Promise<ConnectorProbeResult>;

export type ConnectorPrepareResult =
  | { ok: true; arguments: Record<string, unknown>; presentation?: Record<string, unknown> }
  | { ok: false; reason: string };
export type ConnectorPrepare = (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ConnectorPrepareResult>;
export type ConnectorExecutor = (toolName: string, args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<ToolExecutionResult>;

export interface ConnectorAdapterConfig {
  connectorId: ConnectorId;
  label: string;
  /** Env var Core reads to decide whether this connector has a credential.
   * Desktop injects it into Core's spawn env only when a stored, decrypted
   * credential exists (`apps/desktop/src/host/connectorCredentials.ts`) —
   * the raw secret is never passed as a tool argument or persisted by Core. */
  credentialEnvVar: string;
  tools: ConnectorToolSpec[];
  /** Live "is this connected right now" check that complements the spawn-time
   * credential env var. Needed for credentials Desktop only learns after Core
   * started (a Google sign-in pushes an access token into the running Core;
   * env is fixed at spawn). Either signal makes the connector configured. */
  isConnected?: () => boolean;
  /** Why the connector is not configured when it is not, if more specific than the generic message. */
  notConfiguredReason?: () => string | undefined;
  /** Optional pre-dispatch hook: may rewrite the arguments the human approves (e.g. bind a
   * fetched etag) and supply the plain-language card text. Returning `denied` stops before
   * any approval exists. Read-tier tools skip it. */
  prepare?: ConnectorPrepare;
  probe?: ConnectorProbe;
  executor?: ConnectorExecutor;
  probeTimeoutMs?: number;
  /** The connected account, used only to scope short handles for opaque ids (opaqueHandles.ts). Never shown to a model. */
  accountKey?: () => string | null;
}

export type ConnectorAdapter = ConnectorCapabilityAdapter & {
  probeHealth(signal?: AbortSignal): Promise<CapabilityHealth>;
  /** Present only for connectors that bind live state into an approval before it is shown. */
  prepare?: ConnectorPrepare;
  accountKey?: () => string | null;
};

export function createConnectorCapabilityAdapter(config: ConnectorAdapterConfig): ConnectorAdapter {
  const toolTier = new Map<string, ConnectorActionTier>(config.tools.map((tool) => [tool.name, tool.tier]));
  const dryRunTools = new Set(config.tools.filter((tool) => tool.readOnly).map((tool) => tool.name));
  let cachedProbeHealth: CapabilityHealth | null = null;

  function isConfigured(): boolean {
    return Boolean(process.env[config.credentialEnvVar]?.trim()) || Boolean(config.isConnected?.());
  }

  function currentHealth(): CapabilityHealth {
    if (!isConfigured()) {
      return { state: 'authorization_required', reason: config.notConfiguredReason?.() ?? `${config.label} credential is not configured`, checkedAt: new Date().toISOString() };
    }
    if (!config.probe) {
      return { state: 'unavailable', reason: `${config.label} live probe is not implemented in this foundation slice`, checkedAt: new Date().toISOString() };
    }
    return cachedProbeHealth ?? { state: 'unavailable', reason: `${config.label} has not been probed yet`, checkedAt: new Date().toISOString() };
  }

  // Build 282 (root cause of the 21:23Z refusals): every Google token push re-probed all four Google connectors at once, for each
  // of three accounts, each probe a gws process with an 8 s limit. Run together they overran the limit and were cut off. One probe
  // per connector at a time (a second request joins the running one), with a 20 s limit.
  let inflight: Promise<CapabilityHealth> | null = null;
  function probeHealth(signal?: AbortSignal): Promise<CapabilityHealth> {
    if (inflight) return inflight;
    inflight = probeOnce(signal).finally(() => { inflight = null; });
    return inflight;
  }
  async function probeOnce(signal?: AbortSignal): Promise<CapabilityHealth> {
    if (!isConfigured()) {
      cachedProbeHealth = null;
      return currentHealth();
    }
    if (!config.probe) return currentHealth();
    const timeoutMs = config.probeTimeoutMs ?? 20_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    // Build 281 (production, 2026-12-05 21:23Z): a probe cut off by its 8 s limit right after a restart ("probe cancelled") turned
    // a working Google Drive "unavailable", so drive_read_file was refused 25 s after drive_search had succeeded, and the owner was
    // told to fix Settings. A probe that only did not finish says nothing about the connection: it keeps a known-good state, else
    // it is "degraded" (calls are still tried and fail or succeed on their own).
    const interrupted = (reason?: string) => controller.signal.aborted || /^probe (?:cancelled|timed out)$/.test(reason ?? '');
    const transient = (reason: string): CapabilityHealth => (cachedProbeHealth?.state === 'available'
      ? { ...cachedProbeHealth, reason: `last check did not finish (${reason}); still using the last good result` }
      : { state: 'degraded', reason: `${config.label} check did not finish (${reason}); calls are still tried`, checkedAt: new Date().toISOString() });
    try {
      const result = await config.probe(controller.signal);
      cachedProbeHealth = result.ok
        ? { state: 'available', checkedAt: new Date().toISOString() }
        : interrupted(result.reason) ? transient(result.reason ?? 'probe cancelled')
        : { state: 'unavailable', reason: result.reason ?? `${config.label} probe failed`, checkedAt: new Date().toISOString() };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      cachedProbeHealth = controller.signal.aborted ? transient(reason) : { state: 'unavailable', reason, checkedAt: new Date().toISOString() };
    } finally {
      clearTimeout(timer);
    }
    return cachedProbeHealth;
  }

  function tierOf(toolName: string): ConnectorActionTier {
    const tier = toolTier.get(toolName);
    if (!tier) throw new Error(`connector '${config.connectorId}' has no tool '${toolName}'`);
    return tier;
  }

  return {
    id: config.connectorId,
    connectorId: config.connectorId,
    definitions: (): ModelToolDefinition[] => config.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
    tier: tierOf,
    classify: (toolName: string): CapabilityRisk => (tierOf(toolName) === 'read' || dryRunTools.has(toolName) ? 'read_only' : 'consequential'),
    health: currentHealth,
    isConfigured,
    redactArguments: (_toolName: string, args: Record<string, unknown>) => redactArgs(args),
    run: async (call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> => {
      if (!isConfigured()) {
        return deniedResult('connector_not_configured', `${config.label} is not configured; no action was taken`);
      }
      if (!config.executor) {
        return deniedResult('connector_not_implemented', `${config.label} live execution is not implemented in this foundation slice; no action was taken`);
      }
      return config.executor(call.name, call.arguments, ctx);
    },
    probeHealth,
    // The governed registry hands every adapter a context object ({ correlationId, signal }); connector prepare hooks take the bare signal.
    ...(config.prepare ? { prepare: ((toolName, args, third) => config.prepare!(toolName, args, third instanceof AbortSignal ? third : (third as { signal?: AbortSignal } | undefined)?.signal)) as ConnectorPrepare } : {}),
    ...(config.accountKey ? { accountKey: config.accountKey } : {}),
  };
}
