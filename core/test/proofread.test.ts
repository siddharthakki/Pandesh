import { describe, expect, it } from 'vitest';
import { greets, plausible, proofread, proofreadArguments, wantsProofreading } from '../runtime/proofread';

/** A model on another local engine is asked over HTTP: `slips` answers the first question, `pick` each choice between A and B. */
function deps(slips: Array<{ wrong: string; right: string }> | string, pick: (a: string, b: string) => string) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    if (String(url).endsWith('/api/ps')) return new Response(JSON.stringify({ models: [{ name: 'm', context_length: 8192 }] }));
    const body = JSON.parse(init.body) as { messages: Array<{ content: string }> };
    const user = body.messages[1].content; asked.push(user);
    const two = /^A: ([\s\S]*?)\n\nB: ([\s\S]*)$/.exec(user);
    return new Response(JSON.stringify({ message: { content: two ? JSON.stringify({ letter: pick(two[1], two[2]) }) : typeof slips === 'string' ? slips : JSON.stringify({ slips }) } }));
  }) as unknown as typeof fetch;
  return { asked, d: { baseUrl: 'http://x', model: 'm', fetchImpl } };
}
const LETTER = 'Hallo Frau Beispiel,\n\nleider können wir leider nicht kommen. Der Zug fährt um 14:20 Uhr ab.\n\nViele Grüße';

describe('a letter inside a tool call', () => {
  const slip = [{ wrong: 'leider können wir leider nicht', right: 'leider können wir nicht' }]; const better = (a: string) => (a.includes('wir leider') ? 'B' : 'A');
  it('a Word file is read as one text and put back part by part', async () => {
    const args = { blocks: [{ type: 'heading', text: 'Absage' }, { type: 'paragraph', text: 'Hallo Frau Beispiel,' }, { type: 'paragraph', text: 'leider können wir leider nicht kommen.\nDer Zug fährt nicht.' }, { type: 'bullets', items: ['Samstag bleibt frei', 'Sonntag auch'] }] };
    expect(await proofreadArguments(deps(slip, better).d, 'create_office_document', args, false)).toEqual({ found: 1, corrected: 1 });
    expect(args.blocks[2]).toEqual({ type: 'paragraph', text: 'leider können wir nicht kommen.\nDer Zug fährt nicht.' }); expect(args.blocks[0].text).toBe('Absage'); expect(args.blocks[3].items).toEqual(['Samstag bleibt frei', 'Sonntag auch']);
  });
  it('a mail draft as well; one with HTML beside it, or a file that is no letter, is left alone', async () => {
    const mail: Record<string, unknown> = { bodyText: LETTER }; await proofreadArguments(deps(slip, better).d, 'gmail_create_draft', mail, false); expect(mail.bodyText).not.toContain('wir leider');
    const both = { bodyText: LETTER, bodyHtml: '<p>x</p>' }; expect(await proofreadArguments(deps(slip, better).d, 'gmail_create_draft', both, false)).toBeNull(); expect(both.bodyText).toBe(LETTER);
    expect(await proofreadArguments(deps(slip, better).d, 'create_office_document', { blocks: [{ type: 'paragraph', text: 'leider können wir leider nicht kommen, sagt das Protokoll.' }] }, false)).toBeNull();
    expect(greets('Sehr geehrte Damen und Herren,')).toBe(true); expect(greets('# Protokoll\nHallensport')).toBe(false);
  });
});

describe('a second look at a text for somebody else', () => {
  it('takes a correction that the blind choice confirms, and changes nothing else', async () => {
    const { d } = deps([{ wrong: 'leider können wir leider nicht', right: 'leider können wir nicht' }], (a) => (a.includes('wir leider') ? 'B' : 'A'));
    expect(await proofread(d, LETTER)).toEqual({ text: LETTER.replace('wir leider nicht', 'wir nicht'), corrected: 1, found: 1 });
  });
  it('one vote for the new and one for "both" is enough; one for the old is not, nor two for "both"', async () => {
    const slip = [{ wrong: 'leider können wir leider nicht', right: 'leider können wir nicht' }];
    const isOld = (s: string) => s.includes('wir leider');
    expect((await proofread(deps(slip, (a) => (isOld(a) ? 'B' : 'S')).d, LETTER)).corrected).toBe(1);
    expect((await proofread(deps(slip, () => 'A').d, LETTER)).text).toBe(LETTER);
    expect((await proofread(deps(slip, () => 'S').d, LETTER)).text).toBe(LETTER);
    expect((await proofread(deps(slip, () => 'I think so').d, LETTER)).text).toBe(LETTER);
  });
  it('shows the model the one sentence, not the letter', async () => {
    const { d, asked } = deps([{ wrong: 'leider nicht kommen', right: 'nicht kommen' }], () => 'S');
    await proofread(d, LETTER);
    expect(asked[1]).toBe('A: leider können wir leider nicht kommen.\n\nB: leider können wir nicht kommen.');
  });
  it('never touches figures, places to fill in, addresses or what is not there', () => {
    expect(plausible(LETTER, 'um 14:20 Uhr', 'um 14:30 Uhr')).toBe(false);
    expect(plausible('Sehr geehrte/r [Name], hallo', 'geehrte/r [Name]', 'geehrte Frau')).toBe(false);
    expect(plausible('Mail an a@b.example', 'an a@b.example', 'an A')).toBe(false);
    expect(plausible(LETTER, 'steht nicht da', 'x')).toBe(false);
    expect(plausible(LETTER, 'Viele Grüße', 'Viele Grüße')).toBe(false);
  });
  it('the same word twice as a choice is one word, with or without a model', async () => {
    const text = 'Wir wünschen euch/euch ein schönes Fest und viel Spaß. Der Betrag und/oder das Datum fehlen.';
    expect((await proofread(deps('no idea', () => 'S').d, text)).text).toBe(text.replace('euch/euch', 'euch'));
  });
  it('an unreadable answer or no model leaves the text', async () => {
    expect((await proofread(deps('no idea', () => 'B').d, LETTER)).text).toBe(LETTER);
    const down = { baseUrl: 'http://x', model: 'm', fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch };
    expect((await proofread(down, LETTER)).text).toBe(LETTER);
  });
  it('a slip entry that is not an object is skipped, not fatal', async () => {
    const raw = JSON.stringify({ slips: [null, { wrong: 'leider können wir leider nicht', right: 'leider können wir nicht' }] });
    const { d } = deps(raw, (a) => (a.includes('wir leider') ? 'B' : 'A'));
    expect(await proofread(d, LETTER)).toEqual({ text: LETTER.replace('wir leider nicht', 'wir nicht'), corrected: 1, found: 2 });
  });
  it('English text and very short or long ones cost nothing', () => {
    expect(wantsProofreading('Hi team, the meeting is moved to Friday because the room is not free on Monday.')).toBe(false);
    expect(wantsProofreading(`Here is a polite German version of it:\n\n${LETTER}`)).toBe(true);
    expect(wantsProofreading('Hallo')).toBe(false);
    expect(wantsProofreading(LETTER.repeat(60))).toBe(false);
  });
});
