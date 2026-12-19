import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { createApproval } from '../domain/approvals';
import { startToolInvocation, completeToolInvocation } from '../domain/toolInvocations';
import { noEffectRetryCover } from '../domain/capabilityDispatch';

// B2 slice 1 (owner-approved, Room #521/#522): a corrected call after an approved call that provably did nothing runs under
// that approval only for the same tool, turn and target; everything else asks again.
describe('no-effect corrected retry', () => {
  let dir: string;
  let db: CoreDatabase;
  let attemptId: string;
  let n = 0;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noeffect-'));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    const conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    attemptId = submitRequest(db, {
      clientId: 'c', currentMessage: 'build a pyramid', requestedMode: 'saath_kar', conversationId, workspaceRoot: dir,
      capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'm',
    }).attempt!.id;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  function approvedFailure(toolName: string, args: Record<string, unknown>, category: string, scopeIdentity = 'turn-1') {
    const approval = createApproval(db, { attemptId, kind: 'mutation', summary: { toolName, arguments: args, scopeIdentity }, actor: 'person', clientId: 'c', initialResolution: 'approved', resolvedBy: 'person' });
    const inv = startToolInvocation(db, { attemptId, approvalId: approval.id, toolName, argsSummary: args, actor: 'test' });
    completeToolInvocation(db, inv.id, { status: 'failed', exitCode: 1, evidence: { output: 'NOT CREATED: the scene is not valid', resultCategory: category }, actor: 'test' });
    return approval.id;
  }

  it('covers the corrected call: same tool, same turn, same target, earlier call had no effect', () => {
    const id = approvedFailure('build_3d_model', { description: 'pyramid', workshopId: null }, 'workshop_invalid_scene');
    expect(noEffectRetryCover(db, attemptId, { toolName: 'build_3d_model', arguments: { description: 'pyramid, glass', workshopId: null }, scopeIdentity: 'turn-1' })).toEqual({ approvalId: id, category: 'workshop_invalid_scene' });
  });
  it('asks again for another target, another turn, another tool, or an always-ask tool', () => {
    approvedFailure('build_3d_model', { description: 'pyramid', workshopId: 'ws_a' }, 'workshop_invalid_scene');
    expect(noEffectRetryCover(db, attemptId, { toolName: 'build_3d_model', arguments: { description: 'pyramid', workshopId: 'ws_b' }, scopeIdentity: 'turn-1' })).toBeNull();
    expect(noEffectRetryCover(db, attemptId, { toolName: 'build_3d_model', arguments: { description: 'pyramid', workshopId: 'ws_a' }, scopeIdentity: 'turn-2' })).toBeNull();
    expect(noEffectRetryCover(db, attemptId, { toolName: 'build_scene', arguments: { description: 'pyramid', workshopId: 'ws_a' }, scopeIdentity: 'turn-1' })).toBeNull();
    approvedFailure('gmail_send', { to: 'a@b.c' }, 'invalid_arguments');
    expect(noEffectRetryCover(db, attemptId, { toolName: 'gmail_send', arguments: { to: 'a@b.c' }, scopeIdentity: 'turn-1' })).toBeNull();
  });
  it('a failure that may have had an effect is never covered', () => {
    approvedFailure('write_file', { path: 'a.txt' }, 'filesystem_write_failed');
    expect(noEffectRetryCover(db, attemptId, { toolName: 'write_file', arguments: { path: 'a.txt' }, scopeIdentity: 'turn-1' })).toBeNull();
  });
  it('is bounded: at most two corrected retries under one approval', () => {
    const root = approvedFailure('build_3d_model', { description: 'p' }, 'workshop_invalid_scene');
    for (let i = 0; i < 2; i += 1) {
      createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'build_3d_model', arguments: {}, scopeIdentity: 'turn-1', coveringApprovalId: root }, actor: 'core', clientId: 'c', initialResolution: 'approved', resolvedBy: 'core' });
    }
    expect(noEffectRetryCover(db, attemptId, { toolName: 'build_3d_model', arguments: { description: 'p2' }, scopeIdentity: 'turn-1' })).toBeNull();
  });
});
