/**
 * What a page loads and from where. A job on the phone page of a program changed one app.css; three other pages with an app.css of their
 * own were then opened and called "not working yet", and the phone page itself was served from the wrong folder, so that every "/app.css"
 * in it was missing (Pandesh's own job on its code, 29 December 2026).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Whether a page (or a script at `from`, run by a page in `pageDir`) names `file` with a way that leads there. */
export function leadsTo(text: string, from: string, file: string, pageDir = path.dirname(from)): boolean {
  const name = path.basename(file); let at = text.indexOf(name);
  for (; at >= 0; at = text.indexOf(name, at + name.length)) {
    let start = at; while (start > 0 && !/["'`(\s=<>,]/.test(text[start - 1])) start -= 1;
    const next = text[at + name.length] ?? ' '; if (/[\w.-]/.test(next)) continue;
    const way = text.slice(start, at + name.length); if (/^(?:https?:)?\/\//i.test(way)) continue;
    let plain = way; try { plain = decodeURIComponent(way); } catch { /* as it stands */ }
    if (plain.startsWith('/')) { const top = file.slice(0, file.length - path.normalize(plain).length) || file; if (same(path.join(top, path.normalize(plain)), file) && !path.relative(top, pageDir).startsWith('..')) return true; continue; }
    if (/[${]/.test(plain)) return true; // put together by the script: it may lead there
    if ([path.dirname(from), pageDir].some((d) => same(path.resolve(d, plain), file))) return true;
  }
  return false;
}

/** The folder a page is served from: the open folder, or the one nearest to the page in which its "/app.css" and the like exist. */
export function servedFrom(root: string, page: string, html: string): string {
  const ways = [...html.matchAll(/\b(?:src|href)\s*=\s*["']\/(?!\/)([^"'?#]+)/gi)].map((m) => m[1]).filter((w) => /\.\w{1,12}$/.test(w)); if (!ways.length) return root;
  const found = (dir: string): number => ways.filter((w) => fs.existsSync(path.join(dir, w))).length;
  let best = root; let most = found(root);
  for (let dir = path.dirname(page); !path.relative(root, dir).startsWith('..') && !same(dir, root) && path.dirname(dir) !== dir; dir = path.dirname(dir)) { const n = found(dir); if (n > most) { best = dir; most = n; } }
  return best;
}
