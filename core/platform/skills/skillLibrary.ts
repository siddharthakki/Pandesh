/**
 * The person's skill library: a folder with skills of many authors that no agent sees by itself (~/.skill-library). Its script keeps manifest.json: where
 * each skill is from, what a check of its text found, and whether it lies in quarantine. Pandesh only reads it; it runs neither the script nor a skill.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { tokens } from './skillRuntime';

export interface LibrarySkill { name: string; title: string; description: string; category: string; dir: string; source: string; commit: string; active: boolean; pick: boolean; caution: string | null; problem: string | null }

export const skillLibraryRoot = (home = os.homedir()): string => (home === os.homedir() && process.env.PANDESH_SKILL_LIBRARY?.trim()) || path.join(home, '.skill-library');

const NOTED: Record<string, string> = { credentials: 'speaks of keys or passwords', destructive: 'holds commands that delete', 'network-send': 'sends something to the internet', eval: 'runs text as a program', 'remote-exec': 'runs what it downloads' };
const json = (file: string): unknown => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
let kept: { key: string; skills: LibrarySkill[] } | null = null;

/** Every skill of the library, read again only when its record changed. A folder that is none gives nothing. */
export function librarySkills(root = skillLibraryRoot()): LibrarySkill[] {
  const file = path.join(root, 'manifest.json'); let key: string; try { const st = fs.statSync(file); key = `${file}:${st.size}:${st.mtimeMs}`; } catch { return []; }
  if (kept?.key === key) return kept.skills;
  const m = json(file) as { repos?: unknown; skills?: unknown } | null; const rows = Array.isArray(m?.skills) ? (m!.skills as Array<Record<string, unknown>>) : [];
  const repos = new Map((Array.isArray(m?.repos) ? (m!.repos as Array<Record<string, unknown>>) : []).map((r) => [text(r.alias), text(r.repo)]));
  const list = json(path.join(root, 'picks.json')); const picks = new Set((Array.isArray(list) ? list : []).map((p) => text((p as Record<string, unknown> | null)?.id)));
  const skills = rows.slice(0, 2_000).flatMap((s): LibrarySkill[] => {
    const id = text(s?.id); const at = text(s?.path); if (!id || !at) return [];
    const dir = path.resolve(root, at); const inside = path.relative(root, dir); if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return [];
    const noted = [...new Set((Array.isArray(s.flags) ? s.flags : []).map((f) => /^(?:medium|high):([\w-]+)/.exec(text(f))?.[1] ?? '').map((f) => NOTED[f] ?? '').filter(Boolean))];
    return [{ name: id.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60), title: text(s.name) || id, description: text(s.description).replace(/\s+/g, ' ').trim(), category: text(s.category), dir, source: repos.get(text(s.repo)) || text(s.repo), commit: text(s.commit).slice(0, 12), active: s.state === 'active', pick: picks.has(id),
      caution: noted.length ? noted.join(', ') : null, problem: s.state === 'quarantine' ? 'the library keeps it in quarantine' : s.valid === false ? 'the library found it damaged' : s.severity === 'high' ? 'its check found something dangerous' : null }];
  });
  kept = { key, skills }; return skills;
}

/** "debug" and "debugging", "crash" and "crashes". */
const alike = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 5 && Math.abs(a.length - b.length) <= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * Skills of the library that fit a task: at least two of its words stand in the name or the description, or one that hardly any other skill has
 * ("linkedin"). A word of the name counts double.
 */
export function searchLibrary(task: string, max = 3, root = skillLibraryRoot()): LibrarySkill[] {
  const want = [...new Set(tokens(task))]; if (want.length < 1) return [];
  const all = librarySkills(root).filter((s) => !s.problem).map((s) => {
    const name = tokens(s.title.replace(/[-_]/g, ' ')); const words = [...name, ...tokens(s.description)];
    return { s, hit: want.filter((w) => words.some((x) => alike(x, w))), named: want.filter((w) => name.some((x) => alike(x, w))).length };
  });
  const rare = new Set(want.filter((w) => w.length >= 6 && all.filter((x) => x.hit.includes(w)).length <= Math.max(1, all.length / 60)));
  return all.map((x) => ({ s: x.s, hits: x.hit.length, rare: x.hit.some((w) => rare.has(w)), score: x.hit.length + x.named + (x.hit.some((w) => rare.has(w)) ? 1 : 0) + (x.s.pick ? 0.5 : 0) }))
    .filter((x) => x.rare || x.hits >= Math.min(2, want.length)).sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name)).slice(0, max).map((x) => x.s);
}
