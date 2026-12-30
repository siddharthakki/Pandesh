/**
 * "Done and checked" is not said of figures nobody compared (live 2026-12-22: a report with wrong figures ended VERIFIED, because it was there and
 * held what was written). The real receipt from a real journal; no model.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { startToolInvocation } from '../domain/toolInvocations';
import { recordJournalEntry } from '../domain/toolJournal';
import { FACTS_NOT_CHECKED, FIGURES_NOT_CHECKED, figuresIn } from '../runtime/derivedContent';
import { closeItem } from '../runtime/missionList';
import { buildTurnReceipt } from '../runtime/turnReceipt';
import { checkedWords, dimensionLines, receiptReport, stateWords } from '../shared/receiptView';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derived-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

type Call = [tool: string, args: Record<string, unknown>, result?: string, details?: unknown];
const at = (f: string) => path.join(dir, f);
const read = (f: string, text = '1: x'): Call => ['read_file', { filePath: at(f) }, `[${at(f)} (lines 1-1 of 1)]:\n${text}`, { path: at(f) }];
const write = (f: string, content: string): Call => { fs.writeFileSync(at(f), content); return ['write_file', { filePath: at(f), content }, 'written', { path: at(f) }]; };
const proof = (...values: string[]): Call => ['prove_figures', { title: 't', claims: [] }, `Proof p1 stored (${values.length} verified, 0 not).\n${values.map((v) => `VERIFIED "the figure" (${v}): recomputed; sources: a.csv line 1`).join('\n')}`];
function receipt(request: string, calls: Call[], extra: Array<{ tool: string; name: string; ok: boolean }> = []) {
  const req = createRequest(db, { clientId: 'c', currentMessage: request, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 't', contextPolicy: { includeConversationHistory: false, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `corr-${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'c' });
  for (const [toolName, args, resultText = 'ok', details] of calls) {
    const inv = startToolInvocation(db, { attemptId: att.id, toolName, argsSummary: args, actor: 'c' }); const now = new Date().toISOString();
    recordJournalEntry(db, { invocationId: inv.id, attemptId: att.id, toolName, args, status: 'succeeded', resultText, details, startedAt: now, endedAt: now });
  }
  const checks = [{ tool: 'write_file', name: 'file_exists', ok: true }, { tool: 'write_file', name: 'content_as_written', ok: true }, { tool: 'write_file', name: 'file_named_in_request', ok: true }, ...extra];
  return buildTurnReceipt({ db, attemptId: att.id, requestId: req.id, conversationId: null, requestText: request, judged: { state: 'verified', cause: 'read_back_ok', reason: 'read back', checks } as never, cancelled: false, withheldClaims: 0, leadLine: false });
}
const open = (r: ReturnType<typeof receipt>) => r.dimensions.correctness.notCompared;

describe('figures and facts taken from other files', () => {
  it('a report with figures from other files is done, but not checked; the receipt and the list say which part', () => {
    const r = receipt('Write report.md from sales.csv', [read('sales.csv', '1: Oslo;100'), write('report.md', '| Oslo | 110.00 |\n')]);
    // sales.csv is named in the request, so scope is no reason here.
    expect(r.dimensions.scope.result).toBe('within');
    expect(open(r)).toBe(FIGURES_NOT_CHECKED);
    expect(stateWords(r)).toBe('Done, but not checked');
    expect(r.state).toBe('VERIFIED'); // the checks passed; learning goes by them
    expect(dimensionLines(r).correctness).toBe('Not checked: whether the figures are right (checked: the file is there, it holds what was written)');
    expect(receiptReport(r)).toMatch(/Done, but not checked[\s\S]*Not checked: whether the figures are right/);
    expect(closeItem(r, 'Wrote it.')).toEqual({ status: 'unverified', open: ['Not checked: whether the figures are right'] });
  });

  it('a figure that stands in the source is no proof either: it can be the wrong one', () => {
    expect(open(receipt('Write report.md from sales.csv', [read('sales.csv', '1: Oslo;100;old 90'), write('report.md', 'Oslo 90')]))).toBe(FIGURES_NOT_CHECKED);
  });

  it('a table that Core held against its letters is checked, and one with a wrong amount is not', () => {
    for (const [f, sum] of [['l1.txt', '10.50'], ['l2.txt', '20.00']]) fs.writeFileSync(at(f!), `Please pay ${sum} euros. Your last bill was 9.45 euros.`);
    const reads = [read('l1.txt'), read('l2.txt')]; const made = (first: string) => receipt('Make may.csv from l1.txt and l2.txt with one line for each', [...reads, write('may.csv', `file,amount\nl1.txt,${first}\nl2.txt,20.00\nTOTAL,${(Number(first) + 20).toFixed(2)}\n`)]);
    const good = made('10.50'); expect(open(good)).toBeUndefined(); expect(checkedWords(good.dimensions.correctness.checks)).toMatch(/each amount is the one its own file asks for and the total adds up/); expect(closeItem(good, 'Made it.')).toEqual({ status: 'succeeded', open: [] });
    expect(open(made('9.45'))).toMatch(/whether the amount is right for l1\.txt/);
  });

  it('a text without figures: whether it agrees with its sources', () => {
    expect(open(receipt('Summarise meeting.txt in summary.md', [read('meeting.txt'), write('summary.md', 'They agreed on the blue door.')]))).toBe(FACTS_NOT_CHECKED);
  });

  it('figures Core recomputed itself count, if they are all of them', () => {
    const doc = write('report.md', 'Total: 1.234,50 EUR, of which 200 for tea.');
    expect(open(receipt('Write report.md from sales.csv', [read('sales.csv'), proof('1234.5 EUR', '200'), doc]))).toBeUndefined();
    expect(open(receipt('Write report.md from sales.csv', [read('sales.csv'), proof('1234.5 EUR'), doc]))).toBe(FIGURES_NOT_CHECKED);
  });

  it('a workbook: what was typed into it from other files, also when a command made it', () => {
    const book: Call = ['create_office_document', { output: at('book.xlsx'), sheets: [{ name: 'A', rows: [['Tea', 12.5], ['Total', { formula: 'SUM(B1:B1)' }]] }] }, 'ok', { path: at('book.xlsx') }];
    expect(open(receipt('Make book.xlsx from bill.txt', [read('bill.txt'), book]))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Make book.xlsx with Tea 12.50', [book]))).toBeUndefined();
  });

  it('what is not taken from other files stays checked', () => {
    expect(open(receipt('Write "Total 12" to note.txt', [write('note.txt', 'Total 12')]))).toBeUndefined();
    expect(open(receipt('Change 12 to 13 in note.txt', [read('note.txt', '1: Total 12'), write('note.txt', 'Total 13')]))).toBeUndefined();
    expect(open(receipt('Move a.txt to old/a.txt', [read('b.txt'), ['move_file', { from: at('a.txt'), to: at('old/a.txt') }, 'ok', { path: at('old/a.txt') }]]))).toBeUndefined();
    const code = [read('median.test.mjs'), write('median.mjs', 'export const median = 3;'), write('notes.md', 'It returned the first value, now the middle one.')];
    expect(open(receipt('Fix median.mjs until median.test.mjs passes and write notes.md', code, [{ tool: 'run_checks', name: 'check_passed_after_change', ok: true }]))).toBeUndefined();
  });

  it('figures from mails, web pages and searches are not compared either', () => {
    const thread: Call = ['gmail_read_thread', { threadId: 't1' }, 'Invoice from Nord: 410,00 EUR'];
    expect(open(receipt('Write the invoice total to total.md', [thread, write('total.md', 'Total 401.00 EUR')]))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Write the price to price.md', [['web_research', { query: 'price' }, 'The bridge toll is 12.50'], write('price.md', 'Toll: 12.50')]))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Sum up in sum.md', [['search_content', { pattern: 'total' }, '1 matching line(s) in 1 file(s):\na.csv:3: total 800'], write('sum.md', 'Total 900')]))).toBe(FIGURES_NOT_CHECKED);
    const book: Call = ['create_office_document', { output: at('mail.xlsx'), sheets: [{ name: 'A', rows: [['Nord', 401]] }] }, 'ok', { path: at('mail.xlsx') }];
    expect(open(receipt('Put the invoices from my mail into mail.xlsx', [thread, book]))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Write the invoice total to total.md', [thread, proof('410 EUR'), write('total.md', 'Total 410.00 EUR')]))).toBeUndefined();
  });

  it('a mail or a search does not make every text open', () => {
    expect(open(receipt('Write a thank-you note to note.md', [['gmail_read_thread', { threadId: 't1' }, 'It cost 410,00 EUR'], write('note.md', 'Thank you, it was a lovely evening.')]))).toBeUndefined();
    expect(open(receipt('Change 12 to 13 in note.txt', [['search_content', { pattern: 'Total' }, '1 matching line(s) in 1 file(s):\nnote.txt:1: Total 12'], write('note.txt', 'Total 13, from 40 people')]))).toBeUndefined();
    expect(open(receipt('Note who is in the team in who.txt', [['search_content', { pattern: 'team' }, '2 matching line(s) in 1 file(s):\nlist.txt:3: team Anna\nlist.txt:14: team Ben'], write('who.txt', 'Room 5: Anna, Ben')]))).toBeUndefined();
    const letter = (text: string): Call => ['create_office_document', { output: at('letter.docx'), title: 'Thanks', paragraphs: [{ text }] }, 'ok', { path: at('letter.docx') }];
    const mails: Call = ['gmail_search', { query: 'x' }, 'Found 2 threads: dinner, 410,00 EUR'];
    expect(open(receipt('Write a thank-you letter to letter.docx', [mails, letter('It was a lovely evening.')]))).toBeUndefined();
    expect(open(receipt('Write the price into letter.docx', [mails, letter('It cost 401 EUR.')]))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Write 13 to note.txt', [['gmail_search', { query: 'x' }, 'No mails.'], write('note.txt', 'Total 13 of 40')]))).toBeUndefined();
  });

  it('a passed test speaks for the code, not for the figures in a document beside it', () => {
    const passed = [{ tool: 'run_checks', name: 'check_passed_after_change', ok: true }];
    const code = [read('sales.csv', '1: Oslo;800'), write('build.py', 'print("ok")')];
    expect(open(receipt('Fix build.py until its test passes, then write report.md with the total of sales.csv', [...code, write('report.md', 'Total 900.00 EUR')], passed))).toBe(FIGURES_NOT_CHECKED);
    expect(open(receipt('Fix build.py until its test passes, then write report.md with the total of sales.csv', [...code, proof('800 EUR'), write('report.md', 'Total 800.00 EUR')], passed))).toBeUndefined();
    const book: Call = ['create_office_document', { output: at('book.xlsx'), sheets: [] }, 'ok', { path: at('book.xlsx') }];
    expect(open(receipt('Fix build.py until its test passes, then make book.xlsx from sales.csv', [...code, book], passed))).toBe(FIGURES_NOT_CHECKED);
  });
});

it.each<[string, string[]]>([
  ['1.234,50 EUR', ['1234.5']], ['1,234.50', ['1234.5']], ['1234.5', ['1234.5']], ['1 234,50', ['1234.5']], ['1.234', ['1.234', '1234']], ['1.234.567', ['1234567']], ['12 13', ['12', '13']],
  ['on 2026-12-22 at 14:30, 22.12.2026', []], ['in 2026', []], ['1. first\n2. second', []], ['Q4 and R-101', ['101']], ['100%', ['100']], ['', []],
])('figures in "%s"', (text, want) => { expect([...figuresIn(text)].sort()).toEqual(want.sort()); });

it('checks in plain words, each once', () => {
  expect(checkedWords([{ name: 'file_exists', ok: true }, { name: 'file_exists', ok: true }, { name: 'parses', ok: false }, { name: 'some_new_check', ok: true }, { name: 'file_named_in_request', ok: true }])).toBe('the file is there, some new check');
});
