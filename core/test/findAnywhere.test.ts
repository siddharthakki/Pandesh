import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { aboutThem, findAnywhereTool, nowhere, papersFor, lookEverywhere, onScreen, papersFact, unseenPapers } from '../runtime/findAnywhere';
import { chatWords } from '../runtime/chatSearch';
import { Papers } from '../runtime/papers';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';

let box = ''; let docs = ''; let data = ''; let db: CoreDatabase; let papers: Papers; const asked: Array<[string, Record<string, unknown>]> = [];
const google = async (tool: string, args: Record<string, unknown>) => { asked.push([tool, args]); return { ok: true, text: tool === 'gmail_search' ? (String(args.query).startsWith('{') ? 'Google account: a\n{"results":[{"id":"m1","subject":"Your clutch is ready"}]}' : '{"results":[]}') : '{"events":[{"id":"e1","title":"Garage"}]}' }; };
const deps = (over = {}) => ({ db, dataDir: data, conversationId: null, google, room: () => 10_000, papers, ...over });
beforeEach(async () => {
  box = fs.mkdtempSync(path.join(os.tmpdir(), 'anywhere-')); docs = path.join(box, 'Documents'); data = path.join(box, 'data'); fs.mkdirSync(docs); fs.mkdirSync(data); asked.length = 0;
  db = openDatabase(path.join(data, 'core.db')); runMigrations(db);
  fs.writeFileSync(path.join(docs, 'garage.txt'), 'Garage Nunner, clutch replaced, 1140 EUR'); fs.writeFileSync(path.join(docs, 'IMG_7.png'), 'x'); for (let i = 0; i < 15; i += 1) fs.writeFileSync(path.join(docs, `n${i}.txt`), `note ${i} about the garden`);
  fs.writeFileSync(path.join(data, 'observations.json'), JSON.stringify({ sessions: [{ app: 'chrome', title: 'Clutch repair cost - Search', start: Date.parse('2026-05-02T10:00:00Z'), end: 0 }, { app: 'x', title: '', start: 1, end: 2 }] }));
  papers = new Papers(data, { roots: () => [docs], readable: () => true, scan: async () => ({ pages: ['Parkausweis Birkenhof gültig bis 31. März 2027, Nummer 4471'], more: 0 }) }); await papers.list(); await papers.read({ budgetMs: 30_000, scans: true });
});
afterEach(() => { papers.close(); db.close(); fs.rmSync(box, { recursive: true, force: true }); });

