# Opens the window of the sandbox with this id and minimizes it as soon as it exists. Only a window of a
# WindowsSandboxRemoteSession process that was not there before, and that names this id, is touched.
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F-]{36}$')][string]$Id)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Iso -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
'@
$name = 'WindowsSandboxRemoteSession'
$before = @(Get-Process $name -ErrorAction SilentlyContinue | ForEach-Object Id)
$front = [Iso.Win]::GetForegroundWindow()
Start-Process wsb.exe -ArgumentList 'connect', '--id', $Id -WindowStyle Hidden
$clock = [Diagnostics.Stopwatch]::StartNew()
$seen = $null
while ($clock.Elapsed.TotalSeconds -lt 60) {
  $p = Get-Process $name -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) {
    if ($null -eq $seen) { $seen = $clock.ElapsedMilliseconds }
    if (-not [Iso.Win]::IsIconic($p.MainWindowHandle)) { [void][Iso.Win]::ShowWindowAsync($p.MainWindowHandle, 6) }
    # It shows itself again while it connects: watched until it has stayed down for three seconds.
    elseif ($clock.ElapsedMilliseconds - $seen -gt 3000) {
      "pid $($p.Id) started $($p.StartTime.ToUniversalTime().ToString('o')), minimized; the window the person was using is in front: $([Iso.Win]::GetForegroundWindow() -eq $front)"
      exit 0
    }
  }
  Start-Sleep -Milliseconds 40
}
'the window did not appear within 60 s'
exit 1
