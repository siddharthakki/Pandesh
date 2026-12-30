/**
 * The Skills section's data and actions (host-only, see core/api/skillLearningRoutes.ts): one catalog of every skill with
 * its status, usage and record; inspect; turn on/off; delete to a recycle folder and restore; export a copy.
 *
 * Folders under the data folder:
 *   skills/            active (loaded)           skill-proposals/   drafts (never loaded)
 *   skills-disabled/   switched off (not loaded) skills-recycle/    deleted, restorable
 *   skill-exports/     copies made by "export"
 * Nothing here grants a permission, and nothing is deleted for good: a deleted skill sits in skills-recycle/ until the owner empties it by hand.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { getMetadata, setMetadata } from '../../db/metadata';
import { BUILTIN_SKILLS } from './builtinSkills';
import { HERMES_ORIGIN } from './hermesSkillDrafts';
import { draftsDir } from './skillCatalog';
import { skillsDir, resetSkillCache } from './skillService';
import { parseSkillMarkdown } from './skillRuntime';
import { readWorkflowFile, type SkillWorkflow } from './skillWorkflow';
import { allSkillRecords, successRate } from './skillLedger';

export const DISABLED_DIR = 'skills-disabled';
export const RECYCLE_DIR = 'skills-recycle';
export const EXPORT_DIR = 'skill-exports';
export const NO_EXTRA_PERMISSION = "None beyond each step's own approvals";

export type SkillStatus = 'built-in' | 'learned' | 'user' | 'imported' | 'suggested' | 'disabled' | 'needs_repair';
export type SkillFolder = 'skills' | 'skill-proposals' | typeof DISABLED_DIR;

export interface SkillUseRow { at: string; state: string; attemptId: string }
export interface SkillRow {
  id: string;
  name: string;
  description: string;
  status: SkillStatus;
  /** Which folder holds it (null for a built-in). */
  folder: SkillFolder | null;
  version: string;
  uses: number;
  successes: number;
  failures: number;
  /** Whole percent of uses that ended VERIFIED among those that ended well or badly; null when never used. */
  successPercent: number | null;
  lastRun: string | null;
  recentUses: SkillUseRow[];
  permissions: string;
  steps: number;
  learnedAt: string | null;
  needsRepairReason: string | null;
  /** Lines of an imported skill that were not taken over: shown on its card, so the person decides knowing them. */
  leftOut?: string[];
  actions: Array<'inspect' | 'enable' | 'disable' | 'promote' | 'demote' | 'delete' | 'export'>;
}

/** More than a skill can hold (MAX_SKILL_BODY_CHARS and its header): the person sees all of what they turn on. */
const MAX_TEXT = 12_000;

function frontOf(text: string): Record<string, string> {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split(/\r?\n/)) { const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line); if (kv) out[kv[1].toLowerCase()] = kv[2].trim(); }
  return out;
}

function listDirs(root: string): string[] {
  try { return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; }
}

function readSkillText(dir: string): string | null {
  try { return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return null; }
}

function usesOf(db: CoreDatabase | null, id: string): SkillUseRow[] {
  if (!db) return [];
  try { return db.all<SkillUseRow>('SELECT at, outcome AS state, attemptId FROM skill_uses WHERE skillId = ? ORDER BY at DESC, attemptId DESC LIMIT 5', [id]); } catch { return []; }
}

export function folderPath(dataDir: string, folder: SkillFolder): string {
  return folder === 'skills' ? skillsDir(dataDir) : folder === 'skill-proposals' ? draftsDir(dataDir) : path.join(dataDir, DISABLED_DIR);
}

function statusOf(folder: SkillFolder, workflow: SkillWorkflow | null, front: Record<string, string>): SkillStatus {
  if (folder === DISABLED_DIR) return 'disabled';
  if (folder === 'skill-proposals') return workflow?.needsRepair ? 'needs_repair' : 'suggested';
  if (workflow) return workflow.provenance.origin === 'hermes' || workflow.provenance.origin === 'shared' ? 'imported' : 'learned';
  return /^https?:\/\//i.test(front.source ?? '') || /^(?:true|yes)$/i.test(front.imported ?? '') ? 'imported' : 'user';
}

