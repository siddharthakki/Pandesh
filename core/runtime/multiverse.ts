/**
 * Multiverse (directive Room #403 feature 2), Phase 3 slice: alternative futures for organizing a folder, previewed
 * side by side, nothing touching the original until the owner chooses one.
 *
 * Each alternative is a typed organizer (a spell spec, core/shared/spellSpec.ts: by type, by project, by month, by what
 * the files say ...) plus optional extra steps that cannot be undone (delete duplicates, send a summary): those are
 * SIMULATED only and shown as "not executed". Preview: the folder is snapshotted (every top-level file's size and SHA-256),
 * each branch is planned and run on its own disposable copy, and the result is shown as the resulting tree, the moves,
 * duplicates (same content) and refusals. Commit: the source is checked against the snapshot first (any file changed,
 * added or removed since the preview is a conflict and nothing is done), then only the chosen branch's moves are applied,
 * journaled, and every moved file is read back by hash. Rollback: the journal is undone for every file still exactly as
 * the commit left it; anything changed since is left and named. No model call here.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateSpell, type SpellSpec } from '../shared/spellSpec';
import { moveNoOverwrite, planSpell, runSpecIn } from './spellForge';

/** One applying owner per preview (ChatGPT review, Room #450): a second commit or rollback while one runs gets the current state. */
const busy = new Set<string>();
import { recordDecision } from './timeMachine';

export const MAX_BRANCHES = 4;
export type ExtraStep = { kind: 'delete_duplicates' | 'send_summary' | 'other'; label: string };
export interface BranchPreview {
  name: string;
  spec: SpellSpec | null;
  errors: string[];
  moves: Array<{ from: string; to: string }>;
  tree: string[];
  duplicates: string[][];
  problems: string[];
  simulated: string[];
  checksOk: boolean;
}
export interface Universe {
  id: string; title: string; folder: string; createdAt: string;
  snapshot: Record<string, { size: number; sha256: string }>;
  branches: BranchPreview[];
  committed: { branch: string; at: string; journal: Array<{ from: string; to: string; sha256: string; status?: 'pending' | 'moving' | 'applied' | 'refused' }>; verified: boolean; state?: 'applying' | 'applied'; rolledBack?: string; rollbackSkipped?: string[]; rollback?: { state: 'complete' | 'partial'; restored: string[]; neverMoved: string[]; uncertain: string[] } } | null;
}

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const dirOf = (dataDir: string) => path.join(dataDir, 'multiverse');
const fileOf = (dataDir: string, id: string) => path.join(dirOf(dataDir), `${id}.json`);
/** Atomic: a crash leaves either the previous readable record or the new one, never a half-written file. */
const save = (dataDir: string, u: Universe) => { fs.mkdirSync(dirOf(dataDir), { recursive: true }); const tmp = `${fileOf(dataDir, u.id)}.tmp`; fs.writeFileSync(tmp, JSON.stringify(u, null, 2)); fs.renameSync(tmp, fileOf(dataDir, u.id)); };

function snapshotFolder(folder: string): Universe['snapshot'] {
  const snap: Universe['snapshot'] = {};
  for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    const b = fs.readFileSync(path.join(folder, e.name));
    snap[e.name] = { size: b.length, sha256: sha(b) };
  }
  return snap;
}
function treeOf(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p).replace(/\\/g, '/')); } };
  walk(root);
  return out.sort();
}
function copyTop(from: string, to: string) { fs.mkdirSync(to, { recursive: true }); for (const e of fs.readdirSync(from, { withFileTypes: true })) if (e.isFile()) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name), fs.constants.COPYFILE_FICLONE); }

