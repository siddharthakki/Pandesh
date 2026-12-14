import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPLORATION_LIMIT, ProgressGuard, normalizedSignature, type ProgressGuardOptions } from '../runtime/progressGuard';
import { judgeTurn } from '../runtime/turnOutcome';

const READ = /^(?:read_file|list_directory|search_files|fake_read)$/;
const guard = (o: Partial<ProgressGuardOptions> = {}) => new ProgressGuard({ isReadOnly: (t) => READ.test(t), isMutation: (t) => /^(?:write_file|move_file)$/.test(t), ...o });

describe('normalizedSignature', () => {
  it('ignores key order, surrounding spaces and repeated whitespace; tool name case', () => {
    expect(normalizedSignature('Run_Checks', { b: ' npm  test ', a: 1 })).toBe(normalizedSignature('run_checks', { a: 1, b: 'npm test' }));
    expect(normalizedSignature('read_file', { path: 'a' })).not.toBe(normalizedSignature('read_file', { path: 'b' }));
  });
});

describe('identical failure', () => {
  it('ends the turn at the third failure of the same call; a different argument starts again', () => {
    const g = guard();
    expect(g.before('run_checks', { command: 'x' })).toEqual({});
    expect(g.after('run_checks', { command: 'x' }, { failed: true })).toEqual({});
    expect(g.before('run_checks', { command: 'x' }).stop).toBeUndefined(); // 2nd attempt (a repeat Pi refuses counts as a failure)
    const third = g.before('run_checks', { command: 'x' });
    expect(third.stop).toMatchObject({ cause: 'progress_guard_identical_failure' });
    expect(third.stop?.reason).toMatch(/failed 3 times/);
    expect(g.before('read_file', { path: 'other' }).refuse).toMatch(/turn was stopped/); // nothing else runs after a stop
  });
  it('counts real executions too', () => {
    const g = guard();
    for (let i = 0; i < 2; i++) { g.before('t', { a: 1 }); g.after('t', { a: 1 }, { failed: true }); }
    expect(g.after('t', { a: 1 }, { failed: true }).stop?.cause).toBe('progress_guard_identical_failure');
  });
  it('a write clears the failure memory (the fix may make the same call work)', () => {
    const g = guard();
    g.before('run_checks', { c: 1 }); g.after('run_checks', { c: 1 }, { failed: true });
    g.before('run_checks', { c: 1 });
    g.before('write_file', { p: 1 }); g.after('write_file', { p: 1 }, { failed: false });
    expect(g.before('run_checks', { c: 1 })).toEqual({});
    expect(g.stop).toBeNull();
  });
});

describe('no progress', () => {
  it('refuses the 3rd repeat once with a message, ends the turn at the 6th', () => {
    const g = guard();
    expect(g.before('run_command', { c: 'x' })).toEqual({}); // new
    const seen: Array<ReturnType<ProgressGuard['before']>> = [];
    for (let i = 0; i < 6; i++) seen.push(g.before('run_command', { c: 'x' }));
    expect(seen[0]).toEqual({});
    expect(seen[1]).toEqual({});
    expect(seen[2].refuse).toMatch(/you are repeating/);
    expect(seen[3]).toEqual({}); // told once, not on every call
    expect(seen[5].stop).toMatchObject({ cause: 'progress_guard_no_progress' });
  });
  it('a new signature starts the count again; so does a write', () => {
    const g = guard();
    g.before('read_file', { p: 'a' });
    for (let i = 0; i < 5; i++) g.before('read_file', { p: 'a' });
    expect(g.stop).toBeNull();
    g.before('read_file', { p: 'b' }); // new information
    for (let i = 0; i < 5; i++) expect(g.before('read_file', { p: 'b' }).stop).toBeUndefined();
    g.before('write_file', { p: 'a' }); g.after('write_file', { p: 'a' }, { failed: false });
    for (let i = 0; i < 5; i++) expect(g.before('read_file', { p: 'a' }).stop).toBeUndefined();
  });
  it('alternating between two known calls is still no progress', () => {
    const g = guard();
    g.before('read_file', { p: 'a' }); g.before('read_file', { p: 'b' });
    let stop;
    for (let i = 0; i < 12 && !stop; i++) stop = g.before('read_file', { p: i % 2 ? 'a' : 'b' }).stop;
    expect(stop?.cause).toBe('progress_guard_no_progress');
  });
});

