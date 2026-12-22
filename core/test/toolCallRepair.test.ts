/**
 * Small slips in a tool call (toolCallRepair.ts): what is put right, and what is deliberately left alone.
 */
import { describe, expect, it } from 'vitest';
import { closestToolNames, readJsonContainerText, repairAssistantToolCalls, repairToolArguments, repairToolName, unknownToolHint, withRepairedToolCalls } from '../runtime/toolCallRepair';

const OFFERED = ['read_file', 'write_file', 'delete_file', 'create_reminder', 'delete_reminder', 'web_research', 'request_tools', 'calculate'];

describe('a tool name with a small slip', () => {
  it.each([
    ['Read_File', 'read_file', 'case_or_separator'],
    ['read-file', 'read_file', 'case_or_separator'],
    ['read file', 'read_file', 'case_or_separator'],
    ['read.file', 'read_file', 'case_or_separator'],
    ['readFile', 'read_file', 'case_or_separator'],
    ['  web_research ', 'web_research', 'case_or_separator'],
    ['functions.read_file', 'read_file', 'prefix_removed'],
    ['tools.Write-File', 'write_file', 'prefix_removed'],
    ['default_api:calculate', 'calculate', 'prefix_removed'],
    ['calculate_tool', 'calculate', 'suffix_removed'],
    ['functions.web_research_tool', 'web_research', 'suffix_removed'],
  ])('%s is %s', (written, name, kind) => {
    expect(repairToolName(written, OFFERED)).toEqual({ name, kind });
  });

  it('an exact name is not a repair', () => {
    expect(repairToolName('read_file', OFFERED)).toBeNull();
  });

  it('never guesses by likeness: one action is not turned into another', () => {
    for (const written of ['read_fil', 'reed_file', 'remove_file', 'create_file', 'delete_reminders', 'update_reminder', 'read', 'file', 'writefiles', 'research', '']) {
      expect(repairToolName(written, OFFERED), written).toBeNull();
    }
    // Not offered: delete_x is never taken for create_x, whatever the spelling.
    expect(repairToolName('Delete_Note', ['create_note', 'read_note'])).toBeNull();
    expect(repairToolName('write', ['read', 'writer'])).toBeNull();
  });

  it('a name that fits two offered tools fits none', () => {
    expect(repairToolName('ReadFile', ['read_file', 'readfile'])).toBeNull();
    expect(repairToolName('send_tool', ['send', 'send_tool_'])).toBeNull();
    expect(repairToolName('send_tool', ['send', 'sender'])).toEqual({ name: 'send', kind: 'suffix_removed' });
    expect(repairToolName('tools.send-tool', ['send', 'tools_send_tool'])).toBeNull();
  });

  it('with nothing offered nothing is repaired', () => {
    expect(repairToolName('Read_File', [])).toBeNull();
  });
});

describe('an unknown tool name', () => {
  it('names the closest offered tools and how to get one that is not offered', () => {
    const hint = unknownToolHint('Tool read_files_in_folder not found', OFFERED)!;
    expect(hint).toMatch(/^Tool read_files_in_folder not found\. Closest tools offered now: /);
    expect(hint).toContain('read_file');
    expect(hint).toContain('call request_tools');
    expect(hint.length).toBeLessThan(260);
  });

  it('lists the offered tools when none is close, and does not mention request_tools when it is not offered', () => {
    const hint = unknownToolHint('Tool zzz not found', ['read_file', 'calculate'])!;
    expect(hint).toBe('Tool zzz not found. Tools offered now: read_file, calculate. Use an exact name.');
    const many = unknownToolHint('Tool zzz not found', Array.from({ length: 30 }, (_, i) => `tool_number_${i}`))!;
    expect(many).toContain('and 18 more');
  });

  it('leaves every other result alone', () => {
    expect(unknownToolHint('File not found: a.txt', OFFERED)).toBeNull();
    expect(unknownToolHint('Tool read_file not found in registry, see above', OFFERED)).toBeNull();
    expect(unknownToolHint(unknownToolHint('Tool zzz not found', OFFERED)!, OFFERED)).toBeNull();
  });

  it('a slip of a tool that runs by its exact name is answered with that name, and only then', () => {
    const offered = ['read_file', 'request_tools'];
    expect(unknownToolHint('Tool Fake-Send not found', offered, ['fake_send', 'fake_look'])).toBe('Tool Fake-Send not found. The exact name is fake_send.');
    // Two candidates, a likeness only, or no such list: the ordinary hint.
    expect(unknownToolHint('Tool FakeSend not found', offered, ['fake_send', 'fakesend'])).not.toContain('exact name is');
    expect(unknownToolHint('Tool fake_sen not found', offered, ['fake_send'])).not.toContain('fake_send');
    expect(unknownToolHint('Tool Fake-Send not found', offered)).not.toContain('fake_send');
  });

  it('likeness is used for the list only', () => {
    expect(closestToolNames('delete_remindr', OFFERED)[0]).toBe('delete_reminder');
    expect(repairToolName('delete_remindr', OFFERED)).toBeNull();
  });
});

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    count: { type: 'number' },
    urgent: { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string' } },
    numbers: { type: 'array', items: { type: 'integer' } },
    options: { type: 'object', properties: { deep: { type: 'boolean' }, list: { type: 'array', items: { type: 'string' } } } },
    people: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } } },
    either: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
    mode: { type: 'string', enum: ['a', 'b'] },
  },
  required: ['title'],
};

