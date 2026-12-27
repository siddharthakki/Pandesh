import { describe, it, expect } from 'vitest';
import { observationCoversRequest } from '../runtime/diskObservation';

/**
 * Build 247. Live 2026-12-01 (scratch, Build 246): "show lines 1-20 of D:\Projects\Pandesh\docs\PRIVACY.md" with that docs
 * folder as the workspace read "PRIVACY.md" (relative), and Core wrote "PARTLY DONE: no successful read covered ...".
 */
describe('a read relative to the workspace observes the file the request names', () => {
  const ws = 'D:\\Projects\\Pandesh\\docs';
  const ask = 'show lines 1-20 of D:\\Projects\\Pandesh\\docs\\PRIVACY.md';

  it('counts a workspace-relative read of the named file', () => {
    expect(observationCoversRequest(ask, [{ args: { filePath: 'PRIVACY.md', startLine: 1, endLine: 20 } }], ws).covered).toBe(true);
  });

  it('counts a batched read (files: [...])', () => {
    expect(observationCoversRequest(ask, [{ args: { files: [{ filePath: 'other.md' }, { filePath: 'PRIVACY.md' }] } }], ws).covered).toBe(true);
  });

  it('still refuses a read of another file, or a relative read with no workspace', () => {
    expect(observationCoversRequest(ask, [{ args: { filePath: 'OPERATOR.md' } }], ws).covered).toBe(false);
    expect(observationCoversRequest(ask, [{ args: { filePath: 'PRIVACY.md' } }], null).covered).toBe(false);
  });
});

describe('a file seen without being opened (27 December 2026)', () => {
  const ask = 'minutes.md are the minutes of our club. What did the roof cost?'; const ws = 'D:\\club';
  const covered = (read: object) => observationCoversRequest(ask, [read as never], ws).covered;
  const hit = 'D:\\club\\minutes.md:163: Roof: the final bill is 24,630 euro';
  it('by a search that showed lines of it, and by a command that names it', () => {
    expect(covered({ tool: 'search_content', args: { pattern: 'roof', glob: 'minutes.md' }, found: hit })).toBe(true); expect(covered({ tool: 'search_content', args: { pattern: 'roof', searchRoots: ['D:\\club'] }, found: hit })).toBe(true);
    expect(covered({ tool: 'run_checks', args: { command: 'Get-Content minutes.md | Measure-Object -Line' } })).toBe(true);
  });
  it('not by lines of another file, a command on another one, or a folder that is only named', () => {
    expect(covered({ tool: 'search_content', args: { pattern: 'roof' }, found: hit.replace('minutes', 'old-minutes') })).toBe(false); expect(covered({ tool: 'run_checks', args: { command: 'Get-Content minutes.md.bak' } })).toBe(false); expect(covered({ tool: 'write_note', args: { text: 'minutes.md' } })).toBe(false);
    expect(observationCoversRequest('How many files are in the bills folder?', [{ tool: 'search_content', args: { pattern: 'x' }, found: 'D:\\club\\bills\\a.txt:1: x' }], ws).covered).toBe(false);
  });
});
