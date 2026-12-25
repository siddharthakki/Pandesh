import { describe, expect, it } from 'vitest';
import { StuckRuns } from '../runtime/stuckRun';

const run = (s: StuckRuns, command: string, failed: boolean, text = 'Check failed. Exit code 1.\nAssertionError: open edge in box.stl') => s.after('run_checks', { command }, failed, text);
const write = (s: StuckRuns) => s.after('write_file', { filePath: 'make_boxes.py' }, false, 'Successfully wrote file');

describe('a program that keeps failing', () => {
  it('is let be once; the second time the cause comes first, from the third on a simpler way', () => {
    const s = new StuckRuns();
    expect(run(s, 'python make_boxes.py', true)).toBe(''); expect(s.stuck).toBe(true);
    write(s); expect(run(s, 'python make_boxes.py && dir box.stl lid.stl', true)).toMatch(/make_boxes\.py has failed twice now[\s\S]*print exactly what it found/);
    write(s); expect(run(s, 'python C:\\work\\make_boxes.py', true)).toMatch(/failed 3 times[\s\S]*simpler way/);
    write(s); expect(run(s, 'python make_boxes.py', false, 'ok')).toBe(''); expect(s.stuck).toBe(false);
    write(s); expect(run(s, 'python make_boxes.py', true)).toBe('');
  });
  it('counts neither a run without a change, nor another program, nor a card that was declined', () => {
    const s = new StuckRuns();
    run(s, 'node a.mjs', true); expect(run(s, 'node a.mjs', true)).toBe('');
    write(s); expect(run(s, 'node b.mjs', true)).toBe('');
    write(s); expect(run(s, 'node a.mjs', true, 'You declined this command. Nothing was run.')).toBe('');
    expect(s.after('read_file', { path: 'x' }, true, 'no such file')).toBe('');
    expect(StuckRuns.programOf('npm test')).toBe('npm test');
  });
});
