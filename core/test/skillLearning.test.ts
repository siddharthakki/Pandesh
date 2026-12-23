import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { LATEST_SCHEMA_VERSION } from '../db/migrations';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { getSkillLearningMode, setSkillLearningMode } from '../domain/skillLearningMode';
import { DAILY_CAP, acceptPromotion, learnFromAttempt, learningPolicy, orderedMatch, promotionCardText, recordOffer, settleSkillUses, skillLifecycle, stepsOf } from '../runtime/skillLearning';

import type { TurnReceipt } from '../runtime/turnReceipt';
import { compactSteps, demoteLearned, listLearned, readWorkflowFile } from '../platform/skills/skillWorkflow';
import { allSkillRecords, failuresSinceItWorked, outcomeKind, recordSkillUses, skillRecord, successRate } from '../platform/skills/skillLedger';
import { resetSkillCache } from '../platform/skills/skillService';
import { selectSkillsForTurn } from '../platform/skills/skillSelection';
import { parseSkillMarkdown } from '../platform/skills/skillRuntime';

let dir: string;
let ws: string;
let db: CoreDatabase;
let n = 0;

const SECRET = 'TOPSECRETVALUE-9f3a1c';

function receipt(attemptId: string, state: TurnReceipt['state'] = 'VERIFIED', over: Partial<TurnReceipt['evidence']> = {}, checks: TurnReceipt['dimensions']['correctness']['checks'] = []): TurnReceipt {
  return {
    schemaVersion: 1, attemptId, requestId: null, conversationId: null, state, judgedState: 'verified', cause: 'ok', reason: 'ok', judgedAt: new Date().toISOString(),
    dimensions: {
      completion: { result: 'met', reason: 'ok' }, correctness: { result: 'confirmed', checks }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false },
    },
    evidence: { objective: '', toolCalls: [], filesRead: [], filesCreated: ['C:\\ws\\notes.txt', 'C:\\ws\\backup\\notes.txt'], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [], ...over },
  };
}

type Row = [tool: string, status?: string, effect?: string, args?: Record<string, unknown>, agentId?: string | null];

