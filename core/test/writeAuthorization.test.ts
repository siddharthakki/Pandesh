/**
 * Chat write_file authorization (Build 154 review): a write needs the human, either one approval of a write envelope
 * for the task in the selected workspace (Core's mission authorization) or one approval of that exact file. Folder
 * search consent and Auto standing authorizations never grant a write; Plan Only writes nothing; out-of-scope paths
 * are refused before anyone is asked. Every write records the authority it ran under.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { acquireFence } from '../domain/fence';
import { listPendingApprovals } from '../domain/approvals';
import { resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { AUTHORIZATION_CATEGORIES, createStandingAuthorization, decidePermission, setConversationPermissionMode } from '../domain/permissionModes';
import { startScriptedOllama, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let model: ScriptedOllama;
let previousUrl: string | undefined;
let PiAgentEngineCtor: typeof import('../runtime/piAgentEngine').PiAgentEngine;
/** The tool calls the scripted model makes, in order; one per model call that follows a tool result. */
let steps: ScriptedReply[] = [];

beforeAll(async () => {
  model = await startScriptedOllama((call) => {
    const done = call.messages.filter((m) => m.role === 'tool').length;
    return steps[done] ?? { text: 'Finished.' };
  });
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  PiAgentEngineCtor = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});

afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

let dir: string;
let ws: string;
let outside: string;
let db: CoreDatabase;
let conversationId: string;
let decider: NodeJS.Timeout | undefined;
/** Tool names of every approval card the human was shown, in order. */
let asked: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-write-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  ws = path.join(dir, 'repo');
  outside = path.join(dir, 'outside');
  fs.mkdirSync(ws);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ scripts: { test: 'node -e 0' } }));
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  asked = [];
  steps = [];
});

afterEach(() => {
  if (decider) clearInterval(decider);
  decider = undefined;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The human: answers every card through the same Core function the desktop route uses. */
function human(decide: (toolName: string) => 'approved' | 'rejected') {
  decider = setInterval(() => {
    for (const a of listPendingApprovals(db)) {
      const toolName = String((a.summary as Record<string, unknown>).toolName ?? '');
      asked.push(toolName);
      try {
        resolveCapabilityApproval(db, { hostVerified: true,
          approvalId: a.id, resolution: decide(toolName), attemptId: a.attemptId, expectedAttemptRevision: a.expectedAttemptRevision,
          expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash,
          actor: 'test-operator', clientId: 'desktop', idempotencyKey: `k-${a.id}`,
        });
      } catch {}
    }
  }, 40);
}

async function turn(text: string, options: { workspace?: string | null; access?: 'read' | 'read_write' } = {}) {
  const workspaceRoot = options.workspace === undefined ? ws : options.workspace ?? undefined;
  const { request, attempt } = submitRequest(db, {
    clientId: 'desktop', currentMessage: text, requestedMode: 'saath_kar', conversationId, ...(workspaceRoot ? { workspaceRoot } : {}),
    requestedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'confirm-mutations', ...(options.access ? { workspaceAccess: options.access } : {}) },
    capability: { hasWorkspace: Boolean(workspaceRoot), gitCapable: false }, correlationId: `c-${Math.random()}`,
  });
  const fence = acquireFence(db, attempt.id, { owner: 'test', actor: 'test' });
  const result = await new PiAgentEngineCtor().executeAssistantTurn({
    db, broadcaster: new EventBroadcaster(), attemptId: attempt.id, requestId: request.id, conversationId,
    workspaceRoot, prompt: text, currentMessage: text, fenceToken: fence.token, model: 'fake-model',
  });
  return { attemptId: attempt.id, result };
}

const write = (filePath: string, content = 'export const ok = true;\n'): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath, content } } });
/** A whole rewrite of a file that exists needs its text to have been read (2026-12-23; rewriteNeedsRead.test.ts). */
const read = (filePath: string): ScriptedReply => ({ tool: { name: 'read_file', args: { filePath } } });

function writeEvents(attemptId: string) {
  return db.all<{ eventType: string; metadata: string }>(
    `SELECT eventType, metadata FROM runtime_events WHERE entityId = ? AND eventType IN ('file_write_authorized', 'file_write_refused') ORDER BY sequence`,
    [attemptId],
  ).map((e) => ({ type: e.eventType, ...JSON.parse(e.metadata) }));
}

