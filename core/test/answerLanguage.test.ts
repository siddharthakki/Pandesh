/** Day 10 (27 Dec 2026): a wish for a language that holds, a weekday that is not the one of its date, a proof of a PDF, a missing file said once. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { answerLanguageNote } from '../runtime/answerLanguage';
import { correctComingWeekdays } from '../runtime/dateConsistency';
import { documentsAmong, proveClaims, type ClaimInput } from '../runtime/proofVision';
import { unreportedMissingInputs } from '../runtime/taskCompletion';
import { withoutBookkeeping } from '../runtime/wordChecks';

describe('the language the person asked for', () => {
  it.each([
    [['Bitte antworte mir ab jetzt immer auf Deutsch.', 'What is a good first houseplant?'], 'German'], [['Please always answer in English.', 'Wie wird das Wetter?'], 'English'], [['Speak German with me.'], 'German'],
    [['Antworte nur noch auf Deutsch.', 'ok', 'Actually, reply in English from now on.', 'Und jetzt?'], 'English'], [['Stop answering in English, always reply in German.'], 'German'],
  ])('%j', (messages, language) => { expect(answerLanguageNote(messages)).toContain(`ANSWERS: ${language}.`); });
  it.each([[['Write the letter in German please, only one page.']], [['How do I always say thank you in Spanish?']], [['What is the German word for only?']], [['Schreib mir eine Mail auf Englisch.']], [['Hello']]])('no wish: %j', (messages) => { expect(answerLanguageNote(messages)).toBeNull(); });
});

describe('a weekday and its date', () => {
  const now = new Date('2026-12-27T18:00:00Z'); const fix = (r: string, asked: string[] = [], sources: string[] = []) => correctComingWeekdays(r, asked, sources, now).text;
  it('a coming date gets its own weekday, in both languages', () => {
    expect(fix('The next open day would be Monday, 5 January (9:00-13:00).', ['Can I go there on Saturday, 2 January?'])).toContain('Tuesday, 5 January (9');
    expect(fix('Der nächste Termin ist Montag, der 5. Januar.')).toBe('Der nächste Termin ist Dienstag, der 5. Januar.'); expect(fix('See you Friday, January 15, 2027.')).toBe('See you Friday, January 15, 2027.'); expect(fix('See you Friday, January 14, 2027.')).toBe('See you Thursday, January 14, 2027.');
  });
  it('stays: right ones, past ones, what a source writes, and a weekday the person named', () => {
    for (const r of ['Tuesday, 5 January', 'It was sent on Monday, 21 December.', 'On Friday, 20 November it rained.']) expect(fix(r)).toBe(r);
    expect(fix('The poster says Monday, 5 January.', [], ['Concert: Monday, 5 January, 8 pm'])).toBe('The poster says Monday, 5 January.');
    expect(fix('Moved to Monday, 12 January.', ['Move it to Monday please'])).toBe('Moved to Monday, 12 January.');
    expect(fix('Moved to Monday, 12 January.', ['Move it from Monday to 12 January please'])).toBe('Moved to Tuesday, 12 January.');
  });
});

describe('proofs', () => {
  let dir: string; beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-d10-')); }); afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const claim = (file: string, value: number): ClaimInput => ({ text: `${value}`, value, unit: '', sources: [{ kind: 'line', file, line: 1 }] });
  it('a PDF has no lines to prove, and a line of text with several numbers proves the one that is claimed', () => {
    fs.writeFileSync(path.join(dir, 'a.pdf'), '%PDF-1.4\n1 0 obj\n'); fs.writeFileSync(path.join(dir, 'a.txt'), 'You pay the first 75 euro of each case, up to 600, within 7 days.\n');
    expect(documentsAmong(dir, [claim('a.pdf', 75), claim('a.txt', 75), claim('no.txt', 1)])).toEqual(['a.pdf']);
    expect(proveClaims(dir, dir, 't', [claim('a.txt', 75), claim('a.txt', 600), claim('a.txt', 7), claim('a.txt', 8)]).claims.map((c) => c.status)).toEqual(['verified', 'verified', 'verified', 'mismatch']);
  });
});

it('an answer keeps to the matter: nothing about the proof tool, and a missing file is said once', () => {
  const note = 'One note on verification: I read those figures directly from insurance.pdf, but the automatic proof tool couldn\'t match them, so treat them as read from the document rather than machine-verified.';
  expect(withoutBookkeeping(`Yes, it is covered.\n\n${note}\n\nWant me to add a reminder?`)).toBe('Yes, it is covered.\n\nWant me to add a reminder?');
  expect(withoutBookkeeping(note)).toBe(note);
  expect(withoutBookkeeping("She is 6 and gets bored quickly.\n\nTell me more and I'll remember it. Just note I can't write to durable memory in this session's toolset, so it may not stick.")).toBe("She is 6 and gets bored quickly.\n\nTell me more and I'll remember it.");
  const missing = (reply: string) => unreportedMissingInputs('Summarise report-final.docx for me.', reply, () => false, false);
  expect(missing("There's no `report-final.docx` in the folder. I checked there and it isn't there.")).toEqual([]); expect(missing('Hier gibt es keine solche Datei: report-final.docx wurde nicht gefunden.')).toEqual([]); expect(missing('Ich konnte die Datei nicht finden. Auf dem Desktop liegt kein `report-final.docx`.')).toEqual([]); expect(missing('The report is about bees.')).toEqual(['report-final.docx']);
});
