/**
 * Build 334 (defect found in the first real run): a folder that cannot be proven ready for the confined runner never gets an
 * automatic approval. The dispatch path asks the person (a card) and runs nothing, and the command text is not started at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const prepared = vi.hoisted(() => ({ calls: [] as string[], result: { ok: false, reason: 'could not label the folder (3 items refused)' } as { ok: boolean; reason?: string } }));
vi.mock('../runtime/confinedRunner', async (importActual) => {
  const actual = await importActual<typeof import('../runtime/confinedRunner')>();
  return {
    ...actual,
    prepareConfinedFolder: async (folder: string) => { prepared.calls.push(folder); return prepared.result; },
    confinedLauncherForUse: () => 'C:\\does-not-exist\\launcher.exe',
  };
});

import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { setConfinedRunnerProbe, setFolderAuto } from '../domain/permissionModes';
import { listToolInvocationsForAttempt } from '../domain/toolInvocations';
import { GovernedCapabilityRegistry, createWorkspaceCapabilityAdapter } from '../runtime/governedCapability';

let dir: string;
let ws: string;
let db: CoreDatabase;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-unprepared-')));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  ws = path.join(dir, 'work');
  fs.mkdirSync(ws);
  fs.mkdirSync(path.join(dir, 'users', 'home'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'note.txt'), 'keep me');
  prepared.calls.length = 0;
  prepared.result = { ok: false, reason: 'could not label the folder (3 items refused)' };
  setConfinedRunnerProbe(() => true);
});
afterEach(() => {
  setConfinedRunnerProbe(() => false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('an unpreparable Auto folder', () => {
  it('asks for a card for a command the confined runner would have freed, and runs nothing', async () => {
    const conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: path.join(dir, 'users', 'home') });
    const attemptId = submitRequest(db, {
      clientId: 'desktop', currentMessage: 'tidy up', requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
      requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false },
      correlationId: 'c-unprepared',
    }).attempt.id;
    const registry = new GovernedCapabilityRegistry().register(createWorkspaceCapabilityAdapter());
    const result = await dispatchCapability(db, registry, {
      correlationId: 'unprepared-1', toolName: 'run_command', arguments: { command: 'del note.txt' }, cwd: ws, actor: 'core', clientId: 'desktop',
      permissionScope: attemptId, scopeIdentity: attemptId, ownerAttemptId: attemptId,
    });
    expect(prepared.calls).toEqual([ws]); // preparation was tried, and it is what failed
    expect(result.outcome).toBe('approval_required'); // a card, not an automatic run
    expect(fs.readFileSync(path.join(ws, 'note.txt'), 'utf8')).toBe('keep me');
    expect(listToolInvocationsForAttempt(db, result.attemptId).filter((i) => i.status !== 'pending')).toEqual([]);
  });
});
