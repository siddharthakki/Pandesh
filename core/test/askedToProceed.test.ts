import { describe, expect, it } from 'vitest';
import { askedToProceed } from '../runtime/piAgentEngine';

describe('a reply that asks whether to go on with work the user asked for (chat run 2026-12-13)', () => {
  it('"May I proceed?" and "Would you like me to copy it now?" ask; an offer of something else or a report does not', () => {
    expect(askedToProceed('I am now ready to copy and rename this file into the `archive` folder. May I proceed with these steps?')).toBe(true);
    expect(askedToProceed('Would you like me to copy it now?')).toBe(true);
    expect(askedToProceed('Would you like me to try a different approach?')).toBe(false);
    expect(askedToProceed('Done. The receipt is R-1001.')).toBe(false);
    expect(askedToProceed('I have downloaded the report, but I have not yet renamed or uploaded it. I will proceed with those steps next.')).toBe(true);
  });
});

describe('asking for the go-ahead, in English and German', () => {
  it.each(['Soll ich die Änderungen an der `index.html` vornehmen?', 'Ich habe die Seite gefunden.\n\nDarf ich das so umsetzen?', 'Shall I make these changes?', 'Would you like me to update both pages?'])('%s', (reply) => { expect(askedToProceed(reply)).toBe(true); });
  it.each(['Soll ich die alte Nummer ersetzen oder beide nennen?', 'Welche Seite soll ich ändern?', 'Should I create it as a PDF or as a Word file?', 'Soll ich die Dateien löschen?', 'What should I write in the subject?'])('a real question stays one: %s', (reply) => { expect(askedToProceed(reply)).toBe(false); });
});
