import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { PlainTextContent, argumentsFrom, joined, markdownBlocks, plainQuestion, slidesAsked, withoutUnreadable } from '../runtime/plainTextContent';
import { afterToolResult, createPiHarness, type PiHarness, type TurnRecord } from './support/piHarness';

const host = (requestText: string) => ({ requestText, workspace: null });
const DECK = ['FILE: parents-evening.pptx', '', '## Class trip to the "Alte Mühle"', '- 4b, May 2027', '', '## Where we stay', '- **House** "Alte Mühle", 32 beds', '- Host says: "bring slippers"', '', '## What it costs', '| Item | EUR |', '| --- | --- |', '| Bus | 18 |', '', '## What to pack', '1. Rain coat', '2. Lunch', '', '## Questions', 'Call the school office.'].join('\n');

describe('plain text as the arguments of a call', () => {
  it('slides: one for each heading, with everything below it', () => {
    const made = argumentsFrom('create_office_document', DECK, host('Make a presentation, five slides.'))!;
    expect(made.remarks).toEqual([]);
    expect(made.args).toEqual({ output: 'parents-evening.pptx', slides: [
      { title: 'Class trip to the "Alte Mühle"', bullets: ['4b, May 2027'] }, { title: 'Where we stay', bullets: ['House "Alte Mühle", 32 beds', 'Host says: "bring slippers"'] },
      { title: 'What it costs', bullets: ['Item | EUR', 'Bus | 18'] }, { title: 'What to pack', bullets: ['Rain coat', 'Lunch'] }, { title: 'Questions', bullets: ['Call the school office.'] }] });
  });
  it('a title above the slides that were asked for is no slide more; another number is told', () => {
    const text = '# Trip\n## A\n- x\n## B\n- y';
    expect(argumentsFrom('create_office_document', `FILE: a.pptx\n${text}`, host('two slides'))!.args.slides).toEqual([{ title: 'A', bullets: ['Trip', 'x'] }, { title: 'B', bullets: ['y'] }]);
    expect(argumentsFrom('create_office_document', `FILE: a.pptx\n${text}`, host('three slides'))!.args.slides).toHaveLength(3);
    expect(argumentsFrom('create_office_document', `FILE: a.pptx\n${text}`, host('seven slides'))!.remarks).toEqual(['the presentation has 3 slides, and the user asked for 7']);
  });
  it('a workbook: numbers are numbers, codes and formulas stay as written', () => {
    expect(argumentsFrom('create_office_document', '**FILE:** `budget.xlsx`\n# Budget\n## Costs\n| Item | EUR | Code |\n|---|---:|---|\n| Tent \\| big | 80.5 | 007 |\n| Sum | =SUM(B2:B2) | |', host('a budget'))!.args)
      .toEqual({ output: 'budget.xlsx', sheets: [{ name: 'Costs', rows: [['Item', 'EUR', 'Code'], ['Tent | big', 80.5, '007'], ['Sum', '=SUM(B2:B2)', '']] }].flatMap((s) => [{ name: 'Budget', rows: [['Budget']] }, s]).slice(1) });
  });
  it('a document: headings, lists, tables and paragraphs', () => {
    expect(markdownBlocks('# T\n\nOne line\ngoes on.\n\n- a\n- b\n\n1. x\n\n| h |\n|---|\n| c |\n---\nEnd "quoted".')).toEqual([
      { type: 'heading', level: 1, text: 'T' }, { type: 'paragraph', text: 'One line goes on.' }, { type: 'bullets', items: ['a', 'b'] }, { type: 'numbered', items: ['x'] }, { type: 'table', rows: [['h'], ['c']] }, { type: 'paragraph', text: 'End "quoted".' }]);
  });
  it('a file: its text as it is, without a fence around the whole', () => {
    expect(argumentsFrom('write_file', 'FILE: src/a.py\n```python\nprint("x")\n\n# end\n```', host(''))!.args).toEqual({ filePath: 'src/a.py', content: 'print("x")\n\n# end\n' });
    expect(argumentsFrom('write_file', 'FILE: notes.md\n# A\n```js\n1\n```\nafter', host(''))!.args).toEqual({ filePath: 'notes.md', content: '# A\n```js\n1\n```\nafter' });
    expect(argumentsFrom('create_note', 'TITLE: Trip\nBring "slippers".', host(''))!.args).toEqual({ title: 'Trip', body: 'Bring "slippers".' });
  });
  it('no content is no call', () => { for (const t of ['', 'FILE: a.pptx', 'FILE: a.pptx\n{"slides": []}']) expect(argumentsFrom('create_office_document', t, host('slides'))).toBeNull(); });
  it('the question names the number, the form and the file', () => {
    expect([slidesAsked('five slides'), slidesAsked('eine Präsentation mit fünf Folien'), slidesAsked('a 7-slide deck'), slidesAsked('5 slides or 6 slides'), slidesAsked('slides')]).toEqual([5, 5, 7, null, null]);
    expect(plainQuestion('create_office_document', host('Make a presentation from class-trip.txt, five slides, as evening.pptx'))).toMatch(/FILE: " and evening\.pptx\.\nThen exactly 5 slides/);
  });
  it('two pieces are put together once, and lost calls are taken out', () => {
    expect(joined('We meet at the old mi', 'the old mill.')).toBe('We meet at the old mill.');
    expect(joined('We meet at the old mill', 'at the old mill at nine.')).toBe('We meet at the old mill at nine.');
    const lost = [{ role: 'assistant', content: [{ type: 'toolCall', id: 'u1', name: 'x', arguments: {} }] }, { role: 'toolResult', toolCallId: 'u1', content: [{ type: 'text', text: 'Validation failed for tool "x":\n  - arguments: they could not be read as JSON (y)' }] }];
    expect(withoutUnreadable([{ role: 'user', content: 'q' }, ...lost])).toEqual([{ role: 'user', content: 'q' }]);
  });
});

describe('a call that came through without its text', () => {
  const call = (args: Record<string, unknown>) => ({ role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'create_office_document', arguments: args }] });
  const answer = async () => ({ text: 'FILE: costs.xlsx\n## Costs\n| Item | Price |\n|---|---|\n| Flat | 118 |\n| Train | 64.5 |', cutOff: false, message: { role: 'assistant' } });
  it('counts like one that could not be read: the second time the text is asked for', async () => {
    const p = new PlainTextContent(host('Make an Excel file with the costs.'));
    expect(await p.mend(call({ output: 'costs.xlsx', title: 'Costs' }), [], [], answer)).toBe(false);
    const second = call({}); expect(await p.mend(second, ['create_office_document'], [], answer)).toBe(true);
    expect(second.content[0].arguments).toMatchObject({ sheets: [{ rows: [['Item', 'Price'], ['Flat', 118], ['Train', 64.5]] }] });
  });
  it('a call with its text is none, and starts the count again', async () => {
    const p = new PlainTextContent(host('Make an Excel file with the costs.'));
    await p.mend(call({ output: 'costs.xlsx' }), [], [], answer);
    await p.mend(call({ output: 'costs.xlsx', sheets: [] }), [], [], answer);
    expect(await p.mend(call({}), ['create_office_document'], [], answer)).toBe(false);
  });
});