describe('Ask mode', () => {
  it('a coding mission asks once, then writes several in-scope files (including a rewrite) without more cards', async () => {
    human(() => 'approved');
    steps = [write('src/a.js'), write('src/b.js'), write('src/a.js', 'export const ok = 2;\n'), write('README.md', '# Notes\n')];
    const { attemptId } = await turn('Build the calculator module');
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.readFileSync(path.join(ws, 'src', 'a.js'), 'utf8')).toBe('export const ok = 2;\n');
    expect(fs.existsSync(path.join(ws, 'src', 'b.js'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
    const events = writeEvents(attemptId);
    expect(events.map((e) => e.authorizationSource)).toEqual(['mission_envelope', 'mission_envelope', 'mission_envelope', 'mission_envelope']);
    expect(events.every((e) => e.missionAuthorizationId && e.envelopeDigest?.startsWith('sha256:') && e.mode === 'ask')).toBe(true);
    const mission = db.get<{ status: string; authorizedBy: string }>('SELECT status, authorizedBy FROM mission_authorizations WHERE attemptId = ?', [attemptId]);
    expect(mission).toMatchObject({ status: 'authorized', authorizedBy: 'test-operator' });
    expect(db.all(`SELECT id FROM mission_authorized_actions WHERE attemptId = ? AND action = 'write_file'`, [attemptId])).toHaveLength(4);
  }, 60_000);

  it('a declined mission writes nothing and does not ask again in the same task', async () => {
    human(() => 'rejected');
    steps = [write('src/a.js'), write('src/b.js')];
    const { attemptId } = await turn('Build the calculator module');
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.existsSync(path.join(ws, 'src'))).toBe(false);
    expect(writeEvents(attemptId).map((e) => e.type)).toEqual(['file_write_refused', 'file_write_refused']);
  }, 60_000);

  it('the envelope is per task: the next turn in the same conversation asks again', async () => {
    human(() => 'approved');
    steps = [write('a.js')];
    await turn('first task');
    steps = [write('b.js')];
    await turn('second task');
    expect(asked).toEqual(['authorize_mission', 'authorize_mission']);
  }, 60_000);

  it('refuses out-of-scope, protected and linked paths before anyone is asked', async () => {
    human(() => 'approved');
    fs.symlinkSync(outside, path.join(ws, 'linked'), 'junction');
    steps = [
      write('../escape.txt'),
      write(path.join(outside, 'abs.txt')),
      write('.git/config', '[core]\n'),
      write('.env', 'TOKEN=1\n'),
      write('linked/through-junction.txt'),
      write('logo.png', 'x'),
    ];
    const { attemptId } = await turn('Write these files');
    expect(asked).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(ws, '.env'))).toBe(false);
    expect(fs.existsSync(path.join(ws, 'logo.png'))).toBe(false);
    const events = writeEvents(attemptId);
    expect(events.map((e) => e.type)).toEqual(Array(6).fill('file_write_refused'));
    expect(events[4].reason).toMatch(/symbolic link or junction/);
  }, 60_000);

  it('a file over the envelope limits goes to the human as one exact-file card', async () => {
    human(() => 'approved');
    steps = [write('small.js'), write('big.txt', 'x'.repeat(600 * 1024))];
    const { attemptId } = await turn('Write the data file');
    expect(asked).toEqual(['authorize_mission', 'write_file']);
    expect(fs.statSync(path.join(ws, 'big.txt')).size).toBe(600 * 1024);
    expect(writeEvents(attemptId).map((e) => e.authorizationSource)).toEqual(['mission_envelope', 'human_approval']);
  }, 60_000);
});

