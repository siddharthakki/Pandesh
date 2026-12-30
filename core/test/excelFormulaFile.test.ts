import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import JSZip from 'jszip';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { fileFormula } from '../runtime/excelFormulaFile';
import { runOfficeJob } from '../runtime/officeCom';
import { writeXlsx } from '../runtime/officeDocuments';
import { excelIsRunning, officeEnv } from './support/macroWorkbook';

const of = (f: string) => { const r = fileFormula(f); if ('problem' in r) throw new Error(r.problem); return r; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-formulas-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a formula in the form an .xlsx file holds it', () => {
  // The prefixes, and the LET and LAMBDA rows as a whole, are what Excel 16 itself wrote (2026-12-22); the live test below has it calculate them.
  it.each([
    ['sorting', '=SORT(A1:A3)', '_xlfn._xlws.SORT(A1:A3)'],
    ['sorting by', 'INDEX(SORTBY(A2:A3,B2:B3,-1),1)', 'INDEX(_xlfn.SORTBY(A2:A3,B2:B3,-1),1)'],
    ['looking up', 'xlookup(A2,Products!A:A,Products!C:C)', '_xlfn.XLOOKUP(A2,Products!A:A,Products!C:C)'],
    ['text', 'TEXTJOIN(", ",TRUE,A1:A3)&CONCAT(A1,"SORT(x)")', '_xlfn.TEXTJOIN(", ",TRUE,A1:A3)&_xlfn.CONCAT(A1,"SORT(x)")'],
    ['statistics', 'STDEV.S(A1:A9)+STDEV(A1:A9)', '_xlfn.STDEV.S(A1:A9)+STDEV(A1:A9)'],
    ['logic', 'IFS(A1>1,"a",TRUE,"b")', '_xlfn.IFS(A1>1,"a",TRUE,"b")'],
    ['shape', "TAKE(VSTACK('My sheet'!A1:B2,A1:B2),2)", "_xlfn.TAKE(_xlfn.VSTACK('My sheet'!A1:B2,A1:B2),2)"],
    ['LET', 'LET(x,2,x*3)', '_xlfn.LET(_xlpm.x,2,_xlpm.x*3)'],
    ['LET with a newer function inside', 'LET(a,A1:A3,b,SORT(a),INDEX(b,1))', '_xlfn.LET(_xlpm.a,A1:A3,_xlpm.b,_xlfn._xlws.SORT(_xlpm.a),INDEX(_xlpm.b,1))'],
    ['LAMBDA', 'LAMBDA(x,y,x+y)(1,2)', '_xlfn.LAMBDA(_xlpm.x,_xlpm.y,_xlpm.x+_xlpm.y)(1,2)'],
    ['LAMBDA with an optional name', 'LAMBDA(x,[y],IF(ISOMITTED(y),x,y))(1)', '_xlfn.LAMBDA(_xlpm.x,_xlop.y,IF(_xlfn.ISOMITTED(_xlpm.y),_xlpm.x,_xlpm.y))(1)'],
    ['a LAMBDA with a name of its own', 'LET(f,LAMBDA(v,v*2),f(4))', '_xlfn.LET(_xlpm.f,_xlfn.LAMBDA(_xlpm.v,_xlpm.v*2),_xlpm.f(4))'],
    ['LAMBDA helpers', 'REDUCE(0,A1:A3,LAMBDA(acc,v,acc+v))', '_xlfn.REDUCE(0,A1:A3,_xlfn.LAMBDA(_xlpm.acc,_xlpm.v,_xlpm.acc+_xlpm.v))'],
    ['the cells another formula fills', 'SUM(D1#)', 'SUM(_xlfn.ANCHORARRAY(D1))'],
    ['already in that form', '_xlfn._xlws.SORT(A1:A3)', '_xlfn._xlws.SORT(A1:A3)'],
    ['older functions', 'VLOOKUP(A2,Products!A:C,3,FALSE)+LOG10(B2)', 'VLOOKUP(A2,Products!A:C,3,FALSE)+LOG10(B2)'],
  ])('%s', (_family, typed, stored) => {
    expect(of(typed).text).toBe(stored);
    expect(of(typed).unknown).toEqual([]);
  });

  it('a name ends with its LET or LAMBDA, and text, sheets and numbers are left alone', () => {
    expect(of('LET(x,1,x)+x').text).toBe('_xlfn.LET(_xlpm.x,1,_xlpm.x)+x');
    expect(of('LET(x,1,x)+x').unknown).toEqual(['x']);
    expect(of('"LET(x,1,x)"&\'SORT (1)\'!A1&1.5E+3&#N/A').text).toBe('"LET(x,1,x)"&\'SORT (1)\'!A1&1.5E+3&#N/A');
  });

  it('only a formula worked out over whole ranges gets the mark', () => {
    const dynamic = (f: string) => of(f).dynamic;
    expect(['SORT(A1:A3)', 'A1:A3*2', 'SUM((A1:A3="x")*B1:B3)', 'SUM(LEN(A1:A3))', 'SEQUENCE(3)', 'SUM(SUMIF(A:A,{"x","y"},B:B))', 'VLOOKUP(A1:A3,B:C,2,0)', 'SUM(D1#)'].filter((f) => !dynamic(f))).toEqual([]);
    expect(['SUM(A1:A3)', 'VLOOKUP(A2,Products!A:C,3,FALSE)', 'SUMIFS(C:C,A:A,A2,B:B,">1")', 'COUNTIF(Orders!B:B,A2)/2', 'IFERROR(MATCH(A2,B:B,0),0)', 'STDEV.S(1,2)', 'A1+B1'].filter(dynamic)).toEqual([]);
  });

  it('keeps the names of LET and LAMBDA and the plain mark even with a space before the bracket', () => {
    // Excel accepts "SUM (A1:A3)" and "LET (x,1,x)"; the space must not hide the function name.
    expect(of('LET (x,1,x)').text).toBe('_xlfn.LET (_xlpm.x,1,_xlpm.x)');
    expect(of('LET (x,1,x)').unknown).toEqual([]);
    expect(of('LAMBDA (x,y,x+y) (1,2)').text).toBe('_xlfn.LAMBDA (_xlpm.x,_xlpm.y,_xlpm.x+_xlpm.y) (1,2)');
    expect(of('LAMBDA (x,y,x+y) (1,2)').unknown).toEqual([]);
    expect(of('SUM (A1:A3)').dynamic).toBe(false);
    expect(of('SUM (A1:A3)').text).toBe('SUM (A1:A3)');
  });

  it('names what it does not know, and refuses what it cannot store', () => {
    expect(of('SUMME(A1:A3)+FOO.BAR(1)*rate')).toMatchObject({ text: 'SUMME(A1:A3)+FOO.BAR(1)*rate', unknown: ['SUMME', 'FOO.BAR', 'rate'] });
    expect(of('GROUPBY(A1:A3,B1:B3,LAMBDA(x,SUM(x)))').unknown).toEqual(['GROUPBY']); // newer than the list
    expect(of('WEBSERVICE("https://example.com/?q="&A1)').unknown).toEqual(['WEBSERVICE']); // contacts a server
    expect(fileFormula('@A1:A3')).toMatchObject({ problem: expect.stringContaining('"@"') });
  });
});

