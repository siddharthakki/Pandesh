/**
 * Build 271: what a Google tool shows on the Stage. Gmail and Calendar results are JSON for the model; this turns the
 * succeeded output into a small, bounded ToolActivity (a one-line summary plus a few items: subject and sender, or event
 * and time), so the Stage can show real cards instead of nothing. Only fields the tool really returned are used; nothing
 * is inferred. sanitizeToolActivity bounds and masks it again on both sides of the wire.
 */
import type { ToolActivity, ToolActivityItem } from './toolActivity';

const CLASS_LABEL: Record<string, string> = { important: 'Important', personal: 'Personal', work: 'Work', updates: 'Updates', promotions: 'Promotions', noise: 'Noise', other: 'Other' };
/** Which analysed messages become cards, most worth seeing first. */
const CARD_CLASSES = ['important', 'personal', 'work'];

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** "Ravi Verma <ravi@x.com>" → "Ravi Verma"; a bare address stays an address. */
export function senderName(from: string): string {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from);
  return (m?.[1]?.trim() || from.replace(/[<>]/g, '').trim()).slice(0, 80);
}

function parse(output: string): Record<string, unknown> | null {
  try { const v = JSON.parse(output); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

export function googleActivity(toolName: string, output: string): ToolActivity | undefined {
  const o = parse(output);
  if (!o) return undefined;
  if (toolName === 'gmail_analyze_inbox') {
    const cov = (o.coverage ?? {}) as Record<string, unknown>;
    const byClass = (o.byClass ?? {}) as Record<string, unknown>;
    const counts = Object.entries(byClass).filter(([, n]) => typeof n === 'number' && n > 0).map(([k, n]) => `${CLASS_LABEL[k] ?? k} ${n}`);
    const samples = (o.samples ?? {}) as Record<string, Array<Record<string, unknown>>>;
    const items: ToolActivityItem[] = [];
    for (const c of CARD_CLASSES) for (const s of Array.isArray(samples[c]) ? samples[c] : []) {
      const subject = str(s.subject); if (!subject) continue;
      items.push({ title: subject, meta: [CLASS_LABEL[c], senderName(str(s.from))].filter(Boolean).join(' · ') });
    }
    const examined = typeof cov.examined === 'number' ? cov.examined : undefined;
    return { kind: 'tool', title: examined !== undefined ? `Inbox: ${examined} messages checked` : 'Inbox checked', ...(counts.length ? { excerpt: counts.join(' · ') } : {}), ...(items.length ? { items } : {}) };
  }
  if (toolName === 'gmail_search') {
    const results = Array.isArray(o.results) ? o.results as Array<Record<string, unknown>> : [];
    const counts = (o.counts ?? {}) as Record<string, unknown>;
    const items = results.map((r) => ({ title: str(r.subject) || '(no subject)', meta: [senderName(str(r.from)), str(r.receivedLocal) || str(r.date)].filter(Boolean).join(' · ') }));
    const matched = typeof counts.matched === 'number' ? counts.matched : results.length;
    const first = results[0] ? str(results[0].snippet) : '';
    return { kind: 'tool', title: `Mail: ${results.length} of ${counts.matchedIsExact === false ? 'about ' : ''}${matched} shown`, ...(first ? { excerpt: first } : {}), ...(items.length ? { items } : {}) };
  }
  if (toolName === 'calendar_list_events') {
    const events = Array.isArray(o.events) ? o.events as Array<Record<string, unknown>> : [];
    const items = events.map((e) => ({ title: str(e.summary) || '(no title)', meta: str(e.when) }));
    return { kind: 'tool', title: events.length === 1 ? '1 event' : `${events.length} events`, excerpt: items.slice(0, 3).map((i) => `${i.title}${i.meta ? ` (${i.meta})` : ''}`).join(' · ') || 'Nothing on the calendar in that range.', ...(items.length ? { items } : {}) };
  }
  return undefined;
}

/** Several accounts ("all"): one activity, the items of every account in order. */
export function mergeActivities(parts: Array<ToolActivity | undefined>): ToolActivity | undefined {
  const got = parts.filter((p): p is ToolActivity => Boolean(p));
  if (got.length <= 1) return got[0];
  return {
    kind: 'tool',
    title: got.map((g) => g.title).filter(Boolean).join(' · '),
    excerpt: got.map((g) => g.excerpt).filter(Boolean).join(' | ') || undefined,
    items: got.flatMap((g) => g.items ?? []),
  };
}
