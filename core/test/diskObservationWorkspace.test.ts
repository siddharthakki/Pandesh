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
