/**
 * TEMPORARY CI diagnostic (PR #170): which environment does the watchdog's PowerShell/CIM listing need on the CI runner?
 * Runs only on Windows with CI=true; never fails; prints one line per variant. Remove once the variable is known.
 */
import { describe, it, expect } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { listingCommand } from '../runtime/frozenLoopWatchdog';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

const run = (file: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<string>((resolve) => {
  const t = Date.now();
  execFile(file, args, { env, encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 256 * 1024 }, (err, out, errOut) => {
    const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
    resolve(`exit=${e ? (e.killed ? 'killed(timeout)' : String(e.code)) : 0} ms=${Date.now() - t} lines=${String(out ?? '').trim().split(/\r?\n/).filter(Boolean).length} stderr=${String(errOut ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)}`);
  });
});

describe('watchdog listing environment (CI diagnostic)', () => {
  it.skipIf(process.platform !== 'win32' || process.env.CI !== 'true')('prints how the listing behaves under each environment', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
    try {
      const { file, args } = listingCommand(process.pid);
      const base = createSanitizedChildEnvironment();
      const out: string[] = [];
      out.push(`[listing-diag] sanctioned allowlist keys: ${Object.keys(base).sort().join(',')}`);
      out.push(`[listing-diag] sanctioned: ${await run(file, args, base)}`);
      const candidates = ['PSModulePath', 'ALLUSERSPROFILE', 'COMPUTERNAME', 'USERNAME', 'USERDOMAIN', 'ProgramW6432', 'CommonProgramW6432', 'PSExecutionPolicyPreference', 'WINDIR', 'SystemDrive', 'PROCESSOR_ARCHITEW6432', 'ProgramFiles', 'LOGONSERVER'];
      for (const k of candidates) out.push(`[listing-diag] sanctioned + ${k}${process.env[k] == null ? ' (not set on runner)' : ''}: ${process.env[k] == null ? '-' : await run(file, args, { ...base, [k]: process.env[k] })}`);
      out.push(`[listing-diag] control, full inherited env: ${await run(file, args, process.env)}`);
      const simple = ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`];
      out.push(`[listing-diag] control, sanctioned env + simple command (no CreationDate, no $PID filter): ${await run(file, simple, base)}`);
      out.push(`[listing-diag] runner env keys not in the allowlist: ${Object.keys(process.env).filter((k) => !(k in base) && !/token|secret|password|key|auth|credential|session|cookie/i.test(k)).sort().join(',')}`);
      for (const l of out) console.log(l);
    } finally { child.kill(); }
    expect(true).toBe(true);
  }, 600_000);
});
