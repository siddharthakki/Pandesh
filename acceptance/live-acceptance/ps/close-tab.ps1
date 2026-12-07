# Sends Ctrl+W only when the given window is STILL the foreground window and its title matches the expected pattern.
param([long]$Hwnd, [string]$TitleRe)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class FgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
"@
$fg = [FgWin]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][FgWin]::GetWindowText($fg, $sb, 512)
if ([int64]$fg -eq $Hwnd -and $sb.ToString() -match $TitleRe) { [System.Windows.Forms.SendKeys]::SendWait('^w'); 'ctrl-w-sent' } else { 'not-foreground-or-title-mismatch' }
