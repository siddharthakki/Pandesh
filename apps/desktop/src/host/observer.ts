/**
 * Pandesh Sees, slice 1: the desktop observer (host side). The rules are in observerModel.ts.
 *
 * One long-lived local PowerShell loop reports the foreground window every 2 s (process, title, fullscreen, Windows'
 * notification state); it exits by itself when Pandesh goes away. Pause stops the loop, so nothing is seen while paused.
 * What it keeps is <data dir>/observations.json (atomic writes, capped) and is shown in the "What I see" panel, where it
 * can be wiped. Local only: nothing here is sent anywhere, no keystrokes, no screen pixels.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appTotals, emptyObserverState, observe, parseObserverState, type ObserverSample, type ObserverState } from './observerModel';

const FILE = 'observations.json';
const SAVE_EVERY_MS = 30_000;

const LOOP_PS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class PandeshObs {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONINFO { public int cb; public RECT mon; public RECT work; public uint flags; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONINFO mi);
  [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
}
"@
$parent = [int]$args[0]
$names = @{}
while ($true) {
  if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit 0 }
  $h = [PandeshObs]::GetForegroundWindow()
  [uint32]$wpid = 0
  [void][PandeshObs]::GetWindowThreadProcessId($h, [ref]$wpid)
  $sb = New-Object System.Text.StringBuilder 512
  [void][PandeshObs]::GetWindowText($h, $sb, 512)
  $name = $names[[int]$wpid]
  if (-not $name) { $p = Get-Process -Id $wpid -ErrorAction SilentlyContinue; $name = if ($p) { $p.ProcessName } else { '' }; $names[[int]$wpid] = $name }
  $full = $false
  if ($h -ne [IntPtr]::Zero -and $h -ne [PandeshObs]::GetShellWindow()) {
    $r = New-Object PandeshObs+RECT
    if ([PandeshObs]::GetWindowRect($h, [ref]$r)) {
      $mi = New-Object PandeshObs+MONINFO; $mi.cb = [Runtime.InteropServices.Marshal]::SizeOf($mi)
      if ([PandeshObs]::GetMonitorInfo([PandeshObs]::MonitorFromWindow($h, 2), [ref]$mi)) {
        $full = ($r.L -le $mi.mon.L -and $r.T -le $mi.mon.T -and $r.R -ge $mi.mon.R -and $r.B -ge $mi.mon.B)
      }
    }
  }
  [int]$ns = 5
  [void][PandeshObs]::SHQueryUserNotificationState([ref]$ns)
  $o = [ordered]@{ pid = [int]$wpid; app = $name; title = $sb.ToString(); fullscreen = $full; notifyState = $ns }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 2000
}
`;

export interface ObserverDeps {
  dataDir: string;
  log: (line: string) => void;
  /** Seconds since the last keyboard or mouse input (Electron powerMonitor.getSystemIdleTime). */
  idleSeconds: () => number;
  /** Process names that are Pandesh itself (never recorded). */
  ownApps: readonly string[];
  /** Starts the sampling loop; replaced in tests. */
  spawnLoop?: (parentPid: number) => ChildProcess;
  now?: () => number;
}

export interface ObserverView {
  on: boolean;
  paused: boolean;
  now: { app: string; title: string; sinceMs: number } | null;
  quiet: boolean;
  away: boolean;
  today: Array<{ app: string; minutes: number }>;
  events: Array<{ at: number; kind: string; app?: string; detail: string }>;
  kept: { sessions: number; events: number; file: string };
}

