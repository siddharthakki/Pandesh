import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { setSkillLearningMode } from '../domain/skillLearningMode';
import { acceptPromotion, learnFromAttempt, learnLastVerified, settleSkillUses } from '../runtime/skillLearning';
import { recoveryOf } from '../runtime/recoveryLessons';
import { saveTurnReceipt, type TurnReceipt, provenByCheck } from '../runtime/turnReceipt';
import { demoteLearned, listLearned, promoteLearned, readWorkflowFile } from '../platform/skills/skillWorkflow';
import { NEXT_TURN_TTL_MS, exportSkill, inspectSkill, lastUsedSkill, listCatalog, listRecycled, recycleSkill, restoreSkill, setEnabled, setNextTurnSkill, takeNextTurnSkill } from '../platform/skills/skillAdmin';
import { recordSkillUses } from '../platform/skills/skillLedger';
import { resetSkillCache } from '../platform/skills/skillService';
import { selectSkillsForTurn } from '../platform/skills/skillSelection';

let dir: string;
let ws: string;
let db: CoreDatabase;
let n = 0;

function receipt(attemptId: string, conversationId: string | null, state: TurnReceipt['state'] = 'VERIFIED', checks: TurnReceipt['dimensions']['correctness']['checks'] = []): TurnReceipt {
  return {
    schemaVersion: 1, attemptId, requestId: null, conversationId, state, judgedState: 'verified', cause: 'ok', reason: state === 'VERIFIED' ? 'ok' : 'it was not confirmed', judgedAt: new Date().toISOString(),
    dimensions: { completion: { result: 'met', reason: 'ok' }, correctness: { result: 'confirmed', checks }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
    evidence: { objective: '', toolCalls: [], filesRead: [], filesCreated: ['C:\\ws\\notes.txt', 'C:\\ws\\backup\\notes.txt'], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [], model: 'fake-model', provider: 'local' },
  };
}

type Row = [tool: string, status?: string, effect?: string, args?: Record<string, unknown>];
function turn(message: string, rows: Row[], conversationId?: string): { attemptId: string; requestId: string; conversationId: string } {
  const conv = conversationId ? { id: conversationId } : createConversation(db, { mode: 'baat_kar', actor: 'user', title: 't' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `sa_${n++}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  db.run('PRAGMA foreign_keys = OFF');
  const now = new Date().toISOString();
  for (const [tool, status = 'succeeded', effect = 'created', args = {}] of rows) {
    db.run('INSERT INTO tool_execution_journal (invocationId, conversationId, requestId, attemptId, agentId, toolName, status, effect, argsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)', [`inv_${n++}`, conv.id, req.id, att.id, tool, status, effect, JSON.stringify(args), now, now]);
  }
  db.run('PRAGMA foreign_keys = ON');
  return { attemptId: att.id, requestId: req.id, conversationId: conv.id };
}
const THREE: Row[] = [['read_file', 'succeeded', 'read', { filePath: 'a' }], ['write_file', 'succeeded', 'created', { filePath: 'b', content: 'c' }], ['copy_file', 'succeeded', 'created', { from: 'b', to: 'c' }]];
const REQ = 'Write the weekly notes to notes.txt and make a backup copy of it in the backup folder';

/** A learned, active skill. */
async function learnedSkill(message = REQ, rows: Row[] = THREE): Promise<string> {
  const t = turn(message, rows);
  const out = learnFromAttempt({ db, dataDir: dir, attemptId: t.attemptId, requestText: message, receipt: receipt(t.attemptId, t.conversationId), local: true, chief: true, model: 'fake-model', workspaceRoot: ws });
  await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
  return out.save!.id;
}
const userSkill = (id: string, extra = '') => { fs.mkdirSync(path.join(dir, 'skills', id), { recursive: true }); fs.writeFileSync(path.join(dir, 'skills', id, 'SKILL.md'), `---\nname: ${id}\ndescription: A skill written by hand for reports\n${extra}---\nDo the steps.`); };
const catalog = () => listCatalog(dir, db);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-admin-'));
  ws = path.join(dir, 'ws'); fs.mkdirSync(ws);
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  resetSkillCache();
});
afterEach(() => { db.close(); resetSkillCache(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('the catalog groups every kind of skill', () => {
  it('lists built-in, learned, user, imported, suggested, disabled and needs-repair skills with their counts', async () => {
    const learned = await learnedSkill();
    userSkill('my-own-skill');
    userSkill('from-elsewhere', 'source: https://example.org/skills/x\n');
    const draft = turn('Sort the photos by date into folders', [['list_directory', 'succeeded', 'read', { path: 'photos' }], ['move_file', 'succeeded', 'modified'], ['create_note', 'succeeded', 'created']]);
    const suggested = learnFromAttempt({ db, dataDir: dir, attemptId: draft.attemptId, requestText: 'Sort the photos by date into folders', receipt: receipt(draft.attemptId, draft.conversationId), local: true, chief: true, model: 'm' }).save!.id;
    userSkill('switched-off'); expect(setEnabled(dir, 'switched-off', false).ok).toBe(true);
    const bad = await learnedSkill('Convert the quarterly spreadsheet into charts and slides', [['read_file', 'succeeded', 'read', { filePath: 'q.xlsx' }], ['create_office_document'], ['export_chart']]);
    for (let i = 0; i < 2; i++) settleSkillUses({ db, dataDir: dir, skillIds: [bad], attemptId: turn('x y z', []).attemptId, state: 'FAILED' });

    const rows = await catalog();
    const by = (s: string) => rows.filter((r) => r.status === s).map((r) => r.id).sort();
    expect(by('learned')).toEqual([learned]);
    expect(by('suggested')).toEqual([suggested]);
    expect(by('needs_repair')).toEqual([bad]);
    expect(by('user')).toEqual(['my-own-skill']);
    expect(by('imported')).toEqual(['from-elsewhere']);
    expect(by('disabled')).toEqual(['switched-off']);
    expect(by('built-in').length).toBeGreaterThanOrEqual(5);
    const repair = rows.find((r) => r.id === bad)!;
    expect(repair.needsRepairReason).toMatch(/failed twice since it last worked/);
    expect(repair.actions).toEqual(['inspect', 'promote', 'export', 'delete']);
    // Learned skills ask for nothing beyond each step's own approvals; the user's skill shows what it declares.
    expect(rows.find((r) => r.id === learned)!.permissions).toBe("None beyond each step's own approvals");
    expect(rows.find((r) => r.id === learned)!.steps).toBe(3);
  });
  it('shows usage, success rate, last run, version and the last five uses with their receipt state', async () => {
    const id = await learnedSkill();
    const states = ['VERIFIED', 'VERIFIED', 'FAILED', 'VERIFIED', 'ANSWERED', 'PARTIAL', 'VERIFIED'];
    states.forEach((s, i) => recordSkillUses(db, [id], turn('x', []).attemptId, s, `2026-12-1${i}T10:00:00.000Z`));
    const row = (await catalog()).find((r) => r.id === id)!;
    expect(row).toMatchObject({ uses: 7, successes: 4, failures: 2, successPercent: 67, version: '1', lastRun: '2026-12-16T10:00:00.000Z' });
    expect(row.recentUses.map((u) => u.state)).toEqual(['VERIFIED', 'PARTIAL', 'ANSWERED', 'VERIFIED', 'FAILED']);
    expect((await catalog()).find((r) => r.id === 'fix-failing-test')!.successPercent).toBeNull();
  });
});

describe('every action has a working handler', () => {
  it('turn off and on moves the folder and the skill stops and starts being loaded', async () => {
    userSkill('my-own-skill');
    expect(setEnabled(dir, 'my-own-skill', false)).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(dir, 'skills', 'my-own-skill'))).toBe(false);
    expect((await catalog()).find((r) => r.id === 'my-own-skill')).toMatchObject({ status: 'disabled', actions: ['inspect', 'enable', 'export', 'delete'] });
    expect(setEnabled(dir, 'my-own-skill', false).ok).toBe(false);
    expect(setEnabled(dir, 'my-own-skill', true).ok).toBe(true);
    expect((await catalog()).find((r) => r.id === 'my-own-skill')!.status).toBe('user');
    expect(setEnabled(dir, '../escape', true).ok).toBe(false);
  });
  it('turn on (promote) and back to suggestion (demote) for a learned skill; a ledger demotion is "needs repair" and turning it on clears that', async () => {
    const id = await learnedSkill();
    expect(demoteLearned(dir, id).ok).toBe(true);
    expect((await catalog()).find((r) => r.id === id)!.status).toBe('suggested');
    expect((await promoteLearned(dir, id)).ok).toBe(true);
    for (let i = 0; i < 2; i++) settleSkillUses({ db, dataDir: dir, skillIds: [id], attemptId: turn('x y', []).attemptId, state: 'FAILED' });
    expect((await catalog()).find((r) => r.id === id)!.status).toBe('needs_repair');
    expect((await promoteLearned(dir, id)).ok).toBe(true);
    expect(readWorkflowFile(path.join(dir, 'skills', id))!.needsRepair).toBeUndefined();
    expect((await catalog()).find((r) => r.id === id)!.status).toBe('learned');
  });
  it('promotes a draft that came from a model or a mission (no workflow file), after the same checks', async () => {
    fs.mkdirSync(path.join(dir, 'skill-proposals', 'mission-plan'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skill-proposals', 'mission-plan', 'SKILL.md'), '---\nname: Mission plan\ndescription: A plan that worked for a disk check\n---\nSteps.');
    expect((await promoteLearned(dir, 'mission-plan')).ok).toBe(true);
    fs.mkdirSync(path.join(dir, 'skill-proposals', 'wants-cap'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skill-proposals', 'wants-cap', 'SKILL.md'), '---\nname: Wants cap\ndescription: Needs a capability to run\nrequires: shell.run\n---\nSteps.');
    expect((await promoteLearned(dir, 'wants-cap')).ok).toBe(false);
  });
  it('delete moves it to the recycle folder and restore brings back the identical files; a name clash refuses', async () => {
    const id = await learnedSkill();
    const before = fs.readFileSync(path.join(dir, 'skills', id, 'workflow.json'), 'utf8');
    const del = recycleSkill(dir, id, new Date('2026-12-14T10:00:00Z'));
    expect(del.ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills', id))).toBe(false);
    expect((await catalog()).some((r) => r.id === id)).toBe(false);
    const [recycled] = listRecycled(dir);
    expect(recycled).toMatchObject({ id, folder: 'skills' });
    // A new skill with the same name takes the place: the restore refuses and the deleted copy stays.
    userSkill(id);
    expect(restoreSkill(dir, recycled.recycleId).ok).toBe(false);
    expect(listRecycled(dir)).toHaveLength(1);
    fs.rmSync(path.join(dir, 'skills', id), { recursive: true });
    expect(restoreSkill(dir, recycled.recycleId).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'skills', id, 'workflow.json'), 'utf8')).toBe(before);
    expect(listRecycled(dir)).toHaveLength(0);
    expect((await catalog()).find((r) => r.id === id)!.status).toBe('learned');
    expect(restoreSkill(dir, 'nothing__1').ok).toBe(false);
    expect(recycleSkill(dir, 'no-such-skill').ok).toBe(false);
  });
  it('a deleted draft or switched-off skill comes back where it was', async () => {
    userSkill('off-one'); setEnabled(dir, 'off-one', false);
    const del = recycleSkill(dir, 'off-one');
    expect(restoreSkill(dir, del.recycleId!).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills-disabled', 'off-one', 'SKILL.md'))).toBe(true);
  });
  it('export saves a copy and leaves the original alone', async () => {
    const id = await learnedSkill();
    const out = exportSkill(dir, id, new Date('2026-12-14T10:00:00Z'));
    expect(out.ok).toBe(true);
    expect(fs.readdirSync(out.path!).sort()).toEqual(['SKILL.md', 'workflow.json']);
    expect(fs.existsSync(path.join(dir, 'skills', id, 'SKILL.md'))).toBe(true);
    expect(exportSkill(dir, 'nope').ok).toBe(false);
  });
  it('inspect shows the steps with their checks, older versions and the text', async () => {
    const t = turn(REQ, THREE);
    const out = learnFromAttempt({ db, dataDir: dir, attemptId: t.attemptId, requestText: REQ, receipt: receipt(t.attemptId, t.conversationId, 'VERIFIED', [{ tool: 'write_file', name: 'content_as_written', ok: true }]), local: true, chief: true, model: 'm' });
    const t2 = turn(`${REQ} now`, [...THREE, ['move_file', 'succeeded', 'modified', { from: 'a', to: 'b' }]]);
    learnFromAttempt({ db, dataDir: dir, attemptId: t2.attemptId, requestText: `${REQ} now`, receipt: receipt(t2.attemptId, t2.conversationId), local: true, chief: true, model: 'm' });
    const d = (await inspectSkill(dir, out.save!.id, db))!;
    expect(d.steps.map((s) => s.tool)).toEqual(['read_file', 'write_file', 'copy_file', 'move_file']);
    expect(d.steps[1].params).toEqual(['filePath', 'content']);
    expect(d.steps[2].asksFirst).toBe(true);
    expect(d.versions).toEqual(['SKILL.v1.md']);
    expect(d.text).toContain('Steps that worked');
    expect((await inspectSkill(dir, 'fix-failing-test', db))!.text).toContain('failing test');
    expect(await inspectSkill(dir, 'nope', db)).toBeNull();
  });
});

describe('"save this as a skill" (learnLastVerified)', () => {
  it('says why not: no chat, nothing finished, or the last task was not verified', async () => {
    expect(learnLastVerified({ db, dataDir: dir, conversationId: null }).message).toMatch(/no finished task/);
    const t = turn(REQ, THREE);
    expect(learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId }).message).toMatch(/no finished task/);
    saveTurnReceipt(db, { ...receipt(t.attemptId, t.conversationId, 'UNVERIFIED'), requestId: t.requestId }, null);
    const r = learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/only save a task I checked and confirmed.*unverified/);
    expect(listLearned(dir)).toHaveLength(0);
  });
  it('saves a draft from the last VERIFIED task even with one tool and with learning off, and activates nothing', () => {
    setSkillLearningMode(db, 'off', 'test');
    const t = turn('Write the notes to notes.txt', [['write_file', 'succeeded', 'created', { filePath: 'notes.txt', content: 'secret text' }]]);
    saveTurnReceipt(db, { ...receipt(t.attemptId, t.conversationId), requestId: t.requestId }, null);
    const r = learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId });
    expect(r).toMatchObject({ ok: true, steps: 1, version: 1 });
    const folder = path.join(dir, 'skill-proposals', r.id!);
    expect(fs.readFileSync(path.join(folder, 'workflow.json'), 'utf8')).not.toContain('secret text');
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
    // A second ask for the same task does not write another one.
    expect(learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId })).toMatchObject({ ok: true, id: r.id });
    expect(listLearned(dir)).toHaveLength(1);
  });
  it('says what nobody compared when it saves such a task, and learns no lesson from it', () => {
    const t = turn('Write the quarterly figures to report.md', [['write_file', 'succeeded', 'created', { filePath: 'report.md', content: 'x' }]]);
    const r = receipt(t.attemptId, t.conversationId); r.dimensions.correctness.notCompared = 'whether the figures are right';
    saveTurnReceipt(db, { ...r, requestId: t.requestId }, null);
    expect(learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId }).message).toMatch(/Saved as a draft.*Not checked: whether the figures are right\. Look at the result before you turn it on\./);
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
    expect(recoveryOf({ db, attemptId: t.attemptId, requestText: 'Write the quarterly figures to report.md', receipt: r, helper: new Set(), safe: new Set() } as never)).toEqual({ none: 'nothing compared the result of this turn' });
    expect([provenByCheck(r), provenByCheck(receipt(t.attemptId, null)), provenByCheck(null)]).toEqual([false, true, false]);
  });
  it('looks at the LAST task of the conversation: an older verified one does not count', () => {
    const a = turn(REQ, THREE);
    saveTurnReceipt(db, { ...receipt(a.attemptId, a.conversationId), requestId: a.requestId, judgedAt: '2026-12-14T09:00:00.000Z' }, null);
    const b = turn('Something that went wrong', THREE, a.conversationId);
    saveTurnReceipt(db, { ...receipt(b.attemptId, a.conversationId, 'FAILED'), requestId: b.requestId, judgedAt: '2026-12-14T10:00:00.000Z' }, null);
    expect(learnLastVerified({ db, dataDir: dir, conversationId: a.conversationId }).ok).toBe(false);
  });
  it('a cloud turn is never saved', () => {
    const t = turn(REQ, THREE);
    const r = receipt(t.attemptId, t.conversationId); r.evidence.provider = 'openrouter';
    saveTurnReceipt(db, { ...r, requestId: t.requestId }, null);
    expect(learnLastVerified({ db, dataDir: dir, conversationId: t.conversationId }).ok).toBe(false);
  });
});

describe('"use the skill": the next turn only', () => {
  it('is read once, for that conversation, and expires', () => {
    const t0 = new Date('2026-12-14T10:00:00Z');
    setNextTurnSkill(db, 'my-skill', 'conv_a', t0);
    expect(takeNextTurnSkill(db, 'conv_b', t0)).toBeNull();           // another chat does not take it
    expect(takeNextTurnSkill(db, 'conv_a', t0)).toBe('my-skill');     // the next turn does
    expect(takeNextTurnSkill(db, 'conv_a', t0)).toBeNull();           // and only once
    setNextTurnSkill(db, 'my-skill', null, t0);
    expect(takeNextTurnSkill(db, 'conv_a', new Date(t0.getTime() + NEXT_TURN_TTL_MS + 1000))).toBeNull(); // too old
    expect(takeNextTurnSkill(db, 'conv_a', t0)).toBeNull();
  });
  it('puts the skill first in the next selection and is gone for the one after', async () => {
    userSkill('my-own-skill', 'tags: invoices, quarterly\n');
    setNextTurnSkill(db, 'my-own-skill', 'c1');
    const forced = takeNextTurnSkill(db, 'c1');
    const first = await selectSkillsForTurn(dir, 'Tell me a joke about cats', { db, forceId: forced });
    expect(first?.ids).toEqual(['my-own-skill']);
    const second = await selectSkillsForTurn(dir, 'Tell me a joke about cats', { db, forceId: takeNextTurnSkill(db, 'c1') });
    expect(second).toBeNull();
  });
  it('never loads a skill that asks for a capability, even when it is named', async () => {
    userSkill('wants-cap', 'requires: shell.run\n');
    expect(await selectSkillsForTurn(dir, 'Tell me a joke', { db, forceId: 'wants-cap' })).toBeNull();
  });
  it('"last time" is the skill most recently used', async () => {
    const a = await learnedSkill(); userSkill('other-skill');
    recordSkillUses(db, [a], turn('x', []).attemptId, 'VERIFIED', '2026-12-10T10:00:00.000Z');
    recordSkillUses(db, ['other-skill'], turn('x', []).attemptId, 'VERIFIED', '2026-12-12T10:00:00.000Z');
    expect(lastUsedSkill(db)?.id).toBe('other-skill');
    expect(lastUsedSkill(db, new Set([a]))?.id).toBe(a);
    expect(lastUsedSkill(db, new Set(['nothing']))).toBeNull();
  });
});
