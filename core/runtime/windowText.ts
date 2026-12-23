/**
 * What Windows itself knows about a text control of one window, for the operator (operatorCapability.ts).
 *
 * Measured 2026-12-23 in the isolated desktop: the driver starts an app in the background and puts the person's window back in
 * front within a second. From then on no control of the new window has the keyboard focus, so characters sent to "the window"
 * reach its outer frame and are dropped, while the driver still answers ok (lost in every trial with another window in front).
 * Sent to the text control's own handle they arrived in every trial, without bringing the window to the front. The same holds
 * for a classic menu: clicking it in the background opens nothing; its command, sent to the window, works.
 *
 * Every call names the window AND the process it must belong to; anything else is left alone. A password field is never read
 * and never offered as a place to type.
 */
import { spawn } from 'node:child_process';

export interface TextControl {
  /** The control's own window handle: what is sent to it cannot reach any other window. */
  hwnd: number;
  className: string;
  /** Holds several lines (an editor), not a one-line field. */
  editor: boolean;
  /** What it holds now; null when it does not say. */
  text: string | null;
}
/** none: no text control and nothing in the window has the focus. other: something that is not a text control has it. */
export type TextTarget = { kind: 'control'; control: TextControl } | { kind: 'password' } | { kind: 'other' } | { kind: 'none' };

export interface WindowText {
  /** Where typed text belongs in this window: the focused text control, else its one editor. Waits up to waitMs for one to be there. */
  find(windowId: number, pid: number, waitMs: number): Promise<TextTarget | null>;
  /** The control's text as soon as it differs from `from`, else what it holds after waitMs. Null: it does not say. */
  read(control: TextControl, pid: number, from: string | null, waitMs: number): Promise<string | null>;
  /** Runs the one item of the window's classic menu bar with this name. False: no such menu, item, or more than one. */
  menuCommand(windowId: number, pid: number, item: string): Promise<boolean>;
}

