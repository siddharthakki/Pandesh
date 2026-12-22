/**
 * A mission's one approval for file work in its folder, and its safe continuation after a restart: what the grant covers
 * (file tools inside the frozen folder, nothing that runs a program), when it stops covering anything, the single card at
 * mission start, the bounded automatic resume, and the re-check of finished steps' files when a mission runs again.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation } from '../domain/conversations';
import { createApproval, resolveApproval } from '../domain/approvals';
import { approvalDecidedByPerson } from '../domain/personDecision';
import { newId, nowIso } from '../domain/ids';
import {
  createMission, getMission, interruptRunningMissionsOnBoot, listMissions, missionsToResumeOnBoot, reopenMission, reportInterruptedMissions, requestMissionCancel, restoreAutoResume,
  updateMission, updateMissionStep, MISSION_FILE_GRANT_HOURS, MAX_AUTO_RESUMES,
} from '../domain/missions';
import { decidePermission, missionGrantFolder, MISSION_FILE_TOOLS, NEW_DOCUMENTS_LINE, newDocumentsIn } from '../domain/permissionModes';
import { askToRenewFiles } from '../domain/missionRenewal';
import { MissionRunner, resultsForStep } from '../runtime/missionRunner';
import { buildMissionTools } from '../runtime/missionTools';

let dir: string;
let db: CoreDatabase;
let n = 0;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-mfg-')));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => {
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

function lead(message = 'Write the files for the plan') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {},
    selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  });
  return { conversationId: conv.id, attemptId: r.attempt.id };
}

/** An approval a person decided in the app: resolved through the real resolver with a host-verified decision. */
function personApproval(attemptId: string, resolution: 'approved' | 'rejected' = 'approved'): string {
  const a = createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' });
  resolveApproval(db, a.id, {
    resolution, attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus,
    requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true,
  });
  return a.id;
}

/** An approval Core recorded as approved itself (as an automatic approval under an existing grant): nobody decided it. */
function coreApproval(attemptId: string): string {
  return createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'core:policy', initialResolution: 'approved', resolvedBy: 'core:policy' }).id;
}

function pendingApproval(attemptId: string): string {
  return createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' }).id;
}

const STEPS = [
  { agentId: 'operations', title: 'Write', brief: 'Write the notes into the folder please' },
  { agentId: 'reviewer', title: 'Check', brief: 'Check the notes in the folder with your own tools', kind: 'review' as const },
];

/** A running mission whose first step is running its child attempt, with (or without) a grant for its folder. */
function setup(opts: { name?: string; approval?: 'person' | 'core' | 'pending' | 'rejected' | 'none' } = {}) {
  const name = opts.name ?? 'work';
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  const realFolder = fs.realpathSync.native(folder);
  const parent = lead();
  const kind = opts.approval ?? 'person';
  const approvalId = kind === 'person' ? personApproval(parent.attemptId)
    : kind === 'core' ? coreApproval(parent.attemptId)
      : kind === 'pending' ? pendingApproval(parent.attemptId)
        : kind === 'rejected' ? personApproval(parent.attemptId, 'rejected') : null;
  const m = createMission(db, {
    conversationId: parent.conversationId, parentAttemptId: parent.attemptId, clientId: 'test-client', objective: 'Write the notes for the plan', workspaceRoot: realFolder,
    steps: STEPS, fileGrant: approvalId ? { approvalId, folder: realFolder } : null,
  });
  const child = lead('child task');
  updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child.attemptId, childConversationId: child.conversationId, startedAt: nowIso() });
  return { m, parent, child: child.attemptId, folder: realFolder, approvalId, stepId: m.steps[0].id };
}

function decide(attemptId: string, toolName: string, args: Record<string, unknown>, extra: { workspaceRoot?: string | null; nowMs?: number } = {}, folder?: string) {
  return decidePermission(db, { attemptIds: [attemptId], toolName, arguments: args, mutating: true, workspaceRoot: extra.workspaceRoot === undefined ? folder ?? null : extra.workspaceRoot, nowMs: extra.nowMs });
}

