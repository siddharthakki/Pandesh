/**
 * One file into the Windows recycle bin, from where the person can put it back. Never a permanent delete: a drive without a recycle
 * bin, a bin that is switched off and a file larger than the bin takes are refused before anything happens, because Windows would
 * delete the file for good there without asking. Afterwards the bin itself is read: the file has to be in it.
 */
import { spawn } from 'node:child_process';

export type RecycleResult = { ok: true } | { ok: false; why: string; happened?: 'unknown' };

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Say($o) { [Console]::Out.Write(($o | ConvertTo-Json -Compress)); exit 0 }
$p = $env:PANDESH_RECYCLE_PATH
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

export function recycleFile(file: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<RecycleResult> {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, why: 'Pandesh uses the recycle bin of Windows, and this is not Windows' });
  return new Promise((resolve) => {
    let out = ''; let settled = false;
    const done = (r: RecycleResult) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP, PANDESH_RECYCLE_PATH: file } as NodeJS.ProcessEnv,
    });
    const timer = setTimeout(() => { child.kill(); done({ ok: false, why: 'Windows did not answer in time', happened: 'unknown' }); }, options.timeoutMs ?? 30_000);
    child.stdout?.on('data', (c) => { out += String(c); });
    child.on('error', (e) => done({ ok: false, why: e.message }));
    child.on('close', () => { try { done(JSON.parse(out.slice(out.indexOf('{'))) as RecycleResult); } catch { done({ ok: false, why: 'Windows could not move the file to the recycle bin (it may be open in a program)', happened: 'unknown' }); } });
  });
}
