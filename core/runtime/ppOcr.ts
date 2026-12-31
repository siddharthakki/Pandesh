/**
 * PP-OCRv6 medium (PaddlePaddle, Apache-2.0): the first choice for every scan. Offline, on the processor, in its own Node process
 * (runtime/ocr-worker.mjs), so its memory is given back when the pages are read. Null where this build does not carry it.
 *
 * Owner, 31 December 2026: "yes, download PP-OCRv6 and build it in". On seven invented German pages (crooked, blurred, a receipt, turned) it read 102 of
 * 104 figures right and named the other two as unsure; the OCR of Windows read 61.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runLocalTool } from './documentOcr';

export interface PpPage { text: string; unsure: string[]; confidence: number }
interface Home { worker: string; models: string; ort: string; node: string }

/** Where this build keeps it: the install folder, or PANDESH_OCR_HOME with the same folders in it. */
export function ppOcrHome(env: NodeJS.ProcessEnv = process.env, coreDir = __dirname): Home | null {
  for (const root of [env.PANDESH_OCR_HOME, env.KARKEDIKHA_DESKTOP_PRODUCT_ROOT, path.resolve(coreDir, '..')]) {
    if (!root?.trim()) continue;
    const h = { worker: path.join(root, 'runtime', 'ocr-worker.mjs'), models: path.join(root, 'models', 'pp-ocrv6-medium'), ort: path.join(root, 'runtime', 'ocr-node_modules'), node: path.join(root, 'runtime', 'node.exe') };
    if ([h.worker, path.join(h.models, 'det.onnx'), path.join(h.models, 'rec.onnx'), path.join(h.models, 'rec.yml'), path.join(h.ort, 'onnxruntime-node')].every((p) => fs.existsSync(p))) return { ...h, node: fs.existsSync(h.node) ? h.node : process.execPath };
  }
  return null;
}

/** A picture the worker reads as it is: a PNG with 8 bit, not interlaced, or Poppler's raw pixels. */
export function plainPng(file: string): boolean {
  if (/\.ppm$/i.test(file)) return true; let fd: number | null = null;
  try { fd = fs.openSync(file, 'r'); const b = Buffer.alloc(29); return fs.readSync(fd, b, 0, 29, 0) === 29 && b.toString('latin1', 1, 4) === 'PNG' && b[24] === 8 && b[28] === 0; } catch { return false; } finally { if (fd !== null) fs.closeSync(fd); }
}

// Photos and other pictures as PNG, upright as the camera held them. A fixed script; the file names are its only input.
const TO_PNG = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$all = @(Get-Content -LiteralPath $env:PANDESH_OCR_LIST -Encoding UTF8)
for ($i = 0; $i -lt $all.Count; $i += 2) {
  try {
    $img = [System.Drawing.Image]::FromFile($all[$i])
    if ($img.PropertyIdList -contains 274) { switch ($img.GetPropertyItem(274).Value[0]) { 3 { $img.RotateFlip('Rotate180FlipNone') } 6 { $img.RotateFlip('Rotate90FlipNone') } 8 { $img.RotateFlip('Rotate270FlipNone') } } }
    $f = [Math]::Min(1.0, 3500 / [Math]::Max($img.Width, $img.Height)); $w = [int]($img.Width * $f); $h = [int]($img.Height * $f)
    $new = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($new); $g.Clear([System.Drawing.Color]::White); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($img, 0, 0, $w, $h); $g.Dispose()
    $new.Save($all[$i + 1], [System.Drawing.Imaging.ImageFormat]::Png); $new.Dispose(); $img.Dispose()
  } catch { }
}
`, 'utf16le').toString('base64');

/** Each picture as text in reading order, with the figures it is not sure of; null for one it could not read, null for all where it is not here. */
export async function ppOcr(images: readonly string[], options: { signal?: AbortSignal; timeoutMs?: number; home?: Home | null } = {}): Promise<Array<PpPage | null> | null> {
  const home = options.home === undefined ? ppOcrHome() : options.home; if (!home || !images.length) return null;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-pp-')); const list = path.join(work, 'list.txt');
  try {
    const files = images.map((p, i) => { const full = path.resolve(p); return plainPng(full) ? { from: full, png: full } : { from: full, png: path.join(work, `${i}.png`) }; });
    const other = files.filter((f) => f.png !== f.from);
    if (other.length) {
      if (process.platform !== 'win32') return null;
      fs.writeFileSync(list, other.flatMap((f) => [f.from, f.png]).join('\r\n'), 'utf8');
      await runLocalTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', TO_PNG], { signal: options.signal, timeoutMs: 30_000 + other.length * 5_000, env: { PANDESH_OCR_LIST: list } });
    }
    fs.writeFileSync(list, files.map((f) => f.png).join('\n'), 'utf8');
    const r = await runLocalTool(home.node, [home.worker, list], { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 + images.length * 20_000, env: { PANDESH_OCR_MODELS: home.models, PANDESH_OCR_ORT: home.ort, NODE_PATH: home.ort } });
    const lines = r.stdout.split(/\r?\n/).filter((l) => l === 'ready' || l.startsWith('page '));
    if (r.code !== 0 || lines[0] !== 'ready' || lines.length !== images.length + 1) return null;
    return lines.slice(1).map((l) => { try { return l.length > 5 ? JSON.parse(Buffer.from(l.slice(5), 'base64').toString('utf8')) as PpPage : null; } catch { return null; } });
  } catch { return null; } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temp */ } }
}

/** The page with what is not sure on it said below, for whoever answers from it. */
export const ppText = (p: PpPage): string => (p.unsure.length ? `${p.text}\n[Not surely read on this page: ${p.unsure.slice(0, 12).join(', ')}. Say that these are not sure and look at the paper.]` : p.text);
