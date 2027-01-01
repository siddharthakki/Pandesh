/**
 * M38 — Core-owned governed capability dispatch.
 *
 * The single entry point external-service capability calls (GitHub, governed
 * research, and future adapters) go through when reached from any caller —
 * the extension-host Forge/agent tool-calling path included. Core owns the
 * whole decision: capability health, risk classification, the
 * allow/approval-required/denied decision, the approval envelope and record,
 * redaction, `tool_invocations` evidence, idempotency, adapter dispatch, and
 * the terminal result. A caller (e.g. `src/tools/ToolExecutor.ts`) may only
 * relay a human decision to a *specific* approval id returned here — it must
 * never decide, execute, or record evidence on its own (ADR-7).
 *
 * No new attempt/approval mechanism is introduced: one lightweight anchor
 * attempt is created (or reused, idempotently) per external `correlationId`
 * — e.g. a Forge task id, which today has no Core attempt of its own — and
 * every consequential call on it reuses the exact same
 * `core/domain/approvals.ts` 'mutation' gate and `core/domain/toolInvocations.ts`
 * evidence trail that Saath Kar attempts already use.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { createRequest } from './requests';
import { createAttempt, getAttempt, transitionAttempt, requestCancelAttempt, settleOwnedCapabilityAttempts, setCapabilityExecutionAbort } from './attempts';
import { isTerminalAttemptStatus } from './attemptTransitions';
import { assertPersonDecision } from './personDecision';
import { approvalOwnerEnded, createApproval, expireApproval, resolveApproval as resolveApprovalRecord, listApprovalsForAttempt, getApproval, getApprovalActionArguments, expirePendingApprovalsForAttempt } from './approvals';
import {
  canonicalArgumentsDigest,
  canonicalJson,
  hasProjectedBulkValue,
  projectApprovalArguments,
} from './approvalArguments';
import { startToolInvocation, completeToolInvocation, listToolInvocationsForAttempt } from './toolInvocations';
import { sanitizeToolActivity } from '../shared/toolActivity';
import { withIdempotency, lookupIdempotencyResult } from './idempotency';
import { CoreError } from './errors';
import { getAttemptContext } from './attemptContext';
import { recordResearchProvenance } from './researchProvenance';
import { evaluateMachineControlAuthorization, isUnattendedClientId } from './processTerminationPolicy';
import type {
  ApprovalRecord,
  AttemptRecord,
  ToolInvocationRecord,
  CapabilityDispatchResult,
  CapabilityActionRestoreEntry,
  CapabilityActionsSnapshot,
} from '../shared/wireTypes';
import type { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { insideNamedPlace, type NetworkDrive } from '../runtime/networkPlaces';
import { wholePcReadable } from '../runtime/wholePcRead';
import { READ_TOOLS } from '../runtime/readTools';
import { isBookkeepingTool } from '../runtime/bookkeepingTools';
import { isCredentialFilePath } from '../platform/credentialStore';
import { confinedLauncherForUse, prepareConfinedFolder } from '../runtime/confinedRunner';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import type { ExecutionGrant } from '../security/types';
import { frozenInternet, internetOffRefusal } from './internetAccess';
import { canonicalPathSpelling, freezeRequestPermission, publicWebReadsOpen, readOnlyWorkspaceRefusal, underPath, decidePermission, recordPermissionDecision, sameAuthority, STANDING_AUTHORIZATION_ACTOR } from './permissionModes';
import { PICTURE_COPY_TOOLS } from './pictureCopies';
import { agentScopeForAttempt, allowedMemoryScopes, checkEgress, checkMemoryArguments, checkPathArguments, getAgentDefinition, isToolAllowed, recordScopeRefusal } from './agents';
import { MEMORY_SCOPE_FILTER_ARG } from './memory';
import { windowStepCard, windowStepCover } from './windowSteps';
import { webStepsNeedPerson, type PublicWebFacts } from './publicWebRead';
import { getMemoryLearningPolicy, mayLearnWithoutCard } from './memoryLearning';
import { parseBaselineIdentity, type WriteBaselineIdentity, type WriteProposalPresentation } from '../runtime/writeProposal';
import {
  CORE_POLICY_ACTOR,
  defaultCommandPolicyEnvelope,
  envelopeFromApprovalSummary,
  evaluateGovernedAction,
  type CommandPolicyEnvelope,
  type GovernedActionPolicyResult,
} from '../runtime/commandPolicy';
import {
  AUTHORIZE_MISSION_TOOL,
  evaluateAuthorizedDispatch,
  markMissionAuthorized,
  markMissionRejected,
  recordAuthorizedAction,
} from '../runtime/missionAuthorization';

/**
 * In-process registry of the `AbortController` driving each attempt's
 * currently-executing capability call. Keyed by attemptId so a concurrent
 * `cancelCapabilityAction` call (a separate HTTP request) can abort an
 * adapter call already in flight from another request — cancellation is real
 * process-level abort, not a status flag, matching the existing
 * `toolRunner.ts`/`researchRunner.ts` pattern.
 */
const activeExecutions = new Map<string, AbortController>();
setCapabilityExecutionAbort((attemptId) => {
  activeExecutions.get(attemptId)?.abort();
});

/** Identity/comparison view of an action: bulk arguments projected to their
 * byte length and SHA-256, so a legacy row that stored raw content and a new
 * projected row of the same action compare equal, and the hash still binds
 * the full bytes. */
function actionSummary(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
  return { toolName, arguments: projectApprovalArguments(toolName, args).projected };
}

function approvalActionSummary(summary: Record<string, unknown>): Record<string, unknown> {
  return actionSummary(
    String(summary.toolName ?? ''),
    (summary.arguments ?? {}) as Record<string, unknown>,
  );
}

/**
 * Tools whose result comes out of files on this PC: looking at a page, a render, a PDF from a source. Match of 24 December 2026: a page
 * was edited twice and looked at again in the same words, and the picture of the page before the edits came back. The model saw that
 * nothing had changed and from then on asked for a window one pixel higher each time. Sending, booking and calendar tools are not here:
 * for them the same words again are the same act, whatever happened in between.
 */
const MADE_FROM_FILES = /^(?:inspect_page|create_office_document|export_document_pdf|build_3d_model|build_scene)$|^(?:blender|document|pdf|media|image|workshop|comfyui)_/;

/** Whether anything that may change a file was finished on this PC after this call. */
function changedSince(db: CoreDatabase, call: ToolInvocationRecord): boolean {
  const later = db.all<{ toolName: string }>("SELECT DISTINCT toolName FROM tool_invocations WHERE status = 'succeeded' AND id <> ? AND startedAt >= ?", [call.id, call.endedAt ?? call.startedAt]);
  return later.some((t) => !READ_TOOLS.has(t.toolName) && !isBookkeepingTool(t.toolName));
}

/** Finds the durable invocation belonging to one exact approved action. Before
 * this correction repeated dispatch of an already-approved action always
 * created a new invocation and called the adapter again. Prefer terminal
 * evidence when old data already contains duplicates; otherwise return the
 * single pending invocation so a restarted Core can resume that row rather
 * than minting another one. */
function findMatchingInvocation(
  invocations: ToolInvocationRecord[],
  approval: ApprovalRecord,
): ToolInvocationRecord | undefined {
  const exact = invocations.find((invocation) => invocation.approvalId === approval.id);
  if (exact) return exact;
  const target = canonicalJson(approvalActionSummary(approval.summary));
  const candidates = invocations.filter(
    (invocation) => !invocation.approvalId
      && canonicalJson(actionSummary(invocation.toolName, invocation.argsSummary)) === target
      && invocation.startedAt >= approval.requestedAt,
  );
  return candidates.find((invocation) => invocation.status === 'succeeded')
    ?? candidates.find((invocation) => invocation.status === 'failed' || invocation.status === 'cancelled')
    ?? candidates[0];
}

/** Ensures exactly one Core attempt anchors this correlationId (idempotent —
 * a second call with the same correlationId/clientId never creates a second
 * attempt), then makes sure it is running so approvals can be requested on it.
 *
 * `ownerAttemptId` marks the anchor as belonging to exactly one owning attempt
 * and is written once, at creation. Only such an anchor is ever settled by
 * `settleCapabilityAttempt`; an anchor reused across callers stays open. A
 * settled anchor is never reopened: a replayed dispatch after the owner
 * terminated is refused here rather than mutating the workspace a second
 * time. */
