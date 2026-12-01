/**
 * TEMPORARY CI diagnostic (PR #170): which environment makes the watchdog's PowerShell/CIM listing fast on the CI runner?
 * Under the shared allowlist it took 12-20 s there; with the full environment 0.3 s, and no single candidate variable was
 * enough. This bisects the runner's non-allowlisted, non-secret variable NAMES (values are never printed). Runs only on
 * Windows with CI=true; never fails. Remove once the minimal set is known.
 */
import { describe, it, expect } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { listingCommand } from '../runtime/frozenLoopWatchdog';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

interface Run { ok: boolean; ms: number; summary: string }

const runOnce = (file: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<Run>((resolve) => {
  const t = Date.now();
  execFile(file, args, { env, encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024 }, (err, out, errOut) => {
    const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
    const stdout = String(out ?? '');
    const lines = stdout.trim().split(/\r?\n/).filter(Boolean).length;
    const ms = Date.now() - t;
    resolve({
      ok: !e && lines > 0 && ms < 3_000, ms,
      summary: `exit=${e ? (e.killed ? 'killed(timeout)' : String(e.code)) : 0} ms=${ms} lines=${lines} stdoutLen=${stdout.length} stdout0=${JSON.stringify(stdout.slice(0, 100))} stderr=${String(errOut ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)}`,
    });
  });
});

describe('watchdog listing environment (CI diagnostic)', () => {
  it.skipIf(process.platform !== 'win32' || process.env.CI !== 'true')('bisects the variables that make the listing fast', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 900000)'], { windowsHide: true, stdio: 'ignore' });
    const log = (l: string) => console.log(`[listing-diag] ${l}`);
    try {
      const { file, args } = listingCommand(process.pid);
      const base = createSanitizedChildEnvironment();
      const withKeys = (keys: string[]) => { const env = { ...base }; for (const k of keys) env[k] = process.env[k]; return env; };
      // Twice each: fast = both runs fast.
      const measure = async (label: string, keys: string[]) => {
        const a = await runOnce(file, args, withKeys(keys));
        const b = await runOnce(file, args, withKeys(keys));
        log(`${label} [${keys.length} keys]: #1 ${a.summary} | #2 ${b.summary}`);
        return a.ok && b.ok;
      };
      const excluded = /token|secret|password|key|auth|credential|cookie|session/i;
      const candidates = Object.keys(process.env)
        .filter((k) => !(k in base) && !excluded.test(k) && !/^(ACTIONS_|GITHUB_|RUNNER_)/i.test(k))
        .sort();
      log(`candidate names (${candidates.length}): ${candidates.join(',')}`);

      await measure('allowlist only', []);
      const group = candidates.filter((k) => /^(PUBLIC|USERDOMAIN_ROAMINGPROFILE|PSModuleAnalysisCachePath|__PSLockdownPolicy|POWERSHELL_|DOTNET_|COMPlus_)/i.test(k));
      await measure(`group {PUBLIC, USERDOMAIN_ROAMINGPROFILE, PSModuleAnalysisCachePath, __PSLockdownPolicy, POWERSHELL_*, DOTNET_*, COMPlus_*} = ${group.join(',') || '(none set)'}`, group);

      let set = candidates;
      if (!(await measure('allowlist + all candidates', set))) { log('RESULT: all candidates together are not fast either: the difference is in the excluded names'); return; }
      for (let round = 1; round <= 8 && set.length > 1; round += 1) {
        const half = Math.ceil(set.length / 2);
        const a = set.slice(0, half);
        const b = set.slice(half);
        if (await measure(`round ${round} half A (${a.join(',')})`, a)) { set = a; continue; }
        if (await measure(`round ${round} half B (${b.join(',')})`, b)) { set = b; continue; }
        log(`round ${round}: neither half alone is fast; the needed set spans both halves`);
        break;
      }
      log(`RESULT: smallest fast set found: ${set.join(',')}`);
    } finally { child.kill(); }
    expect(true).toBe(true);
  }, 900_000);
});
