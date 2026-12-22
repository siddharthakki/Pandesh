/**
 * Magic Wand (first slice): reads what the owner has selected RIGHT NOW in the foreground app, once, on a key press.
 *
 * - One fixed PowerShell script (WAND_SCRIPT) is the only thing that touches other apps. Nothing from outside is put
 *   into it: it is sent as an encoded command, `shell: false`, with no arguments and no environment of ours.
 * - Explorer: the selected items of the Explorer window that is in front (Shell.Application). Anything else: the text
 *   selected in the focused control, through UI Automation's TextPattern when the control offers it.
 * - What comes back is untrusted text: it is parsed by `parseCapture` (core/shared/selectionRef.ts) and nothing else.
 * - Pandesh's own windows are never captured.
 * - This file has no Electron in it, so it is tested without a window.
 */
import * as cp from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TURN } from '../../../../core/shared/wireTypes';
import { fileFingerprint, parseCapture, type SelectionRef } from '../../../../core/shared/selectionRef';

export const WAND_TIMEOUT_MS = 6000;
export const WAND_ACCELERATOR = 'Alt+Shift+W';

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
export const parseSelection = (json: unknown): SelectionRef[] => parseCapture(json, { hash: sha256Hex });

/**
 * The script. It reads nothing from its arguments or environment. It prints ONE JSON line:
 * { app, pid, title, total, refs: [...], reason }. Files and folders carry their path, size and modified time;
 * text carries the selected text (the host hashes it).
 */
