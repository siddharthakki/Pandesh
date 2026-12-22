/**
 * Jarvis Connector Foundation — the one addition layered in front of
 * `dispatchCapability` (core/domain/capabilityDispatch.ts) for connector
 * tools: a read/draft/execute permission gate (requirement #2). Everything
 * else — approval envelope, evidence, idempotency, redaction, cancellation,
 * bounded execution — is the unmodified M38 fabric; this module never
 * duplicates it.
 *
 * The gate runs strictly before `dispatchCapability`: an ungranted tier never
 * creates an approval, never calls the adapter, and never reaches health
 * checks. A `read` grant therefore cannot execute a `draft`/`execute` tool no
 * matter what the caller (including model-proposed tool calls) asks for,
 * because the tier is fixed by the adapter's own tool -> tier map
 * (`ConnectorCapabilityAdapter.tier`), never by caller-supplied arguments.
 */
import type { CoreDatabase } from '../db/connection';
import type { CapabilityDispatchResult } from '../shared/wireTypes';
import type { ConnectorId } from '../shared/wireTypes';
import { dispatchCapability, ensureCapabilityAttempt, type DispatchCapabilityInput } from './capabilityDispatch';
import { hasConnectorPermission } from './connectors';
import { recordRuntimeEvent } from './runtimeEvents';
import { getGmailDraftBinding } from './gmailDrafts';
import { judgeConnectorMutationIntent, saysNobodyMailed } from './connectorIntent';
import { personsRequest } from '../runtime/scheduledRequest';
import { SCHEDULER_CLIENT_ID } from './processTerminationPolicy';
import { asksForRepeat, externalActionDone, externalActionFingerprint, recordExternalActionDone } from './externalActionGuard';
import { buildGmailSendPresentation } from '../runtime/connectors/gmailDraftDigest';
import type { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import type { ConnectorAdapter } from '../runtime/connectors/connectorCapability';

/** The message of the turn that a delegated attempt or a mission step works for, or null when the attempt is that turn itself. */
export function personsMessageBehind(db: CoreDatabase, attemptId: string | null | undefined): string | null {
  const parentOf = (id: string) => db.get<{ parentAttemptId: string | null }>('SELECT parentAttemptId FROM attempts WHERE id = ?', [id])?.parentAttemptId ?? null;
  let root = attemptId ? parentOf(attemptId) : null;
  if (!root) return null;
  for (let i = 0; i < 10; i += 1) { const up = parentOf(root); if (!up) break; root = up; }
  const asked = db.get<{ currentMessage: string; clientId: string }>('SELECT r.currentMessage AS currentMessage, r.clientId AS clientId FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [root]);
  return asked ? personsRequest(asked.currentMessage, asked.clientId === SCHEDULER_CLIENT_ID) : null;
}

async function dispatchConnectorActionGated(
  db: CoreDatabase,
  registry: GovernedCapabilityRegistry,
  adapters: Map<ConnectorId, ConnectorAdapter>,
  input: DispatchCapabilityInput & {
    /** The user's own request this tool call serves. A read-only or suggestion-only request cannot reach a mutation approval. */
    requestText?: string;
  },
): Promise<CapabilityDispatchResult> {
  const classification = registry.classify(input.toolName);
  if (!classification) {
    const attemptId = ensureCapabilityAttempt(db, input);
    return { outcome: 'unknown_tool', attemptId };
  }
  const adapter = [...adapters.values()].find((candidate) => candidate.id === classification.capabilityId);
  if (!adapter) {
    // Not a connector tool at all (e.g. workspace/github/research) — fall
    // through to the unmodified fabric, no tier gate applies.
    return dispatchCapability(db, registry, input);
  }

  const tier = adapter.tier(input.toolName);
  if (!hasConnectorPermission(db, adapter.connectorId, tier)) {
    const attemptId = ensureCapabilityAttempt(db, input);
    recordRuntimeEvent(db, {
      domain: 'connector',
      entityId: adapter.connectorId,
      eventType: 'connector_action_permission_denied',
      actor: input.actor,
      clientId: input.clientId,
      metadata: { connectorId: adapter.connectorId, tier, toolName: input.toolName },
    });
    return {
      outcome: 'denied',
      attemptId,
      reason: `connector '${adapter.connectorId}' does not have the '${tier}' permission granted for '${input.toolName}'`,
    };
  }

  // The user's own words decide whether a calendar or inbox mutation may even ask for approval. A suggestion-only
  // request ("suggest three slots without creating events") is refused here, before any approval exists.
  // A specialist's request text is a brief that another model wrote: "only suggest slots" can arrive as "create an event". The person's own
  // message behind it is judged as well, and either one refuses.
  const personsMessage = personsMessageBehind(db, input.permissionScope ?? input.scopeIdentity ?? input.ownerAttemptId);
  const own = judgeConnectorMutationIntent(input.toolName, input.requestText);
  const intent = own.allowed ? judgeConnectorMutationIntent(input.toolName, personsMessage) : own;
  if (!intent.allowed) {
    const attemptId = ensureCapabilityAttempt(db, input);
    recordRuntimeEvent(db, {
      domain: 'connector',
      entityId: adapter.connectorId,
      eventType: 'connector_action_refused_by_request_intent',
      actor: input.actor,
      clientId: input.clientId,
      metadata: { connectorId: adapter.connectorId, tier, toolName: input.toolName },
    });
    // The same refusal on the turn that asked, where escalation looks: a bigger model would meet the same rule.
    const turn = input.actingAttemptId ?? input.ownerAttemptId ?? input.permissionScope ?? input.scopeIdentity;
    if (turn && db.get('SELECT 1 FROM attempts WHERE id = ?', [turn])) {
      recordRuntimeEvent(db, { domain: 'attempt', entityId: turn, eventType: 'connector_action_refused_by_request_intent', actor: input.actor, clientId: input.clientId, metadata: { connectorId: adapter.connectorId, toolName: input.toolName } });
    }
    return { outcome: 'denied', attemptId, reason: intent.reason };
  }

  if (input.toolName === 'gmail_send_draft') {
    return dispatchGmailSendDraft(db, registry, input);
  }

  // Connectors that bind live state into the approval (Calendar: the exact
  // event, plus an etag the executor re-checks) get to rewrite the arguments
  // and supply the card text BEFORE any approval exists. A refusal here never
  // creates an approval.
  if (adapter.prepare && tier !== 'read') {
    // "Cancel my 3pm with Sam but don't send a notice": the card and the call to Google both keep to it.
    const quiet = (input.toolName === 'calendar_create_event' || input.toolName === 'calendar_update_event' || input.toolName === 'calendar_delete_event') && (saysNobodyMailed(input.requestText) || saysNobodyMailed(personsMessage));
    // Only Core sets this, from the person's words: a model that passes it itself would have the card say "as you asked".
    // Some models wrap the arguments once more; the adapter reads the inner ones, so they are unwrapped before anything is set.
    const inner = input.arguments.arguments;
    const wrapped = input.toolName.startsWith('calendar_') && inner !== null && typeof inner === 'object' && !Array.isArray(inner);
    const { arguments: _wrapper, ...outer } = input.arguments;
    const asked: Record<string, unknown> = wrapped ? { ...outer, ...(inner as Record<string, unknown>) } : input.arguments;
    const { notifyAttendees: _fromModel, guestsLeftOff, ...given } = asked;
    const prepared = await adapter.prepare(input.toolName, quiet ? { ...given, notifyAttendees: false, ...(guestsLeftOff ? { guestsLeftOff } : {}) } : given, input.signal);
    if (!prepared.ok) {
      const attemptId = ensureCapabilityAttempt(db, input);
      return { outcome: 'denied', attemptId, reason: prepared.reason };
    }
    return dispatchCapability(db, registry, {
      ...input,
      arguments: prepared.arguments,
      ...(prepared.presentation ? { connectorPresentation: prepared.presentation } : {}),
    });
  }

  return dispatchCapability(db, registry, input);
}

/**
 * `gmail_send_draft`'s only argument is a draft ID — it carries no content of
 * its own to show a human. This builds the send-confirmation approval from
 * the digest and content recorded when the draft was created
 * (`core/domain/gmailDrafts.ts`, written by `gmail_create_draft`'s executor)
 * and freezes that digest into the approval as `gmailDraftProposal`, so
 * `gwsGmailAdapter.ts`'s executor can re-verify it against a fresh read of
 * the live draft immediately before sending. Refuses before ever creating an
 * approval when no binding exists — there is nothing safe to ask a human to
 * confirm sending.
 */
function dispatchGmailSendDraft(
  db: CoreDatabase,
  registry: GovernedCapabilityRegistry,
  input: DispatchCapabilityInput,
): Promise<CapabilityDispatchResult> {
  const draftId = typeof input.arguments.draftId === 'string' ? input.arguments.draftId.trim() : '';
  const binding = draftId ? getGmailDraftBinding(db, draftId) : undefined;
  if (!binding) {
    const attemptId = ensureCapabilityAttempt(db, input);
    return Promise.resolve({
      outcome: 'denied',
      attemptId,
      reason: draftId
        ? `no approved draft is on record for draft id '${draftId}'; create and approve the draft again before sending`
        : 'gmail_send_draft requires a draftId',
    });
  }
  return dispatchCapability(db, registry, {
    ...input,
    gmailDraftProposal: {
      expectedDigest: binding.digest,
      presentation: { ...buildGmailSendPresentation({
        accountEmail: binding.accountEmail,
        draftId: binding.draftId,
        threadId: binding.threadId,
        to: binding.to,
        cc: binding.cc,
        bcc: binding.bcc,
        subject: binding.subject,
        bodyText: binding.bodyText,
        bodyHtml: binding.bodyHtml,
      }) },
    },
  });
}

/**
 * The connector gate, plus duplicate protection for 'execute' actions (send, create, change): an identical action that
 * already succeeded in the last 24 hours is not asked for approval or run again unless the person's own words ask for
 * it again. The same call re-dispatched (a refreshed card, a restart) still returns its own result. See externalActionGuard.ts.
 */
export async function dispatchConnectorAction(
  db: CoreDatabase,
  registry: GovernedCapabilityRegistry,
  adapters: Map<ConnectorId, ConnectorAdapter>,
  input: DispatchCapabilityInput & { requestText?: string },
): Promise<CapabilityDispatchResult> {
  const classification = registry.classify(input.toolName);
  const adapter = classification ? [...adapters.values()].find((candidate) => candidate.id === classification.capabilityId) : undefined;
  if (!adapter || adapter.tier(input.toolName) !== 'execute') return dispatchConnectorActionGated(db, registry, adapters, input);
  const fingerprint = externalActionFingerprint(adapter.connectorId, input.toolName, input.arguments);
  const done = externalActionDone(db, fingerprint);
  if (done && !asksForRepeat(input.requestText)) {
    const attemptId = ensureCapabilityAttempt(db, input);
    if (done.attemptId !== attemptId) {
      recordRuntimeEvent(db, { domain: 'connector', entityId: adapter.connectorId, eventType: 'connector_action_duplicate_refused', actor: input.actor, clientId: input.clientId, metadata: { connectorId: adapter.connectorId, toolName: input.toolName, doneAt: done.at } });
      return { outcome: 'denied', attemptId, reason: `this exact action ('${input.toolName}') already succeeded at ${done.at}; it was not repeated. If the person really wants it again they must ask for it again.` };
    }
  }
  const result = await dispatchConnectorActionGated(db, registry, adapters, input);
  if (result.outcome === 'executed' && result.toolInvocation.status === 'succeeded') {
    try { recordExternalActionDone(db, { attemptId: result.attemptId, connectorId: adapter.connectorId, toolName: input.toolName, arguments: input.arguments }); } catch { /* the action happened; a missing record only loses the duplicate guard */ }
  }
  return result;
}
