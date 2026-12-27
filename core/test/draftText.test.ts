import { describe, expect, it } from 'vitest';
import { draftsAText } from '../runtime/draftText';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

describe('a draft is the person\'s text', () => {
  it('is known in both languages, and the small changes to it too', () => {
    for (const q of ['Write a short message to my team: the meeting moves from Monday 9 to Friday 11', 'Draft a reply to the landlord, we paid already', 'Write an apology to a customer', 'Schreib dem Kindergarten kurz: unser Kind ist krank', 'Schreib eine freundliche Erinnerung an einen Kunden', 'Übersetze diese Nachricht ins Englische'])
      expect(draftsAText(q), q).toBe(true);
    for (const q of ['shorter', 'actually Friday 12, not 11', 'now in German', 'kürzer bitte']) { expect(draftsAText(q, 'Write a message to my team'), q).toBe(true); expect(draftsAText(q), q).toBe(false); expect(draftsAText(q, 'What is the weather?'), q).toBe(false); }
  });
  it('is not an order to send, enter, save or remember', () => {
    for (const q of ['Write a mail to Anna and send it', 'Schreib eine Mail an Anna und schick sie ab', 'Schreib mir einen Termin für morgen um 9 in den Kalender', 'Schreib Milch auf die Einkaufsliste', 'Schreib das in notes.txt', 'Write the letter and save it on the desktop', 'Move the meeting to Friday', 'Schreibe ein Programm, das Primzahlen ausgibt', 'Remind me to write a letter'])
      expect(draftsAText(q), q).toBe(false);
    expect(draftsAText('move the meeting to Friday', 'Write a message to my team')).toBe(false);
  });
  it('keeps its sentences, but not a false word about the draft itself', () => {
    const text = 'Hi team,\n\nI have moved our meeting to Friday at 11 in the calendar. I have also sent the agenda to everybody.\n\nThanks';
    expect(withholdUnsupportedActionClaims(text, []).withheld.length).toBeGreaterThan(0);
    expect(withholdUnsupportedActionClaims(text, [], { draft: true })).toEqual({ text, withheld: [] });
    expect(withholdUnsupportedActionClaims(`${text}\n\nI have sent the message to your team.`, [], { draft: true }).withheld).toHaveLength(1);
  });
});
