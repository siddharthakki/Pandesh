import { describe, expect, it } from 'vitest';
import { parseJarvisCommand } from '../src/host/jarvisCommands';
import { isToday, learnedSummary, parseSkillCommand, parseYesNo, pickFromChoices, resolveSkillName, type SkillListItem } from '../src/host/skillCommands';
import { SkillCommandRunner, type SkillClient } from '../src/host/skillCommandRunner';

const ROWS = [
  { id: 'learned-copy-backup-ab12', name: 'Learned: copy backup notes', status: 'learned', learnedAt: new Date().toISOString() },
  { id: 'learned-copy-report-cd34', name: 'Learned: copy report', status: 'learned', learnedAt: '2020-01-01T00:00:00Z' },
  { id: 'learned-sort-photos-ef56', name: 'Learned: sort photos', status: 'suggested', learnedAt: new Date().toISOString() },
  { id: 'my-review-checklist', name: 'Review checklist', status: 'user', learnedAt: null },
  { id: 'fix-failing-test', name: 'Fix a failing test', status: 'built-in', learnedAt: null },
];

describe('the typed skill command table', () => {
  it.each([
    ['what skills have you learned', { action: 'learned', today: false }],
    ['What skills have you learned today?', { action: 'learned', today: true }],
    ['show me what you learned today', { action: 'show_today' }],
    ['save this as a skill', { action: 'save_last' }],
    ['please save that as a new skill', { action: 'save_last' }],
    ['do it the same way as last time', { action: 'use_last' }],
    ['use the skill copy report', { action: 'use', name: 'copy report' }],
    ['use the backup notes skill', { action: 'use', name: 'backup notes' }],
    ['forget this skill sort photos', { action: 'forget', name: 'sort photos' }],
    ['forget the skill sort photos', { action: 'forget', name: 'sort photos' }],
  ])('"%s"', (text, expected) => {
    expect(parseJarvisCommand(text)).toEqual({ kind: 'skill', command: expected });
  });
  it('does not take ordinary sentences as commands', () => {
    for (const t of ['what skills do you have to write poems', 'use the skill of patience in the story I am writing, please make it longer than usual', 'save this as a skill for my CV and send it to Anna', 'forget it', 'use the Kokoro voice', 'switch to Qwen']) {
      expect(parseSkillCommand(t.toLowerCase())).toBeNull();
    }
    expect(parseJarvisCommand('switch to Qwen')).toMatchObject({ kind: 'switch_model' });
  });
});

describe('names, answers and summaries', () => {
  const items = ROWS as SkillListItem[];
  it('resolves an exact name, a partial name, an ambiguous name and an unknown one', () => {
    expect(resolveSkillName('review checklist', items)).toMatchObject({ kind: 'one', skill: { id: 'my-review-checklist' } });
    expect(resolveSkillName('sort photos', items)).toMatchObject({ kind: 'one', skill: { id: 'learned-sort-photos-ef56' } });
    const many = resolveSkillName('copy', items);
    expect(many.kind === 'many' && many.skills.map((s) => s.id)).toEqual(['learned-copy-backup-ab12', 'learned-copy-report-cd34']);
    expect(resolveSkillName('knitting', items)).toEqual({ kind: 'none' });
    expect(resolveSkillName('   ', items)).toEqual({ kind: 'none' });
  });
  it('understands yes, no and a pick from the list', () => {
    expect(parseYesNo('Yes.')).toBe('yes'); expect(parseYesNo('go ahead')).toBe('yes'); expect(parseYesNo('no')).toBe('no'); expect(parseYesNo('maybe later')).toBeNull();
    const two = items.slice(0, 2);
    expect(pickFromChoices('the second one', two)?.id).toBe('learned-copy-report-cd34');
    expect(pickFromChoices('1', two)?.id).toBe('learned-copy-backup-ab12');
    expect(pickFromChoices('copy report', two)?.id).toBe('learned-copy-report-cd34');
    expect(pickFromChoices('banana', two)).toBeNull();
  });
  it('says what was learned, today or so far', () => {
    expect(learnedSummary(items, true)).toContain('1 skill is on: copy backup notes');
    expect(learnedSummary(items, true)).toContain('1 suggestion is waiting for your yes: sort photos');
    expect(learnedSummary(items, false)).toContain('2 skills are on');
    expect(learnedSummary([], true)).toBe('I have not learned any skill today.');
    expect(learnedSummary([], false)).toBe('I have not learned any skill yet.');
    expect(isToday(new Date().toISOString())).toBe(true); expect(isToday('2020-01-01T00:00:00Z')).toBe(false); expect(isToday(null)).toBe(false);
  });
});

function fake(over: Partial<SkillClient> = {}, rows: unknown[] = ROWS) {
  const calls: Array<[string, ...unknown[]]> = [];
  const client: SkillClient = {
    skillsCatalog: async () => ({ rows }),
    skillAction: async (id, action) => { calls.push(['action', id, action]); return {}; },
    skillsNextTurn: async (body) => { calls.push(['nextTurn', body]); return body.useLast ? { ok: true, skillId: 'learned-copy-report-cd34', name: 'Learned: copy report' } : { ok: true, skillId: body.skillId, name: body.skillId }; },
    skillsLearnLast: async (conv) => { calls.push(['learnLast', conv]); return { ok: true, id: 'learned-sort-photos-ef56', message: 'Saved as a draft "learned-sort-photos-ef56" with 2 steps.' }; },
    ...over,
  };
  let t = 1_000_000; const opened: string[] = [];
  const runner = new SkillCommandRunner({ client: () => client, conversationId: () => 'conv_1', openSkills: (f) => opened.push(f), now: () => t });
  return { runner, calls, opened, tick: (ms: number) => { t += ms; } };
}

