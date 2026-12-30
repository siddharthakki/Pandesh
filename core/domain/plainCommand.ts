/**
 * Two kinds of commands an Auto folder asked about although nothing in them needs a person (30 December 2026: a job of one night asked 23 times,
 * eleven times to count error lines with PowerShell and twelve times to delete a file it had written itself a minute before).
 * It matters where Windows cannot hold a command inside the folder (confinedRunner.ts); a second drive is often like that.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The command as an Auto folder judges it, when Core has already settled a part of it. A symbol: no model and no stored card can set it. */
export const JUDGED_COMMAND = Symbol('judgedCommand');

const DELETES = /^(?:(?:del|erase)((?:\s+\/[fq])*)|(rmdir|rd)|remove-item)\s+(.+)$/i;
const NAME = /^(?:"([^"*?%$`^<>|&;]+)"|([^\s"'*?%$`^<>|&;,()]+))$/;

/**
 * The command without the parts that delete only what this job made: files named one by one, inside the folder, that `own` knows or that are not
 * there yet (the command writes them itself), and empty folders. Everything else stays and is judged as before.
 */
export function withoutOwnDeletes(command: string, where: string, own: (file: string) => boolean): string {
  if (!/\b(?:del|erase|rmdir|rd|remove-item)\b/i.test(command) || /[\n`^]/.test(command) || !path.isAbsolute(where)) return command;
  let root: string; try { root = fs.realpathSync.native(where); } catch { return command; }
  // Quoted text stays whole; a separator between quotes is no separator.
  const parts = command.match(/(?:"[^"]*"|(?:\d?>&\d)|[^;&|"])+|[;&|]+|"/g) ?? [];
  if (parts.join('') !== command) return command;
  // After "cd" a name means another place.
  if (parts.some((p) => /^\s*\(?\s*(?:cd|chdir|pushd|popd|set-location|sl)\b/i.test(p))) return command;
  const settled = (part: string): boolean => {
    const m = DELETES.exec(part.trim().replace(/\s+\d?>\s*nul$/i, '')); if (!m) return false;
    const words = m[3].match(/"[^"]*"|\S+/g) ?? [];
    return words.length > 0 && words.every((w) => {
      const n = NAME.exec(w); const name = n?.[1] ?? n?.[2]; if (!name || /^[-/]/.test(name) || name.includes(':') && !path.isAbsolute(name)) return false;
      const full = path.resolve(where, name); const inside = path.relative(where, full); if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return false;
      let st: fs.Stats; try { st = fs.lstatSync(full); } catch { return !m[2]; }
      // Behind a link the name means a file somewhere else.
      try { if (st.isSymbolicLink() || path.relative(root, fs.realpathSync.native(full)).toLowerCase() !== inside.toLowerCase()) return false; } catch { return false; }
      return m[2] ? st.isDirectory() : st.isFile() && own(full);
    });
  };
  const kept = parts.filter((p, i) => /^[;&|]+$/.test(p) || parts[i - 1] === '|' || !settled(p));
  return kept.length === parts.length ? command : kept.join('').replace(/^[\s;&|]+|[\s;&|]+$/g, '');
}

/** The files that the command writes with ">" and that are not there yet: once it has run they are of its own making. */
export function writesNewFiles(command: string, where: string): string[] {
  if (!path.isAbsolute(where) || /(?:^|[;&|(]\s*)(?:cd|chdir|pushd|popd|set-location|sl)\b/i.test(command)) return [];
  return [...command.replace(/\d?>&\d/g, ' ').matchAll(/>>?\s*("[^"]*"|[^\s;&|<>()]+)/g)].flatMap((m) => {
    const n = NAME.exec(m[1]); const name = n?.[1] ?? n?.[2]; if (!name || /^nul$/i.test(name)) return [];
    const full = path.resolve(where, name); const inside = path.relative(where, full); return !inside || inside.startsWith('..') || path.isAbsolute(inside) || fs.existsSync(full) ? [] : [full];
  });
}

const CMDLETS = new Set(['get-content', 'get-location', 'gl', 'gc', 'select-string', 'sls', 'select-object', 'select', 'where-object', 'where', '?', 'foreach-object', '%', 'measure-object', 'measure', 'sort-object', 'sort', 'group-object', 'group', 'out-string', 'write-output', 'write-host', 'echo', 'test-path', 'get-childitem', 'gci', 'get-item', 'format-table', 'ft', 'format-list', 'fl', 'compare-object', 'convertfrom-json', 'convertto-json', 'get-date', 'join-path', 'split-path',
  'if', 'else', 'elseif', 'foreach', 'in',
  // The programs of a workspace: an Auto folder runs them without PowerShell around them too.
  'npx', 'npm', 'node', 'python', 'py', 'pytest', 'tsc', 'vitest', 'git', 'cargo', 'go', 'dotnet']);
const METHODS = /^(?:count|split|trim|trimstart|trimend|replace|contains|startswith|endswith|substring|tostring|matches|match|ismatch|join|tolower|toupper|indexof|escape|round)$/i;
const TYPES = /^\[(?:regex|math|string|int|double|char|datetime|array|\d+|-\d+|\$\w+)/i;
const WRAPPED = /\b(?:powershell|pwsh)(?:\.exe)?((?:\s+-(?:noprofile|nologo|noninteractive))*)\s+-c(?:ommand)?\s+"((?:[^"\\]|\\.)*)"(?=\s*(?:$|[;&|]))/gi;

/** Whether this PowerShell text only reads, counts, prints and starts the programs of a workspace. In doubt no. */
export function plainPowershell(text: string): boolean {
  // What stands between quotes is a value, unless PowerShell works it out.
  let bare = ''; for (const m of text.matchAll(/'(?:[^']|'')*'|"(?:[^"`]|`.)*"|[^'"]+|./gs)) { const s = m[0]; if (/^".*"$/s.test(s)) { if (s.includes('$(')) return false; bare += ' "" '; } else if (/^'.*'$/s.test(s)) bare += ' "" '; else if (/['"`]/.test(s)) return false; else bare += s; }
  bare = bare.replace(/\d>&\d/g, ' ');
  // No call operator, no redirection, no subexpression, no property of a file set.
  if (/[&<>@#]|\$\(|::(?!\w+\s*\()|\.\w+\s*=/.test(bare)) return false;
  for (const m of bare.matchAll(/(?:\.|::)\s*(\w+)\s*\(/g)) if (!METHODS.test(m[1])) return false;
  for (const piece of bare.split(/[;|\n{}()=]/)) {
    const word = piece.trim().split(/\s+/)[0]; if (!word) continue;
    if (/^(?:\$[\w:.[\]-]+[,+]?|""|-\w+|[\d.,]+|[+\-*/,!]|\.\w+|\]\S*)$/.test(word) && word !== '.' || TYPES.test(word)) continue;
    if (!CMDLETS.has(word.toLowerCase())) return false;
    // "ForEach-Object Delete" calls that method of every item; a block is read like the rest.
    if (/^(?:foreach-object|%)$/i.test(word) && piece.trim() !== word) return false;
  }
  return true;
}

/** The command with every plain `powershell -Command "…"` replaced by what stands in it, and whether all of them were plain. */
export function openedPowershell(command: string): { command: string; settled: string } {
  let settled = command; let open = command;
  for (const m of command.matchAll(WRAPPED)) { const inner = m[2].replace(/\\"/g, '"'); if (!plainPowershell(inner)) continue; open = open.replace(m[0], () => inner); settled = settled.replace(m[0], ' '); }
  return { command: open, settled };
}