function defaultSpawn(parentPid: number): ChildProcess {
  const encoded = Buffer.from(`& { ${LOOP_PS} } ${parentPid}`, 'utf16le').toString('base64');
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

export class DesktopObserver {
  private state: ObserverState;
  private proc: ChildProcess | null = null;
  private buf = '';
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly file: string;
  private readonly own: Set<string>;

  constructor(private readonly deps: ObserverDeps) {
    this.file = path.join(deps.dataDir, FILE);
    this.own = new Set(deps.ownApps.map((a) => a.toLowerCase()));
    this.state = this.load();
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private load(): ObserverState {
    try { return parseObserverState(JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { return emptyObserverState(); }
  }

  private save(): void {
    if (!this.dirty) return;
    const { paused, sessions, events } = this.state;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ paused, sessions, events }), 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch (err) { this.deps.log(`observer: could not save (${(err as Error).message})`); }
  }

  /** Starts seeing (unless the owner paused it). Idempotent. */
  start(): void {
    if (!this.saveTimer) { this.saveTimer = setInterval(() => this.save(), SAVE_EVERY_MS); this.saveTimer.unref?.(); }
    if (this.state.paused || this.proc) return;
    try {
      const p = (this.deps.spawnLoop ?? defaultSpawn)(process.pid);
      this.proc = p;
      p.stdout?.setEncoding('utf8');
      p.stdout?.on('data', (chunk: string) => this.onData(chunk));
      p.on('exit', (code) => { if (this.proc === p) { this.proc = null; this.deps.log(`observer: sampling loop ended (${code})`); } });
      p.on('error', (err) => { this.deps.log(`observer: sampling loop failed (${err.message})`); if (this.proc === p) this.proc = null; });
    } catch (err) { this.deps.log(`observer: could not start (${(err as Error).message})`); }
  }

  /** Stops seeing and writes what it has. */
  stop(): void {
    const p = this.proc; this.proc = null;
    if (p && !p.killed) { try { p.kill(); } catch { /* already gone */ } }
    if (this.state.current) { this.state = { ...this.state, sessions: [...this.state.sessions, { ...this.state.current, end: this.now() }], current: null }; this.dirty = true; }
    this.save();
  }

  dispose(): void { this.stop(); if (this.saveTimer) { clearInterval(this.saveTimer); this.saveTimer = null; } }

  private onData(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (line) this.ingestLine(line);
    }
    if (this.buf.length > 64_000) this.buf = '';
  }

  /** One reported line from the loop. Exported for tests through `ingest`. */
  ingestLine(line: string): void {
    let raw: Record<string, unknown>;
    try { raw = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    const app = typeof raw.app === 'string' ? raw.app : '';
    const sample: ObserverSample = {
      at: this.now(),
      pid: Number(raw.pid) || 0,
      // Pandesh's own windows are not part of what the owner did.
      app: this.own.has(app.toLowerCase()) ? '' : app,
      title: typeof raw.title === 'string' ? raw.title : '',
      fullscreen: raw.fullscreen === true,
      notifyState: Number.isFinite(Number(raw.notifyState)) ? Number(raw.notifyState) : 5,
      idleSeconds: this.deps.idleSeconds(),
    };
    const next = observe(this.state, sample);
    if (next !== this.state) {
      if (next.sessions !== this.state.sessions || next.events !== this.state.events) this.dirty = true;
      this.state = next;
    }
  }

  view(): ObserverView {
    const now = this.now();
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    const c = this.state.current;
    return {
      on: Boolean(this.proc),
      paused: this.state.paused,
      now: c && !this.state.away ? { app: c.app, title: c.title, sinceMs: now - c.start } : null,
      quiet: this.state.quiet,
      away: this.state.away,
      today: appTotals(this.state, midnight.getTime(), now).slice(0, 12).map((t) => ({ app: t.app, minutes: Math.round(t.ms / 60_000) })),
      events: [...this.state.events].reverse().slice(0, 30),
      kept: { sessions: this.state.sessions.length + (c ? 1 : 0), events: this.state.events.length, file: this.file },
    };
  }

  setPaused(paused: boolean): ObserverView {
    if (paused) { this.stop(); this.state = { ...this.state, paused: true, current: null }; }
    else { this.state = { ...this.state, paused: false }; }
    this.dirty = true; this.save();
    if (!paused) this.start();
    return this.view();
  }

  /** Deletes everything kept and verifies the file holds nothing afterwards. The pause setting stays. */
  wipe(): ObserverView & { wiped: boolean } {
    this.state = { ...emptyObserverState(), paused: this.state.paused };
    this.dirty = true; this.save();
    const check = this.load();
    return { ...this.view(), wiped: check.sessions.length === 0 && check.events.length === 0 };
  }

  /** The panel's calls (host IPC, only from the "What I see" panel capsule). */
  call(action: string, args: Record<string, unknown>): unknown {
    if (action === 'state') return this.view();
    if (action === 'pause') return this.setPaused(args.paused === true);
    if (action === 'wipe') return this.wipe();
    throw new Error(`unknown observer action ${action}`);
  }
}
