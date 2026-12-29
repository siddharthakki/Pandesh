/** "The source was read" means its lines were seen: not one page of it, not one line, not one search hit. */
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, sequence, type PiHarness, type ScriptStep } from './support/piHarness';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const ESTIMATE = `item,price\n${Array.from({ length: 60 }, (_, i) => `dish ${i + 1},${i + 1}`).join('\n')}\nTOTAL,1830`;
const write: ScriptStep = { tool: { name: 'write_file', args: { filePath: 'report.md', content: 'The total is 1830.' } } };
const held = (t: { events: Array<{ eventType: string }> }) => t.events.filter((e) => e.eventType === 'write_held_for_source_evidence').length;
async function run(first: ScriptStep, request = 'Turn that catering estimate into a report and save it as report.md') {
  h = await createPiHarness({ files: { 'estimate.csv': ESTIMATE }, script: sequence([first, write, write], { text: 'report.md is written. The total is 1830.' }) });
  const t = await h.run(request);
  const shown = String(t.modelCalls[2].messages.filter((m) => m.role === 'tool').at(-1)?.content);
  return { t, shown };
}

describe('a report from a source that was only begun', () => {
  it.each<[string, ScriptStep]>([
    ['one line of it', { tool: { name: 'read_file', args: { filePath: 'estimate.csv', startLine: 1, endLine: 1 } } }],
    ['one search hit', { tool: { name: 'search_content', args: { pattern: 'dish 7,' } } }],
  ])('%s: the write waits, Core reads the rest, then it goes through', async (_name, first) => {
    const { t, shown } = await run(first);
    expect(held(t)).toBe(1);
    expect(shown).toContain('NOT WRITTEN YET');
    expect(shown).toContain('TOTAL,1830');
    expect(h.workspaceFiles()).toContain('report.md');
  });

  it('the whole source was read: nothing waits', async () => {
    const { t } = await run({ tool: { name: 'read_file', args: { filePath: 'estimate.csv' } } });
    expect(held(t)).toBe(0);
    expect(h.workspaceFiles()).toContain('report.md');
  });

  it.each([['app.ts', 0], ['notes.md', 1]])('a change in %s, which is there already: a program does not wait for the documents, a text does', async (file, times) => {
    const edit: ScriptStep = { tool: { name: 'write_file', args: { filePath: file, find: 'one', replace: 'two' } } };
    h = await createPiHarness({ answer: 'approve', files: { 'estimate.csv': ESTIMATE, [file]: 'one\n' }, script: sequence([{ tool: { name: 'read_file', args: { filePath: file } } }, { tool: { name: 'read_file', args: { filePath: 'estimate.csv', startLine: 1, endLine: 1 } } }, edit, edit], { text: 'Changed.' }) });
    expect(held(await h.run('Turn that catering estimate into a report and save it as report.md'))).toBe(times);
  });

  it.each([['client_secret.json'], ['.env.json']])('%s is never read, so nothing waits for it', async (secret) => {
    h = await createPiHarness({ answer: 'approve', files: { [secret]: '{"key":"x"}' }, script: sequence([write, write, write], { text: 'report.md is written.' }) });
    const t = await h.run('Turn that catering estimate into a report and save it as report.md');
    expect(held(t)).toBe(0); expect(h.workspaceFiles()).toContain('report.md');
  });

  it('a source longer than there is room for: the write waits once, not for ever', async () => {
    h = await createPiHarness({
      files: { 'estimate.csv': Array.from({ length: 4_000 }, (_, i) => `dish ${i + 1} with a long name,${i + 1}`).join('\n') },
      script: sequence([{ tool: { name: 'read_file', args: { filePath: 'estimate.csv' } } }, write, write], { text: 'report.md is written.' }),
    });
    const t = await h.run('Turn that catering estimate into a report and save it as report.md');
    expect(held(t)).toBe(1);
    expect(h.workspaceFiles()).toContain('report.md');
  });
});
