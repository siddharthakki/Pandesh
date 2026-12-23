import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUILTIN_SKILLS } from '../platform/skills/builtinSkills';
import { bestLikeness, jobWords, plainlyAsksFor, SAME_JOB } from '../platform/skills/skillMatch';
import { INDEX_MAX_CHARS, selectSkillsForTurn } from '../platform/skills/skillSelection';
import { resetSkillCache } from '../platform/skills/skillService';
import { skillTools } from '../runtime/skillTurn';

let dir: string;
const own = (id: string, front: string, body = 'Steps here.') => { const d = path.join(dir, 'skills', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${id}\n${front}\n---\n${body}`); };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-select-')); resetSkillCache(); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); resetSkillCache(); });

const same = (a: string, b: string) => bestLikeness(jobWords(a), [jobWords(b)]) >= SAME_JOB;

describe('the same kind of job', () => {
  it('is known by its words, not by a path, a file name, a number or a quoted text', () => {
    expect(same('Put the club members from list.csv into a table in members.docx, sorted by surname', 'Put the choir members from people.csv into a table in "Choir 2031".docx, sorted by surname')).toBe(true);
    expect(same('How many pictures are in C:\\garden\\summer-party?', 'Write the menu into C:\\garden\\summer-party\\menu.txt with four courses')).toBe(false);
    expect(same('show me what lies in the folder C:\\garden\\summer-party', 'Move C:\\garden\\summer-party\\b.txt to the folder above and call it c.txt')).toBe(false);
    expect(same('Look up the newest letter from the landlord and tell me the rent', 'Gather all letters from the landlord and put date and rent of each into rent.csv')).toBe(false);
    expect(jobWords('Send 77af0912bc44 to bob@example.com, order 20931')).toEqual(['send', 'order']);
    // Apostrophes are not quotation marks, and an item number is the runner's, not the person's.
    expect(jobWords("List item 2 of 5 (run 8fr9w). I don't want the summary, I can't read it")).toEqual(['don', 'want', 'summary', 'read']);
  });
});

describe('what Core opens by itself', () => {
  const builtin = (id: string) => BUILTIN_SKILLS.find((s) => s.id === id)!;
  it('a built-in one by its trigger words, never by one word and never for a list of different jobs', () => {
    expect(plainlyAsksFor(builtin('fix-failing-test'), "The unit test for the parser fails since yesterday, please repair it")).toBe(true);
    for (const q of ['Explain tides in a few points', 'Analyze every letter in the folder', 'And if the second step fails?']) for (const s of BUILTIN_SKILLS) expect(plainlyAsksFor(s, q), `${s.id}: ${q}`).toBe(false);
    expect(plainlyAsksFor(builtin('fix-failing-test'), 'Work through this list:\n1. Sort the inbox\n2. Make the workbook\n3. The test fails, repair the script')).toBe(false);
  });
  it('one word of a learned name opens nothing (17 of 17 recorded turns got a wrong skill for "plan")', async () => {
    own('weekly-notes', 'description: For a job about: read, write, monthly, plan, make, backup, copy.\ntags: read, write, monthly, plan, make, backup, copy');
    for (const q of ['Which of the two do I take to plan the trip?', 'Plan the move, then the painting.', 'make me a plan for learning Danish']) expect((await selectSkillsForTurn(dir, q))?.ids ?? [], q).toEqual([]);
  });
});

describe('the index', () => {
  it('has one line a skill, stays within its limit with 200 of them, and names how to find the rest', async () => {
    for (let i = 0; i < 200; i++) own(`method-${i}`, `description: ${'A method for something particular, with a long explanation. '.repeat(5)}`);
    own('roof-quotes', 'description: Compare quotes for a roof and name the cheapest.');
    const turn = (await selectSkillsForTurn(dir, 'What do the quotes say about the gutter?', { work: true }))!;
    expect(turn.ids).toEqual([]);
    expect(turn.index.length).toBeLessThanOrEqual(INDEX_MAX_CHARS);
    expect(turn.listed[0]).toBe('roof-quotes'); // what the request touches comes first
    expect(turn.index).toMatch(/- \d+ more: read_skill/);
    expect(turn.index).not.toContain('Steps here');
  });
  it('costs nothing in talk, and leaves out what cannot work with the tools of the turn', async () => {
    own('shell-things', 'description: Tidy the disk from a shell.\nrequires: terminal.execute'); own('tone', 'description: How letters are worded in this house.');
    expect(await selectSkillsForTurn(dir, 'What is the capital of Portugal?')).toBeNull();
    expect((await selectSkillsForTurn(dir, 'Clean up please', { work: true, tools: new Set(['read_file']) }))?.listed).toEqual(['tone']);
    expect((await selectSkillsForTurn(dir, 'Clean up please', { work: true, tools: new Set(['run_checks']) }))?.listed.sort()).toEqual(['shell-things', 'tone']);
  });
  it('a cloud model sees nothing of the person\'s own skills', async () => {
    own('tone', 'description: How letters are worded in this house.');
    expect(await selectSkillsForTurn(dir, 'Word this letter', { work: true, local: false })).toBeNull();
    const read = (local: boolean) => skillTools({ dataDir: dir, local, workspaceOpen: false, onRead: () => {} }).find((t) => t.name === 'read_skill')!.execute('x', { id: 'tone' });
    expect(JSON.stringify(await read(true))).toContain('Steps here');
    expect(JSON.stringify(await read(false))).not.toContain('Steps here');
  });
  it('read_skill opens by id in one call, finds by words, and counts only what was opened', async () => {
    own('roof-quotes', 'description: Compare quotes for a roof and name the cheapest.');
    const opened: string[] = []; const tool = skillTools({ dataDir: dir, local: true, workspaceOpen: false, onRead: (id) => opened.push(id) }).find((t) => t.name === 'read_skill')!;
    expect(JSON.stringify(await tool.execute('x', { id: 'compare quotes for the roof' }))).toContain('roof-quotes');
    expect(opened).toEqual([]);
    expect((await tool.execute('x', { id: 'nothing-here' })).isError).toBe(true);
    await tool.execute('x', { id: 'roof-quotes' }); await tool.execute('x', { id: 'fix-failing-test' });
    expect(opened).toEqual(['roof-quotes', 'fix-failing-test']);
  });
});
