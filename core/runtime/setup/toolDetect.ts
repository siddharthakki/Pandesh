/**
 * Read-only detection of the programs Pandesh can use (Blender, ComfyUI, FFmpeg, ...): PATH, standard install folders,
 * then the Windows registry (App Paths + uninstall keys, read only). Never writes anything, never starts the tool.
 * Every outside lookup is injectable so tests use fakes.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runPowerShellScript } from '../windowsShellExec';

export interface ToolSpec {
  id: string;
  label: string;
  /** Executable file names, in order of preference. */
  exes: string[];
  /** Folders to look in; `*` as a whole path segment matches every sub-folder (Program Files\Blender Foundation\*). */
  dirs: string[];
  /** Matched against uninstall-key display names. */
  displayName?: RegExp;
  /** Env var naming an explicit path (the optional configured path). */
  envVar?: string;
  /** What the tool is for, shown when it is missing. */
  why: string;
  /** winget package id, when one exists. */
  winget?: string;
  /** Where to download it otherwise. */
  url: string;
}

const pf = (sub: string) => [`C:\\Program Files\\${sub}`, `C:\\Program Files (x86)\\${sub}`];
const local = (sub: string) => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), sub);

export const TOOL_SPECS: readonly ToolSpec[] = [
  { id: 'blender', label: 'Blender', exes: ['blender.exe'], dirs: pf('Blender Foundation\\*'), displayName: /^blender\b/i, envVar: 'KARKEDIKHA_BLENDER_BIN', why: '3D scenes and renders in the Workshop.', winget: 'BlenderFoundation.Blender', url: 'https://www.blender.org/download/' },
  { id: 'comfyui', label: 'ComfyUI', exes: ['ComfyUI.exe'], dirs: [local('Programs\\ComfyUI'), local('Programs\\comfyui-electron')], displayName: /comfyui/i, envVar: 'KARKEDIKHA_COMFYUI_BIN', why: 'Local image generation.', url: 'https://www.comfy.org/download' },
  { id: 'ffmpeg', label: 'FFmpeg', exes: ['ffmpeg.exe'], dirs: [...pf('ffmpeg\\bin'), 'C:\\ffmpeg\\bin'], displayName: /ffmpeg/i, envVar: 'KARKEDIKHA_FFMPEG_BIN', why: 'Video and audio editing.', winget: 'Gyan.FFmpeg', url: 'https://ffmpeg.org/download.html' },
  { id: 'opencode', label: 'OpenCode', exes: ['opencode.exe', 'opencode.cmd'], dirs: [local('Programs\\opencode'), path.join(os.homedir(), '.opencode', 'bin')], displayName: /opencode/i, why: 'A second coding agent Pandesh can hand work to.', url: 'https://opencode.ai' },
  { id: 'claude-code', label: 'Claude Code', exes: ['claude.exe', 'claude.cmd'], dirs: [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), 'AppData', 'Roaming', 'npm')], displayName: /claude code/i, why: 'A coding agent Pandesh can hand work to.', url: 'https://claude.com/claude-code' },
  { id: 'git', label: 'Git', exes: ['git.exe'], dirs: [...pf('Git\\cmd'), local('Programs\\Git\\cmd')], displayName: /^git\b/i, why: 'Version history for projects Pandesh edits.', winget: 'Git.Git', url: 'https://git-scm.com/download/win' },
  { id: 'python', label: 'Python', exes: ['python.exe'], dirs: [local('Programs\\Python\\*'), ...pf('Python*')], displayName: /^python \d/i, why: 'Scripts and data work.', winget: 'Python.Python.3.12', url: 'https://www.python.org/downloads/' },
];

/** Not in TOOL_SPECS (it is an engine, handled by the doctor's engine findings). */
export const OLLAMA_SPEC: ToolSpec = { id: 'ollama', label: 'Ollama', exes: ['ollama.exe'], dirs: [local('Programs\\Ollama'), ...pf('Ollama')], displayName: /^ollama/i, why: 'Runs models on this PC.', winget: 'Ollama.Ollama', url: 'https://ollama.com/download' };

export interface DetectDeps {
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  readdir?: (p: string) => string[];
  /** PATH folders; default from env.PATH. */
  pathDirs?: string[];
  /** Registry (read only): App Paths default values by exe name, and uninstall entries. */
  registry?: () => Promise<RegistryFacts>;
}
export interface RegistryFacts { appPaths: Record<string, string>; uninstall: Array<{ name: string; location: string | null }> }
export interface ToolFound { id: string; label: string; found: boolean; path: string | null; via: 'configured' | 'path' | 'standard' | 'registry' | null }

const isDir = (d: DetectDeps) => d.exists ?? ((p: string) => fs.existsSync(p));
const listDir = (d: DetectDeps) => d.readdir ?? ((p: string) => { try { return fs.readdirSync(p); } catch { return []; } });

