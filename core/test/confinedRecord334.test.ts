/**
 * Build 334: a command that ran held inside its folder says so in the stored tool record. The first real run found no
 * `confined: true` on the records: the activity sanitizer kept only a fixed list of fields and dropped it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sanitizeToolActivity } from '../shared/toolActivity';
import { configureConfinedRunner, confinedTempDir, defaultCscPath, resetConfinedRunnerForTests } from '../runtime/confinedRunner';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { setConfinedRunnerProbe, setFolderAuto } from '../domain/permissionModes';
import { listToolInvocationsForAttempt } from '../domain/toolInvocations';
import { GovernedCapabilityRegistry, createWorkspaceCapabilityAdapter } from '../runtime/governedCapability';

describe('the activity sanitizer', () => {
  it('keeps confined: true and nothing else that is not a boolean true', () => {
    expect(sanitizeToolActivity({ kind: 'code', title: 'Ran x', command: 'x', exitCode: 0, confined: true })).toMatchObject({ kind: 'code', confined: true });
    expect(sanitizeToolActivity({ kind: 'code', title: 'Ran x', confined: false })?.confined).toBeUndefined();
    expect(sanitizeToolActivity({ kind: 'code', title: 'Ran x', confined: 'yes' })?.confined).toBeUndefined();
    expect(sanitizeToolActivity({ kind: 'code', title: 'Ran x' })?.confined).toBeUndefined();
  });
});

const canRun = process.platform === 'win32' && fs.existsSync(defaultCscPath());
(canRun ? describe : describe.skip)('a command run through the dispatcher in an Auto folder', () => {
  let dir: string;
  let ws: string;
  let db: CoreDatabase;
  const lowRoot = path.dirname(confinedTempDir());
  const lowRootExisted = fs.existsSync(lowRoot);

  beforeAll(async () => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-record334-')));
    const status = await configureConfinedRunner({ dataDir: path.join(dir, 'data') });
    expect(status, status.reason).toMatchObject({ available: true });
  }, 120_000);
  beforeEach(() => {
    db = openCoreDatabase(path.join(dir, `core-${Math.random().toString(36).slice(2)}.db`)).db;
    ws = path.join(dir, `work-${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(ws);
    fs.mkdirSync(path.join(dir, 'users', 'home'), { recursive: true });
    setConfinedRunnerProbe(() => true);
  });
  afterAll(() => {
    resetConfinedRunnerForTests();
    setConfinedRunnerProbe(() => false);
    try { db?.close(); } catch { /* closed */ }
    if (!lowRootExisted) { try { fs.rmSync(lowRoot, { recursive: true, force: true }); } catch { /* best effort */ } }
    else { for (const d of ['npm-cache', 'pip-cache', '']) { try { fs.rmdirSync(path.join(confinedTempDir(), d)); } catch { /* not empty or gone */ } } }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('prepares the folder, writes into it while confined, and stores confined: true on the invocation', async () => {
    const conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: path.join(dir, 'users', 'home') });
    const attemptId = submitRequest(db, {
      clientId: 'desktop', currentMessage: 'write a file', requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
      requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false },
      correlationId: 'c-record',
    }).attempt.id;
    const registry = new GovernedCapabilityRegistry().register(createWorkspaceCapabilityAdapter());
    const result = await dispatchCapability(db, registry, {
      correlationId: 'record-1', toolName: 'run_command', arguments: { command: 'echo hello> made.txt' }, cwd: ws, actor: 'core', clientId: 'desktop',
      permissionScope: attemptId, scopeIdentity: attemptId, ownerAttemptId: attemptId,
    });
    expect(result.outcome).toBe('executed');
    expect(fs.readFileSync(path.join(ws, 'made.txt'), 'utf8').trim()).toBe('hello');
    const inv = listToolInvocationsForAttempt(db, result.attemptId).find((i) => i.toolName === 'run_command');
    expect(inv?.status).toBe('succeeded');
    expect((inv?.evidence as { normalizedArguments?: { confined?: boolean } }).normalizedArguments?.confined).toBe(true);
  }, 120_000);
});
