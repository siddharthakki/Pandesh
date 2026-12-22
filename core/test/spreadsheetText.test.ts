import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectContent } from '../attachments/mime';
import { extractDocument } from '../attachments/documentExtraction';
import { failedWorkbookReason, notAWorkbookReason, spreadsheetMime, XLSM_MIME, XLSX_MIME } from '../attachments/spreadsheetKind';
import { restOfWorkbook, xlsxToText } from '../attachments/spreadsheetText';

let dir: string;
const at = (n: string) => path.join(dir, n);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
type Book = import('exceljs').Workbook;
async function book(name: string, fill: (wb: Book) => void): Promise<string> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  fill(wb);
  await wb.xlsx.writeFile(at(name));
  return at(name);
}
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-xlsx-')); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('a real workbook as text', () => {
  it('sheets, values, formula results, dates and times, with Excel\'s own row numbers', async () => {
    const text = await xlsxToText(await book('all.xlsx', (wb) => {
      const s = wb.addWorksheet('Sales');
      s.getCell('A1').value = 'Item'; s.getCell('B1').value = 'Net'; s.getCell('D1').value = 'When';
      s.getCell('A4').value = 'Müller & Söhne'; s.getCell('B4').value = 12.5; s.getCell('C4').value = { formula: 'B4*2', result: 25 };
      s.getCell('D4').value = new Date(Date.UTC(2026, 11, 22)); s.getCell('D4').numFmt = 'dd.mm.yyyy';
      s.getCell('A5').value = 'Call'; s.getCell('D5').value = new Date(Date.UTC(2026, 11, 22, 14, 30)); s.getCell('D5').numFmt = 'dd.mm.yyyy hh:mm';
      s.getCell('A6').value = { richText: [{ text: 'two\n' }, { text: 'lines' }] }; s.getCell('B6').value = true; s.getCell('C6').value = { formula: '1/0', result: { error: '#DIV/0!' } as never };
      s.getCell('A7').value = { text: 'the site', hyperlink: 'https://example.com' }; s.getCell('B7').value = 0; s.getCell('C7').value = { formula: 'SUM(B4:B6)' } as never;
      wb.addWorksheet('Hidden', { state: 'hidden' }).addRow(['kept']);
      wb.addWorksheet('Empty');
    }));
    expect(text.split('\n')).toEqual([
      '## Sheet: Sales (rows 1-7, 4 columns)', 'formula C4 =B4*2', 'formula C6 =1/0', 'formula C7 =SUM(B4:B6)', 'row 1: Item\tNet\t\tWhen', 'row 4: Müller & Söhne\t12.5\t25\t2026-12-22', 'row 5: Call\t\t\t2026-12-22 14:30',
      'row 6: two lines\tTRUE\t#DIV/0!', 'row 7: the site\t0\t(formula =SUM(B4:B6), no saved result)', '',
      '## Sheet: Hidden (hidden in Excel) (rows 1-1, 1 column)', 'row 1: kept', '', '## Sheet: Empty (empty)', '',
    ]);
  });
  it('numbers with the 15 digits Excel shows', async () => {
    const text = await xlsxToText(await book('digits.xlsx', (wb) => {
      wb.addWorksheet('N').addRow([94.94999999999999, { formula: '0.1+0.2', result: 0.30000000000000004 }, 123456789012345, -0.05, 1e-7]);
    }));
    expect(text).toContain('row 1: 94.95\t0.3\t123456789012345\t-0.05\t1e-7');
  });

  it('a formula filled down is one line, and what breaks the pattern stands out', async () => {
    const text = await xlsxToText(await book('formulas.xlsx', (wb) => {
      const s = wb.addWorksheet('Orders');
      s.addRow(['Id', 'Qty', 'Name', 'Net']);
      for (let r = 2; r <= 201; r++) {
        s.getCell(`A${r}`).value = 'C1'; s.getCell(`B${r}`).value = 2;
        s.getCell(`C${r}`).value = { formula: `VLOOKUP(A${r},Customers!A:B,2,FALSE)&" B2"`, result: 'Anna' };
        s.getCell(`D${r}`).value = r === 100 ? { formula: 'B100*3', result: 6 } : { formula: `B${r}*$F$1`, result: 4 };
      }
      const t = wb.addWorksheet('Shared'); t.addRow([1, 2]); t.addRow([3, 4]);
      t.getCell('C1').value = { formula: 'A1+B1', result: 3, shareType: 'shared', ref: 'C1:C2' } as never; t.getCell('C2').value = { sharedFormula: 'C1', result: 7 } as never;
      const m = wb.addWorksheet('Many'); for (let i = 1; i <= 50; i++) m.getCell(`A${i}`).value = { formula: `SUM(B${i * 2}:B9)`, result: i };
    }));
    expect(text.split('\n').slice(0, 6)).toEqual(['## Sheet: Orders (rows 1-201, 4 columns)', 'formula C2:C201 =VLOOKUP(A2,Customers!A:B,2,FALSE)&" B2"', 'formula D2:D99 =B2*$F$1', 'formula D100 =B100*3', 'formula D101:D201 =B101*$F$1', 'row 1: Id\tQty\tName\tNet']);
    expect(text).toContain('formula C1:C2 =A1+B1\nrow 1: 1\t2\t3');
    expect(text).toContain('column)\nformula A1 =SUM(B2:B9) and 49 other formulas in column A\nrow 1: 1');
  });

  it('a merged area gives its value once', async () => {
    const text = await xlsxToText(await book('merged.xlsx', (wb) => { const s = wb.addWorksheet('M'); s.getCell('A1').value = 'Total'; s.mergeCells('A1:C2'); s.getCell('D2').value = 7; }));
    expect(text).toContain('row 1: Total\nrow 2: \t\t\t7');
    expect(text.match(/Total/g)).toHaveLength(1);
  });
  it('names what it leaves out of a long and wide sheet, and still shows the other sheets', async () => {
    const text = await xlsxToText(await book('big.xlsx', (wb) => {
      const s = wb.addWorksheet('Long'); for (let i = 1; i <= 20_005; i++) s.addRow([i]);
      s.getCell(1, 120).value = 'far right';
      wb.addWorksheet('After').addRow(['x'.repeat(1_200)]);
    }));
    expect(text).toContain('[NOT SHOWN: 5 of 20005 rows (everything after row 20000); every column after the first 100 (the sheet has 120). Do not count or add up this sheet from this text.]');
    expect(text).toContain('row 20000: 20000'); expect(text).not.toContain('row 20001:'); expect(text).not.toContain('far right');
    expect(text).toContain('## Sheet: After'); expect(text).toContain('… [200 more characters]');
  }, 30_000);
  it('says which lines of a partly shown read are missing and where each sheet starts', () => {
    const lines = ['## Sheet: A (x) (rows 1-2, 1 column)', 'row 1: a', 'row 2: b', '', '## Sheet: B (rows 1-1, 1 column)', 'row 1: c'];
    expect(restOfWorkbook(lines, 3)).toContain('lines 4-6. Sheets: A (x) from line 1; B from line 5.');
    expect(restOfWorkbook(lines, 6)).toBe('');
  });
});

