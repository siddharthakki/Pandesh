import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractDocument } from '../attachments/documentExtraction';
import { readScan } from './windowsOcr';
import { detectContent } from '../attachments/mime';
import { notAWorkbookReason } from '../attachments/spreadsheetKind';
import { decodeText } from './fileCommit';

const MAX_READ_DOCUMENT_BYTES = 25 * 1024 * 1024;

/** Whether a file is a picture, decided from its first bytes. */
export function isPictureFile(full: string): boolean {
  const head = Buffer.alloc(16);
  try { const fd = fs.openSync(full, 'r'); try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); } } catch { return false; }
  return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) || /^GIF8/.test(head.toString('latin1')) || (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP');
}

/**
 * The text read_file hands the model. A PDF or DOCX (decided from its bytes, not its name) is extracted locally with
 * the same extractor attachments use, page by page; decoding it as UTF-8 only ever produced binary noise.
 */
export async function readFileTextForModel(full: string, size: number): Promise<string> {
  const head = Buffer.alloc(Math.min(size, 64));
  const fd = fs.openSync(full, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const detected = detectContent(head, path.extname(full));
  if (detected?.kind !== 'document') {
    // An Excel file that is no workbook (damaged, empty, an old format) used to reach the model as unreadable characters.
    const reason = !detected || size === 0 ? notAWorkbookReason(full) : null;
    if (reason) throw new Error(reason);
    return decodeText(fs.readFileSync(full)).text;
  }
  if (size > MAX_READ_DOCUMENT_BYTES) throw new Error(`the document is ${Math.round(size / 1024 / 1024)} MB; documents over ${MAX_READ_DOCUMENT_BYTES / 1024 / 1024} MB are not extracted`);
  const extraction = await extractDocument(full, detected.mimeType);
  if (!extraction) throw new Error(`text extraction is not supported for ${detected.mimeType}`);
  const text = extraction.sections.map((s) => (s.page !== null ? `[page ${s.page}]\n${s.text}` : s.text)).join('\n');
  if (!text.trim()) {
    // A scan: its pages are read by the OCR of this PC.
    const scan = detected.mimeType === 'application/pdf' ? await readScan(full).catch(() => null) : null; const pages = scan?.pages.map((t, i) => `[page ${i + 1}]\n${t}`).join('\n') ?? '';
    if (!scan?.pages.some((t) => t.trim())) throw new Error('the document has no extractable text layer (it may be a scanned image)');
    return `[A scan, read by OCR: a letter or figure may be wrong${scan.more ? `; ${scan.more} more page(s) were not read` : ''}]\n${pages}`;
  }
  return text;
}
