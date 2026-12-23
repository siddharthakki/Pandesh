import { describe, expect, it } from 'vitest';
import { describeProcesses, memoryByApp, PROCESS_SCRIPT } from '../runtime/processMemory';

const GB = 2 ** 30; const MB = 2 ** 20;
const rows = [
  ...Array.from({ length: 60 }, (_, i) => ({ Id: 100 + i, ProcessName: 'browser', CPU: 500 - i, Bytes: 40 * MB, Description: i ? null : 'My Browser' })),
  { Id: 7, ProcessName: 'vmmemWindowsSandbox', CPU: null, Bytes: 3.4 * GB, Description: null }, { Id: 8, ProcessName: 'vmmemWSL', CPU: null, Bytes: 1.5 * GB }, { Id: 9, ProcessName: 'MsMpEng', CPU: null, Bytes: 600 * MB },
  { Id: 10, ProcessName: 'editor', CPU: 2, Bytes: 100 * MB, Description: 'editor' }, { Id: 0, ProcessName: 'Idle', CPU: 0, Bytes: 8192 },
];

describe('what the memory of the PC goes to', () => {
  it('a virtual machine comes first and has a name a person knows, although it shows no processor time', () => {
    const text = describeProcesses(rows);
    expect(text).toContain('1. Windows Sandbox (a virtual machine): 3.4 GB [vmmemWindowsSandbox]');
    expect(text).toMatch(/3\. Linux on Windows \(WSL, also used by Docker; a virtual machine\): 1\.5 GB/);
    expect(text).toMatch(/Windows Defender \(virus scanner\): 600 MB/);
    expect(text).toContain('7 vmmemWindowsSandbox (CPU not readable, 3.4 GB)');
  });
  it('an app with many processes is one line with the sum', () => {
    const app = memoryByApp(rows).find((a) => a.app === 'My Browser')!;
    expect([app.count, app.bytes]).toEqual([60, 2400 * MB]);
    expect(describeProcesses(rows)).toContain('2. My Browser: 2.3 GB, 60 processes [browser]');
  });
  it('reads the wide field: the narrow one is wrong above 2 GB', () => { expect(PROCESS_SCRIPT).toContain('WorkingSet64'); expect(PROCESS_SCRIPT).not.toMatch(/WorkingSet(?!64)/); expect(PROCESS_SCRIPT).not.toMatch(/-First/); });
  it('nothing read is said', () => { expect(describeProcesses([])).toBe('(no processes)'); });
});