describe('files that are not readable workbooks', () => {
  it('damaged: cut off, no zip at all, or a zip of something else', async () => {
    const good = fs.readFileSync(await book('good.xlsx', (wb) => { wb.addWorksheet('S').addRow(['a']); }));
    fs.writeFileSync(at('cut.xlsx'), good.subarray(0, Math.floor(good.length / 2)));
    const inside = Buffer.from(good); inside.fill(0x55, 60, 400); fs.writeFileSync(at('inside.xlsx'), inside);
    const JSZip = (await import('jszip')).default; const zip = new JSZip(); zip.file('hello.txt', 'hi'); fs.writeFileSync(at('other.xlsx'), await zip.generateAsync({ type: 'nodebuffer' }));
    for (const f of ['cut.xlsx', 'inside.xlsx', 'other.xlsx']) await expect(xlsxToText(at(f)), f).rejects.toThrow('the file is damaged or is not an Excel workbook');
  });
  it('protected with a password, an old .xls under a new name, and far too much data', async () => {
    fs.writeFileSync(at('locked.xlsx'), Buffer.concat([OLE, Buffer.alloc(600), Buffer.from('EncryptedPackage', 'utf16le')]));
    await expect(xlsxToText(at('locked.xlsx'))).rejects.toThrow('protected with a password');
    fs.writeFileSync(at('renamed.xlsx'), Buffer.concat([OLE, Buffer.alloc(600)]));
    await expect(xlsxToText(at('renamed.xlsx'))).rejects.toThrow('old .xls workbook');
    const JSZip = (await import('jszip')).default; const zip = new JSZip(); zip.file('xl/worksheets/sheet1.xml', Buffer.alloc(61 * 1024 * 1024));
    fs.writeFileSync(at('bomb.xlsx'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    expect(fs.statSync(at('bomb.xlsx')).size).toBeLessThan(200_000);
    await expect(xlsxToText(at('bomb.xlsx'))).rejects.toThrow('61 MB of data; more than 60 MB is not read');
  }, 30_000);
  it('knows the type from bytes and name together', () => {
    const zip = Buffer.from('PK\x03\x04');
    expect(detectContent(zip, '.xlsx')).toEqual({ kind: 'document', mimeType: XLSX_MIME });
    expect(spreadsheetMime(zip, 'XLSM')).toBe(XLSM_MIME);
    expect(detectContent(zip, '.zip')).toBeNull();
    expect(detectContent(Buffer.from('a,b\n1,2'), '.xlsx')?.kind).toBe('text');
    expect(notAWorkbookReason('C:\\a\\old.XLS')).toContain('Save it in Excel as .xlsx'); expect(notAWorkbookReason('a.bin')).toBeNull();
    expect(failedWorkbookReason(OLE)).toContain('password'); expect(failedWorkbookReason(zip)).toContain('damaged');
  });
});

it('an attached workbook gives one section per sheet; a macro workbook is read as data', async () => {
  const file = await book('macro.xlsm', (wb) => { wb.addWorksheet('One').addRow([1]); wb.addWorksheet('Two').addRow([2]); });
  const r = await extractDocument(file, XLSM_MIME);
  expect(r).toMatchObject({ engine: 'exceljs', pageCount: null });
  expect(r!.sections.map((s) => s.text.split('\n')[1])).toEqual(['row 1: 1', 'row 1: 2']);
});
