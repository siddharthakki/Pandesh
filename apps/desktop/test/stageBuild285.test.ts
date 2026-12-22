import { describe, expect, it } from 'vitest';
import { buildLiveGraph, failedSources, galaxyCounts, resultGraph, sourceChipTitle, toolItemCards } from '../renderer-v2/src/stage/live/liveModel';
import { layoutGraph } from '../renderer-v2/src/stage/stageModel';

const galaxy = {
  items: [
    { id: 'account:me@gmail.com', kind: 'person' as const, label: 'Personal', group: 'account' },
    { id: 'gevent:ev1', kind: 'event' as const, label: 'Dentist', at: '2026-12-08T09:00:00Z', link: 'https://www.google.com/calendar/event?eid=ev1' },
    { id: 'thread:t1', kind: 'mail' as const, label: 'Heating repair' },
    { id: 'drive:d1', kind: 'file' as const, label: 'Expenses.xlsx', link: 'https://docs.google.com/spreadsheets/d/d1/edit' },
    { id: 'dir:c:\\projects', kind: 'folder' as const, label: 'Projects', group: 'project' },
    { id: 'dir:c:\\projects\\pandesh', kind: 'folder' as const, label: 'Pandesh', group: 'project' },
    { id: 'app:chrome', kind: 'app' as const, label: 'Chrome' },
    { id: 'x:1', kind: 'skill' as const, label: 'not allowed from the galaxy' },
  ],
  edges: [{ from: 'account:me@gmail.com', to: 'gevent:ev1' }, { from: 'dir:c:\\projects', to: 'dir:c:\\projects\\pandesh' }, { from: 'nowhere', to: 'thread:t1' }],
};

describe('Build 285: the real galaxy on the Stage', () => {
  it('every galaxy item becomes a star with its link; each hangs off its skill; unknown kinds and dangling edges are dropped', () => {
    const g = buildLiveGraph({ galaxy, now: Date.parse('2026-12-05T12:00:00Z') });
    expect(g.nodes.find((n) => n.id === 'drive:d1')).toMatchObject({ kind: 'file', link: 'https://docs.google.com/spreadsheets/d/d1/edit' });
    expect(g.nodes.some((n) => n.id === 'x:1')).toBe(false);
    expect(g.edges).toEqual(expect.arrayContaining([
      { from: 'skill:gmail', to: 'thread:t1' }, { from: 'skill:calendar', to: 'gevent:ev1' }, { from: 'skill:drive', to: 'drive:d1' },
      { from: 'skill:desktop', to: 'app:chrome' }, { from: 'skill:files', to: 'dir:c:\\projects' }, { from: 'dir:c:\\projects', to: 'dir:c:\\projects\\pandesh' },
    ]));
    expect(g.edges.some((e) => e.from === 'skill:files' && e.to === 'dir:c:\\projects\\pandesh')).toBe(false);
    expect(g.edges.some((e) => e.from === 'nowhere')).toBe(false);
    expect(layoutGraph(g).find((n) => n.id === 'app:chrome')!.color).toBe('#c7a6ff');
  });

  it('a star a request finds is the same star the galaxy already has (one id), and the legend counts it as found', () => {
    const g = buildLiveGraph({ galaxy });
    const rg = resultGraph('att1', 'check my expenses', [{ toolName: 'drive_search', activity: { id: 'i', state: 'completed', preview: { items: [{ title: 'Expenses.xlsx', ref: { kind: 'drive', id: 'd1' } }] } } }]);
    expect(rg.lit).toContain('drive:d1');
    expect(g.nodes.filter((n) => n.id === 'drive:d1')).toHaveLength(1);
    const c = galaxyCounts(g, new Set(rg.lit));
    expect(c.known).toBe(7);
    expect(c.found).toBe(1); // ask: and skill: ids are not "found things"
    expect(c.byKind.find((k) => k.kind === 'folder')).toEqual({ kind: 'folder', n: 2 });
  });

  it('item cards fly out of their own star, not the skill', () => {
    const cards = toolItemCards({ id: 'i', state: 'completed', preview: { items: [{ title: 'Heating repair', ref: { kind: 'mail', id: 't1' } }, { title: 'no ref' }] } }, 'gmail_search');
    expect(cards.map((c) => c.sourceNodeId)).toEqual(['thread:t1', 'skill:gmail']);
    expect(toolItemCards({ id: 'j', state: 'completed', preview: { items: [{ title: 'Expenses.xlsx', ref: { kind: 'drive', id: 'd1' } }] } }, 'drive_search')[0]).toMatchObject({ kind: 'file', sourceNodeId: 'drive:d1' });
  });
});

describe('Roadmap R7: failed sources become actionable chips', () => {
  const sources = [
    { source: 'mail', ok: true, count: 12 },
    { source: 'calendar', ok: false, count: 0, detail: 'token expired' },
    { source: 'drive', ok: false, count: 0 },
  ];

  it('only the failed sources get chips, in the order they arrived', () => {
    expect(failedSources(sources).map((s) => s.source)).toEqual(['calendar', 'drive']);
    expect(failedSources([])).toEqual([]);
    expect(failedSources(sources.filter((s) => s.ok))).toEqual([]);
  });

  it('the chip title carries the failure reason, so the owner knows what to fix', () => {
    expect(sourceChipTitle(sources[1])).toContain('token expired');
    expect(sourceChipTitle(sources[2])).toContain('could not be read');
  });
});
