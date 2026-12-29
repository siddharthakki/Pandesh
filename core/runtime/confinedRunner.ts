/**
 * Build 334: the confined command runner.
 *
 * A command the owner did not look at (an Auto folder, a mission's folder) runs as a LOW-INTEGRITY process inside a Windows
 * Job Object. Windows itself refuses a low-integrity process any write or delete on an object that is not labelled Low, so
 * the command can change files only in the folder the owner approved (which gets a Low label) and in the low temp folder.
 * Reads work everywhere, so git, node and python keep working. The network is NOT blocked: network and install commands
 * keep asking, decided by the permission rules, not by this file.
 *
 * The Job Object (KILL_ON_JOB_CLOSE, no breakaway) kills every child and grandchild when the launcher dies or is killed.
 *
 * The launcher is a small C# program embedded below as a string, compiled once with the .NET Framework compiler that ships
 * with Windows into `<dataDir>/bin/confined-launcher-<hash>.exe`. If the compiler is missing or the compile fails the runner
 * reports "unavailable": nothing here ever throws into a turn, and a caller that needed confinement must NOT run the command
 * in a plain shell (it asks the person instead).
 *
 * This module starts only its own launcher (a path it compiled) and `icacls` with a fixed argv; no shell, nothing from a model
 * reaches an argv. The command text travels in an environment variable that the launcher removes before it starts the command.
 */
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Environment variable that carries the command line to the launcher (removed by the launcher before the command starts). */
export const CONFINED_COMMAND_ENV = 'PANDESH_CONFINED_COMMAND';
/** Prefix of the launcher's own failure line on stderr: it tells "could not confine" from "the command failed". */
export const LAUNCHER_FAILURE_PREFIX = 'confined-launcher:';
/** Launcher exit codes that mean the launcher itself failed (the command never ran). */
export const LAUNCHER_EXIT = { usage: 250, job: 251, token: 252, create: 253, assign: 254 } as const;

export const LAUNCHER_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;