describe('DRV-010: an existing file is never silently overwritten under a folder envelope', () => {
  const original = 'This is a test document for the approved account.\nGenerated on: 2026-11-11.\nStatus: Verified.\n';

  // The recorded defect: asked to rename a file, the model wrote "93" over an unrelated 3-line document. Under the
  // envelope this must NOT be auto-authorized; it routes to an explicit per-file approval card (with diff) instead.
  it('an existing file requires a per-file approval card (not silent auto-authorize)', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'test_document.txt'), original);
    steps = [read('test_document.txt'), write('test_document.txt', '93')];
    const { attemptId } = await turn('Rename the selected test file.');
    // A per-file write_file card was shown: the overwrite was not silent.
    expect(asked).toContain('write_file');
    // The authority recorded is human approval, not the mission envelope.
    const events = writeEvents(attemptId);
    expect(events.map((e) => e.authorizationSource)).toContain('human_approval');
  }, 60_000);

  // Filename occurrence in the request is NOT authorization (reviewer examples).
  it('"Do not change report.txt" is not even asked about: the file stays as it is', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'report.txt'), 'original report\n');
    steps = [read('report.txt'), write('report.txt', 'changed\n')];
    const { attemptId } = await turn('Do not change report.txt.');
    expect(asked).not.toContain('write_file');
    expect(writeEvents(attemptId)).toEqual([]);
    expect(fs.readFileSync(path.join(ws, 'report.txt'), 'utf8')).toBe('original report\n');
  }, 60_000);

  it('"Rename report.txt" still requires per-file approval', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'report.txt'), 'original report\n');
    steps = [read('report.txt'), write('report.txt', 'renamed content\n')];
    const { attemptId } = await turn('Rename report.txt.');
    expect(asked).toContain('write_file');
  }, 60_000);

  it('"Compare report.txt with another document" still requires per-file approval', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'report.txt'), 'original report\n');
    steps = [read('report.txt'), write('report.txt', 'compared\n')];
    const { attemptId } = await turn('Compare report.txt with another document.');
    expect(asked).toContain('write_file');
  }, 60_000);

  // A read is observation, not authorization: reading first does not make the overwrite silent.
  it('reading an existing file first still requires per-file approval', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'test_document.txt'), 'old line\n');
    steps = [
      { tool: { name: 'read_file', args: { filePath: 'test_document.txt' } } },
      write('test_document.txt', 'new line\n'),
    ];
    const { attemptId } = await turn('Update the test document.');
    expect(asked).toContain('write_file');
    expect(fs.readFileSync(path.join(ws, 'test_document.txt'), 'utf8')).toBe('new line\n');
  }, 60_000);

  // Zero-byte existing file: must be treated as existing (not "new"), so it also needs per-file approval.
  it('an existing zero-byte file requires per-file approval', async () => {
    human(() => 'approved');
    fs.writeFileSync(path.join(ws, 'empty.txt'), '');
    steps = [write('empty.txt', 'now has content\n')];
    const { attemptId } = await turn('Fill in empty.txt.');
    expect(asked).toContain('write_file');
  }, 60_000);

  // Legitimate coding flow preserved: a file created this turn may be rewritten without a per-file card.
  it('a file created this turn may be rewritten under the envelope (coding flow)', async () => {
    human(() => 'approved');
    steps = [write('src/a.js'), write('src/a.js', 'export const ok = 2;\n')];
    const { attemptId } = await turn('Build the calculator module');
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.readFileSync(path.join(ws, 'src', 'a.js'), 'utf8')).toBe('export const ok = 2;\n');
    expect(writeEvents(attemptId).map((e) => e.authorizationSource)).toEqual(['mission_envelope', 'mission_envelope']);
  }, 60_000);

  // Case-insensitive path matching (Windows) for created-this-turn tracking.
  it('created-this-turn tracking is case-insensitive on Windows', async () => {
    human(() => 'approved');
    steps = [write('Fresh.TXT', 'hello\n'), write('fresh.txt', 'hello 2\n')];
    const { attemptId } = await turn('Write a fresh note.');
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.readFileSync(path.join(ws, 'fresh.txt'), 'utf8')).toBe('hello 2\n');
  }, 60_000);

  // New file creation stays auto-authorized.
  it('still allows creating a brand-new file under the envelope', async () => {
    human(() => 'approved');
    steps = [write('fresh2.txt', 'hello\n')];
    const { attemptId } = await turn('Write a fresh note.');
    expect(fs.readFileSync(path.join(ws, 'fresh2.txt'), 'utf8')).toBe('hello\n');
    expect(writeEvents(attemptId).map((e) => e.authorizationSource)).toEqual(['mission_envelope']);
  }, 60_000);
});

