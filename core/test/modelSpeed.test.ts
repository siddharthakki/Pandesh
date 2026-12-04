import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { measuredModelSpeeds, modelSpeedReport } from '../runtime/modelSpeed';

let dir: string;
let db: CoreDatabase;
const call = (metadata: Record<string, unknown>) => recordRuntimeEvent(db, { domain: 'attempt', entityId: 'att_x', eventType: 'model_call', actor: 'core', metadata });

describe('measured model speed (Build 259)', () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-speed-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('medians per model from Pandesh\'s own model_call records', () => {
    call({ model: 'gemma4:26b', outputTokens: 240, generationMs: 2000, promptTokens: 4000, promptMs: 1000, firstTokenMs: 1500, loadMs: 0, totalMs: 3600 });
    call({ model: 'gemma4:26b', outputTokens: 260, generationMs: 2000, promptTokens: 4000, promptMs: 800, firstTokenMs: 1700, loadMs: 9000, totalMs: 12000 });
    call({ model: 'gemma4:26b', outputTokens: 5, generationMs: 100, firstTokenMs: 1600 }); // a tool call: no rate, still a call
    call({ model: 'gpt-oss-120b', provider: 'groq', outputTokens: 500, totalMs: 1000 });
    const [gemma, groq] = measuredModelSpeeds(db);
    expect(gemma).toMatchObject({ model: 'gemma4:26b', engine: 'ollama', calls: 3, tokensPerSecond: 130, firstWordSeconds: 1.6, loadSeconds: 9 });
    expect(groq).toMatchObject({ engine: 'groq', tokensPerSecond: null, overallTokensPerSecond: 500 });
  });

  it('the report names the current model, or says it has no measurements yet', () => {
    call({ model: 'gemma4:26b', outputTokens: 240, generationMs: 2000 });
    expect(modelSpeedReport(db, 'gemma4:26b').current).toMatchObject({ tokensPerSecond: 120 });
    expect(modelSpeedReport(db, 'qwen3.8:27b').current).toBe('no measured calls for this model yet');
  });

  it('ignores records older than the window', () => {
    call({ model: 'old', outputTokens: 240, generationMs: 2000 });
    expect(measuredModelSpeeds(db, { nowMs: Date.now() + 30 * 86_400_000 })).toEqual([]);
  });
});
