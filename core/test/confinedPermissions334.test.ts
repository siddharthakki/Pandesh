/**
 * Build 334: what the confined command runner changes in the permission rules. With the runner ready (a fact frozen at turn
 * start) an Auto folder and a mission folder cover the commands the wording rules used to escalate (deletes, moves, writes
 * outside, an unclear command), because Windows refuses what leaves the folder. Everything that reaches beyond the folder or
 * discards work keeps asking. With the runner not ready every rule is exactly what it was.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { createApproval, resolveApproval } from '../domain/approvals';
import { createMission, updateMissionStep } from '../domain/missions';
import { buildMissionTools } from '../runtime/missionTools';
import { runChecksAlwaysAsks } from '../runtime/piAgentEngine';
import { nowIso } from '../domain/ids';
import {
  commandDiscardsGitChanges, confinedRunnerFact, decidePermission, folderAutoEscalation, frozenPermissionFor, setConfinedRunnerProbe,
  setConversationPermissionMode, setFolderAuto,
} from '../domain/permissionModes';

let dir: string;
let ws: string;
let db: CoreDatabase;
let n = 0;
let ready = true;
const fakeHome = () => path.join(dir, 'users', 'home');

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-confined-perm-')));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  ws = path.join(dir, 'work');
  fs.mkdirSync(ws);
  fs.mkdirSync(fakeHome(), { recursive: true });
  ready = true;
  setConfinedRunnerProbe(() => ready);
});
afterEach(() => {
  setConfinedRunnerProbe(() => false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function turn(conversationId: string, policy: Record<string, unknown> = { profile: 'p' }): string {
  return submitRequest(db, {
    clientId: 'desktop', currentMessage: `do it ${++n}`, requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
    requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: policy, capability: { hasWorkspace: true, gitCapable: false },
    correlationId: `c-${Math.random()}`,
  }).attempt.id;
}
function autoFolderTurn(policy?: Record<string, unknown>) {
  const conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: fakeHome() });
  return { conversationId, attemptId: turn(conversationId, policy) };
}
const decide = (attemptId: string, toolName: string, args: Record<string, unknown>, workspaceRoot: string | null = ws, extra: { confinedRunner?: boolean } = {}) =>
  decidePermission(db, { attemptIds: [attemptId], toolName, arguments: args, mutating: true, workspaceRoot, ...extra });

const FREED = [
  'del report.txt',
  'rd /s /q build',
  'rm -rf build',
  'powershell -NoProfile -Command "Remove-Item build -Recurse"',
  'move a.txt b.txt',
  'robocopy src dst /mir',
  'echo hi > C:\\elsewhere\\out.txt',
  'copy a.txt C:\\elsewhere\\a.txt',
  'cmd /c %X%',
];
const STILL_ASKS = [
  'git push origin main',
  'git fetch',
  'git pull',
  'git clone https://example.com/x.git',
  'npm install -g left-pad',
  'pip install requests',
  'curl https://example.com',
  'wget https://example.com',
  'iwr https://example.com',
  'ssh host ls',
  'reg add HKCU\\Software\\X',
  'schtasks /create /tn x',
  'sc create x',
  'format d:',
  'git reset --hard',
  'git clean -fd',
  'git restore .',
  'git checkout .',
  'git checkout -- a.txt',
  'winget install Git.Git',
];

describe('Auto folder with the confined runner ready', () => {
  it('freezes the fact at turn start, and only ever as true', () => {
    const t = autoFolderTurn();
    expect(frozenPermissionFor(db, [t.attemptId]).confinedRunner).toBe(true);
    ready = false;
    const later = turn(t.conversationId);
    expect(frozenPermissionFor(db, [later]).confinedRunner).toBeUndefined();
    expect(frozenPermissionFor(db, [t.attemptId]).confinedRunner).toBe(true); // a running turn keeps what it started with
  });

  it('covers the freed classes, for run_command and run_checks, and names the folder the command must be held in', () => {
    const t = autoFolderTurn();
    for (const command of FREED) {
      const a = decide(t.attemptId, 'run_command', { command });
      expect(a, command).toMatchObject({ decision: 'auto_authorize', category: 'folder_auto', confinedFolder: ws });
      const b = decide(t.attemptId, 'run_checks', { command, workingDirectory: ws });
      expect(b, command).toMatchObject({ decision: 'auto_authorize', confinedFolder: ws });
    }
  });

  it('marks even an ordinary command as relying on the runner, so it is never run in a plain shell', () => {
    const t = autoFolderTurn();
    expect(decide(t.attemptId, 'run_command', { command: 'python make_report.py' })).toMatchObject({ decision: 'auto_authorize', confinedFolder: ws });
    expect(decide(t.attemptId, 'run_checks', { command: 'npm test', workingDirectory: ws })).toMatchObject({ confinedFolder: ws });
    // A file tool has nothing to confine.
    expect(decide(t.attemptId, 'write_file', { path: 'a.txt', content: 'x' }).confinedFolder).toBeUndefined();
  });

  it('keeps asking for installs, network, system commands and anything that throws work away', () => {
    const t = autoFolderTurn();
    for (const command of STILL_ASKS) {
      expect(decide(t.attemptId, 'run_command', { command }).decision, command).toBe('review');
      expect(decide(t.attemptId, 'run_checks', { command, workingDirectory: ws }).decision, command).toBe('review');
    }
  });

  it('keeps asking for always-ask calls, a relative working directory, and a command outside the folder', () => {
    const t = autoFolderTurn();
    expect(decide(t.attemptId, 'run_checks', { command: 'del a.txt', workingDirectory: ws, alwaysAsk: true }).decision).toBe('review');
    expect(decide(t.attemptId, 'run_checks', { command: 'dir', workingDirectory: 'sub' }, null).decision).toBe('review');
    expect(decide(t.attemptId, 'run_command', { command: 'dir' }, dir).decision).toBe('review');
    expect(decide(t.attemptId, 'run_checks', { command: 'dir', workingDirectory: dir }, ws).decision).toBe('review');
    expect(decide(t.attemptId, 'run_command', { command: 'dir', cwd: '..' }).decision).toBe('review');
  });

  it('keeps asking for a file tool that names a path outside the folder', () => {
    const t = autoFolderTurn();
    expect(decide(t.attemptId, 'move_file', { arguments: { from: path.join(ws, 'a.txt'), to: path.join(dir, 'escape.txt') } }).decision).toBe('review');
    expect(decide(t.attemptId, 'write_file', { path: '../escape.txt', content: 'x' }).decision).toBe('review');
  });

  it('does nothing in Plan Only and in a read-only folder', () => {
    const t = autoFolderTurn();
    setConversationPermissionMode(db, t.conversationId, 'plan', 'desktop');
    const plan = turn(t.conversationId);
    expect(decide(plan, 'run_command', { command: 'del a.txt' }).decision).toBe('deny');
    const c2 = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    const ro = turn(c2, { profile: 'p', workspaceAccess: 'read' });
    expect(decide(ro, 'run_command', { command: 'del a.txt' }).decision).toBe('deny');
  });

  it('decides as if the runner did not exist when the caller says it could not confine this command', () => {
    const t = autoFolderTurn();
    expect(decide(t.attemptId, 'run_command', { command: 'del a.txt' }, ws, { confinedRunner: false }).decision).toBe('review');
    const ordinary = decide(t.attemptId, 'run_command', { command: 'python x.py' }, ws, { confinedRunner: false });
    expect(ordinary.decision).toBe('auto_authorize'); // as today, by wording
    expect(ordinary.confinedFolder).toBeUndefined();
  });
});

describe('Auto folder without the confined runner: exactly today', () => {
  it('asks for every freed class and marks nothing as confined', () => {
    ready = false;
    const t = autoFolderTurn();
    expect(frozenPermissionFor(db, [t.attemptId]).confinedRunner).toBeUndefined();
    for (const command of FREED) expect(decide(t.attemptId, 'run_command', { command }).decision, command).toBe('review');
    expect(decide(t.attemptId, 'run_command', { command: 'npm test' })).toMatchObject({ decision: 'auto_authorize', category: 'folder_auto' });
    expect(decide(t.attemptId, 'run_command', { command: 'npm test' }).confinedFolder).toBeUndefined();
  });

  it('folderAutoEscalation and the git check behave as before by default', () => {
    expect(folderAutoEscalation({ command: 'del a.txt' }, ws)).toMatch(/deletes/);
    expect(folderAutoEscalation({ command: 'del a.txt' }, ws, true)).toBeNull();
    expect(folderAutoEscalation({ command: 'git restore .' }, ws, true)).toMatch(/git restore/);
    expect(commandDiscardsGitChanges('echo a ; git checkout -- x')).toMatch(/discards/);
    expect(commandDiscardsGitChanges('git status')).toBeNull();
  });

  it('the probe is only ever a cached fact and never throws into a decision', () => {
    setConfinedRunnerProbe(() => { throw new Error('probe broke'); });
    expect(confinedRunnerFact()).toBe(false);
  });
});

// ------------------------------------------------------------------ missions

function lead(): { conversationId: string; attemptId: string } {
  const conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: 'Write the files for the plan', requestedMode: 'baat_kar', conversationId, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {},
    selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  });
  return { conversationId, attemptId: r.attempt.id };
}
function personApproval(attemptId: string): string {
  const a = createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' });
  resolveApproval(db, a.id, {
    resolution: 'approved', attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus,
    requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true,
  });
  return a.id;
}
function missionSetup() {
  const folder = path.join(dir, 'mission-work');
  fs.mkdirSync(folder, { recursive: true });
  const real = fs.realpathSync.native(folder);
  const parent = lead();
  const approvalId = personApproval(parent.attemptId);
  const m = createMission(db, {
    conversationId: parent.conversationId, parentAttemptId: parent.attemptId, clientId: 'test-client', objective: 'Write the notes for the plan', workspaceRoot: real,
    steps: [{ agentId: 'operations', title: 'Write', brief: 'Write the notes into the folder please' }, { agentId: 'reviewer', title: 'Check', brief: 'Check the notes in the folder with your own tools', kind: 'review' }],
    fileGrant: { approvalId, folder: real },
  });
  const child = lead();
  updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child.attemptId, childConversationId: child.conversationId, startedAt: nowIso() });
  return { folder: real, child: child.attemptId, approvalId };
}

describe('a mission folder with the confined runner ready', () => {
  it('covers commands that run in the granted folder, held there by the runner', () => {
    const s = missionSetup();
    for (const command of ['npm test', 'del old.txt', 'rd /s /q build', 'move a.txt b.txt', 'cmd /c %X%']) {
      expect(decide(s.child, 'run_command', { command }, s.folder), command).toMatchObject({ decision: 'auto_authorize', category: 'mission_files', authorizationId: s.approvalId, confinedFolder: s.folder });
      expect(decide(s.child, 'run_checks', { command, workingDirectory: s.folder }, s.folder), command).toMatchObject({ decision: 'auto_authorize', confinedFolder: s.folder });
    }
  });

  it('keeps asking for the same classes as an Auto folder, outside the folder, and for always-ask calls', () => {
    const s = missionSetup();
    for (const command of STILL_ASKS) expect(decide(s.child, 'run_command', { command }, s.folder).decision, command).toBe('review');
    expect(decide(s.child, 'run_command', { command: 'dir' }, dir).decision).toBe('review');
    expect(decide(s.child, 'run_checks', { command: 'dir', workingDirectory: dir }, s.folder).decision).toBe('review');
    expect(decide(s.child, 'run_checks', { command: 'dir', workingDirectory: 'sub' }, null).decision).toBe('review');
    expect(decide(s.child, 'run_checks', { command: 'del a', workingDirectory: s.folder, alwaysAsk: true }, s.folder).decision).toBe('review');
    expect(decide(s.child, 'run_command', { command: 'dir' }, s.folder, { confinedRunner: false }).decision).toBe('review');
  });

  it('still covers no command, check run, validation or page inspection when the runner is not ready', () => {
    ready = false;
    const s = missionSetup();
    for (const [tool, args] of [['run_command', { command: 'npm test' }], ['run_checks', { command: 'npm test', workingDirectory: s.folder }], ['workspace_validation', { workspacePath: s.folder }], ['inspect_page', { url: 'http://localhost:3000' }]] as Array<[string, Record<string, unknown>]>) {
      expect(decide(s.child, tool, args, s.folder).decision, tool).not.toBe('auto_authorize');
    }
  });

  it('does not extend to other tools: workspace_validation and inspect_page still ask', () => {
    const s = missionSetup();
    expect(decide(s.child, 'workspace_validation', { workspacePath: s.folder }, s.folder).decision).not.toBe('auto_authorize');
    expect(decide(s.child, 'inspect_page', { url: 'http://localhost:3000' }, s.folder).decision).not.toBe('auto_authorize');
  });
});

describe('the mission start card says what the runner changes', () => {
  const card = async (): Promise<string> => {
    const l = lead();
    const asks: string[] = [];
    const [start] = buildMissionTools({
      db, attemptId: l.attemptId, conversationId: l.conversationId, clientId: 'test-client', workspaceRoot: null, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
      runner: { start: () => undefined, cancel: () => undefined },
      checkStep: () => null,
      askInternet: async () => ({ ok: true, approvalId: personApproval(l.attemptId) }),
      askFiles: async (text) => { asks.push(text); return { ok: true, approvalId: personApproval(l.attemptId) }; },
      record: () => undefined, missionsRoot: path.join(dir, 'missions'),
    });
    await start.execute('t1', { objective: 'Write the meeting notes into files', steps: [{ agent: 'operations', title: 'Write notes', brief: 'Write the meeting notes into the mission folder as files.' }] });
    return asks[0];
  };

  it('with the runner: commands in the folder run without asking, held inside it by Windows', async () => {
    const text = await card();
    expect(text).toMatch(/run commands there, without asking/);
    expect(text).toMatch(/held inside that folder by Windows/);
    expect(text).toMatch(/installs and network commands/);
  });

  it('without the runner: today\'s wording', async () => {
    ready = false;
    const text = await card();
    expect(text).toContain('running commands and installs');
    expect(text).not.toMatch(/held inside that folder/);
  });
});

describe('a delete in chat run_checks, as run_checks itself builds the call', () => {
  // The same arguments run_checks puts on the card: alwaysAsk only when runChecksAlwaysAsks says so for this turn's frozen runner fact.
  const decideChat = (attemptId: string, command: string) => {
    const confined = frozenPermissionFor(db, [attemptId]).confinedRunner === true;
    return decide(attemptId, 'run_checks', { command, workingDirectory: ws, ...(runChecksAlwaysAsks(command, confined) ? { alwaysAsk: true } : {}) });
  };

  it('with the runner and an Auto folder, a plain delete is approved and named as confined', () => {
    const t = autoFolderTurn();
    for (const command of ['del x.txt', 'erase x.txt', 'rm x.txt', 'rd /s /q build', 'rmdir build', 'powershell -NoProfile -Command "Remove-Item x.txt"']) {
      expect(decideChat(t.attemptId, command), command).toMatchObject({ decision: 'auto_authorize', confinedFolder: ws });
    }
  });

  it('without the runner the same delete asks', () => {
    ready = false;
    const t = autoFolderTurn();
    expect(frozenPermissionFor(db, [t.attemptId]).confinedRunner).toBeUndefined();
    expect(runChecksAlwaysAsks('del x.txt', false)).toBe(true);
    expect(decideChat(t.attemptId, 'del x.txt').decision).toBe('review');
  });

  it('with the runner, every other destructive class still asks', () => {
    const t = autoFolderTurn();
    for (const command of ['format d:', 'git reset --hard', 'git clean -fd', 'git push origin main', 'shutdown /s', 'taskkill /f /im x.exe', 'rimraf build', 'del x.txt & git push', 'Clear-Content notes.txt']) {
      expect(runChecksAlwaysAsks(command, true), command).toBe(true);
      expect(decideChat(t.attemptId, command).decision, command).toBe('review');
    }
    expect(runChecksAlwaysAsks('dir', true)).toBe(false);
  });
});
