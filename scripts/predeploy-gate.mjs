// Stage (a) of the deploy gate: safety checks that run BEFORE production is stopped. Read-only apart from the esbuild output
// (out-core/core.js, the same file the deploy copies) and the optional idle wait.
//
//   node scripts/predeploy-gate.mjs --build 295 [--mode core-only|full] [--wait-idle-minutes N] [--skip-bundle] [--json]
//     --prod E:\Pandesh   --rollback-root E:\Pandesh-rollback   (defaults shown)
//
// Checks (all must pass; exit 0 = go, 2 = no-go with the reasons printed):
//   1. clean tree          git status --porcelain is empty
//   2. build number        apps/desktop/build-number.json equals --build and is above the installed build-identity.json
//   3. bundle builds       node esbuild.core.js --production succeeds and writes out-core/core.js (--skip-bundle to skip)
//   4. idle guard          scripts/deploy-guard.mjs reports idle (Core's own readiness: no work, no owner message in 5 min);
//                          --wait-idle-minutes N polls every 30 s instead of failing at once
//   5. rollback space/path core-only: <repo>/.tmp/fast-rollback-<build> can be created and its drive has room for the three
//                          replaced files; full: <rollback-root>\b<installed build> does not exist yet, the root exists on the
//                          same drive as production and has at least 1.2x the size of production free
// A full deploy (npm run desktop:installer) runs this with --mode full before it stops production, and after install it runs
// `node scripts/live-acceptance-gate.mjs --record-pending` (see docs/release/DEPLOY_GATES.md).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const has = (name) => process.argv.includes(name);
const PROD = path.resolve(arg('--prod', 'E:\\Pandesh'));
const ROLLBACK_ROOT = path.resolve(arg('--rollback-root', 'E:\\Pandesh-rollback'));
const MODE = arg('--mode', 'core-only');
const WAIT_MIN = Number(arg('--wait-idle-minutes', 0));
const BUILD = Number(arg('--build', NaN));
const checks = [];
const add = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', windowsHide: true, ...opts });

function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p); else { try { total += fs.statSync(p).size; } catch { /* vanished */ } }
    }
  }
  return total;
}
const freeBytes = (p) => { try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { return null; } };
const gb = (n) => `${(n / 1024 ** 3).toFixed(2)} GB`;

// 1. clean tree
{
  const r = run('git', ['status', '--porcelain']);
  const dirty = String(r.stdout ?? '').trim();
  add('clean tree', r.status === 0 && dirty === '', dirty ? `uncommitted: ${dirty.split(/\r?\n/).slice(0, 5).join(' | ')}` : 'clean');
}

// 2. build number above the installed one
let installedBuild = null;
{
  let want = null; let installed = null;
  try { want = JSON.parse(fs.readFileSync(path.join(REPO, 'apps', 'desktop', 'build-number.json'), 'utf8')).buildNumber; } catch { /* reported below */ }
  try { installed = JSON.parse(fs.readFileSync(path.join(PROD, 'build-identity.json'), 'utf8')).buildNumber; } catch { /* reported below */ }
  installedBuild = installed;
  const okNums = Number.isInteger(want) && Number.isInteger(installed);
  const matches = Number.isNaN(BUILD) || want === BUILD;
  add('build number above installed', okNums && matches && want > installed, `build-number.json=${want}${Number.isNaN(BUILD) ? '' : ` expected=${BUILD}`} installed=${installed}`);
}

// 3. the bundle builds
if (has('--skip-bundle')) add('bundle builds', true, 'skipped (--skip-bundle)');
else {
  const r = run(process.execPath, ['esbuild.core.js', '--production']);
  const out = path.join(REPO, 'out-core', 'core.js');
  const fresh = fs.existsSync(out) && Date.now() - fs.statSync(out).mtimeMs < 10 * 60 * 1000;
  add('bundle builds', r.status === 0 && fresh, r.status === 0 ? `out-core/core.js ${fresh ? `${Math.round(fs.statSync(out).size / 1024)} KB, fresh` : 'not written'}` : `esbuild exited ${r.status}: ${String(r.stderr ?? '').slice(0, 300)}`);
}

// 4. idle guard (the same guard the deploy uses right before it stops production)
{
  const deadline = Date.now() + WAIT_MIN * 60_000;
  let g = null;
  for (;;) {
    const r = run(process.execPath, ['--no-warnings', path.join('scripts', 'deploy-guard.mjs')]);
    try { g = JSON.parse(String(r.stdout ?? '').trim().split(/\r?\n/).pop()); } catch { g = { busy: true, reasons: [`guard output unreadable: ${String(r.stdout ?? '').slice(0, 120)}`] }; }
    if (!g.busy || Date.now() >= deadline) break;
    console.error(`${new Date().toISOString()} busy: ${(g.reasons ?? []).join('; ')}`);
    await sleep(30_000);
  }
  add('idle guard', !g.busy, g.busy ? `busy: ${(g.reasons ?? []).join('; ')}` : 'production is idle');
}

// 5. rollback space and path
{
  const nextBuild = Number.isInteger(BUILD) ? BUILD : 'next';
  if (MODE === 'full') {
    const target = path.join(ROLLBACK_ROOT, `b${installedBuild}`);
    const rootOk = fs.existsSync(ROLLBACK_ROOT) && fs.statSync(ROLLBACK_ROOT).isDirectory();
    const free = freeBytes(rootOk ? ROLLBACK_ROOT : path.dirname(ROLLBACK_ROOT));
    const need = Math.ceil(dirSize(PROD) * 1.2);
    const sameDrive = path.parse(ROLLBACK_ROOT).root.toLowerCase() === path.parse(PROD).root.toLowerCase();
    add('rollback space and path', rootOk && installedBuild != null && !fs.existsSync(target) && sameDrive && free != null && free >= need,
      `root ${rootOk ? 'exists' : 'MISSING'}; target ${target} ${fs.existsSync(target) ? 'ALREADY EXISTS' : 'free to create'}; free ${free == null ? '?' : gb(free)} need ${gb(need)}`);
  } else {
    const target = path.join(REPO, '.tmp', `fast-rollback-${nextBuild}`);
    let writable = false;
    try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.accessSync(path.dirname(target), fs.constants.W_OK); writable = true; } catch { /* reported */ }
    const files = ['runtime\\core.js', 'build-identity.json', 'build-fingerprint.json'];
    const need = files.reduce((n, f) => { try { return n + fs.statSync(path.join(PROD, f)).size; } catch { return n + 1; } }, 0) * 2 + 50 * 1024 * 1024;
    const present = files.every((f) => fs.existsSync(path.join(PROD, f)));
    const free = freeBytes(REPO);
    add('rollback space and path', writable && present && free != null && free >= need, `${target} ${writable ? 'writable' : 'NOT writable'}; replaced files ${present ? 'present' : 'MISSING'}; free ${free == null ? '?' : gb(free)} need ${gb(need)}`);
  }
}

const ok = checks.every((c) => c.ok);
if (has('--json')) console.log(JSON.stringify({ go: ok, mode: MODE, checks }));
else {
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`);
  console.log(ok ? 'predeploy gate: GO' : 'predeploy gate: NO-GO, nothing was stopped');
}
process.exit(ok ? 0 : 2);
