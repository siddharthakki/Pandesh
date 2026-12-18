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
import { admit, candidates, emptySuggestState, feedback, parseSuggestState, restartKind, stoppedKinds, type Suggestion, type SuggestionKind, type SuggestState } from './observerSuggest';

const FILE = 'observations.json';
/** The on/off decision, kept apart from what was observed (so a wipe never changes it). Missing or unreadable: off. */
const SETTINGS = 'observer-settings.json';

/** Writes `data` to `file` through a temp file and a rename; the temp file never stays behind. */
function writeAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, data, 'utf8'); fs.renameSync(tmp, file); } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ } }
}

/** Whether the observer is on for this profile (ChatGPT review of #329: a new or unreadable profile starts off). */
export function readObserverEnabled(dataDir: string): boolean {
  try { return (JSON.parse(fs.readFileSync(path.join(dataDir, SETTINGS), 'utf8')) as { enabled?: unknown }).enabled === true; } catch { return false; }
}
export function writeObserverEnabled(dataDir: string, enabled: boolean): void {
  writeAtomic(path.join(dataDir, SETTINGS), JSON.stringify({ enabled, decidedAt: new Date().toISOString() }));
}
const SAVE_EVERY_MS = 30_000;
/** A sample captured longer ago than this is stale (buffered, or from an old sampler): it is dropped. */
const STALE_MS = 10_000;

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
  [int]$ns = -1
  $hr = [PandeshObs]::SHQueryUserNotificationState([ref]$ns)
  if ($hr -ne 0) { $ns = -1 }
  $o = [ordered]@{ t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); pid = [int]$wpid; app = $name; title = $sb.ToString(); fullscreen = $full; notifyState = $ns }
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
  /** Something in Pandesh needs the owner's OK now (for "welcome back"). */
  hasWaiting?: () => boolean;
  /** Shows one admitted suggestion (a Windows notification). */
  notify?: (s: Suggestion) => void;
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
  suggestions: Suggestion[];
  stopped: SuggestionKind[];
}

