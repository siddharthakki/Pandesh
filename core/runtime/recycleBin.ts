/**
 * One file into the Windows recycle bin, from where the person can put it back. Never a permanent delete: a drive without a recycle
 * bin, a bin that is switched off and a file larger than the bin takes are refused before anything happens, because Windows would
 * delete the file for good there without asking. Afterwards the bin itself is read: the file has to be in it.
 */
import { runLocalTool } from './documentOcr';

export type RecycleResult = { ok: true } | { ok: false; why: string; happened?: 'unknown' };

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Say($o) { [Console]::Out.Write(($o | ConvertTo-Json -Compress)); exit 0 }
$item = Get-Item -LiteralPath $p -Force
if ($item.PSIsContainer) { Say @{ ok = $false; why = 'it is a folder' } }
$root = [IO.Path]::GetPathRoot($p)
if ($root -notmatch '^[A-Za-z]:\\$' -or ([IO.DriveInfo]$root).DriveType -ne 'Fixed') { Say @{ ok = $false; why = 'this drive has no recycle bin, so the file would be gone for good' } }
$policy = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer','HKLM:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' -Name NoRecycleFiles -ErrorAction SilentlyContinue
if ($policy | Where-Object { $_.NoRecycleFiles -eq 1 }) { Say @{ ok = $false; why = 'the recycle bin is switched off on this PC, so the file would be gone for good' } }
$volume = ((& mountvol.exe $root /L) -join '') -replace '^.*Volume(\{[0-9a-fA-F-]+\}).*$', '$1'
$bin = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$volume" -ErrorAction SilentlyContinue
if ($bin -and $bin.NukeOnDelete -eq 1) { Say @{ ok = $false; why = 'the recycle bin is switched off for this drive, so the file would be gone for good' } }
if ($bin -and $bin.MaxCapacity -and $item.Length -gt ([int64]$bin.MaxCapacity * 1MB)) { Say @{ ok = $false; why = 'the file is larger than the recycle bin takes, so it would be gone for good' } }
$since = [DateTime]::UtcNow.AddSeconds(-5)
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
if (Test-Path -LiteralPath $p) { Say @{ ok = $false; why = 'the file is still there' } }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach ($i in Get-ChildItem -LiteralPath (Join-Path $root ('$Recycle.Bin\' + $sid)) -Force -Filter '$I*' | Where-Object { $_.LastWriteTimeUtc -ge $since -or $_.CreationTimeUtc -ge $since }) {
  $b = [IO.File]::ReadAllBytes($i.FullName)
  $at = if ([BitConverter]::ToInt64($b, 0) -eq 2) { 28 } else { 24 }
  if ([Text.Encoding]::Unicode.GetString($b, $at, $b.Length - $at).Split([char]0)[0] -eq $p) { Say @{ ok = $true } }
}
Say @{ ok = $false; why = 'the file is gone from its folder, but it was not found in the recycle bin'; happened = 'unknown' }
`;

export async function recycleFile(file: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<RecycleResult> {
  if (process.platform !== 'win32') return { ok: false, why: 'Pandesh uses the recycle bin of Windows, and this is not Windows' };
  // The path travels as data inside the script, never as text that PowerShell reads.
  const script = `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(file, 'utf8').toString('base64')}'))\n${SCRIPT}`;
  try {
    const r = await runLocalTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeoutMs: options.timeoutMs ?? 30_000, signal: options.signal });
    return JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) as RecycleResult;
  } catch { return { ok: false, why: 'Windows did not say that the file is in the recycle bin (it may be open in a program)', happened: 'unknown' }; }
}
