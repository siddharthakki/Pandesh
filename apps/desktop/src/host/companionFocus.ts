/**
 * Focus / "do not disturb" (roadmap R12): when the owner is away from the machine (idle past a threshold) or
 * heads-down in a fullscreen app, spontaneous attention — the "needs you" chime, spontaneous notices and cues —
 * is suppressed. Explicit interactions are NEVER gated: taps, the wand, the chat and menu toggles always answer.
 *
 * Fail-open by design: if the Windows probe cannot run or answer, the monitor behaves as if nothing were
 * fullscreen (no suppression), because a broken detector must never silence the panda silently.
 */
import { execFile } from 'node:child_process';

/** One focus sample: what the host saw about the owner right now. */
export interface FocusState {
  /** The owner has not touched keyboard/mouse for at least the configured threshold. */
  idle: boolean;
  /** The foreground window covers (almost) the whole primary screen. */
  fullscreen: boolean;
  /** Best-effort process name of the foreground window, or null when unknown. */
  foregroundApp: string | null;
}

/** Why spontaneous attention is suppressed right now; null = nothing suppressed. */
export type FocusReason = 'idle' | 'fullscreen' | null;

/** The subset of companion settings the focus logic reads (companionStore.ts). */
export interface FocusSettingsLike {
  focusDnd?: boolean;
  focusIdleMinutes?: number;
  focusFullscreen?: boolean;
}

export const IDLE_FOCUS_STATE: FocusState = { idle: false, fullscreen: false, foregroundApp: null };

/**
 * Pure decision: should spontaneous attention be suppressed, and why?
 * DND off => never. Idle detection only counts when a positive threshold is set. Fullscreen only when enabled.
 * Idle wins over fullscreen when both apply (being away is the stronger signal).
 */
export function focusReason(settings: FocusSettingsLike, state: FocusState): FocusReason {
  if (!settings.focusDnd) return null;
  const minutes = settings.focusIdleMinutes ?? 0;
  if (minutes > 0 && state.idle) return 'idle';
  if (settings.focusFullscreen && state.fullscreen) return 'fullscreen';
  return null;
}

export interface FocusProbeResult {
  foregroundApp: string | null;
  fullscreen: boolean;
}

export interface FocusMonitorDeps {
  /** Current focus settings; read fresh on every tick so menu toggles apply immediately. */
  settings: () => FocusSettingsLike;
  /** Seconds since last keyboard/mouse input (Electron powerMonitor.getSystemIdleTime). */
  idleSeconds: () => number;
  /** Foreground-window probe; resolves null on failure (the monitor then fails open). */
  probe: () => Promise<FocusProbeResult | null>;
  /** Sampling interval in ms; default 5000. */
  intervalMs?: number;
  /** Called whenever the state or the derived reason changes. */
  onState: (state: FocusState, reason: FocusReason) => void;
}

export interface FocusMonitor {
  start(): void;
  stop(): void;
  /** One sampling round; exposed so tests can drive it without timers. */
  tick(): Promise<void>;
  state(): FocusState;
  reason(): FocusReason;
}

/**
 * Polls idle time and (only when DND + fullscreen detection are both on) the foreground window, and reports
 * every change. The probe is skipped entirely while it cannot matter, so a DND-off host never spawns PowerShell.
 */
export function createFocusMonitor(deps: FocusMonitorDeps): FocusMonitor {
  let state: FocusState = { ...IDLE_FOCUS_STATE };
  let reason: FocusReason = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let sampling = false;

  async function tick(): Promise<void> {
    if (sampling) return;
    sampling = true;
    try {
      const settings = deps.settings();
      const minutes = settings.focusIdleMinutes ?? 0;
      const idle = minutes > 0 && deps.idleSeconds() >= minutes * 60;
      let probe: FocusProbeResult | null = null;
      if (settings.focusDnd && settings.focusFullscreen) probe = await deps.probe();
      const next: FocusState = {
        idle,
        fullscreen: probe ? probe.fullscreen : false,
        foregroundApp: probe ? probe.foregroundApp : null,
      };
      const nextReason = focusReason(settings, next);
      const changed =
        next.idle !== state.idle || next.fullscreen !== state.fullscreen || next.foregroundApp !== state.foregroundApp;
      state = next;
      if (changed || nextReason !== reason) {
        reason = nextReason;
        deps.onState(state, reason);
      }
    } finally {
      sampling = false;
    }
  }

  return {
    start(): void {
      if (timer) return;
      timer = setInterval(() => { void tick(); }, deps.intervalMs ?? 5000);
      void tick();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
    state: () => ({ ...state }),
    reason: () => reason,
  };
}

/**
 * The default Windows probe: foreground window rect vs the primary screen bounds, via one PowerShell call.
 * "Fullscreen" means the window reaches every edge of the primary screen: a maximised window stops at the taskbar, and the
 * desktop itself (Progman / WorkerW) covers the screen but is not an app. Any failure resolves null (fail open).
 */
const FOCUS_PROBE_SCRIPT = [
  '$ErrorActionPreference="Stop"',
  'try {',
  '  Add-Type -AssemblyName System.Windows.Forms',
  '  Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;',
  '    public class FW{',
  '      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
  '      [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);',
  '      [StructLayout(LayoutKind.Sequential)] public struct RECT{ public int L,T,R,B; }',
  '    }\'',
  '  $h = [FW]::GetForegroundWindow()',
  '  $r = New-Object FW+RECT',
  '  [void][FW]::GetWindowRect($h, [ref]$r)',
  '  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds',
  '  $app = (Get-Process | Where-Object { $_.MainWindowHandle -eq $h } | Select-Object -First 1).ProcessName',
  '  $c = New-Object System.Text.StringBuilder 64',
  '  [void][FW]::GetClassName($h, $c, 64)',
  '  $desk = @("Progman","WorkerW") -contains $c.ToString()',
  '  $full = (-not $desk) -and $r.L -le $b.Left -and $r.T -le $b.Top -and $r.R -ge $b.Right -and $r.B -ge $b.Bottom',
  '  @{ app = $app; full = [bool]$full } | ConvertTo-Json -Compress',
  '} catch { Write-Error $_ }',
].join('\n');

export function windowsFocusProbe(timeoutMs = 3000): Promise<FocusProbeResult | null> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', FOCUS_PROBE_SCRIPT],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err || !stdout) { resolve(null); return; }
        try {
          const parsed = JSON.parse(stdout.trim()) as { app?: unknown; full?: unknown };
          resolve({
            foregroundApp: typeof parsed.app === 'string' && parsed.app.length > 0 ? parsed.app : null,
            fullscreen: parsed.full === true,
          });
        } catch { resolve(null); }
      },
    );
  });
}