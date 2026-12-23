/**
 * A picture file of this PC as pixels. An ordinary PNG is read by Core; JPEG, WebP, BMP, TIFF, HEIC and unusual PNGs are opened by
 * Windows' own picture decoder (WIC), upright as every viewer shows them. The file itself is only read.
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createSanitizedChildEnvironment } from '../../security/childEnvironment';
import { decodePng, jpegProfile, MAX_PIXELS, type Pixels } from './png';

export const PICTURE_FILES = /\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|heif|avif)$/i;
const MAX_BYTES = 80 * 1024 * 1024;

/** Paths come in through the environment, never inside the script. */
const SCRIPT = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName PresentationCore,WindowsBase
$in=[IO.File]::OpenRead($env:PANDESH_PICTURE_IN); try {
$d=[Windows.Media.Imaging.BitmapDecoder]::Create($in,'PreservePixelFormat,IgnoreColorProfile','OnLoad'); $f=$d.Frames[0]
if ([double]$f.PixelWidth*$f.PixelHeight -gt ${MAX_PIXELS}) { throw 'too many pixels' }
$o=1; try { $q=$f.Metadata.GetQuery('System.Photo.Orientation'); if ($q) { $o=[int]$q } } catch {}
$s=[Windows.Media.Imaging.FormatConvertedBitmap]::new($f,[Windows.Media.PixelFormats]::Bgra32,$null,0)
$m=switch ($o) { 2 {@(-1,0)} 3 {@(1,180)} 4 {@(-1,180)} 5 {@(-1,270)} 6 {@(1,90)} 7 {@(-1,90)} 8 {@(1,270)} default {$null} }
if ($m) { $g=[Windows.Media.TransformGroup]::new(); $g.Children.Add([Windows.Media.ScaleTransform]::new($m[0],1)); $g.Children.Add([Windows.Media.RotateTransform]::new($m[1])); $s=[Windows.Media.Imaging.TransformedBitmap]::new($s,$g) }
$e=[Windows.Media.Imaging.PngBitmapEncoder]::new(); $e.Interlace='Off'; $e.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($s)); $out=[IO.File]::Create($env:PANDESH_PICTURE_OUT); try { $e.Save($out) } finally { $out.Close() } } finally { $in.Close() }`;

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
    const failed = await new Promise<string>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
        { timeout: 60_000, windowsHide: true, signal, env: { ...createSanitizedChildEnvironment(), PANDESH_PICTURE_IN: path.resolve(file), PANDESH_PICTURE_OUT: out } }, (err, _o, stderr) => resolve(err ? String(stderr || err.message) : ''));
    });
    const pixels = failed || !fs.existsSync(out) ? null : decodePng(fs.readFileSync(out));
    if (!pixels) return { ok: false, reason: /too many pixels/.test(failed) ? `${path.basename(file)} has more than ${MAX_PIXELS / 1e6} million pixels` : `Windows cannot open ${path.basename(file)} as a picture` };
    const profile = jpegProfile(bytes);
    return { ok: true, bytes, pixels: { ...pixels, colour: profile ? [profile] : [] } };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
