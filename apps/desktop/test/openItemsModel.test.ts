import { describe, expect, it } from 'vitest';
import { dueWords, splitOpenItems, type OpenItem } from '../renderer-v2/src/openItemsModel';

const NOW = Date.parse('2026-12-25T20:00:00Z');
const item = (id: string, dueAt: string | null, overdue = false): OpenItem => ({ id, kind: 'reminder', title: id, detail: null, dueAt, overdue });

describe('reminders and promises on the page', () => {
  it('late, soon and undated ones stand there; the rest is folded', () => {
    const r = splitOpenItems([item('late', '2026-11-25T16:45:00Z', true), item('soon', '2027-01-04T09:00:00Z'), item('none', null), item('far', '2027-07-01T07:00:00Z')], NOW);
    expect(r.soon.map((i) => i.id)).toEqual(['late', 'soon', 'none']);
    expect(r.later.map((i) => i.id)).toEqual(['far']);
  });
  it('says when, with the year only when it is another one', () => {
    expect(dueWords(item('a', '2026-11-25T16:45:00Z', true), NOW)).toMatch(/^was due .*\d/);
    expect(dueWords(item('a', '2026-11-25T16:45:00Z', true), NOW)).not.toContain('2026');
    expect(dueWords(item('b', '2027-07-01T07:00:00Z'), NOW)).toContain('2027');
    expect(dueWords(item('c', new Date(NOW + 60_000).toISOString()), NOW)).toMatch(/^today, /);
    expect(dueWords(item('d', null), NOW)).toBe('no date');
  });
});