describe('what the mission file permission covers', () => {
  it('lets the file tools work inside the folder without asking, and names the approval it relies on', () => {
    const s = setup();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['write_file', { path: 'notes/a.txt', content: 'x' }],
      ['authorize_mission', { digest: 'sha256:x', attemptId: s.child, firstFile: 'a.txt' }],
      ['move_file', { from: 'a.txt', to: 'b.txt' }],
      ['copy_file', { from: 'a.txt', to: 'c.txt' }],
    ];
    for (const [tool, args] of calls) {
      const d = decide(s.child, tool, args, {}, s.folder);
      expect(d, tool).toMatchObject({ decision: 'auto_authorize', category: 'mission_files', authorizationId: s.approvalId });
    }
    for (const tool of calls.map((c) => c[0])) expect(MISSION_FILE_TOOLS.has(tool)).toBe(true);
  });

  it('covers a later try of the same item, and no other attempt', () => {
    const s = setup();
    const request = db.get<{ requestId: string }>('SELECT requestId FROM attempts WHERE id = ?', [s.child])!.requestId;
    const again = (id: string, requestId: string) => db.run("INSERT INTO attempts (id, requestId, predecessorAttemptId, kind, status, createdAt, updatedAt, revision) SELECT ?, ?, id, kind, 'running', createdAt, updatedAt, 1 FROM attempts WHERE id = ?", [id, requestId, s.child]);
    again('att_second_try', request);
    expect(decide('att_second_try', 'authorize_mission', { digest: 'sha256:x', firstFile: 'a.csv' }, {}, s.folder)).toMatchObject({ decision: 'auto_authorize', category: 'mission_files', authorizationId: s.approvalId });
    expect(decide('att_second_try', 'write_file', { path: path.join(dir, 'x.txt'), content: 'x' }, {}, s.folder).decision).toBe('review');
    expect(decide('att_second_try', 'run_command', { command: 'npm test' }, {}, s.folder).decision).not.toBe('auto_authorize');
    expect(decide(lead('another task').attemptId, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
    updateMissionStep(db, s.stepId, { status: 'succeeded' });
    expect(decide('att_second_try', 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });

  describe('new Office and PDF files (the owner\'s yes of 2026-12-23)', () => {
    /** The permission as it is given since then: the card said it. */
    const allowed = () => { const s = setup(); db.run('UPDATE approvals SET summary = ? WHERE id = ?', [JSON.stringify({ toolName: 'mission_start', ...newDocumentsIn(`... ${NEW_DOCUMENTS_LINE}`) }), s.approvalId]); return s; };
    const make = (s: ReturnType<typeof setup>, output: string, over: Record<string, unknown> = {}, tool = 'create_office_document') => decide(s.child, tool, { output, sheets: [], ...over }, {}, s.folder);

    it('are made without a card each, inside the folder', () => {
      const s = allowed();
      for (const f of ['a.xlsx', 'b.docx', 'reports/new/c.pptx', path.join(s.folder, 'd.xlsx')]) expect(make(s, f), f).toMatchObject({ decision: 'auto_authorize', category: 'mission_files', authorizationId: s.approvalId });
      expect(make(s, path.join(s.folder, 'e.pdf'), { source: path.join(s.folder, 'notes.md') }, 'export_document_pdf').decision).toBe('auto_authorize');
    });

    it('still ask when the file is there, is to be replaced, has macros, or another tool changes one', () => {
      const s = allowed(); fs.writeFileSync(path.join(s.folder, 'there.xlsx'), 'x');
      expect(make(s, 'there.xlsx').decision).toBe('review'); expect(make(s, 'THERE.XLSX').decision).toBe('review');
      expect(make(s, 'new.xlsx', { overwrite: true }).decision).toBe('review');
      for (const f of ['m.xlsm', 'm.docm', 'm.pptm', 'm.exe', 'm', '']) expect(make(s, f).decision, f).toBe('review');
      expect(make(s, 'x.pdf').decision).toBe('review'); expect(make(s, path.join(s.folder, 'x.xlsx'), {}, 'export_document_pdf').decision).toBe('review');
      for (const args of [{ source: 'there.xlsx', output: 'copy.xlsx' }, { source: 'there.xlsx', replace_source: true }, { app: 'word', output: 'w.docx' }]) expect(make(s, 'copy.xlsx', args, 'office_app_edit').decision).toBe('review');
    });

    it('still ask outside the folder, through a link, and for a source from elsewhere', () => {
      const s = allowed(); const other = path.join(dir, 'other'); fs.mkdirSync(other); fs.mkdirSync(path.join(s.folder, 'real'));
      fs.symlinkSync(other, path.join(s.folder, 'out'), 'junction'); fs.symlinkSync(path.join(s.folder, 'real'), path.join(s.folder, 'in'), 'junction'); fs.symlinkSync(path.join(dir, 'nowhere'), path.join(s.folder, 'dead.xlsx'), 'junction');
      for (const f of [path.join(other, 'a.xlsx'), '../a.xlsx', 'out/a.xlsx', 'in/a.xlsx', 'dead.xlsx', path.join(dir, 'work-evil', 'a.xlsx')]) expect(make(s, f).decision, f).toBe('review');
      expect(make(s, path.join(s.folder, 'e.pdf'), { source: path.join(other, 'private.md') }, 'export_document_pdf').decision).toBe('review');
    });

    it('still ask under a permission from before, one the person did not give, and in another chat', () => {
      const old = setup(); expect(make(old, 'a.xlsx').decision).toBe('review'); expect(decide(old.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, old.folder).decision).toBe('auto_authorize');
      const s = allowed(); expect(decide(lead('another task').attemptId, 'create_office_document', { output: 'a.xlsx' }, {}, s.folder).decision).toBe('review');
      updateMission(db, old.m.id, { status: 'cancelled' }); updateMission(db, s.m.id, { status: 'cancelled' });
      for (const approval of ['rejected', 'core', 'pending', 'none'] as const) { const x = setup({ name: approval, approval }); if (x.approvalId) db.run('UPDATE approvals SET summary = ? WHERE id = ?', [JSON.stringify({ newDocuments: true }), x.approvalId]); expect(make(x, 'a.xlsx').decision, approval).toBe('review'); updateMission(db, x.m.id, { status: 'cancelled' }); }
    });

    it.each(['completed', 'failed', 'cancelled', 'paused'] as const)('still ask when the mission is %s', (status) => {
      const s = allowed(); updateMission(db, s.m.id, { status }); expect(make(s, 'a.xlsx').decision).toBe('review');
    });

    it('another day of the permission holds them only when the first card did, and its card says so', () => {
      const card = (s: ReturnType<typeof setup>) => JSON.parse(db.get<{ s: string }>('SELECT summary AS s FROM approvals WHERE id = ?', [askToRenewFiles(db, getMission(db, s.m.id), 'One more day?')])!.s) as Record<string, unknown>;
      expect(card(allowed())).toMatchObject({ newDocuments: true, cardText: `One more day?\n${NEW_DOCUMENTS_LINE}` });
      const old = card(setup()); expect(old.newDocuments).toBeUndefined(); expect(old.cardText).toBe('One more day?');
    });
  });

  it('never covers a command, a check run, a validation or a page inspection', () => {
    const s = setup();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['run_command', { command: 'npm test' }],
      ['run_checks', { workingDirectory: s.folder, checks: ['test'] }],
      ['workspace_validation', { workspacePath: s.folder }],
      ['inspect_page', { url: 'http://localhost:3000' }],
    ];
    for (const [tool, args] of calls) {
      expect(decide(s.child, tool, args, {}, s.folder).decision, tool).not.toBe('auto_authorize');
    }
  });

  it('does not cover a path outside the folder, however it is spelled', () => {
    const s = setup();
    const other = path.join(dir, 'other');
    fs.mkdirSync(other);
    const sibling = path.join(dir, 'work-evil');
    fs.mkdirSync(sibling);
    const outside: Array<[string, Record<string, unknown>, string | null]> = [
      ['write_file', { path: path.join(other, 'x.txt'), content: 'x' }, s.folder],
      ['write_file', { path: '../outside.txt', content: 'x' }, s.folder],
      ['write_file', { path: path.join(sibling, 'x.txt'), content: 'x' }, s.folder],
      ['move_file', { from: 'a.txt', to: path.join(other, 'b.txt') }, s.folder],
      ['copy_file', { from: path.join(other, 'a.txt'), to: 'b.txt' }, s.folder],
      ['write_file', { path: 'a.txt', content: 'x' }, other],
    ];
    for (const [tool, args, root] of outside) {
      expect(decide(s.child, tool, args, { workspaceRoot: root }).decision, `${tool} ${JSON.stringify(args)} in ${root}`).toBe('review');
    }
    // the same calls kept inside the folder are covered
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, { workspaceRoot: s.folder }).decision).toBe('auto_authorize');
  });

  it('stores no grant for an approval no person decided, and a stored grant stops covering when the approval is no longer approved', () => {
    for (const kind of ['core', 'pending', 'rejected'] as const) {
      const s = setup({ name: `w-${kind}`, approval: kind });
      expect(s.m.fileGrantApprovalId, kind).toBeNull();
      expect(s.m.fileGrantFolder, kind).toBeNull();
      expect(s.m.fileGrantExpiresAt, kind).toBeNull();
      expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision, kind).toBe('review');
      updateMission(db, s.m.id, { status: 'cancelled' }); // keeps the running-mission limit free
    }
    const core = coreApproval(lead().attemptId);
    expect(approvalDecidedByPerson(db, core)).toBe(false);

    const s = setup({ name: 'w-flip' });
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('auto_authorize');
    db.run("UPDATE approvals SET status = 'expired' WHERE id = ?", [s.approvalId]);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });

  it('stores nothing for a folder that is not an absolute path', () => {
    const parent = lead();
    const m = createMission(db, {
      conversationId: parent.conversationId, parentAttemptId: parent.attemptId, clientId: 'c', objective: 'Write the notes for the plan', workspaceRoot: dir, steps: STEPS,
      fileGrant: { approvalId: personApproval(parent.attemptId), folder: 'relative\\folder' },
    });
    expect(m.fileGrantApprovalId).toBeNull();
  });

  it('expires 24 hours after the mission was created, to the millisecond', () => {
    const s = setup();
    expect(MISSION_FILE_GRANT_HOURS).toBe(24);
    const expires = Date.parse(s.m.fileGrantExpiresAt!);
    expect(Math.abs(expires - (Date.parse(s.m.createdAt) + 24 * 3_600_000))).toBeLessThan(5);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, { nowMs: expires - 1 }, s.folder).decision).toBe('auto_authorize');
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, { nowMs: expires }, s.folder).decision).toBe('review');
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, { nowMs: expires + 1 }, s.folder).decision).toBe('review');
  });

  it('stops covering anything once the mission has ended, whatever way it ended', () => {
    for (const status of ['completed', 'completed_with_issues', 'failed', 'cancelled'] as const) {
      const s = setup({ name: `end-${status}` });
      expect(s.m.fileGrantRevokedAt).toBeNull();
      updateMission(db, s.m.id, { status });
      const ended = getMission(db, s.m.id);
      expect(ended.fileGrantRevokedAt, status).not.toBeNull();
      expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision, status).toBe('review');
      // Revocation alone is enough: put the status back to running and the permission is still gone.
      db.run("UPDATE missions SET status = 'running' WHERE id = ?", [s.m.id]);
      expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision, `${status} then running`).toBe('review');
      db.run("UPDATE missions SET status = 'cancelled' WHERE id = ?", [s.m.id]); // frees the running slot
    }
  });

  it('withdraws the permission the moment a cancel is requested, while the mission still shows running', () => {
    const s = setup();
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('auto_authorize');
    const after = requestMissionCancel(db, s.m.id);
    expect(after.status).toBe('running');
    expect(after.cancelRequestedAt).not.toBeNull();
    expect(after.fileGrantRevokedAt).not.toBeNull();
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
    // the cancel request alone also blocks it
    db.run('UPDATE missions SET fileGrantRevokedAt = NULL WHERE id = ?', [s.m.id]);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });

  it('gives an interrupted mission nothing until it runs again, and then only to the new child', () => {
    const s = setup();
    interruptRunningMissionsOnBoot(db);
    expect(getMission(db, s.m.id).status).toBe('interrupted');
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
    reopenMission(db, s.m.id);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review'); // step is pending again
    const fresh = lead('new child');
    updateMissionStep(db, s.stepId, { status: 'running', childAttemptId: fresh.attemptId, childConversationId: fresh.conversationId, startedAt: nowIso() });
    expect(decide(fresh.attemptId, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder)).toMatchObject({ decision: 'auto_authorize', authorizationId: s.approvalId });
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });

  it('gives nothing to an attempt that is not a step child', () => {
    const s = setup();
    const args = { path: 'a.txt', content: 'x' };
    expect(decide(s.parent.attemptId, 'write_file', args, {}, s.folder).decision).toBe('review');
    expect(decide(lead('unrelated').attemptId, 'write_file', args, {}, s.folder).decision).toBe('review');
    expect(decidePermission(db, { attemptIds: [], toolName: 'write_file', arguments: args, mutating: true, workspaceRoot: s.folder }).decision).toBe('review');
  });

  it('gives nothing while the step is not running', () => {
    for (const status of ['pending', 'succeeded'] as const) {
      const s = setup({ name: `step-${status}` });
      updateMissionStep(db, s.stepId, { status });
      expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision, status).toBe('review');
      updateMission(db, s.m.id, { status: 'cancelled' });
    }
  });

  it('gives nothing when the folder was removed, or when the stored folder is a junction spelling of the real one', () => {
    const s = setup();
    const link = path.join(dir, 'link-to-work');
    fs.symlinkSync(s.folder, link, 'junction');
    expect(missionGrantFolder(link)!.toLowerCase()).toBe(s.folder.toLowerCase());
    expect(missionGrantFolder(path.join(dir, 'no-such-folder'))).toBeNull();
    db.run('UPDATE missions SET fileGrantFolder = ? WHERE id = ?', [link, s.m.id]);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, { workspaceRoot: link }).decision).toBe('review');
    db.run('UPDATE missions SET fileGrantFolder = ? WHERE id = ?', [s.folder, s.m.id]);
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('auto_authorize');
    fs.rmSync(link, { recursive: true, force: true }); // removes the junction, not the folder
    expect(fs.existsSync(s.folder)).toBe(true);
    fs.rmSync(s.folder, { recursive: true, force: true });
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });

  it('keeps asking when the call itself says it must always ask', () => {
    const s = setup();
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x', alwaysAsk: true }, {}, s.folder).decision).toBe('review');
  });

  it('behaves as before for a mission without a grant', () => {
    const s = setup({ approval: 'none' });
    expect(s.m.fileGrantApprovalId).toBeNull();
    expect(decide(s.child, 'write_file', { path: 'a.txt', content: 'x' }, {}, s.folder).decision).toBe('review');
  });
});

