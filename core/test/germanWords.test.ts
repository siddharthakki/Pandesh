import { describe, expect, it, vi } from 'vitest';
import { isGermanText, isLongGerman, mapTexts, oddWords, oddWordsPrompt, onlyProse, putRight, readPairs, textsIn } from '../domain/germanWords';
import { proofGerman, unknownGermanWords } from '../runtime/germanProof';

const plain = 'Der Igel geht durch den Garten und sucht nach einem warmen Platz für den Winter, denn es ist schon kalt und die Tage werden kurz. ';
const text = plain.repeat(4) + 'Das ist financially kein Problem. Die Temperaturnivah sunkt langsam, sagt Kunigunde.';

describe('odd words in a German text', () => {
  it('is looked at only when the text is long and German', () => {
    expect(isLongGerman(text)).toBe(true); expect(isLongGerman('Das ist kurz und gut.')).toBe(false);
    expect(isLongGerman('The hedgehog walks through the garden and looks for a warm place for the winter. '.repeat(8))).toBe(false);
    expect([isGermanText('Schreib mir bitte einen Brief an die Hausverwaltung.'), isGermanText('Wie geht es dir?'), isGermanText('I am in the garden, so come in.'), isGermanText('Bring me the list of Die Hard films in order')]).toEqual([true, true, false, false]);
    expect(isLongGerman('```\n' + plain.repeat(5) + '\n```')).toBe(false);
  });
  it('code, links, addresses and names of files are no words, and places stay', () => {
    const s = 'Siehe `financially` und https://a.example/financially, D:\\financially\\x, financially.pdf oder a@financially.de: financially.';
    expect(onlyProse(s)).toHaveLength(s.length); expect(putRight(s, [['financially', 'finanziell']])).toBe(s.replace(/financially\.$/, 'finanziell.'));
  });
  it('a very large text without a space, or with many, takes no time', () => {
    const began = Date.now(); for (const s of ['x'.repeat(190_000), 'a-'.repeat(95_000), 'a.'.repeat(95_000), '/'.repeat(190_000), '`'.repeat(190_001), '<'.repeat(190_000), '[]('.repeat(60_000), 'x'.repeat(3_000_000)]) isLongGerman(s);
    expect(Date.now() - began).toBeLessThan(3_000);
  });
  it('words of the person, short forms and numbers are no question', () => {
    expect(oddWords(['Knobbels', 'GKV', 'x1', 'sunkt', 'sunkt', 'ab'], 'Unser Igel heißt Knobbels')).toEqual(['sunkt']);
    expect(oddWords(['Cern', 'Dorn'], '[nachbar.txt (lines 1-1 of 1)]:\n1: Reihenfolge: Aster, Bolt, Cern, Dorn')).toEqual([]);
  });
  it('a word of command in the call of a tool is no word of the text', () => {
    const call = { output: 'Brief.docx', title: 'paragraph und mehr', blocks: [{ type: 'paragraph', text: 'Das ist financially kein paragraph.' }, { type: 'heading', text: 'Heizung' }], operations: [{ op: 'add_paragraph', text: 'Gruß' }, { op: 'ADD_PARAGRAPH', text: 'Ende' }], anything: 'add_paragraph' };
    const right: Array<[string, string]> = [['paragraph', 'Paragraph'], ['add_paragraph', 'hinzufügen_Absatz'], ['ADD_PARAGRAPH', 'Absatz'], ['financially', 'finanziell'], ['heading', 'Überschrift']];
    expect(mapTexts(call, (t) => putRight(t, right))).toEqual({ ...call, title: 'Paragraph und mehr', blocks: [{ type: 'paragraph', text: 'Das ist finanziell kein Paragraph.' }, call.blocks[1]] });
    expect(textsIn('create_office_document', call).join(' ')).not.toMatch(/add_paragraph|heading/i);
  });
  it('the question gives each word with its sentence', () => { expect(oddWordsPrompt(text, ['sunkt'])).toContain('- sunkt: Die Temperaturnivah sunkt langsam, sagt Kunigunde.'); });
  it('of the answer only pairs that were asked for and are plain words count', () => {
    expect(readPairs('Hier: {"sunkt": "sinkt", "Igel": "Hase", "financially": "<b>x</b>", "Temperaturnivah": 3}', ['sunkt', 'financially', 'Temperaturnivah'])).toEqual([['sunkt', 'sinkt']]);
    expect(readPairs('nichts', ['a'])).toEqual([]); expect(readPairs('{"a": ', ['a'])).toEqual([]);
  });
  it('a word inside another word stays', () => { expect(putRight('sunkt versunkt sunkt-gut (sunkt)', [['sunkt', 'sinkt']])).toBe('sinkt versunkt sunkt-gut (sinkt)'); });
});

