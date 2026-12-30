/** What is on this PC and since when; and "how do I use it?" about a program is no question about a code project. */
import { describe, expect, it } from 'vitest';
import { installedPrograms, installedProgramsText } from '../runtime/installedAppLookup';
import { isProjectInspectionRequest, namesAProject } from '../runtime/projectContext';

const NOW = new Date('2026-12-30T12:00:00Z');
const from = (rows: unknown[]) => installedPrograms({ runScript: (async () => ({ succeeded: true, output: JSON.stringify(rows) })) as never });
const ROWS = [
  { name: 'Teapot Studio', version: '2.1.0', publisher: 'Kettle Ltd', path: 'C:\\Teapot', since: '2026-12-20' }, { name: 'Teapot Studio', path: 'C:\\Teapot\\teapot.exe', since: '2026-12-20', link: true },
  { name: 'Old Paint', version: '1.0', path: null, since: '2024-03-01' }, { name: 'Lonely', path: null, since: null }, { name: 'Portable Pad', path: 'D:\\pad.exe', since: '2026-12-28', link: true }, { name: 'Uninstall Teapot', path: 'C:\\u.exe', since: '2026-12-20', link: true },
  { name: 'Microsoft Visual C++ 2022 X64 Minimum Runtime', since: '2026-12-21' }, { name: 'Update for Windows KB5031234', since: '2026-12-21' }];

describe('the programs of this PC', () => {
  it('the last days: newest first, each once, without parts of Windows', async () => {
    const l = await from(ROWS); expect(l.parts).toBe(2); const t = installedProgramsText(l, { days: 14, now: NOW });
    expect(t).toMatch(/^2 programs came/); expect(t.indexOf('Portable Pad')).toBeLessThan(t.indexOf('Teapot Studio 2.1.0 (Kettle Ltd)')); expect(t).not.toMatch(/[A-Z]:\\/); expect(t).not.toMatch(/Old Paint|Runtime|Uninstall|KB5031234/); expect(t).toMatch(/Of 1 more Windows knows no day/);
  });
  it('all by name', async () => { expect(installedProgramsText(await from(ROWS))).toMatch(/^4 programs[\s\S]*Lonely; Old Paint; Portable Pad; Teapot Studio$/); });
  it('says so when Windows does not answer', async () => { await expect(installedPrograms({ runScript: (async () => ({ succeeded: false, output: 'timed out' })) as never })).rejects.toThrow('timed out'); });
});
describe('a program is not a project', () => {
  it.each(['I installed Freefall recently. What is it and how do I use it?', 'I just downloaded Krita, how can I use it?', "We've got a new printer app called InkOne. How do I start it?"])('%s', (t) => { expect(isProjectInspectionRequest(t)).toBe(false); });
  it.each(['How do I run this project?', 'What does this app do?', 'how do I run it?', 'I installed the dependencies. How do I run it?'])('still about the project: %s', (t) => { expect(isProjectInspectionRequest(t)).toBe(true); });
  it('only a named project needs a folder', () => { expect(namesAProject('How do I use it?')).toBe(false); expect(namesAProject('How do I run this project?')).toBe(true); });
});
