/**
 * Commands that end programs by their name. A model tested its own page server and cleaned up with "Stop-Process -Name node -Force": every program of
 * that name on the PC ended, the running Pandesh among them (30 December 2026; the name stood behind the part of the command the card showed).
 *
 * A name is not an owner. For a name many programs share (node, python, a shell, Pandesh itself, a model's program) such a command is never run; for any
 * other name it asks, and says that every program of this name ends. What a job started it ends with command_stop, or by the id it kept.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Many programs run under these: Pandesh and its models, other assistants, the shell everything hangs on, Windows itself. */
const SHARED = ['node', 'deno', 'bun', 'npm', 'npx', 'python', 'pythonw', 'python3', 'py', 'java', 'javaw', 'dotnet', 'ruby', 'php', 'powershell', 'pwsh', 'cmd', 'conhost', 'bash', 'sh', 'wsl', 'git', 'windowsterminal', 'openconsole',
  'pandesh', 'karkedikha', 'electron', 'ollama', 'llama-server', 'llama-swap', 'strata', 'docker', 'claude', 'chatgpt', 'codex', 'code', 'explorer', 'svchost', 'csrss', 'dwm', 'winlogon', 'lsass', 'services', 'taskhostw'];
/** A condition instead of a name: what it hits is not known. */
const UNKNOWN = '*';

const NAME = String.raw`["']?[\w*?.+ -]*[\w*?]["']?`;
const LIST = String.raw`(${NAME}(?:\s*,\s*${NAME})*)`;
const ENDS = String.raw`(?:stop-process|spps|taskkill|terminate|\.kill\s*\(|\bkill\b)`;
const clean = (raw: string): string[] => raw.split(',').map((n) => n.trim().replace(/^["']|["']$/g, '').trim().replace(/\s+-.*$/, '').replace(/\.exe$/i, '').toLowerCase()).filter(Boolean);

/** The names of the programs this text ends, whoever started them. `*`: chosen by a condition, or all. Empty when it ends none by name. */
export function endedByName(text: string): string[] {
  const t = text.replace(/[`^]\r?\n/g, ' ').replace(/\\"/g, '"'); const out = new Set<string>();
  const add = (raw: string | undefined) => { for (const n of clean(raw ?? '')) out.add(n); };
  for (const m of t.matchAll(new RegExp(String.raw`\b(?:stop-process|spps|kill)\b[^|;\n]*?\s-(?:n|name|processname)[\s:]+${LIST}`, 'gi'))) add(m[1]);
  for (const m of t.matchAll(/\btaskkill\b[^|;&\n]*/gi)) {
    for (const x of m[0].matchAll(/[/-]im[\s:]+("[^"]+"|'[^']+'|[^\s"']+)/gi)) add(x[1]);
    if (!/[/-]pid\b/i.test(m[0])) for (const x of m[0].matchAll(/imagename\s+(?:eq|ne)\s+([^\s"']+)/gi)) add(/\bne\b/i.test(x[0]) ? UNKNOWN : x[1]);
  }
  // Get-Process node | Stop-Process; (Get-Process node).Kill(); Get-Process | Where-Object { $_.Name -like '*node*' } | Stop-Process
  for (const m of t.matchAll(new RegExp(String.raw`\b(?:get-process|gps)\b([^;\n]*?)${ENDS}`, 'gi'))) {
    const how = m[1]!; if (/\s-id\b/i.test(how) || /commandline|\bid\s+-eq|\.id\b/i.test(how)) continue;
    const named = new RegExp(String.raw`^\s+(?:-(?:n|name|processname)[\s:]+)?(?!-)${LIST}`, 'i').exec(how)?.[1];
    if (named) add(named); else { const words = [...how.matchAll(/["']([^"']{2,40})["']/g)].map((x) => x[1]!.replace(/[*^$.()|]/g, '')); if (words.length) for (const w of words) add(w); else out.add(UNKNOWN); }
  }
  // The list of all programs, filtered by name alone (with the command line as well it is one certain program).
  if (/win32_process|\bwmic\s+process\b/i.test(t) && /stop-process|taskkill|terminate|\bdelete\b|remove-ciminstance|remove-wmiobject/i.test(t) && !/commandline|parentprocessid/i.test(t)) for (const m of t.matchAll(/\bname\s*(?:=|-eq|-like|-match|like)\s*["'%*\\]*([\w.-]+)/gi)) add(m[1]);
  for (const m of t.matchAll(/(?:^|[\s;&|(])(?:pkill|killall)\s+((?:-{1,2}[\w=]+\s+)*)["']?([\w.*-]+)/gi)) add(m[2]);
  return [...out];
}

const matches = (name: string): boolean => {
  if (!/[*?]/.test(name)) return SHARED.includes(name);
  const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`); return SHARED.some((s) => re.test(s));
};

/** The scripts a command runs from its folder, as text: a kill written into a file ends the same programs. */
function scriptsOf(command: string, folder: string): string {
  let text = '';
  const read = (f: string) => { try { if (fs.statSync(f).size < 300_000) text += `\n${fs.readFileSync(f, 'utf8')}`; } catch { /* not there: nothing to read */ } };
  for (const m of command.matchAll(/(?:"([^"]+\.(?:ps1|cmd|bat|sh|mjs|cjs|js|ts|py))"|([^\s"'|;&]+\.(?:ps1|cmd|bat|sh|mjs|cjs|js|ts|py)))(?=$|[\s"'|;&])/gi)) read(path.resolve(folder, m[1] ?? m[2]!));
  const run = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+|run-script\s+)?([\w:.-]+)/i.exec(command)?.[1];
  if (run) try { text += `\n${String((JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.[run] ?? '')}`; } catch { /* no such file */ }
  return text;
}

/** Why the command is not run at all, or null. */
export function endsSharedPrograms(command: string, folder: string): string | null {
  const own = endedByName(command).filter(matches); const names = own.length ? own : endedByName(scriptsOf(command, folder)).filter(matches);
  if (!names.length) return null;
  const who = names.map((n) => (n === UNKNOWN ? 'any name' : n)).join(', ');
  return `Not run, and nothing of it was started: ${own.length ? 'it' : 'a script it runs'} ends EVERY program named ${who} on this PC, not only the one of this job. Pandesh itself and other people's work run under such names. `
    + 'To test a server: start it with its own command (for example node server.mjs 4000) in one call; Pandesh keeps it running and gives you its id. Look at it in the next call, then end it with command_stop and that id. '
    + 'A program you start inside a script: keep its id ($p = Start-Process ... -PassThru) and end only that one (Stop-Process -Id $p.Id). Do it that way now.';
}

/** For the card: what a command does that ends other programs by name. */
export function endsByNameReason(command: string): string | null {
  const names = endedByName(command); return names.length ? `ends EVERY program ${names.includes(UNKNOWN) ? 'that fits a condition' : `named ${names.join(', ')}`} on this PC` : null;
}