function actionsOf(status: SkillStatus, learned: boolean): SkillRow['actions'] {
  if (status === 'built-in') return ['inspect'];
  if (status === 'learned' || status === 'user' || status === 'imported') return ['inspect', 'disable', ...(learned ? ['demote' as const] : []), 'export', 'delete'];
  if (status === 'disabled') return ['inspect', 'enable', 'export', 'delete'];
  return ['inspect', 'promote', 'export', 'delete'];
}

/** Every skill, with its status and record. Reads folders and the ledger only. */
export async function listCatalog(dataDir: string | undefined, db: CoreDatabase | null): Promise<SkillRow[]> {
  const records = db ? allSkillRecords(db) : new Map();
  const rows: SkillRow[] = [];
  const add = (r: Omit<SkillRow, 'uses' | 'successes' | 'failures' | 'successPercent' | 'lastRun' | 'recentUses'>): void => {
    const rec = records.get(r.id);
    const recent = usesOf(db, r.id);
    const decided = (rec?.successes ?? 0) + (rec?.failures ?? 0);
    rows.push({ ...r, uses: rec?.uses ?? 0, successes: rec?.successes ?? 0, failures: rec?.failures ?? 0, successPercent: decided ? Math.round(((rec!.successes) / decided) * 100) : null, lastRun: recent[0]?.at ?? null, recentUses: recent });
  };
  for (const b of BUILTIN_SKILLS) {
    add({ id: b.id, name: b.name, description: b.description, status: 'built-in', folder: null, version: b.version || '1', permissions: b.requires.capabilities.length ? b.requires.capabilities.join(', ') : NO_EXTRA_PERMISSION, steps: 0, learnedAt: null, needsRepairReason: null, actions: actionsOf('built-in', false) });
  }
  if (dataDir) {
    for (const folder of ['skills', 'skill-proposals', DISABLED_DIR] as const) {
      const root = folderPath(dataDir, folder);
      for (const id of listDirs(root)) {
        const dir = path.join(root, id);
        const text = readSkillText(dir);
        if (text === null) continue;
        const front = frontOf(text);
        const workflow = readWorkflowFile(dir);
        const status = statusOf(folder, workflow, front);
        let caps: string[] = [];
        const parsed = await parseSkillMarkdown(text, { source: 'user', origin: dir, trust: 'user' });
        if (parsed.ok) caps = parsed.skill.requires.capabilities;
        add({
          id, name: front.name || id, description: front.description || '', status, folder, version: workflow ? String(workflow.version) : front.version || '1',
          permissions: workflow || !caps.length ? NO_EXTRA_PERMISSION : caps.join(', '), steps: workflow?.steps.length ?? 0,
          learnedAt: workflow?.provenance.firstLearnedAt ?? null, needsRepairReason: workflow?.needsRepair?.reason ?? null, ...(workflow?.leftOut?.length ? { leftOut: workflow.leftOut } : {}), actions: actionsOf(status, Boolean(workflow)),
        });
      }
    }
  }
  return rows;
}

export interface SkillDetail { id: string; name: string; status: SkillStatus; text: string; steps: Array<{ tool: string; params: string[]; checks: string[]; asksFirst: boolean }>; versions: string[]; origin: string | null }

