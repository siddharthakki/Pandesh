# Fast production deploy when ONLY Core changed (runtime/core.js): about 1 minute instead of the 8-10 of a full installer deploy.
# Same safety rules as a full deploy: idle guard (no user message in 5 min, no running turn), production stopped before the copy,
# honest build identity (build number, commit and time are rewritten), file verified after copy, previous core.js kept until the
# new one answers. NOT for desktop/renderer/model/dependency changes: those need `npm run desktop:installer` and the full deploy.
# usage (from D:\Projects\Pandesh, tree committed and clean): powershell -File scripts\deploy-core-fast.ps1 -ExpectedBuild 216
param([Parameter(Mandatory = $true)][int]$ExpectedBuild)
$ErrorActionPreference = 'Stop'
$repo = 'D:\Projects\Pandesh'
$prod = 'E:\Pandesh'
$log = Join-Path $repo ".tmp\deploy-fast-$ExpectedBuild.log"
function Say($m) { $l = "$(Get-Date -Format o) $m"; $l | Tee-Object -FilePath $log -Append }
Set-Location $repo

# 0. preconditions: clean tree, build number matches, only Core changed since the installed build
$status = git status --porcelain
if ($status) { Say "ABORT: working tree not clean:`n$status"; exit 2 }
$want = (Get-Content (Join-Path $repo 'apps\desktop\build-number.json') -Raw | ConvertFrom-Json).buildNumber
if ($want -ne $ExpectedBuild) { Say "ABORT: build-number.json says $want, expected $ExpectedBuild"; exit 2 }
$identity = Get-Content "$prod\build-identity.json" -Raw | ConvertFrom-Json
if ($identity.buildNumber -ge $ExpectedBuild) { Say "ABORT: installed build $($identity.buildNumber) is not older than $ExpectedBuild"; exit 2 }
$changed = git diff --name-only "$($identity.commit)" HEAD
$outside = @($changed | Where-Object { $_ -and $_ -notmatch '^(core/|docs/|acceptance/|scripts/|\.gitignore$|apps/desktop/build-number\.json$)' })
if ($outside.Count -gt 0) { Say "ABORT: changes outside core/ since the installed build (need a full deploy): $($outside -join ', ')"; exit 2 }
if (@($changed | Where-Object { $_ -match '^(package\.json|package-lock\.json)$' }).Count -gt 0) { Say 'ABORT: dependencies changed'; exit 2 }

# 1. bundle Core (esbuild, seconds)
Say 'bundling Core...'
node esbuild.core.js --production
if ($LASTEXITCODE -ne 0) { Say 'ABORT: bundle failed'; exit 3 }
$new = Join-Path $repo 'out-core\core.js'
if (-not (Test-Path $new)) { Say 'ABORT: no bundle'; exit 3 }

# 2. idle guard (same as the full deploy)
$idle = (node --no-warnings (Join-Path $repo '.tmp\idle.mjs')) | ConvertFrom-Json
$ageMin = ((Get-Date).ToUniversalTime() - [DateTime]::Parse($idle.lastUserMessage).ToUniversalTime()).TotalMinutes
Say "last user message $([math]::Round($ageMin,1)) min ago"
if ($ageMin -lt 5) { Say 'ABORT: user message within 5 minutes'; exit 2 }
$live = @($idle.activeAttempts | Where-Object { $_.status -eq 'running' -and ((Get-Date).ToUniversalTime() - [DateTime]::Parse($_.updatedAt).ToUniversalTime()).TotalMinutes -lt 2 })
if ($live.Count -gt 0) { Say 'ABORT: a turn is running'; exit 2 }

