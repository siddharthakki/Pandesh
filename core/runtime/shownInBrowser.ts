/**
 * A drawing (.svg) for which this person never chose an app. Windows then asks "Pick an app" and the drawing is not seen (matches of
 * 24 December 2026: the window stayed open behind the answer "opened on your screen"). Every browser shows drawings, so a small page that
 * leads to the drawing is opened instead, the same way as any page. No Windows setting is read into Pandesh or changed.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runPowerShellScript } from './windowsShellExec';

/** Only read, through the one runner for such looks. When it cannot be told, Windows opens the file as it did before. */
async function appChosenFor(): Promise<boolean> {
  const r = await runPowerShellScript("if (Test-Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.svg\\UserChoice') { 'chosen' } else { 'none' }", { timeoutMs: 10_000 });
  return !(r.succeeded && /\bnone\b/.test(r.output));
}

/** What to hand to Windows for `file`: the file itself, or the page that leads to it. */
export async function shownInBrowser(file: string, deps: { platform?: NodeJS.Platform; chosen?: () => boolean | Promise<boolean>; dir?: string } = {}): Promise<{ open: string; browser: boolean }> {
  if ((deps.platform ?? process.platform) !== 'win32' || path.extname(file).toLowerCase() !== '.svg') return { open: file, browser: false };
  try {
    if (await (deps.chosen ?? appChosenFor)()) return { open: file, browser: false };
    const dir = deps.dir ?? path.join(os.tmpdir(), 'pandesh-open');
    fs.mkdirSync(dir, { recursive: true });
    // One page per drawing, written over the next time.
    const page = path.join(dir, `${crypto.createHash('sha256').update(path.resolve(file).toLowerCase()).digest('hex').slice(0, 16)}.html`);
    const to = pathToFileURL(file).href.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><title>${path.basename(file).replace(/[<&]/g, ' ')}</title>\n`, 'utf8');
    return { open: page, browser: true };
  } catch { return { open: file, browser: false }; }
}
