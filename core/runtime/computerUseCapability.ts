/**
 * The Windows computer surface, reachable from a Pandesh conversation.
 *
 * The prior Computer-Use assignment (docs/JARVIS_PLATFORM_AUDIT.md, §10) was
 * to wrap Microsoft UFO for Windows UI automation. UFO is not installed on
 * this machine, and the audit explicitly forbids building Windows UI
 * automation from scratch. What is implemented here is the part that can be
 * finished honestly with tools this repository already owns: the same bounded
 * PowerShell runner the system-management capability uses, and Core's own
 * data directory for the evidence it writes.
 *
 * `desktop_screenshot` captures the real screen (the Windows desktop, not a
 * rendering of it) and `desktop_windows_list` reports the real visible
 * top-level windows. Neither changes anything, but both read everything the
 * person has open, other apps and private conversations included, so both ask
 * first: an approval card for every call, in every mode (micro-tests NAV-013 and
 * NAV-014 found them capturing the screen to answer "which Pandesh view is open").
 */
import { PS_APOSTROPHES } from './psQuote';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall } from './modelBackend';
import type { ToolExecutionResult } from './toolRunner';
import { runPowerShellScript } from './windowsShellExec';
import type { ImageInspector } from './localVisionInspector';
import { NEVER_CLICKED, neverInTheirWindow, OTHER_WAYS, UNSAVED_QUESTION } from '../domain/windowSteps';
import { OperatorControl, PAUSED_BY_USER, STOPPED_BY_USER, operatorControl, sendKeysChordRefusal } from './operatorControl';

/** Tools that read the person's whole screen or every window title: never run without their OK. */
export const SCREEN_READING_TOOLS: ReadonlySet<string> = new Set(['desktop_screenshot', 'desktop_windows_list', 'desktop_act']);
const MAX_OUTPUT_CHARS = 24_000;

/**
 * What a screenshot is and is not, said with every capture. Capturing (saving the file), opening (showing it to the
 * user) and inspecting (reading what is on it) are different things. The tool captures; it inspects only when the model
 * passes the user's `question`, and then only with a vision model on THIS PC (localVisionInspector: loopback endpoint
 * only, never a cloud provider; cloud turns do not get this tool at all, see cloudDataBoundary). The result says which
 * happened. The capture has no filter: a model once claimed it was "programmed to exclude private messaging apps",
 * which was never true, and Pandesh has no block on analyzing a screenshot of a messaging app the user asked about.
 */
export const SCREENSHOT_CONTENTS_NOTE = 'Captured means saved: the PNG was written on this PC and has not been opened for anyone. It was read by a model only if this result says a local vision model read it. It records every visible window as it is; nothing is excluded, blurred or filtered. The user can open it at the path above; this tool sends it nowhere.';
/** Said when no reading was asked for, or none happened: the model must not describe the screen. */
export const NOT_INSPECTED_NOTE = 'Not inspected: no model has read this image, so nothing on the screen is known beyond the path, size and hash. Do not describe, check or verify anything on the screen from it, and never say it shows, confirms or proves something.';

export interface ComputerUseCapabilityOptions {
  /** Core's data directory — where screen evidence is written. */
  dataDir?: string;
  runScript?: typeof runPowerShellScript;
  /** Reads a capture with a vision model on this PC. Absent: captures are never inspected. */
  inspectImage?: ImageInspector;
  /** Pandesh's own install folder: windows of programs in it are Pandesh's, not what the person is looking at. */
  ownRoot?: string;
  /** The user's Stop / Pause control; tests inject their own. */
  control?: OperatorControl;
}

function failure(output: string, category: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output, resultCategory: category };
}

/** The folder this Pandesh runs from: the host names it; a packaged Core is <root>\\runtime\\node.exe. Empty when unknown. */
function installRoot(): string {
  const named = process.env.KARKEDIKHA_DESKTOP_PRODUCT_ROOT?.trim();
  if (named) return path.resolve(named);
  const dir = path.dirname(process.execPath);
  return path.basename(dir).toLowerCase() === 'runtime' ? path.dirname(dir) : '';
}

function psQuote(value: string): string {
  return `'${value.replace(PS_APOSTROPHES, '$&$&')}'`;
}

/** Where a screen capture is written. Never inside a user's repository. */
export function computerUseOutputDir(dataDir: string): string {
  return path.join(path.resolve(dataDir), '.tmp', 'karkedikha-desktop');
}

