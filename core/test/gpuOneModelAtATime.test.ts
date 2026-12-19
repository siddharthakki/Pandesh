/**
 * 2026-12-20: one big model on the GPU at a time. Two turns ran at once on Qwen4 (llama-swap) and Gemma 26B (Ollama), both
 * loaded, the 24 GB card overflowed into system RAM and the whole PC slowed down. A turn whose model is not resident now
 * waits for an OLDER running turn that holds a different model; turns parked on an approval do not count.
 */
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { olderRunningAttemptExists, otherModelResident, otherRunningAttemptExists, type LiveAttemptDb } from '../runtime/inference/engineHandover';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';

function attemptsDb(rows: Array<{ id: string; status: string; createdAt: string; updatedAt?: string; claimExpiresAt?: string | null }>): LiveAttemptDb {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE attempts (id TEXT PRIMARY KEY, status TEXT, createdAt TEXT, updatedAt TEXT, claimExpiresAt TEXT)');
  const ins = db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) ins.run(r.id, r.status, r.createdAt, r.updatedAt ?? new Date().toISOString(), r.claimExpiresAt ?? null);
  return { get: <T,>(sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as never[])) as T | undefined };
}
const t = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

describe('which turn waits for the GPU', () => {
  it('the newer turn waits for an older running one; the older one never waits for the newer', () => {
    const db = attemptsDb([{ id: 'old', status: 'running', createdAt: t(5) }, { id: 'new', status: 'running', createdAt: t(1) }]);
    expect(olderRunningAttemptExists(db, 'new')).toBe(true);
    expect(olderRunningAttemptExists(db, 'old')).toBe(false);
  });
  it('a turn parked on an approval card or a stale leftover row does not hold the GPU', () => {
    const db = attemptsDb([
      { id: 'parked', status: 'waiting_for_approval', createdAt: t(10) },
      { id: 'leftover', status: 'running', createdAt: t(2000), updatedAt: t(2000) },
      { id: 'me', status: 'running', createdAt: t(1) },
    ]);
    expect(olderRunningAttemptExists(db, 'me')).toBe(false);
    expect(otherRunningAttemptExists(db, 'me')).toBe(false);
  });
});

function engine(id: string, resident: string[] | 'unreadable'): EngineAdapter {
  return { id, resident: async () => (resident === 'unreadable' ? undefined : resident.map((model) => ({ model }))) } as unknown as EngineAdapter;
}

describe('is a different model on the GPU?', () => {
  const engines = (map: Record<string, EngineAdapter>) => ({ engineIds: Object.keys(map), engine: (id: string) => map[id] });
  it('Gemma on Ollama blocks loading Qwen4 on llama-swap (tonight\'s case)', async () => {
    const e = engines({ ollama: engine('ollama', ['gemma-26b']), 'llama-swap': engine('llama-swap', []) });
    expect(await otherModelResident({ targetEngine: 'llama-swap', targetModel: 'strata-qwen4', ...e })).toBe('gemma-26b');
  });
  it('nothing to wait for when the model this turn needs is already loaded, or nothing else is', async () => {
    const both = engines({ ollama: engine('ollama', ['gemma-26b']), 'llama-swap': engine('llama-swap', ['strata-qwen4']) });
    expect(await otherModelResident({ targetEngine: 'llama-swap', targetModel: 'strata-qwen4', ...both })).toBeNull();
    const empty = engines({ ollama: engine('ollama', []), 'llama-swap': engine('llama-swap', 'unreadable') });
    expect(await otherModelResident({ targetEngine: 'ollama', targetModel: 'gemma-26b', ...empty })).toBeNull();
  });
});
