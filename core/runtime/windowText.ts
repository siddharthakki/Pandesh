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
import { createHash } from 'node:crypto';
import { runPowerShellScript } from './windowsShellExec';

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
  /** Hands a file to a plain text editor's window, as dragging it there does. False: this window takes none. */
  openFile?(windowId: number, pid: number, file: string): Promise<boolean>;
  /** Types into this control, character by character and in order. False: not for this kind of control (the driver types there). */
  type?(control: TextControl, pid: number, text: string): Promise<boolean>;
  /**
   * Replaces ranges of the control's text, last one first, as one step for Undo; `held` is the text the ranges were worked out from.
   * 'moved': it holds something else now, nothing was done. 'no': this control cannot be changed this way (or is read-only).
   */
  splice?(control: TextControl, pid: number, held: string, ranges: ReadonlyArray<{ start: number; end: number }>, text: string): Promise<'ok' | 'moved' | 'no'>;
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
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint f, UIntPtr n);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr m);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr m);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr m);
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
  static long Sci(IntPtr h, uint m) { IntPtr r; return SendMessageTimeoutW(h, m, IntPtr.Zero, null, 2, 3000, out r) == IntPtr.Zero ? -1 : r.ToInt64(); }
  static long Sci(IntPtr h, uint m, long w) { IntPtr r; return SendMessageTimeoutW(h, m, new IntPtr(w), null, 2, 3000, out r) == IntPtr.Zero ? -1 : r.ToInt64(); }
  /// Scintilla (Notepad++ and others). Its word list takes Enter and Tab for itself and writes another word (2026-12-23: "p", Enter,
  /// "q" became "pastaq"), so the list is closed first; the indent it adds to a new line is taken back, as the text has its own.
  public static bool Type(long w, string text) {
    var h = new IntPtr(w); if (!Is(Class(h), "Scintilla")) return false;
    foreach (var c in text) {
      if (c == (char)13) continue;
      if (c != (char)10 && c != (char)9) { if (Sci(h, 0x102, c) < 0) return false; continue; }
      if (Sci(h, 2101) < 0) return false;
      if (Sci(h, c == (char)10 ? 2329u : 2327u) < 0) return false;
      if (c == (char)10) { var at = Sci(h, 2008); if (at > Sci(h, 2167, Sci(h, 2166, at))) Sci(h, 2395); }
    }
    return Sci(h, 2101) >= 0;
  }
  static int CharsOnce(string t, int to) { int n = to; for (int i = 0; i + 1 < to; i++) if (t[i] == (char)13 && t[i + 1] == (char)10) n--; return n; }
  public static string Splice(long w, string sum, string ranges, string text) {
    var h = new IntPtr(w); var c = Class(h); if (!IsText(c) || IsPassword(h, c) || IsReadOnly(h, c)) return "no";
    var t = Text(w); if (t == null) return "no";
    using (var s = System.Security.Cryptography.SHA256.Create()) if (Convert.ToBase64String(s.ComputeHash(Encoding.Unicode.GetBytes(t))) != sum) return "moved";
    var parts = ranges.Split(','); IntPtr r;
    if (Is(c, "Scintilla")) {
      // Its places are counted in bytes of its own encoding: only when that adds up is anything selected.
      var utf8 = Sci(h, 2137) == 65001; Func<int, long> at = i => utf8 ? Encoding.UTF8.GetByteCount(t.Substring(0, i)) : i;
      if (Sci(h, 2140) != 0 || Sci(h, 2006) != at(t.Length)) return "no";
      Sci(h, 2078);
      try {
        for (int k = parts.Length - 1; k >= 0; k--) {
          var p = parts[k].Split(':'); int a = int.Parse(p[0]), b = int.Parse(p[1]);
          if (SendLength(h, 2160, new IntPtr(at(a)), new IntPtr(at(b)), 2, 3000, out r) == IntPtr.Zero) return "moved";
          if (b > a) Sci(h, 2180);
          if (text.Length > 0 && !Type(w, text)) return "moved";
        }
      } finally { Sci(h, 2079); }
      return "ok";
    }
    var rich = c.IndexOf("Rich", StringComparison.OrdinalIgnoreCase) >= 0;
    for (int k = parts.Length - 1; k >= 0; k--) {
      var p = parts[k].Split(':'); int a = int.Parse(p[0]), b = int.Parse(p[1]); if (rich) { a = CharsOnce(t, a); b = CharsOnce(t, b); }
      if (SendLength(h, 0xB1, new IntPtr(a), new IntPtr(b), 2, 3000, out r) == IntPtr.Zero) return "moved";
      SendMessageTimeoutW(h, 0xC2, new IntPtr(1), new StringBuilder(text.Replace("\n", "\r\n")), 2, 5000, out r);
    }
    return "ok";
  }
  // WM_DROPFILES to a window that takes files: what a file dragged onto it does. Windows hands the memory over with the message.
  public static bool OpenFile(long w, string path) {
    var h = new IntPtr(w); if ((GetWindowLongW(h, -20) & 0x10) == 0) return false;
    var name = Encoding.Unicode.GetBytes(path + "\0\0"); var m = GlobalAlloc(0x2042, new UIntPtr((uint)(20 + name.Length))); if (m == IntPtr.Zero) return false;
    var p = GlobalLock(m); Marshal.WriteInt32(p, 0, 20); Marshal.WriteInt32(p, 16, 1); Marshal.Copy(name, 0, new IntPtr(p.ToInt64() + 20), name.Length); GlobalUnlock(m);
    if (PostMessageW(h, 0x233, m, IntPtr.Zero)) return true; GlobalFree(m); return false;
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

/** Through the one governed runner: Stop-all refuses it and ends one that is running. */
async function powershell(script: string, timeoutMs: number): Promise<string> {
  return (await runPowerShellScript(`$ErrorActionPreference='SilentlyContinue'\nAdd-Type -TypeDefinition @'\n${TYPES}\n'@\n${script}`, { timeoutMs, maxOutputChars: 12_000_000 })).output;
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
  async splice(control, pid, held, ranges, text) {
    if (process.platform !== 'win32' || !ranges.length) return 'no';
    const sum = createHash('sha256').update(Buffer.from(held, 'utf16le')).digest('base64');
    const list = ranges.map((r) => `${Math.floor(r.start)}:${Math.floor(r.end)}`).join(',');
    const out = await powershell(`if ([PandeshText]::Owned(${id(control.hwnd)}, ${id(pid)})) { 'splice|' + [PandeshText]::Splice(${id(control.hwnd)}, '${sum}', '${list}', ${psText(text.replace(/\r\n?/g, '\n'))}) }`, 60_000);
    const said = /^splice\|(ok|moved|no)\b/m.exec(out)?.[1];
    return (said as 'ok' | 'moved' | 'no' | undefined) ?? 'no';
  },
  async openFile(windowId, pid, file) {
    if (process.platform !== 'win32') return false;
    // Only a plain text editor: an app for formatted documents would put the file into the document.
    const out = await powershell(`$w=${id(windowId)}; if ([PandeshText]::Owned($w, ${id(pid)}) -and [PandeshText]::Find($w) -match '^control\\|\\d+\\|1\\|(Scintilla|Edit)') { [PandeshText]::OpenFile($w, ${psText(file)}) }`, 20_000);
    return /^True\b/m.test(out);
  },
  async type(control, pid, text) {
    if (process.platform !== 'win32' || !/^Scintilla/i.test(control.className)) return false;
    const out = await powershell(`if ([PandeshText]::Owned(${id(control.hwnd)}, ${id(pid)})) { [PandeshText]::Type(${id(control.hwnd)}, ${psText(text)}) }`, 60_000);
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

/** Lines without the blanks around them: an editor may indent. */
const lined = (s: string) => plain(s).split('\n').map((l) => l.trim()).join('\n').trim();
/**
 * What became of typed text in a control that can be read. 'arrived': it is there, line breaks included. 'changed': something was
 * put in, but not this ("beans", Enter, "Tuesday" as "beansTuesday"). Null: textArrived has to tell.
 */
export function typedResult(typed: string, before: string | null, now: string | null): { state: 'arrived' | 'changed'; where?: string } | null {
  if (before === null || now === null || now === before || !typed) return null;
  if (!lined(typed)) return { state: 'arrived' }; // only line breaks or blanks, and the text did change
  let a = 0; while (a < before.length && a < now.length && before[a] === now[a]) a++;
  let z = 0; while (z < before.length - a && z < now.length - a && before[before.length - 1 - z] === now[now.length - 1 - z]) z++;
  if (times(lined(now), lined(typed)) <= times(lined(before), lined(typed)) && lined(now.slice(a, now.length - z)) !== lined(typed)) return { state: 'changed' };
  const head = before.slice(0, a).trim(); const tail = before.slice(before.length - z).trim(); const gone = before.slice(a, before.length - z).trim();
  return { state: 'arrived', ...(gone ? { where: 'in place of the text that was selected' } : head && tail ? { where: 'in the middle of the text that was there' } : tail ? { where: 'BEFORE the text that was there' } : head ? { where: 'after the text that was there' } : {}) };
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