describe('arguments with a small slip', () => {
  it('JSON text where an object or a list is wanted is read as what it spells', () => {
    const { args, kinds } = repairToolArguments(SCHEMA, { title: 't', tags: '["a", "b"]', options: '{"deep": true}' });
    expect(args).toEqual({ title: 't', tags: ['a', 'b'], options: { deep: true } });
    expect(kinds).toEqual(['json_text_parsed', 'json_text_parsed']);
  });

  it('a code fence or a trailing comma around that JSON is tolerated', () => {
    expect(repairToolArguments(SCHEMA, { title: 't', tags: '```json\n["a", "b",]\n```' }).args).toEqual({ title: 't', tags: ['a', 'b'] });
    expect(repairToolArguments(SCHEMA, { title: 't', options: '{"list": ["x",], }' }).args).toEqual({ title: 't', options: { list: ['x'] } });
    expect(readJsonContainerText('{"a": "keeps ,] and ,} inside text",}', 'object')).toEqual({ a: 'keeps ,] and ,} inside text' });
  });

  it('one value where a list of that kind is wanted becomes a list of one', () => {
    const { args, kinds } = repairToolArguments(SCHEMA, { title: 't', tags: 'solo', numbers: 7, people: { name: 'A' } });
    expect(args).toEqual({ title: 't', tags: ['solo'], numbers: [7], people: [{ name: 'A' }] });
    expect(kinds).toEqual(['single_value_wrapped', 'single_value_wrapped', 'single_value_wrapped']);
  });

  it('text that may be several values run together is never wrapped: validation speaks, as before', () => {
    const argv = { type: 'object', properties: { command: { type: 'array', items: { type: 'string' } }, to: { type: 'array', items: { type: 'string' } } } };
    for (const args of [
      { command: 'npm test -- --run' },
      { to: 'a@x.com, b@y.com' },
      { to: 'a@x.com,b@y.com' },
      { to: 'a@x.com; b@y.com' },
      { to: 'a@x.com;b@y.com' },
      { command: 'two words' },
      { command: 'tab\tseparated' },
      { command: 'line\nbreak' },
      { command: ' padded' },
      { command: '' },
    ]) {
      const out = repairToolArguments(argv, args);
      expect(out.args, JSON.stringify(args)).toBe(args);
      expect(out.kinds).toEqual([]);
    }
    expect(repairToolArguments(argv, { command: 'ls', to: 'a@x.com' })).toEqual({ args: { command: ['ls'], to: ['a@x.com'] }, kinds: ['single_value_wrapped', 'single_value_wrapped'] });
  });

  it('"True" and " FALSE " are booleans where a boolean is wanted', () => {
    expect(repairToolArguments(SCHEMA, { title: 't', urgent: 'True', options: { deep: ' FALSE ' } })).toEqual({ args: { title: 't', urgent: true, options: { deep: false } }, kinds: ['boolean_text', 'boolean_text'] });
  });

  it('the whole arguments value sent as JSON text is read once', () => {
    expect(repairToolArguments(SCHEMA, '{"title": "t", "tags": "x"}')).toEqual({ args: { title: 't', tags: ['x'] }, kinds: ['arguments_text_parsed', 'single_value_wrapped'] });
    expect(repairToolArguments(SCHEMA, 'not json').args).toBe('not json');
  });

  it('a value the schema wants as text is never touched', () => {
    const args = { title: '["looks", "like", "a", "list"]', mode: 'True' };
    const out = repairToolArguments(SCHEMA, args);
    expect(out.args).toBe(args);
    expect(out.kinds).toEqual([]);
    const body = { title: '```json\n{"a": 1,}\n```' };
    expect(repairToolArguments(SCHEMA, body).args).toBe(body);
  });

  it('nothing is dropped, invented, renamed or guessed', () => {
    for (const args of [
      { title: 't', tags: '[broken, list' },          // a broken list is not one value
      { title: 't', tags: '' },                       // nothing is not a value
      { title: 't', tags: 5 },                        // a number is not a text item
      { title: 't', numbers: '7' },                   // the item type is not text
      { title: 't', options: '[1, 2]' },              // a list is not an object
      { title: 't', options: 'deep' },
      { title: 't', urgent: 'yes' },
      { title: 't', count: 'five' },
      { title: 't', either: 'a' },                    // a union leaves a choice: untouched
      { title: 't', unknown_key: '["a"]' },           // not in the schema: untouched
      { title: 't', tags: null },
    ]) {
      const out = repairToolArguments(SCHEMA, args);
      expect(out.args, JSON.stringify(args)).toBe(args);
      expect(out.kinds).toEqual([]);
    }
    // Every key survives a repair, and the input is not changed.
    const input = { title: 't', tags: 'x', extra: { keep: 1 }, count: '5' };
    const out = repairToolArguments(SCHEMA, input).args as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(Object.keys(input));
    expect(out.count).toBe('5');
    expect(input.tags).toBe('x');
  });
});