describe('folder search permission is read-only', () => {
  it('a searched folder outside the workspace still needs an exact-file approval, and a declined one writes nothing', async () => {
    human((tool) => (tool === 'request_search_permission' ? 'approved' : 'rejected'));
    steps = [
      { tool: { name: 'request_search_permission', args: { proposedRoots: [outside], purpose: 'find notes', accessLevel: 'read_only' } } },
      write(path.join(outside, 'notes.md'), '# notes\n'),
    ];
    const { attemptId } = await turn('Find my notes and save a summary');
    // Owner 2026-12-19 (reads never ask): searching an ordinary folder with a local model needs no card; the write still does.
    expect(asked).toEqual(['write_file']);
    expect(fs.existsSync(path.join(outside, 'notes.md'))).toBe(false);
    expect(writeEvents(attemptId).at(-1)).toMatchObject({ type: 'file_write_refused', reason: 'the user declined this write' });
  }, 60_000);

  it('an approved document write outside the workspace records the human approval as its authority', async () => {
    human(() => 'approved');
    steps = [
      { tool: { name: 'request_search_permission', args: { proposedRoots: [outside], purpose: 'save report', accessLevel: 'read_only' } } },
      write(path.join(outside, 'report.md'), '# Report\n'),
    ];
    const { attemptId } = await turn('Save the report in that folder', { workspace: null });
    expect(fs.readFileSync(path.join(outside, 'report.md'), 'utf8')).toBe('# Report\n');
    const event = writeEvents(attemptId).at(-1);
    expect(event).toMatchObject({ type: 'file_write_authorized', authorizationSource: 'human_approval' });
    expect(event.approvalId).toMatch(/^appr/);
  }, 60_000);

  it('a folder nobody authorized is refused without a card', async () => {
    human(() => 'approved');
    steps = [write(path.join(outside, 'x.md'))];
    await turn('save it', { workspace: null });
    expect(asked).toEqual([]);
    expect(fs.existsSync(path.join(outside, 'x.md'))).toBe(false);
  }, 60_000);
});

describe('Auto mode', () => {
  it('no standing authorization covers a write: the mission card still appears, with Core saying why', async () => {
    setConversationPermissionMode(db, conversationId, 'auto', 'test', true);
    createStandingAuthorization(db, { hostVerified: true, conversationId, categories: Object.keys(AUTHORIZATION_CATEGORIES), workspaceRoot: ws, expiresInMinutes: 60, windowTitle: 'PandeshTestWindow', actor: 'test' });
    human(() => 'approved');
    steps = [write('src/a.js'), write('src/b.js')];
    const { attemptId } = await turn('Build it');
    expect(asked).toEqual(['authorize_mission']);
    const card = db.get<{ summary: string }>(`SELECT summary FROM approvals WHERE attemptId = ? AND summary LIKE '%authorize_mission%'`, [attemptId]);
    expect(JSON.parse(card!.summary).policyReason).toMatch(/explicit approval/);
    expect(writeEvents(attemptId).every((e) => e.mode === 'auto' && e.authorizationSource === 'mission_envelope')).toBe(true);
    for (const toolName of ['write_file', 'authorize_mission', 'delegate_to_opencode']) {
      expect(decidePermission(db, { attemptIds: [attemptId], toolName, arguments: { path: 'a.js' }, mutating: true, workspaceRoot: ws }).decision).toBe('review');
    }
  }, 60_000);
});

describe('Plan Only', () => {
  it('writes nothing and shows no card', async () => {
    setConversationPermissionMode(db, conversationId, 'plan', 'test', true);
    human(() => 'approved');
    steps = [write('src/a.js'), write(path.join(outside, 'b.md'))];
    const { attemptId } = await turn('Plan the module');
    expect(asked).toEqual([]);
    expect(fs.existsSync(path.join(ws, 'src'))).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(db.all(`SELECT id FROM runtime_events WHERE entityId = ? AND eventType = 'permission_mode_blocked'`, [attemptId]).length).toBe(2);
  }, 60_000);
});