export function ensureCapabilityAttempt(
  db: CoreDatabase,
  input: { correlationId: string; actor: string; clientId: string; ownerAttemptId?: string },
): string {
  // D6: a shared (unowned) conversation anchor settled at Core boot is never
  // reopened either; the conversation's next governed call gets a fresh anchor
  // under the next generation key. Approvals never carry over to it.
  let key = input.correlationId;
  if (!input.ownerAttemptId) {
    for (let generation = 1; ; generation += 1) {
      const existing = lookupIdempotencyResult<string>(db, { key, clientId: input.clientId, routeId: 'm38.capabilityAttempt.ensure' });
      if (!existing) break;
      const anchor = getAttempt(db, existing);
      if (!isTerminalAttemptStatus(anchor.status) || anchor.parentAttemptId) break;
      key = `${input.correlationId}#${generation}`;
    }
  }
  const attemptId = withIdempotency(
    db,
    { key, clientId: input.clientId, routeId: 'm38.capabilityAttempt.ensure' },
    { correlationId: input.correlationId },
    () => {
      const request = createRequest(db, {
        clientId: input.clientId,
        currentMessage: `M38 governed capability dispatch anchor for ${input.correlationId}`,
        requestedMode: 'saath_kar',
        resolvedMode: 'saath_kar',
        routeReason: 'm38_capability_dispatch',
        contextPolicy: {
          includeConversationHistory: false,
          includeProjectContext: false,
          includeRepositoryContext: false,
          includeGlobalStoryContext: false,
        },
        correlationId: input.correlationId,
      });
      const attempt = createAttempt(db, {
        requestId: request.id,
        kind: 'saath_kar',
        actor: input.actor,
        clientId: input.clientId,
        parentAttemptId: input.ownerAttemptId ?? null,
      });
      return attempt.id;
    },
  );
  const attempt = getAttempt(db, attemptId);
  if (isTerminalAttemptStatus(attempt.status)) {
    throw new CoreError(
      'invalid_transition',
      `capability anchor attempt '${attemptId}' is ${attempt.status}; a settled anchor is never reopened`,
    );
  }
  if (attempt.status === 'created') {
    transitionAttempt(db, attemptId, { toStatus: 'running', actor: input.actor, clientId: input.clientId });
  }
  return attemptId;
}

export type { CapabilityAttemptOutcome } from './attempts';

/**
 * Settles the capability anchor attempts an owning attempt created, so a
 * finished owner never leaves its mutation attempt running.
 *
 * Aborts any in-flight adapter on those anchors first, then delegates to the
 * attempt lifecycle, which is also invoked automatically when the owner
 * itself becomes terminal. Shared anchors have no parent and are not
 * selected. Idempotent.
 */
export function settleCapabilityAttempt(
  db: CoreDatabase,
  input: {
    ownerAttemptId: string;
    outcome: import('./attempts').CapabilityAttemptOutcome;
    reason?: string;
    actor: string;
    clientId?: string | null;
  },
): AttemptRecord[] {
  return settleOwnedCapabilityAttempts(db, input);
}

/** Read-only counterpart to `ensureCapabilityAttempt`: finds the anchor
 * attempt already created for this correlationId, if any, WITHOUT ever
 * creating one — a restoration query must never mint a new attempt/approval/
 * idempotency row just by asking whether one exists. */
function findExistingCapabilityAttemptIds(db: CoreDatabase, correlationId: string, clientId: string): string[] {
  const ids: string[] = [];
  for (let generation = 0; ; generation += 1) {
    const key = generation === 0 ? correlationId : `${correlationId}#${generation}`;
    const id = lookupIdempotencyResult<string>(db, { key, clientId, routeId: 'm38.capabilityAttempt.ensure' });
    if (!id) break;
    ids.push(id);
  }
  return ids;
}

/**
 * Every anchor whose cards belong to this correlationId.
 *
 * A caller discovers cards by the identity it knows — a conversation id or a
 * Forge task id. A mission anchors on its own attempt instead, so that Core
 * can settle it when the mission ends, which would otherwise hide its
 * authorization card from that same caller. Owned anchors are therefore
 * resolved through their owning attempt's conversation, keeping discovery
 * unchanged for the caller while ownership stays per mission.
 */
export function findCapabilityAttemptIds(db: CoreDatabase, correlationId: string, clientId: string): string[] {
  const direct = findExistingCapabilityAttemptIds(db, correlationId, clientId);
  const owned = db.all<{ id: string }>(
    `SELECT anchor.id AS id
       FROM attempts anchor
       JOIN attempts owner ON owner.id = anchor.parentAttemptId
       JOIN requests request ON request.id = owner.requestId
      WHERE request.conversationId = ?
      ORDER BY anchor.createdAt`,
    [correlationId],
  ).map((row) => row.id);
  const directAttempts = db.all<{ id: string }>(
    `SELECT a.id AS id
       FROM attempts a
       JOIN requests r ON r.id = a.requestId
      WHERE r.conversationId = ?
      ORDER BY a.createdAt`,
    [correlationId],
  ).map((row) => row.id);
  // A specialist agent's task delegated from a turn in this conversation runs in its own conversation, but its
  // approvals belong to the person in THIS conversation, where the delegating turn is waiting for it.
  const delegated = db.all<{ id: string }>(
    `SELECT child.id AS id
       FROM agent_handoffs h
       JOIN attempts parent ON parent.id = h.parentAttemptId
       JOIN requests pr ON pr.id = parent.requestId
       JOIN attempts child ON child.requestId = h.childRequestId
      WHERE pr.conversationId = ?
      ORDER BY child.createdAt`,
    [correlationId],
  ).map((row) => row.id);
  // Real-world challenge T7: a governed capability inside a specialist (governed_research) anchors its approval on an
  // attempt owned by the child, so the card was only reachable from the Board. Those belong here too.
  const delegatedAnchors = delegated.length
    ? db.all<{ id: string }>(
      `SELECT anchor.id AS id FROM attempts anchor WHERE anchor.parentAttemptId IN (${delegated.map(() => '?').join(',')}) ORDER BY anchor.createdAt`,
      delegated,
    ).map((row) => row.id)
    : [];
  // Release blocker 2026-11-09 (the browser_open_site hang, general form): a governed capability called inside the
  // specialist's own conversation anchors its approval on that conversation's UNOWNED anchor (keyed by the child
  // conversation id), which none of the lookups above reach — the card stayed invisible and the delegating turn waited
  // until it was cancelled. Those anchors belong to the person in THIS conversation too.
  const childConversationAnchors = db.all<{ id: string }>(
    `SELECT anchor.id AS id
       FROM agent_handoffs h
       JOIN attempts parent ON parent.id = h.parentAttemptId
       JOIN requests pr ON pr.id = parent.requestId
       JOIN requests cr ON cr.id = h.childRequestId
       JOIN requests ar ON ar.routeReason = 'm38_capability_dispatch' AND ar.correlationId = cr.conversationId
       JOIN attempts anchor ON anchor.requestId = ar.id
      WHERE pr.conversationId = ? AND cr.conversationId IS NOT NULL
      ORDER BY anchor.createdAt`,
    [correlationId],
  ).map((row) => row.id);
  // Audit 2026-11-30: an unowned anchor is keyed by (correlationId, the clientId that started the turn), so `direct`
  // finds it only for that same client. A turn started by any other client (the ChatGPT connector, a routine, a bot,
  // an API client) left its governed cards invisible in the desktop chat and parked until they expired. Every anchor
  // records its correlationId on its request, so anchors are found by conversation, whichever client made them.
  // Discovery only: creating, resolving and authorizing a card are unchanged.
  const anyClientAnchors = db.all<{ id: string }>(
    `SELECT a.id AS id
       FROM requests r
       JOIN attempts a ON a.requestId = r.id
      WHERE r.routeReason = 'm38_capability_dispatch' AND r.correlationId = ?
      ORDER BY a.createdAt DESC, a.rowid DESC`,
    [correlationId],
  ).map((row) => row.id);
  return [...new Set([...direct.reverse(), ...owned, ...directAttempts, ...delegated, ...delegatedAnchors, ...childConversationAnchors, ...anyClientAnchors])];
}

/**
 * M38 restart restoration: lists the restorable capability actions (mutation
 * approvals, joined with their tool-invocation evidence) anchored on this
 * correlationId's Core attempt, if one exists. Purely a read — never creates
 * an attempt, approval, or idempotency row. This is how a webview recreated
 * after a webview reload or a full Extension Host restart re-derives which
 * approval card(s) to show, from Core's own durable state, without
 * resubmitting the task or creating any new approval/idempotency key.
 */
export function listCapabilityActions(
  db: CoreDatabase,
  input: { correlationId: string; clientId: string },
): CapabilityActionsSnapshot {
  const attemptIds = findCapabilityAttemptIds(db, input.correlationId, input.clientId);
  if (attemptIds.length === 0) return { attemptId: null, actions: [] };

  const approvals = attemptIds.flatMap((id) => listApprovalsForAttempt(db, id).filter((a) => a.kind === 'mutation'));
  const invocations = attemptIds.flatMap((id) => listToolInvocationsForAttempt(db, id));

  const actions: CapabilityActionRestoreEntry[] = approvals.map((approval) => {
    const matchedInvocation = findMatchingInvocation(invocations, approval);
    const toolName = String((approval.summary as Record<string, unknown>).toolName ?? '');
    const args = ((approval.summary as Record<string, unknown>).arguments ?? {}) as Record<string, unknown>;

    const attempt = db.get<{ status: import('../shared/wireTypes').AttemptStatus }>('SELECT status FROM attempts WHERE id = ?', [approval.attemptId]);
    const attemptTerminal = !attempt || isTerminalAttemptStatus(attempt.status);
    if (attemptTerminal && approval.status === 'pending') {
      try {
        expirePendingApprovalsForAttempt(db, approval.attemptId, { actor: 'system:reconcile', reason: 'terminal attempt reconciliation' });
        approval.status = 'expired';
      } catch {}
    }
    // A card whose request has ended (timed out, stopped, lost in a restart) is retired as soon as the chat lists it, so it
    // never shows as actionable; the recovery sweep does the same when no chat is open.
    const ownerEnded = approval.status === 'pending' ? approvalOwnerEnded(db, approval) : null;
    if (ownerEnded) {
      try {
        approval.status = expireApproval(db, approval.id, { actor: 'system:reconcile', reason: `${ownerEnded}; nothing was run` }).status;
      } catch {}
    }

    let outcome: CapabilityActionRestoreEntry['outcome'];
    if (matchedInvocation) {
      outcome = matchedInvocation.status === 'pending' ? 'approved' : matchedInvocation.status;
    } else if (approval.status === 'pending' && !attemptTerminal) {
      outcome = 'pending';
    } else if (approval.status === 'approved') {
      outcome = 'approved';
    } else if (approval.status === 'superseded') {
      // Build 326: a card replaced by a newer request or retired unanswered was never refused by the person.
      outcome = 'superseded';
    } else if (approval.status === 'expired' || approval.status === 'pending') {
      outcome = 'expired';
    } else {
      outcome = 'rejected';
    }

    const actionable = approval.status === 'pending' && !matchedInvocation && !attemptTerminal;

    return {
      approvalId: approval.id,
      attemptId: approval.attemptId,
      kind: approval.kind,
      status: approval.status,
      actionable,
      toolName,
      arguments: args,
      requestedAt: approval.requestedAt,
      resolvedAt: approval.resolvedAt,
      resolution: approval.resolution,
      expectedAttemptRevision: approval.expectedAttemptRevision,
      expectedAttemptStatus: approval.expectedAttemptStatus,
      requestedActionDigest: approval.requestedActionDigest,
      frozenContextHash: approval.frozenContextHash,
      revision: approval.revision,
      presentation: approval.presentation,
      outcome,
      invocation: matchedInvocation
        ? { id: matchedInvocation.id, status: matchedInvocation.status, evidence: matchedInvocation.evidence, exitCode: matchedInvocation.exitCode }
        : null,
      requestedBy: requestingAgent(db, approval.attemptId),
    };
  });

  return { attemptId: attemptIds[0], actions };
}