function defaultSpawn(parentPid: number): ChildProcess {
  const encoded = Buffer.from(`& { ${LOOP_PS} } ${parentPid}`, 'utf16le').toString('base64');
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

export class DesktopObserver {
  private state: ObserverState;
  private suggest: SuggestState = emptySuggestState();
  private proc: ChildProcess | null = null;
  private buf = '';
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly file: string;
  private readonly own: Set<string>;

  constructor(private readonly deps: ObserverDeps) {
    this.file = path.join(deps.dataDir, FILE);
    this.own = new Set(deps.ownApps.map((a) => a.toLowerCase()));
    this.state = { ...this.load(), paused: !readObserverEnabled(deps.dataDir) };
    try { this.suggest = parseSuggestState((JSON.parse(fs.readFileSync(this.file, 'utf8')) as { suggest?: unknown }).suggest); } catch { /* none kept */ }
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private load(): ObserverState {
    try { return parseObserverState(JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { return emptyObserverState(); }
  }

  /** Writes what is kept; false (and logged) when it could not. */
  private save(): boolean {
    if (!this.dirty) return true;
    const { sessions, events } = this.state;
    try {
      writeAtomic(this.file, JSON.stringify({ sessions, events, suggest: this.suggest }));
      this.dirty = false;
      return true;
    } catch (err) { this.deps.log(`observer: could not save (${(err as Error).message})`); return false; }
  }

  /** Starts seeing (unless the owner paused it). Idempotent. */
  start(): void {
    if (!this.saveTimer) { this.saveTimer = setInterval(() => this.save(), SAVE_EVERY_MS); this.saveTimer.unref?.(); }
    if (this.state.paused || this.proc) return;
    try {
      const p = (this.deps.spawnLoop ?? defaultSpawn)(process.pid);
      this.proc = p;
      this.buf = '';
      p.stdout?.setEncoding('utf8');
      // Only the current sampler counts: a late line from an earlier one (after a quick pause/resume) is ignored.
      p.stdout?.on('data', (chunk: string) => { if (this.proc === p) this.onData(chunk); });
      p.on('exit', (code) => { if (this.proc === p) { this.proc = null; this.deps.log(`observer: sampling loop ended (${code})`); } });
      p.on('error', (err) => { this.deps.log(`observer: sampling loop failed (${err.message})`); if (this.proc === p) this.proc = null; });
    } catch (err) { this.deps.log(`observer: could not start (${(err as Error).message})`); }
  }

  /** Stops seeing and writes what it has. */
  stop(): void {
    const p = this.proc; this.proc = null; this.buf = '';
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
    const now = this.now();
    // The capture time travels with the sample; an old reading never counts as now (ChatGPT review, Room #483).
    const capturedAt = Number(raw.t);
    if (!Number.isFinite(capturedAt) || Math.abs(now - capturedAt) > STALE_MS) return;
    const sample: ObserverSample = {
      at: capturedAt,
      pid: Number(raw.pid) || 0,
      // Pandesh's own windows are not part of what the owner did.
      app: this.own.has(app.toLowerCase()) ? '' : app,
      title: typeof raw.title === 'string' ? raw.title : '',
      fullscreen: raw.fullscreen === true,
      // Unknown (missing, invalid or a failed read) stays unknown, which counts as quiet: no suggestions until it is known.
      notifyState: Number.isInteger(Number(raw.notifyState)) && Number(raw.notifyState) >= 1 ? Number(raw.notifyState) : -1,
      idleSeconds: this.deps.idleSeconds(),
    };
    const prev = this.state;
    const next = observe(prev, sample);
    if (next !== prev) {
      if (next.sessions !== prev.sessions || next.events !== prev.events) this.dirty = true;
      this.state = next;
    }
    if (next.paused) return;
    // Slice 2: what this sample made worth suggesting, through the quiet rules.
    const fresh = next.events !== prev.events ? next.events.filter((e) => e.at === sample.at) : [];
    const cands = candidates(next, fresh, sample.at, this.deps.hasWaiting?.() ?? false);
    if (cands.length === 0) return;
    const { state, show } = admit(this.suggest, next, cands, sample.at);
    if (state !== this.suggest) { this.suggest = state; this.dirty = true; }
    for (const s of show) { try { this.deps.notify?.(s); } catch (err) { this.deps.log(`observer: notify failed (${(err as Error).message})`); } }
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
      suggestions: [...this.suggest.recent].reverse().slice(0, 10),
      stopped: stoppedKinds(this.suggest),
    };
  }

  /** Pause (off) or resume (on). The decision is saved first; if it cannot be saved, nothing changes and the panel is told. */
  setPaused(paused: boolean): ObserverView & { saved: boolean } {
    try { writeObserverEnabled(this.deps.dataDir, !paused); } catch (err) {
      this.deps.log(`observer: could not save the on/off decision (${(err as Error).message})`);
      return { ...this.view(), saved: false };
    }
    if (paused) { this.stop(); this.state = { ...this.state, paused: true, current: null }; }
    else { this.state = { ...this.state, paused: false }; this.start(); }
    return { ...this.view(), saved: true };
  }

  /**
   * Deletes everything kept: the store and any temp copy of it, then checks the raw files (a read error is not success).
   * The on/off decision stays. While on, new observations can appear right away; the panel says so.
   */
  wipe(): ObserverView & { wiped: boolean; stillOn: boolean } {
    this.state = { ...emptyObserverState(), paused: this.state.paused };
    this.suggest = emptySuggestState();
    this.dirty = false;
    const dir = path.dirname(this.file); const base = path.basename(this.file);
    let ok = true;
    try {
      fs.rmSync(this.file, { force: true });
      for (const n of fs.readdirSync(dir)) if (n.startsWith(`${base}.`) && n.endsWith('.tmp')) fs.rmSync(path.join(dir, n), { force: true });
      ok = !fs.existsSync(this.file) && !fs.readdirSync(dir).some((n) => n.startsWith(`${base}.`) && n.endsWith('.tmp'));
    } catch (err) { this.deps.log(`observer: wipe failed (${(err as Error).message})`); ok = false; }
    return { ...this.view(), wiped: ok, stillOn: !this.state.paused };
  }

  /** The panel's calls (host IPC, only from the "What I see" panel capsule). */
  call(action: string, args: Record<string, unknown>): unknown {
    if (action === 'state') return this.view();
    if (action === 'pause') return this.setPaused(args.paused === true);
    if (action === 'wipe') return this.wipe();
    // A learned preference that could not be saved would be lost on restart: the panel is told (saved: false) and can retry.
    if (action === 'feedback') { this.suggest = feedback(this.suggest, String(args.id ?? ''), args.useful === true); this.dirty = true; return { ...this.view(), saved: this.save() }; }
    if (action === 'restart') { const k = String(args.kind ?? '') as SuggestionKind; if (['error_help', 'welcome_back', 'long_focus'].includes(k)) { this.suggest = restartKind(this.suggest, k); this.dirty = true; } return { ...this.view(), saved: this.save() }; }
    throw new Error(`unknown observer action ${action}`);
  }
}
