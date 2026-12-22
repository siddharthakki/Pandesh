/**
 * Portable-package rollback for Pandesh (Windows).
 *
 * Two modes, both smoke-gated — the canonical dist/pandesh-win32-x64 is never
 * replaced by a package that failed its smoke test:
 *
 *   Mode A — swap to a previously built package archive (fast, no rebuild):
 *     node apps/desktop/scripts/rollback-portable.mjs --to pandesh-9366d25b
 *     Resolves --to as dist/<name> or dist/archives/<name> (or an absolute path).
 *
 *   Mode B — rebuild from a git ref, then swap (full source-level rollback):
 *     node apps/desktop/scripts/rollback-portable.mjs --from-git 9366d25b
 *     Builds the portable package from a detached git worktree at that ref into
 *     dist/archives/pandesh-<short-sha>-<UTC>, smoke-tests it, then swaps it in.
 *     The main working tree is never checked out or modified.
 *
 * Flags:
 *   --allow-worktree required by --from-git: it creates a temporary git worktree, which needs the owner's approval
 *   --dry-run        show what would happen, change nothing
 *   --no-smoke       skip the smoke test (NOT recommended; the canonical package
 *                    is replaced without verification)
 *   --cdp-port N     CDP port for the smoke run (default 9455)
 *
 * Safety rails:
 *   - refuses to run while a packaged app instance is running from the canonical
 *     directory (locked files would break the swap)
 *   - the outgoing package is moved to dist/archives/.superseded-<UTC> instead of
 *     being deleted
 *   - every completed/failed operation is appended to dist/archives/ROLLBACK_LOG.md
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');
const distRoot = path.join(repoRoot, 'dist');
const canonical = path.join(distRoot, 'pandesh-win32-x64');
const archivesRoot = path.join(distRoot, 'archives');
const logPath = path.join(archivesRoot, 'ROLLBACK_LOG.md');

function parseArgs(argv) {
  const args = { to: null, fromGit: null, dryRun: false, noSmoke: false, allowWorktree: false, cdpPort: '9455' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--to') args.to = argv[++i];
    else if (a === '--from-git') args.fromGit = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--allow-worktree') args.allowWorktree = true;
    else if (a === '--no-smoke') args.noSmoke = true;
    else if (a === '--cdp-port') args.cdpPort = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!args.to && !args.fromGit) throw new Error('Provide --to <package-dir> or --from-git <git-ref>.');
  if (args.to && args.fromGit) throw new Error('Provide either --to or --from-git, not both.');
  if (args.fromGit && !args.dryRun && !args.allowWorktree) throw new Error('--from-git creates a temporary git worktree; pass --allow-worktree once the owner has approved it.');
  return args;
}

function log(line) {
  console.log(line);
  if (!fs.existsSync(archivesRoot)) fs.mkdirSync(archivesRoot, { recursive: true });
  fs.appendFileSync(logPath, line + '\n');
}

function utcStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', windowsHide: true, ...opts }).trim();
}

/** True when a packaged app is running from the canonical directory (locked files would break the swap). */
function canonicalInUse() {
  try {
    const out = spawnSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='electron.exe' or name='node.exe'\" | " +
      `Where-Object { $_.CommandLine -match [regex]::Escape('${canonical}') } | ` +
      "Select-Object -ExpandProperty ProcessId"],
      { encoding: 'utf8', windowsHide: true });
    return out.stdout.trim().length > 0;
  } catch {
    return false; // cannot determine → assume not in use; the move step will fail loudly if wrong
  }
}

function looksLikePackage(dir) {
  return fs.existsSync(path.join(dir, 'electron', 'electron.exe'))
    && fs.existsSync(path.join(dir, 'app', 'package.json'))
    && fs.existsSync(path.join(dir, 'runtime', 'node.exe'));
}

function resolvePackageDir(nameOrPath) {
  const candidates = [
    nameOrPath,
    path.join(distRoot, nameOrPath),
    path.join(archivesRoot, nameOrPath),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && looksLikePackage(c)) return path.resolve(c);
  }
  throw new Error(`No valid Pandesh package found for "${nameOrPath}" (looked in dist/ and dist/archives/).`);
}

function runSmoke(packageDir, cdpPort) {
  const scratch = path.join(os.tmpdir(), `pandesh-rollback-smoke-${utcStamp()}`);
  const res = spawnSync(process.execPath, [path.join(desktopRoot, 'scripts', 'package-smoke.mjs')], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      KARKEDIKHA_DESKTOP_PORTABLE_OUT: packageDir,
      KARKEDIKHA_DESKTOP_CDP_PORT: cdpPort,
      KARKEDIKHA_PACKAGE_SMOKE_SCRATCH: scratch,
    },
  });
  try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
  return res.status === 0;
}

