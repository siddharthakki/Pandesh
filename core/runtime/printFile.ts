/**
 * Prints a picture, a PDF or a text file through the Windows spooler. Until 2 January 2027 Pandesh could only print a test page: asked to print the
 * picture it had just drawn, the model drew it again. The scripts are fixed; names and paths travel in environment variables, never in the script.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { InstalledPrinter } from './windowsPrinting';

export type PrintKind = 'picture' | 'pdf' | 'text';
export const MAX_COPIES = 20;

export function printKindOf(file: string): PrintKind | null {
  const ext = path.extname(file).toLowerCase();
  return /^\.(?:png|jpe?g|bmp|gif|tiff?)$/.test(ext) ? 'picture' : ext === '.pdf' ? 'pdf' : /^\.(?:txt|md|log|csv)$/.test(ext) ? 'text' : null;
}

/** Printers that print nothing on paper: a file, a fax, a notebook. */
const NO_PAPER = /\b(?:pdf|xps|onenote|fax|send to|document writer)\b/i;
export const printsOnPaper = (p: Pick<InstalledPrinter, 'name'>): boolean => !NO_PAPER.test(p.name);

/** One device can stand there twice, with two drivers ("X series" and "X series Printer"). */
const deviceOf = (name: string): string => name.toLowerCase().replace(/\((?:copy|kopie)[^)]*\)|\b(?:printer|drucker|series|ipp|class driver)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Nobody named a printer: the one Windows uses, when it prints on paper, else the only one that does. Windows makes the printer used last the
 * usual one, so after a "Print to PDF" the usual one is no printer at all.
 */
export function usualPrinter(printers: readonly InstalledPrinter[]): InstalledPrinter | null {
  const paper = printers.filter(printsOnPaper);
  return paper.find((p) => p.isDefault) ?? (new Set(paper.map((p) => deviceOf(p.name))).size === 1 ? [...paper].sort((a, b) => a.name.length - b.name.length)[0] : null);
}

export interface Printable { path: string; name: string; at: string }
/** "Print it": what was made or sent last in this conversation and can be printed. A part of a name picks another one. */
export function newestPrintable(found: readonly Printable[], name?: string): Printable | null {
  const want = name?.trim().toLowerCase().replace(/^.*[\\/]/, '');
  return [...found].sort((a, b) => (a.at < b.at ? 1 : -1)).find((f) => printKindOf(f.path) && fs.existsSync(f.path) && (!want || f.name.toLowerCase().includes(want) || path.basename(f.path).toLowerCase().includes(want))) ?? null;
}

const FIND_PRINTER = `$ErrorActionPreference='Stop'; $n=$env:PANDESH_PRINTER; $f=$env:PANDESH_FILE; $p=Get-CimInstance Win32_Printer -Filter ("Name='" + $n.Replace("'","''") + "'"); if(-not $p){ Write-Output 'NOT_FOUND'; exit 3 };`;

/** As large as the paper allows, in the middle, turned to the side that fits; a photo is turned the way it was taken. */
const PAGES_SCRIPT = `${FIND_PRINTER}
Add-Type -AssemblyName System.Drawing
$script:pdf=$null; $script:i=0; $script:count=1
if($env:PANDESH_KIND -eq 'pdf'){
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]; $null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]; $null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  $m=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
  $script:op=$m | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1; $script:act=$m | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
  function Wait-Result($o,$t){ $k=$script:op.MakeGenericMethod($t).Invoke($null,@($o)); $k.Wait(); $k.Result }
  $sf=Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f)) ([Windows.Storage.StorageFile])
  $script:pdf=Wait-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($sf)) ([Windows.Data.Pdf.PdfDocument]); $script:count=[int]$script:pdf.PageCount
}
function Get-Page($k){
  if($script:pdf){
    $pg=$script:pdf.GetPage($k); $o=New-Object Windows.Data.Pdf.PdfPageRenderOptions; $o.DestinationWidth=[uint32][math]::Min(4000,[math]::Round($pg.Size.Width/96*300))
    $s=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream; $script:act.Invoke($null,@($pg.RenderToStreamAsync($s,$o))).Wait(); $s.Seek(0); $b=[System.Drawing.Image]::FromStream([System.IO.WindowsRuntimeStreamExtensions]::AsStream($s)); $pg.Dispose(); return $b
  }
  $b=[System.Drawing.Image]::FromFile($f)
  if($b.PropertyIdList -contains 274){ switch([int]$b.GetPropertyItem(274).Value[0]){ 3{$b.RotateFlip('Rotate180FlipNone')} 6{$b.RotateFlip('Rotate90FlipNone')} 8{$b.RotateFlip('Rotate270FlipNone')} } }
  return $b
}
$d=New-Object System.Drawing.Printing.PrintDocument; $d.PrinterSettings.PrinterName=$n; if(-not $d.PrinterSettings.IsValid){ Write-Output 'NOT_FOUND'; exit 3 }
$d.PrintController=New-Object System.Drawing.Printing.StandardPrintController; $d.DocumentName=[IO.Path]::GetFileName($f); $d.PrinterSettings.Copies=[int16]$env:PANDESH_COPIES; $d.OriginAtMargins=$false
if($env:PANDESH_PRINT_TO){ $d.PrinterSettings.PrintToFile=$true; $d.PrinterSettings.PrintFileName=$env:PANDESH_PRINT_TO }
$script:now=Get-Page 0
$d.add_QueryPageSettings({ param($x,$e) $e.PageSettings.Landscape=($script:now.Width -gt $script:now.Height) })
$d.add_PrintPage({ param($x,$e)
  $v=$e.Graphics.VisibleClipBounds; $r=[math]::Min($v.Width/$script:now.Width,$v.Height/$script:now.Height); $w=$script:now.Width*$r; $h=$script:now.Height*$r
  $e.Graphics.InterpolationMode='HighQualityBicubic'; $e.Graphics.DrawImage($script:now,[single]($v.X+($v.Width-$w)/2),[single]($v.Y+($v.Height-$h)/2),[single]$w,[single]$h)
  $script:now.Dispose(); $script:i++; $e.HasMorePages=($script:i -lt $script:count); if($e.HasMorePages){ $script:now=Get-Page $script:i }
})
$d.Print(); Write-Output ('SUBMITTED ' + $script:i)`;

const TEXT_SCRIPT = `${FIND_PRINTER} for($k=0;$k -lt [int]$env:PANDESH_COPIES;$k++){ Get-Content -LiteralPath $f -Encoding UTF8 | Out-Printer -Name $n }; Write-Output 'SUBMITTED'`;

export interface PrintJob { script: string; env: Record<string, string>; timeoutMs: number; what: string }
/** `toFile` is for the tests: the page goes into a file instead of onto paper. */
export function printJobFor(file: string, kind: PrintKind, copies: number, toFile?: string): PrintJob {
  return {
    script: kind === 'text' ? TEXT_SCRIPT : PAGES_SCRIPT, timeoutMs: kind === 'pdf' ? 180_000 : 60_000, what: path.basename(file),
    env: { PANDESH_FILE: file, PANDESH_KIND: kind, PANDESH_COPIES: String(Math.min(MAX_COPIES, Math.max(1, Math.round(copies) || 1))), ...(toFile ? { PANDESH_PRINT_TO: toFile } : {}) },
  };
}
