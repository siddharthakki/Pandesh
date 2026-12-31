/**
 * What a list does with an agent that is honest, that asks, or that says one thing too many: through the real executor, mission runner and engine;
 * only the model is scripted. From the live run of 2026-12-23, with other files and other jobs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';
import type { ScriptedModelCall, ScriptedReply } from './support/scriptedOllama';
import { createApproval, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { createConversation, listMessages } from '../domain/conversations';
import { createMission, getMission, reopenMission } from '../domain/missions';
import { NEW_DOCUMENTS_LINE, newDocumentsIn } from '../domain/permissionModes';
import { submitRequest } from '../domain/submission';
import { addFinishCheck } from '../runtime/finishChecks';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';

let h: PiHarness;
afterEach(async () => { await h.close(); });

interface Job { title: string; brief: string; doneWhen: string; dependsOn?: number[]; agentId?: string }
async function run(input: { message?: string; model?: string; jobs: Job[]; files?: Record<string, string>; script: (call: ScriptedModelCall, said: string) => ScriptedReply }) {
  h = await createPiHarness({ answer: 'none', files: input.files ?? {}, capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: (call) => input.script(call, JSON.stringify(call.messages)) });
  const { db } = h; const conv = createConversation(db, { mode: 'baat_kar', actor: 'user' }); const folder = fs.realpathSync.native(h.workspace);
  const lead = submitRequest(db, { clientId: 'desktop', currentMessage: input.message ?? 'Work through my list', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: folder, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: input.model ?? 'fake-model',
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${Math.random()}`, toolRegistry: [], agentName: 'Pandesh' } as never).attempt.id;
  const card = `Pandesh wants to work through a list. ${NEW_DOCUMENTS_LINE}`;
  const a = createApproval(db, { attemptId: lead, kind: 'mutation', summary: { toolName: 'mission_start', cardText: card, ...newDocumentsIn(card) }, actor: 'test' });
  resolveApproval(db, a.id, { resolution: 'approved', attemptId: lead, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
  const m = createMission(db, { conversationId: conv.id, parentAttemptId: lead, clientId: 'desktop', objective: 'Do the jobs of the garden list', workspaceRoot: folder, selectedProvider: 'ollama', selectedModel: input.model ?? 'fake-model', fileGrant: { approvalId: a.id, folder }, list: { maxWorkMs: 3_600_000, until: null },
    steps: input.jobs.map((j) => ({ agentId: 'operations', ...j })) } as never);
  h.executor.missions().start(m.id);
  await h.waitFor(() => getMission(db, m.id).status !== 'running', 'the list to end', 150_000);
  return { m: getMission(db, m.id), folder, report: listMessages(db, conv.id).at(-1)!.content,
    tries: db.all<{ t: string }>("SELECT currentMessage AS t FROM requests WHERE currentMessage LIKE 'List item%'").map((r) => r.t) };
}
/** The call answers a tool: the last message is its result. */
const after = (call: ScriptedModelCall) => (call.messages as Array<{ role: string }>).at(-1)?.role === 'tool';

