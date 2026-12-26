import { describe, expect, it } from 'vitest';
import { joinPages } from '../runtime/repeatedPages';

const SMALL = 'Keep this ticket safe and show it at the entrance; it is valid for one single entry on the printed day only.';
describe('a file with one ticket per page', () => {
  it('keeps every ticket and says the small print once', () => {
    const text = joinPages(['Stalls', 'Stalls', 'Balcony'].map((who, i) => `${who}\nDoors 12:40\nNo. ${i + 1}\n${SMALL}`));
    expect(text.match(/Stalls/g)).toHaveLength(2);
    expect(text.match(/Balcony/g)).toHaveLength(1);
    expect(text.match(/Doors 12:40/g)).toHaveLength(3);
    expect(text.split(SMALL)).toHaveLength(2);
    expect(text.match(/\(as before\)/g)).toHaveLength(4); // two sentences on two pages
    expect(text).toContain('[page 3 of 3]');
  });
  it('a page that is one single line works the same, and what carries a number is never shortened', () => {
    const page = (who: string) => `Puppet theatre seat for one person in the part ${who} (row 7) doors 12:40 total 7,50. ${SMALL} Do not come early; the door opens only at the printed time of the ticket.`;
    const text = joinPages([page('Stalls'), page('Stalls'), page('Balcony')]);
    expect(text.match(/Stalls \(row 7\) doors 12:40/g)).toHaveLength(2);
    expect(text.match(/Balcony \(row 7\) doors 12:40/g)).toHaveLength(1);
    expect(text.length).toBeLessThan(page('Stalls').length * 3);
  });
  it('one page, and a repeat inside one page, stay as they are', () => {
    expect(joinPages([`${SMALL}\n${SMALL}`])).toBe(`${SMALL}\n${SMALL}`);
    expect(joinPages([`${SMALL}\n${SMALL}`, 'End']).split(SMALL)).toHaveLength(3);
    expect(joinPages([])).toBe('');
  });
});
