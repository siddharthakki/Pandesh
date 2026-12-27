/**
 * What a program that ran in this turn has read. 260 reports went through a small script that was written, tested and corrected, every line came out
 * right, and under the answer stood "47 of them were not opened one by one, so the answer may not cover all of them" (packaged app, 27 Dec 2026).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Call } from './turnFacts';

const SCRIPT = /(?:^|[\s"'])((?:[A-Za-z]:)?[^\s"'<>|]+\.(?:py|m?js|cjs|ts|ps1|rb|r|sh))(?=$|[\s"'])/gi;
const GOES_THROUGH = /\b(?:listdir|scandir|glob|iglob|rglob|iterdir|os\.walk|readdir(?:Sync)?|Get-ChildItem|gci|Dir\[|list\.files)\b/i;
const MAX_BYTES = 300_000;

/** A folder counts when a program that ended without an error goes through folders and names it; a file, when such a program names it. */
export function readByProgram(calls: readonly Call[], workspace: string | null): (target: string) => boolean {
  if (!workspace) return () => false;
  const texts: string[] = [];
  for (const c of calls) {
    if (c.status !== 'completed' || (c.tool !== 'run_checks' && c.tool !== 'run_command')) continue;
    const a = (c.args ?? {}) as { command?: unknown; workspacePath?: unknown }; const command = String(a.command ?? '');
    const base = typeof a.workspacePath === 'string' && path.isAbsolute(a.workspacePath) ? a.workspacePath : workspace;
    for (const m of command.matchAll(SCRIPT)) {
      const file = path.resolve(base, m[1]);
      try { if (fs.statSync(file).size <= MAX_BYTES) texts.push(fs.readFileSync(file, 'utf8').replace(/^\s*(?:#|\/\/).*$/gm, '')); } catch { /* the program is gone: nothing is known */ }
    }
  }
  return (target) => {
    const name = path.basename(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); if (!name) return false;
    const isFile = Boolean(path.extname(target)); const quoted = new RegExp(`["'\`](?:[^"'\`\\n]*[\\\\/])?${name}(?:[\\\\/][^"'\`\\n]*)?["'\`]`, 'i');
    return texts.some((t) => quoted.test(t) && (isFile || GOES_THROUGH.test(t)));
  };
}
