/**
 * Scans as text: PP-OCRv6 first (ppOcr.ts); then the OCR that is part of Windows 10 and 11: offline, in the languages of this Windows (German here,
 * where Tesseract only had English). A fixed script; the names of the picture files are its only input. Null where Windows has none or it did not work.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ppOcr, ppOcrHome, ppText } from './ppOcr';
import { ocrImageFile, pdfPageCount, resolveOcrTools, runLocalTool, type OcrTools } from './documentOcr';

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$as = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' })[0]
function Wait-Op($op, $type) { $t = $as.MakeGenericMethod($type).Invoke($null, @($op)); [void]$t.Wait(60000); $t.Result }
$langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$lang = $langs | Where-Object { $_.LanguageTag -like 'de*' } | Select-Object -First 1
$engine = if ($lang) { [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang) } else { [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) { 'none'; exit 0 }
'ready'
foreach ($f in (Get-Content -LiteralPath $env:PANDESH_OCR_LIST -Encoding UTF8)) {
  try {
    $file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f)) ([Windows.Storage.StorageFile])
    $stream = Wait-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $text = (Wait-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])).Lines | ForEach-Object { $_.Text }
    $stream.Dispose()
    'page ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($text -join "${'`'}n")))
  } catch { 'page ' }
}
`;
const ENCODED = Buffer.from(SCRIPT, 'utf16le').toString('base64');

/** The text of each picture, in order; null when Windows cannot do it here. */
export async function windowsOcr(images: readonly string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<string[] | null> {
  if (process.platform !== 'win32' || !images.length) return null;
  const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-ocr-')), 'list.txt');
  try {
    fs.writeFileSync(list, images.map((p) => path.resolve(p)).join('\r\n'), 'utf8');
    const r = await runLocalTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED], { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 + images.length * 15_000, env: { PANDESH_OCR_LIST: list } });
    const lines = r.stdout.split(/\r?\n/).filter(Boolean);
    if (r.code !== 0 || lines[0] !== 'ready') return null;
    const pages = lines.slice(1).map((l) => Buffer.from(l.replace(/^page ?/, ''), 'base64').toString('utf8').trim());
    return pages.length === images.length ? pages : null;
  } catch { return null; } finally { try { fs.rmSync(path.dirname(list), { recursive: true, force: true }); } catch { /* temp */ } }
}

/** Figures of a page that a second reading of it did not see the same way: "1,6 bar" had been read as "116" and, sharper, as "1" (31 December 2026). */
export function unsureFigures(first: string, second: string): string[] {
  const of = (t: string): string[] => [...(t.match(/\d(?:[\d.,:/-]*\d)?/g) ?? [])]; const other = of(second); const out: string[] = [];
  for (const n of of(first)) { const i = other.indexOf(n); if (i >= 0) other.splice(i, 1); else out.push(n); }
  return [...new Set(out)].slice(0, 12);
}
const withDoubt = (first: string, second: string | undefined): string => { const u = second === undefined ? [] : unsureFigures(first, second); return u.length ? `${first}\n[Two readings of this page differ in: ${u.join(', ')}. Say that these are not sure and look at the paper.]` : first; };

/**
 * A scan (PDF or picture) as text, page by page. PP-OCRv6 says itself what it is not sure of. Where it is not here: Windows, Tesseract where Windows
 * has nothing, and a page of a PDF is read twice, the second time sharper.
 */
export async function readScan(file: string, options: { maxPages?: number; signal?: AbortSignal; tools?: OcrTools } = {}): Promise<{ pages: string[]; more: number } | null> {
  const tools = options.tools ?? resolveOcrTools(); const maxPages = options.maxPages ?? 20;
  const read = async (images: string[]): Promise<string[] | null> => (await windowsOcr(images, { signal: options.signal })) ?? (tools.tesseract ? Promise.all(images.map((i) => ocrImageFile(i, tools, { signal: options.signal }).then((t) => t.trim(), () => ''))) : null);
  const best = async (images: string[]): Promise<string[] | null> => { const p = await ppOcr(images, { signal: options.signal }); return p?.every(Boolean) ? p.map((x) => ppText(x!)) : null; };
  if (!/\.pdf$/i.test(file)) { const pages = (await best([file])) ?? (options.signal?.aborted ? null : await read([file])); return pages ? { pages, more: 0 } : null; }
  if (!tools.pdftoppm) return null;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-scan-'));
  try {
    const total = (await pdfPageCount(file, tools, { signal: options.signal })) ?? maxPages;
    const render = async (name: string, dpi: string, raw = false): Promise<string[]> => { const r = await runLocalTool(tools.pdftoppm!, ['-r', dpi, ...(raw ? [] : ['-png']), '-f', '1', '-l', String(Math.min(total, maxPages)), file, path.join(work, name)], { signal: options.signal, timeoutMs: 120_000 }); return r.code === 0 ? fs.readdirSync(work).filter((n) => n.startsWith(`${name}-`) && n.endsWith(raw ? '.ppm' : '.png')).sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, ''))).map((n) => path.join(work, n)) : []; };
    // Raw pixels: as a PNG a noisy scan took 4.5 s a page to write, longer than reading it (31 December 2026).
    if (ppOcrHome()) { const raw = await render('raw', '200', true); const good = raw.length ? await best(raw) : null; if (good) return { pages: good, more: Math.max(0, total - raw.length) }; for (const f of raw) fs.rmSync(f, { force: true }); }
    if (options.signal?.aborted) return null;
    const images = await render('page', '200'); if (!images.length) return null;
    const pages = await read(images); if (!pages) return null;
    // The second reading only says what to doubt; without it the first stands.
    const again = pages.some((p) => /\d/.test(p)) && images.length <= 6 ? await render('sharp', '300').then((i) => (i.length === images.length ? windowsOcr(i, { signal: options.signal }) : null), () => null) : null;
    return { pages: pages.map((p, i) => withDoubt(p, again?.[i])), more: Math.max(0, total - images.length) };
  } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temp */ } }
}