describe('the repair', () => {
  const dictionary = (bad: string[]) => vi.fn(async (t: string) => bad.filter((b) => t.includes(b)));
  it('puts in only what the dictionary knows', async () => {
    const r = await proofGerman({ text, personWrote: '', unknown: dictionary(['financially', 'Temperaturnivah', 'sunkt', 'Kunigunde', 'sankte']), ask: async () => '{"financially": "finanziell", "Temperaturnivah": "Temperatur", "sunkt": "sankte"}' });
    expect(r.repaired).toEqual([['financially', 'finanziell'], ['Temperaturnivah', 'Temperatur']]); expect(r.odd).toBe(4);
    expect(r.text).toContain('Das ist finanziell kein Problem. Die Temperatur sunkt langsam, sagt Kunigunde.'); expect(r.text.startsWith(plain.repeat(4))).toBe(true);
  });
  it('the English lines that stand below a German text stay English', async () => {
    const german = 'Alles ist repariert und geprüft. Die Auswahl steht jetzt fest unten und ist bei jedem Stand zu sehen, und die Leiste mit den Kategorien ist nur noch eine Zeile hoch. '.repeat(4) + 'Die Temperatur sunkt.';
    const below = '**Not fully compared:** read only in part: theme.css (21 of 1055 lines).'; let shown = '';
    const r = await proofGerman({ text: `${german}\n\n${below}`, personWrote: '', unknown: async (t) => { shown += t; return ['sunkt', 'compared', 'only', 'lines'].filter((w) => t.includes(w)); }, ask: async () => '{"sunkt": "sinkt", "compared": "verglichen", "only": "nur", "lines": "Zeilen"}' });
    expect(r.text).toBe(`${german.replace('sunkt', 'sinkt')}\n\n${below}`); expect(shown).not.toContain('compared');
  });
  it('asks nothing when all words are known, and changes nothing without a dictionary or a usable answer', async () => {
    const ask = vi.fn(async () => 'hm');
    expect((await proofGerman({ text, personWrote: '', unknown: async () => [], ask })).text).toBe(text); expect((await proofGerman({ text, personWrote: '', unknown: async () => null, ask })).text).toBe(text); expect(ask).not.toHaveBeenCalled();
    expect((await proofGerman({ text, personWrote: '', unknown: dictionary(['sunkt']), ask })).text).toBe(text); expect(ask).toHaveBeenCalledTimes(1);
  });
  it('a letter is put right in its texts, not in its path; code and pages are left alone', () => {
    const args = { path: 'D:/sunkt.docx', sections: [{ heading: 'Es sunkt', text: ['Es sunkt.'] }], count: 2 };
    expect(textsIn('create_office_document', args)).toEqual(['Es sunkt', 'Es sunkt.']); expect(textsIn('write_file', { filePath: 'a.html', content: 'x' })).toEqual([]); expect(textsIn('write_file', { filePath: 'a.md', content: 'x' })).toEqual(['x']); expect(textsIn('calculate', args)).toEqual([]);
    expect(mapTexts(args, (t) => putRight(t, [['sunkt', 'sinkt']]))).toEqual({ path: 'D:/sunkt.docx', sections: [{ heading: 'Es sinkt', text: ['Es sinkt.'] }], count: 2 });
  });
  it.skipIf(process.platform !== 'win32')('the dictionary of Windows answers, or says that it has no German', async () => {
    const words = await unknownGermanWords('Die Temperatur sunkt für die Übergröße.\nAlles gut.'); if (words) expect(words).toEqual(['sunkt']);
  }, 20_000);
});
