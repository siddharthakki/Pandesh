import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import { writeDocx, writeXlsx } from '../runtime/officeDocuments';
import { docxToMarkdown } from '../runtime/officeMarkdown';
import { decide, problemText, resultText, ToolPipeline, type PipelineTool, type Policy } from '../runtime/toolPipeline';
import { CallMemory, TOOL_POLICIES, type RecordedCall, type TurnFacts } from '../runtime/toolPolicies';
import { afterToolResult, createPiHarness, fakeCapability, sequence, type PiHarness, type TurnRecord } from './support/piHarness';

const tool = (name: string, ran: unknown[], more: Partial<PipelineTool> = {}): PipelineTool => ({ name, parameters: { type: 'object', properties: { path: { type: 'string' }, kind: { type: 'string', enum: ['Word', 'Excel'] }, items: { type: 'array', items: { type: 'string' } } }, required: ['path'] }, execute: async (_id, args) => { ran.push([name, args]); return { content: [{ type: 'text', text: 'ok' }] }; }, ...more } as PipelineTool);
const pipelineOf = (tools: PipelineTool[], halt: () => { text: string } | null = () => null) => { const events: string[] = []; const p = new ToolPipeline(() => tools, { halted: halt, started: (t) => events.push(`started ${t}`), note: (e) => events.push(e) }); p.adopt(); return { p, events }; };

describe('one way for every call', () => {
  it('a tool runs only when it was admitted or when Core started it, and never after a stop', async () => {
    const ran: unknown[] = []; const tools = [tool('a', ran)]; let stopped = false;
    const { p, events } = pipelineOf(tools, () => (stopped ? { text: 'Not run: the task was stopped.' } : null));
    expect((await tools[0].execute('x', { path: 'f' })).isError).toBe(true);
    expect(ran).toEqual([]);
    p.admit('x', { call: { tool: 'a', args: { path: 'f' } }, notes: [] }, false);
    await tools[0].execute('x', { path: 'f' });
    await p.core('a', { path: 'g', kind: 'word' }, 'test');
    expect(ran).toEqual([['a', { path: 'f' }], ['a', { path: 'g', kind: 'Word' }]]);
    stopped = true;
    expect((await p.core('a', { path: 'g' }, 'test')).content[0].text).toMatch(/stopped/);
    expect(events).toEqual(['tool_refused_not_admitted', 'started a', 'started a']);
  });

  it('a list of files read in one call is one step, whoever sent it', async () => {
    // The tool calls itself for each file, through the pipeline, as read_file does.
    const ran: unknown[] = []; const tools: PipelineTool[] = [];
    tools.push(tool('a', ran, { execute: async (id, args) => {
      if (Array.isArray(args.items)) await Promise.all(args.items.map((f) => tools[0].execute(id, { path: f }))); else ran.push(args.path);
      return { content: [{ type: 'text', text: 'ok' }] };
    } }));
    const { p, events } = pipelineOf(tools);
    p.admit('x', { call: { tool: 'a', args: { items: ['1', '2', '3'] } }, notes: [] }, false);
    await tools[0].execute('x', { items: ['1', '2', '3'] });
    await p.core('a', { path: 'list', items: ['4', '5'] }, 'test');
    expect(ran).toEqual(['1', '2', '3', '4', '5']);
    expect(events).toEqual(['started a', 'started a']);
  });

  it('a call that became another one runs as that one, and only once in its new form', async () => {
    const ran: unknown[] = []; const tools = [tool('a', ran), tool('b', ran)]; const { p } = pipelineOf(tools);
    p.admit('x', { call: { tool: 'b', args: { path: 'new' } }, notes: ['n'] }, true);
    await tools[0].execute('x', { path: 'old' });
    expect(ran).toEqual([['b', { path: 'new' }]]);
    expect(p.settled('x')).toMatchObject({ call: { tool: 'b' }, notes: ['n'] });
  });

  it('arguments in the wrong form are put right; what cannot be is refused with the field and an example, without repeating it all', () => {
    const tools = [tool('a', [])];
    const p = new ToolPipeline(() => tools, { halted: () => null, started: () => undefined, note: () => undefined, validate: (_t, args) => { if (!(args as { path?: string }).path) throw new Error('Validation failed for tool "a":\n  - path: must be there\n\nReceived arguments:\n{"items": "everything"}'); return args; } });
    p.adopt();
    expect(tools[0].prepareArguments!({ path: 'x', kind: 'EXCEL', items: '- one\n- two' })).toEqual({ path: 'x', kind: 'Excel', items: ['one', 'two'] });
    expect(tools[0].prepareArguments!({ note: 'C:\\box\\a.txt' })).toEqual({ path: 'C:\\box\\a.txt' });
    expect(() => tools[0].prepareArguments!({ items: ['everything'] })).toThrow(/^Validation failed for tool "a":\n {2}- path: must be there\nNothing was done\. Example: a \{"path":"<path>"\}$/);
  });

  it('a changed call meets every rule again, and two rules cannot send it to and fro', async () => {
    const seen: string[] = [];
    const swap = (id: string, from: string, to: string): Policy<null> => ({ id, tools: [from], decide: () => ({ kind: 'use', tool: to, args: {}, note: `${from} to ${to}` }) });
    const guard: Policy<null> = { id: 'guard', decide: (c) => { seen.push(c.tool); return null; } };
    const d = await decide([guard, swap('ab', 'a', 'b'), swap('ba', 'b', 'a')], { tool: 'a', args: {} }, null);
    expect(d.stop).toBeUndefined();
    expect(seen).toEqual(['a', 'b', 'a']);
  });

  it('every result begins the same way, once', () => {
    expect(resultText('NOT DONE: NOT DONE: no text. ', true)).toBe('NOT DONE: no text. ');
    expect(resultText('the file is locked', true)).toBe('NOT DONE: the file is locked');
    expect(resultText('STILL RUNNING after 60 s', true)).toBe('STILL RUNNING after 60 s');
    expect(resultText('PARTLY DONE: 2 of 3 steps', true)).toBe('PARTLY DONE: 2 of 3 steps');
    expect(resultText('Saved.', false, ['a was used'])).toBe('Saved.\n\n[Pandesh about this call: a was used]');
    expect(problemText('a', { field: 'output', wrong: 'must end in .docx', right: 'a full path', example: { output: 'x.docx' } })).toBe('NOT DONE: "output": must end in .docx. Right: a full path. Example: a {"output":"x.docx"}. Nothing was done and no approval was asked.');
  });
});

