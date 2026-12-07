param([string]$Name)
(New-Object -ComObject WScript.Network).SetDefaultPrinter($Name)
