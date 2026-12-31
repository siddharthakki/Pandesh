import { describe, expect, it } from 'vitest';
import { FileLanguage, inTheirLanguage, proseLanguage } from '../runtime/fileLanguage';

const EN = 'This readme describes an older version of the product: how it is installed, how the accounts are connected, and what the limits are. It does not say which of the two versions is the current one, and that is the open question.';
const DE = 'Was es ist: die Beschreibung einer älteren Version des Produkts. Sie wird je Benutzer installiert, die Anbindung der Konten braucht einen eigenen Zugang, und die Grenzen sind klar genannt. Offen ist, welche der beiden Versionen heute gilt.';
const ASK = 'In the folder papers are 74 documents. Read each one and write notes/<same file name> for it, in your own words. I am away and cannot answer questions.';
describe('an answer in another language than the question', () => {
  const de = `${DE} Es sind 74 Dateien in \`notes/\`.`; const en = `${EN} There are 74 files in \`notes/\`.`;
  it('is given in theirs, when nothing got lost on the way', async () => {
    expect(await inTheirLanguage(async () => en, ASK, de)).toBe(en);
    for (const bad of [en.replace('74', '47'), en.replace('`notes/`', 'the folder'), de, '', null]) expect(await inTheirLanguage(async () => bad, ASK, de)).toBeNull();
  });
  it('the model is not asked when the language is right, named, or not clear', async () => {
    let asked = 0; const ask = async () => { asked += 1; return en; };
    for (const [q, a] of [[ASK, en], ['Answer in German please: what is it about in the folder?', de], ['ok', de], ['Write a reply to the mail in the folder', de]]) expect(await inTheirLanguage(ask, q!, a!)).toBeNull();
    expect(asked).toBe(0);
  });
});

describe('a file in another language than the request', () => {
  it('knows prose, and says nothing about short, mixed or other text', () => {
    expect(proseLanguage(EN)).toBe('English'); expect(proseLanguage(DE)).toBe('German');
    expect(proseLanguage('milk, bread, butter')).toBeNull(); expect(proseLanguage(`${EN} ${DE}`)).toBeNull(); expect(proseLanguage('Le chat est sur la table et il mange des souris avec les amis de la maison dans le jardin pendant que nous dormons tous bien.')).toBeNull();
  });
  it('goes back once for each file; written again it is meant', () => {
    const l = new FileLanguage(ASK, () => [EN, EN, DE]);
    expect(l.other('D:\\n\\01.md', DE)).toMatch(/asked in English, and this text is in German/); expect(l.other('D:\\n\\02.md', DE)).toMatch(/NOT WRITTEN/); // four files in one step
    expect(l.other('D:\\n\\01.md', EN)).toBeNull(); expect(l.other('D:\\n\\02.md', DE)).toBeNull(); expect(l.other('D:\\n\\03.md', DE)).toBeNull();
  });
  it('a file that is there keeps its language, unless another was asked for or it is meant', () => {
    const angry = 'Mr Brandt,\n\nthis is a JOKE. The radiator in the bathroom has been dead since 3 December and I told you TWICE, on the 4th and on the 11th. It is 14 degrees in there. You never answer. If nobody comes by 10 January I will cut the rent and get a lawyer. Do your job for once.';
    const german = 'Sehr geehrter Herr Brandt,\n\ndie Heizung im Badezimmer ist seit dem 3. Dezember ausgefallen, ich habe dies bereits am 4. und am 11. Dezember gemeldet. Im Raum werden derzeit nur 14 Grad erreicht. Bitte teilen Sie mir mit, wann ein Handwerker kommen kann.';
    const nicer = 'that letter to the landlord sounds way too angry. make it nicer'; const l = new FileLanguage(nicer, () => [angry]);
    expect(l.changed('letter.txt', angry, german)).toMatch(/this file is in English, and the new text is in German/); expect(l.changed('letter.txt', angry, german)).toBeNull();
    expect(new FileLanguage(nicer, () => []).changed('letter.txt', angry, EN)).toBeNull(); expect(new FileLanguage('mach ihn freundlicher', () => []).changed('brief.txt', german, EN)).toMatch(/is in German/);
    for (const [ask, file, before] of [['make it nicer and in German', 'letter.txt', angry], ['translate it', 'letter.txt', angry], [nicer, 'letter.html', angry], [nicer, 'letter.txt', '']]) expect(new FileLanguage(ask!, () => []).changed(file!, before!, german)).toBeNull();
  });
  it('is silent where the other language may be right', () => {
    expect(new FileLanguage(ASK, () => [DE, DE, EN]).other('a.md', DE)).toBeNull();
    for (const ask of ['Translate the text of this into my language and save it as a file', 'Write a reply to the mail in the file and save it to the folder', 'Write a note in German for the neighbours, it is about the party']) expect(new FileLanguage(ask, () => []).other('a.md', DE)).toBeNull();
    expect(new FileLanguage(ASK, () => []).other('a.py', DE)).toBeNull(); expect(new FileLanguage('notes please', () => []).other('a.md', DE)).toBeNull();
    expect(new FileLanguage('Lies die Texte in dem Ordner und schreib zu jedem eine Notiz.', () => []).other('a.md', EN)).toMatch(/asked in German/);
  });
});