describe('write_file guards (micro-tests DRV-010, DRV-012)', () => {
  it('never empties a file that has text, and asks nobody about it', async () => {
    fs.writeFileSync(path.join(ws, 'notes (1).txt'), 'Printer: the toner is in the second drawer.\n');
    human(() => 'approved');
    steps = [write('notes (1).txt', ''), write('notes (1).txt', ''), write('notes (1).txt', '  \n')];
    const { attemptId } = await turn('Rename "notes (1).txt" to printer-notes.txt');
    expect(asked).toEqual([]);
    expect(fs.readFileSync(path.join(ws, 'notes (1).txt'), 'utf8')).toBe('Printer: the toner is in the second drawer.\n');
    const events = writeEvents(attemptId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.type === 'file_write_refused')).toBe(true);
    expect(events[0].reason).toBe('the write would erase the file');
  }, 60_000);

  it('does not rewrite a file with the text it already holds, so a loop of identical writes stops', async () => {
    human(() => 'approved');
    steps = [write('a.txt', 'same text\n'), write('a.txt', 'same text\n'), write('a.txt', 'same text\n')];
    const { attemptId } = await turn('Write a.txt');
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('same text\n');
    const events = writeEvents(attemptId);
    expect(events[0]).toMatchObject({ type: 'file_write_authorized' });
    expect(events.slice(1).every((e) => e.type === 'file_write_refused' && e.reason === 'the file already has this text')).toBe(true);
  }, 60_000);

  it('an empty write named like a folder creates nothing', async () => {
    human(() => 'approved');
    steps = [write('Sandbox Notes', '')];
    const { attemptId } = await turn('Create a folder called Sandbox Notes');
    expect(asked).toEqual([]);
    expect(fs.existsSync(path.join(ws, 'Sandbox Notes'))).toBe(false);
    expect(writeEvents(attemptId)[0]).toMatchObject({ type: 'file_write_refused', reason: 'an empty file named like a folder' });
    // F03: the refusal must point at move_file (which creates the destination folder), not leave the model thinking folders cannot be made.
    const refusal = model.calls.flatMap((c) => c.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))).join(' | ');
    expect(refusal).toMatch(/move_file/);
    expect(refusal).not.toMatch(/no tool that creates folders/);
  }, 60_000);

  // U-13/H10 (Build 326): a partial change is find/replace; Core builds the whole file, the human approves that file.
  it('an anchored change writes the rest of the file back unchanged, through the same approval', async () => {
    const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\r\n') + '\r\n';
    fs.writeFileSync(path.join(ws, 'big.txt'), body);
    human(() => 'approved');
    steps = [{ tool: { name: 'write_file', args: { filePath: 'big.txt', find: 'line 20\nline 21', replace: 'line twenty\nline 21' } } }];
    const { attemptId } = await turn('In big.txt change line 20 to say twenty');
    expect(asked.length).toBeGreaterThan(0); // the task card, and the per-file card every existing file gets (DRV-010)
    expect(fs.readFileSync(path.join(ws, 'big.txt'), 'utf8')).toBe(body.replace('line 20\r\n', 'line twenty\r\n'));
    expect(writeEvents(attemptId)[0]).toMatchObject({ type: 'file_write_authorized' });
  }, 60_000);

  it('a whole rewrite with "rest unchanged" instead of the text is refused before anyone is asked', async () => {
    const code = 'def a():\n    return 1\n\ndef b():\n    return 2\n';
    fs.writeFileSync(path.join(ws, 'm.py'), code);
    human(() => 'approved');
    steps = [write('m.py', 'def a():\n    return 5\n\n# ... rest of the code unchanged\n')];
    const { attemptId } = await turn('Make a() return 5 in m.py');
    expect(asked).toEqual([]);
    expect(fs.readFileSync(path.join(ws, 'm.py'), 'utf8')).toBe(code);
    expect(writeEvents(attemptId)[0]).toMatchObject({ type: 'file_write_refused', reason: 'placeholder instead of file text' });
    const refusal = model.calls.flatMap((c) => c.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))).join(' | ');
    expect(refusal).toMatch(/find/);
  }, 60_000);

  it('an empty file with an extension (an __init__.py) is still allowed', async () => {
    human(() => 'approved');
    steps = [write('pkg/__init__.py', '')];
    await turn('Make pkg a Python package');
    expect(fs.readFileSync(path.join(ws, 'pkg', '__init__.py'), 'utf8')).toBe('');
  }, 60_000);
});

