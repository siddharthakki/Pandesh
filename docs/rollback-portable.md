# Portable-package rollback (Pandesh, Windows)

The portable package lives at `dist/pandesh-win32-x64/` (launched by
`Launch-Pandesh.cmd`). Every package that passed its smoke test is kept as a
versioned archive under `dist/archives/`, and every rollback operation is
recorded in `dist/archives/ROLLBACK_LOG.md`.

## Quick reference

```bash
# Roll back to a previously built package archive (fast, no rebuild):
node apps/desktop/scripts/rollback-portable.mjs --to pandesh-9366d25b

# Full source-level rollback: rebuild from a git ref, then swap it in:
node apps/desktop/scripts/rollback-portable.mjs --from-git 9366d25b --allow-worktree

# Preview either without changing anything:
node apps/desktop/scripts/rollback-portable.mjs --to pandesh-9366d25b --dry-run
node apps/desktop/scripts/rollback-portable.mjs --from-git 9366d25b --dry-run
```

Both modes are **smoke-gated**: `package-smoke.mjs` must start the candidate
package, connect Core, and answer one short Local Core question before the
canonical directory is replaced. A failed smoke leaves the current package
untouched (exit code 1). `--no-smoke` skips verification and is logged as
unverified — avoid it.

## How it works

- **Mode A (`--to <name|path>`)** resolves the target in `dist/`, then
  `dist/archives/`, or as an absolute path, verifies it looks like a package
  (`electron/electron.exe`, `app/package.json`, `runtime/node.exe`), smoke-tests
  it, then moves the current `dist/pandesh-win32-x64` to
  `dist/archives/.superseded-<UTC>` and moves the chosen package into place.
- **Mode B (`--from-git <ref>`)** verifies the ref, creates a detached git
  **worktree** at that commit in the temp directory (the main working tree is
  never checked out or modified), runs `package-portable.mjs` from the worktree
  into `dist/archives/pandesh-<short-sha>-<date>/`, smoke-tests the result, and
  swaps it in. It needs `--allow-worktree`: worktrees require the owner's
  approval in this repository. The worktree is removed afterwards, also when the
  build fails. The worktree's `node_modules`
  are copied from the main tree (same platform, offline, faster than `npm
  install`); if the main tree lacks them, the packaging script runs `npm
  install` itself.
- The script **refuses to run** (exit 2) while a packaged app instance is
  running from `dist/pandesh-win32-x64` — Windows file locks would break the
  swap. Close the app first.
- The outgoing package is **moved, never deleted**, so a rollback can itself be
  rolled back.

## Tagging known-good states

Annotated tags mark commits whose packages were fully verified:

```bash
git tag -a pandesh-verified-2026-12-22 9366d25b -m "R1–R12 + bonus live-verified; wizard + Auto-permission fixes"
git tag --list "pandesh-verified-*"
```

To roll back to the newest verified tag:

```bash
git describe --match "pandesh-verified-*" --abbrev=0
node apps/desktop/scripts/rollback-portable.mjs --from-git <tag> --allow-worktree
```

## Building a fresh verified package (forward fix, not rollback)

```bash
# Build into a versioned directory first (never overwrite the canonical package directly):
KARKEDIKHA_DESKTOP_PORTABLE_OUT=dist/pandesh-<short-sha> node apps/desktop/scripts/package-portable.mjs

# Smoke it, then promote it with the rollback tool (Mode A):
node apps/desktop/scripts/rollback-portable.mjs --to pandesh-<short-sha>
```

After promoting, archive the directory under `dist/archives/` (or leave it in
`dist/` — `--to` resolves both) and tag the commit if it is a new known-good.

## Files

- `apps/desktop/scripts/rollback-portable.mjs` — the tool
- `apps/desktop/scripts/package-portable.mjs` — builds the portable package
- `apps/desktop/scripts/package-smoke.mjs` — start/connect/answer smoke test
- `dist/archives/ROLLBACK_LOG.md` — append-only operation log