const TYPES = String.raw`
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PandeshText {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] public struct Gui { public int cb; public int flags; public IntPtr active, focus, capture, menu, move, caret; public Rect rc; }
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref Gui g);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint ms, out IntPtr res);
  [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW")] static extern IntPtr SendLength(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr res);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr m);
  [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr m, int i);
  [DllImport("user32.dll")] static extern uint GetMenuItemID(IntPtr m, int i);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr m, uint i, uint f);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetMenuStringW(IntPtr m, uint i, StringBuilder s, int n, uint f);
  static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassNameW(h, s, 128); return s.ToString(); }
  static bool Is(string c, params string[] starts) { foreach (var x in starts) if (c.StartsWith(x, StringComparison.OrdinalIgnoreCase)) return true; return false; }
  static bool IsText(string c) { return Is(c, "Edit", "RichEdit", "Scintilla", "WindowsForms10.EDIT", "WindowsForms10.RichEdit"); }
  static bool IsPassword(IntPtr h, string c) { return IsText(c) && !Is(c, "Scintilla") && (GetWindowLongW(h, -16) & 0x20) != 0; }
  static bool IsEditor(IntPtr h, string c) { return Is(c, "Scintilla", "RichEdit", "WindowsForms10.RichEdit") || (GetWindowLongW(h, -16) & 0x4) != 0; }
  static bool IsReadOnly(IntPtr h, string c) { return !Is(c, "Scintilla") && (GetWindowLongW(h, -16) & 0x800) != 0; }
  public static bool Owned(long h, int pid) { uint p; GetWindowThreadProcessId(new IntPtr(h), out p); return p != 0 && p == (uint)pid; }
  public static string Text(long w) {
    var h = new IntPtr(w); if (IsPassword(h, Class(h))) return null;
    IntPtr n; if (SendLength(h, 0x000E, IntPtr.Zero, IntPtr.Zero, 2, 1500, out n) == IntPtr.Zero) return null;
    int size = Math.Min(n.ToInt32(), 4000000) + 2; var b = new StringBuilder(size); IntPtr got;
    if (SendMessageTimeoutW(h, 0x000D, new IntPtr(size), b, 2, 3000, out got) == IntPtr.Zero) return null;
    return b.ToString();
  }
  public static string Find(long w) {
    var top = new IntPtr(w); uint pid; var thread = GetWindowThreadProcessId(top, out pid);
    var g = new Gui(); g.cb = Marshal.SizeOf(typeof(Gui));
    if (GetGUIThreadInfo(thread, ref g) && g.focus != IntPtr.Zero && GetAncestor(g.focus, 2) == GetAncestor(top, 2)) {
      var c = Class(g.focus);
      if (IsPassword(g.focus, c)) return "password";
      if (IsText(c)) return Row(g.focus, c);
      if (g.focus != top) return "other";
    }
    // Nothing has the focus: the window's one editor is the document. Two or more, or only one-line fields, are not guessed.
    var editors = new List<IntPtr>();
    EnumChildWindows(top, (h, p) => { var c = Class(h); if (IsText(c) && IsWindowVisible(h) && IsWindowEnabled(h) && !IsPassword(h, c) && IsEditor(h, c) && !IsReadOnly(h, c)) { Rect r; GetWindowRect(h, out r); if (r.r - r.l > 40 && r.b - r.t > 40) editors.Add(h); } return true; }, IntPtr.Zero);
    return editors.Count == 1 ? Row(editors[0], Class(editors[0])) : "none";
  }
  static string Row(IntPtr h, string c) { return "control|" + h.ToInt64() + "|" + (IsEditor(h, c) ? 1 : 0) + "|" + c; }
  static string Label(IntPtr m, int i) { var b = new StringBuilder(256); GetMenuStringW(m, (uint)i, b, 256, 0x400); return b.ToString().Split((char)9)[0].Replace("&", "").TrimEnd('.', (char)0x2026, ' ').Trim(); }
  static void Walk(IntPtr m, string want, List<uint> hits, int depth) {
    for (int i = 0; i < GetMenuItemCount(m) && depth < 4; i++) {
      var sub = GetSubMenu(m, i); if (sub != IntPtr.Zero) { Walk(sub, want, hits, depth + 1); continue; }
      if ((GetMenuState(m, (uint)i, 0x400) & 3) == 0 && string.Equals(Label(m, i), want, StringComparison.OrdinalIgnoreCase)) hits.Add(GetMenuItemID(m, i));
    }
  }
  public static bool Command(long w, string want) {
    // A window that a dialog of its own holds back takes no command either.
    var h = new IntPtr(w); var m = GetMenu(h); if (m == IntPtr.Zero || !IsWindowEnabled(h)) return false;
    var hits = new List<uint>(); Walk(m, want, hits, 0);
    return hits.Count == 1 && PostMessageW(h, 0x111, new IntPtr(hits[0]), IntPtr.Zero);
  }
}`;

function powershell(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* it ended */ } resolve(out); }, timeoutMs);
    child.stdout.on('data', (d) => { out += String(d); });
    child.stdin.on('error', () => undefined);
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', () => { clearTimeout(timer); resolve(out); });
    // As one encoded block: standard input is read line by line, and a here-string would end early.
    const body = Buffer.from(`$ErrorActionPreference='SilentlyContinue'\nAdd-Type -TypeDefinition @'\n${TYPES}\n'@\n${script}`, 'utf16le').toString('base64');
    child.stdin.end(`Invoke-Expression ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${body}')))\n`);
  });
}

const b64 = (s: string) => Buffer.from(s, 'utf16le').toString('base64');
const fromB64 = (s: string) => Buffer.from(s, 'base64').toString('utf16le');
const id = (n: number) => { if (!Number.isInteger(n) || n <= 0) throw new Error('not a window or process id'); return String(n); };
const psText = (s: string) => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(s)}'))`;

