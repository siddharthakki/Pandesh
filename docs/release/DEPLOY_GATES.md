# Deploy gates (first mission, step 1)

Two stages. Neither changes product code.

## Stage (a): pre-deploy safety checks, before production is stopped

`node scripts/predeploy-gate.mjs --build <N> --mode core-only|full [--wait-idle-minutes M]`

Checks: clean tree; build number above the installed one; the Core bundle builds; the idle guard (`scripts/deploy-guard.mjs`,
Core's own readiness: no work in flight, no owner message in the last 5 minutes); rollback path and space.
Exit 0 = go, 2 = no-go (nothing was stopped).

- **Fast deploy (Core only):** `scripts/deploy-core-fast.ps1` runs it as stage 0b with `--mode core-only`.
- **Full deploy (`npm run desktop:installer` and the installer run):** run it by hand first, with `--mode full`, and do not stop
  production unless it prints `GO`. Full mode also requires that `E:\Pandesh-rollback\b<installed build>` does not exist yet and
  that the rollback drive has 1.2 times the size of `E:\Pandesh` free.

## Stage (b): live acceptance after install

After any install, the build is **pending live acceptance**:

1. The deploy records it: `node scripts/live-acceptance-gate.mjs --record-pending` (the fast deploy does this itself).
2. Run the live suite twice against the installed app (needs the owner's approval; it restarts the app once per run to attach
   CDP, only when the idle guard is clear, and ends on a normal launch):
   `$env:LIVE_ACCEPTANCE_APPROVED='1'; node acceptance/live-acceptance/installed-path.mjs`
   and the scratch pair S33 and S59 for the same commit (destructive, so never live), on the scratch instance only:
   `node D:\PandeshP0Dev\safe-launch.mjs` then `$env:DESK_ONLY='S33,S59'; node acceptance/live-eval/desktop-path.mjs`
   (it stops the scratch instance by its recorded pid when it ends).
3. `node scripts/live-acceptance-gate.mjs` evaluates the result files. Exit 0 and state `accepted` only when two live runs for the
   EXACT installed commit (read from `E:\Pandesh\build-identity.json`) pass at least 18 of the 19 scenarios in BOTH runs, the 17 live
   ones plus the scratch S33 and S59 results for the same commit (a scratch result at another commit counts only if the two commits
   differ in `acceptance/`, `scripts/`, `docs/` or `.gitignore` alone). Agreeing on a failure never accepts a build.
   Without a result file it refuses (exit 2). `--status` prints the state (exit 0 only when accepted).

State file: `acceptance/live-acceptance/results/acceptance-state.json` (git-ignored, next to the result files; the production
profile is not touched). Result files: `acceptance/live-acceptance/results/*.json` (live) and `acceptance/live-eval/results/*.json` (scratch).
They contain real replies and inbox subjects: keep them local.

Self-checks of the gate logic: `node --test scripts/live-acceptance-gate.test.mjs`.
