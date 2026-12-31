/**
 * The OCR that is part of Windows 10 and 11: offline, no download, in the languages of this Windows (German here, where Tesseract only had
 * English). A fixed script; the names of the picture files are its only input. Null where Windows has none or it did not work.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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

/** A scan (PDF or picture) as text, page by page: Windows first, Tesseract where Windows has nothing. */
export async function readScan(file: string, options: { maxPages?: number; signal?: AbortSignal; tools?: OcrTools } = {}): Promise<{ pages: string[]; more: number } | null> {
  const tools = options.tools ?? resolveOcrTools(); const maxPages = options.maxPages ?? 20;
  const read = async (images: string[]): Promise<string[] | null> => (await windowsOcr(images, { signal: options.signal })) ?? (tools.tesseract ? Promise.all(images.map((i) => ocrImageFile(i, tools, { signal: options.signal }).then((t) => t.trim(), () => ''))) : null);
  if (!/\.pdf$/i.test(file)) { const pages = await read([file]); return pages ? { pages, more: 0 } : null; }
  if (!tools.pdftoppm) return null;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-scan-'));
  try {
    const total = (await pdfPageCount(file, tools, { signal: options.signal })) ?? maxPages;
    const r = await runLocalTool(tools.pdftoppm, ['-r', '300', '-png', '-f', '1', '-l', String(Math.min(total, maxPages)), file, path.join(work, 'page')], { signal: options.signal, timeoutMs: 120_000 });
    const images = r.code === 0 ? fs.readdirSync(work).filter((n) => n.endsWith('.png')).sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, ''))).map((n) => path.join(work, n)) : [];
    if (!images.length) return null;
    const pages = await read(images); return pages ? { pages, more: Math.max(0, total - images.length) } : null;
  } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temp */ } }
}
