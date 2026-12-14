import { describe, expect, it } from 'vitest';
import { ACTION_LABEL, GROUPS, MODE_TEXT, confirmText, countsOf, groupSkills, lastRunText, stateWord, stepLine, usageText, type SkillRow } from '../renderer-v2/src/skillsModel';
import { SETTINGS_TABS, placeOf, settingsTabOf } from '../renderer-v2/src/placesModel';

const NOW = new Date('2026-12-14T12:00:00');
const row = (over: Partial<SkillRow>): SkillRow => ({
  id: 'x', name: 'X', description: '', status: 'learned', version: '1', uses: 0, successes: 0, failures: 0, successPercent: null, lastRun: null, recentUses: [],
  permissions: "None beyond each step's own approvals", steps: 3, learnedAt: null, needsRepairReason: null, actions: ['inspect'], ...over,
});
const ROWS: SkillRow[] = [
  row({ id: 'a', name: 'Beta', status: 'learned', learnedAt: '2026-12-14T08:00:00', uses: 5, successes: 4, failures: 1, successPercent: 80 }),
  row({ id: 'b', name: 'Alpha', status: 'learned', learnedAt: '2026-12-01T08:00:00' }),
  row({ id: 'c', name: 'C', status: 'suggested', learnedAt: '2026-12-14T09:00:00' }),
  row({ id: 'd', name: 'D', status: 'needs_repair' }),
  row({ id: 'e', name: 'E', status: 'user' }),
  row({ id: 'f', name: 'F', status: 'imported' }),
  row({ id: 'g', name: 'G', status: 'disabled' }),
  row({ id: 'h', name: 'H', status: 'built-in' }),
];

describe('Skills view model', () => {
  it('groups in a fixed order, sorts by name and leaves empty groups out', () => {
    const groups = groupSkills(ROWS, 'all', NOW);
    expect(groups.map((g) => g.key)).toEqual(['learned', 'suggested', 'needs_repair', 'user', 'imported', 'disabled', 'built-in']);
    expect(groups[0].rows.map((r) => r.name)).toEqual(['Alpha', 'Beta']);
    expect(groupSkills([row({ status: 'user' })], 'all', NOW).map((g) => g.key)).toEqual(['user']);
    expect(GROUPS).toHaveLength(7);
  });
  it('counts every status', () => {
    expect(countsOf(ROWS)).toEqual({ learned: 2, suggested: 1, needs_repair: 1, user: 1, imported: 1, disabled: 1, 'built-in': 1 });
  });
  it('"learned today" keeps only what was learned today', () => {
    const today = groupSkills(ROWS, 'today', NOW);
    expect(today.flatMap((g) => g.rows.map((r) => r.id))).toEqual(['a', 'c']);
  });
  it('words usage, last run and states in plain language', () => {
    expect(usageText(row({}))).toBe('Not used yet');
    expect(usageText(ROWS[0])).toBe('Used 5 times · 80% went well (4 of 5)');
    expect(usageText(row({ uses: 1, successPercent: null }))).toBe('Used 1 time · no verdict yet');
    expect(lastRunText(null, NOW)).toBe('never');
    expect(lastRunText('2026-12-14T11:30:00', NOW)).toBe('30 min ago');
    expect(lastRunText('2026-12-14T09:00:00', NOW)).toBe('3 h ago');
    expect(stateWord('VERIFIED')).toBe('checked and confirmed'); expect(stateWord('OUT_OF_SCOPE')).toBe('went beyond the request'); expect(stateWord('NEW_THING')).toBe('new_thing');
  });
  it('has one sentence per learning mode and a confirmation only for the risky actions', () => {
    expect(Object.keys(MODE_TEXT).sort()).toEqual(['auto_low_risk', 'off', 'review', 'suggest']);
    for (const m of Object.values(MODE_TEXT)) expect(m.sentence.split('. ').length).toBe(1);
    expect(confirmText('delete', { name: 'Alpha' })).toContain('restored');
    expect(confirmText('demote', { name: 'Alpha' })).toContain('stops being used');
    expect(confirmText('enable', { name: 'Alpha' })).toBeNull();
    expect(Object.keys(ACTION_LABEL).sort()).toEqual(['delete', 'demote', 'disable', 'enable', 'export', 'inspect', 'promote']);
  });
  it('lists a step with its checks and whether it asks first', () => {
    expect(stepLine({ tool: 'copy_file', params: ['from', 'to'], checks: ['same_content'], asksFirst: true }, 2)).toBe('3. copy_file (from, to) · asks first · check: same_content');
  });
  it('Skills is a Settings tab and its own view', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toContain('skills');
    expect(placeOf({ view: 'skills' })).toBe('settings');
    expect(settingsTabOf({ view: 'skills' })).toBe('skills');
  });
});