describe('the rules', () => {
  let dir: string; const db = openCoreDatabase(':memory:').db;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-policies-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ask = (requestText: string, name: string, args: Record<string, unknown>, more: Partial<TurnFacts> = {}) => decide(TOOL_POLICIES, { tool: name, args }, {
    db, attemptId: 'none', conversationId: null, earlierRequests: () => [], askAboutLimit: async () => null, requestText, workspace: dir, calls: [], has: () => true, onlyLookups: null, missionStarted: false, scheduledRun: () => false, journalScope: null, memory: new CallMemory(), guard: () => null, textOf: () => '', ...more });
  const blocks = [{ type: 'heading', text: 'Trip' }, { type: 'bullets', items: ['Tent', 'Pad'] }];

  it('a PDF that was asked for is made, not refused: also when the call was for a Word file', async () => {
    const d = await ask('Make me a packing list as a PDF', 'create_office_document', { output: path.join(dir, 'packing.docx'), blocks });
    expect(d.call).toEqual({ tool: 'export_document_pdf', args: { markdown: '# Trip\n\n- Tent\n- Pad\n', output: path.join(dir, 'packing.pdf') } });
    expect(d.stop).toBeUndefined();
  });
  it('another file than the named one stays where it is: a year or a version is no spelling mistake (arena, 2026-12-23)', async () => {
    for (const n of ['budget-2024.txt', 'Report Final.txt', 'img_001.txt', 'img_002.txt', 'plan v2.docx', '2024.txt']) fs.writeFileSync(path.join(dir, n), 'x');
    const stopped = async (said: string, name: string, args: Record<string, unknown>, more: Partial<TurnFacts> = {}) => { const d = await ask(said, name, args, more); return d.by === 'another-file-than-named' ? (d.stop as { reason: string }).reason : null; };
    const order = 'move Report Final.txt into archive\nmove budget-2023.txt into archive too';
    const both = await stopped(order, 'move_file', { items: [{ from: 'Report Final.txt', to: 'archive/' }, { from: 'budget-2024.txt', to: 'archive/' }] });
    expect(both).toMatch(/^NOT DONE: the person named budget-2023\.txt, which is not there\. budget-2024\.txt is another file/);
    expect(both).toMatch(/Send the call again without it/);
    expect(await stopped(order, 'move_file', { items: [{ from: 'Report Final.txt', to: 'archive/' }] })).toBeNull();
    for (const [name, args] of [['delete_file', { path: 'budget-2024.txt' }], ['copy_file', { from: 'budget-2024.txt', to: 'b.txt' }], ['write_file', { filePath: path.join(dir, 'budget-2024.txt'), content: 'y' }]] as const) expect(await stopped('take the file budget-2023 please', name, args), name).toBeTruthy();
    expect(await stopped('lösch "plan v1.docx"', 'delete_file', { path: 'plan v2.docx' })).toBeTruthy();
    // Named itself, meant as the new name, an example, there as well, already worked on, only a letter off, or no name at all.
    const fine: Array<[string, string, Record<string, unknown>, Partial<TurnFacts>?]> = [
      ['move budget-2023.txt, or if it is missing budget-2024.txt', 'move_file', { from: 'budget-2024.txt', to: 'archive/' }],
      ['rename the budget file to budget-2023.txt', 'move_file', { from: 'budget-2024.txt', to: 'budget-2023.txt' }],
      ['sort the files, they have names like budget-2020.txt', 'move_file', { from: 'budget-2024.txt', to: 'archive/' }],
      ['rename img_001.txt to holiday_001.txt and the next one the same way', 'move_file', { from: 'img_002.txt', to: 'holiday_002.txt' }],
      ['rename img_000.txt and the ones after it', 'move_file', { from: 'img_002.txt', to: 'holiday_002.txt' }, { calls: [{ tool: 'move_file', status: 'succeeded', args: { from: 'img_000.txt', to: 'holiday_000.txt' } }] }],
      ['delete the budgt file', 'delete_file', { path: 'budget-2024.txt' }],
      ['delete 2023 and 2022 entries', 'delete_file', { path: '2024.txt' }],
      ['yes, take that one', 'move_file', { from: 'budget-2024.txt', to: 'archive/' }],
    ];
    for (const [said, name, args, more] of fine) expect(await stopped(said, name, args, more), said).toBeNull();
  });
  it('an app that Pandesh is to work in is opened so that it can; one that is only to be opened is not', async () => {
    const note = 'Open Notepad++, write a note with two lines and save it as dentist.txt';
    expect((await ask(note, 'open_app', { name: 'Notepad++' })).call).toEqual({ tool: 'operate_open_app', args: { app: 'Notepad++' } });
    expect((await ask('Öffne Notepad und schreib "Hallo" hinein', 'open_app', { name: 'Notepad' })).call.tool).toBe('operate_open_app');
    expect((await ask('Open Notepad++', 'open_app', { name: 'Notepad++' })).call.tool).toBe('open_app');
    expect((await ask(note, 'open_app', { name: 'Notepad++' }, { calls: [{ tool: 'operate_open_app', status: 'failed', args: {}, result: {} }] })).call.tool).toBe('open_app');
  });
  // 2026-12-23: "In Notepad++, open menu.txt, replace ..." was done with write_file. The file was right, the app was never opened.
  it('what the person wants done in an editor they name is done there', async () => {
    const w = (request: string, more: Partial<TurnFacts> = {}) => ask(request, 'write_file', { filePath: 'menu.txt', find: 'rice', replace: 'potato' }, more).then((d) => d.stop?.reason ?? null);
    for (const said of ['In Notepad++, open menu.txt, replace rice with potato and save the file.', 'Open menu.txt with Notepad and change rice to potato.', 'Ersetze in Notepad++ in menu.txt rice durch potato.', 'Öffne menu.txt im Editor und ersetze rice durch potato.']) expect(await w(said), said).toMatch(/NOT DONE[\s\S]*operate_open_app[\s\S]*open_file/);
    for (const said of ['In menu.txt, change rice to potato.', 'Write notes.txt about the Notepad++ shortcuts.', 'Change rice to potato in menu.txt, do not use Notepad++.', 'In Notepad++ things look odd. Change rice to potato in menu.txt.']) expect(await w(said), said).toBeNull();
    // The app was tried and would not open: then the file may be changed directly.
    expect(await w('In Notepad++, open menu.txt, replace rice with potato.', { calls: [{ tool: 'operate_open_app', status: 'failed', args: {}, result: {} }] })).toBeNull();
    expect(await w('In Notepad++, open menu.txt, replace rice with potato.', { has: () => false })).toBeNull();
  });
  it('a file type that is no Office file is written with the tool for it', async () => {
    expect((await ask('Save the table as costs.csv', 'create_office_document', { output: 'costs.csv', sheets: [{ rows: [['a', 'b'], [1, 2]] }] })).call).toEqual({ tool: 'write_file', args: { filePath: 'costs.csv', content: 'a,b\n1,2\n' } });
    expect((await ask('Save it as notes.md', 'create_office_document', { output: 'notes.md', blocks })).call.tool).toBe('write_file');
    expect((await ask('Write a letter', 'create_office_document', { output: 'letter', blocks })).call.args.output).toBe('letter.docx');
    // It never replaces a file that is there, as the Office tool would not.
    fs.writeFileSync(path.join(dir, 'old.csv'), 'mine');
    expect((await ask('Save as old.csv', 'create_office_document', { output: 'old.csv', sheets: [{ rows: [['a']] }] })).stop?.reason).toMatch(/already exists and was left unchanged/);
    // Two sheets do not fit into one CSV: the tool's own check says so.
    expect((await ask('Save as x.csv', 'create_office_document', { output: 'x.csv', sheets: [{ rows: [['a']] }, { rows: [['b']] }] })).call.tool).toBe('create_office_document');
  });
  it('a Word file becomes a PDF with its headings, lists and tables; one with a picture is not cut down in silence', async () => {
    const file = path.join(dir, 'trip.docx');
    await writeDocx(file, undefined, [...blocks, { type: 'table', rows: [['Item', 'EUR'], ['Tent & pegs', '80']] }] as never);
    expect(docxToMarkdown(file)).toBe('# Trip\n\n- Tent\n- Pad\n\n| Item | EUR |\n| --- | --- |\n| Tent & pegs | 80 |\n');
    const d = await ask('Export trip.docx as PDF', 'export_document_pdf', { source: file });
    expect(d.call.args).toMatchObject({ output: path.join(dir, 'trip.pdf') });
    expect(d.call.args.source).toBeUndefined();
    expect(d.notes.join()).toMatch(/not Word's own page layout/);
  });
  it('a question about a file is read; a change to it stays a change', async () => {
    const args = { app: 'excel', source: 'sales.xlsx', operations: [{ op: 'set_range' }] };
    expect((await ask('Which region sold best in sales.xlsx?', 'office_app_edit', args)).call).toEqual({ tool: 'read_file', args: { filePath: 'sales.xlsx' } });
    expect((await ask('Set A1 in sales.xlsx to 5', 'office_app_edit', args)).call.tool).toBe('office_app_edit');
  });
  it('the file to change, sent as the output, becomes the source; without an order to change it nothing is assumed', async () => {
    fs.writeFileSync(path.join(dir, 'costs.xlsx'), 'x');
    const args = { app: 'excel', output: 'costs.xlsx', overwrite: true, operations: [{ op: 'set_cell', cell: 'A1', value: 'x' }] };
    expect((await ask('Update costs.xlsx with a total row', 'office_app_edit', args)).call.args).toEqual({ app: 'excel', source: 'costs.xlsx', replace_source: true, operations: args.operations });
    expect((await ask('Make a table of my costs', 'office_app_edit', args)).call.args).toEqual(args);
  });
  it('a file saved in an app is reopened in that app', async () => {
    const file = path.join(dir, 'hello.txt');
    const calls: RecordedCall[] = [{ tool: 'operate_act', status: 'completed', args: { app: 'notepad', steps: [] }, result: { content: [{ type: 'text', text: `Saved on disk by the app: ${file}` }] } }];
    expect((await ask('Write hello.txt in Notepad and reopen it', 'open_local_file', { path: 'hello.txt' }, { calls })).call).toEqual({ tool: 'operate_act', args: { app: 'notepad', steps: [{ action: 'open_file', text: file }] } });
    expect((await ask('Write hello.txt in Notepad and reopen it', 'open_local_file', { path: 'hello.txt' }, { calls, has: () => false })).stop?.reason).toMatch(/reopen it there/);
  });
  it('File Explorer for work is opened so that it can be worked in', async () => {
    // 2026-12-23: opened without a folder it was refused, and the model sent the same call again until the turn was stopped.
    const zip = 'Open File Explorer and make a zip of the trip folder';
    expect((await ask(zip, 'operate_open_app', { app: 'explorer' })).call).toEqual({ tool: 'operate_open_app', args: { app: 'explorer', folder: dir } });
    expect((await ask(zip, 'operate_open_app', { app: 'File Explorer', path: 'trip' })).call).toEqual({ tool: 'operate_open_app', args: { app: 'File Explorer', folder: path.join(dir, 'trip') } });
    // The folder the person named, with the words after it left out; one that is not there is not guessed.
    fs.mkdirSync(path.join(dir, 'my trips'), { recursive: true });
    expect((await ask(`In File Explorer, pack the folder trip in ${path.join(dir, 'my trips')} into a ZIP file`, 'operate_open_app', { app: 'explorer' })).call.args).toEqual({ app: 'explorer', folder: path.join(dir, 'my trips') });
    expect((await ask('Show Q:\\Not\\there in File Explorer', 'operate_open_app', { app: 'explorer' })).call.args).toEqual({ app: 'explorer' });
    expect((await ask(zip, 'operate_open_app', { app: 'Notepad++' })).call.args).toEqual({ app: 'Notepad++' });
    expect((await ask('Use File Explorer: copy a.txt to the folder b', 'open_app', { name: 'explorer' })).call).toEqual({ tool: 'operate_open_app', args: { app: 'explorer', folder: dir } });
    expect((await ask('Use File Explorer: copy a.txt to the folder b', 'copy_file', { from: 'a.txt', to: 'b' })).stop?.kind).toBe('refuse');
  });
  it('what protects the person still refuses', async () => {
    const refused = async (...a: Parameters<typeof ask>) => (await ask(...a)).stop;
    expect(await refused('Do it', 'write_file', { filePath: 'a.txt', content: 'x' }, { missionStarted: true })).toMatchObject({ kind: 'refuse' });
    expect(await refused('What is this?', 'write_file', { filePath: 'a.txt', content: 'x' }, { onlyLookups: () => false })).toMatchObject({ kind: 'refuse' });
    expect(await refused('Do it', 'schedule_task', {}, { scheduledRun: () => true })).toMatchObject({ kind: 'refuse' });
    expect(await refused('Save my mail attachment', 'download_file', { url: 'https://mail.google.com/x', output: 'a' })).toMatchObject({ kind: 'refuse' });
  });
  it('the same call that failed is not run again; the third refusal ends the turn', () => {
    // 2026-12-23: a step sent before the app was open failed; the app was opened, and the same, now right step was refused twice.
    const apps = new CallMemory(); const step = { tool: 'operate_send', args: { app: 'notepad++', steps: [{ action: 'open_file', text: 'C:\\c.txt' }] } };
    apps.after(step, 'NOT DONE (operator_not_granted)', { failed: true, stopped: false }); expect(apps.before(step)?.event).toBe('repeated_failed_call_refused');
    apps.after({ tool: 'operate_read', args: { app: 'notepad++' } }, 'window', { failed: false, stopped: false }); expect(apps.before(step)).not.toBeNull();
    const other = { tool: 'read_file', args: { filePath: 'x' } }; apps.after(other, 'not there', { failed: true, stopped: false });
    apps.after({ tool: 'operate_open_app', args: { app: 'notepad++' } }, 'Opened', { failed: false, stopped: false }); expect(apps.before(step)).toBeNull(); expect(apps.before(other)).not.toBeNull();
    const tests = new CallMemory(); const check = { tool: 'run_checks', args: { command: 'node t.js' } };
    for (let i = 0; i < 3; i++) tests.after(check, 'line 4 is wrong', { failed: false, stopped: false });
    expect(tests.before(check)?.event).toBe('repeated_same_result_refused');
    tests.after({ tool: 'write_file', args: { filePath: 't.js' } }, 'written', { failed: false, stopped: false }); expect(tests.before(check)).toBeNull();
    const memory = new CallMemory(); const call = { tool: 'a', args: { b: 1 } };
    memory.after(call, 'broken', { failed: true, stopped: false });
    expect([memory.before(call), memory.before(call), memory.before(call)].map((r) => r?.terminate)).toEqual([false, false, true]);
    expect(memory.after({ tool: 'write_file', args: {} }, 'ok', { failed: false, stopped: false })).toBe(true);
    expect(memory.before(call)).toBeNull();
  });
});

describe('on the real turn', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const results = (turn: TurnRecord) => turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);

  it('a call that became another tool is run, recorded and reported as that tool', async () => {
    h = await createPiHarness({ files: { 'trip.txt': 'x' }, script: sequence([{ tool: { name: 'read_file', args: { file: 'trip.txt' } } }, { tool: { name: 'calculate', args: { expression: '2028 % 4' } } }, (call) => ({ text: `Remainder: ${afterToolResult(call)}` })]) });
    const turn = await h.run('Read trip.txt and tell me the remainder of 2028 divided by 4.');
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['read_file:succeeded', 'calculate:succeeded']);
    expect(results(turn).join('\n')).toContain('2028 % 4 = 0');
  }, 60_000);

  it('a change sent for a question about a workbook becomes a read: no card, the real figures, one record', async () => {
    const cap = fakeCapability([{ name: 'office_app_edit', risk: 'consequential' }]);
    Object.assign(cap, { definitions: () => [{ name: 'office_app_edit', description: 'Edit an Office file', parameters: { type: 'object', properties: { app: { type: 'string' }, source: { type: 'string' }, operations: { type: 'array', items: { type: 'object' } } } } }] });
    h = await createPiHarness({ capabilities: [cap], script: sequence([{ tool: { name: 'office_app_edit', args: { app: 'excel', source: 'sales.xlsx', operations: [{ op: 'set_range' }] } } }, { text: 'North sold best with 812.' }]) });
    await writeXlsx(path.join(h.workspace, 'sales.xlsx'), [{ name: 'S', rows: [['Region', 'Sold'], ['North', 812], ['South', 77]] }]);
    const turn = await h.run('Which region sold best in sales.xlsx?');
    expect(turn.approvals).toHaveLength(0);
    expect(cap.calls).toHaveLength(0);
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['read_file:succeeded']);
    expect(results(turn)[0]).toMatch(/North[\s\S]*812[\s\S]*\[Pandesh about this call: the user asked a question/);
    // One model call for the step and one for the answer: no round is spent on a refusal.
    expect(turn.modelCalls).toHaveLength(2);
  }, 60_000);

  it('a call in the wrong form is not run and is told the field and a right call, without the text it sent', async () => {
    h = await createPiHarness({ script: sequence([{ tool: { name: 'write_file', args: { content: 'secret words '.repeat(50) } } }, { text: 'I could not.' }]) });
    const turn = await h.run('Write a file with some words.');
    expect(results(turn)[0]).toMatch(/^Validation failed for tool "write_file"[\s\S]*filePath[\s\S]*Example: write_file \{/);
    expect(results(turn)[0]).not.toContain('secret words');
    expect(turn.events.some((e) => e.eventType === 'tool_form_refused')).toBe(true);
  }, 60_000);
});

