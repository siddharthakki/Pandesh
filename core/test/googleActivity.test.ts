import { describe, expect, it } from 'vitest';
import { googleActivity, mergeActivities, senderName } from '../shared/googleActivity';
import { sanitizeToolActivity } from '../shared/toolActivity';

describe('Build 271: Google results as Stage activity', () => {
  it('an inbox check becomes counts plus the important and personal mails it really found', () => {
    const out = JSON.stringify({
      coverage: { examined: 300 }, byClass: { important: 2, personal: 29, work: 0, updates: 0, promotions: 25, noise: 244, other: 0 },
      samples: { important: [{ id: '1', from: 'Ravi Verma <ravi@example.com>', subject: 'Contract for Monday', date: 'x' }], personal: [{ id: '2', from: 'mum@example.com', subject: 'Dinner?', date: 'y' }], noise: [{ id: '3', from: 'GitHub <n@github.com>', subject: 'CI', date: 'z' }] },
    });
    const a = googleActivity('gmail_analyze_inbox', out)!;
    expect(a.title).toBe('Inbox: 300 messages checked');
    expect(a.excerpt).toBe('Important 2 · Personal 29 · Promotions 25 · Noise 244');
    expect(a.items).toEqual([{ title: 'Contract for Monday', meta: 'Important · Ravi Verma' }, { title: 'Dinner?', meta: 'Personal · mum@example.com' }]);
  });

  it('a search lists subject, sender and time; events list title and time; anything else gets nothing', () => {
    const s = googleActivity('gmail_search', JSON.stringify({ results: [{ subject: 'Invoice', from: 'Acme <a@acme.com>', receivedLocal: 'Fri 09:12', snippet: 'Please find attached' }], counts: { matched: 7, matchedIsExact: true } }))!;
    expect(s).toMatchObject({ title: 'Mail: 1 of 7 shown', excerpt: 'Please find attached', items: [{ title: 'Invoice', meta: 'Acme · Fri 09:12' }] });
    const c = googleActivity('calendar_list_events', JSON.stringify({ events: [{ summary: 'Dentist', when: 'Mon 10:00–10:30' }], count: 1 }))!;
    expect(c).toMatchObject({ title: '1 event', items: [{ title: 'Dentist', meta: 'Mon 10:00–10:30' }] });
    // The calendar tool itself says "title"; with several accounts the name of the account stands in front.
    expect(googleActivity('calendar_list_events', `Google account: Home (me@example.com)\n${JSON.stringify({ events: [{ title: 'Dentist', when: 'Mon 10:00–10:30' }] })}`)).toMatchObject({ items: [{ title: 'Dentist' }] });
    expect(googleActivity('gmail_send_draft', '{"ok":true}')).toBeUndefined();
    expect(googleActivity('gmail_search', 'not json')).toBeUndefined();
  });

  it('several accounts merge into one activity; the sanitizer keeps at most eight bounded items (Build 284: more stars for the graph)', () => {
    const one = { kind: 'tool' as const, title: 'A', items: [{ title: 'a1' }] };
    const two = { kind: 'tool' as const, title: 'B', items: [{ title: 'b1' }] };
    expect(mergeActivities([one, undefined, two])).toMatchObject({ title: 'A · B', items: [{ title: 'a1' }, { title: 'b1' }] });
    const clean = sanitizeToolActivity({ kind: 'tool', items: [...Array.from({ length: 9 }, (_, i) => ({ title: `m${i}`, meta: 'x'.repeat(500) })), { nope: 1 }] })!;
    expect(clean.items).toHaveLength(8);
    expect(clean.items![0].meta!.length).toBeLessThanOrEqual(101);
    expect(senderName('"Ravi V" <r@x.com>')).toBe('Ravi V');
  });
});