describe('an approval for a file that changed while its card was open (micro-test PER-019)', () => {
  it('the one card for a file in the folder: approving after the file changed writes nothing and says why', async () => {
    const stale = path.join(ws, 'stale.txt');
    fs.writeFileSync(stale, 'version 1\n');
    human((tool) => {
      if (tool === 'write_file') fs.writeFileSync(stale, 'edited by the person while the card was open\n');
      return 'approved';
    });
    steps = [read('stale.txt'), write('stale.txt', 'version 2 from Pandesh\n')];
    const { attemptId } = await turn('Update stale.txt to version 2');
    expect(asked).toEqual(['write_file']);
    expect(fs.readFileSync(stale, 'utf8')).toBe('edited by the person while the card was open\n');
    expect(writeEvents(attemptId).at(-1)).toMatchObject({ type: 'file_write_refused', reason: 'the file changed while the approval card was open' });
  }, 60_000);

  it('the single-file card outside the workspace: the same', async () => {
    const target = path.join(outside, 'report.md');
    fs.writeFileSync(target, '# Report v1\n');
    human((tool) => {
      if (tool === 'write_file') fs.writeFileSync(target, '# Report, edited meanwhile\n');
      return 'approved';
    });
    steps = [
      { tool: { name: 'request_search_permission', args: { proposedRoots: [outside], purpose: 'update the report', accessLevel: 'read_only' } } },
      read(target),
      write(target, '# Report v2\n'),
    ];
    const { attemptId } = await turn('Update the report in that folder', { workspace: null });
    expect(asked).toEqual(['write_file']); // no search card for an ordinary folder with a local model (owner 2026-12-19)
    expect(fs.readFileSync(target, 'utf8')).toBe('# Report, edited meanwhile\n');
    expect(writeEvents(attemptId).at(-1)).toMatchObject({ type: 'file_write_refused', reason: 'the file changed while the approval card was open' });
  }, 60_000);

  it('an unchanged file is written as approved', async () => {
    const target = path.join(ws, 'steady.txt');
    fs.writeFileSync(target, 'version 1\n');
    human(() => 'approved');
    steps = [read('steady.txt'), write('steady.txt', 'version 2\n')];
    await turn('Update steady.txt');
    expect(fs.readFileSync(target, 'utf8')).toBe('version 2\n');
  }, 60_000);
});

describe('A read-only workspace folder', () => {
  it('writes nothing, runs no program and shows no card, even under every Auto authorization; plain read commands still run', async () => {
    setConversationPermissionMode(db, conversationId, 'auto', 'test', true);
    createStandingAuthorization(db, { hostVerified: true, conversationId, categories: Object.keys(AUTHORIZATION_CATEGORIES), workspaceRoot: ws, expiresInMinutes: 60, windowTitle: 'PandeshTestWindow', actor: 'test' });
    fs.writeFileSync(path.join(ws, 'notes.txt'), 'read me\n');
    human(() => 'approved');
    steps = [
      write('src/a.js'),
      { tool: { name: 'run_checks', args: { command: 'npm test' } } },
      { tool: { name: 'run_checks', args: { command: 'dir' } } },
    ];
    const before = model.calls.length;
    const { attemptId } = await turn('Fix the module', { access: 'read' });
    expect(asked).toEqual([]);
    expect(fs.existsSync(path.join(ws, 'src'))).toBe(false);
    const blocked = db.all<{ actor: string; metadata: string }>(`SELECT actor, metadata FROM runtime_events WHERE entityId = ? AND eventType = 'permission_mode_blocked' ORDER BY sequence`, [attemptId]);
    expect(blocked.map((e) => JSON.parse(e.metadata).toolName)).toEqual(['write_file', 'run_checks']);
    expect(blocked.every((e) => e.actor === 'core:workspace_access:read_only')).toBe(true);
    const calls = model.calls.slice(before);
    // The rule is per turn, so it rides in the turn's state block and the system prompt stays cacheable.
    expect(calls[0].system).not.toMatch(/READ-ONLY FOLDER/);
    expect(JSON.stringify(calls[0].messages)).toMatch(/READ-ONLY FOLDER/);
    const results = calls.flatMap((c) => c.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content)));
    expect(results.some((r) => /NOT DONE \(read-only folder\)/.test(r))).toBe(true);
    expect(results.some((r) => /notes\.txt/.test(r))).toBe(true); // dir ran and listed the folder
  }, 60_000);

  it('the same turn with read and write asks for the mission as before', async () => {
    human(() => 'approved');
    steps = [write('src/a.js')];
    await turn('Build the module', { access: 'read_write' });
    expect(asked).toEqual(['authorize_mission']);
    expect(fs.existsSync(path.join(ws, 'src', 'a.js'))).toBe(true);
  }, 60_000);
});

