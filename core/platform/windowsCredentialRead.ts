/**
 * Core-side, read-only access to one Windows Credential Manager generic credential.
 *
 * Mirrors the read path of the host's credentialVault (apps/desktop/src/host/credentialVault.ts): a short Windows
 * PowerShell child calls advapi32 CredReadW through P/Invoke. The target name travels on stdin (base64 JSON), the secret
 * comes back on stdout only, never on a command line, and nothing is logged. Core never writes credentials.
 */
import { execFile } from 'node:child_process';

/** Stable namespace; tests override it so they never touch a real `pandesh/` credential. Same rule as the host vault. */
export function credentialNamespace(): string {
  const ns = process.env.PANDESH_CREDENTIAL_NAMESPACE?.trim();
  return ns && /^[a-z0-9][a-z0-9-]{1,30}$/.test(ns) ? ns : 'pandesh';
}

const READ_CS = `
using System; using System.Runtime.InteropServices;
public static class PandeshCredRead {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL { public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
    public uint Persist; public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, uint type, uint flags, out IntPtr c);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static byte[] Read(string target) {
    IntPtr p; if (!CredReadW(target, 1, 0, out p)) { int e = Marshal.GetLastWin32Error(); if (e == 1168) return null; throw new Exception("CredRead failed: " + e); }
    try { var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); var b = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return b; } finally { CredFree(p); }
  }
}`;

const READ_PS = [
  "$ErrorActionPreference = 'Stop'",
  `Add-Type -TypeDefinition @'\n${READ_CS}\n'@`,
  '$req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json',
  '$out = @{ ok = $true; found = $false }',
  'try {',
  '  $b = [PandeshCredRead]::Read($req.target)',
  '  if ($b -ne $null) { $out.found = $true; $out.secret = [Convert]::ToBase64String($b) }',
  '} catch { $out = @{ ok = $false; error = $_.Exception.Message } }',
  '[Console]::Out.Write(($out | ConvertTo-Json -Compress -Depth 3))',
].join('\n');

/**
 * Credentials saved through the Windows Credential Manager UI or cmdkey are UTF-16LE; Pandesh's own vault writes UTF-8.
 * Plain ASCII in UTF-16LE has a zero as its second byte, which tells them apart.
 */
export function decodeCredentialBlob(blob: Buffer): string {
  const utf16 = blob.length >= 2 && blob.length % 2 === 0 && blob[1] === 0;
  return (utf16 ? blob.toString('utf16le') : blob.toString('utf8')).replace(/\0+/g, '');
}

interface ReadReply { ok: boolean; found?: boolean; secret?: string; error?: string }

/**
 * Reads the generic credential `target` (type 1). Returns null when it does not exist, or off Windows. Throws a short,
 * secret-free error when Credential Manager itself cannot be reached.
 */
export function readWindowsCredential(target: string): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(READ_PS, 'utf16le').toString('base64');
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) { reject(new Error(`Windows Credential Manager call failed: ${err.message.split('\n')[0].slice(0, 160)}`)); return; }
      try {
        const reply = JSON.parse(String(stdout).trim()) as ReadReply;
        if (!reply.ok) { reject(new Error(`Windows Credential Manager: ${String(reply.error ?? 'unknown error').slice(0, 160)}`)); return; }
        if (!reply.found || !reply.secret) { resolve(null); return; }
        const value = decodeCredentialBlob(Buffer.from(reply.secret, 'base64')).trim();
        resolve(value || null);
      } catch {
        reject(new Error('Windows Credential Manager returned an unreadable reply'));
      }
    });
    child.stdin?.end(Buffer.from(JSON.stringify({ target }), 'utf8').toString('base64'));
  });
}
