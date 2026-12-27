import { afterEach, describe, expect, it } from 'vitest';
import { closingOffer, withoutRepeatedOffer } from '../runtime/repeatedOffer';
import { createPiHarness, type PiHarness } from './support/piHarness';

const ANSWER = 'With 28 guests the drinks are 168 € and 222 € are left for the cake and the rest.';
const FIRST = `${ANSWER}\n\nWant me to put together the final checklist including these points (vegetarian pot, nut-free bakery, reminder dates)?`;
describe('an offer that was passed over', () => {
  it.each([
    'Want me to draw up the final checklist with the remaining 240 € split and the dates (bakery order deadline, nut-free confirmation, final reminder Feb 19)?',
    'Want me to make the final dated checklist (venue confirmation with corrected headcount, message to cousin, bakery order, nut-allergy brief, reminder for Feb 19)?', '**Shall I write the final checklist now?**'.replace(/\*\*/g, ''),
  ])('goes: %s', (offer) => { expect(withoutRepeatedOffer(`${ANSWER}\n\n${offer}`, [FIRST])).toBe(ANSWER); expect(withoutRepeatedOffer(`${ANSWER} ${offer}`, [FIRST, 'Something else.'])).toBe(ANSWER); });
  it('auf Deutsch', () => { expect(withoutRepeatedOffer(`${ANSWER}\n\nSoll ich dir dafür noch eine Erinnerung Ende Dezember einrichten?`, [`Der Brief ist fertig, er liegt im Ordner.\n\nSoll ich dir eine Erinnerung eine Woche vor dem 5. Januar einrichten?`])).toBe(ANSWER); });
  it('stays when it is new, when it is all there is, and when it is a question the work needs', () => {
    const other = `${ANSWER}\n\nWant me to draft the messages for the core group?`; expect(withoutRepeatedOffer(other, [FIRST])).toBe(other); expect(withoutRepeatedOffer(FIRST, [])).toBe(FIRST);
    const only = 'Shall I write the final checklist?'; expect(withoutRepeatedOffer(only, [FIRST])).toBe(only); const need = `${ANSWER}\n\nWhich final checklist do you mean, the one for the bakery or the reminder dates?`; expect(withoutRepeatedOffer(need, [FIRST, need])).toBe(need);
    expect(closingOffer('Want me to go on? I will wait.')).toBeNull();
  });
  let h: PiHarness; afterEach(async () => { await h?.close(); });
  it('in a conversation: once, then not again', async () => {
    h = await createPiHarness({ files: { 'a.txt': 'x' }, script: () => ({ text: FIRST }) });
    const a = h.start('How much is left with 28 guests?'); await a.running; expect(h.collect(a.attemptId, a.conversationId).reply).toContain('Want me to');
    const b = h.start('And the drinks alone?', { conversationId: a.conversationId }); await b.running; const said = h.collect(b.attemptId, b.conversationId).reply; expect(said).toContain('168 €'); expect(said).not.toContain('Want me to');
  }, 60_000);
});
