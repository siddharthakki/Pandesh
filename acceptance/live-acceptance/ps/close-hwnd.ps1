param([long]$Hwnd)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class WinClose {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
}
"@
$h = [IntPtr]$Hwnd
if ([WinClose]::IsWindow($h)) { [void][WinClose]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); 'wm_close-posted' } else { 'gone' }
