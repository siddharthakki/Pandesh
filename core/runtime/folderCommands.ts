/**
 * How a folder's project is tested and built, as Pandesh itself has seen it work. A coding tool learns that from AGENTS.md; most folders have none, and
 * each new chat and each part of a long job looked for the command again. Only commands that passed are kept, only of the kind that checks or builds,
 * the newest few of each folder. They are a record, not a permission: running one asks as ever.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { redactSecrets as redactCredentialShapes } from '../platform/credentialStore';

const KEY = 'folder_commands'; const FOLDERS = 60; const EACH = 5;
interface Worked { command: string; at: string; seconds: number; tests?: number }
type Book = Record<string, Worked[]>;

const PROGRAM = /^(?:npm|pnpm|yarn|npx|node|bun|deno|python3?|py|pytest|uv|dotnet|cargo|go|mvn|gradle|make|tsc|vitest|jest|\.[\\/]gradlew(?:\.bat)?)\b/i;
const CHECKS = /(?:^|[\s:/\\._-])(?:tests?|spec|build|lint|check|checks|typecheck|tsc|vitest|jest|pytest|compile|verify)(?=$|[\s:/\\._-])|--test\b/i;
/** An option or a setting that carries a secret, or any long run of letters and digits that could be one. */
const MAY_BE_SECRET = /(?:token|key|secret|passw(?:or)?d|pwd|auth|credential|bearer)|[A-Za-z0-9_+=-]{28,}/i;
const keyOf = (folder: string) => path.resolve(folder).toLowerCase();

/** Whether a command is worth remembering: it checks or builds, is one plain line, and holds nothing secret. */
export function tellsHowToCheck(command: string): boolean {
  const c = command.trim();
  return c.length > 0 && c.length <= 200 && !/[\r\n;|<>`]/.test(c) && PROGRAM.test(c) && CHECKS.test(c) && !MAY_BE_SECRET.test(c) && redactCredentialShapes(c) === c;
}

export function rememberCommand(db: CoreDatabase, folder: string, command: string, o: { seconds: number; tests?: number; now?: Date }): boolean {
  if (!folder || !tellsHowToCheck(command)) return false;
  try {
    const book = getMetadata<Book>(db, KEY) ?? {}; const k = keyOf(folder); const c = command.trim().replace(/\s+/g, ' ');
    const was = book[k] ?? []; const at = (o.now ?? new Date()).toISOString();
    if (was[0]?.command === c && was[0].at.slice(0, 10) === at.slice(0, 10) && was[0].tests === o.tests) return true; // the same check forty times in a job is one entry, written once
    const mine = [{ command: c, at, seconds: Math.round(o.seconds), ...(o.tests ? { tests: o.tests } : {}) }, ...was.filter((w) => w.command !== c)].slice(0, EACH);
    const rest = Object.entries(book).filter(([x]) => x !== k).sort((a, b) => (b[1][0]?.at ?? '').localeCompare(a[1][0]?.at ?? '')).slice(0, FOLDERS - 1);
    setMetadata(db, KEY, Object.fromEntries([[k, mine], ...rest]));
    return true;
  } catch { return false; }
}

/** One fact for the turn; '' when nothing is known of this folder. */
export function folderCommandsFact(db: CoreDatabase, folder: string | null | undefined): string {
  if (!folder) return '';
  let l: Worked[] = []; try { l = getMetadata<Book>(db, KEY)?.[keyOf(folder)] ?? []; } catch { return ''; }
  if (!l.length) return '';
  return `CHECKS THAT PASSED IN THIS FOLDER BEFORE (Pandesh's own record, newest first): ${l.map((w) => `${w.command} (${[w.tests ? `${w.tests} tests` : '', w.seconds > 1 ? `${w.seconds} s` : '', w.at.slice(0, 10)].filter(Boolean).join(', ')})`).join('; ')}. After a change here run the fitting one instead of looking for it anew. The project may have changed since: what its files say counts more.`;
}