describe('on the real turn, with the error Ollama really gave', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const broken = (tool: string) => ({ raw: {}, error: `invalid arguments in call to tool "${tool}": invalid character ',' after object key; repair failed to produce valid JSON arguments` });
  const told = (t: TurnRecord) => t.modelCalls.map((c) => afterToolResult(c)).filter((x): x is string => x !== null);
  let windows: Array<number | undefined> = [];
  /** Every call with tools breaks; without tools the text comes, in the given pieces. */
  const start = async (tool: string, pieces: Array<{ text: string; cutOff?: boolean }>, answer: 'approve' | 'reject' = 'approve') => {
    let n = 0; const plain: number[] = []; windows = [];
    h = await createPiHarness({ answer, files: { 'class-trip.txt': 'Alte Mühle, 32 beds, bus 18 EUR' }, capabilities: [createDocumentToolsAdapter({ browserBin: null })],
      script: (call) => { windows.push(call.numCtx); const r = afterToolResult(call); if (!call.tools.length) { plain.push(call.messages.length); return pieces[n++] ?? { text: 'nothing' }; } return r && !/could not be read as JSON/.test(r) ? { text: 'It is ready.' } : broken(tool) as never; } });
    return plain;
  };

  it('five slides end as a file of five slides, over the ordinary card', async () => {
    const plain = await start('create_office_document', [{ text: DECK }]);
    const turn = await h!.run('Make a presentation for the parents evening from class-trip.txt, five slides.');
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(h!.workspace, 'parents-evening.pptx')));
    expect(Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))).toHaveLength(5);
    expect(await zip.file('ppt/slides/slide2.xml')!.async('string')).toContain('bring slippers');
    expect(plain).toHaveLength(1);
    // Another window would make Ollama load the model anew.
    expect(new Set(windows).size).toBe(1);
    expect(turn.approvals.map((a) => a.toolName)).toEqual(['create_office_document']);
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['create_office_document:succeeded']);
    expect(turn.reply).toBe('It is ready.');
    // One refusal, then the file.
    expect(told(turn).filter((t) => /could not be read as JSON/.test(t))).toHaveLength(1);
  }, 60_000);
  it('a no on the card makes nothing', async () => {
    await start('create_office_document', [{ text: DECK }], 'reject');
    const turn = await h!.run('Make a presentation for the parents evening from class-trip.txt, five slides.');
    expect(fs.existsSync(path.join(h!.workspace, 'parents-evening.pptx'))).toBe(false);
    expect(turn.approvals).toHaveLength(1);
  }, 60_000);
  it('an answer that was cut off goes on once; one that is still cut makes no half file', async () => {
    const at = DECK.indexOf('What to pack') + 6;
    const plain = await start('create_office_document', [{ text: DECK.slice(0, at), cutOff: true }, { text: DECK.slice(at) }]);
    await h!.run('Make a presentation from class-trip.txt, five slides.');
    expect(plain).toHaveLength(2); expect(plain[1]).toBe(plain[0] + 2);
    expect(fs.existsSync(path.join(h!.workspace, 'parents-evening.pptx'))).toBe(true);
    await h!.close();
    await start('create_office_document', Array.from({ length: 6 }, () => ({ text: DECK.slice(0, at), cutOff: true })));
    await h!.run('Make a presentation from class-trip.txt, five slides.');
    expect(fs.existsSync(path.join(h!.workspace, 'parents-evening.pptx'))).toBe(false);
  }, 90_000);
  it('a text file, and never a tool that is not for a long text', async () => {
    await start('write_file', [{ text: 'FILE: letter.txt\nDear parents,\n"Alte Mühle" it is.\n' }]);
    await h!.run('Write letter.txt to the parents.');
    expect(fs.readFileSync(path.join(h!.workspace, 'letter.txt'), 'utf8')).toBe('Dear parents,\n"Alte Mühle" it is.\n');
    await h!.close();
    const plain = await start('move_file', [{ text: 'FILE: a.txt\nx' }]);
    const turn = await h!.run('Move class-trip.txt into old.');
    expect(plain).toHaveLength(0); expect(turn.toolRows).toHaveLength(0);
  }, 90_000);
});
