/**
 * Proof for everyday work (2026-12-22): 89 of 328 production turns did their work and ended "not checked", so nothing could be
 * learned from them. The turns below run the real engine, the real tools and a real file or row; only the model is scripted.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { coversRequest, verifyOfficeFile, xmlText } from '../runtime/callVerifiers';
import { launchApp } from '../runtime/appLaunch';
import { verifyAppWindow } from '../runtime/appWindows';
import { instantReply } from '../runtime/instantCommand';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { writeDocx, writeXlsx } from '../runtime/officeDocuments';
import { asksOnlyToOpen, contentAsStated, scheduleObjective, statedCells, statedContent, verifyDownload, verifyOfficeRequest } from '../runtime/resultVerifiers';
import { classifyEffect } from '../domain/toolJournal';
import { qualifies } from '../runtime/skillLearning';
import { isConsequentialTool, judgeTurn } from '../runtime/turnOutcome';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, OFFER_FAKE_TOOLS, sequence, type PiHarness } from './support/piHarness';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-proof-'));
const BODY = Buffer.from('A plain licence text.\n'.repeat(100));
const SHA = crypto.createHash('sha256').update(BODY).digest('hex');
let server: http.Server; let base = '';
beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/license.txt') { res.end(BODY); return; }
    res.setHeader('content-type', 'text/html'); res.end('<!DOCTYPE html><html><body>Please sign in</body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://files.example.test:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const documents = () => createDocumentToolsAdapter({ browserBin: null, downloadVet: async () => ({ ok: true as const, address: '127.0.0.1' }) });
async function turn(request: string, name: string, args: Record<string, unknown>, reply = 'It is saved.') {
  h = await createPiHarness({ capabilities: [documents()], script: sequence([OFFER_FAKE_TOOLS, { tool: { name, args } }], { text: reply }) });
  const t = await h.run(request);
  return { t, receipt: getTurnReceipt(h.db, t.attemptId)! };
}

const BUDGET = [['Item', 'Amount'], ['Rent', 1200], ['Food', 300], ['Transport', 150], ['Total', { formula: 'SUM(B2:B4)' }]];
const ASK_BUDGET = 'Create an Excel workbook at docs/budget.xlsx with these rows: A1 Item, B1 Amount; A2 Rent, B2 1200; A3 Food, B3 300; A4 Transport, B4 150; A5 Total, B5 with the formula =SUM(B2:B4). Then tell me the total.';
const ASK_LETTER = 'Create a Word document at docs/launch.docx with the title "Launch Summary" and two paragraphs: "The launch is on 2026-12-01." and "The budget is 12000 EUR." Then tell me it is saved.';
const letter = (budget: string) => ({ output: 'docs/launch.docx', title: 'Launch Summary', blocks: [{ type: 'paragraph', text: 'The launch is on 2026-12-01.' }, { type: 'paragraph', text: budget }] });

describe('whole turns end VERIFIED on evidence', () => {
  it('a workbook that was asked for by name and holds every figure', async () => {
    const { t, receipt } = await turn(ASK_BUDGET, 'create_office_document', { output: 'docs/budget.xlsx', sheets: [{ name: 'Budget', rows: BUDGET }] }, 'The total is 1650.');
    expect(t.status).toBe('completed');
    expect(receipt.dimensions.correctness.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['texts_saved', 'cells_as_written', 'file_asked_for']));
    expect(receipt.state, JSON.stringify(receipt.dimensions)).toBe('VERIFIED');
  }, 60_000);

  it('a letter with the stated texts; one with another figure stays unproven', async () => {
    expect((await turn(ASK_LETTER, 'create_office_document', letter('The budget is 12000 EUR.'))).receipt.state).toBe('VERIFIED');
    await h!.close();
    expect((await turn(ASK_LETTER, 'create_office_document', letter('The budget is 21000 EUR.'))).receipt.state).toBe('UNVERIFIED');
  }, 90_000);

  it('a download whose checksum the person gave', async () => {
    const { receipt } = await turn(`Download ${base}/license.txt into downloads/license.txt in this folder, then verify its SHA-256 equals ${SHA} and tell me the hash you measured.`, 'download_file', { url: `${base}/license.txt`, output: 'downloads/license.txt', sha256: SHA }, `Saved. The SHA-256 is ${SHA}.`);
    expect(receipt.state, JSON.stringify(receipt.dimensions)).toBe('VERIFIED');
  }, 60_000);

  it('a sign-in page saved as a PDF is a failed download, although the tool said "Saved"', async () => {
    const { t, receipt } = await turn(`Download ${base}/report.pdf to report.pdf`, 'download_file', { url: `${base}/report.pdf`, output: 'report.pdf' });
    expect(receipt.state).toBe('FAILED');
    expect(t.reply).toMatch(/web page/);
  }, 60_000);

  it('a schedule with the asked time and task; a wrong time is reported, not removed', async () => {
    const ask = 'Schedule a one-time task two minutes from now, titled "inbox count", that counts the files in the inbox folder and writes the number to reports/count.txt. Use inMinutes 2.';
    const instruction = `Count the files in the inbox folder of the selected workspace and write the number to reports/count.txt`;
    h = await createPiHarness({ script: sequence([{ tool: { name: 'schedule_task', args: { title: 'inbox count', instruction, inMinutes: 2 } } }], { text: 'It is scheduled.' }) });
    const good = await h.run(ask);
    const receipt = getTurnReceipt(h.db, good.attemptId)!;
    expect(receipt.dimensions.correctness, JSON.stringify(receipt.dimensions)).toMatchObject({ result: 'confirmed' });
    await h.close();
    h = await createPiHarness({ script: sequence([{ tool: { name: 'schedule_task', args: { title: 'Briefing', instruction: 'Give me my briefing', dailyTime: '18:00' } } }], { text: 'It is scheduled for 8.' }) });
    const wrong = await h.run('Give me my briefing every day at 8:00 am');
    expect(getTurnReceipt(h.db, wrong.attemptId)?.state).toBe('FAILED');
    expect(h.db.get<{ n: number }>('SELECT count(*) AS n FROM scheduled_tasks WHERE enabled = 1')?.n).toBe(1);
  }, 90_000);
});

describe('a first call that was refused for its arguments', () => {
  it('is made good by a later one for the same file, not by one for another file', () => {
    const legacy = { verdict: 'verified', reason: 'x', performed: [], refused: [], failed: [] } as never;
    const bad = { tool: 'create_office_document', status: 'failed', args: { output: 'budget.xlsx' }, result: { isError: true, content: [{ type: 'text', text: 'NOT DONE: a .xlsx needs "sheets". Nothing was done and no approval was asked.' }] } };
    const good = (output: string) => ({ tool: 'create_office_document', status: 'completed', args: { output }, result: { details: { verification: { ok: true, coversObjective: true, checks: [{ name: 'file_exists', ok: true }] } } } });
    const state = (calls: unknown[]) => judgeTurn({ calls: calls as never, legacy, unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 }).state;
    expect(state([bad, good('budget.xlsx')])).toBe('verified');
    expect(state([bad, good('other.xlsx')])).toBe('partial');
  });
});

describe('Office files', () => {
  const book = async (name: string, title?: string) => { const f = path.join(dir, name); await writeXlsx(f, [{ name: 'Budget', rows: BUDGET as never }]); if (title) { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(f); wb.title = title; await wb.xlsx.writeFile(f); } return f; };

  it('finds the title of a workbook in its properties, and still notices a lost one (all 8 texts_saved failures)', async () => {
    expect((await verifyOfficeFile(await book('titled.xlsx', 'Budget & plan'), ['Budget & plan', 'Rent'])).ok).toBe(true);
    const lost = await verifyOfficeFile(await book('untitled.xlsx'), ['Household costs', 'Rent']);
    expect(lost).toMatchObject({ ok: false });
    expect(lost.checks.find((c) => c.name === 'texts_saved')?.detail).toBe('1 missing');
  });

  it('a changed cell or formula contradicts the call', async () => {
    const f = await book('changed.xlsx');
    const args = (rows: unknown) => ({ sheets: [{ name: 'Budget', rows }] });
    expect(await verifyOfficeRequest(f, args(BUDGET), 'Make budget as changed.xlsx')).toMatchObject({ ok: true, coversObjective: true });
    expect((await verifyOfficeRequest(f, args([...BUDGET.slice(0, 4), ['Total', { formula: 'SUM(B2:B3)' }]]), 'x')).ok).toBe(false);
    expect((await verifyOfficeRequest(f, args([BUDGET[0], ['Rent', 1201], ...BUDGET.slice(2)]), 'x')).ok).toBe(false);
  });

  it('is not the asked file when the request only reads it, names another one, or asks for more slides or sheets', async () => {
    const f = await book('costs.xlsx'); const args = { sheets: [{ name: 'Budget', rows: BUDGET }] };
    const covers = async (ask: string) => (await verifyOfficeRequest(f, args, ask)).coversObjective;
    expect(await covers('Make me an Excel sheet with rent 1,200, food 300 and transport 150')).toBe(true);
    for (const ask of ['Give me a summary of costs.xlsx', 'Create plan.xlsx with my rent', 'Make an Excel workbook with three sheets for my costs', 'Make an Excel file with my rent of 1300', 'What is a spreadsheet?']) expect(await covers(ask), ask).toBeUndefined();
  });

  it('a workbook with the right figures in the wrong cells is not what was asked for (live 2026-12-22)', async () => {
    expect(statedCells(ASK_BUDGET)).toEqual([['A1', 'Item'], ['B1', 'Amount'], ['A2', 'Rent'], ['B2', '1200'], ['A3', 'Food'], ['B3', '300'], ['A4', 'Transport'], ['B4', '150'], ['A5', 'Total'], ['B5', '=SUM(B2:B4)']].map(([ref, value]) => ({ ref, value })));
    expect(statedCells('Sum B2 to B4 and put it in B5')).toEqual(expect.arrayContaining([{ ref: 'B5', value: null }]));
    const check = async (name: string, rows: unknown[][]) => { const f = path.join(dir, name); await writeXlsx(f, [{ name: 'Budget', rows: rows as never }]); return (await verifyOfficeRequest(f, { sheets: [{ name: 'Budget', rows }] }, ASK_BUDGET.replace('docs/budget.xlsx', name))).coversObjective; };
    expect(await check('right.xlsx', BUDGET)).toBe(true);
    expect(await check('lower.xlsx', [['Household 2026'], [null], ...BUDGET.slice(0, 4), ['Total', { formula: 'SUM(B4:B6)' }]])).toBeUndefined();
    expect(await check('formula.xlsx', [...BUDGET.slice(0, 4), ['Total', { formula: 'SUM(B2:B3)' }]])).toBeUndefined();
    expect(await check('typed.xlsx', [...BUDGET.slice(0, 4), ['Total', 1650]])).toBeUndefined();
  });

  it('reads a sentence that Word cut into several runs as one', async () => {
    const f = path.join(dir, 'runs.docx'); await writeDocx(f, undefined, [{ type: 'paragraph', text: 'The total is final.' }]);
    const zip = await JSZip.loadAsync(fs.readFileSync(f));
    const xml = (await zip.file('word/document.xml')!.async('string')).replace(/The total is final\./, 'The to</w:t></w:r><w:r><w:t>tal is final.');
    zip.file('word/document.xml', xml); fs.writeFileSync(f, await zip.generateAsync({ type: 'nodebuffer' }));
    expect((await verifyOfficeFile(f, ['The total is final.'])).ok).toBe(true);
    expect(xmlText('<w:p><w:t>a&#228;</w:t></w:p><w:p><w:t>b</w:t></w:p>')).toBe('aä\nb\n');
  });

  it('takes figures and quotes from the request, not file names, cell names or formulas', () => {
    expect(statedContent('Put "Q4 Review" in D:\\Reports2\\deck7.pptx with 2 slides, B2 1.200,50 and =SUM(B2:B4)')).toMatchObject({ numbers: ['1.200,50'], quotes: ['Q4 Review'], slides: 2 });
    expect(contentAsStated('a deck with 3 slides', { text: '', numbers: [], slides: 2 })).toBeUndefined();
    expect(contentAsStated('a report of 5 pages', { text: '5', numbers: [] })).toBeUndefined();
  });
});

describe('downloads', () => {
  const save = (name: string, body: Buffer | string) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  it('needs the right address and a proof', async () => {
    const f = save('license.txt', BODY); const url = 'https://example.com/license.txt';
    const covers = async (ask: string, args: Record<string, unknown> = { url }) => (await verifyDownload(f, args, ask)).coversObjective;
    expect(await covers(`Download ${url} here`)).toBe(true);
    expect(await covers(`Download ${url}.sig here`)).toBeUndefined();
    expect(await covers('Download the licence')).toBeUndefined();
    expect(await covers(`Download ${url} as other.txt`)).toBeUndefined();
    expect(await covers(`Download ${url} and check the checksum`)).toBeUndefined();
    expect(await covers(`Download ${url}, SHA-256 ${SHA}`)).toBeUndefined(); // the checksum was never compared
    expect(await covers(`Download ${url}, SHA-256 ${SHA}`, { url, sha256: SHA })).toBe(true);
    expect((await verifyDownload(f, { url, sha256: 'a'.repeat(64) }, url)).ok).toBe(false);
  });
  it('finds a missing, empty or cut-off file, and leaves an unknown type open', async () => {
    expect((await verifyDownload(path.join(dir, 'none.txt'), {}, '')).ok).toBe(false);
    expect((await verifyDownload(save('empty.txt', ''), {}, '')).ok).toBe(false);
    expect((await verifyDownload(save('cut.pdf', '%PDF-1.7\n1 0 obj'), {}, '')).ok).toBe(false);
    expect((await verifyDownload(save('cut.zip', 'PK\u0003\u0004abc'), {}, '')).ok).toBe(false);
    const url = 'https://example.com/a.bin';
    expect(await verifyDownload(save('a.bin', 'x'), { url }, `Download ${url}`)).toMatchObject({ ok: true });
    expect((await verifyDownload(save('a.bin', 'x'), { url }, `Download ${url}`)).coversObjective).toBeUndefined();
  });
});

describe('schedules', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const daily = (t: string) => { const o = scheduleObjective(t, now, 'Europe/Berlin'); return o?.repeat === 'daily' ? o.hm : o; };
  it('reads the time only when the words leave no doubt', () => {
    expect(daily('Every day at 7:30 am send me the news')).toBe('07:30');
    expect(daily('daily briefing at 19:05')).toBe('19:05');
    for (const t of ['every Monday at 9:00', 'every day at 9:00 and 18:00', 'every 2 hours', 'every morning', 'remind me later']) expect(daily(t), t).toBeNull();
    const once = scheduleObjective('ten minutes from now check the oven', now, 'Europe/Berlin');
    expect(once?.repeat === 'once' && once.matches(now + 600_000) && !once.matches(now + 1_200_000)).toBe(true);
  });
});

describe('names with a hyphen and grouped figures', () => {
  it('are found in the stored text (they were read as missing, which failed a correct record)', () => {
    expect(coversRequest('call Anna-Lena about 1,200 euros', 'Call Anna-Lena about 1,200 euros')).toBe(true);
    expect(coversRequest('call Anna-Lena', 'Call Anna-Maria')).toBe(false);
  });
});

describe('opened apps', () => {
  const w = (front: number, ...rows: Array<[number, string]>) => ({ front, windows: rows.map(([hwnd, exe]) => ({ hwnd, exe })) });
  it('counts a new window of that program or one that came to the front, and claims nothing otherwise', () => {
    const before = w(1, [1, 'pandesh'], [2, 'chrome']);
    expect(verifyAppWindow(['chrome.exe'], before, w(1, [1, 'pandesh'], [2, 'chrome'], [3, 'Chrome']), true)).toMatchObject({ ok: true, coversObjective: true, checks: [{ name: 'new_window_of_the_app' }] });
    expect(verifyAppWindow(['chrome.exe'], before, w(2, [1, 'pandesh'], [2, 'chrome']), true)?.checks[0].name).toBe('window_came_to_front');
    expect(verifyAppWindow(['chrome.exe'], before, before, true)).toBeUndefined();
    expect(verifyAppWindow(['chrome.exe'], before, w(4, [1, 'pandesh'], [2, 'chrome'], [4, 'notepad']), true)).toBeUndefined();
    expect(verifyAppWindow(['chrome.exe'], null, before, true)).toBeUndefined();
  });
  it('watches for the window during the launch: no wait of its own, and none for a process that will not come', async () => {
    const notepad = { ok: true, builtin: true, name: 'Notepad', start: 'notepad.exe', process: 'notepad.exe' } as const;
    const open = async (running: number, answer: (since: unknown) => Promise<ReturnType<typeof w> | null>, waitMs = 8_000) => {
      let started = false; const reads: unknown[] = []; const t = Date.now();
      const r = await launchApp(notepad, { start: () => { started = true; }, count: async () => running + (started && !running ? 1 : 0), waitMs, windows: async (wait) => { reads.push(wait); return wait ? answer(wait.since) : w(1, [1, 'pandesh'], [2, 'notepad']); } });
      return { ...r, ms: Date.now() - t, reads };
    };
    const fresh = await open(0, async () => w(5, [5, 'notepad']));
    expect(fresh).toMatchObject({ opened: true, window: { ok: true, checks: [{ name: 'new_window_of_the_app' }] } });
    expect(fresh.reads).toHaveLength(1); // nothing to read before: it was not running
    const again = await open(1, async () => w(6, [1, 'pandesh'], [2, 'notepad'], [6, 'notepad']));
    expect(again.ms).toBeLessThan(6_000); // the full wait is 8 s; the margin is for a busy CI machine
    expect(instantReply(again.text)).toBe('Notepad was already running; a new window of it is open now (checked on the screen).');
    const none = await open(1, async () => w(1, [1, 'pandesh'], [2, 'notepad']), 600);
    expect(none.window).toBeUndefined();
    expect(none.text).toMatch(/Say it was already open/);
    // The window never shows up: the launch must end by itself (about 2 s) instead of waiting for it.
    const slow = await open(0, () => new Promise(() => undefined));
    expect(slow.window).toBeUndefined();
    expect(slow.ms).toBeLessThan(6_000);
  }, 20_000);
  it('is the whole task only when nothing but opening was asked', () => {
    for (const t of ['Open Calculator', 'please open the calculator app.', 'Can you open Calculator for me?', 'Open the Calculator app and confirm that it is running.', 'Pandesh, start calculator and tell me when it is open']) expect(asksOnlyToOpen(t, ['Calculator']), t).toBe(true);
    for (const t of ['Open Calculator and type 5+5', 'Do not open Calculator', 'Open Notepad', 'Open Calculator and confirm that my tax is right', 'How do I open Calculator?']) expect(asksOnlyToOpen(t, ['Calculator']), t).toBe(false);
  });
  it('opening an app, also after looking it up, is too little to become a skill', () => {
    const step = (tool: string) => ({ tool, effect: classifyEffect(tool), consequential: isConsequentialTool(tool), params: ['name'] }) as never;
    for (const tools of [['open_app'], ['find_installed_app', 'open_app'], ['operate_open_app']]) expect(qualifies(tools.map(step)).ok, tools.join()).toBe(false);
  });
  it('operate_open_app alone is verified by its window; anything done in the app is not', () => {
    const legacy = { verdict: 'conversational', reason: 'x', performed: [], refused: [], failed: [] } as never;
    const open = (covers?: boolean) => ({ tool: 'operate_open_app', status: 'completed' as const, args: {}, result: { details: { verification: { ok: true, ...(covers ? { coversObjective: true } : {}), checks: [{ name: 'new_window_of_the_app', ok: true }] } } } });
    const judge = (calls: unknown[], over = {}) => judgeTurn({ calls: calls as never, legacy, unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, otherWork: true, ...over }).state;
    const did = (tool: string) => ({ tool, status: 'completed', args: {}, result: {} });
    expect(judge([open(true), did('operate_read')])).toBe('verified');
    expect(judge([open(), did('operate_read')])).toBe('executed_unverified');
    expect(judge([open(true), did('operate_act')])).toBe('executed_unverified');
    expect(judge([open(true)], { otherFailed: ['operate_read'] })).toBe('executed_unverified');
  });
});
