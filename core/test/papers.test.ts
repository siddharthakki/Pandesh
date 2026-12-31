import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { MAX_TRIES, Papers, papersOn, papersTick } from '../runtime/papers';
import { buildMinimalPdf } from './fixtures/documentFixtures';

let box = ''; let docs = ''; let data = ''; let scans = 0; let answer: string[] | null = null; let open: Papers[] = [];
const make = () => { const p = new Papers(data, { roots: () => [docs], readable: () => true, scan: async () => { scans += 1; return answer ? { pages: answer, more: 0 } : null; } }); open.push(p); return p; };
const put = (f: string, t: string | Buffer) => { const p = path.join(docs, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); return p; };
beforeEach(() => { box = fs.mkdtempSync(path.join(os.tmpdir(), 'papers-')); docs = path.join(box, 'Documents'); data = path.join(box, 'data'); fs.mkdirSync(docs); fs.mkdirSync(data); scans = 0; answer = ['Stadtwerke Rechnung für Grünabfälle fällig am 15. Januar']; });
afterEach(() => { open.forEach((p) => p.close()); open = []; fs.rmSync(box, { recursive: true, force: true }); });
const all = async (p: Papers) => { await p.list(); await p.read({ budgetMs: 60_000, scans: true }); };

describe('the papers of the person', () => {
  it('finds a word in a text, a PDF, a scan and a name, with the page', async () => {
    put('notes/heater.txt', 'the electric heater ran in February'); put('invoice.pdf', buildMinimalPdf('Clutch replaced by Garage Nunner, 1140 EUR')); put('IMG_0231.png', Buffer.from([1, 2, 3])); put('Mietvertrag Birkenhof.txt', 'zwischen A und B');
    const p = make(); await all(p);
    expect(p.search('heater february')[0]).toMatchObject({ page: null, scan: false }); expect(p.search('clutch')[0]).toMatchObject({ page: 1 }); expect(path.basename(p.search('Grünabfälle Rechnung')[0].path)).toBe('IMG_0231.png');
    expect(p.search('grunabfalle')[0].scan).toBe(true); expect(p.search('mietvertrag')[0].text).toContain('zwischen'); expect(p.search('unicorn')).toEqual([]);
    expect(p.textOf(path.join(docs, 'IMG_0231.png'))).toContain('Stadtwerke'); expect(p.status()).toEqual({ on: true, papers: 4, read: 4, scans: 1, waiting: 0, unreadable: 0 });
  }, 120_000);
  it('leaves out secrets, program folders and what is no paper', async () => {
    put('my passwords.txt', 'hunter2'); put('proj/package.json', '{}'); put('proj/readme.md', 'x'); put('.hidden/a.txt', 'x'); put('movie.mp4', 'x'); put('recovery codes.txt', 'x'); put('ok.txt', 'fine');
    const p = make(); await all(p); expect(p.status().papers).toBe(1);
  });
  it('follows changes: a new text, a file that is gone, and nothing twice', async () => {
    const f = put('a.txt', 'old words'); const p = make(); await all(p); fs.writeFileSync(f, 'quite new words here'); fs.utimesSync(f, new Date(), new Date(Date.now() + 5_000)); await all(p);
    expect(p.search('old')).toEqual([]); expect(p.search('quite')).toHaveLength(1); fs.rmSync(f); await all(p); expect(p.status().papers).toBe(0); expect(p.search('quite')).toEqual([]);
  });
  it('a scan that cannot be read is tried twice and then left', async () => {
    answer = null; put('dark.jpg', 'x'); const p = make(); for (let i = 0; i < 5; i += 1) await all(p); expect(scans).toBe(MAX_TRIES); expect(p.status().unreadable).toBe(1);
  });
  it('hundreds of ticks, also after a restart, write nothing when nothing changed; a running turn goes first', async () => {
    put('a.txt', 'one'); put('b.png', 'x'); let p = make(); let busy = true;
    expect(await papersTick(p, data, () => busy)).toBe('busy'); expect(p.status().papers).toBe(0); busy = false; await papersTick(p, data, () => busy); expect(p.status().waiting).toBe(0);
    const changes = (x: Papers) => (x as unknown as { open: () => { get: (s: string) => { n: number } } }).open().get('SELECT total_changes() AS n').n;
    let was = changes(p); for (let i = 0; i < 200; i += 1) { await p.list(); expect(await papersTick(p, data, () => false)).toBe('idle'); } expect(changes(p)).toBe(was);
    p.close(); p = make(); await p.list(); was = changes(p); for (let i = 0; i < 200; i += 1) { await p.list(); await papersTick(p, data, () => false); } expect(changes(p)).toBe(was); expect(scans).toBe(1); expect(p.search('one')).toHaveLength(1);
  }, 60_000);
  it('off deletes what was kept and stays off; a broken copy is made anew', async () => {
    put('a.txt', 'one'); const p = make(); await all(p); expect(papersOn(data)).toBe(true); p.turn(false); expect(fs.existsSync(path.join(data, 'papers.db'))).toBe(false); expect(await papersTick(p, data, () => false)).toBe('off'); expect(p.status().on).toBe(false);
    p.turn(true); p.close(); fs.writeFileSync(path.join(data, 'papers.db'), 'not a database at all, but long enough to be looked at '.repeat(40)); const q = make(); await all(q); expect(q.search('one')).toHaveLength(1);
  });
});
