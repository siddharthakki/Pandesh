import { describe, expect, it } from 'vitest';
import { lastingWishOf, mayHoldLater } from '../runtime/lastingWish';
import { aboutTheSame } from '../domain/memory';

const deps = (answer: unknown) => ({
  baseUrl: 'http://x', model: 'm',
  fetchImpl: (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/api/ps') ? { models: [{ name: 'm', context_length: 8192 }] } : { message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }))) as unknown as typeof fetch,
});

describe('a wish for later is kept by a record', () => {
  it('is looked for when it was said in general, or the reply promises it', () => {
    for (const m of ['No, by date please, and always with a total.', 'Three bullet points for meeting notes, next time as well.', 'Bitte künftig ohne Banane', 'I only drink tea', 'Ich esse kein Fleisch', 'Nächstes Mal bitte auf Englisch']) expect(mayHoldLater(m, 'Here it is.'), m).toBe(true);
    expect(mayHoldLater('In miles please.', 'About 293 miles. Noted: miles from now on.')).toBe(true);
    expect(mayHoldLater('Sortier nach Datum.', 'Gemerkt.\n\n| a | b |')).toBe(true);
  });
  it('not for a plain change, a question, a job that repeats, or a promise inside a letter', () => {
    expect(mayHoldLater('Shorter please.', 'Here is the short version.')).toBe(false);
    expect(mayHoldLater('Why do cats always land on their feet?', 'They turn in the air.')).toBe(false);
    expect(mayHoldLater('Always remind me on Monday to water the plants', 'Done.')).toBe(false);
    expect(mayHoldLater('Schick mir jeden Morgen das Wetter, immer um 7', 'Eingerichtet.')).toBe(false);
    expect(mayHoldLater('Write an apology to my boss.', 'Here is a draft:\n\nI will be on time from now on.\n\nDo you want it shorter?')).toBe(false);
  });
  it('takes the wording of the model only when it says that it holds, and adds no figure', async () => {
    expect(await lastingWishOf(deps({ holds: true, about: 'cost tables', rule: 'Sort by date and end with a total.' }), 'by date, always with a total', 'Make a table')).toEqual({ about: 'cost tables', rule: 'Sort by date and end with a total.' });
    expect(await lastingWishOf(deps({ holds: false, about: '', rule: '' }), 'x always', '')).toBeNull();
    expect(await lastingWishOf(deps({ holds: true, about: 'meetings', rule: 'Always at 9 in room 4.' }), 'always at 9', '')).toBeNull();
    expect(await lastingWishOf(deps('sorry'), 'always', '')).toBeNull();
  });
  it('two wishes contradict each other only when they are about the same thing', () => {
    expect(aboutTheSame('Answer in German.', 'Answer in English.')).toBe(true);
    expect(aboutTheSame('Mag keine Bananen', 'Mag keine Pilze')).toBe(false);
    expect(aboutTheSame('Keep answers short, one sentence for facts.', 'When translating, add a pronunciation hint.')).toBe(false);
  });
});