export const nativeWindowText: WindowText = {
  async find(windowId, pid, waitMs) {
    if (process.platform !== 'win32') return null;
    const out = await powershell(`$w=${id(windowId)}; if (-not [PandeshText]::Owned($w, ${id(pid)})) { 'notours'; exit }
$c=[Diagnostics.Stopwatch]::StartNew(); do { $r=[PandeshText]::Find($w); if ($r -ne 'none') { break }; Start-Sleep -Milliseconds 100 } while ($c.ElapsedMilliseconds -lt ${Math.floor(waitMs)})
$r; if ($r -like 'control|*') { $t=[PandeshText]::Text([long]$r.Split('|')[1]); if ($t -ne $null) { 'text|' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($t)) } }`, waitMs + 20_000);
    if (/^password\b/m.test(out)) return { kind: 'password' };
    if (/^other\b/m.test(out)) return { kind: 'other' };
    if (/^none\b/m.test(out)) return { kind: 'none' };
    const m = /^control\|(\d+)\|([01])\|(.*?)\r?$/m.exec(out);
    if (!m) return null;
    const text = /^text\|([A-Za-z0-9+/=]*)/m.exec(out);
    return { kind: 'control', control: { hwnd: Number(m[1]), editor: m[2] === '1', className: m[3], text: text ? fromB64(text[1]) : null } };
  },
  async read(control, pid, from, waitMs) {
    if (process.platform !== 'win32') return null;
    const out = await powershell(`$h=${id(control.hwnd)}; if (-not [PandeshText]::Owned($h, ${id(pid)})) { exit }
$from=${psText(from ?? '')}; $c=[Diagnostics.Stopwatch]::StartNew()
do { $t=[PandeshText]::Text($h); if ($t -eq $null) { exit }; if ($t -cne $from) { break }; Start-Sleep -Milliseconds 100 } while ($c.ElapsedMilliseconds -lt ${Math.floor(waitMs)})
'text|' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($t))`, waitMs + 20_000);
    const m = /^text\|([A-Za-z0-9+/=]*)/m.exec(out);
    return m ? fromB64(m[1]) : null;
  },
  async menuCommand(windowId, pid, item) {
    if (process.platform !== 'win32') return false;
    const name = item.replace(/&/g, '').replace(/[.… ]+$/, '').trim();
    if (!name) return false;
    const out = await powershell(`if ([PandeshText]::Owned(${id(windowId)}, ${id(pid)})) { [PandeshText]::Command(${id(windowId)}, ${psText(name)}) }`, 20_000);
    return /^True\b/m.test(out);
  },
};

const plain = (s: string) => s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trimEnd();
const times = (s: string, part: string) => (part ? s.split(part).length - 1 : 0);

/**
 * Whether typed text arrived, from what the control held before and holds now. True: it changed and holds the text. False: it
 * holds exactly what it held, and the text is not in it. Null: this does not tell (unreadable, the same text was there
 * already, or it changed into something else).
 */
export function textArrived(typed: string, before: string | null, now: string | null): boolean | null {
  if (now === null || before === null) return null;
  const want = plain(typed);
  if (now !== before) return !want || plain(now).includes(want) ? true : null;
  return want && plain(now).includes(want) ? null : false;
}

/** Whether a window's tree shows the typed text (its first line) more often than before. The rest of a tree changes all the time. */
export function treeShows(typed: string, before: string, now: string): boolean {
  const head = plain(typed).trim().split('\n')[0].slice(0, 60).trim();
  return head.length >= 3 && times(now, head) > times(before, head);
}

/** The text a key puts into an editor: a single character, Enter, Tab or Space. Null: a key that inserts nothing. */
export function insertedBy(key: string): string | null {
  const k = key.trim().replace(/^\{(.+)\}$/, '$1');
  if (/^(?:enter|return)$/i.test(k)) return '\n';
  if (/^tab$/i.test(k)) return '\t';
  if (/^space(?:bar)?$/i.test(k) || key === ' ') return ' ';
  return [...k].length === 1 ? k : null;
}

/** Which of the typed texts a saved file does not hold. Null: not a text file, so it cannot be told from here. */
export function missingInFile(bytes: Buffer, typed: readonly string[]): string[] | null {
  const utf16 = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
  if (!utf16 && bytes.subarray(0, 8192).includes(0)) return null;
  const forms = utf16 ? [(bytes[0] === 0xff ? bytes : Buffer.from(bytes).swap16()).toString('utf16le')] : [bytes.toString('utf8'), bytes.toString('latin1')];
  return typed.filter((t) => !forms.some((f) => plain(f).includes(plain(t))));
}
