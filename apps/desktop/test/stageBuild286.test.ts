import { describe, expect, it } from 'vitest';
import { activeRows, finishedSince, matrixNodes, plannedLine, runningMatrix, trackerCards } from '../renderer-v2/src/stage/live/liveModel';

const NOW = Date.parse('2026-12-06T10:00:00Z');
const automations = [
  { id: 'a1', title: 'Daily brief', enabled: true, nextRunAt: '2026-12-07T06:00:00Z', lastRunAt: '2026-12-06T06:00:00Z', lastResult: { status: 'succeeded' } },
  { id: 'a2', title: 'Inbox cleanup', enabled: true, nextRunAt: '2026-12-06T18:00:00Z', lastRunAt: '2026-12-05T18:00:00Z', lastResult: { status: 'failed', reason: 'token expired' } },
  { id: 'a3', title: 'Old routine', enabled: false, nextRunAt: null, lastRunAt: null },
];
const missions = [
  { id: 'm1', objective: 'Compare three lease offers', status: 'running', steps: [{ status: 'succeeded' }, { status: 'running' }, { status: 'pending' }], liveActivity: { tool: 'drive_read_file' }, createdAt: '2026-12-06T09:50:00Z' },
  { id: 'm2', objective: 'Last week report', status: 'completed', steps: [{ status: 'succeeded' }], createdAt: '2026-11-20T09:00:00Z', updatedAt: '2026-11-20T09:10:00Z' },
];
const workers = [
  { id: 'w1', executor: 'opencode', state: 'awaiting_approval', instruction: 'Fix the flaky test', createdAt: '2026-12-06T09:40:00Z', progress: null },
  { id: 'w2', executor: 'claude', state: 'completed', instruction: 'Old job', createdAt: '2026-12-01T09:00:00Z' },
];

describe('Build 286: the running matrix', () => {
  it('lists routines, missions and workers from what Core reports: running first, then waiting, failed, scheduled, paused', () => {
    const rows = runningMatrix({ automations, missions, workers, now: NOW });
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      ['mission:m1', 'running'], ['worker:w1', 'waiting'], ['routine:a2', 'failed'], ['routine:a1', 'scheduled'], ['routine:a3', 'paused'],
    ]); // finished more than a day ago: not listed
    expect(rows[0]!.detail).toBe('step 2 of 3 · using drive_read_file');
    expect(rows[1]!.detail).toMatch(/^OpenCode/);
    expect(matrixNodes(rows).every((n) => n.kind === 'task')).toBe(true);
  });

  it('"Running" shows no planned jobs and nothing old, and what is over can be closed', () => {
    const old = { id: 'm3', objective: 'Interrupted in November', status: 'interrupted', steps: [{ status: 'failed' }], createdAt: '2026-11-18T09:00:00Z', updatedAt: '2026-11-18T09:00:00Z' };
    const rows = activeRows(runningMatrix({ automations, missions: [...missions, old], workers, now: NOW }));
    expect(rows.map((r) => [r.id, Boolean(r.closeId)])).toEqual([['mission:m1', false], ['worker:w1', false], ['routine:a2', true]]);
    const away = [rows[2]!.closeId!];
    expect(runningMatrix({ automations, missions, workers, now: NOW, away }).find((r) => r.id === 'routine:a2')?.state).toBe('scheduled');
    // The next failure of the same job shows again.
    const failedAgain = automations.map((a) => (a.id === 'a2' ? { ...a, lastRunAt: '2026-12-06T09:00:00Z' } : a));
    expect(runningMatrix({ automations: failedAgain, now: NOW, away }).find((r) => r.id === 'routine:a2')?.state).toBe('failed');
    expect(plannedLine(automations, NOW)).toMatchObject({ nextId: 'a2', text: expect.stringMatching(/^2 planned · next .*Inbox cleanup$/) });
    expect(plannedLine([], NOW)).toBeNull();
  });

  it('a card comes out only when something finishes or a routine runs again; nothing on the first look or when nothing changed', () => {
    const first = runningMatrix({ automations, missions, workers, now: NOW });
    expect(finishedSince(null, first)).toEqual([]);
    expect(finishedSince(first, first)).toEqual([]);
    const later = runningMatrix({
      automations: automations.map((a) => (a.id === 'a1' ? { ...a, lastRunAt: '2026-12-07T06:00:00Z' } : a)),
      missions: missions.map((m) => (m.id === 'm1' ? { ...m, status: 'completed', updatedAt: '2026-12-06T10:05:00Z', steps: [{ status: 'succeeded' }, { status: 'succeeded' }, { status: 'succeeded' }] } : m)),
      workers, now: NOW,
    });
    const cards = finishedSince(first, later);
    expect(cards.map((c) => [c.sourceNodeId, c.meta])).toEqual(expect.arrayContaining([['mission:m1', 'Mission · finished'], ['routine:a1', 'Routine · finished']]));
    expect(cards).toHaveLength(2);
    expect(finishedSince(later, later)).toEqual([]); // the same state again adds nothing
  });
});

describe('Build 286: tracker cards from real data only', () => {
  it('mail per account from the galaxy, deals from the revenue tracks, the Room today; nothing without data', () => {
    const graph = { nodes: [
      { id: 'thread:t1', kind: 'mail' as const, label: 'Heating repair', summary: 'Ravi · Personal', unread: true, at: new Date().toISOString() },
      { id: 'thread:t2', kind: 'mail' as const, label: 'Invoice', summary: 'Acme · Work', unread: true },
      { id: 'thread:t3', kind: 'mail' as const, label: 'Read already', summary: 'Acme · Work' },
      { id: 'thread:t4', kind: 'mail' as const, label: 'Old test invitation', summary: 'Acme · Work', unread: true, at: '2026-01-05T10:00:00Z' },
      { id: 'mail:x', kind: 'mail' as const, label: 'local mail is not counted' },
    ], edges: [] };
    const cards = trackerCards({ graph, revenue: [{ id: 'catering', name: 'Catering', summary: { qualifiedLeads: 4, offersPrepared: 2, draftsAwaitingApproval: 1, approvedOutreach: 3 } }], room: { today: 5, forYou: 2, newest: 'hi' } });
    expect(cards.map((c) => c.id)).toEqual(['tracker:mail', 'tracker:deals', 'tracker:room']);
    expect(cards[0]).toMatchObject({ title: '2 important mails to read', body: 'Personal: 1 · Work: 1\nNewest: Heating repair' });
    expect(cards[1]!.title).toBe('4 qualified leads · 1 draft waits for you');
    expect(cards[2]!.title).toBe('5 messages · 2 for you');
    expect(trackerCards({ graph: { nodes: [], edges: [] }, revenue: [], room: { today: 0, forYou: 0 } })).toEqual([]);
    // A pipeline with nothing in it is not a tracker worth showing.
    expect(trackerCards({ graph: { nodes: [], edges: [] }, revenue: [{ id: 'c', name: 'C', summary: { qualifiedLeads: 0, offersPrepared: 0, draftsAwaitingApproval: 0, approvedOutreach: 0 } }] })).toEqual([]);
  });
});
