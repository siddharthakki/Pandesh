/**
 * A picture file of this PC as pixels. An ordinary PNG is read by Core; JPEG, WebP, BMP, TIFF, HEIC and unusual PNGs are opened by
 * Windows' own picture decoder (WIC), upright as every viewer shows them. The file itself is only read.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runPowerShellScript } from '../windowsShellExec';
import { decodePng, jpegProfile, MAX_PIXELS, type Pixels } from './png';

export const PICTURE_FILES = /\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|heif|avif)$/i;
const MAX_BYTES = 80 * 1024 * 1024;
/** Windows' picture decoder starts slowly on a busy PC (over a minute on GitHub's machines, 2026-12-23). */
const OPEN_MS = 150_000;

/** A path as data inside the script: nothing in a file name can become a command. */
const quoted = (p: string): string => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(p, 'utf16le').toString('base64')}'))`;
const script = (from: string, to: string): string => `$ErrorActionPreference='Stop'; Add-Type -AssemblyName PresentationCore,WindowsBase
$in=[IO.File]::OpenRead(${quoted(from)}); try {
$d=[Windows.Media.Imaging.BitmapDecoder]::Create($in,'PreservePixelFormat,IgnoreColorProfile','OnLoad'); $f=$d.Frames[0]
if ([double]$f.PixelWidth*$f.PixelHeight -gt ${MAX_PIXELS}) { throw 'too many pixels' }
$o=1; try { $q=$f.Metadata.GetQuery('System.Photo.Orientation'); if ($q) { $o=[int]$q } } catch {}
$s=[Windows.Media.Imaging.FormatConvertedBitmap]::new($f,[Windows.Media.PixelFormats]::Bgra32,$null,0)
$m=switch ($o) { 2 {@(-1,0)} 3 {@(1,180)} 4 {@(-1,180)} 5 {@(-1,270)} 6 {@(1,90)} 7 {@(-1,90)} 8 {@(1,270)} default {$null} }
if ($m) { $g=[Windows.Media.TransformGroup]::new(); $g.Children.Add([Windows.Media.ScaleTransform]::new($m[0],1)); $g.Children.Add([Windows.Media.RotateTransform]::new($m[1])); $s=[Windows.Media.Imaging.TransformedBitmap]::new($s,$g) }
$e=[Windows.Media.Imaging.PngBitmapEncoder]::new(); $e.Interlace='Off'; $e.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($s)); $out=[IO.File]::Create(${quoted(to)}); try { $e.Save($out) } finally { $out.Close() } } finally { $in.Close() }`;

export type LoadedPicture = { ok: true; pixels: Pixels; bytes: Buffer } | { ok: false; reason: string };

export async function loadPicture(file: string, signal?: AbortSignal): Promise<LoadedPicture> {
  let bytes: Buffer;
  try {
    if (fs.statSync(file).size > MAX_BYTES) return { ok: false, reason: `${path.basename(file)} is larger than ${MAX_BYTES / 1024 / 1024} MB` };
    bytes = fs.readFileSync(file);
  } catch { return { ok: false, reason: `${path.basename(file)} could not be read` }; }
  const own = decodePng(bytes);
  if (own) return { ok: true, pixels: own, bytes };
  if (process.platform !== 'win32') return { ok: false, reason: `${path.basename(file)} is not a picture Pandesh can open here` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-picture-')); const out = path.join(dir, 'open.png');
  try {
    // The governed runner: Stop-all refuses it and ends one that is running.
    const opened = await runPowerShellScript(script(path.resolve(file), out), { timeoutMs: OPEN_MS, signal });
    const failed = opened.succeeded ? '' : opened.output || 'not opened';
    const pixels = failed || !fs.existsSync(out) ? null : decodePng(fs.readFileSync(out));
    if (!pixels) return { ok: false, reason: /too many pixels/.test(failed) ? `${path.basename(file)} has more than ${MAX_PIXELS / 1e6} million pixels` : /timed out after/.test(failed) ? `Windows did not open ${path.basename(file)} in time; the PC may be busy, so try again` : `Windows cannot open ${path.basename(file)} as a picture` };
    const profile = jpegProfile(bytes);
    return { ok: true, bytes, pixels: { ...pixels, colour: profile ? [profile] : [] } };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
