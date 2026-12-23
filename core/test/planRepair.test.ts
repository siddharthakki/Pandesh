/** Slips in a plan that Core repairs, and those it does not (live 2026-12-23: one wrong agent cost a list of five jobs). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUILTIN_AGENTS } from '../domain/agents';
import { agentNamed, fileWorkOf, folderAgentFor, planRefusedText, refusedPlan, repairNeeds, whoDoesIt, type PlanAgent } from '../runtime/planRepair';

const AGENTS = BUILTIN_AGENTS.filter((a) => a.tools.length && a.id !== 'chief') as PlanAgent[];
let folder = ''; beforeAll(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-')); fs.writeFileSync(path.join(folder, 'ledger'), 'x'); }); afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
const who = (planned: string, brief: string, more: { doneWhen?: string; isList?: boolean; agents?: PlanAgent[] } = {}) => {
  const r = whoDoesIt({ planned, brief, doneWhen: more.doneWhen ?? '', title: 'the job', nr: 3, folder, isList: more.isList ?? true, agents: more.agents ?? AGENTS });
  return 'problem' in r ? `refused: ${r.problem.person}` : `${r.agent.id}${r.instead ? ' instead' : ''}`;
};

describe('who does a job', () => {
  it('a job on local files goes to an agent with a folder', () => {
    for (const brief of ["Take the plants from 'nursery.pdf' and save them as a table in 'plants.md'.", 'Look up the total in costs.xlsx and tell me what it is.', "Put the files in the folder 'scans' into subfolders by year.", 'Read mail.csv and write the senders to senders.txt.', 'Make rates.md from rates.pdf. Do not go online.', 'Schreibe die Preise aus preise.pdf in preise.md.']) expect(`${who('research', brief)} <- ${brief}`).toBe(`operations instead <- ${brief}`);
    expect(who('research', "Find out why tools/check.py fails and repair the script 'tools/mean.py'.")).toBe('coding instead');
  });
  it('a job that needs more than files keeps its agent, or is refused when it also makes one', () => {
    expect(who('research', 'Find the current subsidy rules for heat pumps and cite them.')).toBe('research');
    expect(who('personal', 'Create a reminder for each date in dates.txt.')).toBe('personal');
    expect(who('research', 'Search the web for three offers and save them as offers.md.')).toMatch(/^refused: job 3 \("the job"\) needs files in your folder and something from outside it/);
  });
  it('an agent that has a folder is never changed, and outside a list nothing is moved', () => {
    expect(who('coding', "Sort the files in the folder 'scans'.")).toBe('coding');
    expect(who('sales', 'Search the web for offers and save them as offers.md.')).toBe('sales');
    expect(who('research', 'Save the table as plants.md.', { isList: false })).toBe('research');
  });
  it('reads a name that can mean only one agent, and gives a job of an unknown one away only when the work decides it', () => {
    expect(['Operations Agent', 'operation', 'The Researcher', 'reviewer'].map((n) => agentNamed(n, AGENTS)?.id)).toEqual(['operations', 'research', 'research', 'reviewer'].map((x, i) => (i === 1 ? 'operations' : x)));
    expect([agentNamed('', AGENTS), agentNamed('s', AGENTS), agentNamed('writer', AGENTS)]).toEqual([null, null, null]);
    expect(who('file_manager', "Move a.txt into the folder 'old'.")).toBe('operations instead');
    expect(who('file_manager', 'Think about the trip.')).toMatch(/^refused: I could not tell which agent/);
    expect(who('ghost', 'Write it to x.md', { isList: false })).toMatch(/^refused/);
  });
  it('never hands a job to an agent that may go online, and to nobody when none fits', () => {
    const online = AGENTS.map((a) => (a.id === 'coding' || a.id === 'operations' || a.id === 'social' ? { ...a, egress: 'approval' } : a));
    expect(folderAgentFor('Save it as x.md', online)).toBeNull();
    expect(who('research', 'Save the table as plants.md.', { agents: online })).toMatch(/^refused/);
  });
  it('names the file that is to be made, not the one it is read from', () => {
    expect(fileWorkOf("Extract the prices from 'rates.pdf' in the current workspace and create a table of them in a new file named 'rates.md'.", "'rates.md' exists and holds the prices found in 'rates.pdf'.", folder)).toEqual({ what: 'the file rates.md', makes: true });
    expect(fileWorkOf('Compare what acme.com and https://example.org/list.html offer.', '', folder)).toBeNull();
  });
});

describe('needs', () => {
  const item = (brief: string, ...dependsOn: number[]) => ({ brief, dependsOn });
  it('drops what says nothing and keeps the rest', () => {
    expect(repairNeeds([item('a', 0), item('b', 0, 1, 4), item('c', -1, 1)]).items).toEqual([[], [0], [1]]);
    expect(repairNeeds([item('x', 1, 4), item('y', 7)], 4).items).toEqual([[1], []]);
  });
  it('keeps a need on a later job whose file it reads, so that the plan is refused', () => {
    expect(repairNeeds([item('Read sum.txt and put it into a.md', 1), item('Create sum.txt with the total')]).items[0]).toEqual([1]);
  });
});

describe('a refused plan', () => {
  const call = (tool: string, status: string, text: string, details?: unknown) => ({ tool, status, result: { content: [{ text }], details } });
  const P = { reason: 'r', person: 'p', todo: 't' };
  it('is one Core refused or could not read, with nothing after it; not a card that was declined, nor too much at once', () => {
    expect(refusedPlan([call('mission_start', 'failed', planRefusedText(P), { planProblem: P })])).toEqual(P);
    expect(refusedPlan([call('mission_start', 'failed', planRefusedText(P))])?.reason).toBe('r');
    expect(refusedPlan([], 'Validation failed for tool "mission_start":\n  - steps.0.brief: must be there\n\nReceived arguments:\n{}')?.reason).toMatch(/steps\.0\.brief: must be there/);
    expect(refusedPlan([call('mission_start', 'failed', 'The user declined web access for this task.')])).toBeNull();
    expect(refusedPlan([call('mission_start', 'failed', 'NOT DONE (mission refused by Core): 3 missions are already running')])).toBeNull();
    expect(refusedPlan([call('mission_start', 'failed', planRefusedText(P)), call('mission_start', 'completed', 'LIST STARTED')])).toBeNull();
    expect(refusedPlan([call('mission_start', 'failed', planRefusedText(P)), call('write_file', 'completed', 'ok')])).toBeNull();
  });
});
