# Resizes PNG files in place so their longest side is at most -Max pixels (Windows, System.Drawing).
#   powershell -NoProfile -File resize-png.ps1 -Max 512 a.png b.png ...
param([int]$Max = 512, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Files)
Add-Type -AssemblyName System.Drawing
foreach ($f in $Files) {
  $img = [System.Drawing.Image]::FromFile($f)
  $w = $img.Width; $h = $img.Height
  if ([Math]::Max($w, $h) -le $Max) { $img.Dispose(); continue }
  $k = $Max / [Math]::Max($w, $h)
  $bmp = New-Object System.Drawing.Bitmap ([int]($w * $k)), ([int]($h * $k))
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $bmp.Width, $bmp.Height)
  $g.Dispose(); $img.Dispose()
  $bmp.Save($f, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
