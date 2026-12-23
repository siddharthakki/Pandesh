/** Undo beside a file of the result: the offer in the receipt, and the person's click, over the same route the app uses. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startApiServer, type RunningApiServer } from '../api/server';
import { generateToken } from '../auth/token';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createAttempt } from '../domain/attempts';
import { createRequest } from '../domain/requests';
import { startToolInvocation } from '../domain/toolInvocations';
import { believedNow, commitFile, configureFileCommits, diskState } from '../runtime/fileCommit';
import { buildTurnReceipt, saveTurnReceipt } from '../runtime/turnReceipt';
import { CoreClient } from '../../src/core-client/CoreClient';
import { EventBroadcaster } from '../ws/broadcaster';

let dir: string; let db: CoreDatabase; let api: RunningApiServer; let app: CoreClient; let agent: CoreClient; let file: string;
const token = generateToken(); const hostToken = generateToken();
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-undo-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; configureFileCommits({ dataDir: dir });
  api = await startApiServer({ db, token, hostToken, broadcaster: new EventBroadcaster(), dataDir: dir, onShutdown: () => {},
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 'test', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }) } as Parameters<typeof startApiServer>[0]);
  const options = { baseUrl: `http://127.0.0.1:${api.port}`, token, clientId: 'desktop' };
  app = new CoreClient({ ...options, hostToken } as ConstructorParameters<typeof CoreClient>[0]); agent = new CoreClient(options as ConstructorParameters<typeof CoreClient>[0]);
  file = path.join(dir, 'liste.txt'); fs.writeFileSync(file, 'vorher\n');
});
afterEach(async () => { configureFileCommits({ dataDir: null }); await api.close(); try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

function turn(message: string, text: string): string {
  const req = createRequest(db, { clientId: 'c', currentMessage: message, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 't', contextPolicy: { includeConversationHistory: false, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `corr-${Math.random()}` });
  const id = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'c' }).id;
  const done = commitFile({ path: file, content: { text }, believed: believedNow(diskState(file)), intent: 'edit', undo: { attemptId: id } }); expect(done.ok).toBe(true);
  const inv = startToolInvocation(db, { attemptId: id, toolName: 'write_file', argsSummary: {}, actor: 'c' }); const now = new Date().toISOString();
  db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [inv.id, id, 'write_file', '{}', 'succeeded', 'modified', JSON.stringify([{ kind: 'file', id: file, role: 'modified' }]), now, now]);
  saveTurnReceipt(db, buildTurnReceipt({ db, attemptId: id, requestId: req.id, conversationId: null, requestText: message, judged: { state: 'verified', cause: 'read_back_ok', reason: 'read back', checks: [{ tool: 'write_file', name: 'file on disk', ok: true }] }, cancelled: false, withheldClaims: 0, leadLine: false }), null);
  return id;
}
const offers = async (id: string) => (await app.getAttemptReceipt(id)).evidence.undo as Array<{ id: string; path: string }> | undefined;

describe('Undo from a receipt', () => {
  it('is offered for the file, puts it back once, and says so in the language of the request', async () => {
    const id = turn('Ändere bitte die liste.txt und schreib "nachher" hinein.', 'nachher\n');
    const [offer] = (await offers(id))!; expect(offer).toEqual({ id: expect.stringMatching(/^rcpt_/), path: file });
    expect(await app.undoAttemptFile(id, offer.id)).toEqual({ ok: true, message: 'liste.txt ist wieder wie vorher.' });
    expect(fs.readFileSync(file, 'utf8')).toBe('vorher\n'); expect(await offers(id)).toBeUndefined();
    fs.writeFileSync(file, 'nachher\n'); // the same words again, by the person: a second click must not touch them
    expect((await app.undoAttemptFile(id, offer.id)).message).toMatch(/schon rückgängig gemacht/); expect(fs.readFileSync(file, 'utf8')).toBe('nachher\n');
  });
  it('leaves a file alone that is not as the turn left it, and an older turn after a newer one', async () => {
    const first = turn('Change liste.txt', 'one\n'); const [old] = (await offers(first))!; const second = turn('Change liste.txt again', 'two\n');
    expect(await offers(first)).toBeUndefined(); expect(await offers(second)).toHaveLength(1);
    expect(await app.undoAttemptFile(first, old.id)).toEqual({ ok: false, message: 'liste.txt was changed since then, so it stays as it is.' }); expect(fs.readFileSync(file, 'utf8')).toBe('two\n');
  });
  it('is the person\'s click only, and only for a change of that turn', async () => {
    const id = turn('Change liste.txt', 'one\n'); const [offer] = (await offers(id))!; const other = turn('Change liste.txt again', 'two\n');
    await expect(agent.undoAttemptFile(other, (await offers(other))![0].id)).rejects.toThrow();
    expect(await app.undoAttemptFile(other, offer.id)).toMatchObject({ ok: false }); expect(fs.readFileSync(file, 'utf8')).toBe('two\n');
  });
});