describe('the one card at mission start', () => {
  const tools = (over: Partial<Parameters<typeof buildMissionTools>[0]> = {}) => {
    const l = lead('Make the notes');
    const started: string[] = [];
    const asks: Array<{ card: string; folder: string }> = [];
    const internet: string[] = [];
    const missionsRoot = path.join(dir, 'missions');
    const [start] = buildMissionTools({
      db, attemptId: l.attemptId, conversationId: l.conversationId, clientId: 'test-client', workspaceRoot: null, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
      runner: { start: (id) => started.push(id), cancel: () => undefined },
      checkStep: () => null,
      askInternet: async (card) => { internet.push(card); return { ok: true, approvalId: personApproval(l.attemptId) }; },
      askFiles: async (card, folder) => { asks.push({ card, folder }); return { ok: true, approvalId: personApproval(l.attemptId) }; },
      record: () => undefined, missionsRoot,
      ...over,
    });
    return { start, started, asks, internet, missionsRoot, lead: l };
  };
  const offline = { objective: 'Write the meeting notes into files', steps: [{ agent: 'operations', title: 'Write notes', brief: 'Write the meeting notes into the mission folder as files.' }] };

  it('asks once for file work when no step goes online, naming the real folder, the limit and what is still asked', async () => {
    const t = tools();
    const out = await t.start.execute('t1', offline);
    expect(out.isError).toBeFalsy();
    expect(t.asks).toHaveLength(1);
    expect(t.internet).toHaveLength(0);
    const m = getMission(db, t.started[0]);
    const real = fs.realpathSync.native(m.workspaceRoot!);
    expect(t.asks[0].folder).toBe(real);
    expect(t.asks[0].card).toContain(real);
    expect(t.asks[0].card).toContain('24 hours');
    expect(t.asks[0].card).toContain('They may also create new Office and PDF files there; changing or replacing one that exists still asks.');
    expect(t.asks[0].card).toContain('running commands');
    expect(m.fileGrantApprovalId).toMatch(/^appr_/);
    expect(approvalDecidedByPerson(db, m.fileGrantApprovalId!)).toBe(true);
    expect(m.fileGrantFolder).toBe(real);
    const ahead = Date.parse(m.fileGrantExpiresAt!) - Date.now();
    expect(ahead).toBeGreaterThan(24 * 3_600_000 - 60_000);
    expect(ahead).toBeLessThanOrEqual(24 * 3_600_000);
  });

  it('asks one single card, through the internet question, when a step goes online, and uses its answer for both', async () => {
    const t = tools();
    const out = await t.start.execute('t1', { objective: 'Research subsidies and write the notes', steps: [
      { agent: 'research', title: 'Research', brief: 'Find the current federal heat pump subsidy rules and cite them.' },
      { agent: 'operations', title: 'Write notes', brief: 'Write the findings into the mission folder as files.' },
    ] });
    expect(out.isError).toBeFalsy();
    expect(t.internet).toHaveLength(1);
    expect(t.asks).toHaveLength(0);
    expect(t.internet[0]).toMatch(/may use the internet/);
    expect(t.internet[0]).toContain('without asking for each one');
    expect(t.internet[0]).toContain('24 hours');
    const m = getMission(db, t.started[0]);
    expect(m.egressApprovalId).toBeTruthy();
    expect(m.fileGrantApprovalId).toBe(m.egressApprovalId);
    expect(m.fileGrantFolder).toBe(fs.realpathSync.native(m.workspaceRoot!));
  });

  it('starts nothing and removes the mission folder it made when the answer is no', async () => {
    const t = tools({ askFiles: async () => ({ ok: false, text: 'NOT DONE: the user declined.' }) });
    const out = await t.start.execute('t1', offline);
    expect(out.isError).toBe(true);
    expect(t.started).toHaveLength(0);
    expect(listMissions(db)).toHaveLength(0);
    expect(fs.existsSync(t.missionsRoot) ? fs.readdirSync(t.missionsRoot) : []).toEqual([]);
  });

  it('asks nothing when a file permission would add nothing', async () => {
    const t = tools({ fileGrantUseful: () => false });
    const out = await t.start.execute('t1', offline);
    expect(out.isError).toBeFalsy();
    expect(t.asks).toHaveLength(0);
    expect(t.internet).toHaveLength(0);
    const m = getMission(db, t.started[0]);
    expect(m.fileGrantApprovalId).toBeNull();
    expect(m.fileGrantFolder).toBeNull();
  });

  it('starts without a grant when the answer carries no approval a person gave', async () => {
    const t = tools({ askFiles: async () => ({ ok: true, approvalId: 'appr_x' }) });
    const out = await t.start.execute('t1', offline);
    expect(out.isError).toBeFalsy();
    expect(t.started).toHaveLength(1);
    const m = getMission(db, t.started[0]);
    expect(m.fileGrantApprovalId).toBeNull();
    expect(m.fileGrantFolder).toBeNull();
    expect(m.fileGrantExpiresAt).toBeNull();
  });
});

