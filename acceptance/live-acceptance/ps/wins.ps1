[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class WinList {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static List<string> All() {
    var r = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      if (sb.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      r.Add(h.ToInt64() + "|" + pid + "|" + sb.ToString());
      return true;
    }, IntPtr.Zero);
    return r;
  }
}
"@
$names = @{}
Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }
$wins = @()
foreach ($line in [WinList]::All()) {
  $p = $line.Split('|', 3)
  $wpid = [int]$p[1]
  $wins += [pscustomobject]@{ hwnd = [int64]$p[0]; pid = $wpid; name = $names[$wpid]; title = $p[2] }
}
$procs = @($names.GetEnumerator() | ForEach-Object { [pscustomobject]@{ pid = $_.Key; name = $_.Value } })
$fg = [int64][WinList]::GetForegroundWindow()
ConvertTo-Json -InputObject ([pscustomobject]@{ fg = $fg; windows = $wins; procs = $procs }) -Compress -Depth 4
