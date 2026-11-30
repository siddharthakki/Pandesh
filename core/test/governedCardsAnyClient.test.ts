/**
 * Audit 2026-11-30: a governed approval card raised in a turn that another client started (an API client, the ChatGPT
 * connector, a routine) was keyed to that client and never listed for the desktop chat of the same conversation; it
 * sat invisible until it expired. Cards are now found by conversation, whichever client made them, and the card found
 * that way can be approved or rejected from the other client.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { dispatchCapability, resolveCapabilityApproval, listCapabilityActions } from '../domain/capabilityDispatch';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createGithubCapabilityAdapter, type GithubCommandExecutor } from '../runtime/githubCapability';
import type { ApprovalRecord } from '../shared/wireTypes';

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'governed-any-client-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const executor: GithubCommandExecutor = async () => ({ stdout: '', stderr: '', code: 0 });
const registry = () => new GovernedCapabilityRegistry().register(createGithubCapabilityAdapter({ repository: 'acme/widgets', cwd: process.cwd(), executor }));
const decision = (approval: ApprovalRecord, resolution: 'approved' | 'rejected', clientId: string) => ({ hostVerified: true,
  approvalId: approval.id, resolution, attemptId: approval.attemptId, expectedAttemptRevision: approval.expectedAttemptRevision,
  expectedAttemptStatus: approval.expectedAttemptStatus, requestedActionDigest: approval.requestedActionDigest, frozenContextHash: approval.frozenContextHash,
  actor: clientId, clientId,
});

async function cardFromOtherClient(conv: string) {
  const r = await dispatchCapability(db, registry(), { correlationId: conv, toolName: 'github_comment_on_issue', arguments: { number: 5, body: 'Proposed fix.' }, cwd: process.cwd(), actor: 'core', clientId: 'api-client' });
  if (r.outcome !== 'approval_required') throw new Error('expected approval_required');
  return r;
}

describe('governed approval cards are visible in their conversation from any client', () => {
  it('the desktop client lists a pending card that an API client raised in the same conversation', async () => {
    const r = await cardFromOtherClient('conv_shared_1');
    const desktop = listCapabilityActions(db, { correlationId: 'conv_shared_1', clientId: 'desktop_client' });
    expect(desktop.attemptId).toBe(r.approval.attemptId);
    expect(desktop.actions.map((a) => [a.approvalId, a.outcome, a.actionable])).toEqual([[r.approval.id, 'pending', true]]);
  });

  it('another conversation does not see it', async () => {
    await cardFromOtherClient('conv_shared_2');
    expect(listCapabilityActions(db, { correlationId: 'conv_other', clientId: 'desktop_client' }).actions).toEqual([]);
  });

  it('the card found from the other client can be rejected there, and then reads as rejected for everyone', async () => {
    const r = await cardFromOtherClient('conv_shared_3');
    resolveCapabilityApproval(db, decision(r.approval, 'rejected', 'desktop_client'));
    for (const clientId of ['desktop_client', 'api-client']) {
      const s = listCapabilityActions(db, { correlationId: 'conv_shared_3', clientId });
      expect(s.actions.map((a) => [a.outcome, a.actionable])).toEqual([['rejected', false]]);
    }
  });

  it('the same client still sees its own card exactly once', async () => {
    const r = await cardFromOtherClient('conv_shared_4');
    const s = listCapabilityActions(db, { correlationId: 'conv_shared_4', clientId: 'api-client' });
    expect(s.actions.map((a) => a.approvalId)).toEqual([r.approval.id]);
  });
});
