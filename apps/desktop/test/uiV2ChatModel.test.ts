import { describe, expect, it } from 'vitest';
import { approvalBelongsHere, cardGoneNotice, carryAcross, coreStateLine, endsVisibleTurn, notSentNotice, restoreAfterFailedSend, visibleIn } from '../renderer-v2/src/chatModel';
import { approvalRefusalText } from '../renderer-v2/src/agentApprovalModel';
import { noticeAfterLoad } from '../renderer-v2/src/botsModel';
import { homeStatusState, workBadgeCount } from '../renderer-v2/src/placesModel';
import { toDesktopApprovalCard } from '../src/host/desktopApproval';

describe('Chat: which host events end the visible turn (D2)', () => {
  const live = { running: true, attemptId: 'att_1' };
  it('a result or a stop always ends it', () => {
    expect(endsVisibleTurn({ kind: 'result', attemptId: 'att_1' }, live)).toBe(true);
    expect(endsVisibleTurn({ kind: 'cancelled' }, live)).toBe(true);
  });
  it('an unrelated error (no attempt id, or another attempt) does not wipe a streaming reply', () => {
    expect(endsVisibleTurn({ kind: 'error' }, live)).toBe(false);
    expect(endsVisibleTurn({ kind: 'error', attemptId: 'att_other' }, live)).toBe(false);
  });
  it('an error for this turn ends it, and so does any error when no turn is live', () => {
    expect(endsVisibleTurn({ kind: 'error', attemptId: 'att_1' }, live)).toBe(true);
    expect(endsVisibleTurn({ kind: 'error' }, { running: false, attemptId: null })).toBe(true);
  });
  it('tokens and status events do not end it', () => {
    expect(endsVisibleTurn({ kind: 'token', attemptId: 'att_1' }, live)).toBe(false);
    expect(endsVisibleTurn({ kind: 'status', attemptId: 'att_1' }, live)).toBe(false);
  });
});

describe('Chat: pending bubble and notice belong to their chat (D3)', () => {
  it('chat A\'s pending message is not shown in chat B', () => {
    const pending = { value: 'hello', convId: 'A' };
    expect(visibleIn(pending, 'A')).toBe('hello');
    expect(visibleIn(pending, 'B')).toBeNull();
    expect(carryAcross(pending, 'A', 'B')).toBeNull();
    expect(carryAcross(pending, 'A', 'A')).toBe(pending);
  });
  it('a new chat\'s item follows it only when the task started there gave it its id', () => {
    const pending = { value: 'hello', convId: null };
    expect(carryAcross(pending, null, 'X', true)).toEqual({ value: 'hello', convId: 'X' });
    expect(carryAcross(pending, null, 'B', false)).toBeNull();
    expect(carryAcross(null, null, 'X', true)).toBeNull();
  });
});

describe('Chat: a failed send (D11)', () => {
  it('restores the text only into an empty composer', () => {
    expect(restoreAfterFailedSend('', 'my message')).toBe('my message');
    expect(restoreAfterFailedSend('   ', 'my message')).toBe('my message');
    expect(restoreAfterFailedSend('newer typing', 'my message')).toBe('newer typing');
  });
  it('keeps the failed text in the notice when it was not put back', () => {
    expect(notSentNotice('Core is down.', 'my message', true)).toBe('Not sent: Core is down.');
    expect(notSentNotice('Core is down.', 'my message', false)).toContain('my message');
    expect(notSentNotice('x', 'a'.repeat(1000), false).length).toBeLessThan(500);
  });
});

describe('Chat: the approval card and its absence (D5, D7)', () => {
  it('shows a card only in its own conversation (a card with no recorded chat still shows)', () => {
    expect(approvalBelongsHere({ conversationId: 'A' }, 'A')).toBe(true);
    expect(approvalBelongsHere({ conversationId: 'A' }, 'B')).toBe(false);
    expect(approvalBelongsHere({ conversationId: 'A' }, null)).toBe(false);
    expect(approvalBelongsHere({}, 'B')).toBe(true);
    expect(approvalBelongsHere(null, 'B')).toBe(false);
  });
  it('the host card carries the conversation id it was listed under', () => {
    const action = { approvalId: 'ap1', attemptId: 'at1', kind: 'tool', toolName: 'write_file', arguments: { path: 'C:/x.txt' }, presentation: null } as never;
    expect(toDesktopApprovalCard(action, 'conv_1').conversationId).toBe('conv_1');
    expect('conversationId' in toDesktopApprovalCard(action)).toBe(false);
  });
  it('says one line when a card that was on screen here is gone and was not answered here', () => {
    const last = { approvalId: 'ap1', convId: 'A' };
    expect(cardGoneNotice(last, null, 'A', new Set())).toMatch(/no longer waiting/);
    expect(cardGoneNotice(last, null, 'A', new Set(['ap1']))).toBeNull();
    expect(cardGoneNotice(last, 'ap1', 'A', new Set())).toBeNull();
    expect(cardGoneNotice(last, null, 'B', new Set())).toBeNull();
    expect(cardGoneNotice(null, null, 'A', new Set())).toBeNull();
  });
});