describe('the skill command runner (fake Core)', () => {
  it('answers "what have you learned" and opens the Skills section filtered for "show me"', async () => {
    const { runner, opened } = fake();
    expect(await runner.run({ action: 'learned', today: false })).toContain('2 skills are on');
    expect(opened).toEqual([]);
    expect(await runner.run({ action: 'show_today' })).toContain('I opened the Skills section');
    expect(opened).toEqual(['today']);
  });
  it('"use the skill" sets the hint for this chat; an unknown name or an unavailable skill is refused', async () => {
    const { runner, calls } = fake();
    expect(await runner.run({ action: 'use', name: 'review checklist' })).toContain('next request I will follow Review checklist');
    expect(calls).toEqual([['nextTurn', { skillId: 'my-review-checklist', conversationId: 'conv_1' }]]);
    expect(await runner.run({ action: 'use', name: 'knitting' })).toBe('I do not have a skill called knitting.');
    expect(await runner.run({ action: 'use', name: 'sort photos' })).toBe('I do not have a skill called sort photos.'); // a suggestion is not active
    expect(calls).toHaveLength(1);
  });
  it('an ambiguous name asks which one, and the answer picks it', async () => {
    const { runner, calls } = fake();
    const ask = await runner.run({ action: 'use', name: 'copy' });
    expect(ask).toContain('Which one: 1, copy backup notes; 2, copy report');
    expect(calls).toEqual([]);
    const answer = runner.answerFor('the second one');
    expect(answer).toEqual({ action: 'answer', text: 'the second one' });
    expect(await runner.run(answer!)).toContain('follow copy report');
    expect(calls).toEqual([['nextTurn', { skillId: 'learned-copy-report-cd34', conversationId: 'conv_1' }]]);
  });
  it('"do it the same way as last time" uses the last skill, or says there was none', async () => {
    const a = fake();
    expect(await a.runner.run({ action: 'use_last' })).toContain('follow copy report again');
    const b = fake({ skillsNextTurn: async () => ({ ok: false, reason: 'no_last_skill' }) });
    expect(await b.runner.run({ action: 'use_last' })).toContain('no last time to repeat');
    const c = fake({ skillsNextTurn: async () => ({ ok: false, reason: 'not_active' }) });
    expect(await c.runner.run({ action: 'use_last' })).toContain('switched off');
  });
  it('forget asks aloud and deletes only after a yes; no, silence and other talk keep it', async () => {
    const a = fake();
    expect(await a.runner.run({ action: 'forget', name: 'review checklist' })).toContain('Say yes to confirm');
    expect(a.calls).toEqual([]);
    expect(await a.runner.run(a.runner.answerFor('yes')!)).toContain('recycle folder');
    expect(a.calls).toEqual([['action', 'my-review-checklist', 'delete']]);

    const b = fake();
    await b.runner.run({ action: 'forget', name: 'review checklist' });
    expect(await b.runner.run(b.runner.answerFor('no')!)).toBe('Okay, I kept the skill.');
    expect(b.calls).toEqual([]);

    const c = fake();
    await c.runner.run({ action: 'forget', name: 'review checklist' });
    expect(c.runner.answerFor('what is the weather')).toBeNull();
    expect(c.runner.hasQuestion).toBe(false);
    expect(c.runner.answerFor('yes')).toBeNull(); // the question is gone: a later yes deletes nothing
    expect(c.calls).toEqual([]);

    const d = fake();
    await d.runner.run({ action: 'forget', name: 'review checklist' });
    d.tick(121_000);
    expect(d.runner.answerFor('yes')).toBeNull();
    expect(d.calls).toEqual([]);
  });
  it('a built-in skill cannot be forgotten by voice', async () => {
    const { runner, calls } = fake();
    expect(await runner.run({ action: 'forget', name: 'fix a failing test' })).toBe('I do not have a skill called fix a failing test.');
    expect(calls).toEqual([]);
  });
  it('"save this as a skill" saves a draft from the last verified task and offers to turn it on', async () => {
    const { runner, calls } = fake();
    const said = await runner.run({ action: 'save_last' });
    expect(said).toBe('Saved as a draft "learned-sort-photos-ef56" with 2 steps. Want me to turn it on?');
    expect(calls).toEqual([['learnLast', 'conv_1']]);
    expect(await runner.run(runner.answerFor('yes')!)).toContain('is on');
    expect(calls[1]).toEqual(['action', 'learned-sort-photos-ef56', 'promote']);
  });
  it('"save this as a skill" says why not when Core did not verify the last task', async () => {
    const { runner, calls } = fake({ skillsLearnLast: async () => ({ ok: false, message: 'I can only save a task I checked and confirmed. The last one ended as unverified: it was not confirmed.' }) });
    expect(await runner.run({ action: 'save_last' })).toContain('I can only save a task I checked and confirmed');
    expect(runner.hasQuestion).toBe(false);
    expect(calls).toEqual([]);
  });
  it('declining the offer leaves a suggestion', async () => {
    const { runner, calls } = fake();
    await runner.run({ action: 'save_last' });
    expect(await runner.run(runner.answerFor('no')!)).toContain('stays a suggestion');
    expect(calls).toEqual([['learnLast', 'conv_1']]);
  });
});
