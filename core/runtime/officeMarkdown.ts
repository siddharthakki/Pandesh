/**
 * The same content in another file format, without a model: blocks of a document as Markdown, a Word file as Markdown, a
 * sheet as CSV. Used by the tool policies when the content is right and only the tool or the file type was not.
 */
import { readZipEntrySync } from './officeCom';
import { normalizeDocBlocks, normalizeSheets } from './documentToolsCapability';

const cell = (v: unknown): string => String(v ?? '').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
const table = (rows: readonly unknown[][]): string => {
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: readonly unknown[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i])).join(' | ')} |`;
  return [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
};

/** Document blocks as Markdown, or null when they do not hold a document. A title is written only when the text does not begin with it. */
export function blocksToMarkdown(raw: unknown, title?: unknown): string | null {
  const normal = normalizeDocBlocks(raw);
  if ('problem' in normal) return null;
  const out: string[] = [];
  const first = normal.blocks.find((b) => b.type !== 'paragraph' || String(b.text ?? '').trim());
  if (typeof title === 'string' && title.trim() && !(first?.type === 'heading' && String(first.text).trim().toLowerCase() === title.trim().toLowerCase())) out.push(`# ${title.trim()}`);
  for (const b of normal.blocks) {
    if (b.type === 'heading') out.push(`${'#'.repeat(Math.min(6, Math.max(1, Number(b.level) || 1)))} ${b.text}`);
    else if (b.type === 'paragraph') { if (String(b.text ?? '').trim()) out.push(String(b.text)); }
    else if (b.type === 'table') out.push(table((b.rows ?? []) as unknown[][]));
    else out.push((b.items ?? []).map((item, i) => `${b.type === 'numbered' ? `${i + 1}.` : '-'} ${item}`).join('\n'));
  }
  return `${out.join('\n\n')}\n`;
}

const csvCell = (v: unknown): string => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows: readonly unknown[][]): string => `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`;

/** One sheet, or one table of a document, as CSV. Null for several sheets, a formula (a CSV holds none) or anything else. */
export function contentToCsv(args: Record<string, unknown>): string | null {
  if (Array.isArray(args.sheets) && args.sheets.length) {
    const normal = normalizeSheets(args.sheets);
    if ('problem' in normal || normal.sheets.length !== 1 || normal.sheets[0].rows.some((r) => r.some((c) => c !== null && typeof c === 'object'))) return null;
    return csv(normal.sheets[0].rows as unknown[][]);
  }
  const normal = normalizeDocBlocks(args.blocks);
  if ('problem' in normal || normal.blocks.length !== 1 || normal.blocks[0].type !== 'table') return null;
  return csv((normal.blocks[0].rows ?? []) as unknown[][]);
}

const plain = (xml: string): string => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(?:tab|br)\/>/g)].map((t) => t[1] ?? ' ').join('')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

/**
 * A Word file's headings, paragraphs, lists and tables as Markdown. Null when it cannot be read, or when it holds something this
 * would drop without a word: a picture, an embedded object, a text box, a footnote, a formula or a tracked change.
 */
export function docxToMarkdown(file: string): string | null {
  let xml: string | null = null;
  try { xml = readZipEntrySync(file, 'word/document.xml'); } catch { return null; }
  if (!xml || /<w:drawing\b|<w:pict\b|<w:object\b|<w:footnoteReference\b|<w:endnoteReference\b|<m:oMath\b|<w:ins\b|<w:del\b/.test(xml)) return null;
  const out: string[] = [];
  let list = false;
  // A table inside a table cannot be told apart by this reading.
  if (/<w:tbl>(?:(?!<\/w:tbl>)[\s\S])*<w:tbl>/.test(xml)) return null;
  for (const m of xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g)) {
    if (m[0].startsWith('<w:tbl>')) {
      const rows = [...m[0].matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => plain(c[0])));
      if (rows.length && rows[0].length) out.push(table(rows));
      list = false; continue;
    }
    const text = plain(m[0]);
    if (!text) { list = false; continue; }
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(m[0]) ?? [])[1] ?? '';
    const level = /^title$/i.test(style) ? 1 : Number((/^heading\s?([1-6])$/i.exec(style) ?? [])[1] ?? 0);
    if (level) { out.push(`${'#'.repeat(level)} ${text}`); list = false; continue; }
    if (/<w:numPr>/.test(m[0]) || /^list/i.test(style)) {
      const item = /number/i.test(style) ? `1. ${text}` : `- ${text}`;
      if (list) out[out.length - 1] += `\n${item}`; else out.push(item);
      list = true; continue;
    }
    out.push(text); list = false;
  }
  return out.length ? `${out.join('\n\n')}\n` : null;
}
