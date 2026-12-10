/** Workflow reuse: a routine the user taught once is stated in a later request's turn (no model, no recall call). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { appendMessage, createConversation } from '../domain/conversations';
import { rememberMemory } from '../domain/memory';
import { requestTriggers, taughtRoutinesFact, teachingRoutineFact, teachingTrigger, triggerShape } from '../domain/taughtRoutines';

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function teach(subject: string, value: string, memoryType: 'procedural' | 'user' = 'procedural', scopeType: 'user' | 'project' = 'user') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const msg = appendMessage(db, conv.id, { role: 'user', content: value, actor: 'test' }) as { id: string };
  rememberMemory(db, { memoryType, scopeType, scopeId: scopeType === 'user' ? 'user_profile' : 'Bakery', subject, predicate: 'steps', value, sensitivity: 'internal', sourceConversationId: conv.id, sourceMessageId: msg.id, actor: 'test' });
}
const STEPS = 'read data\X.csv, write reports\X-weekly.md with four lines: title, Total, Average, Max';

describe('trigger matching', () => {
  it('splits a trigger phrase into fixed words and a variable part', () => {
    expect(triggerShape('weekly report for X')).toEqual({ fixed: ['weekly', 'report', 'for'], variable: true });
    expect(triggerShape('when I say good morning briefing')).toEqual({ fixed: ['good', 'morning', 'briefing'], variable: false });
  });
  it('needs every fixed word in order, and something for the variable part', () => {
    expect(requestTriggers('weekly report for X', 'weekly report for south')).toBe(true);
    expect(requestTriggers('weekly report for X', 'Please do the weekly report for south now')).toBe(true);
    expect(requestTriggers('weekly report for X', 'weekly report for')).toBe(false);
    expect(requestTriggers('weekly report for X', 'what is a report')).toBe(false);
    expect(requestTriggers('report', 'report')).toBe(false); // one common word is not a trigger
  });
});

describe('taughtRoutinesFact', () => {
  it('states the stored routine when a later request triggers it', () => {
    teach('weekly report for X', STEPS);
    const fact = taughtRoutinesFact(db, 'weekly report for south');
    expect(fact).toMatch(/ROUTINES THE USER TAUGHT YOU/);
    expect(fact?.toLowerCase()).toContain('weekly report for x');
    expect(fact).toContain('reports\X-weekly.md');
  });
  it('says nothing for an unrelated request, an empty one, or a very long one', () => {
    teach('weekly report for X', STEPS);
    expect(taughtRoutinesFact(db, 'what is the weather')).toBeNull();
    expect(taughtRoutinesFact(db, '')).toBeNull();
    expect(taughtRoutinesFact(db, 'weekly report for south ' + 'x'.repeat(700))).toBeNull();
  });
  it('only uses procedural memories in the user scope', () => {
    teach('weekly report for X', STEPS, 'user'); // an ordinary fact with a matching subject
    teach('monthly report for X', STEPS, 'procedural', 'project'); // a project-scope routine is not the user\'s routine
    expect(taughtRoutinesFact(db, 'weekly report for south')).toBeNull();
    expect(taughtRoutinesFact(db, 'monthly report for south')).toBeNull();
  });
  it('is read-only: asking many times writes nothing', () => {
    teach('weekly report for X', STEPS);
    const count = () => (db.all<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')[0]?.n ?? 0);
    const before = count();
    for (let i = 0; i < 200; i++) taughtRoutinesFact(db, 'weekly report for south');
    expect(count()).toBe(before);
  });
});

describe('teaching a routine', () => {
  const teach = 'Here is a routine I want you to learn. When I say "weekly report for X": read X.csv, then write X-weekly.md with four lines. Do it now for X = north.';
  it('recognises a teaching message and names the trigger', () => {
    expect(teachingTrigger(teach)).toBe('weekly report for X');
    expect(teachingRoutineFact(teach)).toContain("memory_remember");
    expect(teachingRoutineFact(teach)).toContain('subject "weekly report for X"');
  });
  it('is silent for the later request and for ordinary messages', () => {
    expect(teachingRoutineFact('weekly report for south')).toBeNull();
    expect(teachingRoutineFact('What do you do when I say "hello" to you in the morning? Just curious about it today.')).toBeNull();
    expect(teachingRoutineFact('Please summarise this file for me')).toBeNull();
  });
});