it('architecture: no tool is run around the pipeline', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8').replace(/\r\n/g, '\n');
  const direct = engine.split('\n').map((l) => l.trim()).filter((l) => /\.execute\s*\(/.test(l) && !l.startsWith('//') && !l.startsWith('*'));
  // read_file reads a list of files with itself, inside its own admitted call.
  expect(direct).toEqual(['return self.execute(_id, one);']);
  // Core's own answers from a capability go the same way. (Free disk space is answered before the turn has any tools.)
  const afterTools = engine.slice(engine.indexOf('const agent = new Agent({'));
  expect(afterTools.split('\n').filter((l) => /\.dispatch\(/.test(l) && !l.includes('pipeline.dispatch('))).toEqual([]);
  const gate = engine.slice(engine.indexOf('beforeToolCall: async'), engine.indexOf('afterToolCall: async'));
  // The gate holds no rule about a tool: a new one belongs into toolPolicies.ts.
  expect(gate.match(/toolName === '/g) ?? []).toEqual(["toolName === '"]);
  expect((gate.match(/block: true/g) ?? []).length).toBeLessThanOrEqual(4);
  expect(engine.indexOf('pipeline.adopt()')).toBeLessThan(engine.indexOf('new Agent({'));
  expect(new Set(TOOL_POLICIES.map((p) => p.id)).size).toBe(TOOL_POLICIES.length);
});
