import { describe, expect, it } from 'vitest';
import { coreLogLine, formatMissionOutcome, formatTurnVerdict, logToken } from '../runtime/outcomeLog';

const parse = (line: string) => Object.fromEntries(line.split(' ').map((p) => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)]; }));

describe('turn and mission outcome log lines (Build 326)', () => {
  it('formats one turn_verdict line in the core.log key=value style', () => {
    const body = formatTurnVerdict({ attemptId: 'att_1', verdict: 'verified', judged: 'completed', receipt: 'VERIFIED', kind: 'action', performed: 2, failed: 1, refused: 0, model: 'qwen4:35b', engine: 'ollama' });
    const line = coreLogLine('2026-12-16T10:00:00.000Z', body);
    expect(line).toMatch(/^\[karkedikha-core 2026-12-16T10:00:00\.000Z\] attemptId=att_1 stage=turn_verdict /);
    expect(parse(body)).toEqual({ attemptId: 'att_1', stage: 'turn_verdict', verdict: 'verified', judged: 'completed', receipt: 'VERIFIED', kind: 'action', performed: '2', failed: '1', refused: '0', model: 'qwen4:35b', engine: 'ollama' });
  });
  it('formats one mission_outcome line with step counts', () => {
    const body = formatMissionOutcome({ missionId: 'mis_1', status: 'completed_with_issues', steps: [{ status: 'succeeded' }, { status: 'succeeded' }, { status: 'unverified' }, { status: 'failed' }, { status: 'skipped' }, { status: 'pending' }] });
    expect(parse(body)).toEqual({ missionId: 'mis_1', stage: 'mission_outcome', status: 'completed_with_issues', steps: '6', succeeded: '2', failed: '1', unverified: '1', skipped: '1' });
  });
  it('hostile input cannot break the key=value format', () => {
    const body = formatTurnVerdict({ attemptId: 'a b\nc=d', verdict: 'x y', judged: 'k=v\r\nstage=evil', receipt: 'a\tb', kind: '', performed: Number.NaN, failed: -3, refused: 2.7, model: 'my model\nstage=turn_verdict=1', engine: 'o=l lama' });
    expect(body).not.toMatch(/[\r\n\t]/);
    const fields = body.split(' ');
    expect(fields).toHaveLength(11);
    for (const f of fields) expect(f.split('=')).toHaveLength(2);
    const p = parse(body);
    expect(p.stage).toBe('turn_verdict');
    expect(p.performed).toBe('0'); expect(p.failed).toBe('0'); expect(p.refused).toBe('2');
    expect(p.kind).toBe('-');
    const m = formatMissionOutcome({ missionId: 'm 1\n', status: 'a=b c', steps: [] });
    expect(m.split(' ').every((f) => f.split('=').length === 2)).toBe(true);
    expect(coreLogLine('2026\n', 'x=1')).not.toMatch(/\n/);
    expect(logToken('x'.repeat(500)).length).toBe(80);
  });
});
