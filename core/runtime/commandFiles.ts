/**
 * What a command did to the files that were there before it. The tests of a new program wrote their own rules.json over the person's
 * and passed; the program then sorted the bank export by "pizza" and "tram", and nobody had said a word (23 December 2026).
 *
 * Before a command the files of the folder are kept in memory, within limits. After it:
 *  - a run of tests that overwrote or removed a file with the person's data: Pandesh puts it back and says so;
 *  - any other command: what it changed or removed is said, and the old version of either can be brought back with undo.
 * Files that the turn made itself, and what tools keep for themselves (locks, caches, snapshots), are none of the person's.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { diffSnapshots, snapshotFiles, type FileSnapshot } from './delegationVerification';
import { believedNow, commitFile, diskState, noteChangeByOther, noteRemovalByOther, type UndoPlace } from './fileCommit';

const MAX_FILES = 600; const MAX_FILE = 4 * 1024 * 1024; const MAX_ALL = 48 * 1024 * 1024;
/** So many removed files are kept one by one; a command that clears a whole folder of things it made is not worth more. */
const MAX_REMOVED_KEPT = 200;
const CODE = /\.(?:py|[cm]?[jt]sx?|rb|go|rs|java|cs|php|c|h|cpp|swift|kt|css|scss|sh|ps1|bat|cmd)$/i;
const OF_TOOLS = /(?:^|\/)(?:coverage|test-results|playwright-report|__snapshots__|snapshots|\.[^/]+|target|bin|obj)\/|(?:^|\/)(?:package-lock\.json|[^/]*\.lock|[^/]*lock\.ya?ml|\.[^/]*|[^/]*\.(?:snap|log|pyc|tsbuildinfo|tmp|cache|lcov|pid))$/i;
const OF_TESTS = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|testdata)\//i;
const RUNS_TESTS = /\b(?:pytest|unittest|vitest|jest|mocha|rspec|phpunit|ava|tap)\b|\bnode\s+(?:\S+\s+)*--test\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:cargo|go|dotnet|deno|mvn|gradle)\s+(?:\S+\s+)?test\b|(?:^|[\s\\/])(?:tests?|test_[\w-]+|[\w-]+[._-]test|[\w-]+\.spec|tests?[_-][\w-]+)\.(?:py|[cm]?[jt]s|rb|php)\b/i;
const MEANT_TO = /(?:^|\s)(?:-u|--update(?:-?snapshots?)?|--fix|--write)\b/i;

/**
 * The command says itself that it writes this file. A note that told how the tests were run was taken for a run of tests and put back; the model then
 * spelled "test" in character codes to get its own note written (29 Dec 2026).
 */
const writesItself = (command: string, file: string): boolean =>
  new RegExp(`(?:\\b(?:Set-Content|Add-Content|Out-File|Tee-Object|WriteAll(?:Text|Lines)|AppendAllText|tee)\\b|>)[^;|\\n]{0,240}?(?<![\\w.-])${path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'i').test(command);

export interface FilesKept { dir: string; signs: FileSnapshot; bytes: Map<string, Buffer> }

/** The files of the folder as they are now. Data files first: they are what cannot be written again. */
export function keepFiles(dir: string): FilesKept {
  const signs = snapshotFiles(dir); const bytes = new Map<string, Buffer>(); let all = 0;
  const files = [...signs.keys()].filter((f) => !OF_TOOLS.test(f)).sort((a, b) => Number(CODE.test(a)) - Number(CODE.test(b)));
  for (const f of files.slice(0, MAX_FILES)) {
    const size = Number(signs.get(f)!.split(':')[0]); if (size > MAX_FILE || all + size > MAX_ALL) continue;
    // A file that is only in the cloud (OneDrive) takes no room on the disk: reading it would fetch it.
    try { if (size > 4096 && fs.statSync(path.join(dir, f)).blocks === 0) continue; bytes.set(f, fs.readFileSync(path.join(dir, f))); all += size; } catch { /* in use: not kept */ }
  }
  return { dir, signs, bytes };
}

const shaOf = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface CommandEffect { putBack: string[]; changed: Array<{ file: string; undoId: string | null }>; removed: Array<{ file: string; undoId: string | null }>; notPutBack: string[] }

/** Compares the folder with what was kept. `own`: files this turn made or wrote. */
export function afterCommand(kept: FilesKept, command: string, own: (full: string) => boolean, undo: UndoPlace): CommandEffect {
  const out: CommandEffect = { putBack: [], changed: [], removed: [], notPutBack: [] };
  const diff = diffSnapshots(kept.signs, snapshotFiles(kept.dir));
  const tests = RUNS_TESTS.test(command) && !MEANT_TO.test(command);
  for (const f of [...diff.modified, ...diff.deleted]) {
    if (OF_TOOLS.test(f)) continue;
    const full = path.join(kept.dir, f); const old = kept.bytes.get(f); const now = diskState(full);
    if (own(full) || (old && now.kind === 'file' && now.sha256 === shaOf(old))) continue;
    if (tests && !writesItself(command, f) && old && !CODE.test(f) && !OF_TESTS.test(f)) {
      const back = commitFile({ path: full, content: { bytes: old }, believed: believedNow(now), intent: now.kind === 'absent' ? 'create' : 'replace', order: { by: 'approval', namedLoss: true }, undo });
      (back.ok ? out.putBack : out.notPutBack).push(f);
    } else if (now.kind === 'absent') out.removed.push({ file: f, undoId: old && out.removed.length < MAX_REMOVED_KEPT ? noteRemovalByOther(full, old, undo) : null });
    else out.changed.push({ file: f, undoId: old ? noteChangeByOther(full, old, undo) : null });
  }
  return out;
}

const some = (files: readonly string[]): string => files.slice(0, 8).join(', ') + (files.length > 8 ? ` and ${files.length - 8} more` : '');
const undoable = (c: { file: string; undoId: string | null }): string => (c.undoId ? `${c.file} (undo: ${c.undoId})` : c.file);
/** For the model, after the output of the command; '' when the command left the files alone. */
export function effectInWords(e: CommandEffect): string {
  const said = [
    ...(e.putBack.length ? [`PUT BACK by Pandesh: this run of tests had overwritten or removed ${some(e.putBack)}, which ${e.putBack.length === 1 ? 'belongs' : 'belong'} to the person. A test uses files of its own in a temporary folder (tempfile, os.tmpdir()), never one of the project's: change the test.`] : []),
    ...(e.notPutBack.length ? [`DAMAGED: this run of tests overwrote or removed ${some(e.notPutBack)}, and it could not be put back. Tell the person.`] : []),
    ...(e.changed.length ? [`Files that were there before and that this command changed: ${some(e.changed.map(undoable))}.`] : []),
    ...(e.removed.length ? [`Files that this command removed: ${some(e.removed.map(undoable))}.`] : []),
  ];
  return said.length ? `\n\n${said.join('\n')}` : '';
}
