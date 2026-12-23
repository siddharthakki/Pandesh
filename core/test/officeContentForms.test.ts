/** Office content as models write it: an empty paragraph is space, a deck may come as headings and points, and what will be refused is refused before the person is asked. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { createDocumentToolsAdapter, normalizeDocBlocks, officeContent, slidesFromBlocks } from '../runtime/documentToolsCapability';
import { afterToolResult, createPiHarness, type PiHarness } from './support/piHarness';

const p = (text: unknown) => ({ type: 'paragraph', text }); const head = (text: string, level = 1) => ({ type: 'heading', text, level });
let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
const cards = () => h!.db.all<{ summary: string }>('SELECT summary FROM approvals').filter((r) => (JSON.parse(r.summary) as { toolName?: string }).toolName === 'create_office_document').length;
async function make(args: Record<string, unknown>, ask: string) {
  const told: string[] = []; h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: (call) => { const r = afterToolResult(call); if (r) told.push(r); return r ? { text: 'The file is there.' } : { tool: { name: 'create_office_document', args } }; } });
  await h.run(ask); const file = path.join(h.workspace, String(args.output)); return { told: told.join('\n'), file, there: fs.existsSync(file) };
}
const part = async (file: string, name: string) => (await JSZip.loadAsync(fs.readFileSync(file))).file(name)?.async('string');

describe('letters', () => {
  it('an empty paragraph is a blank line; one without any text field is a slip', () => {
    for (const blank of ['', ' ', '\n']) expect(normalizeDocBlocks([p('Dear Sam'), p(blank), p('Bye')])).toEqual({ blocks: [p('Dear Sam'), p(''), p('Bye')] });
    expect(normalizeDocBlocks([p('Dear Sam'), { type: 'paragraph' }])).toEqual({ problem: 'block 2 (paragraph) has no "text"' }); expect(normalizeDocBlocks([p(''), p(' ')])).toEqual({ problem: '"blocks" holds no text' });
  });
  it('the letter is written with its blank lines, with one card', async () => {
    const r = await make({ output: 'letter.docx', blocks: [p('Sam Reed'), p(''), p('Dear neighbours,'), p(' '), p('Bye')] }, 'Write a letter to the neighbours as letter.docx'); expect(r.there).toBe(true); expect(cards()).toBe(1);
    expect((await part(r.file, 'word/document.xml'))!.match(/<w:p[ >]/g)!.length).toBeGreaterThanOrEqual(5);
  }, 90_000);
});
it('the kind of a block as its key, and a level without a kind (a letter, 23 Dec 2026)', () => {
  expect(normalizeDocBlocks([{ level: 1, text: 'Heizung' }, { paragraph: 'Guten Tag,' }, { bullets: [{ text: 'Mira' }, 'Jonas'] }, { table: [['a', 'b']] }])).toMatchObject({ blocks: [{ type: 'heading', level: 1, text: 'Heizung' }, { type: 'paragraph', text: 'Guten Tag,' }, { type: 'bullets', items: ['Mira', 'Jonas'] }, { type: 'table', rows: [['a', 'b']] }] });
});
describe('no card for what cannot be written', () => {
  it.each([['letter.docx', { blocks: [p('Hello'), { type: 'paragraph' }] }, /block 2 \(paragraph\) has no "text"/], ['costs.xlsx', { sheets: [{ name: 'A', rows: [['x', { formula: 'SUM(B2:' }]] }] }, /cell B1/], ['costs.xlsx', { blocks: [p('x')] }, /"sheets": \[/], ['deck.pptx', { blocks: [head('Our garden'), p('Since 2019')] }, /"slides": \[\{"title"/]] as const)('%s', async (output, args, says) => {
    const r = await make({ output, ...args }, `Make ${output} for me`); expect(r.told).toMatch(says); expect(cards()).toBe(0); expect(r.there).toBe(false);
  }, 90_000);
});
describe('slides', () => {
  it('headings with points under them are slides', () => {
    expect(slidesFromBlocks([head('Our garden'), p('Since 2019\n40 beds'), head('Costs', 2), { type: 'bullets', items: ['12 euros', ' '] }, p('')])).toEqual({ slides: [{ title: 'Our garden', bullets: ['Since 2019', '40 beds'] }, { title: 'Costs', bullets: ['12 euros'] }] });
  });
  it.each<[string, unknown[]]>([['one heading for everything', [head('Garden'), p('a'), p('b')]], ['text before the first heading', [p('Welcome'), head('A'), head('B')]], ['a table', [head('A'), { type: 'table', rows: [['x']] }, head('B')]], ['no heading', [p('a'), p('b')]]])('not guessed: %s', (_n, blocks) => { expect(slidesFromBlocks(blocks)).toBeNull(); expect(officeContent('pptx', { blocks })).toMatchObject({ problem: expect.stringMatching(/one entry for each slide/) }); });
  it('blocks beside the slides are the title slide, and nothing of them is lost', () => expect(officeContent('pptx', { slides: [{ title: 'X' }], blocks: [head('A'), head('B')] })).toEqual({ slides: [{ title: 'A', bullets: ['B'] }, { title: 'X' }] }));
  it('as many slides as were asked for: no title slide on top of them', async () => {
    const slides = ['Garden', 'Beds', 'Costs'].map((title) => ({ title, bullets: ['a'] })); const count = async (file: string) => Object.keys((await JSZip.loadAsync(fs.readFileSync(file))).files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length;
    const three = await make({ output: 'three.pptx', title: 'Our garden 2026', slides }, 'Make a presentation three.pptx about our garden, three slides'); expect(await count(three.file)).toBe(3); expect(three.told).not.toMatch(/the user asked for/);
    const four = await make({ output: 'four.pptx', title: 'Our garden 2026', slides }, 'Make a presentation four.pptx about our garden, four slides'); expect(await count(four.file)).toBe(4);
    const five = await make({ output: 'five.pptx', title: 'Our garden 2026', slides }, 'Make a presentation five.pptx about our garden, five slides'); expect(five.told).toMatch(/the user asked for 5 slides, and this has 4/);
  }, 90_000);
  it('the deck is made from the blocks', async () => {
    const r = await make({ output: 'garden.pptx', blocks: [head('Our garden'), p('Since 2019'), head('What it costs'), p('12 euros')] }, 'Make a presentation garden.pptx about our garden, two slides'); expect(r.there).toBe(true); expect(await part(r.file, 'ppt/slides/slide2.xml')).toContain('12 euros'); expect(await part(r.file, 'ppt/slides/slide3.xml')).toBeUndefined();
  }, 90_000);
});