export function getUniverse(dataDir: string, id: string): Universe | null {
  if (!/^mv_[a-z0-9-]{1,40}$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(fileOf(dataDir, id), 'utf8')) as Universe; } catch { return null; }
}
export function listUniverses(dataDir: string): Array<Pick<Universe, 'id' | 'title' | 'folder' | 'createdAt'> & { branches: string[]; committed: string | null }> {
  let names: string[] = [];
  try { names = fs.readdirSync(dirOf(dataDir)).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => getUniverse(dataDir, n.slice(0, -5))).filter((u): u is Universe => Boolean(u)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((u) => ({ id: u.id, title: u.title, folder: u.folder, createdAt: u.createdAt, branches: u.branches.map((b) => b.name), committed: u.committed && !u.committed.rolledBack ? u.committed.branch : null }));
}

/** Previews every alternative on its own copy. The original folder is only read. */
export async function previewAlternatives(dataDir: string, input: { title?: string; folder: string; alternatives: Array<{ name?: unknown; spec?: unknown; extraSteps?: unknown }> }, now = new Date()): Promise<Universe> {
  const folder = path.resolve(input.folder);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`${input.folder} is not a folder`);
  const alts = input.alternatives.slice(0, MAX_BRANCHES);
  if (alts.length < 2) throw new Error('give at least two alternatives to compare');
  const id = `mv_${crypto.randomUUID().slice(0, 12)}`;
  const u: Universe = { id, title: String(input.title ?? `Ways to organize ${path.basename(folder)}`).slice(0, 120), folder, createdAt: now.toISOString(), snapshot: snapshotFolder(folder), branches: [], committed: null };
  const work = path.join(dirOf(dataDir), `${id}-work`);
  try {
    for (const [i, a] of alts.entries()) {
      const name = (typeof a.name === 'string' && a.name.trim() ? a.name.trim() : `Option ${i + 1}`).slice(0, 60);
      // Alternatives only move files (no summary file is written): every effect is a journaled, reversible move.
      const v = validateSpell({ ...(a.spec as object), action: 'move', summary: undefined });
      const simulated = (Array.isArray(a.extraSteps) ? a.extraSteps : []).slice(0, 5).map((s: any) => `${String(s?.label ?? s?.kind ?? 'step').slice(0, 80)} — simulated only: Pandesh will NOT do this, even on commit (it cannot be undone); it is shown so you see what it would mean`);
      if (!v.ok) { u.branches.push({ name, spec: null, errors: v.errors, moves: [], tree: [], duplicates: [], problems: [], simulated, checksOk: false }); continue; }
      const copy = path.join(work, `b${i}`);
      copyTop(folder, path.join(copy, 'in'));
      const r = await runSpecIn(v.value, path.join(copy, 'in'), path.join(copy, 'in'));
      const byHash = new Map<string, string[]>();
      for (const [n, m] of Object.entries(u.snapshot)) byHash.set(m.sha256, [...(byHash.get(m.sha256) ?? []), n]);
      u.branches.push({
        name, spec: v.value, errors: [],
        moves: r.ops.map((o) => ({ from: path.basename(o.source), to: path.relative(path.join(copy, 'in'), o.destination).replace(/\\/g, '/') })),
        tree: r.plan.ok ? treeOf(path.join(copy, 'in')) : [],
        duplicates: [...byHash.values()].filter((g) => g.length > 1),
        problems: r.plan.problems, simulated, checksOk: r.ok,
      });
    }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  save(dataDir, u);
  return u;
}

/** Applies ONE previewed branch to the real folder after re-checking the source. The caller has the owner's approval. */
export async function commitAlternative(dataDir: string, id: string, branchName: string, now = new Date()): Promise<{ ok: boolean; message: string; conflicts?: string[] }> {
  if (busy.has(id)) return { ok: false, message: 'this preview is being applied or rolled back right now; nothing else was done' };
  busy.add(id);
  try { return await commitClaimed(dataDir, id, branchName, now); } finally { busy.delete(id); }
}

async function commitClaimed(dataDir: string, id: string, branchName: string, now: Date): Promise<{ ok: boolean; message: string; conflicts?: string[] }> {
  const u = getUniverse(dataDir, id);
  if (!u) return { ok: false, message: 'no such preview' };
  if (u.committed && !u.committed.rolledBack) return { ok: false, message: `"${u.committed.branch}" was already committed; roll it back first` };
  const b = u.branches.find((x) => x.name === branchName);
  if (!b || !b.spec) return { ok: false, message: `no valid alternative named "${branchName}"` };
  if (!b.checksOk) return { ok: false, message: `"${branchName}" did not pass its preview, so it cannot be committed` };
  // Revalidate: the folder must still be exactly what was previewed.
  let now_: Universe['snapshot'];
  try { now_ = snapshotFolder(u.folder); } catch { return { ok: false, message: 'the folder cannot be read now' }; }
  const conflicts: string[] = [];
  for (const [n, m] of Object.entries(u.snapshot)) { const c = now_[n]; if (!c) conflicts.push(`${n} was removed`); else if (c.sha256 !== m.sha256) conflicts.push(`${n} changed`); }
  for (const n of Object.keys(now_)) if (!u.snapshot[n]) conflicts.push(`${n} was added`);
  if (conflicts.length) return { ok: false, message: 'the folder changed since the preview; nothing was done. Preview again.', conflicts };
  const plan = await planSpell(b.spec, u.folder, u.folder);
  if (!plan.ok) return { ok: false, message: `the plan no longer holds: ${plan.problems.join('; ')}` };
  // The approval was for exactly the previewed moves (ChatGPT review, Room #442): a different plan is refused.
  // Every planned move must be of the exact file the owner saw in the preview (same name and content as the snapshot).
  const notAsSeen = plan.ops.filter((o) => u.snapshot[path.basename(o.source)]?.sha256 !== o.sha256).map((o) => path.basename(o.source));
  if (notAsSeen.length) return { ok: false, message: 'a file changed between the check and the move plan; nothing was done. Preview again.', conflicts: notAsSeen.map((n) => `${n} changed`) };
  const planned = plan.ops.map((o) => `${path.basename(o.source)}>${path.relative(u.folder, o.destination).replace(/\\/g, '/')}`).sort().join('\n');
  const shown = b.moves.map((m) => `${m.from}>${m.to}`).sort().join('\n');
  if (planned !== shown) return { ok: false, message: 'the moves would differ from the preview you approved; nothing was done. Preview again.' };
  // A durable operation record BEFORE the first move: a crash mid-commit leaves a journal that rollback can reverse.
  u.committed = { branch: branchName, at: now.toISOString(), journal: plan.ops.map((o) => ({ from: o.source, to: o.destination, sha256: o.sha256, status: 'pending' as const })), verified: false, state: 'applying' };
  save(dataDir, u);
  // Execute EXACTLY the journaled plan (ChatGPT review, Room #446), one move at a time, each with its own preconditions
  // (the source still has the previewed content, the destination is free), and each transition saved atomically before
  // and after the move: a crash leaves 'pending', 'moving' (uncertain: resolved by hash at rollback) or 'applied'.
  const j = u.committed.journal;
  let refused = '';
  for (const op of j) {
    let srcHash = ''; try { srcHash = sha(fs.readFileSync(op.from)); } catch { srcHash = ''; }
    if (srcHash !== op.sha256 || fs.existsSync(op.to)) { op.status = 'refused'; refused = `${path.basename(op.from)}: ${srcHash !== op.sha256 ? 'changed or gone' : 'destination exists'}`; save(dataDir, u); break; }
    op.status = 'moving'; save(dataDir, u);
    fs.mkdirSync(path.dirname(op.to), { recursive: true });
    try { moveNoOverwrite(op.from, op.to, op.sha256); } catch (err) { op.status = 'refused'; refused = `${path.basename(op.from)}: ${(err as NodeJS.ErrnoException).code === 'EEXIST' ? 'a file appeared at the destination (left untouched)' : (err as Error).message}`; save(dataDir, u); break; }
    op.status = 'applied'; save(dataDir, u);
  }
  const bad = j.filter((op) => op.status === 'applied').filter((op) => { try { return sha(fs.readFileSync(op.to)) !== op.sha256 || fs.existsSync(op.from); } catch { return true; } });
  u.committed.verified = !refused && bad.length === 0 && j.every((op) => op.status === 'applied');
  u.committed.state = 'applied';
  save(dataDir, u);
  const applied = j.filter((op) => op.status === 'applied').length;
  if (refused) return { ok: false, message: `stopped at a move whose precondition failed (${refused}); ${applied} move(s) were applied and can be rolled back` };
  return { ok: u.committed.verified, message: u.committed.verified ? `"${branchName}" applied: ${applied} file(s) moved and read back by hash${b.simulated.length ? `; not executed: ${b.simulated.length} simulated step(s)` : ''}` : `applied, but ${bad.length} file(s) did not read back as moved` };
}

/** Undoes a commit for every file that is still exactly as the commit left it. */
export function rollbackAlternative(dataDir: string, id: string, now = new Date()): { ok: boolean; message: string; restored: number; skipped: string[]; neverMoved: string[] } {
  if (busy.has(id)) return { ok: false, message: 'this preview is being applied or rolled back right now; nothing else was done', restored: 0, skipped: [], neverMoved: [] };
  busy.add(id);
  try { return rollbackClaimed(dataDir, id, now); } finally { busy.delete(id); }
}

function rollbackClaimed(dataDir: string, id: string, now: Date): { ok: boolean; message: string; restored: number; skipped: string[]; neverMoved: string[] } {
  const u = getUniverse(dataDir, id);
  if (!u?.committed || u.committed.rolledBack) return { ok: false, message: 'nothing to roll back', restored: 0, skipped: [], neverMoved: [] };
  // Each journaled move is classified (ChatGPT review, Room #444): applied (put back), never moved (an interrupted commit
  // stopped before it), or uncertain (changed or gone since, left and named). A partial rollback says so.
  let restored = 0; const skipped: string[] = []; const neverMoved: string[] = []; const restoredNames: string[] = [];
  for (const j of [...u.committed.journal].reverse()) {
    let h = ''; try { h = sha(fs.readFileSync(j.to)); } catch {
      // Not at the destination: still at its source (never moved, possibly edited there since) or gone from both.
      if (fs.existsSync(j.from)) neverMoved.push(path.basename(j.from)); else skipped.push(`${path.basename(j.to)} is gone`);
      continue;
    }
    if (h !== j.sha256) { skipped.push(`${path.basename(j.to)} changed since`); continue; }
    if (fs.existsSync(j.from)) { skipped.push(`${path.basename(j.from)} exists again`); continue; }
    try { moveNoOverwrite(j.to, j.from, j.sha256); } catch { skipped.push(`${path.basename(j.from)} appeared at the source meanwhile (left untouched)`); continue; }
    restored += 1; restoredNames.push(path.basename(j.from));
    // Remove folders the commit made that are now empty.
    let d = path.dirname(j.to);
    while (d.length > u.folder.length && path.resolve(d) !== path.resolve(u.folder)) { try { fs.rmdirSync(d); } catch { break; } d = path.dirname(d); }
  }
  u.committed.rolledBack = now.toISOString(); u.committed.rollbackSkipped = skipped;
  u.committed.rollback = { state: skipped.length ? 'partial' : 'complete', restored: restoredNames, neverMoved, uncertain: skipped };
  save(dataDir, u);
  return { ok: skipped.length === 0, message: `${restored} file(s) put back${neverMoved.length ? `; ${neverMoved.length} were never moved` : ''}${skipped.length ? `; PARTIAL, left as they are: ${skipped.join('; ')}` : ''}`, restored, skipped, neverMoved };
}

/** After a commit (the owner's click or an approved tool call) the choice is remembered as a decision with the preview as evidence. */
export function decisionForCommit(dataDir: string, universeId: string, branch: string): void {
  const u = getUniverse(dataDir, universeId);
  if (!u) return;
  recordDecision(dataDir, { title: u.title, chose: branch, alternatives: u.branches.map((b) => b.name).filter((n) => n !== branch), constraints: [], evidence: [{ kind: 'universe', ref: u.id }] }, null);
}