/**
 * The specialist an approval came from, or null when Pandesh itself asked (Build 161 audit: a delegated agent's card
 * appeared in the person's conversation without saying which agent wanted to act). The approval may sit on the agent's
 * own attempt, on an anchor that attempt owns, or on the unowned anchor of the agent's own conversation.
 */
function requestingAgent(db: CoreDatabase, attemptId: string): { agentId: string; agentName: string } | null {
  try {
    const parentId = db.get<{ parentAttemptId: string | null }>('SELECT parentAttemptId FROM attempts WHERE id = ?', [attemptId])?.parentAttemptId ?? null;
    const scope = agentScopeForAttempt(db, attemptId) ?? (parentId ? agentScopeForAttempt(db, parentId) : null);
    const agentId = scope?.agentId ?? db.get<{ toAgentId: string }>(
      `SELECT h.toAgentId AS toAgentId
         FROM attempts anchor
         JOIN requests ar ON ar.id = anchor.requestId AND ar.routeReason = 'm38_capability_dispatch'
         JOIN requests cr ON cr.conversationId = ar.correlationId
         JOIN agent_handoffs h ON h.childRequestId = cr.id
        WHERE anchor.id = ? LIMIT 1`,
      [attemptId],
    )?.toAgentId ?? null;
    if (!agentId || agentId === 'chief') return null;
    return { agentId, agentName: getAgentDefinition(db, agentId).name };
  } catch {
    return null;
  }
}

export interface DispatchCapabilityInput {
  correlationId: string;
  /** Marks the anchor attempt as owned by exactly this attempt, so Core can
   * settle it when that attempt terminates. Core's own loops set it; HTTP
   * callers never supply it, and their anchors stay shared and unsettled. */
  ownerAttemptId?: string;
  /** Core-owned identity of the real request/attempt authorizing this action.
   * Keeps rejection sticky inside one Saath turn without allowing a rejected
   * action to suppress a later explicit user resubmission. HTTP callers never
   * supply this field. */
  scopeIdentity?: string;
  /** Core-owned identity of the attempt whose frozen permission mode governs this action, when it is not the
   * scopeIdentity (the chat engine's connector bridge). Never part of the approval summary; HTTP callers never set it. */
  permissionScope?: string;
  /** Phase 2b: the attempt whose agent scope governs this call when no other identity names it (memory bridge). Never part of approvals. */
  actingAttemptId?: string;
  toolName: string;
  arguments: Record<string, unknown>;
  cwd: string;
  actor: string;
  clientId: string;
  signal?: AbortSignal;
  /** Core-owned: how many characters of a result the turn's model has room for. It only shapes the answer; never part of approvals. */
  resultRoomChars?: number;
  /** Core-owned: the turn runs on a LOCAL model. Owner 2026-12-18/19: then reading an ordinary file anywhere on the PC
   * (wholePcRead.ts) asks no card. A cloud turn never sets it. HTTP callers never supply it. */
  localModelTurn?: boolean;
  /** Core-owned: network places the person named in this message (networkPlaces.ts). A model on this PC reads there without a card. HTTP callers never supply it. */
  namedPlaces?: readonly NetworkDrive[];
  /** Core-owned facts for reading the public web without a card (publicWebRead.ts). HTTP callers never supply it. */
  publicWeb?: PublicWebFacts | null;
  /** Core-owned: a person asked for this in the Pandesh window itself, outside any turn. The API sets it from the verified host transport;
   * a client cannot. It counts for the picture tools only, which then follow the permissions in force right now. */
  personAsksNow?: boolean;
  /** The folder open in the window when Pandesh may only read it. It can only refuse: no picture tool writes into it. */
  readOnlyFolder?: string;
  /**
   * Core-computed, proposal-time identity for a consequential mutation (today:
   * `write_file` — see `core/runtime/writeProposal.ts`). Set only by Core's own
   * Saath Kar loop before the approval checkpoint exists; HTTP callers never
   * supply it. `expectedBaseline` is frozen into the approval summary (so the
   * requested-action digest binds it and it survives restart);
   * `presentation` is stored beside the approval as the immutable rendering
   * the human was shown, and is never part of the digest.
   */
  proposal?: {
    expectedBaseline: WriteBaselineIdentity;
    /**
     * The SHA-256 of the content the proposal produces, frozen into the
     * approval with the baseline. It makes a replayed write idempotent: the
     * file either still hashes to the baseline (the write never landed) or
     * already hashes to this value (it landed), and anything else means the
     * outcome is unknown — which is never replayed on a guess.
     */
    expectedResultSha256?: string;
    presentation: WriteProposalPresentation;
  };
  /**
   * Draft-bound Gmail send safety, set only by `connectorDispatch.ts` for
   * `gmail_send_draft` (never by an HTTP caller): the digest recorded when the
   * draft being sent was created, and the exact recipients/subject/body
   * rendering to show on the send-confirmation approval. `expectedDigest` is
   * frozen into the approval summary and handed back to the adapter as
   * `ToolExecutionContext.gmailDraftExpectedDigest`, which re-verifies it
   * against a fresh read of the live draft immediately before sending — the
   * same freeze-then-reverify shape `proposal.expectedBaseline` uses for
   * `write_file`, parallel rather than merged because the two domains' baseline
   * shapes are unrelated.
   */
  gmailDraftProposal?: {
    expectedDigest: string;
    presentation: Record<string, unknown>;
  };
  /**
   * Plain-language rendering of a connector action (e.g. the exact calendar
   * event), built by the connector's `prepare` hook in `connectorDispatch.ts`.
   * Stored beside the approval like the other presentations; never part of the digest.
   */
  connectorPresentation?: Record<string, unknown>;
}

export type DispatchCapabilityResult = CapabilityDispatchResult;

/**
 * The identity of a consequential action: what the human is deciding about.
 * Deliberately excludes `expectedBaseline` — that is a *precondition* frozen
 * onto the approval, enforced immediately before the mutation, not part of
 * what makes two dispatch attempts the same action. Excluding it keeps an
 * already-approved action re-dispatchable (the restored-card path in
 * `AgentPanel.resolveRestoredCapabilityApproval` re-sends only
 * {toolName, arguments}), while a workspace that moved on is still refused —
 * by the baseline check, with an honest stale-proposal result, rather than by
 * silently asking for a second approval.
 */
function actionIdentity(summary: Record<string, unknown>): string {
  return canonicalJson({
    toolName: summary.toolName,
    arguments: approvalActionSummary(summary).arguments,
    scopeIdentity: summary.scopeIdentity,
  });
}

/** Finds a prior approval on this attempt for the exact same (toolName, arguments)
 * action, most recent first — this is what makes a denial sticky (a retry of the
 * identical action does not get asked again) and an approval reusable (a retried
 * dispatch after approval executes rather than asking a second time). */
function findMatchingApproval(db: CoreDatabase, attemptId: string, summary: Record<string, unknown>): ApprovalRecord | undefined {
  const target = actionIdentity(summary);
  const candidates = listApprovalsForAttempt(db, attemptId).filter((a) => a.kind === 'mutation' && actionIdentity(a.summary) === target);
  // `listApprovalsForAttempt` orders by (requestedAt, insertion order), so the
  // last candidate is the newest even when two share a millisecond.
  return candidates[candidates.length - 1];
}

