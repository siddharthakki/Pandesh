$n = @(Get-Printer | Where-Object { $_.Name -like 'Brother*' } | ForEach-Object { @(Get-PrintJob -PrinterName $_.Name -ErrorAction SilentlyContinue).Count } | Measure-Object -Sum).Sum
if ($null -eq $n) { 0 } else { $n }