function swapIn(packageDir) {
  // Move the outgoing canonical package aside (never delete), then move the chosen package into place.
  const superseded = path.join(archivesRoot, `.superseded-${utcStamp()}`);
  if (fs.existsSync(canonical)) fs.renameSync(canonical, superseded);
  fs.renameSync(packageDir, canonical);
  return superseded;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(archivesRoot, { recursive: true });

  if (canonicalInUse()) {
    log(`ROLLBACK ABORTED ${utcStamp()}: a packaged app is running from ${canonical} — close it first.`);
    process.exit(2);
  }

  let packageDir;
  let origin;

  if (args.fromGit) {
    // Mode B: rebuild from a git ref in a throwaway worktree.
    const sha = git(['rev-parse', '--verify', `${args.fromGit}^{commit}`]);
    const short = sha.slice(0, 8);
    origin = `git ${args.fromGit} (${short})`;
    packageDir = path.join(archivesRoot, `pandesh-${short}-${utcStamp().slice(0, 10)}`);
    const worktree = path.join(os.tmpdir(), `pandesh-rollback-wt-${short}-${utcStamp()}`);
    log(`ROLLBACK BUILD ${utcStamp()}: building ${origin} → ${packageDir}`);
    if (args.dryRun) {
      log(`DRY RUN: would build ${origin} into ${packageDir}, smoke it, then swap it into ${canonical}.`);
      return;
    }
    git(['worktree', 'add', '--detach', worktree, sha]);
    try {
      // The worktree has no node_modules (git-ignored). Copy them from the main
      // tree — same platform, offline, and much faster than npm install.
      for (const rel of ['node_modules', path.join('apps', 'desktop', 'node_modules')]) {
        const src = path.join(repoRoot, rel);
        const dst = path.join(worktree, rel);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          log(`ROLLBACK BUILD ${utcStamp()}: copying ${rel} into the worktree (offline)…`);
          fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: false, maxRetries: 3, retryDelay: 500 });
        }
      }
      const build = spawnSync(process.execPath, [path.join(worktree, 'apps', 'desktop', 'scripts', 'package-portable.mjs')], {
        cwd: worktree,
        stdio: 'inherit',
        windowsHide: true,
        env: { ...process.env, KARKEDIKHA_DESKTOP_PORTABLE_OUT: packageDir },
      });
      if (build.status !== 0 || !looksLikePackage(packageDir)) {
        throw new Error(`packaging exited ${build.status} for ${origin}`); // thrown, not exit(): the worktree is still removed below
      }
    } finally {
      spawnSync('git', ['worktree', 'remove', '--force', worktree], { cwd: repoRoot, windowsHide: true });
    }
  } else {
    // Mode A: swap to an existing built package.
    packageDir = resolvePackageDir(args.to);
    origin = `package ${path.basename(packageDir)}`;
    if (path.resolve(packageDir) === path.resolve(canonical)) {
      log(`ROLLBACK ABORTED ${utcStamp()}: ${origin} IS the canonical package — nothing to roll back to.`);
      process.exit(2);
    }
    log(`ROLLBACK ${utcStamp()}: swapping ${origin} in for ${canonical}.`);
    if (args.dryRun) {
      log(`DRY RUN: would smoke ${origin}, then move the current canonical package to dist/archives/.superseded-<UTC> and swap ${origin} in.`);
      return;
    }
  }

  if (!args.noSmoke) {
    log(`ROLLBACK ${utcStamp()}: smoke-testing ${origin} (CDP ${args.cdpPort})…`);
    const ok = runSmoke(packageDir, args.cdpPort);
    if (!ok) {
      log(`ROLLBACK ABORTED ${utcStamp()}: smoke test FAILED for ${origin} — canonical package left untouched.`);
      process.exit(1);
    }
    log(`ROLLBACK ${utcStamp()}: smoke passed for ${origin}.`);
  } else {
    log(`ROLLBACK ${utcStamp()}: WARNING — smoke skipped (--no-smoke); ${origin} is unverified.`);
  }

  const superseded = swapIn(packageDir);
  log(`ROLLBACK DONE ${utcStamp()}: ${origin} is now ${canonical}; previous package moved to ${superseded}.`);
}

main().catch((err) => {
  log(`ROLLBACK ERROR ${utcStamp()}: ${err?.stack ?? err}`);
  process.exit(1);
});