function resolveDispatchEnvelope(db: CoreDatabase, input: DispatchCapabilityInput, attemptId: string): CommandPolicyEnvelope {
  let workspaceRoot = input.cwd;
  const flags = defaultCommandPolicyEnvelope(workspaceRoot);
  const identities = [input.scopeIdentity, attemptId].filter((value): value is string => Boolean(value));
  for (const identity of identities) {
    try {
      const context = getAttemptContext(db, identity);
      if (context.workspaceRoot) workspaceRoot = context.workspaceRoot;
      flags.pushAuthorized = context.approvalPolicy?.pushAuthorized === true;
      flags.networkAuthorized = context.approvalPolicy?.networkAuthorized === true;
      flags.installAuthorized = context.approvalPolicy?.installAuthorized === true;
      flags.browserInstallAuthorized = context.approvalPolicy?.browserInstallAuthorized === true;
      if (context.workspaceRoot) break;
    } catch {
      // Capability-anchor attempts may lack a real workspace; keep looking.
    }
  }
  return { ...flags, workspaceRoot };
}

function policySummaryFields(
  envelope: CommandPolicyEnvelope,
  policy: GovernedActionPolicyResult,
  decision: 'denied' | 'review_required',
): Record<string, unknown> {
  return {
    workspaceRoot: envelope.workspaceRoot,
    pushAuthorized: envelope.pushAuthorized,
    networkAuthorized: envelope.networkAuthorized,
    installAuthorized: envelope.installAuthorized,
    browserInstallAuthorized: envelope.browserInstallAuthorized === true,
    requestedCommand: policy.requestedCommand ?? null,
    requestedPath: policy.requestedPath ?? null,
    policyDecision: decision,
    policyReason: policy.reason,
  };
}

function evaluateInputPolicy(
  input: DispatchCapabilityInput,
  envelope: CommandPolicyEnvelope,
): GovernedActionPolicyResult {
  return evaluateGovernedAction({
    toolName: input.toolName,
    arguments: input.arguments,
    envelope,
  });
}

/**
 * Machine control (terminating a process, stopping a service, killing what
 * the port manager believes is orphaned) needs an authorization a plain
 * task does not have. An unattended scheduled task has no human who could
 * approve it, so the action is refused rather than performed without a
 * decision. Attended tasks are unaffected: they still need the ordinary
 * human approval, and the ownership boundary still verifies the target at
 * execution time.
 *
 * This narrows the TOOL SURFACE by authorization. It never disables the
 * scheduler, the daily brief, reminders, or previously authorized
 * Gmail/Calendar actions.
 */
function machineControlDecision(
  db: CoreDatabase,
  input: DispatchCapabilityInput,
  attemptId: string,
): GovernedActionPolicyResult | null {
  const machineControlAuthorized = readMachineControlAuthorization(db, input, attemptId);
  const authorization = evaluateMachineControlAuthorization({
    toolName: input.toolName,
    arguments: input.arguments,
    unattended: isUnattendedClientId(input.clientId),
    machineControlAuthorized,
  });
  if (authorization.decision === 'allow') return null;
  return {
    decision: 'deny',
    reason: authorization.reason,
    normalizedArguments: input.arguments,
  };
}

/** Machine control can also be authorized explicitly by the frozen task envelope. */
function readMachineControlAuthorization(
  db: CoreDatabase,
  input: DispatchCapabilityInput,
  attemptId: string,
): boolean {
  const identities = [input.scopeIdentity, attemptId].filter((value): value is string => Boolean(value));
  for (const identity of identities) {
    try {
      const context = getAttemptContext(db, identity);
      const policy = context.approvalPolicy as Record<string, unknown> | undefined;
      if (policy?.machineControlAuthorized === true) return true;
    } catch {
      // No frozen context for this identity: fall through to the next one.
    }
  }
  return false;
}

function recordPolicyDenial(
  db: CoreDatabase,
  input: DispatchCapabilityInput,
  attemptId: string,
  summary: Record<string, unknown>,
  envelope: CommandPolicyEnvelope,
  policy: GovernedActionPolicyResult,
  actionArguments?: Record<string, unknown>,
): ApprovalRecord {
  return createApproval(db, {
    attemptId,
    kind: 'mutation',
    summary: {
      ...summary,
      ...policySummaryFields(envelope, policy, 'denied'),
    },
    ...(actionArguments ? { actionArguments } : {}),
    actor: input.actor,
    clientId: input.clientId,
    initialResolution: 'rejected',
    resolvedBy: CORE_POLICY_ACTOR,
  });
}

function forceRejectForbiddenApproval(
  db: CoreDatabase,
  approval: ApprovalRecord,
  input: { actor: string; clientId: string },
  policy: GovernedActionPolicyResult,
): ApprovalRecord {
  return resolveApprovalRecord(db, approval.id, {
    resolution: 'rejected',
    attemptId: approval.attemptId,
    gate: 'mutation',
    expectedAttemptRevision: approval.expectedAttemptRevision,
    expectedAttemptStatus: approval.expectedAttemptStatus,
    requestedActionDigest: approval.requestedActionDigest,
    frozenContextHash: approval.frozenContextHash,
    actor: CORE_POLICY_ACTOR,
    clientId: input.clientId,
    requestedActor: input.actor,
    policyDecision: 'denied',
    policyReason: policy.reason,
  });
}

