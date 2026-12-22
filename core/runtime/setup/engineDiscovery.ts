/**
 * Engines that listen somewhere other than their usual port (first-run setup). Read-only: one bounded PowerShell call
 * lists the listening TCP ports owned by KNOWN engine programs (an allowlist by executable name). Nothing here says an
 * engine is "found": the caller confirms every port over HTTP (firstRunProbe.ts). A process name alone proves nothing.
 */
import { runPowerShellScript } from '../windowsShellExec';

/** One listening socket owned by a program whose name is on the allowlist. */
export interface Listener { port: number; address: string; name: string; parent?: string }
export interface EngineProgram { program: string; label: string; style: 'ollama' | 'openai' }
export interface DiscoveredEngine { id: string; label: string; baseUrl: string; style: 'ollama' | 'openai' }

const PROGRAMS: ReadonlyArray<{ exe: RegExp } & EngineProgram> = [
  { exe: /^ollama\.exe$/i, program: 'ollama', label: 'Ollama', style: 'ollama' },
  { exe: /^llama-swap\.exe$/i, program: 'llama-swap', label: 'llama-swap', style: 'openai' },
  { exe: /^llama-server\.exe$/i, program: 'llama-cpp', label: 'llama.cpp server', style: 'openai' },
  { exe: /^(?:LM Studio|lms)\.exe$/i, program: 'lm-studio', label: 'LM Studio', style: 'openai' },
  { exe: /^koboldcpp[\w.-]*\.exe$/i, program: 'koboldcpp', label: 'KoboldCpp', style: 'openai' },
  { exe: /^local-ai\.exe$/i, program: 'local-ai', label: 'LocalAI', style: 'openai' },
  { exe: /^(?:jan|cortex-server)\.exe$/i, program: 'jan', label: 'Jan', style: 'openai' },
];
/** Their child processes are their own workers, not separate engines. */
const PARENTS = /^(?:ollama|llama-swap)\.exe$/i;
/** More than this many candidates is not a real PC; the rest are left out. */
export const MAX_DISCOVERED = 12;

const LOOPBACK: Readonly<Record<string, string>> = { '127.0.0.1': '127.0.0.1', '0.0.0.0': '127.0.0.1', '::': '127.0.0.1', '::1': '[::1]' };

export function engineProgramOf(name: string): EngineProgram | null {
  const p = PROGRAMS.find((x) => x.exe.test(name));
  return p ? { program: p.program, label: p.label, style: p.style } : null;
}

/** Pure: the listeners worth asking over HTTP, one per port, lowest port first. Only loopback or any-address sockets. */
export function engineListeners(rows: readonly Listener[]): DiscoveredEngine[] {
  const byPort = new Map<number, DiscoveredEngine>();
  for (const r of [...rows].sort((a, b) => a.port - b.port)) {
    const program = engineProgramOf(String(r.name ?? ''));
    const host = LOOPBACK[String(r.address ?? '')];
    const port = Number(r.port);
    if (!program || !host || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    if (r.parent && PARENTS.test(r.parent) && String(r.parent).toLowerCase() !== String(r.name).toLowerCase()) continue;
    if (!byPort.has(port)) byPort.set(port, { id: `${program.program}-${port}`, label: program.label, baseUrl: `http://${host}:${port}`, style: program.style });
  }
  return [...byPort.values()].slice(0, MAX_DISCOVERED);
}

const SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$all = @{}',
  'foreach ($p in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name) { $all[[int]$p.ProcessId] = $p }',
  '$o = foreach ($c in Get-NetTCPConnection -State Listen) { $p = $all[[int]$c.OwningProcess]; if ($p -and $p.Name -match "^(ollama|llama-swap|llama-server|LM Studio|lms|koboldcpp[\\w.-]*|local-ai|jan|cortex-server)\\.exe$") { @{ port = [int]$c.LocalPort; address = [string]$c.LocalAddress; name = [string]$p.Name; parent = [string]$all[[int]$p.ParentProcessId].Name } } }',
  'ConvertTo-Json -InputObject @($o) -Compress',
].join('\n');

/** Through Core's sanctioned PowerShell runner (kill switch, sanitized environment, bounded). Empty on any failure. */
export async function queryEngineListeners(ms: number, run: typeof runPowerShellScript = runPowerShellScript): Promise<Listener[]> {
  try {
    const r = await run(SCRIPT, { timeoutMs: ms, maxOutputChars: 20_000 });
    if (r.exitCode !== 0) return [];
    const j = JSON.parse(String(r.output)) as Listener | Listener[] | null;
    return (Array.isArray(j) ? j : j ? [j] : []).filter((x) => x && typeof x.port === 'number' && typeof x.name === 'string');
  } catch { return []; }
}

/** The real list, kept for a few seconds: readiness is read again and again while setup waits for something. */
let cached: { at: number; rows: Promise<Listener[]> } | null = null;
export function cachedEngineListeners(ms: number, now: number = Date.now()): Promise<Listener[]> {
  if (!cached || now - cached.at > 10_000) cached = { at: now, rows: queryEngineListeners(ms) };
  return cached.rows;
}
