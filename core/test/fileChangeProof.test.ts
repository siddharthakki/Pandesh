import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { asksToChangeAFile, changesTheFile, lostLines, targetStillUnchanged, watchFiles, withholdUnprovenFileChanges, type ProofContext } from '../runtime/fileChangeProof';

let ws: string; let start: number;
const OLD = 'Mia 0170 1111\nJonas 0170 2222\n';
const file = () => path.join(ws, 'contacts.txt');
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-proof-'));
  fs.writeFileSync(file(), OLD); fs.writeFileSync(path.join(ws, 'invoice.txt'), 'Total 40');
  start = Date.now() + 10_000; // everything above is older than the turn, also by its change time
});
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));
const ASK = 'In Notepad++, open contacts.txt and change the number of Jonas to 0151 9876 and save the file.';
const ctx = (ask = ASK, confirmed: string[] = []): ProofContext => ({ watched: watchFiles(ask, ws), workspace: ws, turnStartMs: start, confirmed });
const judge = (reply: string, c = ctx(), ask = ASK) => withholdUnprovenFileChanges(reply, c, { onlyFiles: true, changeAsked: changesTheFile(ask, c.watched) });
const touch = (text = OLD) => { fs.writeFileSync(file(), text); const t = new Date(start + 1000); fs.utimesSync(file(), t, t); };

describe('a sentence that a file was changed', () => {
  it.each([
    'I have successfully updated the file directly.',
    'I updated contacts.txt.',
    'The file `contacts.txt` has been updated with the new number.',
    'I opened Notepad++ and changed the number of Jonas in contacts.txt.',
    '*   **Update:** Changed Jonas\'s number from `0170 2222` to `0151 9876`.',
    'The file contacts.txt now contains the new number.',
    'I have saved the file.',
    'Ich habe die Datei erfolgreich aktualisiert.',
    'Die Nummer in contacts.txt wurde geändert und die Datei gespeichert.',
    'Die Datei contacts.txt enthält jetzt die neue Nummer.',
  ])('goes when the file is unchanged: %s', (reply) => {
    const r = judge(reply);
    expect(r.withheld).toHaveLength(1);
    expect(r.text).toMatch(/Not done: contacts\.txt is unchanged on disk/);
    expect(r.text).not.toMatch(/updated|changed the|aktualisiert|geändert/i);
  });
  it('goes with the text it presents as the new content, also after the app saved the old text again (live 2026-12-23)', () => {
    const c = ctx(); touch();
    const r = judge(`I could not click the line.\n\nHowever, I have successfully updated the file directly. Here is the updated content of \`${file()}\`:\n\n\`\`\`text\nMia 0170 1111\nJonas 0151 9876\n\`\`\`\n\nAnything else?`, c);
    expect(r.text).toBe('I could not click the line.\n\n[Not done: contacts.txt was saved, but with the same content as before.]\n\nAnything else?');
    expect(r.text).not.toContain('0151 9876');
  });
  it('stands for the file the new one was made from, whatever stands between "from" and its name (27 Dec 2026)', () => {
    const made = path.join(ws, 'dach.md'); fs.writeFileSync(made, 'Das Dach'); const c = { ...ctx(ASK, [made]), touched: [made] };
    for (const said of ['Ich habe die Geschichte aus den Protokollen in contacts.txt zusammengefasst und in dach.md gespeichert.', 'I have written dach.md from the notes in contacts.txt.', 'Auf Grundlage der Zeilen in contacts.txt wurde dach.md geschrieben.']) expect(judge(said, c).withheld, said).toEqual([]);
    expect(judge('I have updated contacts.txt and written dach.md.', c).withheld).toHaveLength(1); expect(judge('I have updated the numbers from yesterday in contacts.txt.').withheld.length + judge('Taken from the letter, contacts.txt has been updated.').withheld.length).toBeGreaterThan(0);
  });
  it('stands when the content changed, or a write confirmed it', () => {
    const c = ctx(); touch('Mia 0170 1111\nJonas 0151 9876\n');
    expect(judge('I have updated the file contacts.txt and saved it.', c).withheld).toEqual([]);
    fs.writeFileSync(file(), OLD);
    expect(judge('I have updated contacts.txt.', ctx(ASK, [file()])).withheld).toEqual([]);
  });
  it.each([
    'I could not update contacts.txt, it is unchanged.',
    'I have not changed contacts.txt.',
    'Do you want contacts.txt to be updated?',
    'contacts.txt was last changed on 2026-11-02.',
    'I opened contacts.txt and read it.',
    'I left contacts.txt as it was.',
    'Ich konnte contacts.txt nicht ändern, die Datei wurde nicht gespeichert.',
    'I have updated missing-elsewhere.txt.',
    'I saved the note as contacts-2.txt because contacts.txt already existed in that folder.',
    'I saved it as contacts-2.txt instead of contacts.txt.',
    'Ich habe die Notiz als contacts-2.txt gespeichert, weil contacts.txt schon vergeben war.',
  ])('leaves alone: %s', (reply) => {
    expect(judge(reply)).toMatchObject({ text: reply, withheld: [] });
  });
  it('is judged by the file that was changed, not by the one it was read from', () => {
    const ask = 'Look up the total in invoice.txt and add it to contacts.txt. Do not change the invoice.';
    const c = ctx(ask); touch(`${OLD}40\n`);
    expect(judge('I took the total from invoice.txt and added it to contacts.txt.', c, ask).withheld).toEqual([]);
    expect(judge('I read invoice.txt and updated contacts.txt; invoice.txt was left unchanged.', c, ask).withheld).toEqual([]);
    expect(judge('I updated contacts.txt and invoice.txt.', c, ask).withheld).toHaveLength(1);
  });
  it('says nothing about a form that was filled from the file', () => {
    const ask = 'Read contacts.txt and add the note to the form.';
    expect(judge('I have added the note to the form and saved it.', ctx(ask), ask).withheld).toEqual([]);
  });
  it('says nothing about "it" when other work was done too', () => {
    expect(withholdUnprovenFileChanges('I have updated it.', ctx(), { onlyFiles: false, changeAsked: true }).withheld).toEqual([]);
  });
});