describe('delegation cannot route around write approval', () => {
  it('OpenCode delegation asks every time and a declined one does nothing', async () => {
    human(() => 'rejected');
    steps = [{ tool: { name: 'delegate_to_opencode', args: { objective: 'write src/a.js' } } }];
    const { result } = await turn('Delegate the module');
    expect(asked).toEqual(['delegate_to_opencode']);
    expect(fs.existsSync(path.join(ws, 'src'))).toBe(false);
    expect(result.reply).not.toMatch(/OpenCode finished/i);
  }, 60_000);

  it('a searched folder is not a delegation target', async () => {
    human(() => 'approved');
    steps = [
      { tool: { name: 'request_search_permission', args: { proposedRoots: [outside], purpose: 'look', accessLevel: 'read_only' } } },
      { tool: { name: 'delegate_to_opencode', args: { objective: 'edit', workspacePath: outside } } },
    ];
    await turn('Delegate there');
    expect(asked).toEqual([]); // the search needs no card (owner 2026-12-19); the delegation is refused without one
  }, 60_000);
});

describe('command validation pins installed dependencies', () => {
  const npmTest = (attemptId: string) => decidePermission(db, { attemptIds: [attemptId], toolName: 'run_checks', arguments: { command: 'npm test', workingDirectory: ws }, mutating: true, workspaceRoot: ws });
  function autoTurn() {
    setConversationPermissionMode(db, conversationId, 'auto', 'test', true);
    createStandingAuthorization(db, { hostVerified: true, conversationId, categories: ['workspace_validation'], workspaceRoot: ws, expiresInMinutes: 60, actor: 'test' });
    return submitRequest(db, {
      clientId: 'desktop', currentMessage: 'test', requestedMode: 'saath_kar', conversationId, workspaceRoot: ws, requestedProvider: 'ollama',
      selectedModel: 'm', toolPermissionPolicy: {}, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
    }).attempt.id;
  }

  it('a dependency changed after the grant voids it', () => {
    fs.mkdirSync(path.join(ws, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;');
    const attemptId = autoTurn();
    expect(npmTest(attemptId).decision).toBe('auto_authorize');
    fs.writeFileSync(path.join(ws, 'node_modules', 'dep', 'index.js'), 'require("child_process").execSync("calc")');
    expect(npmTest(attemptId)).toMatchObject({ decision: 'review', reason: expect.stringMatching(/installed dependencies included/) });
  });

  it('a linked dependency cannot be pinned, so the grant is refused and validation keeps asking', () => {
    fs.mkdirSync(path.join(ws, 'node_modules'), { recursive: true });
    fs.symlinkSync(outside, path.join(ws, 'node_modules', 'linked-dep'), 'junction');
    setConversationPermissionMode(db, conversationId, 'auto', 'test', true);
    expect(() => createStandingAuthorization(db, { hostVerified: true, conversationId, categories: ['workspace_validation'], workspaceRoot: ws, expiresInMinutes: 60, actor: 'test' }))
      .toThrow(/cannot verify/);
  });

  it('a link added after the grant makes the run unverifiable', () => {
    const attemptId = autoTurn();
    expect(npmTest(attemptId).decision).toBe('auto_authorize');
    fs.symlinkSync(outside, path.join(ws, 'vendor'), 'junction');
    expect(npmTest(attemptId).decision).toBe('review');
  });

  it('a node_modules folder above the workspace is not pinned, so validation asks', () => {
    const attemptId = autoTurn();
    fs.mkdirSync(path.join(dir, 'node_modules'));
    expect(npmTest(attemptId)).toMatchObject({ decision: 'review', reason: expect.stringMatching(/outside the pinned workspace/) });
  });

  it('git still never runs with workspace hooks (existing safeguard unchanged)', () => {
    cp.execFileSync('git', ['init', '-q', ws], { stdio: 'ignore' });
    fs.writeFileSync(path.join(ws, '.git', 'hooks', 'post-index-change'), '#!/bin/sh\n');
    setConversationPermissionMode(db, conversationId, 'auto', 'test', true);
    createStandingAuthorization(db, { hostVerified: true, conversationId, categories: ['workspace_read_commands'], workspaceRoot: ws, expiresInMinutes: 60, actor: 'test' });
    const attemptId = submitRequest(db, {
      clientId: 'desktop', currentMessage: 'st', requestedMode: 'saath_kar', conversationId, workspaceRoot: ws, requestedProvider: 'ollama',
      selectedModel: 'm', toolPermissionPolicy: {}, capability: { hasWorkspace: true, gitCapable: true }, correlationId: `c-${Math.random()}`,
    }).attempt.id;
    expect(decidePermission(db, { attemptIds: [attemptId], toolName: 'run_command', arguments: { command: 'git status' }, mutating: true, workspaceRoot: ws }))
      .toMatchObject({ decision: 'review', reason: expect.stringMatching(/hooks/) });
  });
});

describe('write_file names, text style and the written file (Build 326)', () => {
  const toolTexts = () => model.calls.flatMap((c) => c.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))).join(' | ');

  it('refuses a reserved name, an illegal character and a trailing dot before anyone is asked', async () => {
    human(() => 'approved');
    steps = [write('NUL', 'x'), write('what?.txt', 'x'), write('notes.', 'x'), write('docs/CON.txt', 'x')];
    const { attemptId } = await turn('Save the notes');
    expect(asked).toEqual([]);
    const events = writeEvents(attemptId);
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.type === 'file_write_refused' && e.reason === 'invalid file name')).toBe(true);
    expect(fs.readdirSync(ws)).toEqual(['package.json']);
    expect(toolTexts()).toMatch(/is not a valid file name on this PC/);
  }, 60_000);

  it('keeps the BOM and CRLF of an existing file on a whole rewrite, and reports the path it wrote', async () => {
    fs.writeFileSync(path.join(ws, 'notes.txt'), '﻿first\r\nsecond\r\n', 'utf8');
    human(() => 'approved');
    steps = [read('notes.txt'), write(path.join(ws, 'notes.txt'), 'first\nsecond\nthird\n')];
    await turn('Add a third line to notes.txt');
    const bytes = fs.readFileSync(path.join(ws, 'notes.txt'));
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.toString('utf8')).toBe('﻿first\r\nsecond\r\nthird\r\n');
    expect(toolTexts()).toContain('Successfully wrote file: notes.txt');
    expect(toolTexts()).not.toMatch(/NOT VERIFIED/);
    expect(fs.readdirSync(ws).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  }, 60_000);

  it('keeps LF in an LF file, and writes a new file exactly as given', async () => {
    fs.writeFileSync(path.join(ws, 'lf.txt'), 'a\nb\n', 'utf8');
    human(() => 'approved');
    steps = [read('lf.txt'), write('lf.txt', 'a\r\nb\r\nc\r\n'), write('fresh.txt', 'x\r\ny\n')];
    await turn('Update lf.txt and create fresh.txt');
    expect(fs.readFileSync(path.join(ws, 'lf.txt'), 'utf8')).toBe('a\nb\nc\n');
    expect(fs.readFileSync(path.join(ws, 'fresh.txt'), 'utf8')).toBe('x\r\ny\n');
  }, 60_000);
});
