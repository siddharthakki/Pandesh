/** An edit whose quoted text differs from the file only in curly quotes, dashes or special spaces: found once, and nothing else in the file moves. */
import { describe, expect, it } from 'vitest';
import { resolveAnchoredEdit } from '../runtime/textEditProposal';
import { quotedTextNote } from '../runtime/forgivingAnchor';

const NBSP = '\u00a0';
const edit = (text: string, find: string, replace: string) => resolveAnchoredEdit(text, find, replace);

describe('typographic characters in an anchored edit', () => {
  it('German quotes: „…“ in the file, "..." from the model; the unchanged quotes stay as they are', () => {
    const file = 'Titel\r\nEr sagte: „Anführungszeichen“ sind wichtig.\r\nEnde „gut“\r\n';
    expect(edit(file, 'Er sagte: "Anführungszeichen" sind wichtig.', 'Er sagte: "Anführungszeichen" sind sehr wichtig.'))
      .toEqual({ ok: true, matched: 'typography', content: 'Titel\r\nEr sagte: „Anführungszeichen“ sind sehr wichtig.\r\nEnde „gut“\r\n' });
  });

  it('dashes and no-break spaces', () => {
    const file = `Öffnungszeiten: Mo${NBSP}–${NBSP}Fr, 9–17${NBSP}Uhr\nPreis: 20${NBSP}€\n`;
    expect(edit(file, 'Mo - Fr, 9-17 Uhr', 'Mo - Fr, 9-18 Uhr')).toMatchObject({ ok: true, content: `Öffnungszeiten: Mo${NBSP}–${NBSP}Fr, 9–18${NBSP}Uhr\nPreis: 20${NBSP}€\n` });
    expect(edit(file, 'Preis: 20 €', 'Preis: 25 €')).toMatchObject({ ok: true, content: `Öffnungszeiten: Mo${NBSP}–${NBSP}Fr, 9–17${NBSP}Uhr\nPreis: 25${NBSP}€\n` });
  });

  it('the other way round: the model writes curly, the file has plain; what the model wants changed is changed', () => {
    expect(edit('say "hi" - now\n', 'say “hi” – now', 'say “bye” – now')).toMatchObject({ ok: true, content: 'say "bye" - now\n' });
    expect(edit('Er rief “Hallo” laut\n', '"Hallo"', '„Hallo“')).toMatchObject({ ok: true, content: 'Er rief „Hallo“ laut\n' });
  });

  it('several lines, Windows line ends and a space at a line end', () => {
    const file = 'a\r\n„Eins“ \r\n„Zwei“ – ja\r\nb „c“\r\n';
    const r = edit(file, '"Eins"\n"Zwei" - ja', '"Eins"\n"Drei" - ja');
    expect(r).toMatchObject({ ok: true });
    const content = (r as { content: string }).content;
    expect(content.startsWith('a\r\n')).toBe(true);
    expect(content.endsWith('\r\nb „c“\r\n')).toBe(true);
    expect(content).toContain('Drei');
  });

  it('two changed lines: the line between them and the rest of both keep their quotes', () => {
    expect(edit('„A“ – 1\n„B“ – 2\n„C“ – 3\n', '"A" - 1\n"B" - 2\n"C" - 3', '"A" - 9\n"B" - 2\n"C" - 8')).toMatchObject({ ok: true, content: '„A“ – 9\n„B“ – 2\n„C“ – 8\n' });
  });

  it('two places that fit are refused, and so is a text with other words', () => {
    const file = '„Ja“ und “Ja”\n';
    expect(edit(file, '"Ja"', '"Nein"')).toMatchObject({ ok: false, code: 'anchor_ambiguous' });
    expect(edit(file, '"Nein"', '"Ja"')).toMatchObject({ ok: false, code: 'anchor_not_found' });
  });

  it('an exact place wins over one that is only similar', () => {
    expect(edit('"Ja" und „Ja“\n', '"Ja"', '"Nein"')).toMatchObject({ ok: true, matched: 'exact', content: '"Nein" und „Ja“\n' });
  });

  it('the model is told that the file has other characters', () => {
    expect(quotedTextNote('typography' as never)).toMatch(/quotes, dashes or spaces/);
  });
});
