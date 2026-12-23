import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterToolResult, createPiHarness, type PiHarness } from './support/piHarness';

/** read_file on a local Excel file, on the production path: until 2026-12-22 the model was handed the zip as characters. */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function read(name: string, make: (file: string) => Promise<void> | void, args: Record<string, unknown> = {}): Promise<string> {
  let seen = '';
  h = await createPiHarness({ script: (call) => { const out = afterToolResult(call); if (out !== null) { seen = out; return { text: 'Read it.' }; } return { tool: { name: 'read_file', args: { filePath: name, ...args } } }; } });
  await make(path.join(h.workspace, name));
  await h.run(`Read ${name} and tell me what it says`);
  return seen;
}
async function workbook(file: string, rows: number): Promise<void> {
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet('Costs'); for (let i = 1; i <= rows; i++) s.addRow([`item ${i}`, i]);
  wb.addWorksheet('Totals').getCell('A3').value = { formula: 'SUM(Costs!B1:B2)', result: 3 };
  await wb.xlsx.writeFile(file);
}

it('hands the model every sheet with its row numbers', async () => {
  const out = await read('costs.xlsx', (f) => workbook(f, 2));
  expect(out).toContain('## Sheet: Costs (rows 1-2, 2 columns)'); expect(out).toContain('row 2: item 2\t2');
  expect(out).toContain('## Sheet: Totals'); expect(out).toContain('row 3: 3');
  expect(out).not.toContain('PK'); expect(out).not.toContain('NOT SHOWN');
}, 60_000);

it('shows a long workbook in parts and says what is missing; the next part can be asked for', async () => {
  const first = await read('long.xlsx', (f) => workbook(f, 900));
  const last = Number(/\(lines 1-(\d+) of 906\)/.exec(first)![1]); // as many lines as fit (2026-12-23; before: always 401)
  expect(last).toBeLessThan(906); expect(first).toContain(`startLine=${last + 1}`);
  expect(first).toContain(`NOT SHOWN YET: lines ${last + 1}-906. Sheets: Costs from line 1; Totals from line 903.`);
  await h!.close(); h = undefined;
  const rest = await read('long.xlsx', (f) => workbook(f, 900), { startLine: 903, endLine: 906 });
  expect(rest).toContain('903: ## Sheet: Totals'); expect(rest).not.toContain('NOT SHOWN');
}, 90_000);

it('a damaged, a protected and an old file each give the reason, never characters from the file', async () => {
  const cases: Array<[string, Buffer, RegExp]> = [
    ['broken.xlsx', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(300, 0xc3)]), /Error reading file: the file is damaged or is not an Excel workbook/],
    ['noise.xlsx', Buffer.alloc(300, 0xc3), /Error reading file: the file is damaged/],
    ['locked.xlsx', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64), Buffer.from('EncryptedPackage', 'utf16le')]), /protected with a password/],
    ['old.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), /Save it in Excel as \.xlsx/],
  ];
  for (const [name, bytes, reason] of cases) {
    const out = await read(name, (f) => fs.writeFileSync(f, bytes));
    expect(out, name).toMatch(reason); expect(out, name).not.toContain('\ufffd');
    await h!.close(); h = undefined;
  }
}, 120_000);