describe('one search over everything of the person', () => {
  it('asks all places at once and says where each thing stands', async () => {
    const r = await lookEverywhere(deps(), 'clutch garage');
    expect(r.text).toContain('garage.txt'); expect(r.text).toContain('Your clutch is ready'); expect(r.text).toContain('Clutch repair cost'); for (const w of ['papers', 'mail', 'other chats', 'titles of windows']) expect(r.text.split('Looked into: ')[1]).toContain(w); expect(r.found).toBeGreaterThanOrEqual(3);
    expect(asked.map((a) => a[1].query)).toEqual(['clutch garage', '{clutch garage}']); // all words first, then any
  }, 30_000);
  it('asked in English for something that stands in a German paper', async () => {
    fs.writeFileSync(path.join(docs, 'heizung.txt'), 'Wartungsprotokoll Heizkessel, Kosten 189,00 EUR, nächste Wartung im März'); fs.writeFileSync(path.join(docs, 'car.txt'), 'Oil change, next service in May'); await papers.list(); await papers.read({ budgetMs: 5_000 });
    expect(papersFor(papers, ['boiler service', 'Heizkessel Wartung'])[0]!.path).toContain('heizung.txt'); expect(nowhere(papers, 'boiler service')).toEqual(['boiler']);
    const tool = findAnywhereTool(deps({ google: null })); const both = (await tool.execute('1', { query: 'boiler service', other: 'Heizkessel Wartung' })).content[0].text; expect(both).toContain('189,00'); expect(both.indexOf('heizung.txt')).toBeLessThan(both.indexOf('car.txt'));
    const one = (await tool.execute('2', { query: 'boiler service' })).content[0].text; expect(one).toContain('car.txt'); expect(one).toContain('IN NO PAPER: "boiler"'); expect(one).toContain('other language');
    asked.length = 0; await lookEverywhere(deps(), 'boiler service', { other: 'Heizkessel Wartung' }); expect(asked[0]![1].query).toBe('{(boiler service) (Heizkessel Wartung)}');
  }, 30_000);
  it('a scan is found by its words and opened as text', async () => {
    const tool = findAnywhereTool(deps({ google: null })); const r = (await tool.execute('1', { query: 'Parkausweis' })).content[0].text; expect(r).toContain('[scan]'); expect(r).toContain('NOT looked into: mail and calendar');
    expect((await tool.execute('2', { open: path.join(docs, 'IMG_7.png') })).content[0].text).toContain('Nummer 4471'); expect((await tool.execute('3', { query: '' })).isError).toBe(true); expect((await tool.execute('4', { open: 'C:\\nowhere.pdf' })).isError).toBe(true);
  }, 30_000);
  it('a time goes to mail and calendar; one place that fails or hangs does not stop the others', async () => {
    await lookEverywhere(deps(), 'clutch', { from: '2026-05', to: '2026-05' }); expect(asked[0]![1].query).toBe('clutch after:2026/05/01 before:2026/06/01'); expect(asked.find((a) => a[0] === 'calendar_list_events')![1]).toEqual({ from: '2026-05-01', to: '2026-05-31T23:59' });
    const r = await lookEverywhere(deps({ google: async () => { throw new Error('token expired'); } }), 'clutch'); expect(r.text).toContain('garage.txt'); expect(r.text).toContain('mail (token expired)');
  }, 30_000);
  it('a scan that still waits is read when nothing else fits', async () => {
    const late = new Papers(data + '2', { roots: () => [docs], readable: () => true, scan: async () => ({ pages: ['Wartungsprotokoll Heizung, das Ventil ist undicht'], more: 0 }) }); fs.mkdirSync(data + '2'); await late.list(); await late.read({ budgetMs: 30_000 });
    expect(late.status().waiting).toBe(1); const r = await lookEverywhere(deps({ papers: late, google: null }), 'Heizung Ventil'); expect(r.text).toContain('IMG_7.png'); expect(late.status().waiting).toBe(0); late.close();
  }, 30_000);
  it('nothing found: says where it looked, never that there is nothing', async () => { const r = await lookEverywhere(deps({ google: null }), 'xylophonunterricht'); expect(r.found).toBe(0); expect(r.text).toMatch(/Looked into: .*(?:papers|chats)/s); }, 30_000);
  it('the turn knows of a paper with a rare word of the message, and of none for common words or the world', () => {
    expect(papersFact(papers, data, 'did we ever have the clutch replaced?')).toContain('garage.txt'); expect(papersFact(papers, data, 'what about my garden')).toBeNull(); expect(papersFact(papers, data, 'how does a clutch work')).toBeNull();
    expect(unseenPapers(papers, data, 'why did the clutch cost so much', '', '')[0]).toContain('garage.txt'); expect(unseenPapers(papers, data, 'why did the clutch cost so much', '', path.join(docs, 'garage.txt'))).toEqual([]);
  });
  it('a turn makes no paper copy where the background never ran', () => {
    const empty = path.join(box, 'empty'); fs.mkdirSync(empty); const none = new Papers(empty); expect(papersFact(none, empty, 'did we ever have the clutch replaced?')).toBeNull(); expect(unseenPapers(none, empty, 'why did the clutch cost so much', '', '')).toEqual([]); expect(fs.readdirSync(empty)).toEqual([]);
  });
  it('is at hand for what may be theirs, not for the world', () => {
    for (const m of ['where is the parking permit', 'did we pay the plumber', 'wann kommt der Bescheid', 'the ticket for tomorrow']) expect(aboutThem(m), m).toBe(true); for (const m of ['What is the capital of Norway?', 'how does a clutch work', 'write a poem about snow']) expect(aboutThem(m), m).toBe(false);
  });
  it('windows by their title and day', () => { expect(onScreen(data, chatWords('clutch'))).toHaveLength(1); expect(onScreen(data, chatWords('clutch'), '2026-06-01')).toEqual([]); expect(onScreen(path.join(box, 'none'), chatWords('clutch'))).toEqual([]); });
});