describe('A stale approval click never prints internal text (D6)', () => {
  it('maps the host and Core refusals to plain words', () => {
    for (const raw of ['no pending Core approval to resolve', 'approval id does not match the pending Core gate', "approval 'a1' is stale for attempt 'x'", "approval 'a1' is already resolved or no longer actionable", 'This card is no longer pending']) {
      const t = approvalRefusalText(raw);
      expect(t).toMatch(/no longer waiting/);
      expect(t).not.toMatch(/Core gate|stale for attempt|pending Core/);
    }
    expect(approvalRefusalText('no pending Core approval to resolve', 'OpenCode')).toContain('Nothing was sent to OpenCode');
  });
  it('an unrelated failure is still told, not hidden', () => {
    expect(approvalRefusalText('network down')).toBe('Not recorded: network down');
  });
});

describe('Home: All clear only with fresh data (D8)', () => {
  const counts = { needsYou: 0 };
  it('is clear only when the overview answered, the counts loaded and the brief was read', () => {
    expect(homeStatusState({ briefKinds: [], briefFailed: false, overviewError: null, counts }).allClear).toBe(true);
    expect(homeStatusState({ briefKinds: [], briefFailed: false, overviewError: 'down', counts }).allClear).toBe(false);
    expect(homeStatusState({ briefKinds: [], briefFailed: false, overviewError: null, counts: null }).allClear).toBe(false);
    expect(homeStatusState({ briefKinds: null, briefFailed: false, overviewError: null, counts }).allClear).toBe(false);
  });
  it('a failed brief says so instead of showing nothing', () => {
    const s = homeStatusState({ briefKinds: null, briefFailed: true, overviewError: null, counts });
    expect(s.briefUnavailable).toBe(true);
    expect(s.allClear).toBe(false);
  });
  it('a board count kept from before a failed overview is not counted as current', () => {
    expect(homeStatusState({ briefKinds: [], briefFailed: false, overviewError: 'down', counts: { needsYou: 4 } }).total).toBe(0);
    expect(homeStatusState({ briefKinds: [], briefFailed: false, overviewError: null, counts: { needsYou: 4 } }).total).toBe(4);
  });
  it('the Work badge does not show a count from a failed overview', () => {
    expect(workBadgeCount(3, false)).toBe(3);
    expect(workBadgeCount(3, true)).toBe(0);
  });
});

describe('Scheduled tasks: a load error goes with the next good load (D12)', () => {
  it('clears only the load error', () => {
    const err = { text: 'Core is not answering', error: true };
    expect(noticeAfterLoad(err, 'Core is not answering')).toBeNull();
    const other = { text: 'Saved.' };
    expect(noticeAfterLoad(other, 'Core is not answering')).toBe(other);
    expect(noticeAfterLoad(err, null)).toBe(err);
    expect(noticeAfterLoad(null, 'x')).toBeNull();
  });
});

describe('Core state in plain words (D10)', () => {
  const states = ['starting', 'connected', 'reconnecting', 'disconnected', 'unavailable', 'authentication_failed', 'incompatible', 'database_failed', 'start_failed'];
  it('every state has plain words and none prints the raw name', () => {
    for (const s of states) {
      const line = coreStateLine(s);
      expect(line).toBeTruthy();
      if (s.includes('_')) expect(line).not.toContain(s);
    }
    expect(coreStateLine('start_failed')).not.toMatch(/start_failed/);
  });
  it('an unknown state gets a safe default, and the detail is appended', () => {
    expect(coreStateLine('something_new')).toBe('not connected');
    expect(coreStateLine(undefined)).toBe('not connected');
    expect(coreStateLine('disconnected', 'port closed')).toBe('not connected — port closed');
  });
});
