/**
 * A command that a restart cut off: may it run again? (dry run 2026-12-23: a job was never allowed to repeat `node check.mjs 50` after a restart
 * in the middle of it, tried nothing else, and ended "without progress".)
 *
 * Yes, when a second run can touch nothing outside: Windows held the first run inside the job's folder and will hold the next one, and the
 * command has no way to the network. The confined runner does NOT close the network (confinedRunner.ts), so that second half is read from the
 * command and the code in the folder, and in doubt the answer is no: only `node` or `python` on a script in the folder, no network word in any
 * code there, and no module that Core does not know to be local. It is a reading of code, not a wall: it is for a job's own scripts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { decidePermission } from '../domain/permissionModes';

const NODE_LOCAL = new Set(['fs', 'fs/promises', 'path', 'url', 'util', 'zlib', 'assert', 'assert/strict', 'crypto', 'os', 'test', 'events', 'buffer', 'string_decoder', 'stream', 'stream/promises', 'readline', 'readline/promises', 'timers', 'timers/promises', 'perf_hooks', 'process', 'querystring']);
const PYTHON_LOCAL = new Set(['sys', 'os', 're', 'json', 'csv', 'math', 'cmath', 'pathlib', 'datetime', 'time', 'random', 'collections', 'itertools', 'functools', 'operator', 'typing', 'dataclasses', 'statistics', 'decimal', 'fractions', 'string', 'io', 'hashlib', 'unittest', 'argparse', 'shutil', 'tempfile', 'zipfile', 'textwrap', 'glob', 'copy', 'enum', 'abc', 'contextlib', 'heapq', 'bisect', 'calendar', '__future__']);
/** Network, other programs, or code that is only decided while it runs. */
const WAY_OUT = /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|child_process|worker_threads|eval|execSync|spawn(?:Sync)?|getBuiltinModule|createRequire|dlopen|importlib|__import__|subprocess|ctypes)\b|\b(?:https?|ftp|wss?):|\bprocess\s*\.\s*binding\b|\bnew\s+Function\b|\bos\s*\.\s*(?:system|popen|exec\w*|spawn\w*|startfile)\b|(?<![.\w])exec\s*\(|\\\\\\\\\w|r["']\\\\\w/;
const CODE = /\.(?:[mc]?[jt]s|[jt]sx|py)$/i;
const MOST_FILES = 1_000, MOST_BYTES = 10 * 1024 * 1024;

function codeIn(root: string): string[] | null {
  const files: string[] = []; const queue = [root]; let looked = 0;
  while (queue.length) {
    let entries: fs.Dirent[]; const dir = queue.shift()!;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      if (++looked > 20_000 || files.length > MOST_FILES) return null;
      if (e.isSymbolicLink()) return null; // what lies behind it is not in the folder
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git' && e.name !== '__pycache__') queue.push(path.join(dir, e.name)); } else if (CODE.test(e.name)) files.push(path.join(dir, e.name));
    }
  }
  return files;
}

/** Every module this code names is part of the language and local, or lies in the folder (which is read as a whole). */
function onlyLocalModules(file: string, text: string, root: string): boolean {
  if (/\.py$/i.test(file)) {
    const own = (name: string) => [path.dirname(file), root].some((d) => fs.existsSync(path.join(d, `${name}.py`)) || fs.existsSync(path.join(d, name)));
    for (const m of text.matchAll(/^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import\b|import[ \t]+([^\n#;]+))/gm)) {
      const names = m[1] ? [m[1]] : m[2].split(',').map((n) => n.trim().split(/\s+/)[0]);
      if (names.some((n) => !n.startsWith('.') && !PYTHON_LOCAL.has(n.split('.')[0]) && !own(n.split('.')[0]))) return false;
    }
    return true;
  }
  const local = (name: string) => /^\.\.?(?:\/|$)/.test(name) || NODE_LOCAL.has(name.replace(/^node:/, ''));
  for (const m of text.matchAll(/\b(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?(["'])([^"'\n]+)\1/g)) if (!local(m[2])) return false;
  // import(...) and require(...): a plain name, or one that begins in the folder ("./src/" + name).
  for (const m of text.matchAll(/\b(?:import|require)\s*\(\s*(?:(["'`])([^"'`\n]*)\1?)?/g)) if (!m[1] || !local(m[2].split('${')[0])) return false;
  return true;
}

/** Whether this command, run in `cwd`, has no way to the network that Core can see. In doubt false. */
export function staysOffTheNetwork(command: string, cwd: string, root: string): boolean {
  if (WAY_OUT.test(command) || /[`%^]|\$\(|\\\\\w|\/\/\w/.test(command)) return false;
  let ranScript = false;
  for (const part of command.split(/&&|\|\||[;&|\n]/).map((p) => p.trim()).filter(Boolean)) {
    if (/^(?:cd|echo|dir|type|mkdir)\b/i.test(part)) { if (/^cd\b/i.test(part) && !/^cd\s+(?:\/d\s+)?"?[\w. \\/-]+"?$/i.test(part)) return false; if (/^cd\b/i.test(part)) cwd = path.resolve(cwd, part.replace(/^cd\s+(?:\/d\s+)?/i, '').replace(/"/g, '')); continue; }
    const m = /^(?:node(?:\.exe)?(?:\s+--test)?|python3?(?:\.exe)?|py)\s+(?:"([^"]+)"|([^\s"]+))/i.exec(part);
    const script = m?.[1] ?? m?.[2]; if (!script || !CODE.test(script)) return false;
    const full = path.resolve(cwd, script); const inside = path.relative(root, full);
    if (inside.startsWith('..') || path.isAbsolute(inside) || !fs.existsSync(full)) return false;
    ranScript = true;
  }
  if (!ranScript) return false;
  const files = codeIn(root); if (!files) return false;
  let bytes = 0;
  for (const f of files) {
    let text: string; try { text = fs.readFileSync(f, 'utf8'); } catch { return false; }
    bytes += text.length; if (bytes > MOST_BYTES) return false;
    if (WAY_OUT.test(text) || !onlyLocalModules(f, text, root)) return false;
  }
  return true;
}

const parse = (s: string): Record<string, unknown> => { try { return (JSON.parse(s) ?? {}) as Record<string, unknown>; } catch { return {}; } };
const words = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

/**
 * Whether the cut-off runs of this command were held inside the folder by Core's own approval (never one a person approved to run freely), the
 * next one would be held too, and it stays off the network.
 */
export function heldAndLocal(db: CoreDatabase, input: { attemptId: string; interruptedIn: readonly string[]; command: string; cwd: string; root: string | null }): boolean {
  const { root, command, cwd } = input;
  if (!root) return false;
  const heldNow = (attemptId: string) => Boolean(decidePermission(db, { attemptIds: [attemptId], toolName: 'run_checks', arguments: { toolName: 'run_checks', command, workingDirectory: cwd }, mutating: true, workspaceRoot: root }).confinedFolder);
  if (!heldNow(input.attemptId)) return false;
  for (const id of new Set(input.interruptedIn)) {
    const cards = db.all<{ status: string; summary: string }>('SELECT status, summary FROM approvals WHERE attemptId = ?', [id]).map((a) => ({ status: a.status, s: parse(a.summary) })).filter((a) => a.s.toolName === 'run_checks' && words(a.s.command) === words(command));
    if (!cards.length || cards.some((a) => a.status !== 'approved' || a.s.policyDecision !== 'auto_authorize') || !heldNow(id)) return false;
  }
  return staysOffTheNetwork(command, cwd, root);
}