# 3. back up ONLY the files that will be replaced (before anything is stopped), and define restore/start helpers
$rb = Join-Path $repo ".tmp\fast-rollback-$ExpectedBuild"
New-Item -ItemType Directory -Force $rb | Out-Null
$files = @('runtime\core.js', 'build-identity.json', 'build-fingerprint.json')
function Backup-Name($f) { return $f.Replace('\', '_') }
foreach ($f in $files) { Copy-Item "$prod\$f" (Join-Path $rb (Backup-Name $f)) -Force }
function Restore-Previous { foreach ($f in $files) { Copy-Item (Join-Path $rb (Backup-Name $f)) "$prod\$f" -Force } }
function Stop-Prod {
  $procs = Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" }
  foreach ($p in $procs) { try { [void]$p.CloseMainWindow() } catch {} }
  Start-Sleep -Seconds 6
  foreach ($p in (Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" })) { try { Stop-Process -Id $p.Id -Force } catch {} }
  Start-Sleep -Seconds 2
}
function Start-Prod {
  foreach ($v in 'ELECTRON_RUN_AS_NODE','GCM_INTERACTIVE','PSExecutionPolicyPreference') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  Start-Process -FilePath $env:ComSpec -ArgumentList '/c', "`"$prod\Launch-Pandesh.cmd`"" -WindowStyle Hidden
}

# 4. stop, copy, rewrite identity; ANY error from here restores the previous files and starts production again
$t0 = Get-Date
try {
  Say 'stopping production'
  Stop-Prod
  if (Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" }) { throw 'processes still running' }
  Copy-Item $new "$prod\runtime\core.js" -Force
  if ((Get-FileHash $new).Hash -ne (Get-FileHash "$prod\runtime\core.js").Hash) { throw 'copy mismatch' }
  # honest identity: build number, commit, time. The integrity manifests (installer-payload-manifest.json, portable-manifest.json)
  # do not list runtime\core.js, so nothing else needs to change.
  $commit = (git rev-parse HEAD).Trim()
  $now = (Get-Date).ToUniversalTime().ToString('o')
  $j = Get-Content "$prod\build-identity.json" -Raw | ConvertFrom-Json
  $j.buildNumber = $ExpectedBuild; $j.commit = $commit; $j.builtAt = $now
  [IO.File]::WriteAllText("$prod\build-identity.json", ($j | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
  $fp = Get-Content "$prod\build-fingerprint.json" -Raw | ConvertFrom-Json
  $fp.commit = $commit; $fp.builtAt = $now; $fp.buildIdentity.buildNumber = $ExpectedBuild; $fp.buildIdentity.commit = $commit; $fp.buildIdentity.builtAt = $now
  [IO.File]::WriteAllText("$prod\build-fingerprint.json", ($fp | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Say "identity now build $ExpectedBuild commit $commit (core-only fast deploy)"
  $t1 = Get-Date
  Start-Prod
  # 5. verify startup (a NEW Core instance answers) and run a targeted smoke test
  $ok = $false
  for ($i = 0; $i -lt 120 -and -not $ok; $i++) {
    Start-Sleep -Seconds 2
    try {
      $info = Get-Content "$env:LOCALAPPDATA\KarkeDikha\desktop\core.json" -Raw | ConvertFrom-Json
      if ([DateTime]::Parse($info.startedAtIso).ToUniversalTime() -gt $t1.ToUniversalTime().AddSeconds(-5)) {
        $r = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($info.port)/v1/health" -TimeoutSec 3
        if ($r.StatusCode -eq 200) { $ok = $true }
      }
    } catch {}
  }
  if (-not $ok) { throw 'new Core did not come up' }
  # A fresh Core can block its event loop for 1-2 minutes right after start (companion/DPAPI, seen on this PC with the previous build too):
  # wait for it to answer quickly, then smoke-test with retries instead of failing on the first slow answer.
  $smoke = ''
  for ($try = 1; $try -le 6; $try++) {
    # node writes to stderr when Core is still stalled; with ErrorActionPreference Stop that would abort the whole deploy as an exception
    $prevEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $smoke = (node (Join-Path $repo 'acceptance\prod-driver\ask-prod.mjs') 'What is 17 times 23?' --id SMOKE --wait-minutes 2 2>$null | Select-Object -Last 1) } catch { $smoke = '' }
    $ErrorActionPreference = $prevEap
    if ($smoke -match '"status":"completed"') { break }
    Say "smoke try $try not ready yet"; Start-Sleep -Seconds 15
  }
  Say "smoke: $smoke"
  if ($smoke -notmatch '"status":"completed"' -or $smoke -notmatch '391') { throw 'smoke test failed' }
  Say "OK: build $ExpectedBuild live, $([math]::Round(((Get-Date) - $t0).TotalSeconds)) s from stop to verified. Rollback files: $rb (delete once satisfied)."
} catch {
  Say "VERIFY/DEPLOY FAILED ($($_.Exception.Message)): rolling back the three replaced files"
  foreach ($p in (Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" })) { try { Stop-Process -Id $p.Id -Force } catch {} }
  Start-Sleep -Seconds 3
  Restore-Previous
  Start-Prod
  Say 'rolled back to the previous core.js and identity; production restarted'
  exit 6
}