const WINDOW_ENUMERATION_SCRIPT = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class KkdWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
$rows = New-Object System.Collections.ArrayList
$callback = [KkdWin+EnumWindowsProc]{
  param($handle, $state)
  if ([KkdWin]::IsWindowVisible($handle)) {
    $length = [KkdWin]::GetWindowTextLength($handle)
    if ($length -gt 0) {
      $buffer = New-Object System.Text.StringBuilder ($length + 1)
      [void][KkdWin]::GetWindowText($handle, $buffer, $buffer.Capacity)
      $processId = 0
      [void][KkdWin]::GetWindowThreadProcessId($handle, [ref]$processId)
      [void]$rows.Add([pscustomobject]@{ title = $buffer.ToString(); pid = $processId })
    }
  }
  return $true
}
[void][KkdWin]::EnumWindows($callback, [IntPtr]::Zero)
@($rows) | ConvertTo-Json -Compress
`;

/**
 * Acts on a running Windows app through UI Automation (the accessibility tree every Windows app already exposes) and
 * SendKeys: no per-app tool. The target window must match exactly one visible window title; a text field that already
 * holds text is not overwritten unless the model says the user asked for that (live 2026-11-29: a test write into a
 * Notepad window replaced an open tab's text because the title also matched that tab). Returns what it did, read back.
 */
const DESKTOP_ACT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public class KkdInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  // Windows lets only the program in front hand the front on; for that moment this one counts as part of it.
  public static void Front(IntPtr h) {
    if (GetForegroundWindow() == h || SetForegroundWindow(h) && GetForegroundWindow() == h) return;
    uint me = GetCurrentThreadId(); uint other = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    bool on = other != 0 && other != me && AttachThreadInput(me, other, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (on) AttachThreadInput(me, other, false); }
  }
}
"@
# Without the client side providers the controls of ordinary Windows programs are nameless panes: no button, no text field. They load by
# themselves at the first call, but only when that call comes from compiled code (from a script it fails and nothing says so).
try {
  Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, UIAutomationProvider -TypeDefinition 'using System.Windows.Automation; using System.Runtime.CompilerServices; public static class KkdProviders { [MethodImpl(MethodImplOptions.NoInlining)] public static void Load() { ClientSettings.RegisterClientSideProviders(new ClientSideProviderDescription[0]); } }'
  [KkdProviders]::Load()
} catch {}
$UIA = [System.Windows.Automation.AutomationElement]
$root = $UIA::RootElement
$hits = @()
foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
  # Not -like: a [ in a title is a pattern there.
  if ("$($w.Current.Name)".IndexOf($Window, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hits += $w }
}
if ($hits.Count -eq 0) { Write-Output "NOT DONE: no window whose title contains '$Window'"; exit 3 }
if ($hits.Count -gt 1) { Write-Output ("NOT DONE: " + $hits.Count + " windows match '$Window': " + (($hits | ForEach-Object { "'" + $_.Current.Name + "'" }) -join ', ') + ". Use a more exact title."); exit 3 }
$win = $hits[0]
# Pandesh never operates its own windows (its approval cards, grants, settings and pairing code live there): a person decides in
# Pandesh, an agent never does it for them. Own = the window belongs to Core or the app that started Core, or to another process of
# the same executable, or its title says Pandesh.
$wpid = [int]$win.Current.ProcessId
$own = $OwnPids -contains $wpid
if (-not $own) {
  try {
    $wpath = (Get-Process -Id $wpid -ErrorAction Stop).Path
    foreach ($o in $OwnPids) { try { $opath = (Get-Process -Id $o -ErrorAction Stop).Path; if ($wpath -and $opath -and ($wpath -ieq $opath)) { $own = $true } } catch {} }
  } catch {}
}
if ($own -or ($win.Current.Name -match '^\s*Pandesh\b')) { Write-Output "NOT DONE: '$($win.Current.Name)' is a Pandesh window. Pandesh does not operate its own windows (its approvals, permissions and settings are for you to decide there)."; exit 3 }
# Windows system prompts are the user's (Settings, the administrator-permission prompt, credential and security prompts).
$wproc = ''
try { $wproc = (Get-Process -Id $wpid -ErrorAction Stop).ProcessName } catch {}
if ($wproc -match '^(?i)(systemsettings|consent|logonui|credentialuibroker|securityhealthui|windowsdefender)$' -or $win.Current.Name -match '^(?i)(settings|user account control|windows security|einstellungen|benutzerkontensteuerung)$') { Write-Output "NOT DONE: '$($win.Current.Name)' is a Windows system window (Settings, administrator-permission prompt, credential or security prompt). Pandesh does not operate it; the user does that themselves."; exit 3 }
$handle = [IntPtr]$win.Current.NativeWindowHandle
if ($Action -ne 'read') {
  # A console window names the program in it or its host as its owner, so its kind of window counts as well.
  $kind = [string]$win.Current.ClassName
  if ($kind -match '^(?i)(ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|PseudoConsoleWindow|mintty|PuTTY)$') { $wproc = 'conhost' }
  foreach ($o in $OtherWays) { if ($wproc -match ('^(?i)(?:' + $o[0] + ')$')) { Write-Output "NOT DONE: '$($win.Current.Name)': $($o[1]). Nothing was clicked or typed."; exit 3 } }
}
# Only a minimized window is brought back: restoring a maximized one would change its size.
if ($Action -ne 'read' -and [KkdInput]::IsIconic($handle)) { [void][KkdInput]::ShowWindow($handle, 9) }
if ($Action -ne 'read') { [KkdInput]::Front($handle); Start-Sleep -Milliseconds 250 }
# Keys and the mouse go to whatever is in front. If that is not this window, nothing is sent.
function In-Front { if ([KkdInput]::GetForegroundWindow() -ne $handle) { Write-Output "NOT DONE: Windows did not bring '$($win.Current.Name)' to the front (another window or a dialog is in front of it). Nothing was clicked or typed."; exit 3 } }
# The app asks what to do with unsaved work: that answer is the user's.
function No-Unsaved-Question {
  # Any short name counts, not only that of a button: some programs do not say what their controls are.
  foreach ($b in $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) { if ($b.Current.Name.Length -lt 60 -and $b.Current.Name -match ('(?i)' + $Unsaved) -and $b.Current.ControlType -ne [System.Windows.Automation.ControlType]::Document) { Write-Output "NOT DONE: '$($win.Current.Name)' is asking whether to save (button '$($b.Current.Name)'). Nothing was typed. Tell the user; that answer is theirs."; exit 3 } }
}
function Not-Password { $f = $null; try { $f = $UIA::FocusedElement } catch {}; if ($f -and $f.Current.IsPassword) { Write-Output "NOT DONE: Pandesh does not type into password fields; please type it yourself"; exit 3 }; return $f }
function Find-El($name) {
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $exact = $null; $part = $null
  foreach ($e in $all) {
    $n = $e.Current.Name; $id = $e.Current.AutomationId
    if ($n -eq $name -or $id -eq $name) { $exact = $e; break }
    if (-not $part -and $n -and $n.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $part = $e }
  }
  if ($exact) { return $exact } else { return $part }
}
switch ($Action) {
  'click' {
    $el = Find-El $Element
    if (-not $el) { Write-Output "NOT DONE: no control named '$Element' in '$($win.Current.Name)'"; exit 3 }
    # The name that was asked for can match another control: what counts is what would be hit.
    foreach ($n in @($el.Current.Name, $el.Current.AutomationId)) { if ($n -and $n -match ('(?i)' + $Never)) { Write-Output "NOT DONE: '$Element' is the control '$n', which closes something, throws work away or uses the clipboard. Pandesh never does that in a window the user opened. Nothing was clicked."; exit 3 } }
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); Write-Output "Invoked '$($el.Current.Name)' ($($el.Current.ControlType.ProgrammaticName)) via UI Automation" }
    else {
      In-Front
      $r = $el.Current.BoundingRectangle
      if ($r.IsEmpty -or $r.Width -lt 1) { Write-Output "NOT DONE: '$($el.Current.Name)' is not visible in '$($win.Current.Name)'. Nothing was clicked."; exit 3 }
      [void][KkdInput]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      [KkdInput]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [KkdInput]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
      Write-Output "Clicked the centre of '$($el.Current.Name)' (no invoke pattern)"
    }
  }
  'set_text' {
    $el = if ($Element) { Find-El $Element } else { $null }
    if (-not $el) {
      foreach ($ct in @([System.Windows.Automation.ControlType]::Document, [System.Windows.Automation.ControlType]::Edit)) {
        $el = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ct)))
        if ($el) { break }
      }
    }
    if (-not $el) { Write-Output "NOT DONE: no text control found"; exit 3 }
    if ($el.Current.IsPassword) { Write-Output "NOT DONE: Pandesh does not type into password fields; please type it yourself"; exit 3 }
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
      # A whole document is the user's work, saved or not: it is added to, never replaced.
      if ($p.Current.Value -and ($el.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document -or $p.Current.Value -match '\n' -or $p.Current.Value.Length -gt 200)) { Write-Output "NOT DONE: '$($el.Current.Name)' in '$($win.Current.Name)' holds $($p.Current.Value.Length) characters of the user's text, which Pandesh never replaces. To add to it, press ^{END} and use action type."; exit 3 }
      if ($p.Current.Value -and $p.Current.Value.Length -gt 0 -and $Replace -ne 'true') { Write-Output "NOT DONE: '$($el.Current.Name)' in '$($win.Current.Name)' already holds $($p.Current.Value.Length) characters; set replace=true only if the user asked to overwrite them"; exit 3 }
      $p.SetValue($Text); Write-Output "Set value; read back: $($p.Current.Value)" }
    else {
      $tp = $null; $had = ''
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) { try { $had = $tp.DocumentRange.GetText(400).Trim() } catch {} }
      if ($had) { Write-Output "NOT DONE: '$($win.Current.Name)' holds text of the user, which Pandesh never replaces. To add to it, press ^{END} and use action type."; exit 3 }
      $el.SetFocus(); In-Front; No-Unsaved-Question; [System.Windows.Forms.SendKeys]::SendWait(($Text -replace '([+^%~(){}\[\]])', '{$1}')); Write-Output "Typed into '$($el.Current.Name)' (no value pattern)" }
  }
  'read' {
    Start-Sleep -Milliseconds 600   # let the app finish handling the click before its controls are read
    if ($Element) {
      $el = Find-El $Element
      if (-not $el) { Write-Output "NOT DONE: no control named '$Element' in '$($win.Current.Name)'"; exit 3 }
      $targets = @($el)
    } else {
      $targets = @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Select-Object -First 60)
    }
    $lines = @()
    foreach ($e in $targets) {
      $v = ''; $p = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { $v = $p.Current.Value }
      if ($e.Current.Name -or $v -or $e.Current.AutomationId) {
        $kind = $e.Current.ControlType.ProgrammaticName -replace '^ControlType.', ''
        $line = "$kind id=$($e.Current.AutomationId) shows text: '$($e.Current.Name)'"
        if ($v) { $line += " ; field content: '$v'" }
        $lines += $line
      }
    }
    # Build 326: a read never restores or foregrounds the window (it is the user's); a minimized one is said to be minimized.
    $minNote = ''
    try { $wp = $null; if ($win.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp) -and $wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) { $minNote = ' [the window is minimized: some controls may not be listed; Pandesh did not restore it]' } } catch {}
    Write-Output ('Read from ' + $win.Current.Name + ' (nothing changed)' + $minNote + ': ' + ($lines -join ' | '))
  }
  'type' {
    if ($Element) { $el = Find-El $Element; if (-not $el) { Write-Output "NOT DONE: no control named '$Element' in '$($win.Current.Name)'"; exit 3 }; $el.SetFocus() }
    In-Front; No-Unsaved-Question
    $focused = Not-Password
    # Typing replaces what is selected.
    $tp = $null
    if ($focused -and $focused.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
      $chosen = ''; try { $chosen = (@($tp.GetSelection()) | ForEach-Object { $_.GetText(400) }) -join '' } catch {}
      if ($chosen.Length -gt 0 -and ($focused.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document -or $chosen -match '[\r\n]' -or $chosen.Length -gt 200)) { Write-Output "NOT DONE: text of the user is selected in '$($win.Current.Name)', and typing would replace it. Press {RIGHT} first to let go of the selection."; exit 3 }
    }
    [System.Windows.Forms.SendKeys]::SendWait(($Text -replace '([+^%~(){}\[\]])', '{$1}')); Write-Output "Typed $($Text.Length) characters into '$($win.Current.Name)'"
  }
  'key' {
    In-Front; No-Unsaved-Question
    $focused = $null
    try { $focused = $UIA::FocusedElement } catch {}
    if ($focused -and $focused.Current.IsPassword -and $Text -notmatch '^[\^%+]*\{(?i:tab|enter|esc|escape)\}$') { Write-Output "NOT DONE: Pandesh does not type into password fields; please type it yourself"; exit 3 }
    [System.Windows.Forms.SendKeys]::SendWait($Text); Write-Output "Sent keys $Text to '$($win.Current.Name)'" }
  default { Write-Output "NOT DONE: unknown action $Action"; exit 2 }
}
`;

