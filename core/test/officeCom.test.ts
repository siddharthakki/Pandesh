import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkOfficeResult, closeShownOfficeScript, officeAppOf, officeJobProblem, OFFICE_COM_SCRIPT, runOfficeJob, type OfficeComResult, type OfficeJob } from '../runtime/officeCom';
import { groupsForText } from '../runtime/chatToolSelection';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'officecom-'));
const src = path.join(dir, 'in.docx'); fs.writeFileSync(src, 'x');
const xls = path.join(dir, 'in.xlsx'); fs.writeFileSync(xls, 'x');
const img = path.join(dir, 'pic.png'); fs.writeFileSync(img, 'x');

describe('office_app_edit jobs are checked before anything opens', () => {
  it('needs a new output of the app\'s own type and never the source itself', () => {
    expect(officeJobProblem({ app: 'word', source: src, output: path.join(dir, 'out.docx'), operations: [{ op: 'set_paragraph', heading: 1, text: 'T' }] })).toBeNull();
    expect(officeJobProblem({ app: 'word', source: src, output: path.join(dir, 'out.xlsx'), operations: [{ op: 'set_paragraph', heading: 1, text: 'T' }] })).toMatch(/\.docx/);
    expect(officeJobProblem({ app: 'word', source: src, output: src, operations: [{ op: 'add_paragraph', text: 'T' }] })).toMatch(/already exists|new file/);
    expect(officeJobProblem({ app: 'word', source: src, output: 'out.docx', operations: [{ op: 'add_paragraph', text: 'T' }] })).toMatch(/full path/);
    expect(officeJobProblem({ app: 'excel', source: xls, output: path.join(dir, 'o.xlsx'), operations: [{ op: 'set_cell', cell: 'nope', value: 1 }] })).toMatch(/cell/);
    expect(officeJobProblem({ app: 'powerpoint', output: path.join(dir, 'o.pptx'), operations: [{ op: 'add_slide', title: 'A', image: path.join(dir, 'missing.png') }] })).toMatch(/does not exist/);
    expect(officeJobProblem({ app: 'powerpoint', output: path.join(dir, 'o.pptx'), operations: [{ op: 'add_slide', title: 'A', image: img }] })).toBeNull();
    expect(officeAppOf('Microsoft Excel')).toBe('excel');
  });
  it('the worker script has no template escapes that would change it', () => {
    expect(OFFICE_COM_SCRIPT).toContain("-replace '\\d', ''");
    expect(OFFICE_COM_SCRIPT).toContain('ReleaseComObject');
  });
  it('switches macros off before any file is opened, in all three apps', () => {
    const off = OFFICE_COM_SCRIPT.indexOf('$app.AutomationSecurity = 3');
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(Math.min(...['Documents.Open(', 'Workbooks.Open(', 'Presentations.Open('].map((x) => OFFICE_COM_SCRIPT.indexOf(x))));
  });
  // Build 326 (computer-use audit 2026-12-16, defect 11): the instance Pandesh started is never force-stopped while it holds
  // other documents. Script text only: nothing is started.
  it('never force-stops the instance Pandesh started while it still holds other documents', () => {
    const lines = OFFICE_COM_SCRIPT.split('\n');
    const kill = lines.filter((l) => l.includes('Stop-Process'));
    expect(kill).toHaveLength(1);
    // The kill is on an `elseif` branch, after the branch that leaves the instance open when documents are left.
    const at = lines.findIndex((l) => l.includes('Stop-Process'));
    expect(lines[at].trimStart()).toMatch(/^elseif \(Get-Process/);
    expect(lines[at - 1]).toMatch(/\$left -gt 0\) \{ \$res\.steps \+= "left the instance Pandesh started/);
    // $left exists even when the app object was never created.
    expect(OFFICE_COM_SCRIPT).toMatch(/\$left = 0\r?\n\s+if \(\$null -ne \$app\)/);
    // An Excel that waits in a dialog of its own answers property reads with nothing: a call that reports it comes before "ok".
    expect(OFFICE_COM_SCRIPT).toMatch(/if \(\$job\.app -eq 'excel'\) \{ \$app\.Calculate\(\) \}\r?\n\s+\$res\.ok = \$true/);
    expect(OFFICE_COM_SCRIPT).toContain('is waiting for an answer in a window of its own');
  });
});

// Build 326 (defect 12): the document Pandesh showed is closed only when it has no unsaved changes.
describe('closing the shown Office document never discards unsaved changes', () => {
  for (const app of ['word', 'excel', 'powerpoint'] as const) {
    it(`${app}: closes only a saved document, otherwise reports it as unsaved and leaves it open`, () => {
      const ps = closeShownOfficeScript(app, path.join(dir, 'shown.docx'));
      // The close call sits inside the branch that is taken only when Saved is true; the other branch only records it.
      expect(ps).toMatch(/if \(\[bool\]\$d\.Saved -eq \$true\) \{ \$d\.Close\((?:\$false)?\); \$hit=\$true \} else \{ \$unsaved=\$true \}/);
      expect(ps).toMatch(/if \(\$unsaved\) \{ 'unsaved' \} elseif \(\$hit\) \{ 'closed' \} else \{ 'none' \}/);
      expect(ps.match(/\.Close\(/g)).toHaveLength(1);
    });
  }
});

describe('the reopened copy is checked against what was asked', () => {
  const base = (after: OfficeComResult['after']): OfficeComResult => ({ ok: true, app: 'x', steps: [], problems: [], released: true, instance: { owned: true, pid: 1, sharedWithUser: false }, after });
  it('Word: text present and a heading stays a heading', () => {
    const job: OfficeJob = { app: 'word', source: src, output: 'o.docx', operations: [{ op: 'set_paragraph', heading: 1, text: 'New title' }, { op: 'set_paragraph', match: 'old', text: 'Body' }] };
    expect(checkOfficeResult(job, base({ paragraphs: [{ index: 1, text: 'New title', style: 'Heading 1', level: 1 }, { index: 2, text: 'Body', style: 'Normal', level: 10 }] })).problems).toEqual([]);
    expect(checkOfficeResult(job, base({ paragraphs: [{ index: 1, text: 'New title', style: 'Normal', level: 10 }, { index: 2, text: 'Body', style: 'Normal', level: 10 }] })).problems.join()).toMatch(/no longer a heading/);
    expect(checkOfficeResult(job, base({ paragraphs: [] })).problems.length).toBe(2);
  });
  it('Excel: formula text, a number, and a total that matches Pandesh\'s own sum', () => {
    const job: OfficeJob = { app: 'excel', source: xls, output: 'o.xlsx', operations: [{ op: 'set_cell', cell: 'D2', formula: 'B2*C2' }, { op: 'totals_row' }] };
    const good = base({ cells: [{ sheet: 'S', cell: 'D2', kind: 'formula', formula: '=B2*C2', value: 6, text: '6' }, { sheet: 'S', cell: 'B5', kind: 'formula', formula: '=SUM(B2:B4)', value: 39, text: '39', independentSum: 39 }] });
    expect(checkOfficeResult(job, good).problems).toEqual([]);
    const bad = base({ cells: [{ sheet: 'S', cell: 'D2', kind: 'formula', formula: '=B2+C2', value: 6, text: '6' }, { sheet: 'S', cell: 'B5', kind: 'formula', formula: '=SUM(B2:B4)', value: 40, text: '40', independentSum: 39 }] });
    expect(checkOfficeResult(job, bad).problems.join(' | ')).toMatch(/not =B2\*C2.*add up to 39/);
  });
  it('Excel: text is a result, an error is not (2026-12-22)', () => {
    const one = (formula: string, value: unknown, text: string) => checkOfficeResult({ app: 'excel', source: xls, output: 'o.xlsx', operations: [{ op: 'set_cell', sheet: 'S', cell: 'A1', formula }] }, base({ cells: [{ sheet: 'S', cell: 'A1', kind: 'formula', formula: `=${formula}`, value, text }] }));
    expect(one('VLOOKUP("C05",Customers!A:C,2,FALSE)', 'Customer 5', 'Customer 5')).toEqual({ problems: [], facts: ['S!A1 =VLOOKUP("C05",Customers!A:C,2,FALSE) = Customer 5'] });
    expect(one('A2=1', true, 'TRUE').problems).toEqual([]);
    expect(one('B1*1000', 123456, '####').facts).toEqual(['S!A1 =B1*1000 = 123456']);
    // Over COM #N/A is the number -2146826246; the text follows Excel's language.
    expect(one('VLOOKUP("C99",Customers!A:C,2,FALSE)', -2146826246, '#NV').problems).toEqual(['S!A1 =VLOOKUP("C99",Customers!A:C,2,FALSE) shows the error #N/A']);
    expect(one('A2/0', -2146826281, '#DIV/0!').problems.join()).toMatch(/#DIV\/0!/);
    expect(one('NA()', -2146826246, '#N/A').problems).toEqual([]);
    expect(one('A2&"#N/A"', -2146826273, '#VALUE!').problems).toHaveLength(1);
  });
  it('Excel: names the cells elsewhere that a change broke, left broken or repaired', () => {
    const job: OfficeJob = { app: 'excel', source: xls, output: 'o.xlsx', operations: [{ op: 'set_cell', sheet: 'S', cell: 'A1', value: 1 }] };
    const r = { ...base({ cells: [{ sheet: 'S', cell: 'A1', kind: 'value', formula: '1', value: 1, text: '1' }], errors: [{ sheet: 'Orders', cells: 'F151,H2:I3' }, { sheet: 'Locked', cells: '', notSearched: true }] }), errorsBefore: [{ sheet: 'Orders', cells: 'F151:G151' }] };
    const c = checkOfficeResult(job, r);
    expect(c.problems).toEqual(['the change made 4 other cell(s) show an error: Orders!H2, Orders!I2, Orders!H3, Orders!I3']);
    expect(c.facts.slice(1)).toEqual(['1 cell(s) showed an error before the change and still do: Orders!F151', '1 cell(s) that showed an error no longer do: Orders!G151', 'not searched for errors (protected sheet): Locked']);
  });
  it('PowerPoint: titles, text and the picture', () => {
    const job: OfficeJob = { app: 'powerpoint', output: 'o.pptx', operations: [{ op: 'add_slide', title: 'One', text: 'a', image: img }, { op: 'add_slide', title: 'Two' }] };
    expect(checkOfficeResult(job, base({ slides: [{ index: 1, title: 'One', text: 'a', pictures: 1 }, { index: 2, title: 'Two', text: '', pictures: 0 }] })).problems).toEqual([]);
    expect(checkOfficeResult(job, base({ slides: [{ index: 1, title: 'One', text: 'a', pictures: 0 }] })).problems.join()).toMatch(/no picture.*Two|Two.*no picture|no picture/);
  });
});

describe('Office requests reach the document tools', () => {
  it('names the group for Word, Excel and PowerPoint work', () => {
    expect(groupsForText('Open the report in Word and change the heading').has('documents')).toBe(true);
    expect(groupsForText('Edit D:\\x\\sales.xlsx and add a totals row').has('documents')).toBe(true);
    expect(groupsForText('Make a PowerPoint with two slides').has('documents')).toBe(true);
  });
});

// Live: real Word, Excel and PowerPoint through COM. Opt-in (PANDESH_LIVE_OFFICE=1); fixtures in PANDESH_LIVE_OFFICE_DIR.
// Build 326: these drive real Office windows, so they also need the isolated desktop (CU_ISOLATED_DESKTOP=1), like the other live files.
const live = process.env.PANDESH_LIVE_OFFICE === '1' && process.env.CU_ISOLATED_DESKTOP === '1' && process.platform === 'win32' ? describe : describe.skip;
live('Office through COM on this PC (live)', () => {
  const fx = process.env.PANDESH_LIVE_OFFICE_DIR ?? '';
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'officecom-live-'));
  it('Word: heading and paragraph, saved as a copy, reopened and checked; the source is unchanged', async () => {
    const r = await runOfficeJob({ app: 'word', source: path.join(fx, 'fixture-report.docx'), output: path.join(out, 'r.docx'), operations: [{ op: 'set_paragraph', heading: 1, text: 'Quarterly Report Q4' }, { op: 'set_paragraph', match: 'This summary paragraph', text: 'Sales grew in every region.' }] });
    expect(r.output).toMatch(/Performed by: COM/);
    expect(r.ok, r.output).toBe(true);
    expect(r.output).toMatch(/unchanged/);
  }, 120_000);
  it('Excel: formulas and totals, values checked independently', async () => {
    const r = await runOfficeJob({ app: 'excel', source: path.join(fx, 'fixture-sales.xlsx'), output: path.join(out, 's.xlsx'), operations: [{ op: 'set_cell', cell: 'D1', value: 'Amount' }, { op: 'set_cell', cell: 'D2', formula: 'B2*C2' }, { op: 'totals_row', label: 'Total' }] });
    expect(r.ok, r.output).toBe(true);
    expect(r.output).toMatch(/SUM\(B2:B4\) = 39/);
  }, 120_000);
  it('PowerPoint: two slides with a picture; a stop ends only Pandesh\'s instance', async () => {
    const r = await runOfficeJob({ app: 'powerpoint', output: path.join(out, 'd.pptx'), operations: [{ op: 'add_slide', title: 'Deck', text: 'One', image: path.join(fx, 'test-image.png') }, { op: 'add_slide', title: 'Two', text: 'Second' }] });
    expect(r.ok, r.output).toBe(true);
    const ac = new AbortController();
    const p = runOfficeJob({ app: 'powerpoint', output: path.join(out, 'stopped.pptx'), operations: [{ op: 'add_slide', title: 'Deck' }] }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 1500);
    const stopped = await p;
    expect(stopped.ok).toBe(false);
    expect(stopped.category).toBe('office_app_cancelled');
  }, 120_000);
});

import { officeRebuildRefusal } from '../runtime/officeCom';
describe('an existing Office file is edited, not rebuilt (Excel chat run 2026-12-13)', () => {
  it('refuses create_office_document when the request opens an existing file', () => {
    expect(officeRebuildRefusal(`Open ${xls} in Excel and add a totals row, save as a copy named out.xlsx`, null)).toMatch(/office_app_edit with source/);
    expect(officeRebuildRefusal('Create a budget spreadsheet named budget.xlsx', dir)).toBeNull();
    expect(officeRebuildRefusal('Open in.xlsx and add a column', dir)).toMatch(/in\.xlsx/);
  });
});

describe('a NEW file made from an existing one is not a rebuild (2026-12-22)', () => {
  for (const name of ['sales.xlsx', 'budget-2026.xlsx', 'cv.docx']) fs.writeFileSync(path.join(dir, name), 'x');
  it.each([
    ['Make a new workbook summary.xlsx with one row per region from sales.xlsx and add a total', 'summary.xlsx'],
    ['Create budget-2027.xlsx with the same categories as budget-2026.xlsx and add a savings row', path.join(dir, 'budget-2027.xlsx')],
    ['Write a cover letter as letter.docx that fits my cv.docx, and add my address from it', 'letter.docx'],
  ])('allowed: %s', (request, output) => {
    expect(officeRebuildRefusal(request, dir, output)).toBeNull();
  });
  it.each([
    // The existing file itself would be written again from scratch.
    ['Add a total row to sales.xlsx', 'sales.xlsx'],
    ['Open in.xlsx and add a column', 'in.xlsx'],
    ['Update sales.xlsx: add the March numbers. Then create summary.xlsx from it', 'sales.xlsx'],
    // An edit of the existing file under a new name still has to keep what it holds.
    [`Open ${xls} in Excel and add a totals row, save as a copy named out.xlsx`, 'out.xlsx'],
    ['Make a copy of sales.xlsx named out.xlsx and add a totals row', 'out.xlsx'],
    ['Add a total row to sales.xlsx', 'sales-new.xlsx'],
    // A new name the person never gave, and a call that names no output, get no benefit of the doubt.
    ['Make a new workbook with one row per region from sales.xlsx and add a total', 'invented.xlsx'],
  ])('stays refused: %s -> %s', (request, output) => {
    expect(officeRebuildRefusal(request, dir, output)).toMatch(/office_app_edit with source/);
  });
  it('without the output path of the call nothing changes', () => {
    expect(officeRebuildRefusal('Make a new workbook summary.xlsx with one row per region from sales.xlsx and add a total', dir)).toMatch(/office_app_edit with source/);
    // The work is done ON the existing file and only written elsewhere: from scratch it would lose the formulas.
    for (const q of ['Update sales.xlsx with the new rent and write the result to next.xlsx', 'Change the rent in sales.xlsx to 900 and make a new version called next.xlsx', 'Create next.xlsx from sales.xlsx and update the rent to 900', 'Create next.xlsx from sales.xlsx with the rent set to 900', 'Create next.xlsx based on sales.xlsx, but add a row for savings', 'Make next.xlsx: take sales.xlsx and replace every 2026 with 2027']) expect(officeRebuildRefusal(q, dir, 'next.xlsx'), q).toMatch(/office_app_edit with source/);
    expect(officeRebuildRefusal('Create next.xlsx with the same categories as sales.xlsx and update the year in the title', dir, 'next.xlsx')).toBeNull();
  });
  it('a picture in a new deck still goes through the app', () => {
    fs.writeFileSync(path.join(dir, 'old.pptx'), 'x');
    expect(officeRebuildRefusal(`Create new.pptx like old.pptx and add the picture ${img}`, dir, 'new.pptx')).toMatch(/cannot place pictures/);
  });
});

describe('a picture in a deck goes through the app (PowerPoint chat run 2026-12-13)', () => {
  it('refuses create_office_document when the request puts an existing picture into a deck', () => {
    expect(officeRebuildRefusal(`Make a PowerPoint with two slides and the picture ${img}, save it as deck.pptx`, null)).toMatch(/cannot place pictures/);
    expect(officeRebuildRefusal('Make a PowerPoint with two slides about apples, save it as deck.pptx', dir)).toBeNull();
  });
});

import JSZip from 'jszip';
import { docxParagraphs } from '../runtime/officeCom';
describe('the source document decides which paragraph is meant (Word chat run 2026-12-13)', () => {
  it('reads paragraphs from the .docx and refuses a pick that fits nothing, listing them', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Report Draft</w:t></w:r></w:p><w:p><w:r><w:t>This summary paragraph is a placeholder.</w:t></w:r></w:p><w:p/></w:body></w:document>');
    const file = path.join(dir, 'paras.docx');
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    expect(docxParagraphs(file)).toEqual([{ index: 1, text: 'Quarterly Report Draft', style: 'Heading1', heading: true }, { index: 2, text: 'This summary paragraph is a placeholder.', style: 'Normal', heading: false }]);
    const out = path.join(dir, 'paras-out.docx');
    expect(officeJobProblem({ app: 'word', source: file, output: out, operations: [{ op: 'set_paragraph', match: 'Summary', text: 'x' }] })).toMatch(/no paragraph contains "Summary".*2 \[Normal\] "This summary/);
    expect(officeJobProblem({ app: 'word', source: file, output: out, operations: [{ op: 'set_paragraph', text: 'x' }] })).toMatch(/names no paragraph/);
    expect(officeJobProblem({ app: 'word', source: file, output: out, operations: [{ op: 'set_paragraph', heading: 1, text: 'x' }, { op: 'set_paragraph', match: 'This summary', text: 'y' }] })).toBeNull();
  });
});

import { formulaSyntaxProblem } from '../runtime/officeDocuments';
import { normalizeSheets } from '../runtime/documentToolsCapability';
describe('a malformed formula is refused before anything is written (mission run 2026-12-13)', () => {
  it('catches missing brackets, a trailing operator and stray characters', () => {
    expect(formulaSyntaxProblem('SUM(D2:D4')).toMatch(/missing 1 closing/);
    expect(formulaSyntaxProblem('4*2.50°')).toMatch(/characters/);
    expect(formulaSyntaxProblem('B2*')).toMatch(/operator/);
    expect(formulaSyntaxProblem('=SUM(D2:D4)')).toBeNull();
    expect(formulaSyntaxProblem('"€ "&A1')).toBeNull();
    expect(JSON.stringify(normalizeSheets([{ name: 'S', rows: [['Total', '=SUM(D2:D4']] }]))).toMatch(/missing 1 closing/);
    expect(officeJobProblem({ app: 'excel', source: xls, output: path.join(dir, 'f.xlsx'), operations: [{ op: 'set_cell', cell: 'D5', formula: 'SUM(D2:D4' }] })).toMatch(/closing bracket/);
  });
});

import { officeReopenRefusal } from '../runtime/officeCom';
describe('no empty Office window to "reopen" a file the tool already checked (mission run 2026-12-13)', () => {
  const calls = [{ tool: 'create_office_document', status: 'completed', args: { output: 'D:\\x\\orders.xlsx' }, result: { isError: false } }];
  it('redirects open_app of the bare app and open_local_file of that file', () => {
    expect(officeReopenRefusal('open_app', { name: 'Excel' }, calls)).toMatch(/already saved and read back/);
    expect(officeReopenRefusal('open_local_file', { path: 'D:\\x\\orders.xlsx' }, calls)).toMatch(/orders\.xlsx/);
    expect(officeReopenRefusal('open_local_file', { path: 'D:\\x\\orders.xlsx' }, calls, 'Add the total to orders.xlsx and open it.')).toBeNull(); // asked to see it
    expect(officeReopenRefusal('open_local_file', { path: 'D:\\x\\orders.xlsx' }, calls, 'Add the total to orders.xlsx.')).toMatch(/orders\.xlsx/);
    expect(officeReopenRefusal('open_app', { name: 'Notepad' }, calls)).toBeNull();
    expect(officeReopenRefusal('open_app', { name: 'Excel' }, [])).toBeNull();
  });
});

import { normalizeDocBlocks } from '../runtime/documentToolsCapability';
describe('Word blocks written with their kind as the key (mission run 2026-12-13)', () => {
  it('reads {"paragraph": {...}} and {"heading": 3, "text"}', () => {
    const r = normalizeDocBlocks([{ heading: 3, text: 'Order Summary' }, { paragraph: { text: 'The order has 3 items.' } }, { paragraph: 'Total 17.6' }]);
    expect('blocks' in r && r.blocks.map((b) => [b.type, b.text, b.level])).toEqual([['heading', 'Order Summary', 3], ['paragraph', 'The order has 3 items.', undefined], ['paragraph', 'Total 17.6', undefined]]);
  });
});

import { inconsistentFormulas, writeXlsx } from '../runtime/officeDocuments';
describe('a formula that breaks its column is refused (mission run 2026-12-13: =B3*C4 among =Bn*Cn)', () => {
  it('flags the odd one out and leaves consistent columns alone', () => {
    const cells = [{ row: 2, col: 4, formula: 'B2*C2' }, { row: 3, col: 4, formula: 'B3*C4' }, { row: 4, col: 4, formula: 'B4*C4' }, { row: 5, col: 4, formula: 'SUM(D2:D4)' }];
    expect(inconsistentFormulas(cells).join()).toMatch(/D3 =B3\*C4 breaks the pattern/);
    expect(inconsistentFormulas([{ row: 2, col: 4, formula: 'B2*C2' }, { row: 3, col: 4, formula: 'B3*C3' }, { row: 4, col: 4, formula: 'B4*$C$1' }, { row: 5, col: 4, formula: 'B5*C5' }]).join()).toMatch(/D4/);
    expect(inconsistentFormulas([{ row: 2, col: 4, formula: 'B2*C2' }, { row: 3, col: 4, formula: 'B3*C3' }, { row: 4, col: 4, formula: 'B4*C4' }])).toEqual([]);
    expect(inconsistentFormulas([{ row: 2, col: 4, formula: 'B2*C2' }, { row: 3, col: 4, formula: 'B3*C4' }, { row: 4, col: 4, formula: 'B4*C3' }]).join()).toMatch(/do not follow one pattern/);
  });
  it('writes nothing and says so', async () => {
    const file = path.join(dir, 'bad-pattern.xlsx');
    const r = await writeXlsx(file, [{ name: 'S', rows: [['Item', 'Qty', 'Price', 'Amount'], ['a', 4, 2.5, { formula: 'B2*C2' }], ['b', 10, 0.4, { formula: 'B3*C4' }], ['c', 3, 1.2, { formula: 'B4*C4' }]] }]);
    expect(r.verified).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });
  it('office_app_edit never saves a blank document over an existing file', () => {
    expect(officeJobProblem({ app: 'excel', output: xls, operations: [{ op: 'set_cell', cell: 'D5', value: 25.6 }] }, { overwrite: true })).toMatch(/never replaced by a blank document/);
  });
});

describe('reading a file in the app without saving anything (mission run 2026-12-13: "_verified" copies)', () => {
  it('a source with no operations and no output is an inspect job', () => {
    expect(officeJobProblem({ app: 'excel', source: xls, output: '', operations: [], inspect: true })).toBeNull();
    expect(officeJobProblem({ app: 'word', source: xls, output: '', operations: [], inspect: true })).toMatch(/not a word file/);
  });
});
const liveRead = process.env.PANDESH_LIVE_OFFICE === '1' && process.env.CU_ISOLATED_DESKTOP === '1' && process.platform === 'win32' ? describe : describe.skip;
liveRead('inspect through COM (live)', () => {
  it('reads the Excel fixture and saves nothing', async () => {
    const fx = process.env.PANDESH_LIVE_OFFICE_DIR ?? '';
    const r = await runOfficeJob({ app: 'excel', source: path.join(fx, 'fixture-sales.xlsx'), output: '', operations: [], inspect: true });
    expect(r.ok, r.output).toBe(true);
    expect(r.output).toMatch(/Sales!B2 = 12/);
    expect(r.output).toMatch(/nothing was changed or saved/);
    expect(r.output).toMatch(/^Performed by: COM/);
  }, 120_000);
});
