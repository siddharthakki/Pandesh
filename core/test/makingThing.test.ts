import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asksAboutThings, thingToMake } from '../runtime/makingThing';
import { selectChatTools } from '../runtime/chatToolSelection';
import { MAX_PAGE_WORDS, writeDesign } from '../runtime/workshopDesignWriter';
import * as http from 'node:http';
import { MAKING, TALKING, TWO_SENTENCES, UNSEEN, UNSEEN_2, UNSEEN_TALK, UNSEEN_TALK_2 } from './support/makingWordings';
import { missingFor, NEED_IS, openCatalogue } from './support/firstCallTools';

const ALL_MAKING = [...MAKING, ...UNSEEN, ...UNSEEN_2, ...TWO_SENTENCES]; const ALL_TALK = [...TALKING, ...UNSEEN_TALK, ...UNSEEN_TALK_2];
const NAMES = [...new Set([...Object.values(NEED_IS).flat(), 'request_tools', 'calculate', 'read_file', 'list_directory'])];
// media_produce_video belongs to no group and is shown whenever it is there; the bridge decides that (piCapabilityBridge.ts).
const caps = new Map(['create_design', 'verify_web_artifact', 'create_office_document', 'export_document_pdf', 'media_produce_video'].map((n) => [n, { capabilityId: n.startsWith('create_d') ? 'workshop' : n.startsWith('verify') ? 'browser' : n.startsWith('media') ? 'media-production' : 'document-tools', deferred: true }]));
const pick = (requestText: string, extra: Record<string, unknown> = {}) => selectChatTools(NAMES, { requestText, capabilities: caps, folderOpen: true, ...extra });

describe('a request to make, change or repair a thing gets the tools for it', () => {
  it.each(ALL_MAKING)('$text', (w) => { expect(missingFor(w.needs.filter((n) => n !== 'files' || !w.noFolder), pick(w.text, { folderOpen: !w.noFolder }).offered)).toEqual([]); });
  it('"make it bigger" means the thing of the message before; a new subject does not', () => {
    expect(pick('Mach es bitte größer', { previousUserText: 'Bau mir eine Seite für den Hofladen' }).offered.has('create_design')).toBe(true);
    expect(pick('What is the capital of Portugal?', { previousUserText: 'Bau mir eine Seite für den Hofladen' }).making.kinds.size).toBe(0);
  });
});

describe('a message about a thing stays chat', () => {
  it.each(ALL_TALK.map((text) => ({ text })))('$text', ({ text }) => { expect([...thingToMake(text, { folderOpen: true }).kinds]).toEqual([]); });
  it('a text about a thing is a text, and a thing to be used is not made', () => {
    for (const ask of ['Write an email about my website', 'Schreib eine Nachricht wegen der Homepage', 'Make a list of good board games', 'Print the letter', 'Zeig mir die Tabelle', 'Spiel das Video ab', 'Ich will ein Spiel kaufen', 'What do these slides say?']) expect([...thingToMake(ask, { folderOpen: true }).kinds], ask).toEqual([]);
  });
  it('a question in general brings no tools; one about something that is there keeps them', () => {
    for (const ask of ['What makes a good website?', 'Why do so many web pages show cookie banners?', 'Which spreadsheet program is easiest?', 'Kannst du mir sagen, was ein Skript ist?']) { expect(asksAboutThings(ask), ask).not.toBeNull(); expect([...pick(ask).offered].filter((n) => n !== 'media_produce_video').sort(), ask).toEqual(['calculate', 'request_tools']); }
    for (const ask of ['What does my page say?', 'How many rows does members.xlsx have?', 'Is the script running?', 'Wie viele Folien hat die Präsentation?']) expect(asksAboutThings(ask), ask).toBeNull();
  });
  it('a long text is read quickly', () => {
    const text = `Please look at this. ${'The page and the game of our club, can you, bitte und dann, '.repeat(66)}`; const t = performance.now();
    for (let i = 0; i < 10; i += 1) { thingToMake(text, { folderOpen: true }); asksAboutThings(text); } expect((performance.now() - t) / 10).toBeLessThan(100);
  });
});

describe('the first call of a whole turn', () => {
  let c: Awaited<ReturnType<typeof openCatalogue>>; beforeAll(async () => { c = await openCatalogue(); }); afterAll(async () => { await c.close(); });
  it('shows the tools with the real catalogue, with and without a folder', async () => {
    for (const w of [MAKING[7], MAKING[17], MAKING[25], MAKING[31], MAKING[41], MAKING[45], MAKING[12]]) expect(missingFor(w.needs, (await c.first(w.text, w.noFolder)).tools), w.text).toEqual([]);
  }, 60_000);
  it('ordinary chat carries no more than before', async () => {
    for (const [ask, most] of [['What is the capital of Portugal?', 4], ['Wie koche ich Linsen, ohne dass sie zerfallen?', 4], ['What makes a good website?', 4]] as const) expect((await c.first(ask)).tools.size, ask).toBeLessThanOrEqual(most);
  }, 60_000);
});

it('the writer of a page reads all of a long description', async () => {
  let got = ''; const server = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }).on('end', () => { got = b; res.end(JSON.stringify({ message: { content: '{}' } })); }); }); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try { await writeDesign(`A price list. ${'Bread roll 0.45 EUR, open 7 to 18. '.repeat(120)}LAST LINE`, { model: 'm', ollamaUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` } as never); } finally { server.close(); }
  expect(MAX_PAGE_WORDS).toBeGreaterThan(4_000); expect(got).toContain('LAST LINE');
}, 30_000);