static class ConfinedLauncher
{
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const int STARTF_USESTDHANDLES = 0x00000100;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int JobObjectExtendedLimitInformation = 9;
    const int TokenIntegrityLevel = 25;
    const uint SE_GROUP_INTEGRITY = 0x00000020;
    const uint TOKEN_ASSIGN_PRIMARY = 0x1, TOKEN_DUPLICATE = 0x2, TOKEN_QUERY = 0x8, TOKEN_ADJUST_DEFAULT = 0x80;
    const uint HANDLE_FLAG_INHERIT = 1;
    const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_MANDATORY_LABEL { public SID_AND_ATTRIBUTES Label; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attrs, int level, int type, out IntPtr dup);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string sid, out IntPtr psid);
    [DllImport("advapi32.dll")] static extern uint GetLengthSid(IntPtr sid);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, IntPtr info, uint len);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

    static int Fail(int code, string message)
    {
        Console.Error.WriteLine("confined-launcher: " + message);
        return code;
    }

    static int Main(string[] args)
    {
        if (args.Length < 2) return Fail(250, "usage: launcher <cwd> <tempDir>");
        string cwd = args[0];
        string command = Environment.GetEnvironmentVariable("PANDESH_CONFINED_COMMAND");
        if (String.IsNullOrEmpty(command)) return Fail(250, "no command given");
        Environment.SetEnvironmentVariable("PANDESH_CONFINED_COMMAND", null);

        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return Fail(251, "CreateJobObject failed: " + Marshal.GetLastWin32Error());
        var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr limitsPtr = Marshal.AllocHGlobal(size);
        Marshal.StructureToPtr(limits, limitsPtr, false);
        bool limited = SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitsPtr, (uint)size);
        Marshal.FreeHGlobal(limitsPtr);
        if (!limited) return Fail(251, "SetInformationJobObject failed: " + Marshal.GetLastWin32Error());

        IntPtr own, low;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT, out own))
            return Fail(252, "OpenProcessToken failed: " + Marshal.GetLastWin32Error());
        if (!DuplicateTokenEx(own, 0x02000000, IntPtr.Zero, 2, 1, out low))
            return Fail(252, "DuplicateTokenEx failed: " + Marshal.GetLastWin32Error());
        IntPtr sid;
        if (!ConvertStringSidToSid("S-1-16-4096", out sid)) return Fail(252, "ConvertStringSidToSid failed: " + Marshal.GetLastWin32Error());
        var label = new TOKEN_MANDATORY_LABEL();
        label.Label.Sid = sid;
        label.Label.Attributes = SE_GROUP_INTEGRITY;
        int labelSize = Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL)) + (int)GetLengthSid(sid);
        IntPtr labelPtr = Marshal.AllocHGlobal(labelSize);
        Marshal.StructureToPtr(label, labelPtr, false);
        bool lowered = SetTokenInformation(low, TokenIntegrityLevel, labelPtr, (uint)labelSize);
        if (!lowered) return Fail(252, "could not lower the integrity level: " + Marshal.GetLastWin32Error());

        IntPtr hIn = GetStdHandle(-10), hOut = GetStdHandle(-11), hErr = GetStdHandle(-12);
        foreach (IntPtr h in new IntPtr[] { hIn, hOut, hErr })
            if (h != IntPtr.Zero && h != new IntPtr(-1)) SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = hIn; si.hStdOutput = hOut; si.hStdError = hErr;

        string comspec = Environment.GetEnvironmentVariable("ComSpec");
        if (String.IsNullOrEmpty(comspec)) comspec = Environment.GetFolderPath(Environment.SpecialFolder.System) + "\\cmd.exe";
        var line = new StringBuilder("\"" + comspec + "\" /d /s /c \"" + command + "\"");
        PROCESS_INFORMATION pi;
        if (!CreateProcessAsUser(low, null, line, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref si, out pi))
            return Fail(253, "CreateProcessAsUser failed: " + Marshal.GetLastWin32Error());
        if (!AssignProcessToJobObject(job, pi.hProcess))
        {
            int err = Marshal.GetLastWin32Error();
            TerminateProcess(pi.hProcess, 1);
            return Fail(254, "AssignProcessToJobObject failed: " + err);
        }
        if (ResumeThread(pi.hThread) == 0xFFFFFFFF)
        {
            int err = Marshal.GetLastWin32Error();
            TerminateProcess(pi.hProcess, 1);
            return Fail(254, "ResumeThread failed: " + err);
        }
        CloseHandle(pi.hThread);
        WaitForSingleObject(pi.hProcess, INFINITE);
        uint code;
        if (!GetExitCodeProcess(pi.hProcess, out code)) code = 1;
        return unchecked((int)code);
    }
}
`;

const sourceHash = (): string => crypto.createHash('sha256').update(LAUNCHER_SOURCE).digest('hex').slice(0, 16);

export interface ConfinedRunnerOptions {
  /** Core's data directory: the launcher is compiled into `<dataDir>/bin`. */
  dataDir: string;
  /** The .NET Framework compiler. Defaults to the one under %WINDIR%. Tests pass a missing path to prove "unavailable". */
  cscPath?: string;
}
export interface ConfinedRunnerStatus { available: boolean; reason?: string; launcherPath?: string }

const statusCache = new Map<string, Promise<ConfinedRunnerStatus>>();
let defaultKey: string | null = null;
let defaultDataDir: string | null = null;
let defaultStatus: ConfinedRunnerStatus = { available: false, reason: 'the confined runner has not been set up yet' };

export function defaultCscPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.WINDIR || env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
}

function compile(csc: string, source: string, out: string): Promise<{ ok: boolean; reason?: string }> {
  return new Promise((resolve) => {
    let text = '';
    let child: cp.ChildProcess;
    try {
      child = cp.spawn(csc, ['/nologo', '/target:exe', '/optimize+', '/platform:anycpu', `/out:${out}`, source], { windowsHide: true, shell: false });
    } catch (err) { resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ ok: false, reason: 'the compiler timed out' }); }, 60_000);
    timer.unref?.();
    child.stdout?.on('data', (d) => { text += String(d); });
    child.stderr?.on('data', (d) => { text += String(d); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, reason: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? { ok: true } : { ok: false, reason: `compiler exited ${code}: ${text.slice(0, 300)}` }); });
  });
}

async function build(opts: ConfinedRunnerOptions): Promise<ConfinedRunnerStatus> {
  if (process.platform !== 'win32') return { available: false, reason: 'the confined runner is Windows only' };
  const csc = opts.cscPath ?? defaultCscPath();
  const binDir = path.join(opts.dataDir, 'bin');
  const launcherPath = path.join(binDir, `confined-launcher-${sourceHash()}.exe`);
  try {
    if (fs.existsSync(launcherPath) && fs.statSync(launcherPath).size > 0) return { available: true, launcherPath };
    if (!fs.existsSync(csc)) return { available: false, reason: `the Windows compiler was not found (${csc})` };
    fs.mkdirSync(binDir, { recursive: true });
    const stamp = `${process.pid}-${Date.now()}`;
    const src = path.join(binDir, `confined-launcher-${stamp}.cs`);
    const tmpExe = path.join(binDir, `confined-launcher-${stamp}.exe`);
    fs.writeFileSync(src, LAUNCHER_SOURCE, 'utf8');
    try {
      const built = await compile(csc, src, tmpExe);
      if (!built.ok) return { available: false, reason: built.reason ?? 'the launcher did not compile' };
      try { fs.renameSync(tmpExe, launcherPath); } catch { if (!fs.existsSync(launcherPath)) throw new Error('could not place the launcher'); }
    } finally {
      for (const f of [src, tmpExe]) { try { fs.rmSync(f, { force: true }); } catch { /* best effort */ } }
    }
    return { available: true, launcherPath };
  } catch (err) {
    return { available: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Compiles the launcher on first use (cached per data dir and compiler). Never throws. */
export function ensureConfinedRunner(opts: ConfinedRunnerOptions): Promise<ConfinedRunnerStatus> {
  const key = `${path.resolve(opts.dataDir).toLowerCase()}|${(opts.cscPath ?? '').toLowerCase()}`;
  let pending = statusCache.get(key);
  if (!pending) {
    pending = build(opts).catch((err) => ({ available: false, reason: err instanceof Error ? err.message : String(err) }) as ConfinedRunnerStatus);
    statusCache.set(key, pending);
  }
  return pending;
}

/** Boot: sets up the runner Core uses for every confined command and starts the one-time compile in the background. */
export function configureConfinedRunner(opts: ConfinedRunnerOptions): Promise<ConfinedRunnerStatus> {
  defaultKey = `${path.resolve(opts.dataDir).toLowerCase()}|${(opts.cscPath ?? '').toLowerCase()}`;
  defaultDataDir = opts.dataDir;
  defaultStatus = { available: false, reason: 'the confined runner is still being prepared' };
  const key = defaultKey;
  return ensureConfinedRunner(opts).then((status) => { if (defaultKey === key) defaultStatus = status; return status; });
}

/** Whether the runner Core configured at boot is ready right now (a cached answer; never compiles). */
export function confinedRunnerAvailable(): boolean { return defaultStatus.available; }
export function confinedRunnerStatus(): ConfinedRunnerStatus { return defaultStatus; }
/** Test helper: forgets every cached status. */
export function resetConfinedRunnerForTests(): void { statusCache.clear(); defaultKey = null; defaultDataDir = null; defaultStatus = { available: false, reason: 'the confined runner has not been set up yet' }; }

// ------------------------------------------------------------------ folders

/** The low temp folder confined commands use: LocalLow is Low-labelled by Windows already. */
export function confinedTempDir(home: string = os.homedir()): string {
  return path.join(home, 'AppData', 'LocalLow', 'Pandesh', 'tmp');
}

const lower = (p: string): string => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');

/** Why a folder may not be labelled Low (null when it may): drives, the user home and its parents, system folders, Pandesh's own data. */
export function confinedFolderRefusal(folder: string, extra: { home?: string; protectedPaths?: string[] } = {}): string | null {
  if (!folder || !path.isAbsolute(folder)) return 'the folder is not an absolute path';
  const f = lower(folder);
  const home = lower(extra.home ?? os.homedir());
  if (path.parse(path.resolve(folder)).root.toLowerCase().replace(/[\\/]+$/, '') === f) return 'a whole drive cannot be a confined folder';
  if (f === home) return 'the whole user folder cannot be a confined folder';
  if (home.startsWith(f + path.sep)) return 'a folder that contains the user folder cannot be a confined folder';
  const system = [process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData]
    .filter((p): p is string => Boolean(p)).map(lower);
  if (system.some((s) => f === s || f.startsWith(s + path.sep) || s.startsWith(f + path.sep))) return 'Windows and program folders cannot be a confined folder';
  for (const p of extra.protectedPaths ?? []) {
    const q = lower(p);
    if (f === q || f.startsWith(q + path.sep) || q.startsWith(f + path.sep)) return 'Pandesh\'s own folders cannot be a confined folder';
  }
  return null;
}

/** Folders proven ready in this process, keyed by path AND the folder's creation time: a deleted and recreated folder is a new one. */
const labelled = new Set<string>();
const preparing = new Map<string, Promise<PrepareResult>>();
/**
 * Folders Windows does not let Pandesh mark (no right to change the owner entry, common on a second drive). Not tried again for a while:
 * a job of 29 commands walked over 5,147 refused files before each of them, 24 seconds every time (29 December 2026).
 */
const refused = new Map<string, { reason: string; until: number }>();
export const REFUSED_FOR_MS = 30 * 60_000;

function runIcacls(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let child: cp.ChildProcess;
    try { child = cp.spawn('icacls.exe', args, { windowsHide: true, shell: false }); } catch (err) { resolve({ code: null, out: err instanceof Error ? err.message : String(err) }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ code: null, out: `${out}\n[icacls timed out]` }); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { out += String(d); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: null, out: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

/**
 * Whether the folder itself already carries an inheritable Low mandatory label. Read from the saved SDDL (`ML` entry for the
 * Low SID `LW` that applies to objects and containers), not from icacls's display text, which is translated by Windows.
 */
async function hasLowLabel(folder: string, run: (args: string[], timeoutMs: number) => Promise<{ code: number | null; out: string }> = runIcacls): Promise<boolean> {
  const file = path.join(os.tmpdir(), `pandesh-acl-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
  try {
    const r = await run([folder, '/save', file, '/C', '/Q'], 30_000);
    if (r.code !== 0) return false;
    const sddl = fs.readFileSync(file).toString('utf16le');
    return /\(ML;(?=[A-Z]*OI)(?=[A-Z]*CI)[A-Z]+;[^;]*;;;LW\)/.test(sddl);
  } catch { return false; } finally { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } }
}