export async function inspectSkill(dataDir: string | undefined, id: string, db: CoreDatabase | null = null): Promise<SkillDetail | null> {
  const row = (await listCatalog(dataDir, db)).find((r) => r.id === id);
  if (!row) return null;
  if (!row.folder || !dataDir) {
    const b = BUILTIN_SKILLS.find((s) => s.id === id)!;
    return { id, name: b.name, status: row.status, text: `${b.description}\n\n${b.body}`.slice(0, MAX_TEXT), steps: [], versions: [], origin: 'built in' };
  }
  const dir = path.join(folderPath(dataDir, row.folder), id);
  const w = readWorkflowFile(dir);
  let versions: string[] = [];
  try { versions = fs.readdirSync(dir).filter((f) => /^SKILL\.v\d+\.md$/.test(f)).sort(); } catch { versions = []; }
  return {
    id, name: row.name, status: row.status, text: (readSkillText(dir) ?? '').slice(0, MAX_TEXT), versions,
    steps: (w?.steps ?? []).map((s) => ({ tool: s.tool, params: s.params.map((p) => p.name), checks: s.checks, asksFirst: s.consequential })),
    origin: w?.provenance.origin === 'hermes' ? `${HERMES_ORIGIN}; not tried in Pandesh yet` : w?.provenance.origin === 'shared' ? `Brought in from ${w.provenance.from ?? 'another agent'} on this PC` : w ? `learned from ${w.counters.learned} verified run(s)` : null,
  };
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const stamp = (d = new Date()) => d.toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);

function findFolder(dataDir: string, id: string): SkillFolder | null {
  if (!SAFE_ID.test(id)) return null;
  for (const f of ['skills', 'skill-proposals', DISABLED_DIR] as const) if (fs.existsSync(path.join(folderPath(dataDir, f), id, 'SKILL.md'))) return f;
  return null;
}

export interface ActionResult { ok: boolean; detail: string; path?: string }

export function setEnabled(dataDir: string, id: string, enabled: boolean): ActionResult {
  const from: SkillFolder = enabled ? DISABLED_DIR : 'skills';
  const to: SkillFolder = enabled ? 'skills' : DISABLED_DIR;
  if (!SAFE_ID.test(id) || !fs.existsSync(path.join(folderPath(dataDir, from), id, 'SKILL.md'))) return { ok: false, detail: `"${id}" is not ${enabled ? 'switched off' : 'active'}` };
  const target = path.join(folderPath(dataDir, to), id);
  if (fs.existsSync(target)) return { ok: false, detail: `a skill named "${id}" already exists in the other folder` };
  fs.mkdirSync(folderPath(dataDir, to), { recursive: true });
  fs.renameSync(path.join(folderPath(dataDir, from), id), target);
  resetSkillCache();
  return { ok: true, detail: `"${id}" is ${enabled ? 'on' : 'off'}` };
}

/** Delete = move to skills-recycle/, with a note of where it came from. Restorable. */
export function recycleSkill(dataDir: string, id: string, now = new Date()): ActionResult & { recycleId?: string } {
  const folder = findFolder(dataDir, id);
  if (!folder) return { ok: false, detail: `"${id}" was not found` };
  const recycleId = `${id}__${stamp(now)}`;
  const slot = path.join(dataDir, RECYCLE_DIR, recycleId);
  if (fs.existsSync(slot)) return { ok: false, detail: 'it was already deleted a moment ago' };
  fs.mkdirSync(slot, { recursive: true });
  fs.renameSync(path.join(folderPath(dataDir, folder), id), path.join(slot, 'skill'));
  fs.writeFileSync(path.join(slot, 'restore.json'), JSON.stringify({ id, folder, deletedAt: now.toISOString() }, null, 2), 'utf8');
  resetSkillCache();
  return { ok: true, detail: `"${id}" was moved to the recycle folder; it can be restored`, recycleId };
}

export interface RecycledRow { recycleId: string; id: string; folder: SkillFolder; deletedAt: string }
export function listRecycled(dataDir: string | undefined): RecycledRow[] {
  if (!dataDir) return [];
  const out: RecycledRow[] = [];
  for (const rid of listDirs(path.join(dataDir, RECYCLE_DIR))) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dataDir, RECYCLE_DIR, rid, 'restore.json'), 'utf8')) as { id: string; folder: SkillFolder; deletedAt: string };
      if (SAFE_ID.test(meta.id) && fs.existsSync(path.join(dataDir, RECYCLE_DIR, rid, 'skill'))) out.push({ recycleId: rid, id: meta.id, folder: meta.folder, deletedAt: meta.deletedAt });
    } catch { /* not ours */ }
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

