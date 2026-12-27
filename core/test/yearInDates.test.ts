import { afterEach, describe, expect, it } from 'vitest';
import { formatInstant } from '../runtime/assistantBrief';
import { createReminder } from '../domain/everydayTools';
import { createPiHarness, type PiHarness } from './support/piHarness';

/** "Mon, 04 Jan" in the list of reminders became "Monday, 4 January 2026" in the answer, a day that was over for a year (27 Dec 2026). */
describe('a date of another year says its year', () => {
  let h: PiHarness; afterEach(async () => { await h?.close(); });
  const other = new Date().getUTCFullYear() + 1;
  it('in the briefing', () => {
    expect(formatInstant(`${other}-06-15T09:00:00Z`, 'Europe/Berlin')).toContain(String(other)); expect(formatInstant(`${other - 1}-06-15T09:00:00Z`, 'Europe/Berlin')).not.toContain(String(other - 1));
  });
  it('in the list of reminders', async () => {
    let listed = ''; h = await createPiHarness({ files: { 'a.txt': 'x' }, script: (call) => { const last = call.messages.filter((m) => m.role === 'tool').at(-1); if (last) { listed = String(last.content); return { text: 'One reminder.' }; } return { tool: { name: 'list_reminders', args: {} } }; } });
    createReminder(h.db, { title: 'pay the club fee', body: '', dueAt: `${other}-06-15T09:00:00.000Z`, timezone: 'Europe/Berlin', actor: 'user' } as never);
    expect((await h.run('Which reminders do I have?')).reply).toMatch(new RegExp(`Jun ${other}.*pay the club fee`)); // Core answers this one by itself
    await h.run('What have you got noted for me for the summer?'); expect(listed).toMatch(new RegExp(`pay the club fee.*Jun ${other}`));
  }, 60_000);
});
