/**
 * A slipped parameter NAME (read_file called with `file` instead of `filePath`) no longer costs the turn, and a call that
 * is not repaired is told the tool's parameters in one line. Found in a real run: the model sent `file`, got an error,
 * sent the same call again, and the turn was stopped before the finished report was written.
 *
 * First the rule (pure), then the production path (piHarness: real executor and engine, scripted model).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { argumentsWereTheProblem, expectedParametersHint, repairAssistantToolCalls, repairParameterName } from '../runtime/toolCallRepair';
import { afterToolResult, createPiHarness, fakeCapability, sequence, OFFER_FAKE_TOOLS, type FakeCapability, type PiHarness, type TurnRecord } from './support/piHarness';

const str = { type: 'string' };
const READ = { type: 'object', properties: { filePath: str, startLine: { type: 'number' }, endLine: { type: 'number' }, files: { type: 'array', items: { type: 'object' } } } };
const WRITE = { type: 'object', properties: { filePath: str, content: str }, required: ['filePath', 'content'] };
const LIST = { type: 'object', properties: { dirPath: str, includeHidden: { type: 'boolean' } }, required: ['dirPath'] };
const RUN = { type: 'object', properties: { command: str, cwd: str }, required: ['command'] };
const SEARCH = { type: 'object', properties: { query: str, maxResults: { type: 'number' } }, required: ['query'] };
const GREP = { type: 'object', properties: { pattern: str, dirPath: str }, required: ['pattern'] };
const MOVE = { type: 'object', properties: { from: str, to: str }, required: ['from', 'to'] };
const COPY = { type: 'object', properties: { sourcePath: str, destinationPath: str }, required: ['sourcePath', 'destinationPath'] };
const EDIT = { type: 'object', properties: { filePath: str, oldText: str, newText: str }, required: ['filePath', 'oldText', 'newText'] };
const TWO_PATHS = { type: 'object', properties: { filePath: str, dirPath: str }, required: ['filePath', 'dirPath'] };

describe('a slipped parameter name', () => {
  it.each([
    ['read_file: file', READ, { file: 'a.txt' }, { filePath: 'a.txt' }],
    ['read_file: path, with a line range', READ, { path: 'a.txt', startLine: 1 }, { filePath: 'a.txt', startLine: 1 }],
    ['read_file: file_path', READ, { file_path: 'a.txt' }, { filePath: 'a.txt' }],
    ['read_file: filename', READ, { filename: 'a.txt' }, { filePath: 'a.txt' }],
    ['read_file: FilePath', READ, { FilePath: 'a.txt' }, { filePath: 'a.txt' }],
    ['write_file: path', WRITE, { path: 'a.txt', content: 'x' }, { filePath: 'a.txt', content: 'x' }],
    ['write_file: text', WRITE, { filePath: 'a.txt', text: 'x' }, { filePath: 'a.txt', content: 'x' }],
    ['write_file: body', WRITE, { filePath: 'a.txt', body: 'x' }, { filePath: 'a.txt', content: 'x' }],
    ['list_directory: path', LIST, { path: 'docs' }, { dirPath: 'docs' }],
    ['list_directory: directory', LIST, { directory: 'docs', includeHidden: true }, { dirPath: 'docs', includeHidden: true }],
    ['list_directory: folder', LIST, { folder: 'docs' }, { dirPath: 'docs' }],
    ['run_command: cmd', RUN, { cmd: 'npm test' }, { command: 'npm test' }],
    ['search: q', SEARCH, { q: 'weather' }, { query: 'weather' }],
    ['search: search', SEARCH, { search: 'weather' }, { query: 'weather' }],
    ['edit: old_text is oldText (the same name)', EDIT, { filePath: 'a', old_text: 'x', newText: 'y' }, { filePath: 'a', oldText: 'x', newText: 'y' }],
  ])('%s', (_label, schema, sent, want) => {
    const out = repairParameterName(schema, sent);
    expect(out).toEqual({ args: want, renamed: true });
    expect(Object.keys(out.args as object)).toEqual(Object.keys(want));
  });

  it.each([
    ['both keys are there', WRITE, { filePath: 'a.txt', path: 'b.txt', content: 'x' }],
    ['both keys are there (no required list)', READ, { filePath: 'a.txt', file: 'b.txt' }],
    ['two unknown keys', WRITE, { path: 'a.txt', text: 'x' }],
    ['from/to are never guessed', MOVE, { source: 'a', to: 'b' }],
    ['from/to are never guessed (path)', MOVE, { path: 'a', to: 'b' }],
    ['source/destination are never guessed', COPY, { path: 'a', destinationPath: 'b' }],
    ['source/destination are never guessed (file)', COPY, { sourcePath: 'a', file: 'b' }],
    ['old/new are never guessed', EDIT, { filePath: 'a', text: 'x', newText: 'y' }],
    ['old/new are never guessed (content)', EDIT, { filePath: 'a', oldText: 'x', content: 'y' }],
    ['two parameters it could be', TWO_PATHS, { path: 'a' }],
    ['the value has another type', WRITE, { path: 42, content: 'x' }],
    ['the value has another type (list)', READ, { file: ['a.txt'] }],
    ['a name that only looks alike', WRITE, { filePat: 'a.txt', content: 'x' }],
    ['an unknown key next to nothing missing', RUN, { command: 'ls', dir: 'src' }],
    ['an optional parameter is never the target', RUN, { command: 'ls', directory: 'src' }],
    ['an optional parameter is never the target (no required list)', READ, { filePath: 'a.txt', start_line: 3 }],
    ['a list of files is given instead', READ, { files: [{ filePath: 'a' }], file: 'b' }],
    ['the meaning is another one', LIST, { query: 'docs' }],
    ['a search phrase is not a pattern', GREP, { query: 'TODO' }],
    ['a search phrase is not a pattern (q)', GREP, { q: '*.md' }],
    ['a pattern is not a search phrase', SEARCH, { pattern: '*.md' }],
    ['the meaning is another one (content for a path)', WRITE, { content: 'x', text: 'a.txt' }],
    ['nothing is unknown', WRITE, { content: 'x' }],
    ['a tool without parameters', { type: 'object', properties: {} }, { file: 'a' }],
    ['a union schema', { anyOf: [WRITE, LIST] }, { path: 'a' }],
  ])('is left alone when %s', (_label, schema, sent) => {
    const out = repairParameterName(schema, sent);
    expect(out.renamed).toBe(false);
    expect(out.args).toBe(sent);
  });

  it('a folder is never taken for a file: folder words become `path` only where the tool or the parameter says folder', () => {
    const fileTool = { type: 'object', properties: { path: { type: 'string', description: 'The document to read.' }, pages: str }, required: ['path'] };
    const bare = { type: 'object', properties: { path: str, content: str }, required: ['path', 'content'] };
    const folderByDescription = { type: 'object', properties: { path: { type: 'string', description: 'Directory to list' } }, required: ['path'] };
    for (const key of ['dir', 'directory', 'folder', 'dirPath', 'folder_path']) {
      for (const [tool, schema] of [['document_read', fileTool], ['document_ocr', fileTool], ['read_file_outside_workspace', bare], ['media_inspect', fileTool], ['open_local_file', bare], ['inspect_page', fileTool], ['propose_file_change', bare]] as const) {
        const sent = { [key]: 'docs', content: 'x' };
        expect(repairParameterName(schema, sent, tool).renamed, `${tool} ${key}`).toBe(false);
      }
      // Where the tool name or the parameter's own description says folder, the folder word is the path.
      expect(repairParameterName(folderByDescription, { [key]: 'docs' }, 'show_tree')).toEqual({ args: { path: 'docs' }, renamed: true });
      expect(repairParameterName({ type: 'object', properties: { path: str }, required: ['path'] }, { [key]: 'docs' }, 'list_directory')).toEqual({ args: { path: 'docs' }, renamed: true });
      expect(repairParameterName({ type: 'object', properties: { path: str }, required: ['path'] }, { [key]: 'docs' }, 'scan_folder_sizes')).toEqual({ args: { path: 'docs' }, renamed: true });
    }
    // A file word still reaches `path` in a file tool, but not in a tool that is about folders only.
    expect(repairParameterName(fileTool, { file: 'a.pdf' }, 'document_read')).toEqual({ args: { path: 'a.pdf' }, renamed: true });
    expect(repairParameterName(bare, { file: 'a.txt', content: 'x' }, 'propose_file_change').renamed).toBe(true);
    expect(repairParameterName(folderByDescription, { file: 'a.txt' }, 'show_tree').renamed).toBe(false);
    // dirPath and filePath say what they are: unchanged rules.
    expect(repairParameterName(LIST, { folder: 'docs' }, 'list_directory').renamed).toBe(true);
    expect(repairParameterName(WRITE, { folder: 'docs', content: 'x' }, 'write_file').renamed).toBe(false);
  });

  it('is recorded as a kind, without the name the model wrote or any value', () => {
    const m = { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'Read_File', arguments: { file: 'secret-report.txt' } }] };
    const record = repairAssistantToolCalls(m, [{ name: 'read_file', parameters: READ }], ['read_file']);
    expect(m.content[0]).toMatchObject({ name: 'read_file', arguments: { filePath: 'secret-report.txt' } });
    expect(record).toEqual({ calls: 1, repairedCalls: 1, tools: ['read_file'], nameRepairs: { case_or_separator: 1 }, argumentRepairs: { parameter_renamed: 1 } });
    // Not for a tool that is not offered in this turn.
    const hidden = { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'read_file', arguments: { file: 'a.txt' } }] };
    expect(repairAssistantToolCalls(hidden, [{ name: 'read_file', parameters: READ }], [])).toBeNull();
    expect(hidden.content[0].arguments).toEqual({ file: 'a.txt' });
  });
});

describe('when the parameters line is given', () => {
  it.each([
    'Validation failed for tool "fake_move":\n  - from: must have required properties from',
    'Error: filePath is required',
    'Error: missing required argument "query"',
    'The parameter is missing.',
    'A recipient must be provided.',
  ])('after an argument error: %s', (text) => { expect(argumentsWereTheProblem(text)).toBe(true); });
  it.each([
    'NOT DONE (Plan Only mode): write_file would change something, so it was not run and nothing was changed.',
    'NOT DONE: you declined this action. Approval is required for fake_save.',
    'The user rejected the request. Approval is required.',
    'NOT DONE (agent scope): the operations agent has no internet access in this task.',
    'Error: Path "C:/x" is outside the authorized workspace. Modification denied.',
    'Not run: the task was stopped.',
    'Refused: "token.json" holds credentials.',
    'NOT DONE (refused by Pandesh Core): a confirmation is required before this runs.',
    'Permission is required to read this folder.',
    'Error: File not found: C:/x/a.txt',
    'The command exited with code 1',
    '',
  ])('never after a refusal or another failure: %s', (text) => { expect(argumentsWereTheProblem(text)).toBe(false); });
});

describe('the line a failed call gets', () => {
  it('names the parameters, the required ones first, and what was sent: names only', () => {
    expect(expectedParametersHint(MOVE, { source: 'C:/private/a.txt', to: 'b' }, true)).toBe('Expected parameters: from (required), to (required). Not a parameter of this tool: source.');
    expect(expectedParametersHint(RUN, { cwd: 'src' }, true)).toBe('Expected parameters: command (required), cwd. You sent: cwd.');
    expect(expectedParametersHint(RUN, {}, true)).toBe('Expected parameters: command (required), cwd. You sent no parameters.');
    expect(expectedParametersHint(READ, { document: 'a.txt' }, false)).toBe('Expected parameters: filePath, startLine, endLine, files. Not a parameter of this tool: document.');
  });
  it('says nothing when the call failed for another reason, or the tool has no parameters', () => {
    expect(expectedParametersHint(READ, { filePath: 'missing.txt' }, false)).toBeNull();
    expect(expectedParametersHint({ type: 'object', properties: {} }, { x: 1 }, true)).toBeNull();
    expect(expectedParametersHint(undefined, { x: 1 }, true)).toBeNull();
  });
  it('stays short for a tool with many parameters', () => {
    const many = { type: 'object', properties: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${i}`, str])), required: ['p20'] };
    const line = expectedParametersHint(many, { nope: 1 }, true)!;
    expect(line).toMatch(/^Expected parameters: p20 \(required\), p0, /);
    expect(line).toContain('and 15 more');
    expect(line.length).toBeLessThan(200);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Production path
// ---------------------------------------------------------------------------------------------------------------------

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const repairs = (turn: TurnRecord) => turn.events.filter((e) => e.eventType === 'tool_call_repaired').map((e) => e.metadata);
const toolResults = (turn: TurnRecord): string[] => turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);

/** A governed tool with a required file parameter and a from/to pair: every call asks the person first. */
function fileCapability(): FakeCapability {
  const cap = fakeCapability([{ name: 'fake_save', risk: 'consequential' }, { name: 'fake_move', risk: 'consequential' }]);
  return Object.assign(cap, {
    definitions: () => [
      { name: 'fake_save', description: 'Fake tool fake_save', parameters: { type: 'object', properties: { filePath: { type: 'string' }, content: { type: 'string' } }, required: ['filePath', 'content'] } },
      { name: 'fake_move', description: 'Fake tool fake_move', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
    ],
  });
}

describe('on the production path', () => {
  it('the run that went wrong: read_file with `file` reads the file, and the report gets written', async () => {
    h = await createPiHarness({
      files: { 'figures.txt': 'January 12\nFebruary 15\n' },
      script: sequence([
        { tool: { name: 'read_file', args: { file: 'figures.txt' } } },
        (call) => { expect(afterToolResult(call)).toContain('February 15'); return { tool: { name: 'write_file', args: { path: 'report.md', content: 'Total: 27' } } }; },
        { text: 'The report is saved as report.md.' },
      ]),
    });
    const turn = await h.run('Read figures.txt in the project folder and write the total into report.md');
    expect(turn.toolRows.filter((r) => r.status === 'succeeded').map((r) => r.toolName)).toEqual(['read_file', 'write_file']);
    expect(turn.toolRows[0].argsSummary).toContain('filePath');
    expect(h.workspaceFiles()).toEqual(['figures.txt', 'report.md']);
    expect(repairs(turn)).toEqual([
      expect.objectContaining({ tools: ['read_file'], argumentRepairs: { parameter_renamed: 1 } }),
      expect.objectContaining({ tools: ['write_file'], argumentRepairs: { parameter_renamed: 1 } }),
    ]);
    expect(JSON.stringify(repairs(turn))).not.toMatch(/figures|report|Total/);
    expect(turn.events.some((e) => /guard|unfinished|loop_stopped/.test(e.eventType))).toBe(false);
    // The model's own history shows the call as it should have been written.
    expect(JSON.stringify(turn.modelCalls[1].messages)).toContain('"filePath":"figures.txt"');
  }, 60_000);

  it('the card shows the final arguments, and a "no" stops it: the same as the call written correctly', async () => {
    const outcomes: unknown[] = [];
    for (const args of [{ filePath: 'notes.txt', content: 'hello' }, { file: 'notes.txt', content: 'hello' }]) {
      const cap = fileCapability();
      h = await createPiHarness({ capabilities: [cap], answer: 'reject', script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_save', args } }, (call) => ({ text: `Result: ${afterToolResult(call)}` })]) });
      const turn = await h.run('Save the note hello as notes.txt');
      const cards = turn.approvals.map((a) => JSON.parse(String(h!.db.get<{ summary: string }>('SELECT summary FROM approvals WHERE id = ?', [a.id])!.summary)) as { toolName: string; arguments: unknown });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ toolName: 'fake_save', arguments: { filePath: 'notes.txt', content: 'hello' } });
      expect(cap.calls).toHaveLength(0);
      outcomes.push({ approvals: turn.approvals.map((a) => `${a.toolName}:${a.resolution}`), card: cards[0].arguments, journal: turn.toolRows.filter((r) => r.toolName === 'fake_save').map((r) => `${r.status}:${r.argsSummary}`) });
      await h.close(); h = undefined;
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
  }, 120_000);

  it('from/to is never guessed: the call fails, and the model is told the parameters in one line', async () => {
    const cap = fileCapability();
    h = await createPiHarness({ capabilities: [cap], script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_move', args: { path: 'a.txt', to: 'b.txt' } } }, { text: 'That did not work.' }]) });
    const turn = await h.run('Move a.txt to b.txt');
    expect(cap.calls).toHaveLength(0);
    expect(turn.approvals).toHaveLength(0);
    expect(repairs(turn)).toHaveLength(0);
    const result = toolResults(turn).find((r) => r.startsWith('Validation failed'))!;
    expect(result).toMatch(/^Validation failed for tool "fake_move"/);
    expect(result).toMatch(/\nExpected parameters: from \(required\), to \(required\)\. Not a parameter of this tool: path\.$/);
  }, 60_000);

  it('a key the tool does not have, on a call that then fails in the tool, gets the same line', async () => {
    h = await createPiHarness({ files: { 'a.txt': 'x' }, script: sequence([{ tool: { name: 'read_file', args: { document: 'a.txt' } } }, { text: 'I could not read it.' }]) });
    const turn = await h.run('Read a.txt in the project folder');
    const [result] = toolResults(turn);
    expect(result).toMatch(/^Error: filePath is required\n[\s\S]*"document" was not used: it is no field here; the fields here are filePath, startLine, endLine, files/);
    expect(repairs(turn)).toHaveLength(0);
  }, 60_000);

  it('a card the person rejected gets no parameters line, even when the call carried a key the tool does not have', async () => {
    const cap = fileCapability();
    h = await createPiHarness({ capabilities: [cap], answer: 'reject', script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_save', args: { filePath: 'notes.txt', content: 'hello', comment: 'as asked' } } }, { text: 'You declined it.' }]) });
    const turn = await h.run('Save the note hello as notes.txt');
    expect(turn.approvals.map((a) => `${a.toolName}:${a.resolution}`)).toEqual(['fake_save:rejected']);
    expect(cap.calls).toHaveLength(0);
    const results = toolResults(turn);
    expect(results.length).toBeGreaterThanOrEqual(2);
    for (const r of results) expect(r).not.toContain('Expected parameters');
    for (const r of results) expect(r).not.toContain('Not a parameter');
  }, 60_000);

  it('Plan Only gets no parameters line either', async () => {
    h = await createPiHarness({ script: sequence([{ tool: { name: 'write_file', args: { filePath: 'notes.txt', content: 'hello', comment: 'as asked' } } }, { text: 'Not in Plan Only.' }]) });
    const { createConversation } = await import('../domain/conversations');
    const { setConversationPermissionMode } = await import('../domain/permissionModes');
    const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' });
    setConversationPermissionMode(h.db, conv.id, 'plan', 'user', true);
    const turn = await h.run('Create the file notes.txt with the text hello in the project folder', { conversationId: conv.id });
    expect(toolResults(turn)[0]).toMatch(/Plan Only/);
    expect(toolResults(turn)[0]).not.toContain('Expected parameters');
    expect(h.workspaceFiles()).toEqual([]);
  }, 60_000);

  // It used to be written as a new text over the old one: "append" was dropped without a word.
  it('"mode: append" on write_file is not dropped: nothing is written, and the model is told', async () => {
    h = await createPiHarness({ files: { 'notes.txt': 'old' }, script: sequence([{ tool: { name: 'write_file', args: { filePath: 'notes.txt', content: 'hello', mode: 'append' } } }, { text: 'I will read it first.' }]) });
    const turn = await h.run('Add hello to notes.txt in the project folder');
    expect(toolResults(turn)[0]).toMatch(/^NOT DONE: "mode": this tool has no such field here/);
    expect(turn.approvals).toHaveLength(0);
    expect(fs.readFileSync(path.join(h.workspace, 'notes.txt'), 'utf8')).toBe('old');
  }, 60_000);

  it('a call that fails for another reason is left as it was', async () => {
    h = await createPiHarness({ script: sequence([{ tool: { name: 'read_file', args: { filePath: 'not-there.txt' } } }, { text: 'It is not there.' }]) });
    const turn = await h.run('Read not-there.txt in the project folder');
    expect(toolResults(turn)[0]).toMatch(/File not found/);
    expect(toolResults(turn)[0]).not.toContain('Expected parameters');
  }, 60_000);
});
