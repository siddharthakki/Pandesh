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

describe('a write that Core held back', () => {
  it('is no failure: the same call is made again, although Core put the whole new text into its arguments meanwhile', () => {
    const g = guard();
    const asked = () => ({ filePath: 'game.js', find: '  let a = 1;\n  show();', replace: '  show();' });
    // The same words with another indentation were not found: that is another call.
    g.before('write_file', { ...asked(), find: '   let a = 1;\n   show();' }); g.after('write_file', { ...asked(), find: '   let a = 1;\n   show();' }, { failed: true });
    g.before('write_file', asked());
    expect(g.after('write_file', { ...asked(), content: 'the whole file' }, { failed: true, heldBack: true })).toEqual({});
    expect(g.before('write_file', asked())).toEqual({});
    g.after('write_file', { ...asked(), content: 'the whole file' }, { failed: false });
    expect(g.stop).toBeNull();
  });
  it('still ends when it is held back again and again', () => {
    const g = guard();
    let stopped = false;
    for (let i = 0; i < 20 && !stopped; i++) { stopped = Boolean(g.before('write_file', { filePath: 'a', content: 'x' }).stop); if (!stopped) g.after('write_file', { filePath: 'a', content: 'x' }, { failed: true, heldBack: true }); }
    expect(stopped).toBe(true);
  });
});

