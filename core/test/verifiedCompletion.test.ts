/**
 * Verified completion, slice 1a (B + D): Core judges the turn's outcome from evidence (the ledger, each write's
 * read-back, what the request asked for), separate from the lifecycle; and the read-back verifiers themselves.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { evaluateTurnOutcome, judgeTurn, type CallVerification, type TurnToolCall } from '../runtime/turnOutcome';
import { classifyRequestKind, onlyOpensAWebPage, requestNeeds } from '../runtime/makeIntent';
import { conditionalMutationDirective } from '../domain/actionIntent';
import { leadStatusLine } from '../runtime/actionClaims';
import { coversRequest, reminderObjective, reminderSubject, verifyMemoryWrite, verifyReminder } from '../runtime/callVerifiers';
import { createReminder } from '../domain/everydayTools';
import { rememberMemory } from '../domain/memory';
import { appendMessage, createConversation } from '../domain/conversations';
import { TASK_OUTCOME_STATES } from '../domain/taskOutcomes';
import { resolveTimeExpression } from '../domain/timeResolution';

const ok = (text: string, verification?: CallVerification) => ({ content: [{ type: 'text', text }], ...(verification ? { details: { verification } } : {}) });
const err = (text: string, verification?: CallVerification) => ({ ...ok(text, verification), isError: true });
const call = (tool: string, result: unknown, status = 'completed'): TurnToolCall => ({ tool, status, result });
const readBack = (coversObjective?: boolean): CallVerification => ({ ok: true, checks: [{ name: 'row_exists', ok: true }], ...(coversObjective === undefined ? {} : { coversObjective }) });

function judge(calls: TurnToolCall[], extra: Partial<Parameters<typeof judgeTurn>[0]> = {}) {
  return judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, ...extra });
}
const kindOpts = (memorySave = false) => ({ memorySave, isConditional: (c: string) => conditionalMutationDirective(c) !== null });

describe('judgeTurn (B)', () => {
  it('the outcome states live in the domain, separate from the lifecycle', () => {
    expect(TASK_OUTCOME_STATES).toEqual(['answered', 'verified', 'executed_unverified', 'partial', 'blocked', 'failed', 'unknown', 'awaiting_approval']);
  });

  it('a write_file that succeeded without a read-back is executed_unverified; the legacy verdict stays verified', () => {
    const j = judge([call('write_file', ok('Wrote D:/x/notes.txt'))]);
    expect(j.legacyVerdict).toBe('verified');
    expect(j.state).toBe('executed_unverified');
  });

  it('a PDF whose text was extracted is verified; one without extractable text is executed_unverified', () => {
    expect(judge([call('export_document_pdf', ok('PDF written', readBack(true)))]).state).toBe('verified');
    expect(judge([call('export_document_pdf', ok('PDF written', readBack()))]).state).toBe('executed_unverified');
  });

  it('a consequential call that started and never finished is unknown, never refused', () => {
    const j = judge([call('gmail_send_draft', undefined, 'running')]);
    expect(j.legacyVerdict).toBe('unverified');
    expect(j.state).toBe('unknown');
    expect(j.unknown).toEqual(['gmail_send_draft']);
    expect(j.reason).toMatch(/check before repeating/);
  });

  it('a declined approval with nothing performed is blocked', () => {
    const j = judge([call('memory_remember', err('The user declined this memory change. NOTHING was written.'))], { needs: ['memory'] });
    expect(j.state).toBe('blocked');
  });

  it('a withheld claim on an answer with no calls is failed', () => {
    expect(judge([], { requestKind: 'answer', withheldCount: 1 }).state).toBe('failed');
    expect(judge([], { requestKind: 'answer' }).state).toBe('answered');
  });

  it('memory saved but the requested reminder missing is partial', () => {
    const j = judge([call('memory_remember', ok('{"memoryId":"mem_1"}', readBack(true)))], { needs: ['memory', 'reminder'] });
    expect(j.state).toBe('partial');
    expect(j.cause).toBe('need_uncovered');
    expect(j.reason).toMatch(/no reminder was created/);
  });

  it('an action request answered with advice and no tool is failed (Rule J); asking the user is blocked', () => {
    expect(judge([]).state).toBe('failed');
    expect(judge([]).cause).toBe('advice_instead_of_action');
    expect(judge([], { asksOrDeclines: true }).state).toBe('blocked');
    expect(judge([], { workInProgress: true }).state).toBe('executed_unverified');
    expect(judge([], { otherWork: true }).state).toBe('executed_unverified');
  });

  it('a read-back that does not match turns a success into failed; the legacy verdict is unchanged', () => {
    const mismatch: CallVerification = { ok: false, coversObjective: false, checks: [{ name: 'time_as_requested', ok: false }], detail: 'STORED, BUT NOT AS ASKED: due 10:00, asked 09:00' };
    const j = judge([call('create_reminder', ok('Reminder created', mismatch))], { needs: ['reminder'] });
    expect(j.legacyVerdict).toBe('verified');
    expect(j.state).toBe('failed');
    expect(j.cause).toBe('verification_failed');
    expect(j.reason).toMatch(/STORED, BUT NOT AS ASKED/);
  });

  it('every write read back and covering the request is verified', () => {
    const j = judge([call('create_reminder', ok('Reminder created', readBack(true))), call('memory_remember', ok('{"memoryId":"m"}', readBack(true)))], { needs: ['reminder', 'memory'] });
    expect(j.state).toBe('verified');
    expect(j.verified).toEqual(['create_reminder', 'memory_remember']);
  });

  it('a check that ran and failed is a finding: performed, not a failed task', () => {
    const j = judge([call('run_checks', err('2 tests failed'))]);
    expect(j.legacyVerdict).toBe('attempted_failed');
    expect(j.state).toBe('executed_unverified');
  });

  it('no reply is failed', () => {
    expect(judge([], { unanswered: true }).state).toBe('failed');
  });

  it('each invocation counts: a finished reminder does not hide a second one that never reported back → unknown', () => {
    const calls: TurnToolCall[] = [
      { tool: 'create_reminder', status: 'running', callId: 'c1' },
      { tool: 'create_reminder', status: 'completed', callId: 'c1', result: ok('Reminder created', readBack(true)) },
      { tool: 'create_reminder', status: 'running', callId: 'c2' },
    ];
    const j = judge(calls, { needs: ['reminder'] });
    expect(j.state).toBe('unknown');
    expect(j.reason).toMatch(/1 call of create_reminder started and never reported back \(create_reminder did complete\)/);
    // Without call ids the same ledger pairs in order and gives the same answer.
    expect(judge(calls.map(({ callId, ...c }) => c), { needs: ['reminder'] }).state).toBe('unknown');
  });

  it('an unknown consequential outcome outranks a missing reply', () => {
    expect(judge([{ tool: 'gmail_send_draft', status: 'running', callId: 'x' }], { unanswered: true }).state).toBe('unknown');
  });

  it('each invocation counts: one memory write failed and one succeeded is partial, not verified', () => {
    const calls: TurnToolCall[] = [
      { tool: 'memory_remember', status: 'running', callId: 'm1' },
      { tool: 'memory_remember', status: 'completed', callId: 'm1', result: err('NOT VERIFIED: memory_remember reported memory mem_ghost, but reading it back found no such memory; nothing is stored', { ok: false, checks: [{ name: 'row_exists', ok: false }], detail: 'memory mem_ghost was not found' }) },
      { tool: 'memory_remember', status: 'running', callId: 'm2' },
      { tool: 'memory_remember', status: 'completed', callId: 'm2', result: ok('{"memoryId":"mem_2"}', readBack(true)) },
    ];
    const j = judge(calls, { needs: ['memory'] });
    expect(j.legacyVerdict).toBe('verified');
    expect(j.state).toBe('partial');
    expect(j.reason).toMatch(/mem_ghost was not found/);
    const plainFail: TurnToolCall[] = [
      { tool: 'memory_remember', status: 'completed', callId: 'a', result: ok('{"memoryId":"mem_1"}', readBack(true)) },
      { tool: 'memory_remember', status: 'completed', callId: 'b', result: err('Could not store the fact') },
    ];
    expect(judge(plainFail, { needs: ['memory'] }).state).toBe('partial');
  });

  it('a producing step that failed and was redone successfully is recovered (T13), but a declined one is not', () => {
    // 1b review: recovery needs the same destination, so the redo names its file (this test relied on name-less recovery).
    const redo: TurnToolCall[] = [
      { tool: 'write_file', status: 'completed', callId: 'w1', args: { filePath: 'D:/x/a.txt' }, result: err('EACCES writing D:/x/a.txt') },
      { tool: 'write_file', status: 'completed', callId: 'w2', args: { filePath: 'D:/x/a.txt' }, result: ok('Wrote D:/x/a.txt') },
    ];
    expect(judge(redo).state).toBe('executed_unverified');
    const declined: TurnToolCall[] = [
      { tool: 'write_file', status: 'completed', callId: 'w1', args: { filePath: 'D:/x/b.txt' }, result: err('The user declined this write. Nothing was written.') },
      { tool: 'write_file', status: 'completed', callId: 'w2', args: { filePath: 'D:/x/b.txt' }, result: ok('Wrote D:/x/b.txt') },
    ];
    expect(judge(declined).state).toBe('partial');
  });
});

describe('classifyRequestKind (B, Rule J guard)', () => {
  it('Build 257: a hypothetical question is an answer, its verbs belong to the scenario', () => {
    expect(classifyRequestKind('If 3 printers print 3 pages in 3 minutes, how many minutes do 6 printers need to print 6 pages?')).toBe('answer');
    expect(classifyRequestKind('Suppose I export 40 photos a day, how many do I export in a week?')).toBe('answer');
    // An instruction stays an action, conditional or not.
    expect(classifyRequestKind('Print the report to D:\\out\\report.pdf.')).toBe('action');
    expect(classifyRequestKind('If 3 printers are free, print the report to D:\\out\\report.pdf.')).toBe('action');
  });

  const cases: Array<[string, 'action' | 'answer']> = [
    ['Could you remind me tomorrow at 09:00 to call the dentist?', 'action'],
    ['Remind me to call mom at 6pm', 'action'],
    ['Please set a reminder for 5 pm to take the bread out.', 'action'],
    ['How do I set a reminder in Windows 11?', 'answer'],
    ['Can I create a reminder from the lock screen?', 'answer'],
    ['Explain how to create a backup of my files.', 'answer'],
    ['What is the capital of France?', 'answer'],
    ['Write a haiku about rain.', 'answer'],
    ['Thanks for that. Please create notes.txt in D:\\work with the list.', 'action'],
    ['Send an email to anna@example.com and add the call to my calendar', 'action'],
    ['If the build fails, delete the dist folder.', 'answer'],
    ['Draft a reply to John, text only.', 'answer'],
    ["Send me a summary of today's news.", 'answer'],
    ['Send me the summary on my phone.', 'action'],
    ['Book a table for two at 8 pm.', 'action'],
  ];
  for (const [text, kind] of cases) it(`${kind}: ${text}`, () => expect(classifyRequestKind(text, kindOpts())).toBe(kind));

  it('an explicit memory-save request is an action that needs memory', () => {
    expect(classifyRequestKind('Remember that my dentist is Dr Rao.', kindOpts(true))).toBe('action');
    expect(requestNeeds('Remember that my dentist is Dr Rao.', kindOpts(true))).toEqual(['memory']);
  });

  it('"Note: …" needs an actual note (owner decision 2026-12-01, Build 240); a memory write does not cover it', () => {
    expect(requestNeeds('Note: the rice supplier delivers on Wednesdays', kindOpts(true))).toEqual(['note']);
    expect(judge([call('create_note', ok('Note created'))], { needs: ['note'] }).state).toBe('executed_unverified');
    const memoryOnly = judge([call('memory_remember', ok('{"memoryId":"mem_1"}'))], { needs: ['note'] });
    expect(memoryOnly.state).toBe('partial');
    expect(memoryOnly.reason).toMatch(/nothing was saved as a note/);
  });

  it('"Note that …" (no colon) is still kept by a note or by a memory write', () => {
    expect(requestNeeds('Note that the rice supplier delivers on Wednesdays', kindOpts(true))).toEqual(['note_or_memory']);
  });

  // P1 2026-12-01: everyday action phrasings that were classified 'answer', so Rule J never asked for the action.
  const everyday: Array<[string, string[]]> = [
    ['Jot down: buy printer toner on Friday', ['note']],
    ['Add to my notes: the plumber comes at 10', ['note']],
    ['Forget my seat preference.', ['forget']],
    ["Can you make sure I don't forget to call mum on Sunday at 6pm?", ['reminder']],
    ["Draft a reply to the latest email from the supplier. Don't send it.", []],
    ['Prepare a polite reply to that message from the landlord.', []],
    ['Turn D:\\sandbox\\expenses.csv into a PDF table.', []],
  ];
  for (const [text, needs] of everyday) {
    it(`action (everyday phrasing): ${text}`, () => {
      expect(classifyRequestKind(text, kindOpts())).toBe('action');
      expect(requestNeeds(text, kindOpts())).toEqual(needs);
    });
  }
  const controls = [
    'How do I add a reminder on an Android phone?',
    "What's the difference between a note and a reminder?",
    'Draft a reply I can paste into WhatsApp.',
    'Turn this paragraph into a bulleted list.',
    'Forget it, never mind.',
    "Forget that, let's talk about dinner.",
    'Forget about the meeting, it is cancelled.',
    'Just show me a reply to the latest email here in the chat.',
  ];
  for (const text of controls) it(`answer (control): ${text}`, () => expect(classifyRequestKind(text, kindOpts())).toBe('answer'));

  it('a reminder request needs a reminder; a how-to question about reminders needs nothing', () => {
    expect(requestNeeds('Could you remind me tomorrow at 09:00 to call the dentist?', kindOpts())).toEqual(['reminder']);
    expect(requestNeeds('How do I set a reminder in Windows 11?', kindOpts())).toEqual([]);
  });
});

describe('leadStatusLine with the judged state', () => {
  const base = { reply: 'Open the Clock app and add an alarm.', verdict: 'conversational', reason: 'no action', failed: [], refused: [], withheldCount: 0 };
  it('advice instead of action → NOT DONE first', () => {
    expect(leadStatusLine({ ...base, state: 'failed', cause: 'advice_instead_of_action', stateReason: 'no tool did it' })).toMatch(/^\*\*NOT DONE\*\* \(checked by Pandesh Core\): no tool did it\./);
  });
  it('unknown → OUTCOME UNKNOWN', () => {
    expect(leadStatusLine({ ...base, state: 'unknown', stateReason: 'gmail_send_draft started and never reported back' })).toMatch(/^\*\*OUTCOME UNKNOWN\*\*/);
  });
  it('an answer gets no line', () => {
    expect(leadStatusLine({ ...base, state: 'answered', cause: 'answered' })).toBeNull();
  });
});