describe('newer functions in a new workbook', () => {
  const rows = [['Item', 'N', 'Sorted'], ['b', 2, { formula: 'SORT(A2:A4)' }], ['c', 9, null], ['a', 4, null], ['Best', { formula: 'INDEX(SORTBY(A2:A4,B2:B4,-1),1)' }], ['Sum', { formula: 'SUM(B2:B4)' }]];
  it('the file has the prefixes and the mark, and nothing Pandesh cannot know is claimed', async () => {
    const file = path.join(dir, 'new.xlsx');
    const r = await writeXlsx(file, [{ name: 'S', rows }]);
    expect(r.problems).toEqual([]);
    // SORT fills cells of this sheet, so even the plain sum is left to Excel.
    expect(r.unchecked).toEqual(['S!C2', 'S!B5', 'S!B6']);
    const zip = await JSZip.loadAsync(fs.readFileSync(file)); const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(xml).toMatch(/<c r="C2"[^>]* cm="1"><f t="array" ref="C2">_xlfn\._xlws\.SORT\(A2:A4\)<\/f>/);
    expect(xml).toMatch(/<c r="B6"[^>]*><f>SUM\(B2:B4\)<\/f>/);
    expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('/xl/metadata.xml');
  });
  it('an unknown function is a failed check when Excel does not answer', async () => {
    const a = createDocumentToolsAdapter({ browserBin: null, officeRun: async () => ({ ok: false, output: '', category: '', result: null }) });
    const go = (formula: string, output: string) => a.run({ id: '1', name: 'create_office_document', arguments: { output, sheets: [{ name: 'S', rows: [['N'], [1], [{ formula }]] }] } } as never, { cwd: dir } as never);
    const r = await go('SUMME(A2:A2)', 'unknown.xlsx');
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/PROBLEM: S!A3 uses SUMME: not an Excel function or name Pandesh knows/);
    expect((await go('XLOOKUP(1,A2:A2,A2:A2)', 'known.xlsx')).status).toBe('succeeded');
    expect((await go('@A2:A2', 'at.xlsx')).output).toMatch(/NOT SAVED \(nothing was written\): S!A3 =@A2:A2 uses "@"/);
  });
});

