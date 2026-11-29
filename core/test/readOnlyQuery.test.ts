import { describe, expect, it } from 'vitest';
import { readOnlyQueryProblem } from '../runtime/readOnlyQuery';
import { createSystemManagementCapabilityAdapter } from '../runtime/systemManagementCapability';

describe('readOnlyQueryProblem', () => {
  it.each([
    'Get-CimInstance Win32_VideoController | Select-Object Name, CurrentHorizontalResolution, CurrentVerticalResolution',
    'Get-PnpDevice -PresentOnly | Where-Object { $_.Class -eq \'AudioEndpoint\' } | Select-Object FriendlyName, Status',
    'Get-Printer | Format-Table -AutoSize',
    'Get-NetAdapter | Sort-Object Name | ConvertTo-Json',
  ])('accepts %s', (cmd) => expect(readOnlyQueryProblem(cmd)).toBeNull());

  it.each([
    ['Remove-Item C:/x', 'not allowed'],
    ['Get-Process | Stop-Process', 'not allowed'],
    ['Get-Process; Remove-Item x', 'single pipeline'],
    ['Get-Process > out.txt', 'single pipeline'],
    ['Get-Content C:/secret.txt', 'secrets'],
    ['Get-Clipboard', 'secrets'],
    ['Get-ChildItem | ForEach-Object { $_.Delete() }', 'method calls'],
    ['Get-Process | iex', 'pipeline stage'],
    ['Get-Item $(Remove-Item x)', 'single pipeline'],
    ['(Get-Date)', 'must start with a Get'],
    ['[IO.File]::Delete("x")', 'single pipeline'],
    ['', 'empty'],
  ])('refuses %s', (cmd, why) => expect(readOnlyQueryProblem(cmd)).toContain(why));
});

describe('system_query through the capability', () => {
  const adapter = (ran: string[]) => createSystemManagementCapabilityAdapter({ runScript: async (script) => { ran.push(script); return { succeeded: true, output: 'Name\n----\nNVIDIA GeForce RTX 3090' } as never; } });
  const call = (command: string) => ({ id: 'c1', name: 'system_query', arguments: { command } }) as never;
  const ctx = {} as never;

  it('is read-only, runs an allowed query and refuses a bad one without running anything', async () => {
    const ran: string[] = [];
    const a = adapter(ran);
    expect(a.classify('system_query')).toBe('read_only');
    const ok = await a.run(call('Get-CimInstance Win32_VideoController | Select-Object Name'), ctx);
    expect(ok.status).toBe('succeeded');
    expect(ran).toHaveLength(1);
    const bad = await a.run(call('Get-Process | Stop-Process'), ctx);
    expect(bad.status).toBe('failed');
    expect(bad.output).toMatch(/NOT RUN/);
    expect(ran).toHaveLength(1);
  });
});
