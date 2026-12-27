import { afterEach, describe, expect, it } from 'vitest';
import { agreedTextNote } from '../runtime/agreedText';
import { withoutBookkeeping } from '../runtime/wordChecks';
import { createPiHarness, type PiHarness } from './support/piHarness';

const talk = ['We are 25.', 'The church room, 120 euro.', 'We are 28 now.', 'The club room for 150 instead.'];
it('an answer does not tell how the bookkeeping of the turn went', () => {
  const a = '**garten.md** ist angelegt: 640 € fest, 260 € übrig.';
  for (const talk of ['Beleg-Check: „260 € übrig" ist gegen die Datei verifiziert. „315 €" hat die Belegprüfung wegen Sonderzeichen nicht bestätigt.', 'Note: the evidence check could not match one figure.', 'I recorded this with update_task_outcome.']) expect(withoutBookkeeping(`${a}\n\n${talk}`)).toBe(a);
  for (const stays of [a, 'Die Belegprüfung der Firma ist im März.', `${a}\n\nKeep the receipt for the plates.`]) expect(withoutBookkeeping(stays)).toBe(stays);
});

describe('a text about what was agreed', () => {
  it.each(['Good. Now write the whole plan into plan.md so that my brother can take over.', 'Can you put all of this into a checklist?', 'Fass alles in einer Übersicht zusammen.', 'Schreib mir daraus eine Mail an meine Schwester.', 'Summarize what we have.'])('gets the three points: %s', (q) => { expect(agreedTextNote(q, talk)).toContain('A later message of the person replaces an earlier one'); });
  it('not early in a talk, and not for a question', () => { expect(agreedTextNote('Write a plan for a party.', [])).toBeNull(); expect(agreedTextNote('Write a plan for a party.', talk.slice(0, 2))).toBeNull(); for (const q of ['How much is left of my budget?', 'What do I tell her for that evening?', 'Wie viele sind wir jetzt?']) expect(agreedTextNote(q, talk), q).toBeNull(); });
  let h: PiHarness; afterEach(async () => { await h?.close(); });
  it('reaches the model in that turn and in no other', async () => {
    let told = false; h = await createPiHarness({ files: { 'a.txt': 'x' }, script: (c) => { told ||= JSON.stringify(c.messages).includes('THE TEXT RESTS ON THIS TALK'); return { text: 'Noted.' }; } }); let conv = '';
    for (const q of [...talk, 'Now write the whole plan down for my brother.', 'How many are we?']) { const s = h.start(q, conv ? { conversationId: conv } : {}); conv = s.conversationId; await s.running; expect(told, q).toBe(q.startsWith('Now')); told = false; }
  }, 90_000);
});
