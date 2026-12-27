import { describe, it, expect } from 'vitest';
import { offersGoogleTools, pcFactsNeeded, projectNotesNeeded } from '../runtime/turnContextGates';
import { pickStandingInstructions, STANDING_MAX, type PersonalFact } from '../domain/personalContext';
import { groupsForText } from '../runtime/chatToolSelection';

// Build 320 (performance programme E7-E10): environment facts go with the turns that can use them.

describe('E8: the PC/models summary', () => {
  it('a public-research turn offers every tool but does not get this PC described', () => {
    expect(pcFactsNeeded({ selectedToolGroups: null, publicResearch: true, selfAssessment: false })).toBe(false);
  });
  it('the whole catalog for any other reason (the diagnostic switch) still includes it', () => {
    expect(pcFactsNeeded({ selectedToolGroups: null, publicResearch: false, selfAssessment: false })).toBe(true);
  });
  it('a models or pc group, or a question about what Pandesh can do, includes it', () => {
    expect(pcFactsNeeded({ selectedToolGroups: ['models'], publicResearch: false, selfAssessment: false })).toBe(true);
    expect(pcFactsNeeded({ selectedToolGroups: ['pc'], publicResearch: false, selfAssessment: false })).toBe(true);
    expect(pcFactsNeeded({ selectedToolGroups: [], publicResearch: true, selfAssessment: true })).toBe(true);
    expect(pcFactsNeeded({ selectedToolGroups: ['email', 'web'], publicResearch: false, selfAssessment: false })).toBe(false);
  });
  it('"model" in an everyday sense no longer points at the models group; an AI model does', () => {
    for (const text of ['Explain the freemium business model', 'Who was your role model growing up?', 'Which car model is most reliable?', 'Can you model the cash flow for next year?']) {
      expect(groupsForText(text).has('models'), text).toBe(false);
    }
    for (const text of ['Which models are installed?', 'pull gemma4 for me', 'unload the model', 'which model are you using?', 'list my local models', 'is qwen better than llama?']) {
      expect(groupsForText(text).has('models'), text).toBe(true);
    }
  });
});

describe('E9: project notes', () => {
  it('the coding specialist always gets them; other specialists never', () => {
    expect(projectNotesNeeded({ selectedToolGroups: [], agentId: 'coding' })).toBe(true);
    expect(projectNotesNeeded({ selectedToolGroups: ['coding'], agentId: 'research' })).toBe(false);
  });
  it('the main assistant gets them on a coding turn only', () => {
    expect(projectNotesNeeded({ selectedToolGroups: ['coding'], agentId: null })).toBe(true);
    expect(projectNotesNeeded({ selectedToolGroups: ['dev_stories'], agentId: 'chief' })).toBe(true);
    expect(projectNotesNeeded({ selectedToolGroups: ['email', 'calendar'], agentId: null })).toBe(false);
    expect(projectNotesNeeded({ selectedToolGroups: [], agentId: null })).toBe(false);
    expect(projectNotesNeeded({ selectedToolGroups: null, agentId: null })).toBe(true);
  });
});

describe('E10: the Google accounts fact', () => {
  it('goes with a turn that offers a Gmail, Calendar, Drive or Google Tasks tool, and not otherwise', () => {
    expect(offersGoogleTools(['calculate', 'gmail_search'])).toBe(true);
    expect(offersGoogleTools(new Set(['calendar_list_events']))).toBe(true);
    expect(offersGoogleTools(['drive_search'])).toBe(true);
    expect(offersGoogleTools(['google_tasks_list'])).toBe(true);
    expect(offersGoogleTools(['calculate', 'request_tools', 'web_research'])).toBe(false);
    expect(offersGoogleTools([])).toBe(false);
  });
});

describe('E7: standing instructions', () => {
  let n = 0;
  const f = (value: string, extra: Partial<PersonalFact> = {}): PersonalFact => ({
    id: `mem_${++n}`, subject: 'working_style', predicate: 'standing_instruction', value, scope: 'user:user_profile', since: '2026-12-01',
    source: 'user_said', sensitivity: 'internal', conflict: null, expired: false, stale: false, ...extra,
  } as PersonalFact);

  it(`keeps at most ${STANDING_MAX}, newest first, and ignores ordinary facts`, () => {
    const facts = [f('a'), { ...f('lives in Ulm'), subject: 'home', predicate: 'location' }, ...'bcdefghij'.split('').map((v) => f(v))];
    expect(pickStandingInstructions(facts).map((x) => x.value).join('')).toBe('abcdefgh');
    expect(pickStandingInstructions([...facts, f('Recipes for two people')], new Set(['recipes'])).map((x) => x.value).join('')).toBe('Recipes for two peopleabcdefg');
  });
  it('a wish is one whatever it was called; a goal, a fact about health and a plain fact are not', () => {
    const w = (subject: string, predicate: string, value: string) => ({ ...f(value), subject, predicate });
    expect(pickStandingInstructions([w('distance units', 'fact', 'Always wants distances in miles'), w('Briefe', 'fact', 'möchte Briefe ohne Betreff'), w('koriander', 'lebensmittel vorliebe', 'Künftig ohne Koriander in Rezepten')])).toHaveLength(3);
    expect(pickStandingInstructions([w('goal', 'goal', 'wants to run a marathon'), w('nuts', 'allergy', 'allergic to nuts, never give any'), w('bike', 'owns', 'has a red bike')])).toEqual([]);
  });
  it('when two contradict, only the newer one is used', () => {
    const older = f('Answer in German.');
    const newer = f('Answer in English.', { conflict: `conflicts with "Answer in German." (${older.id})` });
    const olderMarked = { ...older, conflict: `conflicts with "Answer in English." (${newer.id})` };
    expect(pickStandingInstructions([newer, olderMarked]).map((x) => x.value)).toEqual(['Answer in English.']);
  });
  it('two wishes about different things both stay, also when an older version noted them as a contradiction', () => {
    const older = f('When translating, add a pronunciation hint in brackets.');
    const newer = f('Keep answers short, one sentence for facts.', { conflict: `conflicts with "x" (${older.id})` });
    const marked = { ...older, conflict: `conflicts with "y" (${newer.id})` };
    expect(pickStandingInstructions([newer, marked])).toHaveLength(2);
  });
  it('stays within about 250 tokens, but the newest is kept whatever its length', () => {
    const long = f('x'.repeat(1_200));
    expect(pickStandingInstructions([long, f('short')]).map((x) => x.value.length)).toEqual([1_200]);
    expect(pickStandingInstructions([f('y'.repeat(600)), f('z'.repeat(600))])).toHaveLength(1);
  });
});
