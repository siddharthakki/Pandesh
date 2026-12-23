import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { normalizeArguments, remarksOf } from '../runtime/toolCallRepair';
import { resultText, ToolPipeline, type PipelineTool } from '../runtime/toolPipeline';
import { afterToolResult, createPiHarness, sequence, type PiHarness } from './support/piHarness';

const office = createDocumentToolsAdapter({}).definitions().find((d) => d.name === 'create_office_document')!;
const officeArgs = (args: unknown) => normalizeArguments({ name: office.name, parameters: office.parameters }, args).args;
const list = (item: unknown) => ({ name: 'send_list', parameters: { type: 'object', properties: { items: { type: 'array', items: item } }, required: ['items'] } });
const ROWS = [['Item', 'EUR'], ['Tent', 80]];

describe('an entry that misses one field and has one unknown field of that form', () => {
  it('the recorded case: "data" in a sheet is its rows, and the model is told', () => {
    const fixed = normalizeArguments({ name: office.name, parameters: office.parameters }, { output: 'a.xlsx', sheets: [{ type: 'sheet', data: ROWS }] });
    expect(fixed.args).toEqual({ output: 'a.xlsx', sheets: [{ type: 'sheet', rows: ROWS }] });
    expect(fixed.kinds).toContain('field_renamed');
    expect(remarksOf(fixed.args)).toEqual(['"data" in sheets was taken as "rows", which is the name of that field']);
  });
  it('slides and blocks by the form of what is in them', () => {
    expect(officeArgs({ slides: [{ title: 'A', lines: ['x', 'y'] }, { title: 'Only a title' }] })).toEqual({ slides: [{ title: 'A', bullets: ['x', 'y'] }, { title: 'Only a title' }] });
    expect(officeArgs({ blocks: [{ type: 'table', cells: ROWS }, { type: 'bullets', entries: ['x'] }, { type: 'paragraph', string: 'Hello' }] })).toEqual({ blocks: [{ type: 'table', rows: ROWS }, { type: 'bullets', items: ['x'] }, { type: 'paragraph', text: 'Hello' }] });
  });
  it('any tool whose schema says what an entry needs', () => {
    const tool = list({ type: 'object', properties: { title: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['title', 'tags'] });
    expect(normalizeArguments(tool, { items: [{ title: 'a', labels: ['x'] }] }).args).toEqual({ items: [{ title: 'a', tags: ['x'] }] });
  });
  it.each([
    ['two unknown fields of that form', { sheets: [{ data: ROWS, values: ROWS }] }],
    ['the right field is there too', { sheets: [{ rows: ROWS, data: ROWS }] }],
    ['a value of another form', { sheets: [{ data: 'Item, EUR' }] }],
  ])('stays as it is: %s', (_why, args) => { expect(officeArgs(args)).toEqual(args); });
  it('a path, a name or an amount is never guessed from an unknown field', () => {
    const tool = list({ type: 'object', properties: { to: { type: 'string' }, amount: { type: 'number' } }, required: ['to'] });
    for (const item of [{ person: 'x@example.org' }, { note: 'C:\\a.txt' }]) expect(normalizeArguments(tool, { items: [item] }).args).toEqual({ items: [item] });
  });
});

describe('forms from OpenCode\'s repair', () => {
  const shape = { type: 'object', properties: { entry: { $ref: '#/$defs/entry' }, limit: { type: ['array', 'null'], items: { type: 'string' } }, one: { anyOf: [{ type: 'array', items: { type: 'number' } }, { type: 'null' }] }, counts: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }, size: { type: 'number' }, note: { type: 'string' }, meta: { type: 'object' } }, required: [],
    $defs: { entry: { type: 'object', properties: { count: { type: 'integer' }, on: { type: 'boolean' }, tags: { type: 'array', items: { type: 'string' } } } } } };
  const fix = (args: unknown) => normalizeArguments({ name: 'x', parameters: shape }, args).args;
  it('a local $ref', () => expect(fix({ entry: '{"count": "2", "on": "true", "tags": "[\\"a\\"]"}' })).toEqual({ entry: { count: 2, on: true, tags: ['a'] } }));
  it('one type or null', () => { expect(fix({ limit: '["a"]', one: 3 })).toEqual({ limit: ['a'], one: [3] }); expect(fix({ limit: null, one: null })).toEqual({ limit: null, one: null }); });
  it('a dictionary with typed values', () => expect(fix({ counts: { first: '["a", "b"]' } })).toEqual({ counts: { first: ['a', 'b'] } }));
  it('{} for an optional field, and null below a $ref, mean that it is left out; an object field keeps its {}', () => expect(fix({ size: {}, meta: {}, entry: { count: null, on: true } })).toEqual({ meta: {}, entry: { on: true } }));
  it('a required field is not taken away', () => expect(normalizeArguments({ name: 'x', parameters: { ...shape, required: ['size'] } }, { size: {} }).args).toEqual({ size: {} }));
  it('a $ref that leads nowhere or to itself does no harm', () => {
    for (const $defs of [{}, { entry: { $ref: '#/$defs/entry' } }]) expect(normalizeArguments({ name: 'x', parameters: { ...shape, $defs } }, { entry: 'text' }).args).toEqual({ entry: 'text' });
  });
});