export function createComputerUseCapabilityAdapter(options: ComputerUseCapabilityOptions = {}): GovernedCapabilityAdapter {
  const control = options.control ?? operatorControl;
  const dataDir = options.dataDir ?? process.cwd();
  const run = options.runScript ?? runPowerShellScript;

  async function listWindows(): Promise<ToolExecutionResult> {
    const result = await run(WINDOW_ENUMERATION_SCRIPT, { maxOutputChars: MAX_OUTPUT_CHARS, timeoutMs: 20_000 });
    if (!result.succeeded) return failure(result.output || 'could not enumerate Windows windows', 'computer_window_list_failed');
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.output.trim() || '[]');
    } catch {
      return failure(`could not parse the window list: ${result.output.slice(0, 500)}`, 'computer_window_list_unparseable');
    }
    const rows = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []) as Array<{ title?: string; pid?: number }>;
    if (rows.length === 0) return { status: 'succeeded', exitCode: 0, output: '(no visible windows)', resultCategory: 'computer_windows_listed' };
    const lines = rows.map((row) => `- pid ${row.pid ?? '?'}: ${row.title ?? '(untitled)'}`);
    return { status: 'succeeded', exitCode: 0, output: lines.join('\n'), resultCategory: 'computer_windows_listed' };
  }

  async function screenshot(call: ModelToolCall): Promise<ToolExecutionResult> {
    // Stop and Pause: a stopped or paused call does not capture anything (the Stop key ends the observation before the next step).
    const startEpoch = control.currentEpoch;
    const entry = await control.checkpoint(startEpoch);
    if (entry.kind === 'stopped') return failure(`NOT DONE: ${STOPPED_BY_USER}`, 'operator_stopped');
    if (entry.kind === 'pause_timeout') return failure(`NOT DONE: ${PAUSED_BY_USER}`, 'operator_paused');
    const outputDir = computerUseOutputDir(dataDir);
    const name = `desktop-${Date.now()}.png`;
    const target = path.join(outputDir, name);
    const windowFile = target.replace(/\.png$/, '-window.png');
    const ownRoot = options.ownRoot ?? installRoot();
    try {
      fs.mkdirSync(outputDir, { recursive: true });
    } catch (err) {
      return failure(`could not create the screen-evidence directory: ${err instanceof Error ? err.message : String(err)}`, 'computer_capture_unavailable');
    }
    // The window in front is read in the same step as the capture, so the receipt says which window the picture was taken
    // with (title and pid, tab-separated after the size). Clicking the panda or an approval puts Pandesh itself in front: then
    // it is the next window below Pandesh's own, which is the one the person was looking at. That window is also saved on its
    // own, for the read. A failure to find it leaves the capture itself untouched.
    const script = String.raw`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class KkdFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  // A window a person can look at: visible, not minimized or cloaked, not a tool window, not the desktop or the taskbar.
  public static bool Viewable(IntPtr h) {
    if (h == IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h) || (GetWindowLong(h, -20) & 0x80) != 0) return false;
    int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
    var c = new StringBuilder(64); GetClassName(h, c, 64); var n = c.ToString();
    if (n == "Progman" || n == "WorkerW" || n == "Shell_TrayWnd" || n == "Shell_SecondaryTrayWnd") return false;
    RECT r; return GetWindowRect(h, out r) && r.R - r.L > 80 && r.B - r.T > 80;
  }
  public static bool TopMost(IntPtr h) { return (GetWindowLong(h, -20) & 8) != 0; }
}
"@
$ownRoot = ${psQuote(ownRoot ? `${ownRoot.replace(/[\\/]+$/, '')}\\` : '')}
function Test-Own($h) {
  if (-not $ownRoot) { return $false }
  $w = 0; [void][KkdFg]::GetWindowThreadProcessId($h, [ref]$w)
  try { $x = (Get-Process -Id $w -ErrorAction Stop).Path; return [bool]($x -and $x.StartsWith($ownRoot, [StringComparison]::OrdinalIgnoreCase)) } catch { return $false }
}
$looked = [IntPtr]::Zero
$fgPid = ''
$fgTitle = ''
try {
  $fg = [KkdFg]::GetForegroundWindow()
  if (-not [KkdFg]::Viewable($fg) -or (Test-Own $fg)) {
    # Always-on-top windows (a player, a widget) sit above everything: an ordinary window goes first.
    $fg = [IntPtr]::Zero; $onTop = [IntPtr]::Zero
    $h = [KkdFg]::GetTopWindow([IntPtr]::Zero)
    for ($i = 0; $i -lt 2000 -and $h -ne [IntPtr]::Zero; $i++) {
      if ([KkdFg]::Viewable($h) -and -not (Test-Own $h)) {
        if (-not [KkdFg]::TopMost($h)) { $fg = $h; break }
        if ($onTop -eq [IntPtr]::Zero) { $onTop = $h }
      }
      $h = [KkdFg]::GetWindow($h, 2)
    }
    if ($fg -eq [IntPtr]::Zero) { $fg = $onTop }
  }
  $looked = $fg
  if ($fg -ne [IntPtr]::Zero) {
    $sb = New-Object System.Text.StringBuilder 512
    [void][KkdFg]::GetWindowText($fg, $sb, $sb.Capacity)
    $p = 0
    [void][KkdFg]::GetWindowThreadProcessId($fg, [ref]$p)
    $fgPid = [string]$p
    $fgTitle = ($sb.ToString() -replace '\s', ' ')
  }
} catch { }
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
  $bitmap.Save(${psQuote(target)}, [System.Drawing.Imaging.ImageFormat]::Png)
  try {
    $r = New-Object KkdFg+RECT
    if ($looked -ne [IntPtr]::Zero -and [KkdFg]::GetWindowRect($looked, [ref]$r)) {
      $area = [System.Drawing.Rectangle]::Intersect([System.Drawing.Rectangle]::FromLTRB($r.L, $r.T, $r.R, $r.B), $bounds)
      if ($area.Width -gt 40 -and $area.Height -gt 40) {
        $area.Offset(-$bounds.Left, -$bounds.Top)
        $part = $bitmap.Clone($area, $bitmap.PixelFormat)
        try { $part.Save(${psQuote(windowFile)}, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $part.Dispose() }
      }
    }
  } catch { }
  Write-Output ("$($bounds.Width)x$($bounds.Height)" + [char]9 + $fgPid + [char]9 + $fgTitle)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}
`;
    const result = await run(script, { maxOutputChars: 4_000, timeoutMs: 30_000 });
    if (!result.succeeded) {
      return failure(result.output || 'the screen capture failed', 'computer_capture_failed');
    }
    if (!fs.existsSync(target)) {
      return failure('the screen capture reported success but no file was written', 'computer_capture_missing');
    }
    const capturedAtMs = Date.now();
    const bytes = fs.statSync(target).size;
    const digest = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
    // The script prints "<width>x<height>\t<pid>\t<title>" of the window in front at capture; a stub or an old script may print only the size.
    const [sizePart, fgPidRaw, ...fgTitleParts] = result.output.trim().split('\t');
    const size = (sizePart ?? '').trim() || 'unknown size';
    const fgPid = Number.parseInt(fgPidRaw ?? '', 10);
    const foreground = Number.isInteger(fgPid) && fgPid > 0 ? { pid: fgPid, title: fgTitleParts.join(' ').trim() } : null;
    const capturedAt = new Date(capturedAtMs).toISOString();
    const grounding = foreground
      ? `Captured at ${capturedAt}. Window in front at capture: "${foreground.title || '(untitled)'}" (pid ${foreground.pid}).`
      : `Captured at ${capturedAt}. Window in front at capture: not identified.`;
    const head = `Captured the Windows desktop: ${target} (${bytes} bytes, ${size}, sha256 ${digest}). ${grounding}`;
    const callArgs = (call.arguments ?? {}) as Record<string, unknown>;
    const question = typeof callArgs.question === 'string' ? callArgs.question.trim().slice(0, 500) : '';
    // The model may name the window the user means (part of its title). The picture is read only when that window was the one in front.
    const expectedWindow = typeof callArgs.expect_window === 'string' ? callArgs.expect_window.trim().slice(0, 120) : '';
    const windowMatched: boolean | null = expectedWindow ? (foreground ? foreground.title.toLowerCase().includes(expectedWindow.toLowerCase()) : false) : null;
    // Capturing and understanding are separate steps with separate receipts. The user asked for the second only when the
    // model passed their question; the reading happens on this PC and its result is reported as it is, failure included.
    let inspected: { model: string; text: string } | null = null;
    let notInspected = 'the user did not ask what is on the screen, so no model read it';
    let readAfterMs: number | undefined;
    // A question is about the window in front unless the model says it is about the whole screen. Without that window's own
    // picture nothing is read: the whole screen would answer from windows the question is not about.
    const readWindow = Boolean(question && callArgs.area !== 'screen');
    if (question) {
      if (!options.inspectImage) notInspected = 'this build has no image reader configured';
      else if (windowMatched === false) {
        notInspected = foreground
          ? `the window in front at capture was "${foreground.title || '(untitled)'}", not "${expectedWindow}", so the picture was not sent to the vision model and nothing on it is known; bring that window to the front (the user does that) and capture again`
          : `the window in front at capture could not be identified, so it could not be checked against "${expectedWindow}" and the picture was not sent to the vision model`;
      } else if (readWindow && !(foreground && fs.existsSync(windowFile))) {
        notInspected = `${foreground ? `the window in front ("${foreground.title || '(untitled)'}") could not be cut out of the capture` : 'no window in front of the user could be identified (all may be minimized)'}, so no picture was sent to the vision model. Tell the user that; read the whole screen (area "screen") only if they ask about the whole screen`;
      } else {
        // The Stop key ends the observation before the picture is handed to the model, and aborts the request once it is running.
        const before = await control.checkpoint(startEpoch);
        if (before.kind !== 'ok') fs.rmSync(windowFile, { force: true });
        if (before.kind === 'stopped') return failure(`NOT DONE: ${STOPPED_BY_USER}. The capture was saved at ${target}; no model read it.`, 'operator_stopped');
        if (before.kind === 'pause_timeout') return failure(`NOT DONE: ${PAUSED_BY_USER}. The capture was saved at ${target}; no model read it.`, 'operator_paused');
        readAfterMs = Date.now() - capturedAtMs;
        const read = await options.inspectImage({ kind: 'screenshot', path: readWindow ? windowFile : target, question: readWindow ? `${question}\n(The picture is one window: "${foreground?.title || 'untitled'}".)` : question, signal: control.linkSignal() });
        if (read.ok) inspected = { model: read.model, text: read.text };
        else notInspected = read.reason;
      }
    }
    fs.rmSync(windowFile, { force: true });
    return {
      status: 'succeeded',
      exitCode: 0,
      output: inspected
        ? `${head} Read on this PC by the local vision model ${inspected.model} (nothing was sent off this PC; the picture was handed to the model ${readAfterMs ?? 0} ms after the capture). It read ${readWindow ? 'only the window in front, not the rest of the screen' : 'the whole screen'}. What it reports is visible${readWindow ? ' in that window' : ' on the screen'}:
${inspected.text}
${SCREENSHOT_CONTENTS_NOTE}`
        : `${head} ${NOT_INSPECTED_NOTE} Reason: ${notInspected}. ${SCREENSHOT_CONTENTS_NOTE}`,
      resultCategory: inspected ? 'computer_desktop_captured_and_inspected' : 'computer_desktop_captured',
      normalizedArguments: {
        path: target, bytes, sha256: digest, inspected: Boolean(inspected), capturedAt,
        ...(foreground ? { foregroundTitle: foreground.title, foregroundPid: foreground.pid } : {}),
        ...(expectedWindow ? { expectedWindow, windowMatched } : {}),
        ...(readAfterMs !== undefined ? { readAfterMs, readArea: readWindow ? 'window' : 'screen' } : {}),
        ...(inspected ? { inspectedBy: inspected.model } : {}),
      },
    };
  }

  async function act(call: ModelToolCall): Promise<ToolExecutionResult> {
    const a = (call.arguments ?? {}) as Record<string, unknown>;
    const action = String(a.action ?? '');
    const windowTitle = String(a.window ?? '').trim();
    if (!['click', 'set_text', 'type', 'key', 'read'].includes(action)) return failure('NOT DONE: action must be one of read, click, type, set_text, key', 'invalid_arguments');
    if (!windowTitle) return failure('NOT DONE: window (part of the target window title) is required', 'invalid_arguments');
    if (action === 'click' && !String(a.element ?? '').trim()) return failure('NOT DONE: click needs the element name', 'invalid_arguments');
    // Operating an app is not rearranging the person's desktop (Qwen4 run v3b, 2026-12-14: it minimized the owner's Claude
    // window to see Paint). The frame buttons only resize a window; a dialog's Close/Cancel stays allowed.
    if (action === 'click' && /^\s*(?:minimi[sz]e|maximi[sz]e|restore(?:\s+down)?)\s*$/i.test(String(a.element ?? ''))) {
      return failure(`NOT DONE: Pandesh does not minimize, maximize or restore windows (asked: "${String(a.element)}" in "${windowTitle}"). Leave the person's windows as they are; to work in an app, bring it forward with operate_open_app or act on it directly.`, 'window_frame_refused');
    }
    if ((action === 'type' || action === 'key' || action === 'set_text') && typeof a.text !== 'string') return failure('NOT DONE: text is required', 'invalid_arguments');
    // The user's own Stop / Pause keys are never pressed by the model (Win+R / Win+S / Win+Q cannot be sent by SendKeys at all).
    if (action === 'key') {
      const reserved = sendKeysChordRefusal(String(a.text));
      if (reserved) return failure(`NOT DONE: ${reserved}`, 'operator_chord_refused');
    }
    const never = neverInTheirWindow(a);
    if (never) return failure(never, 'desktop_act_never');
    // Stop and Pause: a stopped or paused call does not start its step (one step per call, so this is the step boundary).
    const startEpoch = control.currentEpoch;
    const cp = await control.checkpoint(startEpoch);
    if (cp.kind === 'stopped') return failure(`NOT DONE: ${STOPPED_BY_USER}`, 'operator_stopped');
    if (cp.kind === 'pause_timeout') return failure(`NOT DONE: ${PAUSED_BY_USER}`, 'operator_paused');
    if (cp.resumed) {
      // After a pause the screen may have changed: read the window again first so a click never lands on stale content.
      await run(`$Action = 'read'\n$Window = ${psQuote(windowTitle)}\n$Element = ''\n$Text = ''\n$Replace = 'false'\n$OwnPids = @(${[process.pid, process.ppid].filter((p) => Number.isInteger(p) && p > 0).join(', ')})\n${DESKTOP_ACT_SCRIPT}`, { maxOutputChars: 4_000, timeoutMs: 30_000 });
      control.markFreshRead();
    }
    const header = [
      `$Action = ${psQuote(action)}`,
      `$Window = ${psQuote(windowTitle)}`,
      `$Element = ${psQuote(String(a.element ?? ''))}`,
      `$Text = ${psQuote(String(a.text ?? ''))}`,
      `$Replace = ${psQuote(a.replace === true ? 'true' : 'false')}`,
      `$Never = ${psQuote(NEVER_CLICKED)}`,
      `$Unsaved = ${psQuote(UNSAVED_QUESTION)}`,
      `$OtherWays = @(${OTHER_WAYS.map((o) => `,@(${psQuote(o.process)}, ${psQuote(o.say)})`).join('; ')})`,
      // Core and the app that started it (the Pandesh desktop): their windows are never operated (see the script).
      `$OwnPids = @(${[process.pid, process.ppid].filter((p) => Number.isInteger(p) && p > 0).join(', ')})`,
    ].join(String.fromCharCode(10));
    const result = await run(`${header}${String.fromCharCode(10)}${DESKTOP_ACT_SCRIPT}`, { maxOutputChars: 4_000, timeoutMs: 30_000 });
    const out = result.output.trim();
    if (!result.succeeded || out.startsWith('NOT DONE')) return failure(out || 'the desktop action failed', 'computer_act_failed');
    return { status: 'succeeded', exitCode: 0, output: `${out}. Done through Windows UI Automation; confirm the effect from the window itself with desktop_act action read (then a screenshot with a question if that is not enough) before telling the user it worked.`, resultCategory: 'computer_acted', normalizedArguments: { action, window: windowTitle, element: String(a.element ?? '') } };
  }

  return {
    id: 'computer-use',
    definitions: () => [
      {
        name: 'desktop_screenshot',
        description: 'Capture the real Windows desktop (every visible window, nothing filtered) as a PNG on this PC and return its path, size and SHA-256. Pass `question` (their own ask, e.g. what they are looking at, what is on their screen or to analyze it) and a vision model on this PC reads the capture and reports what it sees; without `question` the image is only saved and not read. Nothing is sent off this PC. Changes nothing, but asks the user first every time. Only when the user asks for a screenshot of their screen; never to find out what Pandesh itself shows.',
        parameters: { type: 'object', properties: { question: { type: 'string', description: 'What the user wants to know about the screen. Set it only when they asked what is on the screen or to analyze it; it makes a vision model on this PC read the capture.' }, area: { type: 'string', enum: ['window', 'screen'], description: 'What to read: window (default) is only the window in front of the user, Pandesh\'s own windows not counted; screen is everything on all monitors, for a question about the whole screen or several windows.' }, expect_window: { type: 'string', description: 'Part of the title of the window the user means (for example "Notepad"). Set it with `question` when the answer is about one named window: the capture is read only if that window was in front, otherwise the result says which window was.' } }, required: [] },
      },
      {
        name: 'desktop_windows_list',
        description: 'List the visible top-level Windows windows (title and owning process id). Changes nothing, but asks the user first every time. Only when the user asks which apps or windows are open; never to find out what Pandesh itself shows.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      {
        name: 'desktop_act',
        description: 'Work in a window that is already open on the screen, also one the user opened: read its controls, click one by its name, type, set a field or press a key, through Windows UI Automation. `window` is part of the window title and must match exactly one window. Read it first: that gives the names of the controls. Read it again after a change, before you say it worked. The user is asked once for the window; sending, buying, deleting and Enter are asked for each time. Never done here: closing a window, tab or app, throwing away unsaved work, replacing the text of a document, the clipboard, passwords. The browser and command windows of the user are only read. Cannot reach apps running as administrator.',
        parameters: { type: 'object', properties: { action: { type: 'string', enum: ['read', 'click', 'type', 'set_text', 'key'] }, window: { type: 'string', description: 'Part of the title of the window.' }, element: { type: 'string', description: 'Name or automation id of the control, as read shows it (click; also where to type or set text).' }, text: { type: 'string', description: 'type and set_text: the text. key: {ENTER}, {TAB}, {ESC}, {UP}, {DOWN}, {LEFT}, {RIGHT}, {HOME}, {END}, or ^s, ^f, ^n, ^z, ^{END} (^ is Ctrl).' }, replace: { type: 'boolean', description: 'set_text: overwrite what a one-line field holds. Only when the user asked for that.' } }, required: ['action', 'window'] },
      },
    ],
    // These tools read or drive the person's whole screen: consequential, so dispatch asks before every call and no Auto grant covers it.
    classify: () => 'consequential',
    // Closing a window or throwing work away is refused before a card is shown: a card does not override whose it is.
    precheck: (toolName: string, args: Record<string, unknown>) => (toolName === 'desktop_act' ? neverInTheirWindow(args ?? {}) : null),
    // A screen read or a click describes one moment: an identical second call runs again (own card), never the stored result.
    replayable: () => false,
    health: () => ({
      state: process.platform === 'win32' ? 'available' : 'unavailable',
      reason: process.platform === 'win32' ? undefined : 'the Windows computer surface is Windows-only',
      checkedAt: new Date().toISOString(),
    }),
    run: async (call) => {
      switch (call.name) {
        case 'desktop_screenshot': return screenshot(call);
        case 'desktop_windows_list': return listWindows();
        case 'desktop_act': return act(call);
        default: return Promise.resolve(failure(`unknown tool '${call.name}'`, 'invalid_arguments'));
      }
    },
  };
}
