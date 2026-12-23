/**
 * Two versions of Pandesh on the same tasks (batch.mjs --pair <commit>): the old one and this checkout. Both kits are built once,
 * before the first run, and never again; each run checks that its kit is still the one that was built. Who goes first is drawn by
 * lot for every task and round, so neither version always gets the cooler card or the warmer cache.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME, linesOf, plain, treeOf } from './lib.mjs';
import { buildKit } from './kit.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PAIR = path.join(HOME, 'pair');
export const NEEDED = 0.8;

/** Every run of the measurement in its order: for each round and task both versions, the first one drawn by lot. */
export function drawOrder(tasks, rounds, coin = () => crypto.randomInt(2)) {
  const out = [];
  for (let round = 1; round <= rounds; round++) for (const task of tasks) for (const kit of coin() ? ['old', 'new'] : ['new', 'old']) out.push({ round, task, kit });
  return out;
}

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

/** The result: enough passes per round, not worse than the old version, no fault in the new one, and every run done. */
export function verdict(rows, plan) {
  const of = (kit) => { const mine = rows.filter((r) => r.kit === kit); return { runs: mine.length, passes: mine.filter((r) => r.pass).length, faults: mine.reduce((n, r) => n + r.faults.length, 0) }; };
  const [now, old] = [of('new'), of('old')];
  const planned = plan.filter((p) => p.kit === 'new').length;
  const why = [];
  if (rows.length < plan.length) why.push(`only ${rows.length} of ${plan.length} runs were made`);
  if (now.passes < NEEDED * planned) why.push(`new: ${now.passes} of ${planned} passed, ${Math.ceil(NEEDED * planned)} are needed`);
  if (now.passes < old.passes) why.push(`new is worse than old: ${now.passes} against ${old.passes}`);
  if (now.faults) why.push(`new: ${now.faults} fault(s)`);
  return { passed: why.length === 0, why, new: now, old };
}

/** One number for all files of a kit. */
export function kitHash(dir) {
  const h = crypto.createHash('sha256');
  for (const f of treeOf(dir)) { h.update(f); h.update(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest()); }
  return h.digest('hex');
}

function git(...args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 1e8 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${(r.stderr || r.error?.message || '').trim().slice(0, 300)}`);
  return r.stdout.trim();
}

/** The commits a measurement compares. This checkout must hold exactly its commit: a result has to belong to something. */
export function commits(ref) {
  const changed = git('status', '--porcelain', '--', 'core', 'scripts/isolated-desktop');
  if (changed) throw new Error(`commit first, the new version must be a commit: ${changed.split('\n').slice(0, 5).join('; ')}`);
  return { old: git('rev-parse', '--verify', `${ref}^{commit}`), new: git('rev-parse', 'HEAD') };
}

/** Builds both kits. The old source is exported from git (no second checkout) and removed as soon as its kit is built. */
export async function buildPair(sha, { log = console.log } = {}) {
  await removePair();
  const source = path.join(PAIR, 'source'); const tar = path.join(PAIR, 'source.tar');
  fs.mkdirSync(source, { recursive: true });
  try {
    git('archive', '-o', tar, sha.old, 'core', 'scripts/isolated-desktop', 'apps/desktop/package.json', 'package.json', 'tsconfig.json');
    const r = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', tar, '-C', source], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`the old source could not be unpacked: ${String(r.stderr).slice(0, 300)}`);
    const kits = {};
    for (const [name, from] of [['old', source], ['new', repo]]) {
      const dir = await buildKit({ log: () => {}, source: from, kit: path.join(PAIR, name), liveTests: false });
      kits[name] = { dir, commit: sha[name], hash: kitHash(dir) };
      log(`kit ${name}: ${sha[name].slice(0, 8)}, ${kits[name].hash.slice(0, 12)}`);
    }
    if (kitHash(path.join(kits.old.dir, 'bundle')) === kitHash(path.join(kits.new.dir, 'bundle'))) throw new Error('both kits hold the same code');
    return kits;
  } catch (e) { await removePair({ tries: 3 }); throw e; } finally { fs.rmSync(source, { recursive: true, force: true }); fs.rmSync(tar, { force: true }); }
}

/** Windows can hold a program of the last sandbox for minutes: tried for a while, then said. */
export async function removePair({ tries = 40, wait = 5000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try { fs.rmSync(PAIR, { recursive: true, force: true }); return true; } catch { await new Promise((r) => setTimeout(r, wait)); }
  }
  return false;
}