describe('identical failure', () => {
  it('ends the turn at the third failure of the same call; refused repeats count once each', () => {
    const g = guard();
    expect(g.before('run_checks', { command: 'x' })).toEqual({});
    expect(g.after('run_checks', { command: 'x' }, { failed: true })).toEqual({});
    expect(g.before('run_checks', { command: 'x' }).stop).toBeUndefined(); // 2nd attempt: another guard refuses it (no after)
    const third = g.before('run_checks', { command: 'x' }); // 1 failure + the refused 2nd + this 3rd
    expect(third.stop).toMatchObject({ cause: 'progress_guard_identical_failure' });
    expect(third.stop?.reason).toBe('run_checks failed 1 time with the same arguments, and 2 more identical attempts were refused');
    expect(g.before('read_file', { path: 'other' }).refuse).toMatch(/turn was stopped/); // nothing else runs after a stop
  });
  it('REVIEW 2026-12-14: two executed failures are reported as two, never three', () => {
    const g = guard();
    for (let i = 0; i < 2; i++) { expect(g.before('t', { a: 1 }).stop).toBeUndefined(); expect(g.after('t', { a: 1 }, { failed: true }).stop).toBeUndefined(); }
    expect(g.stop).toBeNull();
    const third = g.before('t', { a: 1 }); // a third identical attempt after two real failures is not run
    expect(third.stop?.cause).toBe('progress_guard_identical_failure');
    expect(third.stop?.reason).toBe('t failed 2 times with the same arguments, and 1 more identical attempt was refused');
  });
  it('three executed failures (a guard limit above the attempts) are reported as three', () => {
    const g = guard({ identicalFailureLimit: 3 });
    g.before('t', { a: 2 }); g.after('t', { a: 2 }, { failed: true });
    g.before('t', { a: 2 }); g.after('t', { a: 2 }, { failed: true });
    // An engine that runs the call anyway (no before) reports the third failure from after() alone.
    expect(g.after('t', { a: 2 }, { failed: true }).stop?.reason).toBe('t failed 3 times with the same arguments');
  });
  it('REVIEW 2026-12-14: a failure then a success clears the streak; the call may fail again twice without a stop', () => {
    const g = guard();
    g.before('run_checks', { c: 1 }); g.after('run_checks', { c: 1 }, { failed: true });
    g.before('run_checks', { c: 1 }); g.after('run_checks', { c: 1 }, { failed: false });
    for (let i = 0; i < 2; i++) { expect(g.before('run_checks', { c: 1 }).stop).toBeUndefined(); expect(g.after('run_checks', { c: 1 }, { failed: true }).stop).toBeUndefined(); }
    expect(g.stop).toBeNull();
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
  const failedRead = (g: ProgressGuard, i: number) => { g.before('read_file', { p: `missing${i}` }); return g.after('read_file', { p: `missing${i}` }, { failed: true }); };
  it('reads of NEW targets are progress: 30 (or 300) distinct file reads never advance the count', () => {
    const g = guard();
    for (let i = 0; i < 300; i++) { g.before('read_file', { p: `f${i}.pdf` }); expect(g.after('read_file', { p: `f${i}.pdf` }, { failed: false })).toEqual({}); }
    expect(g.stop).toBeNull();
  });
  it('reads that add nothing advance it: notes halfway, ends the turn at 16 (failed reads of different files)', () => {
    const g = guard();
    const notes: string[] = [];
    let stop;
    for (let i = 0; i < 40 && !stop; i++) { const v = failedRead(g, i); if (v.note) notes.push(v.note); stop = v.stop; }
    expect(DEFAULT_EXPLORATION_LIMIT).toBe(16);
    expect(stop?.cause).toBe('progress_guard_exploration');
    expect(stop?.reason).toMatch(/^16 read-only calls added nothing new/);
    expect(notes).toHaveLength(1);
  });
  it('re-reading or re-listing the same target advances it (new targets in between do not reset it)', () => {
    const g = guard();
    g.before('list_directory', { p: '.' }); g.after('list_directory', { p: '.' }, { failed: false }); // new: progress
    let stop;
    for (let i = 0; i < 40 && !stop; i++) {
      g.before('read_file', { p: `new${i}` }); g.after('read_file', { p: `new${i}` }, { failed: false }); // progress
      stop = g.before('list_directory', { p: '.' }).stop; // the same listing again
      if (!stop) stop = g.after('list_directory', { p: '.' }, { failed: false }).stop;
    }
    expect(stop?.cause).toBe('progress_guard_exploration');
  });
  it('re-reading a target whose result keeps changing (polling a log) is new information, within a hard bound', () => {
    const g = guard();
    let stop;
    for (let i = 0; i < 40 && !stop; i++) {
      stop = g.before('read_file', { p: 'build.log' }).stop;
      if (!stop) stop = g.after('read_file', { p: 'build.log' }, { failed: false, fingerprint: `log ${i}` }).stop;
    }
    expect(stop).toBeUndefined();
    for (let i = 40; i < 400 && !stop; i++) {
      stop = g.before('read_file', { p: 'build.log' }).stop;
      if (!stop) stop = g.after('read_file', { p: 'build.log' }, { failed: false, fingerprint: `log ${i}` }).stop;
    }
    expect(stop?.cause).toBe('progress_guard_exploration');
    expect(stop?.reason).toMatch(/each returned something different/);
  });
  it('re-reading with an unchanged result still counts as exploration', () => {
    const g = guard();
    let stop;
    for (let i = 0; i < 40 && !stop; i++) {
      stop = g.before('read_file', { p: 'same.txt' }).stop;
      if (!stop) stop = g.after('read_file', { p: 'same.txt' }, { failed: false, fingerprint: 'same' }).stop;
    }
    expect(stop).toBeDefined();
  });
  it('is configurable', () => {
    const g = guard({ explorationLimit: 40 });
    let stop;
    for (let i = 0; i < 39; i++) stop = failedRead(g, i).stop;
    expect(stop).toBeUndefined();
  });
  it('a write or a plan update resets the count', () => {
    const g = guard();
    for (let i = 0; i < 15; i++) failedRead(g, i);
    g.before('update_plan', { n: 1 }); g.after('update_plan', { n: 1 }, { failed: false });
    for (let i = 20; i < 35; i++) expect(failedRead(g, i).stop).toBeUndefined();
    g.before('write_file', { p: 'o' }); g.after('write_file', { p: 'o' }, { failed: false });
    for (let i = 40; i < 55; i++) expect(failedRead(g, i).stop).toBeUndefined();
    expect(g.stop).toBeNull();
  });
  it('a legitimate long task is never stopped: 30 distinct reads, no plan update, then a write and an answer', () => {
    const g = guard();
    for (let i = 0; i < 30; i++) { g.before('read_file', { p: `doc${i}.pdf` }); expect(g.after('read_file', { p: `doc${i}.pdf` }, { failed: false }).stop).toBeUndefined(); }
    g.before('write_file', { p: 'summary.txt' }); g.after('write_file', { p: 'summary.txt' }, { failed: false });
    expect(g.stop).toBeNull();
  });
  it('asking for tools does not count as exploration', () => {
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