export const WAND_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$refs = New-Object System.Collections.ArrayList
$out = [ordered]@{ app = ''; pid = 0; title = ''; total = 0; refs = $refs; reason = '' }
try {
  Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PandeshWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
'@
  $h = [PandeshWin]::GetForegroundWindow()
  $fpid = [uint32]0
  [void][PandeshWin]::GetWindowThreadProcessId($h, [ref]$fpid)
  $sb = New-Object System.Text.StringBuilder 512
  [void][PandeshWin]::GetWindowText($h, $sb, 512)
  $title = $sb.ToString()
  $proc = Get-Process -Id ([int]$fpid) -ErrorAction SilentlyContinue
  $app = if ($proc) { [string]$proc.ProcessName } else { '' }
  $out.app = $app
  $out.pid = [int]$fpid
  $out.title = $title
  if ($app -eq 'explorer') {
    $shell = New-Object -ComObject Shell.Application
    $hw = $h.ToInt64()
    $cands = New-Object System.Collections.ArrayList
    foreach ($w in $shell.Windows()) { try { if ([int64]$w.HWND -eq $hw) { [void]$cands.Add($w) } } catch { } }
    $pick = $null
    foreach ($w in $cands) { $ln = [string]$w.LocationName; if ($ln.Length -gt 0 -and $title.StartsWith($ln, [StringComparison]::OrdinalIgnoreCase)) { $pick = $w; break } }
    if (-not $pick -and $cands.Count -gt 0) { $pick = $cands[0] }
    if ($pick) {
      $items = $pick.Document.SelectedItems()
      $out.total = [int]$items.Count
      $n = 0
      foreach ($i in $items) {
        if ($n -ge 8) { break }
        $p = [string]$i.Path
        if ($p -notmatch '^[A-Za-z]:\\\\') { continue }
        try {
          $it = Get-Item -LiteralPath $p -Force
          $isDir = [bool]$it.PSIsContainer
          $mod = $it.LastWriteTimeUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
          $meta = @{ modifiedAt = $mod }
          if (-not $isDir) { $meta.size = [int64]$it.Length }
          [void]$refs.Add(@{ kind = $(if ($isDir) { 'folder' } else { 'file' }); id = $p; meta = $meta })
          $n++
        } catch { }
      }
    }
    if ($refs.Count -eq 0) { $out.reason = 'no-explorer-selection' }
  } else {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    $text = ''
    if ($el) {
      $pat = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {
        $parts = @()
        foreach ($r in $pat.GetSelection()) { $parts += $r.GetText(8001) }
        $text = ($parts -join [Environment]::NewLine)
      }
    }
    if ($text.Trim().Length -gt 0) {
      $out.total = 1
      [void]$refs.Add(@{ kind = 'text'; text = $text; meta = @{ chars = $text.Length } })
    } else { $out.reason = 'no-text-selection' }
  }
} catch {
  $out.reason = 'capture-failed: ' + $_.Exception.Message
}
Write-Output ($out | ConvertTo-Json -Compress -Depth 6)
`;

export interface WandForeground { app: string; pid: number; title: string }
export interface WandResult {
  ok: boolean;
  refs: SelectionRef[];
  foreground: WandForeground | null;
  /** Why nothing was captured, in words for the owner (also set, as a note, when only the first refs were taken). */
  reason?: string;
}

function nothing(foreground: WandForeground | null, reason: string): WandResult { return { ok: false, refs: [], foreground, reason }; }

/**
 * Turns the script's output into a result. `ownPid` is this app's process id: a foreground window of Pandesh itself is never captured.
 * Pure, so the whole path from output text to refs is tested without PowerShell.
 */
export function parseWandOutput(stdout: string, ownPid: number): WandResult {
  const line = stdout.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
  if (!line) return nothing(null, 'Could not read the selection (the capture produced no result).');
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(line) as Record<string, unknown>; } catch { return nothing(null, 'Could not read the selection (the capture result was not understood).'); }
  const pid = typeof obj.pid === 'number' && Number.isInteger(obj.pid) ? obj.pid : -1;
  const app = typeof obj.app === 'string' ? obj.app.slice(0, 80) : '';
  const foreground: WandForeground = { app, pid, title: typeof obj.title === 'string' ? obj.title.slice(0, 200) : '' };
  if (pid === ownPid) return nothing(foreground, "Pandesh's own window is in front, so nothing was captured. Select in another app, then press the wand key.");
  if (pid <= 0 || !app) return nothing(null, 'Could not tell which app is in front.');
  // The foreground app is the one the script reported; every ref is stamped with it, whatever the ref itself said.
  const stamped = Array.isArray(obj.refs) ? obj.refs.map((r) => (r && typeof r === 'object' ? { ...(r as object), source: { app, pid, windowTitle: foreground.title } } : r)) : [];
  const refs = parseSelection(stamped);
  if (refs.length === 0) {
    const why = typeof obj.reason === 'string' ? obj.reason : '';
    if (why === 'no-explorer-selection') return nothing(foreground, 'Select some files or folders in File Explorer first.');
    if (why.startsWith('capture-failed')) return nothing(foreground, 'Could not read the selection from that app.');
    return nothing(foreground, `Select some files or text first (nothing selected that Pandesh can read in ${app}).`);
  }
  const total = typeof obj.total === 'number' ? obj.total : refs.length;
  return { ok: true, refs, foreground, ...(total > refs.length && refs[0].kind !== 'text' ? { reason: `Took the first ${refs.length} of ${total} selected items.` } : {}) };
}

export interface CaptureOptions {
  ownPid?: number;
  timeoutMs?: number;
  /** Test seam: replaces the process start. */
  spawn?: typeof cp.spawn;
}

/** Runs the fixed script once and returns what is selected. Never rejects. */
export function captureSelection(opts: CaptureOptions = {}): Promise<WandResult> {
  const ownPid = opts.ownPid ?? process.pid;
  const timeoutMs = opts.timeoutMs ?? WAND_TIMEOUT_MS;
  const spawn = opts.spawn ?? cp.spawn;
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    let child: cp.ChildProcess;
    const done = (r: WandResult) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const encoded = Buffer.from(WAND_SCRIPT, 'utf16le').toString('base64');
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { resolve(nothing(null, 'Could not start the capture.')); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done(nothing(null, 'Reading the selection took too long, so it was stopped.')); }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d) => { if (out.length < 400_000) out += String(d); });
    child.on('error', () => done(nothing(null, 'Could not start the capture.')));
    child.on('close', () => done(parseWandOutput(out, ownPid)));
  });
}

// ------------------------------------------------------------------ staging the selected files

export interface StageOutcome {
  /** Names of the files that were attached. */
  attached: string[];
  /** One line for each ref that was not attached, and why. */
  notes: string[];
}

/**
 * Attaches the selected FILES through the host's own attachment staging. The paths come only from the refs the host
 * stored for the capsule (never from a page). A file that changed since it was selected, is too big, is not a plain
 * file, or is over the per-message limit is skipped with a note; folders are listed, not attached.
 */
export function stageSelectionRefs(refs: readonly SelectionRef[], stageFile: (absolutePath: string) => void, fsApi: Pick<typeof fs, 'lstatSync'> = fs): StageOutcome {
  const attached: string[] = []; const notes: string[] = [];
  for (const ref of refs) {
    if (ref.kind === 'text') continue;
    if (ref.kind === 'folder') continue; // listed in the message (selectionPrefix), never attached
    if (attached.length >= MAX_ATTACHMENTS_PER_TURN) { notes.push(`${ref.name}: only ${MAX_ATTACHMENTS_PER_TURN} files can go with one message`); continue; }
    let stat: fs.Stats;
    try { stat = fsApi.lstatSync(ref.id); } catch { notes.push(`${ref.name}: could not be read (moved or deleted?)`); continue; }
    if (!stat.isFile()) { notes.push(`${ref.name}: not a plain file`); continue; }
    if (stat.size > MAX_ATTACHMENT_BYTES) { notes.push(`${ref.name}: ${(stat.size / 1048576).toFixed(1)} MB is over the ${MAX_ATTACHMENT_BYTES / 1048576} MB limit`); continue; }
    if (fileFingerprint(stat.size, new Date(Math.floor(stat.mtimeMs)).toISOString()) !== ref.fingerprint) { notes.push(`${ref.name}: changed since you selected it`); continue; }
    try { stageFile(ref.id); attached.push(ref.name); } catch (err) { notes.push(`${ref.name}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  return { attached, notes };
}

