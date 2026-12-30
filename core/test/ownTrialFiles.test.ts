/** Which files a job may call its own trial files although no file tool wrote them. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection'; import { openCoreDatabase } from '../db/openCore'; import { createConversation } from '../domain/conversations'; import { submitRequest } from '../domain/submission';
import { madeByOwnCommand } from '../runtime/ownTrialFiles';

let dir: string; let db: CoreDatabase; let id: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-trials-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; const c = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  id = submitRequest(db, { clientId: 't', currentMessage: 'x', requestedMode: 'baat_kar', conversationId: c.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'c', toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'z:1b' }).attempt.id;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const ran = (command: string, from: number, until: number | null, tool = 'run_checks') => db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [`i${Math.random()}`, id, tool, JSON.stringify({ command }), until === null ? 'pending' : 'succeeded', new Date(Date.now() + from).toISOString(), until === null ? null : new Date(Date.now() + until).toISOString(), '{}']);
const file = (name: string) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };

it('knows a trial by its name, its folder or the command that names it, and only when it came while a command ran', () => {
  const files = ['probe-out.txt', '.tmp/anything.json', 'result.csv', 'letter.docx', 'problem.txt', 'template.txt'].map(file); ran('node make.js --out result.csv', -5_000, 5_000);
  expect(files.map((f) => madeByOwnCommand(db, id, dir, f))).toEqual([true, true, true, false, false, false]);
});
it('not from before the job, not from a call without an end, not from a tool that is no command, not of another job', () => {
  const f = file('probe-out.txt'); expect(madeByOwnCommand(db, id, dir, f)).toBe(false); ran('npm test', -60_000, -30_000); ran('npm test', -5_000, null); ran('x', -5_000, 5_000, 'read_file'); expect(madeByOwnCommand(db, id, dir, f)).toBe(false);
  ran('npm test', -5_000, 5_000); expect(madeByOwnCommand(db, id, dir, f)).toBe(true); expect(madeByOwnCommand(db, 'att_other', dir, f)).toBe(false); expect(madeByOwnCommand(db, id, dir, path.join(dir, 'nothing.txt'))).toBe(false); expect(madeByOwnCommand(db, id, dir, dir)).toBe(false);
});
