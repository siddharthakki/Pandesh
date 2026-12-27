import { describe, expect, it } from 'vitest';
import { onlyReadsWithPowerShell } from '../domain/powershellRead';

const DIR = 'D:\\work\\shop';
const ps = (s: string) => `powershell -NoProfile -Command "${s}"`;
const reads = (s: string) => onlyReadsWithPowerShell(ps(s), DIR, (f) => /\.env\b/.test(f));

describe('a PowerShell look into the folder', () => {
  it.each([
    "Get-ChildItem 'D:\\work\\shop\\mails\\*.txt' | Sort-Object Name | ForEach-Object { Write-Output ('===== ' + $_.Name); Get-Content $_.FullName -Raw }",
    "$r='D:\\work\\shop\\replies'; (Get-ChildItem $r\\*.txt).Count; Get-Content $r\\001.txt; '-----'; Get-Content 'D:\\work\\shop\\overview.csv' -TotalCount 6; Import-Csv 'D:\\work\\shop\\overview.csv' -Delimiter ';' | Group-Object topic | Select-Object Name,Count; Import-Csv overview.csv -Delimiter ';' | Where-Object {$_.order -eq ''} | Select-Object -ExpandProperty file",
    'Get-ChildItem -Recurse -File | Measure-Object -Property Length -Sum',
    "Get-ChildItem | Select-Object Name,@{n='KB';e={$_.Length}} | Format-Table",
    "foreach ($f in Get-ChildItem *.md) { Write-Output $f.Name; Get-Content $f.FullName -TotalCount 3 }",
    "Get-ChildItem notes | Where-Object { $_.Name.StartsWith('a') } | Sort-Object Length",
    "Get-Content a.txt | Select-String 'total'",
    "if (Test-Path index.md) { Get-Content index.md } else { 'not there' }",
    "(Get-ChildItem)[0].Name",
    "$c=Get-ChildItem 'D:\\work\\shop\\code' -Name; $c.Count; $c[0..2]; $c[-3..-1]; Get-Content ('D:\\work\\shop\\code\\'+$c[134]) -TotalCount 40",
    "$f='D:\\work\\shop\\code'; $c=Get-ChildItem $f -Name; $c[129..132] | ForEach-Object { '===== '+$_; Get-Content (Join-Path $f $_) }",
    "$code=Get-ChildItem code -File | Sort-Object Name | ForEach-Object Name; $cards=Get-ChildItem cards -File | ForEach-Object { $_.Name -replace '\\.md$','' }; $missing=$code | Where-Object { $cards -notcontains $_ }; Write-Output ('missing: '+$missing.Count); $missing | Select-Object -First 10",
    "Select-String -Path 'D:\\work\\shop\\code\\01*.tsx','D:\\work\\shop\\code\\01*.ts' -Pattern '^export' | ForEach-Object { $_.Filename + ':' + $_.Line } | Out-String -Width 300",
    "Get-ChildItem | Where-Object { $_.Name -match '\\.tsx?$' -and $_.Name -notlike '..*' }",
    "$f='D:\\work\\shop\\code'; foreach($n in '015-Revenue.tsx','016-RoutineGrants.tsx'){ '===== '+$n; Get-Content (Join-Path $f $n) }",
  ])('reads: %s', (s) => { expect(reads(s)).toBe(true); });

  it.each([
    'Remove-Item a.txt', 'Get-ChildItem | Remove-Item', 'Get-ChildItem | ForEach-Object { $_.Delete() }', 'Get-ChildItem | ForEach-Object Delete', 'Get-ChildItem | % Delete', "(Get-Item a.txt).MoveTo('b.txt')", '(Get-ChildItem)[0].Delete()',
    'Get-ChildItem | ForEach-Object { $_.IsReadOnly = $true }', "Get-Content a.txt > b.txt", 'Get-Content a.txt | Out-File b.txt', 'Get-Content a.txt | Set-Content b.txt', '& calc.exe', '. .\\x.ps1', '.\\x.exe', 'python x.py', 'Invoke-Expression (Get-Content a.txt)', 'iex x', 'Start-Process x',
    "[IO.File]::Delete('a.txt')", '$env:PATH', 'Get-ChildItem env:', 'Get-ChildItem Env:\\', 'Get-ChildItem HKLM:\\', 'Get-Content $HOME\\x', 'Get-Content $PROFILE', 'if (1) {} Remove-Item a.txt', "foreach ($f in Get-ChildItem) { 'x' } Remove-Item a.txt", "$x = Remove-Item a.txt", "Get-ChildItem | Where-Object { Remove-Item $_ }", "Select-Object @{n='x';e={Remove-Item a}}",
    "$_.('Del'+'ete')()", 'Get-Item a.txt | ForEach-Object { $_.Directory.Delete() }', 'Get-Content a.txt -Wait', 'Write-Output $(Remove-Item a)', 'Write-Output \\"$(Remove-Item a)\\"', 'Write-Output \\"a | calc\\"', 'Write-Output %PATH%', 'Get-Date; curl http://x.example', 'Get-Date ^& calc', 'Get-Date # x', "Write-Output \\\"a^\\\"", 'Get-ChildItem | ForEach-Object -Process Delete',
  ])('is no read: %s', (s) => { expect(reads(s)).toBe(false); });

  it.each([
    "Get-Content 'C:\\Users\\x\\secret.txt'", 'Get-Content ..\\other\\a.txt', "Get-ChildItem 'D:\\work'", "Get-ChildItem 'D:\\work\\shop2'", 'Get-Content \\\\server\\share\\a.txt', 'Get-Content -Path:C:\\x.txt', 'Get-Content D:x.txt', "Get-Content (Join-Path 'D:\\' 'x')", "Get-Content ('.' + '.\\x')", "$a='.'; $b='.\\x'; Get-Content $a$b", "$a='.'; Get-Content \\\"$a.\\x\\\"", "$a='.'; $b='.\\x'; $c=$a+$b; Get-Content $c",
    "Import-Csv list.csv | ForEach-Object { Get-Content $_.file }", 'Get-Content list.txt | Get-ChildItem', '$rows = Get-Content list.txt; Get-ChildItem $rows', 'foreach ($f in Get-Content list.txt) { Get-Content $f }', "Get-Content ('{0}{0}/x' -f '.')", "Write-Output ('..'+'x') | Get-ChildItem", 'Get-Content .env', 'Get-Content FileSystem::C:\\x', 'Get-Content ~\\x', "$r='C:\\x'; Get-Content $r\\a.txt", "Select-String -Pattern 'x' -Path 'C:\\x\\a.txt'", "$c='x'; Get-Content ('C:\\'+$c)", "('C:\\'+'x') | Get-ChildItem", "$p='C:\\'+'x'; Get-Content $p", "$p='env:'+''; Get-ChildItem $p", "('C:\\'+'x') | ForEach-Object { Get-Content $_ }", "foreach($p in 'C:\\'+'x'){ Get-Content $p }", "$c='.\\x'; Get-Content ('.'+$c)", "$c='x'; Get-Content ('a\\'+$c+'\\..\\..\\y')", "$c=Get-Content list.txt; Get-Content ('a\\'+$c[0])", "$c='x'; Get-Content ('\\'+$c)", "$c = 'a' -replace 'a','..'; Get-Content (Join-Path b $c)", "Get-Content list.txt | ForEach-Object { Get-Content ('a\\'+$_) }", "Select-String 'x' 'C:\\x\\a.txt'", "foreach($n in '..\\a.txt'){ Get-Content (Join-Path 'x' $n) }",
  ])('leaves the folder, or may: %s', (s) => { expect(reads(s)).toBe(false); });

  // Packaged app, 27 Dec 2026: Qwen worked out how many guides fit in one read, and the job stood at a card.
  const SET = "$files = Get-ChildItem 'D:\\work\\shop\\guides' -File | Sort-Object Name; $sum=0; $b=0; $start=0; $sz=1; $i=0; $out=@(); ";
  it.each([
    "for($i=0;$i -lt $files.Count;$i++){ $sz=$files[$i].Length; if(($sum+$sz -gt 23000) -and $i -gt $start){ Write-Output ('BATCH '+$b+' skip='+$start+' count='+($i-$start)); $b++; $start=$i }; $sum+=$sz }; Write-Output ('BATCH '+$b+' skip='+$start+' count='+($files.Count-$start))",
    "for($i=0;$i -lt $files.Count;$i++){ $out += ('skip='+$start) ; $sum+=$files[$i].Length }; $out -join '; '", '$sum = $files.Count-1',
    "$ov=Get-Content 'D:\\work\\shop\\overview.md' -Raw; $g=$files.Name; $missing=$g | Where-Object { $ov -notmatch ('\\*\\*'+[regex]::Escape($_)+'\\*\\*') }; Write-Host ('missing: '+$missing.Count); $missing",
    "$n=$files.Name; foreach($x in $n){ $p = 'D:\\work\\shop\\cards\\' + $x; $e = Test-Path $p; $x + ' ' + $e }",
  ])('counts: %s', (s) => { expect(reads(SET + s)).toBe(true); });
  it.each([
    'for($i=0;$i -lt 3;$i++){ Remove-Item $files[$i] }', 'for($i=0;$i -lt 3;$i++){ $files[$i].Delete() }', "for($i=0;$i -lt 3;$i++){ Get-Content ('..\\x'+$i) }", '$x++', '$true++', '$files[$i]=1', 'for($i=0;$i -lt 3;$i++){ $files[$i].Attributes=1 }',
    '$i++ | Remove-Item', 'for (;;) { calc }', 'for ($i=0; $(Remove-Item a); $i++) { 1 }', "$out += '..'; Get-Content $out[$i]", "$out = 'C:\\Windows'; Get-Content $out[$i]", 'Get-Content $files.Name-$b', 'Get-Content $files[$unknown]', '$files[$i]++', "Get-ChildItem ([regex]::Escape('.'))", "$p=[regex]::Escape('.'); Get-ChildItem $p", '[regex]::Replace(1,2,3)',
    "$p = 'D:\\work\\' + $out; Get-Content $p", "$x='a'+'b'; $p = 'D:\\work\\shop\\' + $x; Get-Content $p", "$p = 'D:\\work\\shop\\' + $out + '..'; Get-Content $p", "$p = 'D:\\work\\shop\\' + $out; $p += '..'; Get-Content $p", "$rows = Get-Content list.txt; $p = 'D:\\work\\shop\\' + $rows; Get-Content $p", "$rows = Get-Content list.txt; foreach ($r in $rows) { $p = 'D:\\work\\shop\\' + $r; Get-Content $p }",
  ])('counts and does more: %s', (s) => { expect(reads(SET + s)).toBe(false); });

  it('only the plain form of the call counts', () => {
    const ok = 'Get-ChildItem'; expect(onlyReadsWithPowerShell(`pwsh.exe -NoLogo -NoProfile -c "${ok}" 2>&1`, DIR)).toBe(true);
    for (const c of [`powershell -File x.ps1`, `powershell -EncodedCommand abc`, `powershell -Command "${ok}" & calc`, `powershell -Command "${ok}" "x" & calc "`, `powershell -Command '${ok}'`, `powershell ${ok}`, `calc & powershell -Command "${ok}"`, ok, `powershell -Command "${ok}" > a.txt`]) expect(onlyReadsWithPowerShell(c, DIR)).toBe(false);
  });
});