export interface PrepareResult {
  ok: boolean;
  reason?: string;
  ms?: number;
  skipped?: boolean;
  /** True when a confined command was run in the folder and wrote a file there (the only proof that counts). */
  probed?: boolean;
}

export interface PrepareHooks {
  /** Tests: replaces icacls. */
  icacls?: (args: string[], timeoutMs: number) => Promise<{ code: number | null; out: string }>;
  /** Tests: replaces the owner lookup. */
  owner?: (folder: string) => Promise<{ ownerIsMe: boolean; mySid?: string }>;
  /** Tests: replaces the confined probe. */
  probe?: (folder: string, launcherPath: string) => Promise<{ ok: boolean; reason?: string }>;
}

/** Lines icacls printed for an item it could not change: they start with the item's path (the wording after it is translated by Windows). */
function icaclsFailureLines(root: string, out: string): string[] {
  const r = root.toLowerCase();
  return out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.toLowerCase().startsWith(r) && /:\s*\S/.test(l.slice(r.length)));
}

/**
 * Whether the folder is the current Windows user's own: owned by the user's SID, or by Administrators while this process runs
 * elevated (folders an elevated process creates are owned by the group). Only then may Pandesh label it.
 */
function folderOwnership(folder: string): Promise<{ ownerIsMe: boolean; mySid?: string }> {
  return new Promise((resolve) => {
    const script = '$a=(Get-Acl -LiteralPath $env:PANDESH_ACL_FOLDER).GetOwner([System.Security.Principal.SecurityIdentifier]).Value;$m=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$e=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);"$a|$m|$e"';
    let out = '';
    let child: cp.ChildProcess;
    try {
      child = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, shell: false, env: { ...process.env, PANDESH_ACL_FOLDER: folder } });
    } catch { resolve({ ownerIsMe: false }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ ownerIsMe: false }); }, 30_000);
    timer.unref?.();
    child.stdout?.on('data', (d) => { out += String(d); });
    child.on('error', () => { clearTimeout(timer); resolve({ ownerIsMe: false }); });
    child.on('close', () => {
      clearTimeout(timer);
      const m = /(S-1-[0-9-]+)\|(S-1-[0-9-]+)\|(True|False)/.exec(out);
      resolve(m ? { ownerIsMe: m[1] === m[2] || (m[1] === 'S-1-5-32-544' && m[3] === 'True'), mySid: m[2] } : { ownerIsMe: false });
    });
  });
}