describe('exploration budget', () => {
  it('notes halfway and ends the turn at 16 read-only calls with no change', () => {
    const g = guard();
    const notes: string[] = [];
    let stop;
    for (let i = 0; i < 40 && !stop; i++) {
      g.before('read_file', { p: `f${i}` });
      const v = g.after('read_file', { p: `f${i}` }, { failed: false });
      if (v.note) notes.push(v.note);
      stop = v.stop;
    }
    expect(DEFAULT_EXPLORATION_LIMIT).toBe(16);
    expect(stop?.cause).toBe('progress_guard_exploration');
    expect(stop?.reason).toMatch(/^16 read-only calls/);
    expect(notes).toHaveLength(1);
  });
  it('is configurable', () => {
    const g = guard({ explorationLimit: 40 });
    let stop;
    for (let i = 0; i < 39; i++) { g.before('read_file', { p: `f${i}` }); stop = g.after('read_file', { p: `f${i}` }, { failed: false }).stop; }
    expect(stop).toBeUndefined();
  });
  it('a legitimate long task is never stopped: 20 distinct reads with plan updates, then a write, then more reads', () => {
    const g = guard();
    for (let i = 0; i < 60; i++) {
      if (i % 8 === 7) { g.before('update_plan', { n: i }); expect(g.after('update_plan', { n: i }, { failed: false }).stop).toBeUndefined(); continue; }
      g.before('read_file', { p: `f${i}` });
      expect(g.after('read_file', { p: `f${i}` }, { failed: false }).stop).toBeUndefined();
    }
    for (let i = 0; i < 8; i++) { g.before('search_files', { q: `q${i}` }); expect(g.after('search_files', { q: `q${i}` }, { failed: false }).stop).toBeUndefined(); }
    g.before('write_file', { p: 'out' }); g.after('write_file', { p: 'out' }, { failed: false });
    for (let i = 0; i < 15; i++) { g.before('read_file', { p: `g${i}` }); expect(g.after('read_file', { p: `g${i}` }, { failed: false }).stop).toBeUndefined(); }
    expect(g.stop).toBeNull();
  });
  it('failed reads and asking for tools do not count as exploration', () => {
    const g = guard();
    for (let i = 0; i < 30; i++) { g.before('request_tools', { g: i }); expect(g.after('request_tools', { g: i }, { failed: false })).toEqual({}); }
    expect(g.stop).toBeNull();
  });
});

describe('bounded and idle', () => {
  it('remembers at most maxSignatures and never throws on 5000 distinct calls', () => {
    const g = guard({ maxSignatures: 64, explorationLimit: 1_000_000 });
    for (let i = 0; i < 5000; i++) { g.before('read_file', { p: `f${i}` }); g.after('read_file', { p: `f${i}` }, { failed: false }); }
    // @ts-expect-error private, inspected on purpose
    expect(g.seen.size).toBeLessThanOrEqual(64);
  });
  it('200 evaluations of neutral calls change nothing', () => {
    const g = guard();
    const before = JSON.stringify([g.currentRevision, g.stop]);
    for (let i = 0; i < 200; i++) { expect(g.before('calculate', { e: i })).toEqual({}); expect(g.after('calculate', { e: i }, { failed: false })).toEqual({}); }
    expect(JSON.stringify([g.currentRevision, g.stop])).toBe(before);
  });
});

describe('the judged outcome of a guarded turn', () => {
  it('judgeTurn reports the guard cause, as failed, or partial when something was done', () => {
    const base = { unanswered: false, requestKind: 'action' as const, asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, legacy: { verdict: 'conversational' as const, reason: '', performed: [], refused: [], failed: [] } };
    const stop = { tool: 'progress_guard', status: 'failed', args: { cause: 'progress_guard_no_progress', reason: 'the same call was repeated 6 times' }, result: { isError: true } };
    expect(judgeTurn({ ...base, calls: [stop] })).toMatchObject({ state: 'failed', cause: 'progress_guard_no_progress' });
    const wrote = { tool: 'write_file', status: 'completed', args: { path: 'a.txt' }, result: { content: [{ type: 'text', text: 'ok' }] } };
    expect(judgeTurn({ ...base, calls: [wrote, stop] })).toMatchObject({ state: 'partial', cause: 'progress_guard_no_progress' });
  });
});
