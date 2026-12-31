/**
 * Looking inside PDF, Word and Excel files, for the searches that only knew plain text. "No matches" was said of a folder whose invoices are PDFs
 * (31 December 2026). The newest files first, within a time; what was not looked at is said, and so is a scan without text.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractDocument } from '../attachments/documentExtraction';
import { findFiles } from './fastFiles';

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
export const isDocument = (file: string): boolean => path.extname(file).toLowerCase() in MIME;
const MAX_BYTES = 12 * 1024 * 1024; const KEPT_CHARS = 20_000_000;

interface Page { page: number | null; text: string }
/** Read once as long as the file is the same; the oldest go first when much is held. */
const kept = new Map<string, { pages: Page[]; chars: number }>(); let held = 0;
async function pagesOf(file: string): Promise<Page[] | null> {
  let s: fs.Stats; try { s = await fs.promises.stat(file); } catch { return null; }
  if (!s.isFile() || s.size > MAX_BYTES) return null;
  const key = `${file.toLowerCase()}|${s.size}|${s.mtimeMs}`; const had = kept.get(key); if (had) { kept.delete(key); kept.set(key, had); return had.pages; }
  let pages: Page[]; try { pages = ((await extractDocument(file, MIME[path.extname(file).toLowerCase()]!))?.sections ?? []).map((x) => ({ page: x.page, text: x.text })); } catch { return null; }
  const chars = pages.reduce((n, p) => n + p.text.length, 0); kept.set(key, { pages, chars }); held += chars;
  for (const [k, v] of kept) { if (held <= KEPT_CHARS || kept.size === 1) break; kept.delete(k); held -= v.chars; }
  return pages;
}

export interface DocumentHit { path: string; page: number | null; text: string }
export interface DocumentLook { hits: DocumentHit[]; looked: number; /** Not opened: no time left, or more than the limit. */ left: number; /** Could not be read, or have no text (a scan). */ noText: string[] }

/** `find` gives the places in a text that count. Each hit is the text around one of them; at most `perFile` of a file. */
export async function searchDocuments(input: { roots: string[]; find: (text: string) => number[]; exclude?: (p: string) => boolean; only?: (p: string) => boolean; maxFiles?: number; budgetMs?: number; perFile?: number; maxHits?: number; signal?: AbortSignal }): Promise<DocumentLook> {
  const until = Date.now() + (input.budgetMs ?? 6_000); const maxFiles = input.maxFiles ?? 60; const out: DocumentLook = { hits: [], looked: 0, left: 0, noText: [] };
  const found = await findFiles({ glob: '*.{pdf,docx,xlsx}', roots: input.roots, maxResults: 500, timeoutMs: 5_000, signal: input.signal, exclude: input.exclude });
  const files = found.files.map((f) => f.path).filter((p) => !path.basename(p).startsWith('~$') && (input.only?.(p) ?? true));
  for (const [i, file] of files.entries()) {
    if (i >= maxFiles || Date.now() > until || input.signal?.aborted || out.hits.length >= (input.maxHits ?? 50)) { out.left = files.length - i; break; }
    const pages = await pagesOf(file); out.looked += 1;
    if (!pages || !pages.some((p) => p.text.trim())) { out.noText.push(file); continue; }
    let mine = 0;
    for (const p of pages) {
      let after = -1;
      for (const at of input.find(p.text)) {
        if (mine >= (input.perFile ?? 5)) break; if (at < after) continue;
        // The line it stands in; of a page that is one long line, the words around it.
        const from = Math.max(p.text.lastIndexOf('\n', at - 1) + 1, at - 110); const lineEnd = p.text.indexOf('\n', at); const to = Math.min(lineEnd < 0 ? p.text.length : lineEnd, at + 150); after = to;
        out.hits.push({ path: file, page: p.page, text: p.text.slice(from, to).replace(/\s+/g, ' ').trim() }); mine += 1;
      }
    }
  }
  return out;
}

/** Every place of a pattern in a text. */
export const placesOf = (re: RegExp) => (text: string): number[] => { const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`); const out: number[] = []; for (const m of text.matchAll(all)) { out.push(m.index!); if (out.length >= 200) break; } return out; };