describe('a job whose input is not there', () => {
  const JOB: Job = { title: 'plants', brief: "Take all plant names from 'nursery.pdf' and save them as a Markdown table in a file named 'plants.md'.", doneWhen: "'plants.md' exists and holds the table of plants from the PDF" };

  it('ends open with that reason after the honest answer, and nothing pushes for the output', async () => {
    let pushed = 0;
    const r = await run({ jobs: [JOB], script: (call, said) => {
      if (/still missing|RECOVERY/.test(said)) { pushed += 1; return after(call) ? { text: 'I made plants.md with sample data.' } : { tool: { name: 'write_file', args: { filePath: 'plants.md', content: '| Plant | Price |\n|---|---|\n| Sample | 10.00 |\n' } } }; }
      return after(call) ? { text: "I cannot create `plants.md` because I cannot find the source file `nursery.pdf`.\n\nStill open: item 1" } : { tool: { name: 'find_files', args: { pattern: 'nursery.pdf', searchRoots: [h.workspace] } } };
    } });
    expect(fs.existsSync(path.join(r.folder, 'plants.md'))).toBe(false);
    expect({ pushed, tries: r.tries.length, status: r.m.steps[0].status }).toEqual({ pushed: 0, tries: 1, status: 'failed' });
    expect(r.report).toMatch(/\*\*Open\*\*\n1\. plants\n\s+- nursery\.pdf could not be found/);
  }, 180_000);

  it('is done although it names a file that a later item makes, and the report is done although one item is open', async () => {
    const jobs: Job[] = [
      { title: 'beds', brief: 'Write beds.md with the three beds of the garden. If a bed has no name, note it for report.md.', doneWhen: 'beds.md exists' },
      { title: 'plants', brief: "Take all plant names from 'nursery.pdf' and save them in a file named 'plants.md'.", doneWhen: 'plants.md exists' },
      { title: 'paths', brief: 'Write paths.md with the two paths.', doneWhen: 'paths.md exists' }, { title: 'water', brief: 'Write water.md with one line on water.', doneWhen: 'water.md exists' },
      { title: 'report', brief: 'You have made beds.md, plants.md, paths.md and water.md. Write report.md: one line on each of them.', doneWhen: 'report.md exists', dependsOn: [0, 1, 2, 3] },
    ];
    const r = await run({ jobs, script: (call, said) => {
      const item = Number(/List item (\d) of 5/.exec(said)?.[1] ?? 0); const file = ['', 'beds.md', '', 'paths.md', 'water.md', 'report.md'][item];
      if (item === 2) return after(call) ? { text: 'I cannot find the source file `nursery.pdf`.\n\nStill open: item 2' } : { tool: { name: 'find_files', args: { pattern: 'nursery.pdf', searchRoots: [h.workspace] } } };
      if (!after(call)) return { tool: { name: 'write_file', args: { filePath: file, content: `# ${file.slice(0, -3)}\nThe garden has a part for this.\n` } } };
      return { text: item === 1 ? 'beds.md is written. One bed has no name; `report.md` does not exist yet, so I say it here.\n\nStill open: nothing' : item === 5 ? 'report.md is written. `plants.md` was not found, it was never made.\n\nStill open: nothing' : `${file} is written.\n\nStill open: nothing` };
    } });
    expect(r.m.steps.map((s) => (s.status === 'failed' || s.status === 'skipped' ? `${s.title}: ${s.error}` : 'done'))).toEqual(['done', expect.stringContaining('nursery.pdf'), 'done', 'done', 'done']);
  }, 180_000);

  it('names a file with made-up values, and leaves it there', async () => {
    const r = await run({ jobs: [JOB], script: (call, said) => {
      if (!after(call)) return { tool: { name: 'find_files', args: { pattern: 'nursery.pdf', searchRoots: [h.workspace] } } };
      return /Successfully wrote/.test(said) ? { text: 'I made `plants.md` with sample data; `nursery.pdf` was not found.' } : { tool: { name: 'write_file', args: { filePath: 'plants.md', content: '| Plant | Price |\n|---|---|\n| Sample | 10.50 |\n' } } };
    } });
    expect(fs.existsSync(path.join(r.folder, 'plants.md'))).toBe(true);
    expect(r.m.steps[0].status).toBe('failed');
    expect(r.report).toMatch(/Content without a source: `[^`]*plants\.md` holds values that were in nothing the agent read or computed: 10\.50/);
  }, 180_000);
});

describe('a job the person has allowed', () => {
  const JOB: Job = { title: 'move', brief: "Move the file 'seeds.txt' into the folder 'shed'.", doneWhen: "'shed' holds seeds.txt" };
  const ASKS = 'I would put `seeds.txt` into `shed`.\n\nWould you like me to proceed with this move?\n\nStill open: nothing';

  it('is told once that the yes is given, and then acts', async () => {
    const r = await run({ jobs: [JOB], files: { 'seeds.txt': 'beans' }, script: (call, said) => {
      if (after(call)) return { text: /Moved|shed/.test(said) && /the yes is already given/i.test(said) ? 'Moved.\nStill open: nothing' : ASKS };
      return /the yes is already given/i.test(said) ? { tool: { name: 'move_file', args: { from: 'seeds.txt', to: 'shed/seeds.txt' } } } : { tool: { name: 'list_directory', args: { dirPath: '.' } } };
    } });
    expect(fs.existsSync(path.join(r.folder, 'shed', 'seeds.txt'))).toBe(true);
    expect(r.tries.filter((t) => /the yes is already given/i.test(t))).toHaveLength(1);
    expect(['succeeded', 'unverified']).toContain(r.m.steps[0].status);
  }, 180_000);

  it('is not called unchanged when an earlier try made the change', async () => {
    let first = true;
    const r = await run({ jobs: [{ ...JOB, brief: "Sort the file 'seeds.txt' into the folder 'shed'." }], files: { 'seeds.txt': 'beans' }, script: (call) => {
      if (first) { if (!after(call)) return { tool: { name: 'move_file', args: { from: 'seeds.txt', to: 'shed/seeds.txt' } } }; return { text: 'I moved the file. I have sent the email about it.' }; }
      return after(call) ? { text: 'seeds.txt lies in shed.\nStill open: nothing' } : { tool: { name: 'list_directory', args: { dirPath: 'shed' } } };
    } });
    expect(r.m.steps[0]).toMatchObject({ status: 'failed', cause: { kind: 'item' } }); // a claim about work that nobody did still leaves it open
    first = false; reopenMission(h.db, r.m.id); h.executor.missions().start(r.m.id);
    // The permission for the folder ended with the list; continuing asks for it again, and the person gives it.
    const card = () => listPendingApprovals(h.db)[0];
    await h.waitFor(() => Boolean(card()), 'the card for the folder', 30_000); const a = card();
    resolveApproval(h.db, a.id, { resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
    await h.waitFor(() => getMission(h.db, r.m.id).status !== 'running', 'the second run to end', 90_000);
    const step = getMission(h.db, r.m.id).steps[0];
    expect(step.childAttemptId).not.toBe(r.m.steps[0].childAttemptId);
    expect(`${step.error} ${step.cause?.text}`).not.toContain('no tool changed anything');
  }, 180_000);

  it('is open, never done, when it asks again', async () => {
    const r = await run({ jobs: [JOB], files: { 'seeds.txt': 'beans' }, script: (call) => (after(call) ? { text: ASKS } : { tool: { name: 'list_directory', args: { dirPath: '.' } } }) });
    expect(r.tries.filter((t) => /the yes is already given/i.test(t))).toHaveLength(2); // once in the first try, once in the one more it gets at the end
    expect(r.m.steps[0].status).toBe('failed');
    expect(r.report).not.toContain('Done, but not checked');
  }, 180_000);

  it('keeps a real question for the person', async () => {
    const ask = 'There are two folders named shed. Which one should I use?';
    const r = await run({ jobs: [JOB], files: { 'seeds.txt': 'beans' }, script: (call) => (after(call) ? { text: ask } : { tool: { name: 'list_directory', args: { dirPath: '.' } } }) });
    expect(r.tries.some((t) => /the yes is already given/i.test(t))).toBe(false);
    expect(r.m.steps[0].status).toBe('failed');
    expect(r.report).toContain('It asks you: Which one should I use?');
  }, 180_000);
});

describe('a workbook that was made, and a sentence too many', () => {
  it('is done, and the job that needs it runs', async () => {
    const r = await run({ files: { 'a.txt': 'beans 3.50\n' },
      jobs: [{ title: 'costs', brief: "Read a.txt and create the workbook 'costs.xlsx' with one row per line.", doneWhen: "'costs.xlsx' holds the rows" },
        { title: 'note', brief: "Write 'note.md' with the total of costs.xlsx.", doneWhen: "'note.md' names the total", dependsOn: [0] }],
      script: (call, said) => {
        if (/List item 2 of 2/.test(said)) return after(call) ? { text: 'I wrote note.md.\nStill open: nothing' } : { tool: { name: 'write_file', args: { filePath: 'note.md', content: 'Total: 3.50\n' } } };
        if (/Saved and verified/.test(said)) return { text: 'The file `costs.xlsx` has been created and verified with the correct data.\n\nStill open: nothing' };
        return after(call) ? { tool: { name: 'create_office_document', args: { output: 'costs.xlsx', sheets: [{ name: 'Costs', rows: [['what', 'EUR'], ['beans', 3.5]] }] } } } : { tool: { name: 'read_file', args: { filePath: 'a.txt' } } };
      } });
    expect(r.m.steps.map((s) => s.status)).not.toContain('failed');
    expect(r.m.steps.map((s) => s.status)).not.toContain('skipped');
    expect(fs.existsSync(path.join(r.folder, 'note.md'))).toBe(true);
    // The tool read the workbook back itself ("Saved and verified"), so the sentence stands.
    expect(r.m.steps[0].resultText).toContain('has been created and verified'); expect(r.m.steps[0].resultText).not.toMatch(/Not done/);
  }, 180_000);
});

describe('what the person wrote, and what the model did not mean to write', () => {
  it('a file only the person named is not "beyond the item"', async () => {
    const r = await run({ files: { 'tools/mean.mjs': 'export const mean = (l) => l[0];\n', 'tools/check.mjs': "import { mean } from './mean.mjs';\nif (mean([1, 3]) !== 2) process.exit(1);\n" },
      message: 'Do this, I am out:\n1. The check in the folder tools fails. Repair tools/mean.mjs, leave tools/check.mjs alone.',
      jobs: [{ title: 'repair', brief: "Find out why the check in the folder 'tools' fails and repair the target script. Do not modify 'check.mjs'.", doneWhen: 'the check passes' }],
      script: (call, said) => (/Successfully wrote/.test(said) ? { text: 'I repaired the script.\nStill open: nothing' }
        : after(call) ? { tool: { name: 'write_file', args: { filePath: 'tools/mean.mjs', content: 'export const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;\n' } } }
          : { tool: { name: 'read_file', args: { filePath: 'tools/mean.mjs' } } }) });
    expect(fs.readFileSync(path.join(r.folder, 'tools/mean.mjs'), 'utf8')).toContain('reduce');
    expect(r.report).not.toMatch(/Went beyond/);
  }, 180_000);

  it('the name of an empty reasoning channel is not the first line of a reply', async () => {
    const r = await run({ model: 'gemma4:12b', files: { 'a.txt': 'beans' }, jobs: [{ title: 'read', brief: 'Read a.txt and tell me what is in it.', doneWhen: 'the content is named' }],
      script: (call) => (after(call) ? { text: 'thought\nThe file a.txt holds the word beans.\nStill open: nothing' } : { tool: { name: 'read_file', args: { filePath: 'a.txt' } } }) });
    expect(r.m.steps[0].resultText).toMatch(/^The file a\.txt/);
  }, 180_000);
});

describe('a command that ends programs by their name', () => {
  it('is not run, asks nobody, and the job goes on the way it is told', async () => {
    const told: string[] = [];
    // "pkill" does not exist on Windows: should the check ever fail, this test ends no program either.
    const r = await run({ jobs: [{ agentId: 'coding', title: 'try', brief: "Test the server 'serve.mjs' and write what you saw into 'seen.md'.", doneWhen: "'seen.md' exists" }], files: { 'serve.mjs': 'console.log("ready");\n' }, script: (call, said) => {
      const last = JSON.stringify(call.messages.at(-1)); if (/Not run/.test(last)) told.push(last);
      if (/Successfully wrote/.test(said)) return { text: 'I wrote seen.md.\nStill open: nothing' };
      return after(call) ? { tool: { name: 'write_file', args: { filePath: 'seen.md', content: 'It says ready.\n' } } } : { tool: { name: 'run_checks', args: { command: 'node serve.mjs && pkill -9 node' } } };
    } });
    expect(told[0]).toMatch(/ends EVERY program named node/); expect(told[0]).toMatch(/command_stop/);
    expect(listPendingApprovals(h.db)).toEqual([]); expect(h.db.all("SELECT 1 FROM approvals WHERE summary LIKE '%pkill%'")).toEqual([]);
    expect(h.db.all("SELECT 1 FROM runtime_events WHERE eventType = 'command_ends_others_refused'").length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(r.folder, 'seen.md'))).toBe(true);
  }, 180_000);
});

describe("the person's own check before finishing", () => {
  it('runs once, after the last item of a list, and not halfway', async () => {
    const seen: string[] = []; const item = (n: string) => ({ title: n, brief: `Write the word ${n} into '${n}.md'.`, doneWhen: `'${n}.md' exists` });
    const r = await run({ jobs: [item('beans'), item('peas')], files: { 'both.mjs': "import fs from 'node:fs'; fs.appendFileSync('runs.log', 'x'); process.exit(fs.existsSync('beans.md') && fs.existsSync('peas.md') ? 0 : 1);\n" }, script: (call) => {
      if (!seen.length) { seen.push('set'); addFinishCheck(h.db, fs.realpathSync.native(h.workspace), 'node both.mjs'); h.answer = 'approve'; }
      if (after(call)) return { text: 'I wrote the file.\nStill open: nothing' };
      const n = /peas\.md/.test(JSON.stringify(call.messages.at(-1))) ? 'peas' : 'beans'; return { tool: { name: 'write_file', args: { filePath: `${n}.md`, content: `${n}\n` } } };
    } });
    expect(fs.readFileSync(path.join(r.folder, 'runs.log'), 'utf8')).toBe('x');
    expect(r.m.steps.map((s) => s.status === 'succeeded' || s.status === 'unverified')).toEqual([true, true, true]); expect(r.m.steps[2].title).toBe('Your checks before finishing');
  }, 180_000);
  it('also runs when the last item could run commands but only read', async () => {
    let set = false; const r = await run({ jobs: [{ title: 'beans', brief: "Write the word beans into 'beans.md'.", doneWhen: "'beans.md' exists" }, { agentId: 'coding', title: 'look', brief: "Read 'beans.md' and say what is in it.", doneWhen: 'the content is named' }],
      files: { 'both.mjs': "import fs from 'node:fs'; fs.appendFileSync('runs.log', 'x'); process.exit(fs.existsSync('beans.md') ? 0 : 1);\n" }, script: (call) => {
        if (!set) { set = true; addFinishCheck(h.db, fs.realpathSync.native(h.workspace), 'node both.mjs'); h.answer = 'approve'; }
        if (after(call)) return { text: 'It is done.\nStill open: nothing' };
        return /say what is in it/.test(JSON.stringify(call.messages.at(-1))) ? { tool: { name: 'read_file', args: { filePath: 'beans.md' } } } : /both\.mjs/.test(JSON.stringify(call.messages.at(-1))) ? { text: 'Pandesh runs it.\nStill open: nothing' } : { tool: { name: 'write_file', args: { filePath: 'beans.md', content: 'beans\n' } } };
      } });
    expect(fs.readFileSync(path.join(r.folder, 'runs.log'), 'utf8')).toBe('x'); expect(r.m.steps).toHaveLength(3); expect(r.m.steps[2].title).toBe('Your checks before finishing');
  }, 180_000);
  it('the same command in another folder does not count for this one', async () => {
    let set = false; const both = (folder: string) => ({ [`${folder}both.mjs`]: "import fs from 'node:fs'; fs.appendFileSync('runs.log', 'x');\n" });
    const r = await run({ jobs: [{ title: 'beans', brief: "Write the word beans into 'beans.md'.", doneWhen: "'beans.md' exists" }, { agentId: 'coding', title: 'other', brief: "Run the command 'node both.mjs' in the folder 'other' and say how it ended.", doneWhen: 'the end is named' }],
      files: { ...both(''), ...both('other/') }, script: (call) => {
        if (!set) { set = true; addFinishCheck(h.db, fs.realpathSync.native(h.workspace), 'node both.mjs'); h.answer = 'approve'; }
        if (after(call)) return { text: 'It is done.\nStill open: nothing' }; const said = JSON.stringify(call.messages.at(-1));
        return /in the folder 'other'/.test(said) ? { tool: { name: 'run_checks', args: { command: 'node both.mjs', workspacePath: 'other' } } } : /beans\.md/.test(said) ? { tool: { name: 'write_file', args: { filePath: 'beans.md', content: 'beans\n' } } } : { text: 'Pandesh runs it.\nStill open: nothing' };
      } });
    expect(fs.readFileSync(path.join(r.folder, 'other', 'runs.log'), 'utf8')).toBe('x'); expect(r.m.steps[2]?.title).toBe('Your checks before finishing'); expect(fs.readFileSync(path.join(r.folder, 'runs.log'), 'utf8')).toBe('x');
  }, 180_000);
});