export function restoreSkill(dataDir: string, recycleId: string): ActionResult {
  const row = listRecycled(dataDir).find((r) => r.recycleId === recycleId);
  if (!row) return { ok: false, detail: 'nothing to restore under that name' };
  const target = path.join(folderPath(dataDir, row.folder), row.id);
  if (fs.existsSync(target) || findFolder(dataDir, row.id)) return { ok: false, detail: `a skill named "${row.id}" exists now; the deleted copy stays in the recycle folder` };
  fs.mkdirSync(folderPath(dataDir, row.folder), { recursive: true });
  fs.renameSync(path.join(dataDir, RECYCLE_DIR, recycleId, 'skill'), target);
  fs.rmSync(path.join(dataDir, RECYCLE_DIR, recycleId), { recursive: true, force: true });
  resetSkillCache();
  return { ok: true, detail: `"${row.id}" is back (${row.folder === 'skills' ? 'active' : row.folder === DISABLED_DIR ? 'switched off' : 'as a draft'})` };
}

/** A folder copy under skill-exports/, never the original. */
export function exportSkill(dataDir: string, id: string, now = new Date()): ActionResult {
  const folder = findFolder(dataDir, id);
  if (!folder) return { ok: false, detail: `"${id}" was not found` };
  const dest = path.join(dataDir, EXPORT_DIR, `${id}-${stamp(now)}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(path.join(folderPath(dataDir, folder), id), dest, { recursive: true });
  return { ok: true, detail: `A copy of "${id}" was saved`, path: dest };
}

// ---- the next turn's skill (voice: "use the skill X") -------------------------------------------------------------

export const NEXT_TURN_KEY = 'skills.nextTurn';
export const NEXT_TURN_TTL_MS = 15 * 60_000;
export interface NextTurnHint { skillId: string; conversationId: string | null; setAt: string }

export function setNextTurnSkill(db: CoreDatabase, skillId: string, conversationId: string | null, now = new Date()): void {
  setMetadata(db, NEXT_TURN_KEY, { skillId, conversationId, setAt: now.toISOString() } satisfies NextTurnHint);
}

/** Reads the hint for this conversation and clears it: it applies to ONE turn. A hint for another conversation, or an old one, is left or dropped. */
export function takeNextTurnSkill(db: CoreDatabase, conversationId: string | null, now = new Date()): string | null {
  let hint: NextTurnHint | undefined;
  try { hint = getMetadata<NextTurnHint>(db, NEXT_TURN_KEY); } catch { return null; }
  if (!hint) return null;
  const fresh = now.getTime() - Date.parse(hint.setAt) <= NEXT_TURN_TTL_MS;
  if (hint.conversationId && conversationId && hint.conversationId !== conversationId) return fresh ? null : (db.run('DELETE FROM core_metadata WHERE key = ?', [NEXT_TURN_KEY]), null);
  db.run('DELETE FROM core_metadata WHERE key = ?', [NEXT_TURN_KEY]);
  return fresh ? hint.skillId : null;
}

/** The skill most recently used (selected or read) in any turn, for "do it the same way as last time". */
export function lastUsedSkill(db: CoreDatabase, onlyIds?: ReadonlySet<string>): { id: string; at: string } | null {
  let rows: Array<{ skillId: string; at: string }> = [];
  try { rows = db.all<{ skillId: string; at: string }>('SELECT skillId, at FROM skill_uses ORDER BY at DESC LIMIT 20'); } catch { return null; }
  const hit = rows.find((r) => !onlyIds || onlyIds.has(r.skillId));
  return hit ? { id: hit.skillId, at: hit.at } : null;
}
