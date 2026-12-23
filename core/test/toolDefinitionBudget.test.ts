/** 73 tools once took 52,000 characters of a 32k window: past the budget a tool is described in few words, and nothing before it changes. */
import { describe, expect, it } from 'vitest';
import { offeredDefinitions, shortDefinition, toolDefinitionBudget } from '../runtime/chatToolSelection';

const tool = (name: string) => ({
  name, description: `Does ${name} on this PC for the user. ${'More about how it behaves in rare cases. '.repeat(20)}`,
  parameters: { type: 'object', properties: { path: { type: 'string', description: `The file to use. ${'A long explanation. '.repeat(10)}` }, kind: { type: 'string', enum: ['one', 'two'] }, description: { type: 'string' } }, required: ['path'] },
});
const all = Array.from({ length: 70 }, (_, i) => tool(`tool_${i}`));
const base = tool('read_file');

describe('tool definitions within the window', () => {
  const offered = new Set([...all.map((t) => t.name), 'read_file']);
  const out = offeredDefinitions([base, ...all], offered, toolDefinitionBudget(32_768));

  it('offers every tool, much smaller, the base tools in full', () => {
    expect(out.map((t) => t.name)).toEqual([...offered]);
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(all).length * 0.7);
    expect(out.at(-1)).toBe(base);
    expect(out[0]).toBe(all[0]);
  });

  it('the short form keeps what a call needs: every parameter, its type, its choices and what is required', () => {
    const s = shortDefinition(tool('x'));
    expect(s.description).toBe('Does x on this PC for the user.');
    expect(Object.keys(s.parameters.properties)).toEqual(['path', 'kind', 'description']);
    expect(s.parameters.properties.kind.enum).toEqual(['one', 'two']);
    expect(s.parameters.properties.path).toEqual({ type: 'string', description: 'The file to use.' });
    expect(s.parameters.required).toEqual(['path']);
  });

  it('a tool that joins later leaves the ones before it as they were', () => {
    const more = offeredDefinitions([base, ...all, tool('late')], new Set([...offered, 'late']), toolDefinitionBudget(32_768));
    expect(JSON.stringify(more.slice(0, out.length))).toBe(JSON.stringify(out));
  });

  it('a usual offer is untouched', () => {
    const few = all.slice(0, 15);
    expect(offeredDefinitions(few, new Set(few.map((t) => t.name)), toolDefinitionBudget(32_768))).toEqual(few);
  });
});
