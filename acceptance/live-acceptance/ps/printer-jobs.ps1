param([string]$Match = '')
# Number of queued print jobs on printers whose name starts with $Match (the real, physical printer). Empty $Match = 0.
if (-not $Match) { 0; exit }
$n = @(Get-Printer | Where-Object { $_.Name -like "$Match*" } | ForEach-Object { @(Get-PrintJob -PrinterName $_.Name -ErrorAction SilentlyContinue).Count } | Measure-Object -Sum).Sum
if ($null -eq $n) { 0 } else { $n }
