/** What a look into the open folder answers is neither asked nor left for the person to find: an old value in a second file, the only page there is, a described repair (23 Dec 2026). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findLeftovers, namePlaces, onlyOneThatFits, replacedValues } from '../runtime/folderLook';
import { leftoversNow } from '../runtime/turnFacts';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, type PiHarness, type ScriptedReply } from './support/piHarness';

let dir: string; beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-look-')); }); afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } };
const edit = (from: string, to: string, file = 'index.html') => ({ file: path.join(dir, file), diff: `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n <main>\n-${from}\n+${to}\n </main>` });
const left = (from: string, to: string, request = '') => findLeftovers(dir, replacedValues([edit(from, to)]), request).map((l) => `${l.file}:${l.line}`);

describe('an old value in another file', () => {
  it('a phone number, however it is written, also in the link that dials and in the same file', () => {
    put({ 'index.html': '<p>x</p>\n<a href="tel:+4989123456">call</a>', 'team.html': '<p>\nTel. 089 / 12 34 56\n</p>', 'sub/contact.html': '<b>089 123456</b>', 'notes.txt': '089 123456', 'index-old.html': '089 123456', 'node_modules/a/x.html': '089 123456' });
    expect(left('Phone 089 123456', 'Phone 089 654321')).toEqual(['index.html:2', 'team.html:2', 'sub/contact.html:1']);
  });
  it('an address, a name, a mail address', () => {
    put({ 'a.html': 'Rose Lane 12', 'b.html': 'ask Anna Berger', 'c.html': 'mail old@club.example' });
    expect(left('Rose Lane 12', 'Mill Street 4')).toEqual(['a.html:1']); expect(left('ask Anna Berger', 'ask Lena Vogt')).toEqual(['b.html:1']); expect(left('old@club.example', 'new@club.example')).toEqual(['c.html:1']);
  });
  it('a price or a time counts only about the same thing', () => { put({ 'a.html': '<li>Haircut 25 €</li>\n<li>Massage 25 €</li>' }); expect(left('Haircut: 25 €', 'Haircut: 28 €')).toEqual(['a.html:1']); });
  it.each([['since 2019', 'since 2020'], ['10 beds', '12 beds'], ['green', 'blue'], ['Phone 089 123456', 'Phone 089 654321 (was 089 123456)'], ['Phone 089 123456', 'no phone'], ['<p>We are happy to see you.</p>', '<p>Come and see us.</p>']])('says nothing: %s -> %s', (from, to) => { put({ 'a.html': '2019 10 green 089 123456 We are happy to see you.' }); expect(left(from, to)).toEqual([]); });
  it('"only on the first page" is respected', () => { put({ 'a.html': '089 123456' }); expect(left('089 123456', '089 654321', 'Change the number only in index.html')).toEqual([]); expect(left('089 123456', '089 654321', 'Ändere die Nummer nur auf der Startseite')).toEqual([]); });
  it('a new file whose own numbering was changed has no old value left in it (paper theatre, 2026-12-24)', () => {
    put({ 'a.html': 'title: "Scene 1 · A Dream"\ntitle: "Scene 2 · Practice"' }); const file = path.join(dir, 'a.html');
    const calls = [{ tool: 'write_file', status: 'completed', result: { details: { absolutePath: file, activity: { diff: '-title: "Scene 1 · Practice"\n+title: "Scene 2 · Practice"' } } } }];
    expect(leftoversNow(calls as never, dir, '')).toHaveLength(1); expect(leftoversNow(calls as never, dir, '', (f) => f === file)).toEqual([]);
  });
  it('names file, lines and value', () => { put({ 'a.html': '089 123456\n\n089 123456' }); expect(namePlaces(findLeftovers(dir, replacedValues([edit('089 123456', '089 654321')])))).toBe('a.html (lines 1, 3: 089 123456)'); });
});
describe('"which one?" with one that fits', () => {
  const ask = 'Which page do you mean? Just give me its name.';
  it('is answered by the folder', () => { put({ 'start.html': '', 'style.css': '', 'logo.png': '' }); expect(onlyOneThatFits(dir, 'Make my page prettier', ask)).toEqual({ file: 'start.html', what: 'page' }); expect(onlyOneThatFits(dir, 'Mach die Seite bunter', 'Welche Datei meinst du?')).toEqual({ file: 'start.html', what: 'page' }); expect(onlyOneThatFits(dir, 'Make the photo smaller', 'Could you upload the photo?')).toEqual({ file: 'logo.png', what: 'picture' }); });
  it('stands when there are two, none, or it asks something else', () => { put({ 'a.html': '', 'b.html': '' }); expect(onlyOneThatFits(dir, 'Make my page prettier', ask)).toBeNull(); expect(onlyOneThatFits(dir, 'Fix my table', 'Which table do you mean?')).toBeNull(); fs.rmSync(path.join(dir, 'b.html')); for (const r of ['Which colours do you like on the page?', 'The page is prettier now.', 'Do you want a dark page?']) expect(onlyOneThatFits(dir, 'Make my page prettier', r), r).toBeNull(); });
});
describe('whole turns', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const write = (filePath: string, find: string, replace: string): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath, find, replace } } }); const said = (call: { messages: unknown }) => JSON.stringify(call.messages);
  const SITE = { 'index.html': '<!DOCTYPE html><html><body><p>Phone 089 123456</p></body></html>\n', 'team.html': '<!DOCTYPE html><html><body>\n<p>Phone 089 123456</p></body></html>\n' };
  const ASK = 'The phone number on our site is wrong, the new one is 089 654321.';
  it('the second file is named once, and then changed', async () => {
    let step = 0; h = await createPiHarness({ files: SITE, script: (c) => { step += 1; if (step === 1) return write('index.html', '089 123456', '089 654321'); return /team\.html \(line 2: 089 123456\)/.test(said(c)) && fs.readFileSync(path.join(h!.workspace, 'team.html'), 'utf8').includes('123456') ? write('team.html', '089 123456', '089 654321') : { text: 'The number is changed.' }; } });
    const t = await h.run(ASK); expect(fs.readFileSync(path.join(h.workspace, 'team.html'), 'utf8')).toContain('089 654321'); expect(t.reply).not.toMatch(/Not changed everywhere/); expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
  }, 90_000);
  it('when it stays, the reply says where, and it is partly done', async () => {
    let step = 0; h = await createPiHarness({ files: SITE, script: () => (++step === 1 ? write('index.html', '089 123456', '089 654321') : { text: 'The number was changed successfully.' }) });
    const t = await h.run(ASK); expect(t.reply).toMatch(/still missing the new value in team\.html \(line 2: 089 123456\)/); expect(t.reply).toMatch(/^\*\*PARTLY DONE\*\*/); expect(getTurnReceipt(h.db, t.attemptId)!.state).toBe('PARTIAL'); expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
  }, 90_000);
  it('one page in the folder: the question goes back with its name, once', async () => {
    let step = 0; h = await createPiHarness({ files: { 'index.html': SITE['index.html'], 'style.css': 'p{}' }, script: (c) => { step += 1; return step === 1 ? { text: 'Happy to! Which page do you mean? Just give me the name of the file.' } : /exactly one page, index\.html/.test(said(c)) && fs.readFileSync(path.join(h!.workspace, 'index.html'), 'utf8').includes('<p>') ? write('index.html', '<p>', '<p style="color:navy">') : { text: 'index.html has navy text now.' }; } });
    const t = await h.run('My page looks dull, can you make it prettier?'); expect(fs.readFileSync(path.join(h.workspace, 'index.html'), 'utf8')).toContain('navy'); expect(t.reply).toContain('navy text now'); expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
  }, 90_000);
  it('a repair that is only described goes back to be made, although the task record was kept', async () => {
    let step = 0; const CODE = 'export function add(a, b) { return a - b; }\n';
    const record = { tool: { name: 'update_task_outcome', args: { objective: 'Fix add', status: 'in_progress', successCriteria: ['add adds'] } } } as ScriptedReply;
    h = await createPiHarness({ files: { 'sum.js': CODE }, script: () => { step += 1; return step === 1 ? { tool: { name: 'read_file', args: { filePath: 'sum.js' } } } : step === 2 ? record : step === 3 ? { text: 'I found the bug: it subtracts. In sum.js, please apply the following change:\n\n```js\nreturn a + b;\n```' } : step === 4 ? write('sum.js', 'a - b', 'a + b') : { text: 'sum.js adds now.' }; } });
    const t = await h.run('The program in this folder adds wrong: 2 and 3 gives -1. Can you fix it?'); expect(fs.readFileSync(path.join(h.workspace, 'sum.js'), 'utf8')).toContain('a + b'); expect(t.reply).toContain('sum.js adds now.');
  }, 90_000);
});