// Real Excel, opt-in as officeMacros.test.ts: PANDESH_LIVE_FORMULAS=1, with Excel closed.
const live = process.env.PANDESH_LIVE_FORMULAS === '1' && process.platform === 'win32' ? describe : describe.skip;
live('real Excel calculates them (live)', () => {
  it('each family gives its result, and a function Excel does not know is named', async () => {
    if (excelIsRunning()) throw new Error('Excel is open: close it first, this test does not touch it');
    const a = createDocumentToolsAdapter({ browserBin: null, officeRun: (job, opts) => runOfficeJob(job, { ...opts, env: officeEnv() }) });
    const go = (output: string, formulas: string[]) => a.run({ id: '1', name: 'create_office_document', arguments: { output, sheets: [{ name: 'D', rows: [['Item', 'N'], ['b', 2], ['c', 9], ['a', 4]] }, { name: 'R', rows: formulas.map((formula) => [{ formula }]) }] } } as never, { cwd: dir } as never);
    const r = await go('live.xlsx', [
      'INDEX(SORTBY(D!A2:A4,D!B2:B4,-1),1)', 'XLOOKUP("a",D!A2:A4,D!B2:B4)', 'TEXTJOIN("-",TRUE,SORT(D!A2:A4))', 'ROUND(STDEV.S(D!B2:B4),3)', 'IFS(D!B2>5,"big",TRUE,"small")',
      'LET(n,D!B2:B4,top,MAX(n),top*2)', 'REDUCE(0,D!B2:B4,LAMBDA(acc,v,acc+v))', 'LET(f,LAMBDA(v,v*2),f(4))', 'SUM((D!A2:A4="b")*D!B2:B4)', 'SUM(LEN(D!A2:A4))', 'ROWS(VSTACK(D!A2:A4,D!A2:A4))', 'VLOOKUP("c",D!A:B,2,FALSE)',
    ]);
    expect(r.status, r.output).toBe('succeeded');
    for (const [i, want] of ['c', '4', 'a-b-c', '3.606', 'small', '18', '15', '8', '2', '3', '6', '9'].entries()) expect(r.output).toContain(`R!A${i + 1} = ${want}`);
    const several = await go('several.xlsx', ['SORT(D!A2:A4)']);
    expect(several.output).toContain('R!A1 = a (fills A1:A3, row by row: a | b | c)');
    const bad = await go('bad.xlsx', ['SUMME(D!B2:B4)']);
    expect(bad.status).toBe('failed');
    expect(bad.output).toMatch(/R!A1 =SUMME\([^\n]*#NAME\?[\s\S]*R!A1 uses SUMME/);
  }, 120_000);
});