/** One finished turn: request, attempt and the main assistant's journal rows. */
function turn(message: string, rows: Row[]): { attemptId: string; requestId: string } {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 't' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `sl_${n++}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  db.run('PRAGMA foreign_keys = OFF');
  const now = new Date().toISOString();
  for (const [tool, status = 'succeeded', effect = 'created', args = {}, agentId = null] of rows) {
    db.run('INSERT INTO tool_execution_journal (invocationId, conversationId, requestId, attemptId, agentId, toolName, status, effect, argsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [`inv_${n++}`, conv.id, req.id, att.id, agentId, tool, status, effect, JSON.stringify(args), now, now]);
  }
  db.run('PRAGMA foreign_keys = ON');
  return { attemptId: att.id, requestId: req.id };
}

const THREE: Row[] = [['list_directory', 'succeeded', 'read', { path: 'ws' }], ['write_file', 'succeeded', 'created', { filePath: 'notes.txt', content: SECRET }], ['copy_file', 'succeeded', 'created', { from: 'notes.txt', to: 'backup/notes.txt' }]];
const REQ = 'Write the weekly notes to notes.txt and make a backup copy of it in the backup folder';

function learn(attemptId: string, over: Partial<Parameters<typeof learnFromAttempt>[0]> = {}) {
  return learnFromAttempt({ db, dataDir: dir, attemptId, requestText: REQ, receipt: receipt(attemptId), local: true, chief: true, model: 'fake-model', workspaceRoot: ws, ...over });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-learning-'));
  ws = path.join(dir, 'ws'); fs.mkdirSync(ws);
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  resetSkillCache();
});
afterEach(() => { db.close(); resetSkillCache(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('migration 60', () => {
  it('creates the outcome ledger with one row per skill and attempt', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(60);
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'skill_uses'")?.n).toBe(1);
    expect(db.all<{ name: string; pk: number }>('PRAGMA table_info(skill_uses)').filter((c) => c.pk > 0).map((c) => c.name).sort()).toEqual(['attemptId', 'skillId']);
  });
});

describe('learning gates', () => {
  it('learns a draft from a VERIFIED turn with at least three distinct tools', () => {
    const t = turn(REQ, THREE);
    const out = learn(t.attemptId);
    expect(out.learned).toBe(true);
    expect(out.save?.location).toBe('draft');
    expect(fs.existsSync(path.join(dir, 'skill-proposals', out.save!.id, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
  });
  it.each(['ANSWERED', 'UNVERIFIED', 'PARTIAL', 'FAILED', 'OUT_OF_SCOPE', 'BLOCKED', 'CANCELLED'] as const)('does not learn from a %s turn', (state) => {
    const t = turn(REQ, THREE);
    const out = learn(t.attemptId, { receipt: receipt(t.attemptId, state) });
    expect(out.learned).toBe(false);
    expect(out.reason).toContain(state);
    expect(listLearned(dir)).toHaveLength(0);
  });
  it('opening an app or a file, and reading its window, is no skill; working in it is, and so is an explicit save', () => {
    const opened = (tools: string[]) => turn('Open Calculator', tools.map((tool): Row => [tool, 'succeeded', 'other', { app: 'calculator' }]));
    for (const tools of [['open_app'], ['operate_open_app', 'operate_read'], ['open_app', 'operate_open_app', 'operate_read'], ['open_local_file', 'operate_read']]) expect(learn(opened(tools).attemptId), tools.join()).toMatchObject({ learned: false, reason: expect.stringMatching(/opening something is not a procedure/) });
    expect(listLearned(dir)).toHaveLength(0);
    expect(learn(opened(['open_app', 'operate_read', 'operate_act']).attemptId).learned).toBe(true);
    expect(learn(opened(['operate_open_app', 'operate_read']).attemptId, { explicit: true }).learned).toBe(true);
  });
  it('a procedure is two steps or more with inputs, whatever the tool; never from a cloud, delegated or receipt-less turn', () => {
    const same = turn(REQ, [['write_file'], ['write_file'], ['write_file'], ['write_file']]);
    expect(learn(same.attemptId).reason).toMatch(/one step is not a procedure/); // exact retries collapse to one step
    const helpers = turn(REQ, [['find_skill', 'succeeded', 'read'], ['read_skill', 'succeeded', 'read'], ['memory_recall', 'succeeded', 'read'], ['write_file'], ['copy_file']]);
    expect(learn(helpers.attemptId).reason).toMatch(/no step takes inputs/);
    // One call says no more than the tool's own description: six versions of "create_office_document" were kept in the records.
    const rich = turn('Build the quarterly workbook from the template', [['create_office_document', 'succeeded', 'created', { template: 'x', outputPath: 'y', sheets: [] }]]);
    expect(learn(rich.attemptId, { requestText: 'Build the quarterly workbook from the template' }).reason).toMatch(/one step is not a procedure/);
    const t = turn(REQ, THREE);
    expect(learn(t.attemptId, { local: false }).reason).toBe('cloud turn');
    expect(learn(t.attemptId, { chief: false }).reason).toBe('not the main assistant');
    expect(learn(t.attemptId, { receipt: null }).reason).toMatch(/missing/);
    const delegated = turn(REQ, [...THREE, ['write_file', 'succeeded', 'created', {}, 'coding']]);
    expect(learn(delegated.attemptId).reason).toMatch(/delegated/);
    expect(listLearned(dir)).toHaveLength(0);
    expect(learn(turn(REQ, THREE.slice(0, 2)).attemptId).learned).toBe(true); // a look-up and one write
  });
  it('does not learn when a changing step failed, or an approval was declined', () => {
    const failed = turn(REQ, [...THREE, ['move_file', 'failed', 'modified']]);
    expect(learn(failed.attemptId).reason).toMatch(/changing step failed/);
    const declined = turn(REQ, THREE);
    expect(learn(declined.attemptId, { receipt: receipt(declined.attemptId, 'VERIFIED', { approvals: [{ kind: 'mutation', status: 'rejected' }] }) }).reason).toMatch(/approval was declined/);
    // It failed, then another way worked: only what worked is kept.
    const another = turn(REQ, [THREE[0]!, ['create_office_document', 'failed', 'created'], ...THREE.slice(1)]);
    expect(learn(another.attemptId).steps?.map((x) => x.tool)).toEqual(['list_directory', 'write_file', 'copy_file']);
    // A failed read that was retried is not a failed mutation.
    const retried = turn(REQ, [['read_file', 'failed', 'read'], ...THREE]);
    expect(learn(retried.attemptId).learned).toBe(true);
  });
  it('mode off learns nothing', () => {
    setSkillLearningMode(db, 'off', 'test');
    const t = turn(REQ, THREE);
    expect(learn(t.attemptId).learned).toBe(false);
    expect(fs.existsSync(path.join(dir, 'skill-proposals'))).toBe(false);
  });
  it('writes at most the daily number of skills', () => {
    for (let i = 0; i < DAILY_CAP + 2; i++) {
      const text = `Process batch number ${i} with unique words alpha${i} beta${i} gamma${i}`;
      const t = turn(text, [[`uniq_a_${i}`, 'succeeded', 'read', { p: 'x' }], [`uniq_b_${i}`, 'succeeded', 'read', { p: 'x' }], [`uniq_c_${i}`, 'succeeded', 'read', { p: 'x' }], [`uniq_d_${i}`, 'succeeded', 'read', { p: 'x' }]]);
      learn(t.attemptId, { requestText: text });
    }
    expect(listLearned(dir)).toHaveLength(DAILY_CAP);
    const last = turn('One more completely different request about invoices', THREE);
    expect(learn(last.attemptId).reason).toMatch(/daily limit/);
  });
});

describe('what is stored', () => {
  it('keeps parameter names and kinds, never values, and asks for no capability', async () => {
    const t = turn(REQ, [['list_directory', 'succeeded', 'read', { path: 'C:\\Users\\someone\\private folder' }], ['write_file', 'succeeded', 'created', { filePath: 'notes.txt', content: SECRET, overwrite: true }], ['copy_file', 'succeeded', 'created', { from: 'notes.txt', to: 'backup/notes.txt' }]]);
    const out = learn(t.attemptId, { requestText: `${REQ} using key sk-abcdefghijklmnopqrstuvwxyz0123 for ${SECRET}` });
    const folder = path.join(dir, 'skill-proposals', out.save!.id);
    const all = fs.readdirSync(folder).map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');
    for (const forbidden of [SECRET, 'someone', 'private folder', 'sk-abcdefghijklmnopqrstuvwxyz0123', 'backup/notes.txt']) expect(all).not.toContain(forbidden);
    expect(all).not.toMatch(/notes\.txt/);
    const w = readWorkflowFile(folder)!;
    expect(w.steps[1].params).toEqual([{ name: 'filePath', kind: 'string' }, { name: 'content', kind: 'string' }, { name: 'overwrite', kind: 'boolean' }]);
    expect(w.requires).toEqual([]);
    expect(w.provenance).toMatchObject({ origin: 'learned', attemptIds: [t.attemptId], models: ['fake-model'] });
    expect(w.version).toBe(1);
    expect(w.counters.learned).toBe(1);
    const parsed = await parseSkillMarkdown(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8'), { source: 'user', origin: folder, trust: 'user' });
    expect(parsed.ok && parsed.skill.requires.capabilities).toEqual([]);
    expect(parsed.ok && parsed.skill.flags.filter((f) => f.severity === 'block')).toEqual([]);
    expect(parsed.ok && parsed.skill.tags.length).toBeGreaterThan(1);
  });
  it('records the re-run checks that passed for each tool', () => {
    const t = turn(REQ, THREE);
    const out = learn(t.attemptId, { receipt: receipt(t.attemptId, 'VERIFIED', {}, [{ tool: 'write_file', name: 'content_as_written', ok: true }, { tool: 'copy_file', name: 'same_content', ok: true }, { tool: 'copy_file', name: 'nope', ok: false }]) });
    const w = readWorkflowFile(path.join(dir, 'skill-proposals', out.save!.id))!;
    expect(w.steps.map((s) => s.checks)).toEqual([[], ['content_as_written'], ['same_content']]);
  });
});

describe('dedupe and versions', () => {
  it('a repeat with the same steps is counted, not written again as a new version', () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId);
    const b = turn(`${REQ} please`, THREE); const second = learn(b.attemptId, { requestText: `${REQ} please` });
    expect(second.save).toMatchObject({ action: 'counted', id: first.save!.id, version: 1 });
    const folder = path.join(dir, 'skill-proposals', first.save!.id);
    expect(fs.readdirSync(folder).sort()).toEqual(['SKILL.md', 'workflow.json']);
    const w = readWorkflowFile(folder)!;
    expect(w.counters.learned).toBe(2);
    expect(w.provenance.attemptIds).toEqual([a.attemptId, b.attemptId]);
    expect(fs.readdirSync(path.join(dir, 'skill-proposals'))).toHaveLength(1);
  });
  it('the same job with other steps is a new version of the draft, and the old one is kept', () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId);
    const b = turn(REQ, [...THREE, ['move_file', 'succeeded', 'modified', { from: 'a', to: 'b' }]]);
    expect(learn(b.attemptId).save).toMatchObject({ action: 'bumped', id: first.save!.id, version: 2 });
    expect(fs.readdirSync(path.join(dir, 'skill-proposals', first.save!.id)).sort()).toEqual(['SKILL.md', 'SKILL.v1.md', 'workflow.json', 'workflow.v1.json']);
  });
  it('the same tools for another job are another procedure', () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId);
    const other = 'Draw up the guest list for the garden party and keep a spare in the archive';
    const b = turn(other, THREE);
    expect(learn(b.attemptId, { requestText: other }).save?.id).not.toBe(first.save!.id);
  });
  it('200 ticks over the same finished turn, across a reopened database, write nothing', () => {
    const a = turn(REQ, THREE); learn(a.attemptId);
    const folder = path.join(dir, 'skill-proposals'); const id = fs.readdirSync(folder)[0]!;
    const state = () => fs.readdirSync(path.join(folder, id)).map((x) => fs.readFileSync(path.join(folder, id, x), 'utf8')).join('\n');
    const before = state();
    for (let k = 0; k < 200; k++) { if (k === 100) { db.close(); db = openCoreDatabase(path.join(dir, 'core.db')).db; } expect(learn(a.attemptId).learned).toBe(false); }
    expect(state()).toBe(before);
    expect(fs.readdirSync(folder)).toEqual([id]);
  });
  it('a different task is a different draft', () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId);
    const b = turn('Summarize my open invoices', [['gmail_search', 'succeeded', 'read', { query: 'x' }], ['document_read', 'succeeded', 'read', { id: 'x' }], ['create_note', 'succeeded', 'created', { title: 'x' }]]);
    expect(learn(b.attemptId, { requestText: 'Summarize my open invoices' }).save?.id).not.toBe(first.save!.id);
    expect(listLearned(dir)).toHaveLength(2);
  });
  it('an active skill gets counters for the same steps and a new draft for different steps', async () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId);
    expect((await acceptPromotion({ db, dataDir: dir, id: first.save!.id })).ok).toBe(true);
    const b = turn(REQ, THREE);
    const same = learn(b.attemptId);
    expect(same.save).toMatchObject({ action: 'counted', location: 'skill' });
    expect(readWorkflowFile(path.join(dir, 'skills', first.save!.id))!.counters.learned).toBe(2);
    const c = turn(REQ, [THREE[0], THREE[1], THREE[2], ['move_file', 'succeeded', 'modified']]);
    const diff = learn(c.attemptId);
    expect(diff.save).toMatchObject({ action: 'created', location: 'draft', version: 2 });
    expect(readWorkflowFile(path.join(dir, 'skill-proposals', diff.save!.id))!.supersedes).toBe(first.save!.id);
    expect(fs.existsSync(path.join(dir, 'skills', first.save!.id))).toBe(true);
    // Promoting the new version replaces the old one and keeps its files as versions.
    expect((await acceptPromotion({ db, dataDir: dir, id: diff.save!.id })).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills', first.save!.id))).toBe(false);
    expect(fs.readdirSync(path.join(dir, 'skills', diff.save!.id)).sort()).toEqual(['SKILL.md', 'SKILL.v1.md', 'workflow.json', 'workflow.v1.json']);
  });
});

describe('learning modes', () => {
  it('defaults to suggest and offers one card with the steps, the tools and the promise about approvals', () => {
    expect(getSkillLearningMode(db)).toBe('suggest');
    learn(turn(REQ, THREE).attemptId); const t = turn(REQ, THREE); const out = learn(t.attemptId);
    expect(out.promotion).toBe('card');
    const text = promotionCardText(out);
    expect(text).toContain('list_directory'); expect(text).toContain('copy_file'); expect(text).toContain('never skips approvals'); expect(text).toContain(out.save!.id);
  });
  it('asks once it has worked twice, at most twice, and never after a no', () => {
    const a = turn(REQ, THREE); const first = learn(a.attemptId); expect(first.promotion).toBe('none');
    expect(learn(turn(REQ, THREE).attemptId).promotion).toBe('card');
    recordOffer(dir, first.save!.id);
    const b = turn(REQ, THREE); expect(learn(b.attemptId).promotion).toBe('card');
    recordOffer(dir, first.save!.id);
    const c = turn(REQ, THREE); expect(learn(c.attemptId).promotion).toBe('none');
    const other = 'Collect the three quotes and write a comparison table for the roof'; const again = () => learn(turn(other, THREE).attemptId, { requestText: other });
    again(); const id = again().save!.id;
    recordOffer(dir, id, true);
    expect(again().promotion).toBe('none');
  });
  it('review writes the draft and asks nothing', () => {
    setSkillLearningMode(db, 'review', 'test');
    const t = turn(REQ, THREE); const out = learn(t.attemptId);
    expect(out).toMatchObject({ learned: true, promotion: 'none' });
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
  });
  it('auto_low_risk promotes read-only and in-folder file steps without a card', async () => {
    setSkillLearningMode(db, 'auto_low_risk', 'test');
    const t = turn(REQ, THREE);
    const out = learn(t.attemptId, { receipt: receipt(t.attemptId, 'VERIFIED', { filesCreated: [path.join(ws, 'notes.txt'), path.join(ws, 'backup', 'notes.txt')] }) });
    expect(out.promotion).toBe('auto');
    expect((await acceptPromotion({ db, dataDir: dir, id: out.save!.id })).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills', out.save!.id, 'SKILL.md'))).toBe(true);
  });
  it('auto_low_risk still asks when a step is external, consequential, or leaves the folder', () => {
    setSkillLearningMode(db, 'auto_low_risk', 'test');
    const mail = turn('Send the weekly summary mail', [['list_directory', 'succeeded', 'read', { path: 'ws' }], ['write_file'], ['gmail_send_draft', 'succeeded', 'created']]);
    // Policy table: sending is "review": kept as a draft for the Skills page, never a card, never automatic.
    const sent = learn(mail.attemptId, { requestText: 'Send the weekly summary mail' });
    expect({ learned: sent.learned, promotion: sent.promotion }).toEqual({ learned: true, promotion: 'none' });
    // The same turn twice: the card comes once a way of working has succeeded a second time.
    const twice = (text: string, over: Parameters<typeof learn>[1]) => { learn(turn(text, THREE).attemptId, { requestText: text, ...over }); return learn(turn(text, THREE).attemptId, { requestText: text, ...over }).promotion; };
    const outside = turn(REQ, THREE);
    expect(twice(REQ, { receipt: receipt(outside.attemptId, 'VERIFIED', { filesCreated: [path.join(os.tmpdir(), 'elsewhere.txt')] }) })).toBe('card');
    const external = turn('Archive the notes folder somewhere', THREE);
    expect(learn(external.attemptId, { requestText: 'Archive the notes folder somewhere', receipt: receipt(external.attemptId, 'VERIFIED', { externalActions: [{ tool: 'x', status: 'succeeded' }] }) }).promotion).toBe('none'); // acts outside files: draft for review only
    expect(twice('Another unrelated request about spreadsheets and charts', { workspaceRoot: null })).toBe('card');
  });
  it('REVIEW 2026-12-14: auto_low_risk needs positive evidence (files recorded, scope judged within)', () => {
    setSkillLearningMode(db, 'auto_low_risk', 'test');
    expect(learn(turn(REQ, THREE).attemptId).promotion).toBe('none'); // file steps but no recorded file: never by itself
    expect(learn(turn(REQ, THREE).attemptId).promotion).toBe('card'); // the person is asked once it worked twice
    const unjudged = turn('Write the notes and copy them somewhere tidy', THREE);
    const r = receipt(unjudged.attemptId, 'VERIFIED', { filesCreated: [path.join(ws, 'notes.txt')] });
    r.dimensions.scope = { result: 'not_assessed', extras: [], pending: [{ id: 'a1', kind: 'action', tool: 'x', target: '' }] };
    expect(learn(unjudged.attemptId, { requestText: 'Write the notes and copy them somewhere tidy', receipt: r }).promotion).toBe('none');
  });
  it('REVIEW Q3: the learning policy table, row by row', () => {
    const step = (tool: string, effect = 'created', consequential = true) => ({ tool, params: [{ name: 'p', kind: 'string' }], effect, consequential, checks: [] });
    const r = (over: Partial<TurnReceipt['evidence']> = {}) => receipt('x', 'VERIFIED', over);
    expect(learningPolicy([step('read_file', 'read', false)], r({ filesCreated: [] }))).toMatchObject({ suggest: 'yes', auto: 'yes' }); // read and summarize
    expect(learningPolicy([step('read_file', 'read', false), step('write_file')], r())).toMatchObject({ suggest: 'yes', auto: 'yes' }); // new report, fresh destination
    expect(learningPolicy([step('move_file', 'modified')], r({ filesCreated: [], filesModified: ['C:\\ws\\a.txt'] }))).toMatchObject({ suggest: 'yes', auto: 'review' }); // move
    expect(learningPolicy([step('write_file')], r({ filesCreated: [], filesModified: ['C:\\ws\\a.docx'] }))).toMatchObject({ suggest: 'yes', auto: 'review' }); // overwrite existing
    expect(learningPolicy([step('delete_file', 'modified')], r({ filesCreated: [] }))).toMatchObject({ suggest: 'review', auto: 'no' }); // delete
    expect(learningPolicy([step('gmail_send_draft')], r({ filesCreated: [] }))).toMatchObject({ suggest: 'review', auto: 'no' }); // send
    expect(learningPolicy([step('run_command', 'other')], r({ filesCreated: [] }))).toMatchObject({ suggest: 'review', auto: 'no' }); // scripts
    expect(learningPolicy([step('write_file')], r({ filesCreated: [] }))).toMatchObject({ suggest: 'no', auto: 'no' }); // missing evidence
  });
  it('keeps the procedure, not its volume and not the read-backs at the end', () => {
    const st = (tool: string, effect: string, consequential: boolean) => ({ tool, params: [], checks: [], effect, consequential });
    const read = st('read_file', 'read', false); const write = st('write_file', 'created', true); const list = st('list_directory', 'read', false);
    const shape = (steps: ReturnType<typeof st>[]) => compactSteps(steps).map((x) => x.tool + (x.repeated ? '*' : ''));
    expect(shape([read, write, st('copy_file', 'created', true), read, list])).toEqual(['read_file', 'write_file', 'copy_file']);
    expect(shape([list, read, read, list, read, write])).toEqual(['list_directory*', 'read_file*', 'write_file']);
    expect(shape([read, st('search_files', 'read', false)])).toEqual(['read_file', 'search_files']);
    // One file after another is the same two steps for each.
    expect(shape([list, read, write, read, write, read, write])).toEqual(['list_directory', 'read_file*', 'write_file*']);
  });
  it('REVIEW 2: a procedure longer than the step limit is not learned as an incomplete copy; one that repeats is short', () => {
    const long: Row[] = Array.from({ length: 34 }, (_, i) => [`tool_${i}`, 'succeeded', 'created', { filePath: `f${i}.txt` }]);
    expect(learn(turn(REQ, long).attemptId).reason).toMatch(/incomplete copy is not kept/);
    const each: Row[] = Array.from({ length: 34 }, (_, i) => [i % 2 ? 'write_file' : 'read_file', 'succeeded', i % 2 ? 'created' : 'read', { filePath: `f${i}.txt` }]);
    expect(learn(turn(REQ, each).attemptId).steps?.map((x) => x.tool)).toEqual(['read_file', 'write_file']);
  });
  it('REVIEW R.66: each check belongs to the call that produced it, not to every call of that tool', () => {
    const rows = [
      { toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: '{\"filePath\":\"a.txt\"}', agentId: null },
      { toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: '{\"filePath\":\"b.txt\"}', agentId: null },
    ];
    const r = receipt('x', 'VERIFIED', {}, [
      { tool: 'write_file', call: 0, name: 'file_exists', ok: true },
      { tool: 'write_file', call: 0, name: 'content_as_written', ok: false },
      { tool: 'write_file', call: 1, name: 'content_as_written', ok: true },
    ] as never);
    expect(stepsOf(rows, r).map((st) => st.checks)).toEqual([['file_exists'], ['content_as_written']]);
    // An older receipt without call numbers still attaches by tool name.
    const old = receipt('x', 'VERIFIED', {}, [{ tool: 'write_file', name: 'file_exists', ok: true }]);
    expect(stepsOf(rows, old).map((st) => st.checks)).toEqual([['file_exists'], ['file_exists']]);
  });
  it('rejects an unknown mode', () => {
    expect(() => setSkillLearningMode(db, 'wild' as never, 'test')).toThrow();
  });
  it('refuses to activate a draft that asks for a capability', async () => {
    const t = turn(REQ, THREE); const out = learn(t.attemptId);
    const file = path.join(dir, 'skill-proposals', out.save!.id, 'SKILL.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('kind: procedure', 'kind: procedure\nrequires: browser.control'));
    const r = await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
  });
});

describe('outcome ledger', () => {
  it('maps receipt states to outcomes', () => {
    expect(['VERIFIED', 'FAILED', 'PARTIAL', 'OUT_OF_SCOPE', 'ANSWERED', 'UNVERIFIED', 'BLOCKED', 'CANCELLED'].map(outcomeKind)).toEqual(['success', 'failure', 'failure', 'failure', 'neutral', 'neutral', 'neutral', 'neutral']);
  });
  it('is idempotent: the same skill and attempt is one row', () => {
    const a = turn(REQ, THREE);
    expect(recordSkillUses(db, ['s1', 's1', 's2'], a.attemptId, 'VERIFIED')).toBe(2);
    expect(recordSkillUses(db, ['s1', 's2'], a.attemptId, 'FAILED')).toBe(0);
    expect(db.get<{ n: number }>('SELECT count(*) AS n FROM skill_uses')?.n).toBe(2);
    expect(skillRecord(db, 's1')).toMatchObject({ successes: 1, failures: 0, uses: 1 });
  });
  it('sets a learned skill aside after two failures since it last worked, and never an owner skill', async () => {
    const t0 = turn(REQ, THREE); const out = learn(t0.attemptId);
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    fs.mkdirSync(path.join(dir, 'skills', 'my-own-skill'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'my-own-skill', 'SKILL.md'), '---\nname: My own skill\ndescription: Something the owner wrote by hand for reports\n---\nSteps here.');
    const id = out.save!.id;
    const use = (state: string) => settleSkillUses({ db, dataDir: dir, skillIds: [id, 'my-own-skill'], attemptId: turn('x y z', []).attemptId, state });
    use('VERIFIED');
    expect(use('FAILED').demoted).toEqual([]);
    expect(failuresSinceItWorked(db, id)).toBe(1);
    expect(use('FAILED').demoted).toEqual([id]);
    expect(failuresSinceItWorked(db, 'my-own-skill')).toBe(2);
    expect(fs.existsSync(path.join(dir, 'skills', id))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'skill-proposals', id, 'workflow.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'skills', 'my-own-skill', 'SKILL.md'))).toBe(true);
  });
  it('REVIEW 2026-12-14: selection is not use; only a skill whose steps the turn followed is APPLIED and reaches the ledger', async () => {
    const t0 = turn(REQ, THREE); const out = learn(t0.attemptId);
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    const id = out.save!.id;
    fs.mkdirSync(path.join(dir, 'skills', 'owner-skill'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'owner-skill', 'SKILL.md'), '---\nname: Owner skill\ndescription: Hand written report steps\n---\nSteps.');
    // Shown, but the turn did something else: selected, not applied, no ledger row.
    const ignored = turn('x y z', [['search_files', 'succeeded', 'read']]);
    const a = skillLifecycle({ db, dataDir: dir, attemptId: ignored.attemptId, selected: [id, 'owner-skill'], read: [] });
    expect(a).toMatchObject({ selected: [id, 'owner-skill'], applied: [], followed: { [id]: { matched: 0, of: 2 } } });
    expect(settleSkillUses({ db, dataDir: dir, skillIds: a.applied, attemptId: ignored.attemptId, state: 'FAILED' }).written).toBe(0);
    // Followed in order (extra steps in between are fine): applied. The owner's skill counts once it was read in full.
    const followedTurn = turn('x y z', [['list_directory', 'succeeded', 'read'], ['search_files', 'succeeded', 'read'], ['write_file'], ['copy_file']]);
    const b = skillLifecycle({ db, dataDir: dir, attemptId: followedTurn.attemptId, selected: [id, 'owner-skill'], read: ['owner-skill'] });
    expect(b.applied).toEqual([id, 'owner-skill']);
    // Out of order or too few: not applied.
    const reversed = turn('x y z', [['copy_file'], ['list_directory', 'succeeded', 'read']]);
    expect(skillLifecycle({ db, dataDir: dir, attemptId: reversed.attemptId, selected: [id], read: [] }).applied).toEqual([]);
    expect(orderedMatch(['a', 'b', 'c'], ['a', 'x', 'c', 'b'])).toBe(2);
    // Only the changing steps count: a reuse that writes and copies applies the skill even with different look-ups.
    const changesOnly = turn('x y z', [['search_files', 'succeeded', 'read'], ['write_file'], ['read_file', 'succeeded', 'read'], ['copy_file']]);
    expect(skillLifecycle({ db, dataDir: dir, attemptId: changesOnly.attemptId, selected: [id], read: [] })).toMatchObject({ applied: [id], followed: { [id]: { matched: 2, of: 2 } } });
  });
  it('Build 326 (audit B2): a learned skill that was opened but not followed, in a FAILED turn, is a recorded failure (once per attempt) and can be demoted', async () => {
    const t0 = turn(REQ, THREE); const out = learn(t0.attemptId);
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    const id = out.save!.id;
    const settle = (attemptId: string, state: string, lc: ReturnType<typeof skillLifecycle>) => settleSkillUses({ db, dataDir: dir, skillIds: lc.applied, attemptId, state, misled: lc.misled });
    // Offered and read, but the turn did something else and ended FAILED.
    const a = turn('x y z', [['search_files', 'succeeded', 'read']]);
    const la = skillLifecycle({ db, dataDir: dir, attemptId: a.attemptId, selected: [id], read: [id] });
    expect(la).toMatchObject({ applied: [], misled: [id] });
    expect(settle(a.attemptId, 'FAILED', la).written).toBe(1);
    expect(skillRecord(db, id)).toMatchObject({ failures: 1, uses: 1 });
    // Idempotent: settling the same attempt again writes nothing.
    expect(settle(a.attemptId, 'FAILED', la).written).toBe(0);
    expect(skillRecord(db, id).uses).toBe(1);
    // A turn that did not end FAILED: no row. Followed in order: applied, not misled.
    const b = turn('x y z', [['search_files', 'succeeded', 'read']]);
    const lbRead = skillLifecycle({ db, dataDir: dir, attemptId: b.attemptId, selected: [id], read: [id] });
    expect(settle(b.attemptId, 'UNVERIFIED', lbRead).written).toBe(0);
    expect(settle(b.attemptId, 'VERIFIED', lbRead).written).toBe(0);
    const followed = turn('x y z', [['write_file'], ['copy_file']]);
    const lf = skillLifecycle({ db, dataDir: dir, attemptId: followed.attemptId, selected: [id], read: [id] });
    expect(lf).toMatchObject({ applied: [id], misled: [] });
    // A second misleading FAILED turn reaches the demotion rule (two failures, more than successes).
    const c = turn('x y z', [['search_files', 'succeeded', 'read']]);
    const lc = skillLifecycle({ db, dataDir: dir, attemptId: c.attemptId, selected: [id], read: [id] });
    expect(settle(c.attemptId, 'FAILED', lc).demoted).toEqual([id]);
    expect(fs.existsSync(path.join(dir, 'skills', id))).toBe(false);
  });
  it('REVIEW 2026-12-14: consecutive calls of one tool with different arguments are separate steps; an exact retry is one', () => {
    const rows = [
      { toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: '{"filePath":"a"}', agentId: null },
      { toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: '{"filePath":"b"}', agentId: null },
      { toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: '{"filePath":"b"}', agentId: null },
    ];
    const r = receipt('x');
    expect(stepsOf(rows, r).map((st) => st.tool)).toEqual(['write_file', 'write_file']);
    const long = Array.from({ length: 25 }, (_, i) => ({ toolName: 'write_file', status: 'succeeded', effect: 'created', argsJson: JSON.stringify({ filePath: `f${i}` }), agentId: null }));
    expect(stepsOf(long, r)).toHaveLength(25);
  });
  it('ACCEPTANCE b324: a turn that applied a learned skill improves THAT skill, never starts a sibling family', async () => {
    const t0 = turn(REQ, THREE); const out = learn(t0.attemptId);
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    const id = out.save!.id;
    const other = 'Could you look at the layout and keep figures with a spare duplicate somewhere safe';
    // Same steps, entirely different words: counted on the applied skill.
    const same = turn(other, THREE);
    expect(learn(same.attemptId, { requestText: other, appliedSkillIds: [id] }).save).toMatchObject({ action: 'counted', id });
    // Different steps: an improved version of the same skill for review (supersedes it), not a new family.
    const more = turn(other, [...THREE, ['move_file', 'succeeded', 'modified', { from: 'x', to: 'y' }]]);
    const improved = learn(more.attemptId, { requestText: other, appliedSkillIds: [id] }).save!;
    expect(improved.id.startsWith(id.replace(/-v\d+$/, ''))).toBe(true);
    expect(improved.location).toBe('draft');
  });
  it('failures count from the last time it worked', () => {
    ['FAILED', 'FAILED', 'VERIFIED', 'ANSWERED', 'PARTIAL'].forEach((state, i) => recordSkillUses(db, ['s'], turn('x', []).attemptId, state, `2026-12-0${i + 1}T00:00:00.000Z`));
    expect(failuresSinceItWorked(db, 's')).toBe(1);
    expect(failuresSinceItWorked(db, 's', '2026-12-06T00:00:00.000Z')).toBe(0);
  });
});

describe('discovery and ranking', () => {
  it('a promoted skill is selected for a paraphrased request with other file names, with its steps and checks', async () => {
    const t = turn(REQ, THREE);
    const out = learn(t.attemptId, { receipt: receipt(t.attemptId, 'VERIFIED', {}, [{ tool: 'write_file', name: 'content_as_written', ok: true }]) });
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    const sel = await selectSkillsForTurn(dir, 'Please write the monthly notes to june.txt and make a backup copy in the archive folder', { db });
    expect(sel?.ids).toContain(out.save!.id);
    expect(sel?.guidance).toContain('WHAT WORKED BEFORE');
    // Related, but not plainly the same job: one line in the index, and the model decides.
    const related = await selectSkillsForTurn(dir, 'Please save a backup copy of the quarterly budget.csv, then store the figures in summary.txt', { db });
    expect(related).toMatchObject({ ids: [], guidance: '', listed: expect.arrayContaining([out.save!.id]) });
    // Build 324: Core's checks are named once and the model is told not to repeat them (no per-step re-check lines).
    expect(sel?.guidance).toMatch(/Pandesh checks each change itself \([^)]*content_as_written/);
    expect(sel?.guidance).toMatch(/do not repeat a check it already passed/);
    expect(sel?.guidance).not.toContain('re-check:');
    const none = await selectSkillsForTurn(dir, 'What is the weather like in Lisbon tomorrow?', { db });
    expect(none?.ids ?? []).not.toContain(out.save!.id);
  });
  it('a learned skill selected for a request never brings a permission with it', async () => {
    const t = turn(REQ, THREE); const out = learn(t.attemptId);
    await acceptPromotion({ db, dataDir: dir, id: out.save!.id });
    const sel = await selectSkillsForTurn(dir, REQ, { db });
    expect(sel?.ids).toEqual([out.save!.id]);
    expect(sel?.guidance).toContain('asks first as always');
    // Without the tools that do its work it is not offered at all.
    expect((await selectSkillsForTurn(dir, REQ, { db, tools: new Set(['read_file', 'write_file']) }))?.ids ?? []).toEqual([]);
  });
  it('a skill that asks for a capability this turn does not have is neither opened nor listed', async () => {
    fs.mkdirSync(path.join(dir, 'skills', 'needs-cap'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'needs-cap', 'SKILL.md'), '---\nname: Quarterly budget backup copy\ndescription: Back up the quarterly budget copy and store figures\nrequires: shell.run\ntags: backup, copy, budget, figures\n---\nDo the thing.');
    const sel = await selectSkillsForTurn(dir, 'backup copy of the quarterly budget figures', { db });
    expect([...(sel?.ids ?? []), ...(sel?.listed ?? [])]).not.toContain('needs-cap');
  });
  it('a built-in procedure is used when the tools it needs are there, and only then', async () => {
    const ask = 'The tests in this folder are failing, please repair the script'; const tools = new Set(['read_file', 'write_file', 'run_checks']);
    expect(await selectSkillsForTurn(undefined, ask, { db, workspaceOpen: true, tools })).toMatchObject({ ids: ['fix-failing-test'], guidance: expect.stringContaining('Run only the failing test') });
    expect(await selectSkillsForTurn(undefined, ask, { db, workspaceOpen: true, tools: new Set(['read_file']) })).toBeNull();
    expect(await selectSkillsForTurn(undefined, ask, { db, workspaceOpen: false, tools })).toBeNull();
  });
  it('orders skills that match equally by how their earlier uses ended', async () => {
    for (const id of ['alpha-report', 'beta-report']) {
      fs.mkdirSync(path.join(dir, 'skills', id), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', id, 'SKILL.md'), `---\nname: ${id}\ndescription: Prepare the quarterly invoice summary report\ntags: invoice, quarterly, summary, report\n---\nSteps.`);
    }
    resetSkillCache();
    expect((await selectSkillsForTurn(dir, 'prepare the quarterly invoice summary', { db }))?.listed[0]).toBe('alpha-report');
    for (let i = 0; i < 3; i++) recordSkillUses(db, ['beta-report'], turn('x', []).attemptId, 'VERIFIED');
    recordSkillUses(db, ['alpha-report'], turn('x', []).attemptId, 'FAILED');
    expect((await selectSkillsForTurn(dir, 'prepare the quarterly invoice summary', { db }))?.listed[0]).toBe('beta-report');
    expect(successRate(allSkillRecords(db).get('beta-report'))).toBeGreaterThan(successRate(allSkillRecords(db).get('alpha-report')));
  });
});

describe('a procedure that worked is offered at the next request of that kind', () => {
  const opts = { reuse: true, tools: new Set(['list_directory', 'write_file', 'copy_file']), workspaceOpen: true };
  const NEXT = 'Write the monthly notes to june.txt and make a backup copy in the archive folder';
  it('before anybody turned it on, with its steps, never for a folder that merely has the same name', async () => {
    const id = learn(turn(REQ, THREE).attemptId).save!.id;
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids).toEqual([id]);
    // In the records a question about a folder was given the tools of a job that had written into it.
    learn(turn('Create the lists', THREE).attemptId, { requestText: 'Write the menu into D:\\garden\\summer-party\\menu.txt with four courses: soup, fish, cake, cheese' });
    for (const q of ['How many pictures are in D:\\garden\\summer-party?', 'Show me what lies in D:\\garden\\summer-party.', 'Delete notes.txt in this folder', 'make me a plan for learning Danish']) expect((await selectSkillsForTurn(dir, q, opts))?.ids ?? [], q).toEqual([]);
  });
  it('not on a cloud model, not when the person reviews drafts first, not without a folder it needs, not after a no', async () => {
    const id = learn(turn(REQ, THREE).attemptId).save!.id;
    for (const over of [{ local: false }, { reuse: false }, { workspaceOpen: false }]) expect((await selectSkillsForTurn(dir, NEXT, { ...opts, ...over }))?.ids ?? [], JSON.stringify(over)).toEqual([]);
    recordOffer(dir, id, true);
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids ?? []).toEqual([]);
    // Turned on by the person after all, then put back by them: used, then not.
    await acceptPromotion({ db, dataDir: dir, id });
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids).toEqual([id]);
    demoteLearned(dir, id);
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids ?? []).toEqual([]);
  });
  it('two failures since it last worked set it aside; better steps bring it back', async () => {
    const id = learn(turn(REQ, THREE).attemptId).save!.id;
    const settle = (attemptId: string, state: string) => { const lc = skillLifecycle({ db, dataDir: dir, attemptId, selected: [id], read: [] }); return settleSkillUses({ db, dataDir: dir, skillIds: lc.applied, misled: lc.misled, attemptId, state, now: new Date(Date.now() + 1000) }); };
    expect(settle(turn(NEXT, THREE).attemptId, 'FAILED').demoted).toEqual([]);
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids).toEqual([id]);
    const second = turn(NEXT, [['search_files', 'succeeded', 'read']]).attemptId; // opened, not followed, and the turn failed
    expect(settle(second, 'FAILED').demoted).toEqual([id]);
    const file = path.join(dir, 'skill-proposals', id, 'workflow.json'); const marked = fs.readFileSync(file, 'utf8');
    for (let i = 0; i < 200; i++) expect(settle(second, 'FAILED')).toEqual({ written: 0, demoted: [] });
    expect(fs.readFileSync(file, 'utf8')).toBe(marked);
    expect((await selectSkillsForTurn(dir, NEXT, opts))?.ids ?? []).toEqual([]);
    learn(turn(REQ, [...THREE, ['move_file', 'succeeded', 'modified', { from: 'a', to: 'b' }]]).attemptId);
    expect((await selectSkillsForTurn(dir, NEXT, { ...opts, tools: new Set([...opts.tools, 'move_file']) }))?.ids).toEqual([id]);
  });
});

describe('idle: nothing is written when nothing changed', () => {
  const snapshot = (): string => {
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(`${path.relative(dir, f)}:${fs.statSync(f).mtimeMs}:${crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')}`); } };
    walk(path.join(dir, 'skills')); walk(path.join(dir, 'skill-proposals'));
    const ledger = JSON.stringify(db.all('SELECT * FROM skill_uses ORDER BY skillId, attemptId'));
    const meta = JSON.stringify(db.all("SELECT key, value, updatedAt FROM core_metadata WHERE key LIKE 'skills.%' ORDER BY key"));
    return `${files.sort().join('|')}#${ledger}#${meta}#${db.get<{ n: number }>('SELECT count(*) AS n FROM runtime_events')?.n}`;
  };
  it('200 replays of the same attempt, and a reopened database, write nothing', async () => {
    const t = turn(REQ, THREE);
    const rec = receipt(t.attemptId);
    expect(learn(t.attemptId, { receipt: rec }).learned).toBe(true);
    const id = listLearned(dir)[0].id;
    await acceptPromotion({ db, dataDir: dir, id });
    const again = (): void => { settleSkillUses({ db, dataDir: dir, skillIds: [id], attemptId: t.attemptId, state: 'VERIFIED' }); };
    again();
    const before = snapshot();
    for (let i = 0; i < 200; i++) { learn(t.attemptId, { receipt: rec }); again(); }
    expect(snapshot()).toBe(before);
    db.close();
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    resetSkillCache();
    for (let i = 0; i < 20; i++) { learn(t.attemptId, { receipt: rec }); again(); }
    expect(snapshot()).toBe(before);
  });
});