async function executeAndRecord(
  db: CoreDatabase,
  registry: GovernedCapabilityRegistry,
  attemptId: string,
  input: DispatchCapabilityInput,
  existingPending?: ToolInvocationRecord,
  approvalId?: string,
  expectedBaseline?: WriteBaselineIdentity,
  expectedResultSha256?: string,
  envelope?: CommandPolicyEnvelope,
  gmailDraftExpectedDigest?: string,
  confinedFolder?: string,
): Promise<ToolInvocationRecord> {
  const kernel = LocalAutonomySecurityKernel.getInstance(db);
  const isConsequential = input.toolName === 'run_command'
    || input.toolName === 'propose_file_change'
    || input.toolName === 'propose_text_edit';
  let securityGrant: ExecutionGrant | undefined;

  if (isConsequential) {
    const policyEnvelopeForGrant = envelope ?? resolveDispatchEnvelope(db, input, attemptId);
    const req = kernel.normalizeRequest({
      attemptId,
      executor: 'core:capability_dispatch',
      capability: input.toolName === 'run_command' ? 'process' : 'filesystem',
      workspaceRoot: policyEnvelopeForGrant.workspaceRoot,
      targetResource: String(input.arguments['path'] ?? policyEnvelopeForGrant.workspaceRoot),
      command: input.toolName === 'run_command' ? String(input.arguments['command'] ?? '') : null,
      arguments: input.arguments,
      origin: { actor: input.actor, isModelGenerated: true },
      riskLevel: 'consequential',
    });
    const decision = kernel.authorize(req, approvalId ? { approvalId } : undefined);
    if (decision.decision !== 'ALLOW' || !decision.grant) {
      throw new CoreError('invalid_request', `SecurityKernel rejected dispatch: ${decision.reason}`);
    }
    securityGrant = decision.grant;
  }
  const evidenceArguments = registry.redactArguments(input.toolName, input.arguments);
  const policyEnvelope = envelope ?? resolveDispatchEnvelope(db, input, attemptId);
  const policy = evaluateInputPolicy(input, policyEnvelope);
  if (policy.decision === 'deny') {
    throw new CoreError('invalid_request', `Core denied this action: ${policy.reason}`, {
      policyDecision: 'denied',
      policyReason: policy.reason,
      actor: CORE_POLICY_ACTOR,
    });
  }
  const started = existingPending ?? startToolInvocation(db, {
    attemptId,
    approvalId: approvalId ?? null,
    toolName: input.toolName,
    // The started event copies argsSummary into 8 KiB-bounded metadata, so the
    // invocation records the same hash-bound projection as the approval
    // summary; the full bytes stay in the approval's digest-bound payload.
    argsSummary: projectApprovalArguments(input.toolName, evidenceArguments).projected,
    actor: input.actor,
    clientId: input.clientId,
  });

  // A local controller Core itself owns (so cancelCapabilityAction can abort
  // it from a concurrent request), linked to any caller-supplied signal.
  const controller = new AbortController();
  // M39 correction: cancellation requested BEFORE this dispatch must fence the
  // adapter call itself, not merely the terminal evidence write. Without this
  // the adapter still ran to completion (and, for a domain adapter like
  // memory, still committed its transaction) while the invocation was recorded
  // as 'cancelled' — a durable write with no user-visible action behind it.
  if (getAttempt(db, attemptId).cancelRequestedAt) controller.abort();
  if (input.signal) {
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  activeExecutions.set(attemptId, controller);

  let result: Awaited<ReturnType<typeof registry.run>>;
  try {
    result = await registry.run({ name: input.toolName, arguments: input.arguments }, {
      cwd: policyEnvelope.workspaceRoot,
      signal: controller.signal,
      ...(input.resultRoomChars ? { resultRoomChars: input.resultRoomChars } : {}),
      // M39: the governed identities this call already has. Core sets them —
      // a caller can never fabricate or widen them.
      correlationId: input.correlationId,
      attemptId,
      ...(input.scopeIdentity ? { turnAttemptId: input.scopeIdentity } : {}),
      approvalId,
      invocationId: started.id,
      // Read out of the FROZEN approval by the caller below, never from the
      // dispatch input — this is what makes stale-proposal protection survive
      // a restart and a re-dispatch of an already-approved action.
      expectedBaseline,
      expectedResultSha256,
      gmailDraftExpectedDigest,
      commandPolicy: policyEnvelope,
      securityGrant,
      ...(confinedFolder ? { confinedFolder } : {}),
      ...(input.publicWeb && publicWebReadsOpen(input.localModelTurn) ? { publicWebReads: true } : {}),
      ...(input.localModelTurn === true ? { localModelTurn: true } : {}),
    });
  } finally {
    if (activeExecutions.get(attemptId) === controller) activeExecutions.delete(attemptId);
  }

  // Late completion after cancellation is ignored: if the attempt was asked
  // to cancel while this call was in flight, the terminal write is fenced to
  // 'cancelled' regardless of what the adapter itself returned.
  const attemptAfter = getAttempt(db, attemptId);
  const cancelled = Boolean(attemptAfter.cancelRequestedAt);
  const activity = sanitizeToolActivity(result.activity);
  // Re-run M9: a research call's fetched sources are kept (redacted, with an expiry) so its citations can be checked.
  if (!cancelled && result.status === 'succeeded' && result.researchProvenance) {
    try {
      recordResearchProvenance(db, {
        attemptId,
        conversationId: input.correlationId?.startsWith('conv_') ? input.correlationId : null,
        invocationId: started.id,
        toolName: input.toolName,
        provenance: result.researchProvenance,
      });
    } catch (err) {
      console.warn('[capabilityDispatch] research provenance not recorded:', err instanceof Error ? err.message : err);
    }
  }
  return completeToolInvocation(db, started.id, {
    status: cancelled ? 'cancelled' : result.status === 'succeeded' ? 'succeeded' : 'failed',
    exitCode: cancelled ? null : result.exitCode,
    evidence: cancelled
      ? { cancelled: true }
      : {
        output: result.output,
        resultCategory: result.resultCategory ?? null,
        normalizedArguments: result.normalizedArguments ?? evidenceArguments,
        ...(activity ? { activity } : {}),
        // Verified completion: the tool's own read-back is stored with the evidence and carried to the turn's judgement.
        ...(result.verification ? { verification: result.verification } : {}),
      },
    actor: input.actor,
    clientId: input.clientId,
  });
}

/** Aborts any in-flight adapter call for this attempt and marks cancellation
 * requested (idempotent — a second call is a no-op once already cancelling
 * or terminal), reusing `core/domain/attempts.ts`'s existing cancellation
 * primitive rather than a new one. */
export function cancelCapabilityAction(db: CoreDatabase, attemptId: string, input: { actor: string; clientId: string }): AttemptRecord {
  activeExecutions.get(attemptId)?.abort();
  return requestCancelAttempt(db, attemptId, input);
}

/** True while a capability adapter call is running in this Core process. */
export function hasInFlightCapabilityExecutions(): boolean {
  return activeExecutions.size > 0;
}

/** True while a capability call of this attempt is running in this process (Build 236 liveness rule). */
export function isCapabilityAttemptInFlight(attemptId: string): boolean {
  return activeExecutions.has(attemptId);
}

/**
 * Dispatches one governed capability call. Read-only calls execute
 * immediately. Consequential calls execute only once a matching 'mutation'
 * approval on the anchor attempt is already 'approved'; otherwise a pending
 * approval is created (or the existing pending/denied one is returned) and
 * nothing executes. A capability already known unhealthy is never dispatched
 * to and never even gets an approval prompt.
 */
export async function dispatchCapability(db: CoreDatabase, registry: GovernedCapabilityRegistry, input: DispatchCapabilityInput): Promise<DispatchCapabilityResult> {
  const kernel = LocalAutonomySecurityKernel.getInstance(db);
  if (kernel.isSafeModeActive()) {
    return { outcome: 'denied', attemptId: input.correlationId, reason: 'Security violation: SAFE_MODE / EXECUTION_DISABLED is currently active.' };
  }
  // Phase 2b scope gate: a call made for an agent run must fit that run's frozen
  // effective scope (tool allowlist ∩ every delegating parent, path roots).
  // Enforced here, at dispatch, whatever the model was shown.
  const actingAttemptId = input.actingAttemptId ?? input.ownerAttemptId ?? input.permissionScope ?? input.scopeIdentity;
  // The internet switch of the message: refused here whatever the model was shown.
  if (frozenInternet(db, [actingAttemptId, input.ownerAttemptId, input.scopeIdentity]) === 'off') {
    const off = internetOffRefusal(input.toolName, input.arguments ?? {});
    if (off) return { outcome: 'denied', attemptId: input.correlationId, reason: off };
  }
  const agentScope = actingAttemptId ? agentScopeForAttempt(db, actingAttemptId) : null;
  if (agentScope) {
    const toolCheck = isToolAllowed(agentScope, input.toolName);
    const verdict = toolCheck.allowed ? checkPathArguments(agentScope, input.arguments ?? {}) : toolCheck;
    const egressVerdict = verdict.allowed ? checkEgress(agentScope, input.toolName, input.arguments ?? {}) : verdict;
    const memory = egressVerdict.allowed ? checkMemoryArguments(db, agentScope, input.toolName, input.arguments ?? {}) : egressVerdict;
    if (!memory.allowed) {
      recordScopeRefusal(db, actingAttemptId!, agentScope.agentId, input.toolName, memory.reason);
      return { outcome: 'denied', attemptId: input.correlationId, reason: `agent_scope_denied: ${memory.reason}` };
    }
    if (memory.args !== input.arguments) input = { ...input, arguments: memory.args };
    // Release blocker 2026-11-09: a recall at one scope type also returns user/global facts (and a user-scope keyword
    // recall includes project facts), so checking the requested scopeType alone let a specialist read memories outside
    // its scopes. Reads carry the agent's exact readable scope types; the memory capability filters its results to them.
    if (input.toolName === 'memory_recall') {
      const readable = allowedMemoryScopes(agentScope, 'read');
      if (readable) input = { ...input, arguments: { ...(input.arguments ?? {}), [MEMORY_SCOPE_FILTER_ARG]: readable } };
    }
  }
  const attemptId = ensureCapabilityAttempt(db, input);
  const classification = registry.classify(input.toolName);
  if (!classification) return { outcome: 'unknown_tool', attemptId };

  const health = registry.healthSnapshot()[classification.capabilityId];
  if (health && health.state !== 'available' && health.state !== 'degraded') {
    return { outcome: 'unavailable', attemptId, reason: `capability '${classification.capabilityId}' is ${health.state}${health.reason ? `: ${health.reason}` : ''}` };
  }

  // A restored card re-dispatches the projected summary arguments. Rebind to
  // the canonical full arguments the matching approval is digest-bound to, so
  // policy, mission authorization and execution never see summary text.
  if (hasProjectedBulkValue(input.toolName, input.arguments)) {
    const projectedSummary = {
      toolName: input.toolName,
      arguments: input.arguments,
      ...(input.scopeIdentity ? { scopeIdentity: input.scopeIdentity } : {}),
    };
    const bound = findMatchingApproval(db, attemptId, projectedSummary);
    if (!bound) {
      throw new CoreError('invalid_request', 'projected action arguments can only be dispatched for an existing approval of that exact action');
    }
    input = { ...input, arguments: getApprovalActionArguments(db, bound.id) };
  }

  // The owning adapter may verify a fact about this call and freeze it into
  // the arguments BEFORE the approval digest is computed (for example the
  // creation time of the process a termination would kill). The approval then
  // binds that fact, and execution can re-verify it.
  const preparedArguments = await registry.prepare(input.toolName, input.arguments, { correlationId: input.correlationId, cwd: input.cwd, ...(input.signal ? { signal: input.signal } : {}) });
  if (preparedArguments && preparedArguments !== input.arguments) {
    input = { ...input, arguments: preparedArguments };
  }

  // A step in a window of the person's: the card says in words what will be done, and what one OK covers (windowSteps.ts).
  const windowCard = input.connectorPresentation ? null : windowStepCard(input.toolName, input.arguments) ?? registry.card(input.toolName, input.arguments);
  if (windowCard) input = { ...input, connectorPresentation: { cardText: windowCard } };

  // An action that cannot happen (the file to read does not exist) gets no approval card: the model is told at once.
  const envelope = resolveDispatchEnvelope(db, input, attemptId);
  const impossible = registry.precheck(input.toolName, input.arguments, { cwd: envelope.workspaceRoot, correlationId: input.correlationId });
  if (impossible) return { outcome: 'denied', attemptId, reason: /no approval was asked/i.test(impossible) ? impossible : `${impossible} Nothing was done and no approval was asked.` };

  // Reading one document inside the folder the user selected is like read_file there: no card (acceptance 507, 129).
  // Owner 2026-12-19 ("reads never ask"): on a local-model turn, reading an ordinary file anywhere on the PC is the same.
  const readTargetPath = classification.risk !== 'read_only' ? registry.readTarget(input.toolName, input.arguments, { cwd: envelope.workspaceRoot }) : null;
  // A site opened without a card has nobody's OK for saving a file from it or typing something private there.
  const webAsks = classification.risk === 'read_only' && Boolean(input.publicWeb) && publicWebReadsOpen(input.localModelTurn) && webStepsNeedPerson(input.toolName, input.arguments, input.publicWeb!);
  const risk = webAsks ? 'consequential' : classification.risk !== 'read_only' && (readsInsideWorkspace(readTargetPath, envelope.workspaceRoot) || readsAnywhereLocally(readTargetPath, input.localModelTurn === true, input.namedPlaces)) ? 'read_only' : classification.risk;
  const policy = evaluateInputPolicy(input, envelope);
  const redacted = registry.redactArguments(input.toolName, input.arguments);
  const { projected, projectedAny } = projectApprovalArguments(input.toolName, redacted);
  // Present only when something was projected, so a small-argument summary is
  // byte-identical to its pre-M45 shape.
  const actionArguments = projectedAny ? redacted : undefined;
  const summary = {
    toolName: input.toolName,
    arguments: projected,
    ...(projectedAny ? { argumentsDigest: canonicalArgumentsDigest(redacted) } : {}),
    ...(input.scopeIdentity ? { scopeIdentity: input.scopeIdentity } : {}),
    ...(input.proposal ? { expectedBaseline: input.proposal.expectedBaseline } : {}),
    ...(input.proposal?.expectedResultSha256 ? { expectedResultSha256: input.proposal.expectedResultSha256 } : {}),
    ...(input.gmailDraftProposal ? { gmailDraftExpectedDigest: input.gmailDraftProposal.expectedDigest } : {}),
    ...policySummaryFields(envelope, policy, policy.decision === 'deny' ? 'denied' : 'review_required'),
  };
  let existing = findMatchingApproval(db, attemptId, summary);
  // A failed invocation consumes its approval: it authorized one execution
  // and that execution is over. An identical retry is a new attempt and
  // needs a fresh governed approval/invocation rather than replaying the
  // failure. Succeeded, in-flight (pending) and cancelled stay exactly-once.
  if (existing?.status === 'approved') {
    const consumed = findMatchingInvocation(listToolInvocationsForAttempt(db, attemptId), existing);
    if (consumed?.status === 'failed') existing = undefined;
    // A call that reads or drives a live surface authorized one execution too: once it has finished, an identical call is a
    // new call that runs again under its own approval, not a replay of the first result (audit F-26).
    // So does one that shows or makes something out of files, once anything was changed after it: the stored result is of the old files.
    else if (consumed && consumed.status !== 'pending' && (!registry.replayable(input.toolName) || (MADE_FROM_FILES.test(input.toolName) && changedSince(db, consumed)))) existing = undefined;
  }

  if (policy.decision === 'deny') {
    if (existing?.status === 'pending') {
      forceRejectForbiddenApproval(db, existing, input, policy);
    } else if (!existing) {
      recordPolicyDenial(db, input, attemptId, summary, envelope, policy, actionArguments);
    }
    return { outcome: 'denied', attemptId, reason: policy.reason };
  }

  // Machine control is authorized separately from the workspace policy: an
  // unattended task may not terminate a process or stop a service, because
  // no person could answer the approval card.
  const machineControl = machineControlDecision(db, input, attemptId);
  if (machineControl) {
    if (existing?.status === 'pending') {
      forceRejectForbiddenApproval(db, existing, input, machineControl);
    } else if (!existing) {
      recordPolicyDenial(db, input, attemptId, summary, envelope, machineControl, actionArguments);
    }
    return { outcome: 'denied', attemptId, reason: machineControl.reason };
  }

  // Chat permission mode frozen on the real turn: Plan Only refuses every non-read action here; Auto is applied below,
  // only after every explicit denial has had its say.
  if (input.readOnlyFolder && PICTURE_COPY_TOOLS.has(input.toolName) && typeof input.arguments.output === 'string' && underPath(canonicalPathSpelling(input.arguments.output), canonicalPathSpelling(input.readOnlyFolder))) {
    return { outcome: 'denied', attemptId, reason: readOnlyWorkspaceRefusal(input.toolName, input.arguments, null) ?? 'Read-only folder: nothing was changed.' };
  }
  const personNow = input.personAsksNow === true && !input.permissionScope && !input.scopeIdentity && PICTURE_COPY_TOOLS.has(input.toolName);
  const permissionInput = {
    ...(personNow ? { permissionNow: freezeRequestPermission(db, { conversationId: db.get('SELECT id FROM conversations WHERE id = ?', [input.correlationId]) ? input.correlationId : null, clientPolicy: undefined, actor: input.actor, personOrigin: true }).permission } : {}),
    attemptIds: [input.permissionScope, input.scopeIdentity, attemptId],
    toolName: input.toolName,
    arguments: input.arguments,
    mutating: risk !== 'read_only',
    workspaceRoot: envelope.workspaceRoot,
    // These tools look and draw on this PC only, so a request straight from the window counts as local.
    localModelTurn: input.localModelTurn === true || personNow,
    publicWeb: input.publicWeb ?? null,
  };
  let permission = decidePermission(db, permissionInput);
  if (permission.decision === 'deny') {
    if (existing?.status === 'pending') {
      forceRejectForbiddenApproval(db, existing, input, { ...policy, decision: 'deny', reason: permission.reason });
    } else if (!existing) {
      recordPolicyDenial(db, input, attemptId, summary, envelope, { ...policy, decision: 'deny', reason: permission.reason }, actionArguments);
    }
    recordPermissionDecision(db, { attemptId: input.permissionScope ?? input.scopeIdentity ?? attemptId, toolName: input.toolName, arguments: input.arguments, decision: permission });
    return { outcome: 'denied', attemptId, reason: permission.reason };
  }

  const missionAttemptId = input.scopeIdentity ?? '';
  if (missionAttemptId && input.toolName !== AUTHORIZE_MISSION_TOOL && risk !== 'read_only') {
    const mission = evaluateAuthorizedDispatch(db, {
      attemptId: missionAttemptId,
      toolName: input.toolName,
      arguments: input.arguments,
    });
    if (mission.decision === 'deny') {
      if (existing?.status === 'pending') {
        forceRejectForbiddenApproval(db, existing, input, { ...policy, reason: mission.reason, decision: 'deny' });
      } else if (!existing) {
        recordPolicyDenial(db, input, attemptId, {
          ...summary,
          policyDecision: 'denied',
          policyReason: mission.reason,
        }, envelope, { ...policy, reason: mission.reason, decision: 'deny' }, actionArguments);
      }
      return { outcome: 'denied', attemptId, reason: mission.reason };
    }
    if (mission.decision === 'auto_authorize' && mission.authorization) {
      if (existing?.status === 'approved') {
        const priorInvocation = findMatchingInvocation(listToolInvocationsForAttempt(db, attemptId), existing);
        if (priorInvocation && priorInvocation.status !== 'pending') {
          return { outcome: 'executed', attemptId, toolInvocation: priorInvocation };
        }
        // Started and never finished (not by this process now): what it did is unknown, so it is not run a second time.
        if (priorInvocation && (existing.summary as Record<string, unknown>).policyDecision === 'auto_authorize') {
          if (activeExecutions.has(attemptId)) throw new CoreError('conflict', `capability action for approval '${existing.id}' is already executing`);
          return { outcome: 'denied', attemptId, reason: 'this call was interrupted after it started and its outcome is unknown, so it is not run again. Check what it did before asking for it again' };
        }
      }
      const approval = existing?.status === 'approved'
        ? existing
        : createApproval(db, {
          attemptId,
          kind: 'mutation',
          summary: {
            ...summary,
            policyDecision: 'auto_authorize',
            policyReason: mission.reason,
            missionAuthorizationId: mission.authorization.id,
            envelopeDigest: mission.authorization.digest,
          },
          ...(actionArguments ? { actionArguments } : {}),
          presentation: input.proposal
            ? { ...input.proposal.presentation }
            : input.gmailDraftProposal
              ? { ...input.gmailDraftProposal.presentation }
              : input.connectorPresentation
                ? { ...input.connectorPresentation }
                : undefined,
          actor: CORE_POLICY_ACTOR,
          clientId: input.clientId,
          initialResolution: 'approved',
          resolvedBy: CORE_POLICY_ACTOR,
        });
      const invocation = await executeAndRecord(
        db, registry, attemptId, input, undefined, approval.id,
        input.proposal?.expectedBaseline, input.proposal?.expectedResultSha256, envelope,
        input.gmailDraftProposal?.expectedDigest,
      );
      recordAuthorizedAction(db, {
        authorizationId: mission.authorization.id,
        attemptId: missionAttemptId,
        action: input.toolName,
        normalizedPath: mission.normalizedPath,
        envelopeDigest: mission.authorization.digest,
        contentDigest: mission.contentDigest,
        contentBytes: mission.contentBytes,
        policyDecision: 'auto_authorize',
        policyReason: mission.reason,
        evidence: { approvalId: approval.id, invocationId: invocation.id, status: invocation.status },
      });
      return { outcome: 'executed', attemptId, toolInvocation: invocation };
    }
  }

  if (existing?.status === 'rejected') {
    const prior = existing.summary as Record<string, unknown>;
    if (prior.policyDecision === 'denied' && typeof prior.policyReason === 'string' && prior.policyReason.trim()) {
      return { outcome: 'denied', attemptId, reason: prior.policyReason };
    }
    return { outcome: 'denied', attemptId, reason: 'this exact action was already denied and will not be retried' };
  }

  if (risk === 'read_only') {
    return { outcome: 'executed', attemptId, toolInvocation: await executeAndRecord(db, registry, attemptId, input, undefined, undefined, undefined, undefined, envelope) };
  }

  // An approval nobody clicked that has not finished running (a restart, a resumed turn) is not taken on trust: it runs only
  // if the same authority still covers these arguments and bound files and the same confinement can be put back. Otherwise the
  // person is asked. A finished result is replayed below; one that was interrupted part-way is never run again on its own.
  let askPerson = false;
  let resumedConfinement: string | undefined;
  const unfinished = existing?.status === 'approved' ? findMatchingInvocation(listToolInvocationsForAttempt(db, attemptId), existing) : undefined;
  const automatic = existing?.status === 'approved' && (existing.summary as Record<string, unknown>).policyDecision === 'auto_authorize';
  if (existing && automatic && (!unfinished || unfinished.status === 'pending')) {
    const ended = approvalOwnerEnded(db, existing);
    if (ended) return { outcome: 'denied', attemptId, reason: `${ended}; nothing was run` };
    if (unfinished) {
      if (activeExecutions.has(attemptId)) throw new CoreError('conflict', `capability action for approval '${existing.id}' is already executing`);
      return { outcome: 'denied', attemptId, reason: 'this call was interrupted after it started and its outcome is unknown, so it is not run again. Check what it did before asking for it again' };
    }
    const stands = await automaticApprovalStillStands(db, existing.summary as Record<string, unknown>, permissionInput);
    if (stands.ok) resumedConfinement = stands.confinedFolder;
    else { askPerson = true; existing = undefined; }
  }

  if (existing?.status === 'approved') {
    const frozen = envelopeFromApprovalSummary(existing.summary as Record<string, unknown>, envelope.workspaceRoot);
    const frozenPolicy = evaluateInputPolicy(input, frozen);
    if (frozenPolicy.decision === 'deny') {
      return { outcome: 'denied', attemptId, reason: frozenPolicy.reason };
    }
    const priorInvocation = findMatchingInvocation(listToolInvocationsForAttempt(db, attemptId), existing);
    if (priorInvocation?.status !== undefined && priorInvocation.status !== 'pending') {
      return { outcome: 'executed', attemptId, toolInvocation: priorInvocation };
    }
    // Re-read right before running: only a card that is still approved, for a request that is still live, runs.
    const fresh = getApproval(db, existing.id);
    const ended = approvalOwnerEnded(db, fresh);
    if (fresh.status !== 'approved' || ended) {
      return { outcome: 'denied', attemptId, reason: `${ended ?? `the approval is ${fresh.status}`}; nothing was run` };
    }
    if (priorInvocation && activeExecutions.has(attemptId)) {
      throw new CoreError('conflict', `capability action for approval '${existing.id}' is already executing`);
    }
    const frozenSummary = existing.summary as Record<string, unknown>;
    return {
      outcome: 'executed',
      attemptId,
      toolInvocation: await executeAndRecord(
        db, registry, attemptId, input, priorInvocation, existing.id,
        parseBaselineIdentity(frozenSummary.expectedBaseline),
        typeof frozenSummary.expectedResultSha256 === 'string' ? frozenSummary.expectedResultSha256 : undefined,
        frozen,
        typeof frozenSummary.gmailDraftExpectedDigest === 'string' ? frozenSummary.gmailDraftExpectedDigest : undefined,
        resumedConfinement,
      ),
    };
  }
  if (existing?.status === 'pending') {
    return { outcome: 'approval_required', attemptId, approval: existing };
  }

  // Build 334: an automatic approval that relies on the confined runner needs the folder labelled and the launcher ready. If
  // either fails, the approval does not stand: decide again as if the runner did not exist (normally: ask the person).
  let confinedFolder: string | undefined;
  if (!askPerson && !existing && permission.decision === 'auto_authorize' && permission.confinedFolder) {
    const prepared = await prepareConfinedFolder(permission.confinedFolder);
    if (prepared.ok && confinedLauncherForUse()) {
      confinedFolder = permission.confinedFolder;
      // Preparing a folder can take minutes: the grant must still be on, and the files it was about unchanged.
      const again = decidePermission(db, permissionInput);
      if (!sameAuthority(permission, again)) { confinedFolder = undefined; permission = decidePermission(db, { ...permissionInput, confinedRunner: false }); }
    } else permission = decidePermission(db, { ...permissionInput, confinedRunner: false });
  }

  // Auto: an active standing authorization that was in force when the turn started matches this exact action.
  if (!askPerson && !existing && permission.decision === 'auto_authorize') {
    const approval = createApproval(db, {
      attemptId,
      kind: 'mutation',
      summary: {
        ...summary,
        policyDecision: 'auto_authorize',
        policyReason: permission.reason,
        standingAuthorizationId: permission.authorizationId,
        standingAuthorizationCategory: permission.category,
        ...(permission.boundFiles ? { boundFiles: permission.boundFiles } : {}),
        // What a resume must restore: the folder Windows held the command in, or null when it was approved without one.
        confinedFolder: confinedFolder ?? null,
      },
      ...(actionArguments ? { actionArguments } : {}),
      presentation: input.proposal
        ? { ...input.proposal.presentation }
        : input.connectorPresentation
          ? { ...input.connectorPresentation }
          : undefined,
      actor: STANDING_AUTHORIZATION_ACTOR,
      clientId: input.clientId,
      initialResolution: 'approved',
      resolvedBy: STANDING_AUTHORIZATION_ACTOR,
    });
    recordPermissionDecision(db, { attemptId: input.permissionScope ?? input.scopeIdentity ?? attemptId, toolName: input.toolName, arguments: input.arguments, decision: permission, approvalId: approval.id });
    const invocation = await executeAndRecord(db, registry, attemptId, input, undefined, approval.id, input.proposal?.expectedBaseline, input.proposal?.expectedResultSha256, envelope, undefined, confinedFolder);
    return { outcome: 'executed', attemptId, toolInvocation: invocation };
  }

  // B2 slice 1 (owner-approved plan, Room #521/#522): a corrected call after an approved call that provably did nothing
  // (validation failed before any write or launch) runs under that approval when its tool, turn and target are the same.
  // Anything else still asks: a new target, another tool, or send/pay/delete/install/cloud transfer.
  if (!askPerson && !existing) {
    const window = windowStepCover(listApprovalsForAttempt(db, attemptId), input);
    if (window) {
      const approval = createApproval(db, {
        attemptId,
        kind: 'mutation',
        summary: { ...summary, policyDecision: 'auto_authorize', policyReason: `the next step in the window you allowed (${window}), in the same answer`, coveringApprovalId: window },
        ...(actionArguments ? { actionArguments } : {}),
        actor: CORE_POLICY_ACTOR,
        clientId: input.clientId,
        initialResolution: 'approved',
        resolvedBy: CORE_POLICY_ACTOR,
      });
      const invocation = await executeAndRecord(db, registry, attemptId, input, undefined, approval.id, undefined, undefined, envelope);
      return { outcome: 'executed', attemptId, toolInvocation: invocation };
    }
    const cover = noEffectRetryCover(db, attemptId, input);
    if (cover) {
      const approval = createApproval(db, {
        attemptId,
        kind: 'mutation',
        summary: { ...summary, policyDecision: 'auto_authorize', policyReason: `corrected retry under approval ${cover.approvalId}: the earlier call had no effect (${cover.category})`, coveringApprovalId: cover.approvalId },
        ...(actionArguments ? { actionArguments } : {}),
        actor: CORE_POLICY_ACTOR,
        clientId: input.clientId,
        initialResolution: 'approved',
        resolvedBy: CORE_POLICY_ACTOR,
      });
      const invocation = await executeAndRecord(db, registry, attemptId, input, undefined, approval.id, input.proposal?.expectedBaseline, input.proposal?.expectedResultSha256, envelope);
      return { outcome: 'executed', attemptId, toolInvocation: invocation };
    }
  }

  // The owner switched automatic learning on once (memory_learning_policy): a plain fact or preference needs no card each time.
  // The write still gets its own approval record (Core policy), so consentApprovalId traces every learned fact to the policy.
  if (!askPerson && !existing && mayLearnWithoutCard(db, input.toolName, input.arguments)) {
    const policy = getMemoryLearningPolicy(db);
    const approval = createApproval(db, {
      attemptId,
      kind: 'mutation',
      summary: { ...summary, policyDecision: 'auto_authorize', policyReason: 'automatic learning is on (memory_learning_policy)', learningPolicyGrantApprovalId: policy.grantApprovalId },
      ...(actionArguments ? { actionArguments } : {}),
      actor: CORE_POLICY_ACTOR,
      clientId: input.clientId,
      initialResolution: 'approved',
      resolvedBy: CORE_POLICY_ACTOR,
    });
    const invocation = await executeAndRecord(db, registry, attemptId, input, undefined, approval.id, undefined, undefined, envelope);
    return { outcome: 'executed', attemptId, toolInvocation: invocation };
  }

  const attempt = getAttempt(db, attemptId);
  if (attempt.status === 'running') {
    transitionAttempt(db, attemptId, { toStatus: 'waiting_for_approval', actor: input.actor, clientId: input.clientId });
  }
  const approval = createApproval(db, {
    attemptId,
    kind: 'mutation',
    summary,
    ...(actionArguments ? { actionArguments } : {}),
    presentation: input.proposal
      ? { ...input.proposal.presentation }
      : input.gmailDraftProposal
        ? { ...input.gmailDraftProposal.presentation }
        : input.connectorPresentation
          ? { ...input.connectorPresentation }
          : undefined,
    actor: input.actor,
    clientId: input.clientId,
  });
  return { outcome: 'approval_required', attemptId, approval };
}

/** Whether an unexecuted automatic approval may still run as it was given: same grant, same bound files, same confinement. */
async function automaticApprovalStillStands(
  db: CoreDatabase,
  summary: Record<string, unknown>,
  permissionInput: Parameters<typeof decidePermission>[1],
): Promise<{ ok: true; confinedFolder?: string } | { ok: false }> {
  // Only a standing grant can be checked again. A mission's is judged by the mission branch above; the others were for one call.
  if (typeof summary.standingAuthorizationId !== 'string') return { ok: false };
  const command = permissionInput.toolName === 'run_command' || permissionInput.toolName === 'run_checks';
  // A command record that does not say how it was to be held cannot be restored.
  if (command && !('confinedFolder' in summary)) return { ok: false };
  const confinedFolder = typeof summary.confinedFolder === 'string' ? summary.confinedFolder : undefined;
  const files = (list: unknown) => JSON.stringify((Array.isArray(list) ? list as Array<{ path: string; sha256: string }> : []).map((f) => [f.path.toLowerCase(), f.sha256]).sort());
  const same = () => {
    const now = decidePermission(db, permissionInput);
    return now.decision === 'auto_authorize' && now.authorizationId === summary.standingAuthorizationId && now.category === summary.standingAuthorizationCategory
      && now.confinedFolder === confinedFolder && files(now.boundFiles) === files(summary.boundFiles);
  };
  if (!same()) return { ok: false };
  if (!confinedFolder) return { ok: true };
  const prepared = await prepareConfinedFolder(confinedFolder);
  // Preparing can take minutes: judged again afterwards.
  return prepared.ok && confinedLauncherForUse() && same() ? { ok: true, confinedFolder } : { ok: false };
}

export interface ResolveCapabilityApprovalInput {
  approvalId: string;
  resolution: 'approved' | 'rejected';
  attemptId: string;
  expectedAttemptRevision: number;
  expectedAttemptStatus: ApprovalRecord['expectedAttemptStatus'];
  requestedActionDigest: string;
  frozenContextHash: string;
  actor: string;
  clientId: string;
  idempotencyKey: string;
  /** Set by the API from the verified principal: the decision came from the Pandesh app over the host transport. */
  hostVerified?: boolean;
}

/** The only way a human decision reaches Core: the caller relays exactly the
 * envelope fields from the approval record it was given — it never fabricates
 * or widens them. Resolution reuses `core/domain/approvals.ts` unchanged. */
export function resolveCapabilityApproval(db: CoreDatabase, input: ResolveCapabilityApprovalInput): ApprovalRecord {
  // A person's decision only, checked before the policy re-check below can reject or record anything.
  assertPersonDecision(input.hostVerified, `Approving or rejecting '${input.approvalId}'`);
  const existing = getApproval(db, input.approvalId);
  const summary = existing.summary as Record<string, unknown>;
  const toolName = String(summary.toolName ?? '');
  // Policy and mission authorization judge the canonical full arguments the
  // approval is digest-bound to, never the projected summary text.
  const actionArguments = getApprovalActionArguments(db, existing.id);
  const envelope = envelopeFromApprovalSummary(summary, String(summary.workspaceRoot ?? ''));
  const policy = evaluateGovernedAction({
    toolName,
    arguments: actionArguments,
    envelope: envelope.workspaceRoot ? envelope : defaultCommandPolicyEnvelope(String(summary.workspaceRoot ?? '')),
  });
  const missionAttemptId = String(summary.scopeIdentity ?? actionArguments.attemptId ?? '');
  if (input.resolution === 'approved' && missionAttemptId && toolName !== AUTHORIZE_MISSION_TOOL) {
    const mission = evaluateAuthorizedDispatch(db, {
      attemptId: missionAttemptId,
      toolName,
      arguments: actionArguments,
    });
    if (mission.decision === 'deny') {
      forceRejectForbiddenApproval(db, existing, { actor: input.actor, clientId: input.clientId }, {
        ...policy,
        decision: 'deny',
        reason: mission.reason,
      });
      throw new CoreError('invalid_request', `Core denied this action: ${mission.reason}`, {
        policyDecision: 'denied',
        policyReason: mission.reason,
        actor: CORE_POLICY_ACTOR,
        requestedActor: input.actor,
      });
    }
  }
  if (input.resolution === 'approved' && policy.decision === 'deny') {
    forceRejectForbiddenApproval(db, existing, { actor: input.actor, clientId: input.clientId }, policy);
    throw new CoreError('invalid_request', `Core denied this action: ${policy.reason}`, {
      policyDecision: 'denied',
      policyReason: policy.reason,
      actor: CORE_POLICY_ACTOR,
      requestedActor: input.actor,
    });
  }
  const approval = resolveApprovalRecord(db, input.approvalId, {
    resolution: input.resolution,
    attemptId: input.attemptId,
    gate: 'mutation',
    expectedAttemptRevision: input.expectedAttemptRevision,
    expectedAttemptStatus: input.expectedAttemptStatus,
    requestedActionDigest: input.requestedActionDigest,
    frozenContextHash: input.frozenContextHash,
    actor: input.actor,
    clientId: input.clientId,
    idempotencyKey: input.idempotencyKey,
    requestedActor: input.actor,
    policyDecision: input.resolution === 'approved' ? 'approved' : 'denied',
    policyReason: String(summary.policyReason ?? (input.resolution === 'approved' ? 'caller approved a Core-reviewed action' : 'caller rejected the action')),
    hostVerified: input.hostVerified === true,
  });
  const attempt = getAttempt(db, input.attemptId);
  if (attempt.status === 'waiting_for_approval') {
    transitionAttempt(db, input.attemptId, {
      toStatus: 'running',
      actor: input.actor,
      clientId: input.clientId,
      fenceToken: attempt.fenceToken ?? undefined,
    });
  }
  if (toolName === AUTHORIZE_MISSION_TOOL && missionAttemptId) {
    if (input.resolution === 'approved') {
      markMissionAuthorized(db, missionAttemptId, input.actor);
    } else {
      markMissionRejected(db, missionAttemptId, input.actor);
    }
  }
  return approval;
}

/** True when the file is inside the selected folder on real paths (no junction or link out of it) and is not a credential file. */
/** A read of an ordinary local file (wholePcRead.ts: not system, app data, other users, home dot-folders or credentials) on a local-model turn. */
/** Result categories that prove a call did nothing (it was refused by validation before any write, launch or send). */
const NO_EFFECT_CATEGORIES = new Set(['invalid_arguments', 'workshop_invalid_scene', 'workshop_design_failed', 'workshop_scene_write_failed']);
/** Arguments that name WHERE an action lands: a corrected retry must keep every one of them unchanged. */
const TARGET_KEYS = ['workshopId', 'artifactId', 'project', 'path', 'destination', 'to', 'outputPath', 'outputFolder', 'folder', 'file', 'recipient', 'url'];
/** Never covered by a reused approval (Room #521: outside any generic plan grant). */
const ALWAYS_ASK = /(?:send|pay|purchase|delete|remove|trash|install|upload|transfer|cloud|kill|stop_service|forward|reply)/i;
const MAX_NO_EFFECT_REUSES = 2;

export function noEffectRetryCover(db: CoreDatabase, attemptId: string, input: { toolName: string; arguments: Record<string, unknown>; scopeIdentity?: string }): { approvalId: string; category: string } | null {
  if (!input.scopeIdentity || ALWAYS_ASK.test(input.toolName)) return null;
  const same = listToolInvocationsForAttempt(db, attemptId).filter((i) => i.toolName === input.toolName);
  const last = same[same.length - 1];
  if (!last || last.status !== 'failed' || !last.approvalId) return null;
  const category = String((last.evidence as { resultCategory?: unknown } | null)?.resultCategory ?? '');
  if (!NO_EFFECT_CATEGORIES.has(category)) return null;
  let approval: ApprovalRecord;
  try { approval = getApproval(db, last.approvalId); } catch { return null; }
  if (approval.status !== 'approved') return null;
  const scope = (approval.summary as { scopeIdentity?: unknown } | null)?.scopeIdentity;
  if (scope !== input.scopeIdentity) return null; // the same turn only
  const root = String((approval.summary as { coveringApprovalId?: unknown }).coveringApprovalId ?? approval.id);
  const reuses = listApprovalsForAttempt(db, attemptId).filter((a) => (a.summary as { coveringApprovalId?: unknown } | null)?.coveringApprovalId === root).length;
  if (reuses >= MAX_NO_EFFECT_REUSES) return null;
  const before = (last.argsSummary ?? {}) as Record<string, unknown>;
  for (const key of TARGET_KEYS) if (canonicalJson(before[key] ?? null) !== canonicalJson(input.arguments[key] ?? null)) return null;
  return { approvalId: root, category };
}

export function readsAnywhereLocally(target: string | null, localModelTurn: boolean, named: readonly NetworkDrive[] = []): boolean {
  if (!localModelTurn || !target || !path.isAbsolute(target)) return false;
  try {
    const real = fs.realpathSync.native(target);
    // Both as written and where it really lands: a link on the network drive must not lead somewhere else.
    if (insideNamedPlace(target, named, isCredentialFilePath) && insideNamedPlace(real, named, isCredentialFilePath)) return true;
    return wholePcReadable(real, process.env, isCredentialFilePath);
  } catch { return false; }
}

export function readsInsideWorkspace(target: string | null, workspaceRoot: string | null | undefined): boolean {
  if (!target || !workspaceRoot) return false;
  try {
    const root = fs.realpathSync.native(workspaceRoot);
    if (path.parse(root).root === root) return false; // a drive root is never a selected folder for this
    const real = fs.realpathSync.native(path.resolve(root, target));
    const rel = path.relative(root, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return !/(^|[\\/])(?:\.env[^\\/]*|[^\\/]*\.(?:pem|key|p12|pfx)|id_rsa[^\\/]*|credentials[^\\/]*|[^\\/]*secret[^\\/]*)$/i.test(real);
  } catch { return false; }
}
