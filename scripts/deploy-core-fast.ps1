# Fast production deploy when ONLY Core changed (runtime/core.js): about 1 minute instead of the 8-10 of a full installer deploy.
# Same safety rules as a full deploy: idle guard (scripts/deploy-guard.mjs), production stopped before the copy,
# honest build identity (build number, commit and time are rewritten), file verified after copy, previous core.js kept until the
# new one answers. NOT for desktop/renderer/model/dependency changes: those need `npm run desktop:installer` and the full deploy.
# usage (from D:\Projects\Pandesh, tree committed and clean): powershell -File scripts\deploy-core-fast.ps1 -ExpectedBuild 216
param([Parameter(Mandatory = $true)][int]$ExpectedBuild, [int]$WaitIdleMinutes = 0)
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

# 0b. predeploy gate (scripts/predeploy-gate.mjs): clean tree, build number above the installed one, the bundle builds, the idle guard
# (waits -WaitIdleMinutes), rollback path and space. Everything here runs BEFORE production is stopped.
$gateOut = node (Join-Path $repo ('scripts' + [char]92 + 'predeploy-gate.mjs')) --build $ExpectedBuild --mode core-only --wait-idle-minutes $WaitIdleMinutes
$gateCode = $LASTEXITCODE
$gateOut | ForEach-Object { Say "predeploy-gate: $_" }
if ($gateCode -ne 0) { Say 'ABORT: predeploy gate said NO-GO, nothing was stopped'; exit 2 }

# 1. bundle Core (esbuild, seconds)
Say 'bundling Core...'
node esbuild.core.js --production
if ($LASTEXITCODE -ne 0) { Say 'ABORT: bundle failed'; exit 3 }
$new = Join-Path $repo 'out-core\core.js'
if (-not (Test-Path $new)) { Say 'ABORT: no bundle'; exit 3 }

# 2. idle guard (scripts/deploy-guard.mjs, fail-closed): no user message in 5 min, no running attempt of ANY age (a long model call or
# tool run leaves the row untouched), no tool call in flight, no active mission or background task, no scheduled task about to fire,
# no runtime event in the last 2 min. -WaitIdleMinutes N waits (polling every 20 s) instead of aborting; the guard is checked again
# immediately before production is stopped.
function Test-Idle { $out = (node --no-warnings (Join-Path $repo ('scripts' + [char]92 + 'deploy-guard.mjs')) 2>&1 | Select-Object -Last 1); try { return ($out | ConvertFrom-Json) } catch { return [pscustomobject]@{ busy = $true; reasons = @("guard output unreadable: $out") } } }
$deadline = (Get-Date).AddMinutes($WaitIdleMinutes)
while ($true) {
  $g = Test-Idle
  if (-not $g.busy) { break }
  Say "busy: $($g.reasons -join '; ')"
  if ((Get-Date) -ge $deadline) { Say 'ABORT: production is busy, nothing was stopped'; exit 2 }
  Start-Sleep -Seconds 20
}
Say 'idle guard: production is idle'

# 3. back up ONLY the files that will be replaced (before anything is stopped), and define restore/start helpers
$rb = Join-Path $repo ".tmp\fast-rollback-$ExpectedBuild"
New-Item -ItemType Directory -Force $rb | Out-Null
$files = @('runtime\core.js', 'build-identity.json', 'build-fingerprint.json')
function Backup-Name($f) { return $f.Replace('\', '_') }
foreach ($f in $files) { Copy-Item "$prod\$f" (Join-Path $rb (Backup-Name $f)) -Force }
function Restore-Previous { foreach ($f in $files) { Copy-Item (Join-Path $rb (Backup-Name $f)) "$prod\$f" -Force } }
function Stop-Prod {
  # Build 236 (F3): ask the running app to shut down (second instance with --shutdown-for-upgrade). CloseMainWindow only hid
  # the window to the tray, so Core's shutdown never ran. Core gives work in flight up to 30 s, settles the rest as
  # interrupted (resumable) and exits; the host waits 45 s for it. Only then is anything left force-stopped.
  foreach ($v in 'ELECTRON_RUN_AS_NODE','GCM_INTERACTIVE','PSExecutionPolicyPreference') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  if (Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" }) {
    Start-Process -FilePath "$prod\electron\electron.exe" -ArgumentList "`"$prod\app`"", '--shutdown-for-upgrade' -WindowStyle Hidden
    for ($i = 0; $i -lt 120; $i++) {
      Start-Sleep -Milliseconds 500
      if (-not (Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" })) { break }
    }
  }
  $left = @(Get-Process | Where-Object { $_.Path -and $_.Path -like "$prod\*" })
  if ($left.Count) { Say "graceful shutdown did not finish in 60 s; force-stopping $($left.Count) process(es)" }
  foreach ($p in $left) { try { Stop-Process -Id $p.Id -Force } catch {} }
  Start-Sleep -Seconds 2
}
function Start-Prod {
  foreach ($v in 'ELECTRON_RUN_AS_NODE','GCM_INTERACTIVE','PSExecutionPolicyPreference') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  # 2026-12-06: started through explorer.exe so production is the signed-in user's own process, not a child of the agent
  # session that ran the deploy (production died minutes after such a session ended).
  Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList "`"$prod\Launch-Pandesh.cmd`""
}

# 4. stop, copy, rewrite identity; ANY error from here restores the previous files and starts production again
$t0 = Get-Date
$g2 = Test-Idle
if ($g2.busy) { Say "ABORT: production became busy before the stop: $($g2.reasons -join '; ')"; exit 2 }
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
  # Smoke-test with retries: the first answers after a start can be slow (model load), so do not fail on the first one.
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
  # Stage (b): the build is NOT accepted yet. Record it as "pending live acceptance"; it becomes "accepted" only after
  # acceptance/live-acceptance/installed-path.mjs ran twice for this exact commit and scripts/live-acceptance-gate.mjs passes.
  $pend = node (Join-Path $repo ('scripts' + [char]92 + 'live-acceptance-gate.mjs')) --record-pending --json
  Say "live-acceptance-gate: $pend"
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
