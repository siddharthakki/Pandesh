import { describe, expect, it } from 'vitest';
import { googleActivity } from '../../../core/shared/googleActivity';
import { sanitizeToolActivity } from '../../../core/shared/toolActivity';
import { askNodeId, mergeGraph, resultGraph } from '../renderer-v2/src/stage/live/liveModel';

const driveOut = JSON.stringify({ files: [
  { id: '1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO', name: 'Expenses.xlsx', kind: 'Excel workbook', modified: '2026-11-30T10:00:00Z', link: 'https://docs.google.com/spreadsheets/d/1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO/edit' },
  { id: 'abcDEF123456', name: 'Adi Monthly Expenses', kind: 'Google Sheet', modified: '2026-10-02T08:00:00Z', link: 'https://evil.example/x' },
], count: 2 });

describe('Build 284: real tool results carry their identity to the Stage', () => {
  it('a Drive search now has items, each with the file id; a link to another host is dropped by the sanitizer', () => {
    const a = sanitizeToolActivity(googleActivity('drive_search', driveOut))!;
    expect(a.title).toBe('Drive: 2 files');
    expect(a.items![0]).toEqual({ title: 'Expenses.xlsx', meta: 'Excel workbook · 2026-11-30', ref: { kind: 'drive', id: '1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO', link: 'https://docs.google.com/spreadsheets/d/1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO/edit' } });
    expect(a.items![1]!.ref).toEqual({ kind: 'drive', id: 'abcDEF123456' }); // no link: not a Google host
    expect(sanitizeToolActivity({ kind: 'tool', items: [{ title: 'x', ref: { kind: 'drive', id: '../../etc' } }] })!.items![0]).toEqual({ title: 'x' });
  });

  it('Gmail threads keep their thread id', () => {
    const a = googleActivity('gmail_search', JSON.stringify({ results: [{ id: 'm1', threadId: 't1', subject: 'Invoice', from: 'A <a@x.com>', date: 'today' }], counts: { matched: 1 } }))!;
    expect(a.items![0]!.ref).toEqual({ kind: 'mail', id: 't1' });
  });
});

describe('Build 284: the live relationship graph, slice 1', () => {
  const activity = { id: 'inv1', state: 'completed', preview: sanitizeToolActivity(googleActivity('drive_search', driveOut)) as any };

  it('the request links to the skill it used, the skill to each real file; all of them light up', () => {
    const g = resultGraph('att1', 'check my expenses sheet', [{ toolName: 'drive_search', activity }]);
    expect(g.nodes.map((n) => [n.id, n.kind])).toEqual([[askNodeId('att1'), 'task'], ['drive:1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO', 'file'], ['drive:abcDEF123456', 'file']]);
    expect(g.edges).toEqual([
      { from: 'ask:att1', to: 'skill:drive' },
      { from: 'skill:drive', to: 'drive:1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO' },
      { from: 'skill:drive', to: 'drive:abcDEF123456' },
    ]);
    expect(g.lit).toEqual(['ask:att1', 'drive:1ewvCp8cnh2t3ssFTNcrpzstbj25BmtiO', 'drive:abcDEF123456']);
    expect(g.refs[0]).toMatchObject({ kind: 'drive', title: 'Expenses.xlsx', link: expect.stringMatching(/^https:\/\/docs\.google\.com\//) });
  });

  it('nothing without a real reference becomes a star; failed steps add nothing', () => {
    expect(resultGraph('a', 'x', [{ toolName: 'drive_search', activity: { ...activity, state: 'failed' } }]).nodes).toEqual([]);
    expect(resultGraph('a', 'x', [{ toolName: 'gmail_search', activity: { id: 'i', state: 'completed', preview: { items: [{ title: 'no ref' }] } } }]).nodes).toEqual([]);
  });

  it('merging keeps existing stars and drops links to stars that do not exist', () => {
    const base = { nodes: [{ id: 'skill:drive', label: 'Google Drive', kind: 'skill' as const }], edges: [] };
    const g = resultGraph('att1', 'q', [{ toolName: 'drive_search', activity }]);
    const merged = mergeGraph(base, { nodes: g.nodes, edges: [...g.edges, { from: 'ask:att1', to: 'nowhere' }] });
    expect(merged.nodes).toHaveLength(4);
    expect(merged.edges).toHaveLength(3);
    expect(mergeGraph(merged, { nodes: g.nodes, edges: g.edges })).toEqual(merged); // adding the same again changes nothing
  });
});
