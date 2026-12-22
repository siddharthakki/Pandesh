/**
 * Recognising an Excel file and saying why one cannot be read. No spreadsheet library here: the desktop host uses this too.
 */
import * as path from 'node:path';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const XLSM_MIME = 'application/vnd.ms-excel.sheet.macroenabled.12';
export const isSpreadsheetMime = (mime: string): boolean => mime === XLSX_MIME || mime === XLSM_MIME;

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** The old Office container: .xls, and also every password-protected .xlsx. */
export const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
export const DAMAGED_WORKBOOK = 'the file is damaged or is not an Excel workbook, so it could not be read';
export const PASSWORD_PROTECTED = 'the workbook is protected with a password. Open it in Excel, save a copy without the password, then try that copy';

/** The spreadsheet type for a file name and its first bytes, or null. A protected workbook counts, so reading it can say why it fails. */
export function spreadsheetMime(head: Buffer, extension: string): string | null {
  const ext = extension.replace(/^\./, '').toLowerCase();
  if (ext !== 'xlsx' && ext !== 'xlsm') return null;
  if (!head.subarray(0, 4).equals(ZIP) && !head.subarray(0, 8).equals(OLE_MAGIC)) return null;
  return ext === 'xlsm' ? XLSM_MIME : XLSX_MIME;
}

/** Why a file with an Excel name holds neither a readable workbook nor text; null for any other name. */
export function notAWorkbookReason(file: string): string | null {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.xls' || ext === '.xlsb') return `${ext} is an Excel format Pandesh cannot read. Save it in Excel as .xlsx, then try that file`;
  return ext === '.xlsx' || ext === '.xlsm' ? DAMAGED_WORKBOOK : null;
}

/** Why an attached workbook gave no text, from its first bytes: the upload keeps only that it failed. */
export function failedWorkbookReason(head: Buffer): string {
  return head.subarray(0, 8).equals(OLE_MAGIC) ? PASSWORD_PROTECTED : 'the workbook is damaged or holds more data than is read';
}
