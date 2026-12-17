/**
 * Build 331: a write's own read-back reaches the turn judge.
 * Calendar create through Core governed dispatch -> runConnectorTool's result shape -> judgeTurn.
 */
import { describe, expect, it } from 'vitest';
import { evaluateTurnOutcome, judgeTurn, verificationOf, type TurnToolCall } from '../runtime/turnOutcome';

function judged(result: unknown) {
  const calls: TurnToolCall[] = [{ tool: 'calendar_create_event', status: 'completed', callId: 'c1', args: { title: 'Team lunch' }, result }];
  return judgeTurn({
    calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0,
  });
}

const text = (t: string) => ({ content: [{ type: 'text', text: t }] });

describe('judgeTurn reads the connector read-back', () => {
  it('a calendar create that carries details.verification (ok, covers) is verified', () => {
    const j = judged({ ...text('{"verified":true}'), details: { verification: { ok: true, coversObjective: true, checks: [{ name: 'event_exists', ok: true }, { name: 'matches_request', ok: true }] } } });
    expect(j.verified).toContain('calendar_create_event');
    expect(j.state).toBe('verified');
  });

  it('the same call without details.verification stays executed_unverified', () => {
    const j = judged(text('{"verified":true}'));
    expect(j.verified).not.toContain('calendar_create_event');
    expect(j.state).toBe('executed_unverified');
  });

  it('a failed read-back is never verified', () => {
    const j = judged({ ...text('NOT DONE (calendar_create_unverified): the event was created but NOT verified'), isError: true, details: { verification: { ok: false, checks: [{ name: 'event_exists', ok: false }], detail: 'NOT verified' } } });
    expect(j.verified).toEqual([]);
    expect(verificationOf({ details: { verification: { ok: false, checks: [] } } })?.ok).toBe(false);
  });
});