/**
 * The functional proof: a tiny command, started THROUGH the confined launcher with the folder as its working directory, creates a
 * uniquely named file there. The file is checked and removed by this (normal) process.
 */
async function probeConfinedWrite(folder: string, launcherPath: string): Promise<{ ok: boolean; reason?: string }> {
  const name = `.pandesh-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  const file = path.join(folder, name);
  try {
    const env: NodeJS.ProcessEnv = {};
    for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT']) if (process.env[k]) env[k] = process.env[k];
    const r = await new Promise<{ code: number | null; err: string }>((resolve) => {
      let err = '';
      let child: cp.ChildProcess;
      try { child = spawnConfined({ launcherPath, command: `echo probe> "${file}"`, cwd: folder, env }); } catch (e) { resolve({ code: null, err: e instanceof Error ? e.message : String(e) }); return; }
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ code: null, err: `${err}\n[probe timed out]` }); }, 30_000);
      timer.unref?.();
      child.stderr?.on('data', (d) => { err += String(d); });
      child.stdout?.on('data', () => { /* ignored */ });
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, err: e.message }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, err }); });
    });
    if (!fs.existsSync(file)) return { ok: false, reason: `a confined command could not write in the folder (exit ${r.code}): ${r.err.trim().slice(0, 160)}` };
    return { ok: true };
  } finally { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } }
}

/**
 * Gives the owner-approved folder a Low mandatory label (inherited by everything in it), so a low-integrity command can change
 * files there and nowhere else, and returns ok ONLY after a confined command really wrote a file there (the probe). The exit
 * code of icacls proves nothing (`/C` makes it 0 even when every item was refused), so this reads the label back and looks for
 * per-item failure lines.
 *
 * Ownership is checked FIRST: a folder owned by another Windows account is never labelled. Labelling needs WRITE_OWNER on
 * every item; when it fails, Pandesh does not change any permission entry to make it work (ChatGPT review, Room #389): the
 * folder is reported as not prepared and the caller asks the owner for each command instead. No ACL is granted or removed.
 *
 * Runs once per folder per process (keyed by path and creation time; a cached folder still has its label read back, so a deleted
 * and recreated folder is prepared again). `/L` keeps icacls from following a junction or symlink to a target outside the folder.
 * The caller decides that the folder is the owner's to label (an Auto folder or a mission folder); this only refuses folders
 * that can never be one.
 */
export async function prepareConfinedFolder(folder: string, extra: { home?: string; protectedPaths?: string[]; force?: boolean; launcherPath?: string; hooks?: PrepareHooks } = {}): Promise<PrepareResult> {
  if (process.platform !== 'win32') return { ok: false, reason: 'the confined runner is Windows only' };
  const refusal = confinedFolderRefusal(folder, { ...extra, protectedPaths: [...(extra.protectedPaths ?? []), ...(defaultDataDir ? [defaultDataDir] : [])] });
  if (refusal) return { ok: false, reason: refusal };
  let real: string;
  let birth = 0;
  try {
    real = fs.realpathSync.native(folder);
    const st = fs.statSync(real);
    if (!st.isDirectory()) return { ok: false, reason: 'the folder is not a directory' };
    birth = st.birthtimeMs;
  } catch { return { ok: false, reason: 'the folder does not exist' }; }
  const again = confinedFolderRefusal(real, { ...extra, protectedPaths: [...(extra.protectedPaths ?? []), ...(defaultDataDir ? [defaultDataDir] : [])] });
  if (again) return { ok: false, reason: again };
  const key = `${lower(real)}|${birth}`;
  const run = extra.hooks?.icacls ?? runIcacls;
  if (labelled.has(key) && !extra.force) {
    if (await hasLowLabel(real, run)) return { ok: true, skipped: true };
    labelled.delete(key);
  }
  const known = refused.get(key);
  if (known && !extra.force) { if (Date.now() < known.until) return { ok: false, reason: known.reason, skipped: true }; refused.delete(key); }
  const inflight = preparing.get(key);
  if (inflight && !extra.force) return inflight;
  const work = prepareOnce(real, key, extra, run);
  preparing.set(key, work);
  try { return await work; } finally { preparing.delete(key); }
}

async function prepareOnce(real: string, key: string, extra: { force?: boolean; launcherPath?: string; hooks?: PrepareHooks }, run: NonNullable<PrepareHooks['icacls']>): Promise<PrepareResult> {
  const started = Date.now();
  const done = (r: PrepareResult): PrepareResult => ({ ...r, ms: Date.now() - started });
  const launcherPath = extra.launcherPath ?? confinedLauncherForUse();
  if (!launcherPath) return done({ ok: false, reason: 'the confined runner is not ready, so the folder cannot be proven' });
  const fail = (reason: string): PrepareResult => done({ ok: false, reason });
  const refuse = (reason: string): PrepareResult => { refused.set(key, { reason, until: Date.now() + REFUSED_FOR_MS }); return fail(reason); };

  let skipped = false;
  if (!extra.force && await hasLowLabel(real, run)) skipped = true;
  else {
    const label = async (): Promise<string | null> => {
      // The folder alone first: when that is refused, so is everything in it, and nobody waits for thousands of refusals.
      const first = await run([real, '/setintegritylevel', 'L', '/L', '/Q'], 30_000);
      if (first.code !== 0 || icaclsFailureLines(real, first.out).length > 0) return `could not label the folder (${icaclsFailureLines(real, first.out)[0]?.slice(0, 160) ?? `icacls exit ${first.code}`})`;
      const r = await run([real, '/setintegritylevel', '(OI)(CI)L', '/T', '/C', '/L', '/Q'], 10 * 60_000);
      const bad = icaclsFailureLines(real, r.out);
      if (r.code !== 0 || bad.length > 0) return `could not label the folder (${bad.length} item${bad.length === 1 ? '' : 's'} refused${bad[0] ? `, first: ${bad[0].slice(0, 160)}` : `, icacls exit ${r.code}`})`;
      if (!await hasLowLabel(real, run)) return 'the folder does not carry the Low label after labelling';
      return null;
    };
    // Whose folder it is decides before anything is changed in it.
    const who = await (extra.hooks?.owner ?? folderOwnership)(real);
    // A lookup that failed (a slow PC) is no answer that lasts.
    if (!who.ownerIsMe) return (who.mySid ? refuse : fail)('this folder belongs to another Windows account, so Pandesh cannot mark it (it will ask for each command instead)');
    const problem = await label();
    if (problem) return refuse(`${problem}; Pandesh will ask for each command instead`);
  }
  const proof = await (extra.hooks?.probe ?? probeConfinedWrite)(real, launcherPath);
  if (!proof.ok) return fail(proof.reason ?? 'a confined command could not write in the folder');
  labelled.add(key);
  return done({ ok: true, probed: true, ...(skipped ? { skipped: true } : {}) });
}


/** Test helper: forgets which folders were labelled in this process. */
export function forgetLabelledFoldersForTests(): void { labelled.clear(); refused.clear(); }

// ------------------------------------------------------------------ running

export interface ConfinedSpawn {
  /** The launcher compiled by ensureConfinedRunner. */
  launcherPath: string;
  command: string;
  cwd: string;
  /** The (already credential-free) environment of the command. */
  env: NodeJS.ProcessEnv;
  /** The low temp folder; defaults to LocalLow\Pandesh\tmp. */
  tempDir?: string;
}

/** The environment the confined command sees: the given one with its temp and cache folders on the low temp folder. */
export function confinedEnvironment(env: NodeJS.ProcessEnv, command: string, tempDir: string): NodeJS.ProcessEnv {
  // Nobody can answer a prompt in there: git must fail instead of waiting for a password or opening a sign-in window.
  return { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', TEMP: tempDir, TMP: tempDir, npm_config_cache: path.join(tempDir, 'npm-cache'), PIP_CACHE_DIR: path.join(tempDir, 'pip-cache'), [CONFINED_COMMAND_ENV]: command };
}

/**
 * Starts the launcher, which starts the command as a low-integrity process in a Job Object. The result is a normal ChildProcess:
 * the caller's timeout, output capture, process-tree kill and Stop-all registration work on it unchanged.
 */
export function spawnConfined(opts: ConfinedSpawn): cp.ChildProcess {
  const tempDir = opts.tempDir ?? confinedTempDir();
  try { fs.mkdirSync(path.join(tempDir, 'npm-cache'), { recursive: true }); fs.mkdirSync(path.join(tempDir, 'pip-cache'), { recursive: true }); } catch { /* the command will say so */ }
  return cp.spawn(opts.launcherPath, [opts.cwd, tempDir], {
    env: confinedEnvironment(opts.env, opts.command, tempDir),
    windowsHide: true,
    shell: false,
  });
}

/** True when the launcher itself failed (the command did not run): a distinct exit code and its own stderr line. */
export function launcherFailed(code: number | null, stderrText: string): boolean {
  return stderrText.includes(LAUNCHER_FAILURE_PREFIX) && code !== null && code >= LAUNCHER_EXIT.usage && code <= LAUNCHER_EXIT.assign;
}

/** The launcher to use for a command that must be confined, or null (fail closed: the caller must not run it in a plain shell). */
export function confinedLauncherForUse(): string | null {
  return defaultStatus.available && defaultStatus.launcherPath ? defaultStatus.launcherPath : null;
}