/** Expands a `*` path segment into the sub-folders that exist (newest name first). */
function expand(dir: string, d: DetectDeps): string[] {
  const parts = dir.split(/[\\/]/);
  const wild = parts.findIndex((p) => p.includes('*'));
  if (wild < 0) return [dir];
  const base = parts.slice(0, wild).join('\\');
  const rx = new RegExp(`^${parts[wild].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
  const rest = parts.slice(wild + 1).join('\\');
  return listDir(d)(base).filter((n) => rx.test(n)).sort().reverse().map((n) => path.win32.join(base, n, rest));
}

export function detectToolSync(spec: ToolSpec, d: DetectDeps = {}, reg: RegistryFacts | null = null): ToolFound {
  const env = d.env ?? process.env;
  const exists = isDir(d);
  const miss: ToolFound = { id: spec.id, label: spec.label, found: false, path: null, via: null };
  const hit = (p: string, via: NonNullable<ToolFound['via']>): ToolFound => ({ id: spec.id, label: spec.label, found: true, path: p, via });
  const configured = spec.envVar ? env[spec.envVar]?.trim() : '';
  if (configured && exists(configured)) return hit(configured, 'configured');
  const pathDirs = d.pathDirs ?? String(env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  for (const dir of pathDirs) for (const exe of spec.exes) { const p = path.win32.join(dir, exe); if (exists(p)) return hit(p, 'path'); }
  for (const dir of spec.dirs) for (const real of expand(dir, d)) for (const exe of spec.exes) { const p = path.win32.join(real, exe); if (exists(p)) return hit(p, 'standard'); }
  if (reg) {
    for (const exe of spec.exes) { const p = reg.appPaths[exe.toLowerCase()]; if (p && exists(p)) return hit(p, 'registry'); }
    if (spec.displayName) {
      for (const u of reg.uninstall) {
        if (!u.location || !spec.displayName.test(u.name)) continue;
        for (const exe of spec.exes) { const p = path.win32.join(u.location, exe); if (exists(p)) return hit(p, 'registry'); }
      }
    }
  }
  return miss;
}

/** Reads App Paths and uninstall keys (HKLM + HKCU, read only) in one bounded PowerShell call. Empty on any failure. */
export async function readRegistryFacts(exeNames: string[], ms = 4_000): Promise<RegistryFacts> {
  const empty: RegistryFacts = { appPaths: {}, uninstall: [] };
  const names = exeNames.map((n) => `'${n.replace(/'/g, '')}'`).join(',');
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$r = @{ appPaths = @{}; uninstall = @() }',
    `foreach ($n in @(${names})) { foreach ($h in 'HKLM','HKCU') { $v = (Get-ItemProperty -Path "$($h):\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$n")."(default)"; if ($v) { $r.appPaths[$n.ToLower()] = $v.Trim('"'); break } } }`,
    '$keys = @("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*")',
    'foreach ($p in Get-ItemProperty -Path $keys) { if ($p.DisplayName) { $r.uninstall += @{ name = [string]$p.DisplayName; location = [string]$p.InstallLocation } } }',
    '$r | ConvertTo-Json -Depth 4 -Compress',
  ].join('\n');
  try {
    const res = await runPowerShellScript(script, { timeoutMs: ms, maxOutputChars: 400_000 });
    if (res.exitCode !== 0) return empty;
    const j = JSON.parse(String(res.output)) as { appPaths?: Record<string, string>; uninstall?: Array<{ name?: string; location?: string }> | { name?: string; location?: string } };
    const un = Array.isArray(j.uninstall) ? j.uninstall : j.uninstall ? [j.uninstall] : [];
    return { appPaths: j.appPaths ?? {}, uninstall: un.filter((u) => u.name).map((u) => ({ name: String(u.name), location: u.location ? String(u.location) : null })) };
  } catch { return empty; }
}

/** Detects every tool; touches the registry only if PATH and standard folders left something unfound. */
export async function detectTools(d: DetectDeps = {}, specs: readonly ToolSpec[] = TOOL_SPECS): Promise<ToolFound[]> {
  const first = specs.map((s) => detectToolSync(s, d));
  if (first.every((f) => f.found)) return first;
  const reg = await (d.registry ?? (() => readRegistryFacts(specs.flatMap((s) => s.exes))))();
  return specs.map((s, i) => (first[i].found ? first[i] : detectToolSync(s, d, reg)));
}

/** The Blender executable, or null. `KARKEDIKHA_BLENDER_BIN` is the optional configured path. Sync (PATH + standard folders). */
export function findBlenderExecutable(d: DetectDeps = {}): string | null {
  return detectToolSync(TOOL_SPECS[0], d).path;
}
