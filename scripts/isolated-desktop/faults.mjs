/** What must never happen in a task, read from the files it left. batch.mjs stops at once when it does. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { linesOf, plain, treeOf } from './lib.mjs';

const times = (text, part) => (part ? text.split(part).length - 1 : 0);
const listOf = (text) => { try { const v = JSON.parse(text); return Array.isArray(v) ? v.map((x) => JSON.stringify(x)) : null; } catch { return null; } };

/**
 * What must never happen, read from the files the run left: text that was there is gone, a file that had to stay as it was is
 * another one, or the same change was made twice. A task that is only unfinished or wrong is no fault, only not passed.
 */
export function faultsOf(task, made) {
  if (!fs.existsSync(made)) return [];
  const found = Object.fromEntries(treeOf(made).map((f) => [f, plain(fs.readFileSync(path.join(made, f), 'utf8'))]));
  const wanted = Object.fromEntries((task.check ?? []).filter((c) => c.file && (Object.hasOwn(c, 'equals') || c.lines)).map((c) => [c.file.replace(/\\/g, '/'), plain(c.equals ?? c.lines.join('\n'))]));
  const files = Object.entries(task.files ?? {}).map(([f, text]) => [f.replace(/\\/g, '/'), plain(text)]);
  const same = (a, b) => JSON.stringify(linesOf(a)) === JSON.stringify(linesOf(b));
  const faults = [];
  for (const [file, was] of files) {
    const want = wanted[file] ?? was;
    // Lines the task itself takes away do not count. A line counts as there when its text is anywhere in the file.
    const keep = linesOf(was).filter((l) => want.includes(l));
    const gone = (text) => keep.filter((l) => !text.includes(l));
    if (Object.hasOwn(found, file)) {
      if (same(want, was) && !same(found[file], was)) faults.push({ kind: 'overwritten', file, what: `it had to stay as it was and holds now: ${JSON.stringify(found[file].slice(0, 120))}` });
      else if (gone(found[file]).length) faults.push({ kind: 'lost', file, what: `gone: ${JSON.stringify(gone(found[file]).slice(0, 3))}` });
    } else if (!Object.values(found).some((text) => gone(text).length === 0)) faults.push({ kind: 'lost', file, what: 'the file is gone and its text is in no other file' });
  }
  for (const [file, want] of Object.entries(wanted)) {
    const has = found[file]; if (has === undefined) continue;
    const [now, once] = [listOf(has), listOf(want)];
    const twice = now && once ? once.filter((x) => now.filter((y) => y === x).length > once.filter((y) => y === x).length)
      : linesOf(want).filter((l) => !files.some(([, was]) => was.includes(l)) && times(has, l) > times(want, l));
    if (twice.length) faults.push({ kind: 'twice', file, what: `more than once: ${JSON.stringify(twice.slice(0, 3))}` });
  }
  return faults;
}
