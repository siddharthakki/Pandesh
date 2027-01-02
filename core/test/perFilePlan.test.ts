/** "For every file in this folder" is done by files, and every item knows the order in the person's own words. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { getMission, type MissionStepInput } from '../domain/missions';
import { listContext } from '../runtime/missionList';
import { buildMissionTools } from '../runtime/missionTools';
import { FILES_PER_ITEM, filesOfTheOrder, planByFiles, resultsPerFile } from '../runtime/perFilePlan';
import { deliverableLedger, perInputRequirement } from '../runtime/deliverableLedger';
import { requiresWholeFolder } from '../runtime/folderCompleteness';

let dir: string; let db: CoreDatabase;
const put = (folder: string, n: number, ext = 'txt') => { fs.mkdirSync(path.join(dir, folder), { recursive: true }); for (let i = 1; i <= n; i += 1) fs.writeFileSync(path.join(dir, folder, `P${i}.${ext}`), `plant ${i}`); };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perfile-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const ORDER = 'In the folder "plants" are 10 files about plants. Please work through all of them.\nFor every plant file write cards/<plant>.json with "water": "daily", "weekly" or "never", and add one line to register.csv. When all are through, write report.md.';
const phases: MissionStepInput[] = ['Read everything', 'Write the cards', 'Write the report'].map((title) => ({ agentId: 'operations', title, brief: `${title} for the plants`, kind: 'work' }));

describe('the plan by files', () => {
  it('gives every file one item, a few at a time, and the end of the order its own', () => {
    put('plants', 10);
    const plan = planByFiles(ORDER, dir, phases, () => true)!;
    expect(plan.steps).toHaveLength(Math.ceil(10 / FILES_PER_ITEM) + 1);
    for (let i = 1; i <= 10; i += 1) expect(plan.steps.filter((s) => new RegExp(`\\bP${i}\\.txt`).test(s.brief)), `P${i}`).toHaveLength(1);
    expect(plan.steps[0].title).toBe('P1.txt to P4.txt'); // P10 does not come after P1
    expect(plan.steps.at(-1)!.brief).toMatch(/^The 10 in plants\/ have had/);
    expect(plan.steps.every((s) => s.agentId === 'operations' && s.doneWhen)).toBe(true);
    // One step that names all the files is a phase as well; a plan that is by files already stays.
    const all = Array.from({ length: 10 }, (_, i) => `P${i + 1}.txt`);
    expect(planByFiles(ORDER, dir, [{ ...phases[0], brief: `Read ${all.join(', ')}` }, phases[1]], () => true)).not.toBeNull();
    expect(planByFiles(ORDER, dir, all.map((f) => ({ ...phases[0], title: f, brief: `Do ${f}` })), () => true)).toBeNull();
    expect(planByFiles(ORDER, dir, phases, () => false)).toBeNull();
  });

  it('names the results of each file, so that an item without them is not done', () => {
    put('plants', 10);
    expect(resultsPerFile('For each file write cards/<name>.json and notes/<name>-short.md.\nWhen it is ill, write letters/<name>.txt.', ['P1.txt'])).toEqual([['cards/P1.json', 'notes/P1-short.md']]);
    const plan = planByFiles(ORDER, dir, phases, () => true)!;
    const facts = { workspace: dir, writtenFiles: [], turnStartMs: 0 };
    expect(deliverableLedger({ requestText: plan.steps[2].brief, ...facts }).missing).toEqual(['cards/P9.json', 'cards/P10.json']);
    // The other items' files are no gap of this one.
    for (const s of plan.steps) { expect(perInputRequirement(s.brief, dir)).toBeNull(); expect(requiresWholeFolder(s.brief)).toBe(false); }
  });

  it('only for an order about every file of a folder that is there', () => {
    put('plants', 10); put('few', 3);
    const of = (order: string) => filesOfTheOrder(order, dir);
    expect(of('Schreibe für jede Datei im Ordner "plants" eine Karte')).toMatchObject({ folder: 'plants' });
    expect(of('For each file in plants/ write a card')).toMatchObject({ folder: 'plants' });
    expect(of('For every file in the folder "few" write a card')).toBeNull();
    expect(of('For every file in the folder "gone" write a card')).toBeNull();
    expect(of('Read the folder "plants" and repair the script that fails')).toBeNull();
    expect(of('For every pdf file in the folder "plants" write a card')).toBeNull();
    expect(filesOfTheOrder(ORDER, null)).toBeNull();
    put('.', 7, 'md');
    expect(of('For every md file in this folder write a summary')).toMatchObject({ folder: '', files: { length: 7 } });
  });

  it('is what starts, also when the plan was no list, and every item has the whole order', async () => {
    put('plants', 10);
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'test' });
    const r = submitRequest(db, { clientId: 'test-client', currentMessage: ORDER, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'c' } as never);
    const started: string[] = []; const cards: string[] = []; const noted: unknown[] = [];
    const [start] = buildMissionTools({
      db, attemptId: r.attempt.id, conversationId: conv.id, clientId: 'test-client', workspaceRoot: dir, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' },
      runner: { start: (id) => started.push(id), cancel: () => undefined }, checkStep: () => null, record: (t, m) => noted.push([t, m]),
      askInternet: async () => ({ ok: true, approvalId: 'a' }), askFiles: async (card) => { cards.push(card); return { ok: true, approvalId: 'a' }; },
    });
    const out = await start.execute('c', { objective: 'Make a card for each plant', steps: phases.map((s) => ({ agent: s.agentId, title: s.title, brief: s.brief })) });
    expect(out.content[0].text).toMatch(/LIST STARTED[^]*4 items/);
    expect(cards[0]).toMatch(/1\. P1\.txt to P4\.txt/);
    expect(noted).toContainEqual(['mission_plan_repaired', { byFiles: 10, steps: 3, items: 4 }]);
    const m = getMission(db, started[0]);
    for (const short of [false, true]) expect(listContext(db, m, m.steps[1], short).text).toContain('"water": "daily", "weekly" or "never"');
    // An agent that may go online gets the goal, not the person's words.
    expect(listContext(db, m, { ...m.steps[1], agentId: 'research' }).text).not.toContain('"weekly"');
  });
});
