import { describe, expect, it } from 'vitest';
import { fillToday, documentWords, placeholdersIn, wantsOnlyAPdf } from '../runtime/placeholderContent';

describe('a scaffold is not content', () => {
  it('finds it in a list, a letter and an Office call, in English and German', () => {
    for (const text of ['# Shopping\n- Item 1\n- Item 2\n- Item 3', '# Einkauf\n1. Artikel 1\n2. Artikel 2', '- [ ] Task 1\n- [ ] Task 2', 'Dear [Name],\nthank you for your order.', 'Sehr geehrte Frau [Ihr Name],\nvielen Dank.', '# About us\nLorem ipsum dolor sit amet', '# Intro\nText here', '# Einleitung\nBeispieltext', 'We meet on {{date}}.', 'Pay [insert amount] by Friday.']) expect(placeholdersIn(text, 'Make me a nice PDF'), text).not.toEqual([]);
    const call = { output: 'a.docx', title: 'Trip', blocks: [{ type: 'heading', text: 'Trip' }, { type: 'bullets', items: ['Item 1', 'Item 2'] }] };
    expect(placeholdersIn(documentWords('create_office_document', call)!, 'Packing list please')).toEqual(['Item 1', 'Item 2']);
    expect(placeholdersIn(documentWords('create_office_document', { ...call, blocks: [{ type: 'bullets', items: [{ text: 'Item 1' }, { text: 'Item 2' }] }] })!, 'Packing list please')).toHaveLength(2);
  });
  it('leaves real content alone, also when it is numbered', () => {
    for (const text of ['- Tent\n- Stove\n- Torch', '## Option 1\nTake the train.\n## Option 2\nTake the car.', '- Room 1\n- Room 2\n- Room 3', 'Option 1\nThe train takes four hours.\nIt leaves at 9.\nOption 2\nThe car takes five hours.\nIt needs fuel.', 'See [Name](https://example.org) and [1].', '- [ ] Passport\n- [x] Tickets', 'Prices rose [S1.2] in May.', 'The text here is short, but the point is clear.', '| Name | Date |\n|---|---|\n| Mira | 3 May |']) expect(placeholdersIn(text, 'Write it as a PDF'), text).toEqual([]);
  });
  it('a form or a template is what the person asked for', () => {
    for (const ask of ['Make a letter template as PDF', 'I need a blank form for visitors', 'Erstelle eine Vorlage für Rechnungen', 'Ein leeres Formular zum Ausfüllen bitte', 'Make a list with Item 1 and Item 2']) expect(placeholdersIn('- Item 1\n- Item 2', ask), ask).toEqual([]);
    expect(placeholdersIn('Dear [Name],', 'Mach mir ein Musterschreiben')).toEqual([]);
  });
  it('a PDF needs no Office file on the way', () => {
    for (const ask of ['Make a shopping list as a PDF', 'Speichere mir die Liste als PDF', 'I need a printable checklist, save it as D:\\x\\list.pdf']) expect(wantsOnlyAPdf(ask), ask).toBe(true);
    for (const ask of ['Make a Word file and a PDF of it', 'Export this spreadsheet as PDF', 'Create a report.docx and report.pdf', 'Write a report']) expect(wantsOnlyAPdf(ask), ask).toBe(false);
  });
});

describe('the place for today\'s date', () => {
  const now = new Date(2026, 11, 23, 9);
  const at = (text: string, request = 'Write the letter to the landlord.') => { const r = fillToday({ output: '[Date].docx', blocks: [{ type: 'paragraph', text }] }, request, now); return r && (r.args.blocks as Array<{ text: string }>)[0].text; };
  it('is filled in the language it is written in', () => {
    expect(at('[Aktuelles Datum]')).toBe('23. Dezember 2026');
    expect(at('Birkenstraße 8\n[Aktuelles Datum einfügen]')).toBe('Birkenstraße 8\n23. Dezember 2026');
    expect(at("Berlin, [Today's Date]")).toBe('Berlin, 23 December 2026');
    expect(at('[Date]')).toBe('23 December 2026');
  });
  it('is not taken for another date, a template, or a file name', () => {
    expect(at('Please repair it by [Date].')).toBeNull();
    expect(at('[Current date]', 'Make me a template for a letter.')).toBeNull();
    expect(fillToday({ output: '[Date].docx', blocks: [{ text: '[Date]' }] }, 'a letter', now)?.args.output).toBe('[Date].docx');
    expect(at('Dear Ms Seidel')).toBeNull();
  });
});