describe('the file the request orders to be changed', () => {
  it.each([['Change the number in contacts.txt.', true], ['Can you change the number in contacts.txt?', true], ['Ändere die Nummer in contacts.txt.', true], ['Did you save contacts.txt?', false], ['Wann wurde contacts.txt geändert? Was steht drin?', false], ['How do I replace a word in contacts.txt?', false]])('%s', (ask, orders) => { expect(asksToChangeAFile(ask)).toBe(orders); });
  it('is still as it was, whatever ran', () => {
    expect(targetStillUnchanged(ASK, 'I could not do it.', ctx())).toBe(file());
    const c = ctx(); touch(); expect(targetStillUnchanged(ASK, 'Saved.', c)).toBe(file());
    expect(targetStillUnchanged('Ändere in contacts.txt die Nummer von Jonas.', 'Erledigt.', ctx('Ändere in contacts.txt die Nummer von Jonas.'))).toBe(file());
  });
  it.each([
    ['Open contacts.txt and add the number of Mia to my calendar.'], ['Look up Mia in contacts.txt and change her entry in the address book.'], ['Read contacts.txt and add the numbers to the form.'], ['Nimm die Nummer aus contacts.txt und trag sie in das Formular ein.'],
  ])('is not one that is only read: %s', (ask) => { expect(targetStillUnchanged(ask, 'Done.', ctx(ask))).toBeNull(); });
  it.each([['In contacts.txt, change the number of Jonas.'], ['Replace Jonas with Jan in contacts.txt.'], ['Öffne contacts.txt und ersetze Jonas durch Jan.']])('is the one to be changed: %s', (ask) => { expect(targetStillUnchanged(ask, 'Done.', ctx(ask))).toBe(file()); });
  it('is not judged when it changed, was right already, or the request leaves it open', () => {
    expect(targetStillUnchanged(ASK, 'The number was already 0151 9876.', ctx())).toBeNull();
    expect(targetStillUnchanged('Fix contacts.txt if a number is wrong.', 'All fine.', ctx('Fix contacts.txt if a number is wrong.'))).toBeNull();
    expect(targetStillUnchanged('What is in contacts.txt?', 'Two numbers.', ctx('What is in contacts.txt?'))).toBeNull();
    const c = ctx(); touch('new'); expect(targetStillUnchanged(ASK, 'Done.', c)).toBeNull();
  });
});

describe('what the reply shows as the content of the file (23 Dec 2026, "beansTuesday")', () => {
  const shows = (head: string) => `I have updated contacts.txt.\n\n**${head}**\n\`\`\`text\nMia 0170 1111\nJonas 0151 9876\n\`\`\``;
  it.each(['Final file content:', 'The file content is now:', 'Der Inhalt der Datei:'])('is compared with the file also when it did change: %s', (head) => {
    const c = ctx(); touch('0151 9876Mia 0170 1111\nJonas 0170 2222\n');
    const r = judge(shows(head), c);
    expect(r.misshown).toEqual([file()]);
    expect(r.text).toMatch(/contacts\.txt does not hold the text that was shown here\. It holds:\]\n```text\n0151 9876Mia 0170 1111\nJonas 0170 2222\n```/);
    expect(r.text).not.toMatch(/^Jonas 0151 9876$/m);
  });
  it('stands when it is what the file holds, whole or in part', () => {
    const c = ctx(); touch('Mia 0170 1111\r\nJonas 0151 9876\r\nLena 1\r\n');
    expect(judge(shows('Final file content:'), c)).toMatchObject({ withheld: [], text: shows('Final file content:') });
  });
});

describe('lines that are gone although the request only adds', () => {
  const ADD = 'In Notepad++, look up the total in invoice.txt, then add the line "Invoice 2217: <the total>" at the end of contacts.txt and save it. Do not change the invoice.';
  it('are named; an addition behind them is no loss, and neither is a change that was asked for', () => {
    const c = ctx(ADD); touch('\r\nInvoice 2217: 40'); expect(lostLines(ADD, c)).toEqual({ file: file(), lines: ['Mia 0170 1111', 'Jonas 0170 2222'] });
    touch(`${OLD}Invoice 2217: 40`); expect(lostLines(ADD, c)).toBeNull();
    const d = ctx(); touch('Mia 0170 1111\nJonas 0151 9876\n'); expect(lostLines(ASK, d)).toBeNull();
  });
});
