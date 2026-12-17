import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { finishedSince, roomFocusId, runningMatrix, stageTargetOf, trackerCards } from '../renderer-v2/src/stage/live/liveModel';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', p), 'utf8');

describe('Room #395: Stage cards and "Running" rows open what they are about', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const workers = [
    { id: 'w-run', executor: 'opencode', state: 'running', instruction: 'Fix the tests', createdAt: '2026-12-17T11:00:00Z' },
    { id: 'w-done', executor: 'claude', state: 'completed', instruction: 'Write the notes', createdAt: '2026-12-17T10:00:00Z' },
  ];
  const missions = [{ id: 'm1', objective: 'Sort the invoices', status: 'running', conversationId: 'conv-7', createdAt: '2026-12-17T09:00:00Z' }];
  const automations = [{ id: 'a1', title: 'Morning brief', enabled: true, nextRunAt: '2026-12-18T07:00:00Z', lastRunAt: '2026-12-17T07:00:00Z' }];

  it('every roster row has somewhere real to go', () => {
    const rows = runningMatrix({ automations, missions, workers, now });
    const ctx = { missions, workers };
    const to = Object.fromEntries(rows.map((r) => [r.id, stageTargetOf(r.id, ctx)]));
    expect(to['worker:w-run']).toEqual({ kind: 'work', tab: 'active', focus: 'worker:w-run' });
    expect(to['worker:w-done']).toEqual({ kind: 'work', tab: 'completed', focus: 'worker:w-done' }); // ended: the "Tasks that ended" half
    expect(to['mission:m1']).toEqual({ kind: 'chat', conversationId: 'conv-7' }); // a mission's steps live in its conversation
    expect(to['routine:a1']).toEqual({ kind: 'work', tab: 'scheduled', focus: 'routine:a1' });
  });

  it('a "finished" card opens the same item as its row, even after the item left the list', () => {
    const before = runningMatrix({ workers: [{ ...workers[0]! }], now });
    const after = runningMatrix({ workers: [{ ...workers[0]!, state: 'completed' }], now });
    const [card] = finishedSince(before, after);
    expect(card!.id).toMatch(/^done:worker:w-run:/);
    expect(stageTargetOf(card!.id, { workers: [{ id: 'w-run', state: 'completed' }] })).toEqual({ kind: 'work', tab: 'completed', focus: 'worker:w-run' });
    // No longer in the overview: still Work's "ended" half, and the page says it is gone instead of a dead click.
    expect(stageTargetOf(card!.id, {})).toEqual({ kind: 'work', tab: 'completed', focus: 'worker:w-run' });
    // A mission whose conversation is unknown opens Work rather than nothing.
    expect(stageTargetOf('done:mission:m9:2026-12-17T10:00:00Z', {})).toEqual({ kind: 'work', tab: 'active', focus: 'mission:m9' });
  });

  it('the tracker cards open the Room at its message, the mail hub and the deals page', () => {
    const today = [
      { id: 'r1', author: { kind: 'agent' }, mentions: ['owner'] },
      { id: 'r2', author: { kind: 'owner' }, mentions: [] },
      { id: 'r3', author: { kind: 'agent' }, mentions: [] },
    ];
    expect(roomFocusId(today)).toBe('r1'); // the newest one for the owner wins over the newest overall
    expect(roomFocusId(today.slice(1))).toBe('r3');
    expect(roomFocusId([])).toBeNull();
    const cards = trackerCards({ graph: { nodes: [], edges: [] } as never, room: { today: 3, forYou: 1 } });
    expect(stageTargetOf(cards[0]!.id, { roomMessageId: 'r1' })).toEqual({ kind: 'work', tab: 'room', focus: 'message:r1' });
    expect(stageTargetOf('tracker:room', {})).toEqual({ kind: 'work', tab: 'room' });
    expect(stageTargetOf('tracker:mail')).toEqual({ kind: 'view', view: 'mailhub' });
    expect(stageTargetOf('tracker:deals')).toEqual({ kind: 'view', view: 'revenue' });
  });

  it('cards with their own buttons, and cards with nothing behind them, are not made clickable', () => {
    for (const id of ['needs:approval:x', 'needs:task:t1', 'approval:a1', 'review', 'tool:abc', 'open:file', 'step:s1']) expect(stageTargetOf(id)).toBeNull();
  });

  it('the pages mark their items and handle a gone one; rows are buttons', () => {
    expect(src('Room.tsx')).toContain('data-focus-key={`message:${m.id}`}');
    expect(src('MissionControlPane.tsx')).toContain('data-focus-key={`worker:${b.id}`}');
    expect(src('Automations.tsx')).toContain('data-focus-key={`routine:${a.id}`}');
    for (const page of ['Room.tsx', 'Board.tsx', 'Automations.tsx']) expect(src(page)).toMatch(/useFocusTarget\(focus, [^,]+, \(\) => set\w+\(/);
    const live = src('stage/live/LiveStage.tsx');
    expect(live).toContain('className="m-row"');
    expect(live).toContain('void openTarget(r.id)');
    expect(src('stage/Stage.tsx')).toContain('className="pstage-card-open"');
  });
});
