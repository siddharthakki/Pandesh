import { describe, it, expect } from 'vitest';
import { toolStepLabel, liveActivityDetail } from '../src/host/desktopSession';

/** Build 248: a running tool step says what it does, from whitelisted argument fields only. */
describe('live tool step labels', () => {
  it.each([
    ['search_content', { pattern: 'Tailscale', searchRoots: ['D:\\Projects\\Pandesh\\docs'] }, 'Searching inside files for "Tailscale" in docs'],
    ['find_files', { pattern: '*.pdf', searchRoots: ['C:\\Users\\x\\Downloads'] }, 'Finding files "*.pdf" in Downloads'],
    ['read_file', { filePath: 'D:\\a\\b\\notes.md', startLine: 10, endLine: 40 }, 'Reading notes.md (lines 10-40)'],
    ['read_file', { files: [{ filePath: 'a' }, { filePath: 'b' }] }, 'Reading 2 files'],
    ['list_directory', { dirPath: 'D:\\Temp\\' }, 'Listing Temp'],
    ['web_research', { query: 'weather in Berlin' }, 'Searching the web for "weather in Berlin"'],
  ])('%s', (tool, args, label) => {
    expect(toolStepLabel(tool, args)).toBe(label);
  });

  it('never shows file contents or other tools\' arguments, and shortens long terms', () => {
    expect(toolStepLabel('write_file', { filePath: 'D:\\x\\secret.txt', content: 'top secret' })).toBe('Writing secret.txt');
    expect(toolStepLabel('gmail_send', { to: 'a@b.c', body: 'hi' })).toBeUndefined();
    expect(toolStepLabel('search_content', { pattern: 'x'.repeat(80) })).toMatch(/^Searching inside files for "x{50}…"$/);
  });

  it('redacts credential shapes in search terms and file names', () => {
    expect(toolStepLabel('search_content', { pattern: 'sk-abcdefghijklmnop' })).toBe('Searching inside files for "[redacted]"');
    expect(toolStepLabel('read_file', { filePath: 'D:\\x\\hf_abcdefghijkl.txt' })).not.toMatch(/hf_abcdefghijkl/);
  });

  it('reaches the renderer through the live activity detail', () => {
    expect(liveActivityDetail({ toolName: 'list_directory', argsSummary: { dirPath: 'D:\\Temp' } })?.label).toBe('Listing Temp');
  });
});