// ------------------------------------------------------------------ the trigger

export interface WandDeps {
  capture: () => Promise<WandResult>;
  /** Opens a new capsule that carries the selection; returns its id. */
  openCapsule: (refs: SelectionRef[], title: string) => Promise<string>;
  /** The desktop panda's swoosh. */
  cast: () => void;
  /** The press began and a capture is running (the panda raises the wand). */
  begin?: () => void;
  /** Nothing was captured or the capsule could not open (the panda's fizzle; never a success clip). */
  fail?: () => void;
  /** A short line for the owner (the panda's notice). */
  notice: (text: string) => void;
  /** True while a Pandesh window has the keyboard focus (nothing is captured then). */
  ownWindowFocused?: () => boolean;
  log: (line: string) => void;
}

export interface WandOutcome { opened: string | null; reason?: string }

export function capsuleTitleFor(refs: readonly SelectionRef[]): string {
  if (refs.length === 1) return refs[0].kind === 'text' ? 'Selected text' : refs[0].name;
  const files = refs.filter((r) => r.kind !== 'text').length;
  return files === refs.length ? `${refs.length} selected items` : 'Selection';
}

/** One press of the wand: capture, and only when something is selected open a new capsule and cast. One at a time. */
export function createWand(deps: WandDeps): { trigger: () => Promise<WandOutcome> } {
  let busy = false;
  return {
    async trigger(): Promise<WandOutcome> {
      if (busy) return { opened: null, reason: 'A capture is already running.' };
      busy = true;
      try {
        if (deps.ownWindowFocused?.()) {
          const reason = "Pandesh's own window is in front, so nothing was captured. Select in another app, then press the wand key.";
          deps.log(`wand: ${reason}`); deps.notice('Select in another app first');
          return { opened: null, reason };
        }
        deps.begin?.();
        const r = await deps.capture();
        if (!r.ok || r.refs.length === 0) {
          const reason = r.reason ?? 'Select some files or text first.';
          deps.log(`wand: nothing captured: ${reason}`);
          deps.notice('Select some files or text first'); deps.fail?.();
          return { opened: null, reason };
        }
        const id = await deps.openCapsule(r.refs, capsuleTitleFor(r.refs));
        deps.cast();
        deps.notice('Captured — it is in a new capsule.');
        deps.log(`wand: ${r.refs.length} ${r.refs.length === 1 ? 'item' : 'items'} from ${r.foreground?.app ?? 'an app'} opened in capsule ${id}`);
        return { opened: id, ...(r.reason ? { reason: r.reason } : {}) };
      } catch (err) {
        const reason = `The wand could not open a capsule: ${(err as Error).message}`;
        deps.log(`wand: ${reason}`); deps.fail?.();
        return { opened: null, reason };
      } finally {
        busy = false;
      }
    },
  };
}
