/**
 * The page in the open folder that a new design is for.
 *
 * "Make this page look nicer" went to the page writer as a description only, and the writer made up another page with the same name:
 * other prices, no calculator (2026-12-23). So the writer gets the page itself, and when the chat model does not say which case it is
 * although there are pages in the folder, it is asked, once and before any approval card, instead of guessed at.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { designTitle } from '../shared/workshop/design';
import { isInsideWorkspace, resolveWorkspacePage } from './browserInspection';

const PAGE_FILE = /\.html?$/i;
const MAX_FILE_BYTES = 1024 * 1024;

export type DesignSource = { ok: true; name: string; html: string; sha256: string } | { ok: false; reason: string };

/** The scripts that lie next to the page, put into it: the Workshop shows one file, and a calculator in calc.js belongs to the page. */
function withOwnScripts(html: string, file: string, folder: string): string {
  return html.replace(/<script\b([^>]*?)\s+src\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script\s*>/gi, (all, before: string, src: string, after: string) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return all;
    try {
      const script = fs.realpathSync.native(path.resolve(path.dirname(file), src.split(/[?#]/)[0]));
      if (!isInsideWorkspace(fs.realpathSync.native(folder), script) || fs.statSync(script).size > MAX_FILE_BYTES) return all;
      const code = fs.readFileSync(script, 'utf8');
      return /<\/script/i.test(code) ? all : `<script${before}${after}>\n${code}\n</script>`;
    } catch { return all; }
  });
}

export function readDesignSource(folder: string, page: string): DesignSource {
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const name = path.isAbsolute(page) ? path.relative(real(folder), real(page)) : page;
  const found = PAGE_FILE.test(name) ? resolveWorkspacePage(folder, name) : null;
  if (!found?.ok) return { ok: false, reason: `there is no page ${page} in the open folder` };
  try {
    const file = fs.realpathSync.native(found.resolvedPath);
    if (!isInsideWorkspace(real(folder), file)) return { ok: false, reason: `${page} is not in the open folder` };
    if (fs.statSync(file).size > MAX_FILE_BYTES) return { ok: false, reason: `${page} is larger than 1 MB` };
    const bytes = fs.readFileSync(file);
    return { ok: true, name: path.relative(real(folder), file).replace(/\\/g, '/'), html: withOwnScripts(bytes.toString('utf8'), file, folder), sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  } catch (err) { return { ok: false, reason: `${page} could not be read (${err instanceof Error ? err.message : String(err)})` }; }
}

/** The pages that lie in the folder itself, with their titles, for the question which one is meant. */
export function pagesInFolder(folder: string, most = 5): string[] {
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && PAGE_FILE.test(e.name)).slice(0, most).map((e) => {
      const page = readDesignSource(folder, e.name);
      return page.ok ? `${e.name} ("${designTitle(page.html)}")` : e.name;
    });
  } catch { return []; }
}