describe('read-back verifiers (D)', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-verify-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  it('a memory id with no stored row is not verified', () => {
    const v = verifyMemoryWrite(db, 'memory_remember', '{"memoryId":"mem_ghost"}', 'my dentist is Dr Rao');
    expect(v.ok).toBe(false);
    expect(v.detail).toMatch(/found no such memory/);
  });

  it('a stored, active row holding the value is verified and covers the request', () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'm' });
    const msg = appendMessage(db, conv.id, { role: 'user', content: 'Remember that my dentist is Dr Rao.', actor: 'user' });
    const r = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'user_fact', predicate: 'preference_or_fact', value: 'my dentist is Dr Rao', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const v = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: r.memory.id }), 'my dentist is Dr Rao', 'my dentist is Dr Rao.');
    expect(v).toMatchObject({ ok: true, coversObjective: true });
    // Persistence: the row must hold what the call wrote.
    expect(verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: r.memory.id }), 'my car is blue', null)).toMatchObject({ ok: false });
    // No stated fact to compare with: persisted, but coverage is not judged (never verified).
    expect(verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: r.memory.id }), 'my dentist is Dr Rao', null).coversObjective).toBeUndefined();
  });

  it('coverage is judged against the person\'s words, not the model\'s value: "dentist" does not cover "my dentist is Dr. Sharma"', () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'm' });
    const msg = appendMessage(db, conv.id, { role: 'user', content: 'Remember that my dentist is Dr. Sharma.', actor: 'user' });
    const fragment = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'user_fact', predicate: 'preference_or_fact', value: 'dentist', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const v = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: fragment.memory.id }), 'dentist', 'my dentist is Dr. Sharma.');
    expect(v).toMatchObject({ ok: true, coversObjective: false });
    expect(v.detail).toMatch(/STORED, BUT NOT AS ASKED/);
    expect(judge([call('memory_remember', ok('{}', v))], { needs: ['memory'] }).state).toBe('failed');
    const exact = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'dentist', predicate: 'is', value: 'My dentist is Dr. Sharma', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const good = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: exact.memory.id }), 'My dentist is Dr. Sharma', 'my dentist is Dr. Sharma.');
    expect(good).toMatchObject({ ok: true, coversObjective: true });
    expect(judge([call('memory_remember', ok('{}', good))], { needs: ['memory'] }).state).toBe('verified');
  });

  it('overlap alone never establishes coverage: a flipped negation or a wrong number is not covered; an extra name or number is not verified', () => {
    // Polarity.
    expect(coversRequest("I don't like coffee", 'likes coffee')).toBe(false);
    expect(coversRequest("I don't like coffee", 'does not like coffee')).toBe(true);
    expect(coversRequest('I like coffee', 'does not like coffee')).toBe(false);
    expect(coversRequest('Ich mag keinen Kaffee', 'mag Kaffee')).toBe(false);
    // A wrong value.
    expect(coversRequest('my locker is 12', 'locker 21')).toBe(false);
    // A value or name the person never said: cannot be confirmed → undefined (executed_unverified, never verified).
    expect(coversRequest('my locker is 12', 'locker 12 or 21')).toBeUndefined();
    expect(coversRequest('my dentist is Dr. Sharma', 'my dentist is Dr. Sharma, recommended by Priya')).toBeUndefined();
    // The exact fact still covers.
    expect(coversRequest('my locker is 12', 'my locker is 12')).toBe(true);
    expect(coversRequest('my dentist is Dr. Sharma', 'My dentist is Dr. Sharma')).toBe(true);
    // Reminder subject: same rules; the reminder's time in its title is not an extra value.
    const tz = 'Europe/Berlin';
    const now = Date.now();
    const at = (resolveTimeExpression('tomorrow at 09:00', now, tz) as { utc: string }).utc;
    const negated = 'Remind me tomorrow at 09:00 not to call the dentist';
    const r1 = createReminder(db, { title: 'Call the dentist', dueAt: at, timezone: tz });
    expect(verifyReminder(db, r1.id, { title: r1.title, dueAt: r1.dueAt }, reminderObjective(negated, now, tz), reminderSubject(negated))).toMatchObject({ ok: false, coversObjective: false });
    const plain = 'Remind me tomorrow at 09:00 to call the dentist';
    const r2 = createReminder(db, { title: 'Call the dentist at 09:00', dueAt: at, timezone: tz });
    expect(verifyReminder(db, r2.id, { title: r2.title, dueAt: r2.dueAt }, reminderObjective(plain, now, tz), reminderSubject(plain))).toMatchObject({ ok: true, coversObjective: true });
    const r3 = createReminder(db, { title: 'Call the dentist about invoice 4471', dueAt: at, timezone: tz });
    const extra = verifyReminder(db, r3.id, { title: r3.title, dueAt: r3.dueAt }, reminderObjective(plain, now, tz), reminderSubject(plain));
    expect(extra.ok).toBe(true);
    expect(extra.coversObjective).toBeUndefined();
  });

  it('overlap never verifies: only exact content words both ways (with deterministic equivalences) do', () => {
    // A different word in the stored value, no name/number/negation to trip: not verified, not failed.
    expect(coversRequest('My favorite color is blue', 'Favorite color is red')).toBeUndefined();
    expect(coversRequest('Call dentist to cancel appointment', 'Call dentist to confirm appointment')).toBeUndefined();
    // A reworded value with an extra word: not verified.
    expect(coversRequest('I prefer tea', 'prefers green tea')).toBeUndefined();
    // The exact fact, and deterministic equivalences only (case, punctuation, plural/possessive -s, prefer/prefers).
    expect(coversRequest('My favorite color is blue', 'my favorite color is Blue.')).toBe(true);
    expect(coversRequest('I prefer tea', 'prefers tea')).toBe(true);
    expect(coversRequest("my sister's birthday card", 'Sister birthday cards')).toBe(true);
    expect(coversRequest('the spare key is in the box', 'spare keys in the boxes')).toBe(true);
    // Known inflections only: a shared prefix is not equivalence (different states / different words).
    expect(coversRequest('the invoice needs to be approved', 'invoice needs to be approve')).toBeUndefined();
    expect(coversRequest('remember to approve the invoice', 'approved the invoice')).toBeUndefined();
    expect(coversRequest('my focus is career', 'my focus is care')).toBeUndefined();
    expect(coversRequest('my wifi pass is on the fridge', 'my wifi password is on the fridge')).toBeUndefined();
    // "Remember that my dentist is Dr. Sharma" stored as subject dentist / value "Dr. Sharma".
    expect(coversRequest('my dentist is Dr. Sharma', 'dentist is Dr. Sharma', new Set(), 'Dr. Sharma')).toBe(true);
  });

  it('through the memory read-back: subject dentist / value "Dr. Sharma" is verified; "red" for "blue" is executed_unverified', () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'm' });
    const msg = appendMessage(db, conv.id, { role: 'user', content: 'Remember that my dentist is Dr. Sharma.', actor: 'user' });
    const split = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'dentist', predicate: 'is', value: 'Dr. Sharma', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const v = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: split.memory.id }), 'Dr. Sharma', 'my dentist is Dr. Sharma.');
    expect(v).toMatchObject({ ok: true, coversObjective: true });
    const red = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'favorite color', predicate: 'is', value: 'Favorite color is red', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const vr = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: red.memory.id }), 'Favorite color is red', 'My favorite color is blue');
    expect(vr.ok).toBe(true);
    expect(vr.coversObjective).toBeUndefined();
    expect(judge([call('memory_remember', ok('{}', vr))], { needs: ['memory'] }).state).toBe('executed_unverified');
  });

  it('through the memory read-back: "I don\'t like coffee" stored as "likes coffee" is not verified', () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'm' });
    const msg = appendMessage(db, conv.id, { role: 'user', content: "Remember that I don't like coffee.", actor: 'user' });
    const r = rememberMemory(db, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'user_fact', predicate: 'preference_or_fact', value: 'likes coffee', sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
    const v = verifyMemoryWrite(db, 'memory_remember', JSON.stringify({ memoryId: r.memory.id }), 'likes coffee', "I don't like coffee.");
    expect(v.coversObjective).toBe(false);
    expect(judge([call('memory_remember', ok('{}', v))], { needs: ['memory'] }).state).toBe('failed');
  });

  it('Build 257: a bare hour, other clauses and "don\'t forget to" phrasing do not fail a correct reminder', () => {
    const tz = 'Europe/Berlin';
    const now = Date.now();
    // "at 9" with no am/pm is the time, not a number the reminder must contain (routing qualification 2026-12-03, every-01).
    const bare = 'Remind me tomorrow at 9 to call the dentist.';
    expect(reminderSubject(bare)).toMatch(/^call the dentist/);
    const at = (resolveTimeExpression('tomorrow at 09:00', now, tz) as { utc: string }).utc;
    const r = createReminder(db, { title: 'Call the dentist', body: 'Call the dentist', dueAt: at, timezone: tz });
    expect(verifyReminder(db, r.id, { title: r.title, dueAt: r.dueAt }, null, reminderSubject(bare)).coversObjective).not.toBe(false);
    expect(coversRequest(reminderSubject(bare)!, 'Call the dentist')).toBe(true);
    // Other clauses of the sentence are not the subject, and "Don't forget to …" is not a negation (multi-03).
    const multi = 'Check my reminders, then add one for today at 6 pm to water the plants.';
    expect(reminderSubject(multi)).toMatch(/^water the plants/);
    const r2 = createReminder(db, { title: 'water the plants', body: "Don't forget to water your plants.", dueAt: at, timezone: tz });
    const v2 = verifyReminder(db, r2.id, { title: r2.title, dueAt: r2.dueAt }, null, reminderSubject(multi));
    expect(v2.ok).toBe(true);
    expect(v2.checks.find((c) => c.name === 'content_as_requested')?.ok).toBe(true);
    // A real negation before "to" is kept: "not to call the dentist" still contradicts "Call the dentist".
    const negated = 'Remind me tomorrow at 9 not to call the dentist';
    expect(reminderSubject(negated)).toMatch(/^not call the dentist/);
    expect(verifyReminder(db, r.id, { title: r.title, dueAt: r.dueAt }, null, reminderSubject(negated)).coversObjective).toBe(false);
  });

  it('a reminder at the right time with an unrelated title is not verified; the reminder is kept', () => {
    const tz = 'Europe/Berlin';
    const now = Date.now();
    const at = (resolveTimeExpression('tomorrow at 09:00', now, tz) as { utc: string }).utc;
    const request = 'Could you remind me tomorrow at 09:00 to call the dentist?';
    const wrong = createReminder(db, { title: 'Buy milk', dueAt: at, timezone: tz });
    const v = verifyReminder(db, wrong.id, { title: wrong.title, dueAt: wrong.dueAt }, reminderObjective(request, now, tz), reminderSubject(request));
    // No hard contradiction (no name, number or negation): not verified → executed_unverified, never failed.
    expect(v.ok).toBe(true);
    expect(v.coversObjective).toBeUndefined();
    expect(judge([call('create_reminder', ok('Reminder created', v))], { needs: ['reminder'] }).state).toBe('executed_unverified');
    const right = createReminder(db, { title: 'Call the dentist', dueAt: at, timezone: tz });
    expect(verifyReminder(db, right.id, { title: right.title, dueAt: right.dueAt }, reminderObjective(request, now, tz), reminderSubject(request))).toMatchObject({ ok: true, coversObjective: true });
    // The right content but no time named in the request: coverage of WHEN cannot be judged → not verified.
    expect(verifyReminder(db, right.id, { title: right.title, dueAt: right.dueAt }, null, reminderSubject('Remind me to call the dentist')).coversObjective).toBeUndefined();
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM everyday_reminders')?.n).toBe(2);
  });

  it('the requested reminder time is read only when it is unambiguous', () => {
    const tz = 'Europe/Berlin';
    const now = Date.parse('2026-12-01T08:00:00Z');
    expect(reminderObjective('Could you remind me tomorrow at 09:00 to call the dentist?', now, tz)).toMatchObject({ kind: 'instant', utc: '2026-12-02T08:00:00.000Z' });
    expect(reminderObjective('Remind me to call mom at 6pm', now, tz)).toMatchObject({ kind: 'wall_time', hm: '18:00' });
    expect(reminderObjective('Remind me in 20 minutes to check the oven', now, tz)).toMatchObject({ kind: 'instant', utc: '2026-12-01T08:20:00.000Z' });
    expect(reminderObjective('Remind me 10 minutes before the 15:00 meeting', now, tz)).toBeNull();
    expect(reminderObjective('Remind me at 9:00 and at 17:00', now, tz)).toBeNull();
    expect(reminderObjective('Remind me to call the dentist', now, tz)).toBeNull();
  });

  it('a reminder stored at another time than asked is reported and never removed', () => {
    const tz = 'Europe/Berlin';
    const now = Date.now();
    const tomorrow = (resolveTimeExpression('tomorrow at 10:00', now, tz) as { utc: string }).utc;
    const r = createReminder(db, { title: 'Call the dentist', dueAt: tomorrow, timezone: tz });
    const v = verifyReminder(db, r.id, { title: r.title, dueAt: r.dueAt }, reminderObjective('Remind me tomorrow at 09:00 to call the dentist', now, tz));
    expect(v).toMatchObject({ ok: false, coversObjective: false });
    expect(v.detail).toMatch(/^STORED, BUT NOT AS ASKED/);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM everyday_reminders')?.n).toBe(1);
    const right = verifyReminder(db, r.id, { title: r.title, dueAt: r.dueAt }, reminderObjective('Remind me tomorrow at 10:00 to call the dentist', now, tz), reminderSubject('Remind me tomorrow at 10:00 to call the dentist'));
    expect(right).toMatchObject({ ok: true, coversObjective: true });
  });
});

describe('a request that only wants a web page opened', () => {
  it.each([
    'Open the Wikipedia page about bamboo in your browser and tell me its first sentence.',
    'Open https://example.com',
    'open example.com and read it to me',
    'Open the BBC website and tell me the top story',
  ])('is done once the page is open: %s', (text) => { expect(onlyOpensAWebPage(text)).toBe(true); });
  it.each([
    'Open the page and download the PDF',
    'Open the site and save the prices to prices.csv',
    'Open google.com, then book me a table',
    'Open the website and send the form',
    'Open the site and remind me at 5 to read it',
    'Open an issue on the GitHub page',
    'Open Notepad',
    'Open my project folder',
    'Create a web page and open it in the browser',
    'What is on the BBC page?',
  ])('needs more, or is something else: %s', (text) => { expect(onlyOpensAWebPage(text)).toBe(false); });
});
