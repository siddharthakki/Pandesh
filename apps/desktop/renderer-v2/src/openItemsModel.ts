/** Reminders and promises as Core lists them (core/domain/openItems.ts), and what is worth showing now. Pure. */
export interface OpenItem { id: string; kind: 'reminder' | 'promise'; title: string; detail: string | null; dueAt: string | null; overdue: boolean }

/** What is due within this time, or late, stands on the page; the rest is folded under "Later". */
export const SOON_MS = 14 * 86_400_000;

export function splitOpenItems(items: readonly OpenItem[], now: number): { soon: OpenItem[]; later: OpenItem[] } {
  const soon = items.filter((i) => { const t = Date.parse(i.dueAt ?? ''); return !Number.isFinite(t) || t - now <= SOON_MS; });
  return { soon, later: items.filter((i) => !soon.includes(i)) };
}

/** "was due 25 Nov, 17:45", "today, 18:00", "10 Jan 2027". */
export function dueWords(i: Pick<OpenItem, 'dueAt' | 'overdue'>, now: number): string {
  const t = Date.parse(i.dueAt ?? '');
  if (!Number.isFinite(t)) return 'no date';
  const d = new Date(t); const n = new Date(now);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = d.toDateString() === n.toDateString() ? 'today' : d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() === n.getFullYear() ? {} : { year: 'numeric' }) });
  return `${i.overdue ? 'was due ' : ''}${day}, ${time}`;
}