describe('continuing after a restart', () => {
  /** An interrupted mission with a live grant (its first step was running when Pandesh stopped). */
  const interrupted = (name: string, approval: 'person' | 'none' = 'person') => {
    const s = setup({ name, approval });
    interruptRunningMissionsOnBoot(db);
    expect(getMission(db, s.m.id).status).toBe('interrupted');
    return s;
  };

  it('continues a granted mission once on its own, and never a second time', () => {
    expect(MAX_AUTO_RESUMES).toBe(1);
    const s = interrupted('r1');
    expect(missionsToResumeOnBoot(db)).toEqual([s.m.id]);
    const again = reopenMission(db, s.m.id, { automatic: true });
    expect(again.status).toBe('running');
    expect(again.autoResumes).toBe(1);
    interruptRunningMissionsOnBoot(db);
    expect(missionsToResumeOnBoot(db)).toEqual([]);
    expect(() => reopenMission(db, s.m.id, { automatic: true })).toThrow(/not continued automatically/);
    // a person continuing it is still allowed
    expect(reopenMission(db, s.m.id).status).toBe('running');
  });

  it('a finished step earns the next automatic continuation; without one it stays at one', () => {
    const s = interrupted('r2');
    reopenMission(db, s.m.id, { automatic: true });
    restoreAutoResume(db, s.m.id); // what the runner does when a step has finished
    interruptRunningMissionsOnBoot(db);
    expect(missionsToResumeOnBoot(db)).toEqual([s.m.id]);
  });

  it('a mission that is not continued is told once: a notification and a message in its chat, across hundreds of starts', () => {
    const s = interrupted('r3', 'none');
    expect(missionsToResumeOnBoot(db)).toEqual([]);
    expect(reportInterruptedMissions(db)).toEqual([s.m.id]);
    const count = () => [db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notification_outbox')!.n, db.get<{ n: number }>('SELECT COUNT(*) AS n FROM conversation_messages')!.n, db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n];
    const before = count();
    const note = db.get<{ body: string }>('SELECT body FROM notification_outbox')!.body;
    expect(note).toMatch(/steps are finished and kept.*does not have your permission.*Press Continue/);
    for (let i = 0; i < 300; i += 1) { interruptRunningMissionsOnBoot(db); expect(reportInterruptedMissions(db)).toEqual([]); }
    expect(count()).toEqual(before);
    expect(reportInterruptedMissions(db, new Date(Date.now() + 48 * 3_600_000))).toEqual([]); // old interruptions are history
  });

  it('does not list a mission that has no live, person-given permission', () => {
    const cases: Array<[string, (s: ReturnType<typeof interrupted>) => number | void]> = [
      ['revoked', (s) => { db.run('UPDATE missions SET fileGrantRevokedAt = ? WHERE id = ?', [nowIso(), s.m.id]); }],
      ['cancel requested', (s) => { db.run('UPDATE missions SET cancelRequestedAt = ? WHERE id = ?', [nowIso(), s.m.id]); }],
      ['cancelled by a person', (s) => { requestMissionCancel(db, s.m.id); }],
      ['failed', (s) => { updateMission(db, s.m.id, { status: 'failed' }); }],
      ['cancelled', (s) => { updateMission(db, s.m.id, { status: 'cancelled' }); }],
      ['approval not decided by a person', (s) => { db.run('UPDATE missions SET fileGrantApprovalId = ? WHERE id = ?', [coreApproval(s.parent.attemptId), s.m.id]); }],
      ['approval no longer approved', (s) => { db.run("UPDATE approvals SET status = 'expired' WHERE id = ?", [s.approvalId]); }],
      ['already continued once', (s) => { db.run('UPDATE missions SET autoResumes = 1 WHERE id = ?', [s.m.id]); }],
    ];
    for (const [label, spoil] of cases) {
      const s = interrupted(`c-${label.replace(/\W+/g, '-')}`);
      expect(missionsToResumeOnBoot(db), `${label} (before)`).toEqual([s.m.id]);
      spoil(s);
      expect(missionsToResumeOnBoot(db), label).toEqual([]);
      db.run("UPDATE missions SET status = 'cancelled' WHERE id = ?", [s.m.id]); // keep the slots free for the next case
    }
    const none = interrupted('c-nogrant', 'none');
    expect(missionsToResumeOnBoot(db)).toEqual([]);
    expect(none.m.fileGrantApprovalId).toBeNull();
  });

  it('does not list an expired permission, and lists it one millisecond before', () => {
    const s = interrupted('c-expiry');
    const expires = Date.parse(getMission(db, s.m.id).fileGrantExpiresAt!);
    expect(missionsToResumeOnBoot(db, expires - 1)).toEqual([s.m.id]);
    expect(missionsToResumeOnBoot(db, expires)).toEqual([]);
    expect(missionsToResumeOnBoot(db, expires + 1)).toEqual([]);
  });

  it('refuses an automatic continuation of a failed or cancelled mission', () => {
    for (const status of ['failed', 'cancelled'] as const) {
      const s = setup({ name: `a-${status}` });
      updateMission(db, s.m.id, { status });
      expect(() => reopenMission(db, s.m.id, { automatic: true }), status).toThrow(/not continued automatically/);
      expect(getMission(db, s.m.id).status).toBe(status);
      expect(getMission(db, s.m.id).autoResumes).toBe(0);
    }
  });

  it('writes nothing when the boot check runs again and again with nothing to do', () => {
    const s = interrupted('c3');
    const snapshot = () => JSON.stringify({ missions: db.all('SELECT * FROM missions ORDER BY id'), steps: db.all('SELECT * FROM mission_steps ORDER BY id') });
    const events = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    const before = snapshot();
    const eventsBefore = events();
    for (let i = 0; i < 300; i += 1) {
      expect(interruptRunningMissionsOnBoot(db)).toEqual([]);
      expect(missionsToResumeOnBoot(db)).toEqual([s.m.id]);
    }
    expect(snapshot()).toBe(before);
    expect(events()).toBe(eventsBefore);
  });

  it('looks at the files finished steps left again when the mission runs, and tells the next step which are gone', async () => {
    const file = path.join(dir, 'report.txt');
    fs.writeFileSync(file, 'findings');
    const parent = lead();
    const m = createMission(db, {
      conversationId: parent.conversationId, parentAttemptId: parent.attemptId, clientId: 'test-client', objective: 'Write the report and check it', workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
      steps: [{ agentId: 'operations', title: 'Write', brief: 'Carry out step 1 of the plan.' }, { agentId: 'reviewer', title: 'Check', brief: 'Check the report of the earlier step with your own tools.', kind: 'review' }],
    });
    let reviewerFails = true;
    const facts = new Map<string, { text: string; privateTexts: string[] }>();
    const executor = {
      async execute(attemptId: string) {
        const row = db.get<{ conversationId: string; agentId: string }>('SELECT q.conversationId AS conversationId, r.agentId AS agentId FROM attempts a JOIN requests q ON q.id = a.requestId JOIN agent_runs r ON r.requestId = q.id WHERE a.id = ?', [attemptId])!;
        const failing = row.agentId === 'reviewer' && reviewerFails;
        db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), attemptId, 'read_file', '{}', 'succeeded', nowIso(), nowIso(), '{}']);
        if (!failing) appendMessage(db, row.conversationId, { role: 'assistant', content: row.agentId === 'reviewer' ? 'Verdict: ready. Nothing blocking.' : `Wrote ${file} with the findings.`, actor: 'test' });
        db.run('UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?', [failing ? 'failed' : 'completed', failing ? 'stopped' : null, attemptId]);
      },
      cancel() { /* nothing runs long enough to cancel */ },
    };
    const r = new MissionRunner({
      db, executor, pollMs: 5, setHandoffFacts: (id, f) => { if (f) facts.set(id, f); },
      knownToolNames: () => ['run_system_diagnostics', 'read_file', 'media_inspect', 'web_research', 'find_skill'],
    });
    const settle = async () => {
      for (let i = 0; i < 600 && (r.isRunning(m.id) || getMission(db, m.id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
      return getMission(db, m.id);
    };
    r.start(m.id);
    const first = await settle();
    expect(first.status).toBe('failed');
    expect(first.steps[0].artifacts).toEqual([expect.objectContaining({ path: path.normalize(file), exists: true })]);

    fs.rmSync(file);
    reviewerFails = false;
    reopenMission(db, m.id);
    r.start(m.id);
    const done = await settle();
    expect(done.steps[0].artifacts).toEqual([expect.objectContaining({ path: path.normalize(file), exists: false })]);
    const seen = facts.get(done.steps[1].childAttemptId!)!;
    expect(seen.text).toContain('NOT on disk any more');
    expect(seen.text).toContain(path.normalize(file));
    // and the same text straight from the function
    const direct = resultsForStep(db, done, done.steps[1]).text;
    expect(direct).toContain('NOT on disk any more');
    expect(direct).toContain(path.normalize(file));
  });
});