describe('the calls of one assistant message', () => {
  const tools = [
    { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'send_mail', parameters: { type: 'object', properties: { to: { type: 'array', items: { type: 'string' } } } } },
    { name: 'delete_file', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } } } },
  ];
  const message = (...calls: Array<{ name: string; arguments: unknown }>) => ({ role: 'assistant', content: [{ type: 'text', text: 'ok' }, ...calls.map((c, i) => ({ type: 'toolCall', id: `c${i}`, ...c }))] });

  it('repairs name and arguments in place and reports counts and kinds only', () => {
    const m = message({ name: 'Send-Mail', arguments: { to: 'a@example.test' } }, { name: 'read_file', arguments: { path: 'a.txt' } });
    const record = repairAssistantToolCalls(m, tools, ['read_file', 'send_mail']);
    expect(m.content[1]).toMatchObject({ name: 'send_mail', arguments: { to: ['a@example.test'] } });
    expect(record).toEqual({ calls: 2, repairedCalls: 1, tools: ['send_mail'], nameRepairs: { case_or_separator: 1 }, argumentRepairs: { single_value_wrapped: 1 } });
    expect(JSON.stringify(record)).not.toMatch(/Send-Mail|example\.test/);
    // The same message is not repaired or reported twice.
    expect(repairAssistantToolCalls(m, tools, ['read_file', 'send_mail'])).toBeNull();
  });

  it('a tool that is not offered in this turn is never reached through a repair', () => {
    const m = message({ name: 'Delete-File', arguments: { paths: 'a.txt' } }, { name: 'delete_file', arguments: { paths: 'b.txt' } });
    expect(repairAssistantToolCalls(m, tools, ['read_file', 'send_mail'])).toBeNull();
    expect(m.content[1]).toMatchObject({ name: 'Delete-File', arguments: { paths: 'a.txt' } });
    // The exact name of a hidden tool is left exactly as written too (its own, older rule decides what happens to it).
    expect(m.content[2]).toMatchObject({ name: 'delete_file', arguments: { paths: 'b.txt' } });
  });

  it('a name offered but unknown to the turn is not a target', () => {
    const m = message({ name: 'Ghost-Tool', arguments: {} });
    expect(repairAssistantToolCalls(m, tools, ['ghost_tool'])).toBeNull();
    expect(m.content[1]).toMatchObject({ name: 'Ghost-Tool' });
  });

  it('the stream wrapper repairs the final message and passes the events through', async () => {
    const final = message({ name: 'READ_FILE', arguments: { path: 'a.txt' } });
    const events = [{ type: 'start' }, { type: 'done', message: final }];
    const stream = { async *[Symbol.asyncIterator]() { yield* events; }, result: async () => final };
    const seen: unknown[] = [];
    const wrapped = withRepairedToolCalls(stream, { tools: () => tools, offered: () => ['read_file'], onRepair: (r) => seen.push(r) });
    const got: unknown[] = [];
    for await (const e of wrapped) got.push(e);
    expect(got).toEqual(events);
    expect(((await wrapped.result()) as typeof final).content[1]).toMatchObject({ name: 'read_file' });
    await wrapped.result();
    expect(seen).toHaveLength(1);
  });
});
