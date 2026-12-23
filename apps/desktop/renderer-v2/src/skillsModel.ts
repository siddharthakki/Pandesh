/**
 * The Skills section's view model: grouping, counts, plain-language labels. No React and no calls: the component reads
 * Core's catalog (core/platform/skills/skillAdmin.ts) and this file decides what is shown.
 */
export type SkillStatus = 'built-in' | 'learned' | 'user' | 'imported' | 'suggested' | 'disabled' | 'needs_repair';
export type SkillAction = 'inspect' | 'enable' | 'disable' | 'promote' | 'demote' | 'delete' | 'export';
export type LearningMode = 'off' | 'suggest' | 'auto_low_risk' | 'review';

export interface SkillUse { at: string; state: string; attemptId: string }
export interface SkillRow {
  id: string; name: string; description: string; status: SkillStatus; version: string;
  uses: number; successes: number; failures: number; successPercent: number | null; lastRun: string | null; recentUses: SkillUse[];
  permissions: string; steps: number; learnedAt: string | null; needsRepairReason: string | null; leftOut?: string[]; actions: SkillAction[];
}
export interface RecycledRow { recycleId: string; id: string; folder: string; deletedAt: string }
export interface SkillCatalog { mode: LearningMode; modes: LearningMode[]; rows: SkillRow[]; recycled: RecycledRow[] }
export interface SkillDetail { id: string; name: string; status: SkillStatus; text: string; steps: Array<{ tool: string; params: string[]; checks: string[]; asksFirst: boolean }>; versions: string[]; origin: string | null }

export const GROUPS: ReadonlyArray<{ key: SkillStatus; title: string; hint: string }> = [
  { key: 'learned', title: 'Learned', hint: 'Procedures Pandesh learned from tasks it finished and checked, and you turned on.' },
  { key: 'suggested', title: 'Suggested', hint: 'Drafts. The steps of a learned one are tried again for the same kind of request; turn it on to use it for related ones too.' },
  { key: 'needs_repair', title: 'Needs repair', hint: 'Turned off by Pandesh because they failed twice since they last worked.' },
  { key: 'user', title: 'Made by you', hint: 'Skills you wrote or installed yourself.' },
  { key: 'imported', title: 'Imported', hint: 'Skills that came from another place.' },
  { key: 'disabled', title: 'Switched off', hint: 'Not used until you turn them on again.' },
  { key: 'built-in', title: 'Built in', hint: 'Ship with Pandesh.' },
];

export const ACTION_LABEL: Record<SkillAction, string> = {
  inspect: 'Inspect', enable: 'Turn on', disable: 'Turn off', promote: 'Turn on', demote: 'Back to suggestion', delete: 'Delete', export: 'Export a copy',
};

/** One sentence per learning mode, in the words the owner would use. */
export const MODE_TEXT: Record<LearningMode, { label: string; sentence: string }> = {
  off: { label: 'Off', sentence: 'Pandesh never writes a skill by itself.' },
  suggest: { label: 'Suggest', sentence: 'Pandesh uses the steps of a task it checked again for the same kind of request, and once they worked twice it asks whether to turn them into a skill.' },
  auto_low_risk: { label: 'Automatic for safe work', sentence: 'Pandesh turns on skills that only read, or only change files in your selected folder, and asks for anything else.' },
  review: { label: 'Review only', sentence: 'Pandesh saves drafts quietly, never asks and never uses one before you turn it on.' },
};

export const NO_PERMISSION_NOTE = "Learned skills need no permission beyond each step's own approvals.";

export interface Group { key: SkillStatus; title: string; hint: string; rows: SkillRow[] }

export function isToday(iso: string | null | undefined, now = new Date()): boolean {
  if (!iso) return false;
  const t = new Date(iso);
  return t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate();
}

export type Filter = 'all' | 'today';

/** Groups in a fixed order; empty groups are left out. "today" keeps only what was learned today. */
export function groupSkills(rows: readonly SkillRow[], filter: Filter = 'all', now = new Date()): Group[] {
  const shown = filter === 'today' ? rows.filter((r) => isToday(r.learnedAt, now)) : rows;
  return GROUPS.map((g) => ({ ...g, rows: shown.filter((r) => r.status === g.key).sort((a, b) => a.name.localeCompare(b.name)) })).filter((g) => g.rows.length > 0);
}

export function countsOf(rows: readonly SkillRow[]): Record<SkillStatus, number> {
  const c: Record<SkillStatus, number> = { 'built-in': 0, learned: 0, user: 0, imported: 0, suggested: 0, disabled: 0, needs_repair: 0 };
  for (const r of rows) c[r.status] += 1;
  return c;
}

export function usageText(r: Pick<SkillRow, 'uses' | 'successes' | 'failures' | 'successPercent'>): string {
  if (r.uses === 0) return 'Not used yet';
  const rate = r.successPercent === null ? 'no verdict yet' : `${r.successPercent}% went well (${r.successes} of ${r.successes + r.failures})`;
  return `Used ${r.uses} time${r.uses === 1 ? '' : 's'} · ${rate}`;
}

export function lastRunText(iso: string | null, now = new Date()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'never';
  const mins = Math.max(0, Math.round((now.getTime() - t) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Date(t).toLocaleDateString();
}

const STATE_WORD: Record<string, string> = { VERIFIED: 'checked and confirmed', ANSWERED: 'answered', PARTIAL: 'partly done', FAILED: 'failed', BLOCKED: 'blocked', CANCELLED: 'stopped', UNVERIFIED: 'not confirmed', OUT_OF_SCOPE: 'went beyond the request' };
export const stateWord = (state: string): string => STATE_WORD[state] ?? state.toLowerCase();

export function confirmText(action: SkillAction, r: Pick<SkillRow, 'name'>): string | null {
  if (action === 'delete') return `Delete "${r.name}"? It moves to the recycle folder and can be restored here.`;
  if (action === 'demote') return `Put "${r.name}" back to a suggestion? It stops being used until you turn it on again.`;
  return null;
}

export function stepLine(s: { tool: string; params: string[]; checks: string[]; asksFirst: boolean }, i: number): string {
  const params = s.params.length ? ` (${s.params.join(', ')})` : '';
  const check = s.checks.length ? ` · check: ${s.checks.join(', ')}` : '';
  return `${i + 1}. ${s.tool}${params}${s.asksFirst ? ' · asks first' : ''}${check}`;
}
