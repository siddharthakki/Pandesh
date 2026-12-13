/**
 * Test-run launch ledger (2026-12-13 desktop operator brief): what a run started, so the scratch launcher's stop can end
 * exactly that and nothing that existed before. Active only when PANDESH_APP_LAUNCH_LEDGER is set (D:\PandeshP0Dev\safe-launch.mjs
 * sets it for scratch instances; production never does), so production launches pay nothing.
 *
 * Two kinds of entry, both checked again by the stop before anything is ended:
 *  - app: a process that started with this launch (pid, program, start time). A process that was already running is
 *    never recorded: it may hold the user's windows (Windows 11 Notepad, Explorer).
 *  - window: a top-level window that appeared with this launch inside a process that was already running (File Explorer
 *    opens folder windows in a running explorer.exe). The stop closes that window (WM_CLOSE) only while it still has the
 *    same handle, process and title; the process and its other windows are left alone.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';

/** Shell hosts whose process may later hold the user's own windows. */
export const SHARED_HOSTS = /^(?:explorer|applicationframehost)(?:.exe)?$/i;

export interface ProcRow { pid: number; startedMs: number }
export interface WindowRowL { pid: number; hwnd: number; title: string }

const PS_LIST = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace PandeshLedger -Name W -MemberDefinition @"
public delegate bool EnumProc(System.IntPtr h, System.IntPtr p);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, System.IntPtr p);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
"@
$names = @(__NAMES__)
$procs = @(Get-Process -Name $names -ErrorAction SilentlyContinue)
$pids = @{}; foreach ($p in $procs) { $pids[[uint32]$p.Id] = $true }
$wins = New-Object System.Collections.ArrayList
$cb = [PandeshLedger.W+EnumProc]{ param($h, $x)
  $wp = [uint32]0; [void][PandeshLedger.W]::GetWindowThreadProcessId($h, [ref]$wp)
  if ($pids.ContainsKey($wp) -and [PandeshLedger.W]::IsWindowVisible($h)) {
    $sb = New-Object System.Text.StringBuilder 512; [void][PandeshLedger.W]::GetWindowText($h, $sb, 512)
    if ($sb.Length -gt 0) { [void]$wins.Add(@{ pid = [int]$wp; hwnd = [int64]$h; title = $sb.ToString() }) }
  }
  return $true }
[void][PandeshLedger.W]::EnumWindows($cb, [IntPtr]::Zero)
@{ procs = @($procs | ForEach-Object { @{ pid = $_.Id; startedMs = [int64]([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds() } }); windows = @($wins) } | ConvertTo-Json -Depth 4 -Compress
`;

/** Processes and visible titled windows of the given programs (image names without .exe). Windows only; empty elsewhere. */
export function snapshotPrograms(names: string[]): { procs: ProcRow[]; windows: WindowRowL[] } {
  const list = names.map((n) => n.replace(/\.exe$/i, '').trim()).filter((n) => /^[\w .-]{1,64}$/.test(n));
  if (process.platform !== 'win32' || list.length === 0) return { procs: [], windows: [] };
  // -EncodedCommand: the script's quotes reach PowerShell unchanged (a plain -Command argument mangled them and listed nothing).
  const script = PS_LIST.replace('__NAMES__', list.map((n) => `'${n}'`).join(','));
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8', timeout: 20_000 });
  try {
    const j = JSON.parse(String(r.stdout ?? '').trim() || '{}') as { procs?: unknown; windows?: unknown };
    const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : v && typeof v === 'object' ? [v as T] : []);
    return { procs: arr<ProcRow>(j.procs).map((p) => ({ pid: Number(p.pid), startedMs: Number(p.startedMs) })), windows: arr<WindowRowL>(j.windows).map((w) => ({ pid: Number(w.pid), hwnd: Number(w.hwnd), title: String(w.title ?? '') })) };
  } catch { return { procs: [], windows: [] }; }
}

/**
 * The entries a launch owns, from a snapshot before and after it: new processes (started at or after the launch), and new
 * windows of processes that already existed. Pure; exported for tests.
 */
export function ownedSince(before: { procs: ProcRow[]; windows: WindowRowL[] }, after: { procs: ProcRow[]; windows: WindowRowL[] }, launchStartedMs: number, hostOf: (pid: number) => boolean = () => false): { apps: ProcRow[]; windows: WindowRowL[] } {
  const oldPids = new Set(before.procs.map((p) => p.pid));
  const oldWindows = new Set(before.windows.map((w) => w.hwnd));
  const fresh = after.procs.filter((p) => !oldPids.has(p.pid) && p.startedMs >= launchStartedMs - 1500);
  // A new process of a shared shell host (File Explorer, ApplicationFrameHost) can take the user's windows later (Explorer puts
  // folder windows opened afterwards into the same process): only its windows are owned, never the process.
  const shared = new Set(fresh.filter((p) => hostOf(p.pid)).map((p) => p.pid));
  const apps = fresh.filter((p) => !shared.has(p.pid));
  const appPids = new Set(apps.map((p) => p.pid));
  const windows = after.windows.filter((w) => !oldWindows.has(w.hwnd) && (oldPids.has(w.pid) || shared.has(w.pid)) && !appPids.has(w.pid));
  return { apps, windows };
}

export function ledgerPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const p = env.PANDESH_APP_LAUNCH_LEDGER?.trim();
  return p ? p : null;
}

/** Appends ledger entries; returns how many were written. */
export function writeLedger(entries: Array<Record<string, unknown>>, ledger = ledgerPath()): number {
  if (!ledger || entries.length === 0) return 0;
  try { fs.appendFileSync(ledger, entries.map((e) => `${JSON.stringify({ ...e, recordedAt: new Date().toISOString() })}\n`).join('')); return entries.length; } catch { return 0; }
}

/**
 * Around one launch: snapshot, launch, wait for the program to settle, snapshot again, record what the launch owns. Only when
 * the ledger is set; otherwise just runs the launch. Exported for tests (snapshot injectable).
 */
export async function withLaunchLedger<T>(programs: string[], launch: () => Promise<T> | T, opts: { settleMs?: number; snapshot?: typeof snapshotPrograms; ledger?: string | null; source?: string } = {}): Promise<{ result: T; recorded: number }> {
  const ledger = opts.ledger === undefined ? ledgerPath() : opts.ledger;
  if (!ledger) return { result: await launch(), recorded: 0 };
  const snap = opts.snapshot ?? snapshotPrograms;
  const before = snap(programs);
  const startedMs = Date.now();
  const result = await launch();
  await new Promise((r) => setTimeout(r, opts.settleMs ?? 2500));
  const sharedHost = programs.some((p) => SHARED_HOSTS.test(p));
  const owned = ownedSince(before, snap(programs), startedMs, () => sharedHost);
  const recorded = writeLedger([
    ...owned.apps.map((p) => ({ kind: 'app', pid: p.pid, exe: programs[0], startedMs: p.startedMs, role: 'app', source: opts.source ?? 'open_app' })),
    ...owned.windows.map((w) => ({ kind: 'window', pid: w.pid, hwnd: w.hwnd, title: w.title, exe: programs[0], source: opts.source ?? 'open_app' })),
  ], ledger);
  return { result, recorded };
}
