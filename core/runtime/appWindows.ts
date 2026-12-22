/**
 * Which visible windows belong to which program right now, and which one is in front: the evidence that an app was opened.
 * Handles and program names only; window titles are never read. A Store app's window belongs to the shared
 * ApplicationFrameHost, so its own program is taken from the app window inside it.
 */
import { execFile } from 'node:child_process';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import type { CallVerification } from './turnOutcome';

/** A visible top-level window: the program that owns it (for a Store app its own program, not the shared host). */
export interface AppWindow { hwnd: number; exe: string }
export interface AppWindows { windows: AppWindow[]; front: number }

/** After opening an app: a window of its program is there that was not there before, or one came to the front. No such window is "not checked", since a slow app may still be starting. */
export function verifyAppWindow(programs: readonly string[], before: AppWindows | null, after: AppWindows | null, asked: boolean): CallVerification | undefined {
  if (!before || !after) return undefined;
  const mine = new Set(programs.map((p) => p.toLowerCase().replace(/\.exe$/, '')));
  const own = after.windows.filter((w) => mine.has(w.exe.toLowerCase().replace(/\.exe$/, '')));
  const known = new Set(before.windows.map((w) => w.hwnd));
  const fresh = own.some((w) => !known.has(w.hwnd));
  const toFront = after.front !== before.front && own.some((w) => w.hwnd === after.front);
  if (!fresh && !toFront) return undefined;
  return { ok: true, ...(asked ? { coversObjective: true } : {}), checks: [{ name: fresh ? 'new_window_of_the_app' : 'window_came_to_front', ok: true }] };
}

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PandeshWindows {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  static string Name(uint pid) { try { return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { return ""; } }
  static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
  public static string Read() {
    var rows = new List<string>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
      var c = Class(h); if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return true;
      uint pid; GetWindowThreadProcessId(h, out pid); var name = Name(pid);
      if (name == "ApplicationFrameHost") EnumChildWindows(h, (k, q) => { uint kp; GetWindowThreadProcessId(k, out kp); if (kp != pid) { name = Name(kp); return false; } return true; }, IntPtr.Zero);
      rows.Add(h.ToInt64() + "|" + name); return true; }, IntPtr.Zero);
    return GetForegroundWindow().ToInt64() + "\n" + string.Join("\n", rows);
  }
}
"@
$mine = @(__PROGRAMS__); $known = @(__KNOWN__); $front = '__FRONT__'; $until = [DateTime]::UtcNow.AddMilliseconds(__WAIT__)
do {
  $text = [PandeshWindows]::Read(); $lines = $text.Split([char]10); $found = $false
  foreach ($l in $lines | Select-Object -Skip 1) { $h, $n = $l.Split('|'); if ($mine -contains $n -and ($known -notcontains $h -or ($h -eq $lines[0] -and $h -ne $front))) { $found = $true } }
  if ($found -or [DateTime]::UtcNow -ge $until) { break }
  Start-Sleep -Milliseconds 300
} while ($true)
$text
`;

const programName = (p: string) => p.replace(/\.exe$/i, '').trim();

/**
 * The windows now, or (with `since`) as soon as one of these programs has a new window or one in front, at the latest after
 * `waitMs`. Null when Windows did not answer: then nothing is claimed.
 */
export function readAppWindows(wait?: { programs: readonly string[]; since: AppWindows; waitMs?: number }): Promise<AppWindows | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const names = (wait?.programs ?? []).map(programName).filter((n) => /^[\w .+-]{1,64}$/.test(n));
  const script = SCRIPT.replace('__PROGRAMS__', names.map((n) => `'${n}'`).join(',')).replace('__KNOWN__', (wait?.since.windows ?? []).map((w) => `'${Math.trunc(w.hwnd)}'`).join(','))
    .replace('__FRONT__', String(Math.trunc(wait?.since.front ?? 0))).replace('__WAIT__', String(wait ? Math.min(wait.waitMs ?? 5_000, 10_000) : 0));
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 20_000, env: createSanitizedChildEnvironment() }, (err, stdout) => {
      const [front, ...rows] = String(stdout ?? '').trim().split(/\r?\n/);
      if (err || !/^\d+$/.test(front ?? '')) { resolve(null); return; }
      resolve({ front: Number(front), windows: rows.map((r) => r.split('|')).filter((r) => r.length === 2).map(([h, exe]) => ({ hwnd: Number(h), exe })) });
    });
  });
}
