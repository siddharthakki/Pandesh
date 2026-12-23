/**
 * What the memory of this PC goes to, by app and in words a person knows. "Is something eating all the memory?" named small programs and missed a
 * sandbox with 3.4 GB (three of three, 2026-12-23): the list was sorted by processor time, cut at 50, one line per process, and read a
 * field of Windows that is only 32 bits wide, so anything above 2 GB came out wrong.
 */
export interface ProcessRow { Id?: number; ProcessName?: string; CPU?: number | null; Bytes?: number; Description?: string | null }

/** All processes; the summing up is done here, not in PowerShell. WorkingSet64, never WorkingSet. */
export const PROCESS_SCRIPT = "Get-Process | Select-Object Id, ProcessName, @{N='CPU';E={if ($null -ne $_.CPU) {[math]::Round($_.CPU,1)}}}, @{N='Bytes';E={$_.WorkingSet64}}, Description | ConvertTo-Json -Compress";

/** Names Windows shows that say nothing to a person. */
const KNOWN: Array<[RegExp, string]> = [
  [/^vmmem_?windowssandbox$/i, 'Windows Sandbox (a virtual machine)'], [/^vmmem_?wsl$/i, 'Linux on Windows (WSL, also used by Docker; a virtual machine)'], [/^vmmem/i, 'a virtual machine (WSL, Docker, Sandbox or Hyper-V)'],
  [/^(?:vmware-vmx|virtualboxvm|vboxheadless|qemu-system.*)$/i, 'a virtual machine'], [/^vmwp$/i, 'Hyper-V, for virtual machines'],
  [/^msmpeng$/i, 'Windows Defender (virus scanner)'], [/^memory compression$/i, 'memory Windows has compressed'], [/^svchost$/i, 'Windows services'], [/^dwm$/i, 'Windows desktop (drawing the windows)'],
  [/^explorer$/i, 'Windows Explorer and taskbar'], [/^search(?:indexer|host|app|protocolhost)$/i, 'Windows search'], [/^(?:ollama.*|llama-server|llama-swap|koboldcpp)$/i, 'local AI models'], [/^(?:python|pythonw)[\d.]*$/i, 'Python programs'], [/^node$/i, 'Node.js programs'],
];

export function appOfProcess(name: string, description?: string | null): string {
  for (const [re, said] of KNOWN) if (re.test(name)) return said;
  const d = String(description ?? '').replace(/\s+/g, ' ').trim();
  return d && d.length <= 60 && !/^(?:electron|application|host process.*)$/i.test(d) ? d : name;
}

const size = (bytes: number): string => (bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : `${Math.round(bytes / 2 ** 20)} MB`);

export interface AppMemory { app: string; bytes: number; count: number; names: string[] }

/** The processes of one program are one app: its name in Task Manager is one, also when a helper describes itself differently. */
export function memoryByApp(rows: readonly ProcessRow[]): AppMemory[] {
  const byName = new Map<string, ProcessRow[]>();
  for (const r of rows) { const k = String(r.ProcessName ?? '').toLowerCase(); if (k && k !== 'idle') byName.set(k, [...(byName.get(k) ?? []), r]); }
  const apps = new Map<string, AppMemory>();
  for (const group of byName.values()) {
    const name = String(group[0].ProcessName); const largest = [...group].sort((a, b) => (b.Bytes ?? 0) - (a.Bytes ?? 0)).find((r) => r.Description) ?? group[0];
    const app = appOfProcess(name, largest.Description); const e = apps.get(app) ?? { app, bytes: 0, count: 0, names: [] };
    e.bytes += group.reduce((n, r) => n + Math.max(0, Number(r.Bytes) || 0), 0); e.count += group.length; e.names.push(name); apps.set(app, e);
  }
  return [...apps.values()].sort((a, b) => b.bytes - a.bytes);
}

/** The tool's text: first the answer to "what uses the memory", then single processes with their ids (for ending one). */
export function describeProcesses(rows: readonly ProcessRow[]): string {
  if (!rows.length) return '(no processes)';
  const line = (r: ProcessRow) => `${r.Id ?? '?'} ${r.ProcessName ?? '?'} (CPU ${r.CPU ?? 'not readable'}, ${size(Number(r.Bytes) || 0)})`;
  const byMemory = [...rows].sort((a, b) => (b.Bytes ?? 0) - (a.Bytes ?? 0)).slice(0, 25); const shown = new Set(byMemory.map((r) => r.Id));
  const byCpu = [...rows].filter((r) => !shown.has(r.Id)).sort((a, b) => (b.CPU ?? 0) - (a.CPU ?? 0)).slice(0, 15);
  return ['MEMORY BY APP, largest first (all processes of one app added up; name these to the user, with the size):',
    ...memoryByApp(rows).slice(0, 12).map((a, i) => `${i + 1}. ${a.app}: ${size(a.bytes)}${a.count > 1 ? `, ${a.count} processes` : ''}${a.names.length === 1 && a.names[0].toLowerCase() === a.app.toLowerCase() ? '' : ` [${a.names.slice(0, 4).join(', ')}]`}`),
    '', 'SINGLE PROCESSES (id, name, processor time in seconds since start, memory), largest memory first:', ...byMemory.map(line), '', 'MORE WITH THE MOST PROCESSOR TIME:', ...byCpu.map(line)].join('\n');
}