describe('a refusal', () => {
  const tool = { name: 'create_office_document', parameters: office.parameters, consequential: true, execute: async () => ({ content: [] }) } as unknown as PipelineTool;
  const p = () => new ToolPipeline(() => [tool], { halted: () => null, started: () => undefined, note: () => undefined });
  it('names the unknown field, the fields of that place and a right example', () => {
    const said = p().check({ tool: tool.name, args: { output: 'a.xlsx', sheets: [{ name: 'S', rows: ROWS, colour: 'red' }] } })!;
    expect(said).toMatch(/^NOT DONE: "sheets\[0\]\.colour": .*the fields here are name, rows, columnWidths\. Example: create_office_document \{"sheets":\[\{"name":"Costs","rows":/);
  });
  it('says something new the second time, and again the third time', () => {
    const pipe = p(); const call = { tool: tool.name, args: { output: 'a.xlsx', sheets: [{ name: 'S', rows: ROWS, colour: 'red' }] } };
    const [a, b, c] = [pipe.check(call)!, pipe.check(call)!, pipe.check(call)!];
    expect(b).toContain(a); expect(b).toMatch(/second time.*What you sent: output \(text\), sheets \(list of 1: name \(text\), rows \(list of 2, each a list\), colour \(text\)\)/);
    expect(c).toMatch(/time 3 for the same reason/); expect(new Set([a, b, c]).size).toBe(3);
  });
  it('has one beginning', () => {
    expect(resultText('NOT DONE: NOT DONE: NOT SAVED: no rows.', true)).toBe('NOT SAVED: no rows.');
    expect(resultText('NOT DONE: NOT WRITTEN: it is open.', true)).toBe('NOT WRITTEN: it is open.');
    expect(resultText('NOT DONE (Plan Only mode): x', true)).toBe('NOT DONE (Plan Only mode): x');
  });
});

describe('on the real turn', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  it('a refused step has one beginning, also when it is told a second time', async () => {
    const step = { tool: { name: 'office_app_edit', args: { app: 'excel', output: 'b.xlsx', operations: [{ op: 'colour_everything' }] } } };
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({})], script: sequence([step, step, { text: 'I could not.' }]) });
    const turn = await h.run('Make the workbook b.xlsx with a coloured cell.');
    const told = turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);
    expect(told.length).toBe(2);
    for (const t of told) { expect(t).toContain('NOT DONE'); expect(t).not.toMatch(/NOT DONE: NOT /); }
  }, 60_000);
  it('the workbook of the recorded call is made at the first try', async () => {
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({})], script: sequence([{ tool: { name: 'create_office_document', args: { output: 'budget.xlsx', sheets: [{ type: 'sheet', data: ROWS }] } } }, { text: 'budget.xlsx is ready.' }]) });
    const turn = await h.run('Create the workbook budget.xlsx with the columns Item and EUR and the row Tent, 80.');
    expect(fs.existsSync(path.join(h.workspace, 'budget.xlsx'))).toBe(true);
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['create_office_document:succeeded']);
    expect(turn.modelCalls.map((c) => afterToolResult(c)).join('\n')).toContain('"data" in sheets was taken as "rows"');
  }, 60_000);
});
