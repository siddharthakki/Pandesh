/**
 * Finds a folder from a vague name: "tradebot" finds "trading-bot". All drives at the same time, level by level, without blocking Core: the search
 * it replaces read every folder in one go and held everything else up for 20 seconds (25 Dec 2026). It stops at a time limit and says so.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');

/** Steps from one word to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** 0 to 1. The same name is 1, a name that holds it 0.9; otherwise how alike they are, and only when they begin alike. */
export function nameLikeness(name: string, wanted: string): number {
  const a = plain(name); const b = plain(wanted);
  // Names without Latin letters (Cyrillic, Chinese, …) compare to nothing here; the same name is still the same name.
  if (!a || !b) return name.trim() !== '' && name.trim().toLowerCase() === wanted.trim().toLowerCase() ? 1 : 0;
  if (a === b) return 1;
  if (b.length >= 4 && a.includes(b)) return 0.9;
  if (a.length >= 5 && b.includes(a)) return 0.75;
  if (a.slice(0, 3) !== b.slice(0, 3) || Math.min(a.length, b.length) < 5) return 0;
  const alike = 1 - distance(a, b) / Math.max(a.length, b.length);
  return alike >= 0.65 ? alike : 0;
}

export interface Place { path: string; likeness: number; project: string | null; changed: string | null }
export interface PlaceSearch { places: Place[]; looked: number; complete: boolean; notReached: string[] }

const MARKS: ReadonlyArray<[string, string]> = [['package.json', 'node'], ['pyproject.toml', 'python'], ['requirements.txt', 'python'], ['setup.py', 'python'], ['cargo.toml', 'rust'], ['go.mod', 'go'], ['pom.xml', 'java'], ['build.gradle', 'java'], ['build.gradle.kts', 'java'], ['.git', 'git']];
const AT_ONCE = 24;

export async function findPlaces(input: {
  name: string; roots: readonly string[]; skip: ReadonlySet<string>; allowed: (dir: string) => boolean; maxDepth?: number; budgetMs?: number; most?: number; signal?: AbortSignal; now?: () => number;
}): Promise<PlaceSearch> {
  const now = input.now ?? Date.now; const end = now() + (input.budgetMs ?? 20_000); const maxDepth = input.maxDepth ?? 5;
  const found: Array<{ dir: string; likeness: number }> = []; const notReached: string[] = []; let looked = 0; let complete = true;
  let level = input.roots.map((dir) => ({ dir, depth: 0 })); let strongAt: number | null = null;
  while (level.length) {
    const next: typeof level = []; let i = 0;
    const work = async () => {
      while (i < level.length) {
        const { dir, depth } = level[i++];
        if (input.signal?.aborted || now() > end) { complete = false; return; }
        let entries: fs.Dirent[];
        // A drive that is asleep or gone must not take the whole time.
        try { entries = await within(fs.promises.readdir(dir, { withFileTypes: true }), depth === 0 ? 8_000 : 5_000); } catch { if (depth === 0) notReached.push(dir); continue; }
        looked++;
        for (const e of entries) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$') || input.skip.has(e.name.toLowerCase())) continue;
          const full = path.join(dir, e.name); const likeness = nameLikeness(e.name, input.name);
          if (likeness && input.allowed(full)) { found.push({ dir: full, likeness }); if (likeness >= 0.9) strongAt ??= depth; }
          else if (depth < maxDepth) next.push({ dir: full, depth: depth + 1 });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, level.length) }, work));
    if (!complete) break;
    // With a good hit, two levels more are enough: what lies deeper is rarely the one that was meant.
    if (strongAt !== null && next.length && next[0].depth > strongAt + 2) { complete = false; break; }
    level = next;
  }
  const best = found.sort((a, b) => b.likeness - a.likeness || a.dir.length - b.dir.length).slice(0, input.most ?? 12);
  return { places: await Promise.all(best.map((f) => describe(f.dir, f.likeness))), looked, complete, notReached };
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('no answer')), ms); work.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); }); });
}

async function describe(dir: string, likeness: number): Promise<Place> {
  let project: string | null = null; let changed: number | null = null;
  try {
    const entries = await within(fs.promises.readdir(dir, { withFileTypes: true }), 5_000); const names = new Set(entries.map((e) => e.name.toLowerCase()));
    project = MARKS.find(([mark]) => names.has(mark))?.[1] ?? null;
    // The newest file says when it was last worked on; the folder's own date does not.
    const times = await Promise.all(entries.slice(0, 60).map((e) => within(fs.promises.stat(path.join(dir, e.name)), 3_000).then((s) => s.mtimeMs, () => 0)));
    changed = times.length ? Math.max(...times) : null;
  } catch { /* the hit stays, without its details */ }
  return { path: dir, likeness: Math.round(likeness * 100) / 100, project, changed: changed ? new Date(changed).toISOString().slice(0, 10) : null };
}
