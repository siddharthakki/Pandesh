/** Build 249: the dashboard reads only Core's records and live engine reads; nothing is estimated, no message text. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { ensureTaskOutcome, finalizeTaskOutcome } from '../domain/taskOutcomes';
import { buildDashboard } from '../runtime/dashboard';
import type { ModelChoiceDeps } from '../runtime/modelChoices';
import type { ModelSnapshot } from '../runtime/modelAwareness';

let db: CoreDatabase;
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-dash-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

const choices: ModelChoiceDeps = {
  snapshot: async () => ({ at: '', available: true, selected: null, selectedKind: 'unknown', models: [{ name: 'qwen3.8:27b-mtp-q4_K_M', capabilities: [], canSee: false, canUseTools: true, isEmbedding: false, loaded: true, selected: false, fitsGpu: true, autoEligible: true }] } as ModelSnapshot),
  engine: () => undefined,
  engineIds: () => ['ollama'],
  labels: () => ({ ollama: { label: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' } }),
  problems: () => ['env: engine remote left out: engine URL must be loopback'],
  approved: ['qwen3.8:27b-mtp-q4_K_M'],
};

function turn(model: string, provider: string, status: string, outcome?: 'answered' | 'failed', ceiling = false, failure?: string) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'secret message text', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'test', context: { selectedProvider: provider, selectedModel: model } } as never);
  const now = new Date().toISOString();
  db.run('UPDATE attempts SET status = ?, startedAt = ?, completedAt = ?, failureReason = ? WHERE id = ?', [status, new Date(Date.now() - 4_000).toISOString(), now, failure ?? null, att.id]);
  ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: 'secret message text' });
  if (outcome === 'answered') finalizeTaskOutcome(db, att.id, { verdict: 'conversational', reason: 'answered', performed: [], refused: [], failed: [] }, { answerMessageId: 'msg_1' });
  if (ceiling) db.run("INSERT INTO runtime_events (id, domain, entityId, eventType, actor, createdAt, metadata) VALUES (?, 'attempt', ?, 'step_ceiling_reached', 'test', ?, '{}')", [`ev_${att.id}`, att.id, now]);
  return att.id;
}

describe('dashboard', () => {
  it('shows recent turns with model x engine, duration and outcome, and the last 24 h, without message text', async () => {
    turn('qwen3.8:27b-mtp-q4_K_M', 'ollama', 'completed', 'answered');
    turn('llama-swap#llamacpp-gpu-qwen2.5-coder-3b', 'ollama', 'completed', undefined, true);
    turn('glm-5.3-flash-free', 'orcarouter', 'failed', undefined, false, 'qwen timed out loading after 301 s');
    turn('qwen3.8:27b-mtp-q4_K_M', 'ollama', 'failed', undefined, false, 'qwen timed out loading after 87 s');
    const d = await buildDashboard(db, { choices });
    expect(d.recent).toHaveLength(4);
    expect(d.recent.map((r) => r.engine).sort()).toEqual(['cloud:orcarouter', 'llama-swap', 'ollama', 'ollama']);
    expect(d.recent.find((r) => r.engine === 'llama-swap')).toMatchObject({ stepCeiling: true, status: 'completed' });
    expect(d.recent.every((r) => r.durationMs !== null && r.durationMs >= 3_000)).toBe(true);
    expect(d.last24h).toMatchObject({ turns: 4, failed: 2, stepCeilingHits: 1 });
    expect(d.last24h.byOutcome.answered).toBe(1);
    expect(d.last24h.topFailures).toEqual([{ cause: 'qwen timed out loading after N s', count: 2 }]);
    expect(d.engines[0]).toMatchObject({ id: 'ollama', reachable: true, modelCount: 1 });
    expect(d.engineProblems[0]).toMatch(/loopback/);
    expect(d.pendingApprovals).toBe(0);
    expect(JSON.stringify(d)).not.toMatch(/secret message text/);
  });

  it('an empty Core shows zeros, not invented numbers', async () => {
    const d = await buildDashboard(db, { choices });
    expect(d.recent).toEqual([]);
    expect(d.last24h).toEqual({ turns: 0, byOutcome: {}, failed: 0, stepCeilingHits: 0, topFailures: [] });
  });
});
