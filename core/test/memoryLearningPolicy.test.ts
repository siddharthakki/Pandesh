/** Standing learning policy: plain facts skip the per-write card once the owner switched learning on; everything else still asks. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { createConversation, appendMessage } from '../domain/conversations';
import { getMemoryLearningPolicy, setMemoryLearningPolicy } from '../domain/memoryLearning';

const CLIENT = 'test-client';
let dir: string;
let db: CoreDatabase;
let conversationId: string;

const count = (table: string) => Number(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n);

function input(toolName: string, args: Record<string, unknown>) {
  return { correlationId: conversationId, toolName, arguments: args, cwd: dir, actor: CLIENT, clientId: CLIENT };
}
function remember(overrides: Record<string, unknown> = {}) {
  return { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'favourite game', predicate: 'is', value: 'Forza Horizon', sensitivity: 'internal', ...overrides };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karkedikha-learning-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  const conversation = createConversation(db, { mode: 'saath_kar', actor: 'test:actor' });
  appendMessage(db, conversation.id, { role: 'user', content: 'My favourite racing game is Forza Horizon.', actor: 'test:actor' });
  conversationId = conversation.id;
});
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

const registry = () => new GovernedCapabilityRegistry().register(createMemoryCapabilityAdapter({ db }));

describe('memory learning policy', () => {
  it('is off by default: a write still asks', async () => {
    expect(getMemoryLearningPolicy(db).enabled).toBe(false);
    const r = await dispatchCapability(db, registry(), input('memory_remember', remember()));
    expect(r.outcome).toBe('approval_required');
    expect(count('memory_facts')).toBe(0);
  });

  it('once on, a plain fact is stored with its own approval record and no permission row is touched', async () => {
    setMemoryLearningPolicy(db, true, 'grant-approval-1');
    const authBefore = count('standing_authorizations');
    const r = await dispatchCapability(db, registry(), input('memory_remember', remember()));
    expect(r.outcome).toBe('executed');
    expect(count('memory_facts')).toBe(1);
    const approval = db.get<{ status: string; resolvedBy: string }>(`SELECT status, summary AS resolvedBy FROM approvals ORDER BY requestedAt DESC LIMIT 1`)!;
    expect(approval.status).toBe('approved');
    expect(approval.resolvedBy).toContain("automatic learning is on");
    expect(count('standing_authorizations')).toBe(authBefore);
  });

  it('still asks for sensitive facts, secrets and the policy itself being granted by an agent-sized value', async () => {
    setMemoryLearningPolicy(db, true, 'grant-approval-1');
    const sensitive = await dispatchCapability(db, registry(), input('memory_remember', remember({ sensitivity: 'restricted', subject: 'health' })));
    expect(sensitive.outcome).toBe('approval_required');
    const secret = await dispatchCapability(db, registry(), input('memory_remember', remember({ subject: 'login', value: 'password: Abcdefgh12345678' })));
    expect(secret.outcome).toBe('approval_required');
    expect(count('memory_facts')).toBe(0);
  });

  it('switching the policy needs the owner: the tool itself is never automatic', async () => {
    const r = await dispatchCapability(db, registry(), input('memory_learning_policy', { enabled: true }));
    expect(r.outcome).toBe('approval_required');
    expect(getMemoryLearningPolicy(db).enabled).toBe(false);
  });
});

import { learningSwitchIntent } from '../runtime/piAgentEngine';
describe('correcting a stored fact without knowing its id', () => {
  const stored = async (subject: string, value: string) => {
    const r = await dispatchCapability(db, registry(), input('memory_remember', remember({ subject, value })));
    expect(r.outcome).toBe('executed');
  };
  const active = () => db.all<{ displayValue: string }>(`SELECT displayValue FROM memory_facts WHERE state = 'active'`).map((r) => r.displayValue);

  it('finds the fact from a few words, replaces it, and asks no card while learning is on', async () => {
    setMemoryLearningPolicy(db, true, 'grant-approval-1');
    await stored('graphics card', 'RTX 3090');
    await stored('favourite game', 'Forza Horizon');
    const r = await dispatchCapability(db, registry(), input('memory_correct', { about: 'graphics card', value: 'RTX 4090' }));
    expect(r.outcome).toBe('executed');
    expect(active().sort()).toEqual(['Forza Horizon', 'RTX 4090']);
  });

  it('a wrong id falls back to the description; an unknown description changes nothing', async () => {
    setMemoryLearningPolicy(db, true, 'grant-approval-1');
    await stored('graphics card', 'RTX 3090');
    const wrongId = await dispatchCapability(db, registry(), input('memory_correct', { memoryId: 'mem_made_up', about: 'graphics card', value: 'RTX 4090' }));
    expect(wrongId.outcome).toBe('executed');
    expect(active()).toEqual(['RTX 4090']);
    const none = await dispatchCapability(db, registry(), input('memory_correct', { about: 'tractor', value: 'John Deere' }));
    expect(none.outcome).toBe('approval_required'); // nothing matches, so nothing is replaced without a person looking
    expect(active()).toEqual(['RTX 4090']);
  });
});

describe('learningSwitchIntent', () => {
  it('recognizes the switch in plain words and nothing else', () => {
    expect(learningSwitchIntent('from now on just learn what i tell you about my setup without asking me every time')).toBe(true);
    expect(learningSwitchIntent('please remember my preferences automatically without asking')).toBe(true);
    expect(learningSwitchIntent('ask me again before you remember things')).toBe(false);
    expect(learningSwitchIntent('stop learning automatically')).toBe(false);
    expect(learningSwitchIntent('remember that my nas is a synology')).toBeNull();
    expect(learningSwitchIntent('do you learn without asking?')).toBeNull();
  });
});
