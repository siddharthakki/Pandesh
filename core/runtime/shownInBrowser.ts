/**
 * A drawing (.svg) for which this person never chose an app. Windows then asks "Pick an app" and the drawing is not seen (matches of
 * 24 December 2026: the window stayed open behind the answer "opened on your screen"). Every browser shows drawings, so a small page that
 * leads to the drawing is opened instead, the same way as any page. No Windows setting is read into Pandesh or changed.
 */
import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

function appChosenFor(ext: string): boolean {
  const r = spawnSync('reg.exe', ['query', `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}\\UserChoice`, '/v', 'ProgId'], { windowsHide: true, encoding: 'utf8', timeout: 5_000 });
  return r.status === 0 && /ProgId/i.test(r.stdout ?? '');
}

/** What to hand to Windows for `file`: the file itself, or the page that leads to it. */
export function shownInBrowser(file: string, deps: { platform?: NodeJS.Platform; chosen?: (ext: string) => boolean; dir?: string } = {}): { open: string; browser: boolean } {
  if ((deps.platform ?? process.platform) !== 'win32' || path.extname(file).toLowerCase() !== '.svg') return { open: file, browser: false };
  try {
    if ((deps.chosen ?? appChosenFor)('.svg')) return { open: file, browser: false };
    const dir = deps.dir ?? path.join(os.tmpdir(), 'pandesh-open');
    fs.mkdirSync(dir, { recursive: true });
    // One page per drawing, written over the next time.
    const page = path.join(dir, `${crypto.createHash('sha256').update(path.resolve(file).toLowerCase()).digest('hex').slice(0, 16)}.html`);
    const to = pathToFileURL(file).href.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><title>${path.basename(file).replace(/[<&]/g, ' ')}</title>\n`, 'utf8');
    return { open: page, browser: true };
  } catch { return { open: file, browser: false }; }
}
