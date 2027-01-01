import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { readOnlyQueryProblem } from '../runtime/readOnlyQuery';
import { folderSizesText, scanFolderSizes, type Row } from '../runtime/folderSizesScan';
import { createSystemManagementCapabilityAdapter } from '../runtime/systemManagementCapability';

describe('readOnlyQueryProblem', () => {
  it.each([
    'Get-CimInstance Win32_VideoController | Select-Object Name, CurrentHorizontalResolution, CurrentVerticalResolution',
    'Get-PnpDevice -PresentOnly | Where-Object { $_.Class -eq \'AudioEndpoint\' } | Select-Object FriendlyName, Status',
    'Get-Printer | Format-Table -AutoSize',
    'Get-NetAdapter | Sort-Object Name | ConvertTo-Json',
    // Refused until 2026-12-22, 30 times in production: a calculated column.
    "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name, @{N='MB';E={[math]::Round($_.WorkingSet64/1MB,1)}}",
    "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | Select-Object DeviceID, @{Name='FreeGB'; Expression={[Math]::Round(($_.FreeSpace / 1GB), 2)}}, @{Name='Full';Expression={$_.FreeSpace -lt 10GB}} | ConvertTo-Json",
    "Get-ScheduledTask | Where-Object { -not ($_.State -eq 'Disabled') -and $_.TaskPath -notlike '\\Microsoft\\*' } | Select-Object TaskName, @{n='Runs';e={$_.Actions.Execute}}",
    "Get-PhysicalDisk | Select-Object FriendlyName, @{N='Volumes';E={(Get-Volume -DiskNumber $_.DeviceId).DriveLetter}}",
    "Get-Service | Where-Object Status -eq 'Running' | Measure-Object",
    // Refused until 1 January 2027: a day counted from today.
    "Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='MsiInstaller'; StartTime=(Get-Date).AddDays(-14)} -ErrorAction SilentlyContinue | Select-Object -First 80 TimeCreated, Message",
    'Get-Process | Where-Object { $_.StartTime -gt (Get-Date).AddHours(-2) } | Select-Object Name',
    'Get-HotFix | Where-Object { $_.InstalledOn -ge (Get-Date).Date.AddDays(-30) -and $_.HotFixID } | Select-Object HotFixID',
  ])('accepts %s', (cmd) => expect(readOnlyQueryProblem(cmd)).toBeNull());

  it.each([
    ['Remove-Item C:/x', 'not allowed'],
    ['Get-Process | Stop-Process', 'not allowed'],
    ['Get-Process; Remove-Item x', 'single pipeline'],
    ['Get-Process > out.txt', 'single pipeline'],
    ['Get-Content C:/secret.txt', 'secrets'],
    ['Get-Clipboard', 'secrets'],
    ['Get-ChildItem C:/Users', 'secrets'],
    ['Get-ChildItem | ForEach-Object { $_.Delete() }', 'method calls'],
    ['Get-Process | iex', 'pipeline stage'],
    ['Get-Item $(Remove-Item x)', 'single pipeline'],
    ['(Get-Date)', 'must start with a Get'],
    ['[IO.File]::Delete("x")', 'single pipeline'],
    ['', 'empty'],
    // Nothing may run in the place of a command, however it is written. (Accepted until 2026-12-22.)
    ['Get-Process | Where-Object { rm C:/x }', 'where a command is read'],
    ['Get-Process | Where-Object { shutdown /s }', 'where a command is read'],
    ['Get-Process | Where-Object { 7z x a.zip }', 'where a command is read'],
    ['Get-Process | Where-Object { % { 1 } }', 'where a command is read'],
    ['Get-Process | Where-Object { .\\tool.exe }', 'where a command is read'],
    ["Get-Process | Where-Object { . 'x.ps1' }", 'where a command is read'],
    ['Get-Process | Where-Object { $_.Id -and (del x) }', 'where a command is read'],
    ['Get-Process -Name (hostname)', 'where a command is read'],
    ["Get-Process | Select-Object @{N='a';E={calc}}", 'where a command is read'],
    ["Get-Process | Select-Object @{N=calc;E={1}}", 'where a command is read'],
    ["Get-Process | Select-Object @{N='a';E={1; calc}}", 'single pipeline'],
    ["Get-Process | Select-Object @{N='a';E={Get-Date | calc}}", 'pipeline stage'],
    ["Get-Process | Where-Object { $_.PriorityClass = 'Idle' }", 'cannot set'],
    ['Get-Process | Where-Object { $_.Id++ }', 'cannot set'],
    ["Get-Process | Where-Object { [IO.File]::Delete('x') }", 'not allowed'],
    ['Get-Process | Where-Object { [IO.File]::Exists }', 'not allowed'],
    ['Get-Process | Where-Object { $env:SECRET }', 'not known here'],
    ['Get-Process | Where-Object { "$env:SECRET" }', 'variable inside'],
    ["Get-Process -Name 'a\u2019; rm x '", 'plain quotes'],
    ['Get-Process | Where-Object { $_.Id', 'not closed'],
    ['Get-Process }', 'too many'],
    // Only that one way to count days, only as a value, only with a plain number.
    ['Get-Process | Where-Object { $_.Kill(Get-Date).AddDays(-1) }', 'method calls'],
    ['Get-Process | Where-Object { $_.Kill (Get-Date).AddDays(-1) }', 'method calls'],
    ['Get-Process | Where-Object { $_.StartTime -gt (Get-Date).AddDays($_.Id) }', 'method calls'],
    ['Get-Process | Where-Object { $_.StartTime -gt (Get-Date).AddDays(-1).Delete() }', 'method calls'],
    ['Get-Process | Where-Object { $_.StartTime -gt (Get-Item).AddDays(-1) }', 'method calls'],
    ['(Get-Date).AddDays(-1)', 'method calls'],
    ['Get-Process | Where-Object { (Get-Date).AddDays(-1); calc }', 'single pipeline'],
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
    const none = await createSystemManagementCapabilityAdapter({ runScript: async () => ({ succeeded: false, output: "Get-PnpDevice : No Win32_PnPEntity objects found with property 'Class' equal to 'Camera'." }) as never }).run(call('Get-PnpDevice -Class Camera'), ctx);
    expect(none).toMatchObject({ status: 'succeeded', output: '(nothing on this PC matches that filter)' });
    expect(ran).toHaveLength(1);
  });
});

describe('system_folder_sizes', () => {
  const call = (path: string) => ({ id: 'c2', name: 'system_folder_sizes', arguments: { path, top: 3 } }) as never;
  it('refuses a relative or odd path without running anything', async () => {
    const ran: string[] = [];
    const a = createSystemManagementCapabilityAdapter({ runScript: async (s) => { ran.push(s); return { succeeded: true, output: '' } as never; } });
    expect(a.classify('system_folder_sizes')).toBe('read_only');
    for (const p of ['downloads', 'D:/x"; Remove-Item y', '../..']) expect((await a.run(call(p), {} as never)).status).toBe('failed');
    expect(ran).toHaveLength(0);
  });
  it.skipIf(process.platform !== 'win32')('measures a real folder on this PC', async () => {
    const a = createSystemManagementCapabilityAdapter();
    const r = await a.run(call(process.cwd().split(String.fromCharCode(92)).join('/') + '/core'), {} as never);
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/\d+ MB {2}/); expect(r.output).toMatch(/Together [\d.]+ [MG]B/);
  }, 60_000);
  it('adds up what lies where, stops with the clock, and knows a file from a folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-sizes-')); try {
      const w = (f: string, n: number) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), Buffer.alloc(n)); };
      w('a/x/deep/1.bin', 3000); w('a/x/2.bin', 200); w('a/3.bin', 10); w('b/4.bin', 50); w('5.bin', 7);
      const s = (await scanFolderSizes(dir))!; expect(s.rows.map((r) => [path.basename(r.F), r.B, r.W])).toEqual([['a', 3210, true], ['b', 50, true], ['', 7, true]]); expect(s.rows[0].I).toEqual([{ F: path.join(dir, 'a', 'x'), B: 3200, W: '1' }]);
      expect((await scanFolderSizes(dir, -1))!.rows.find((r) => path.basename(r.F) === 'a')!.W).toBe(false); expect(await scanFolderSizes(path.join(dir, '5.bin'))).toBeNull(); expect(await scanFolderSizes(path.join(dir, 'none'))).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('gives what it has when the time is up, and says what is not finished', () => {
    const G = 2 ** 30; const row = (F: string, B: number, W: boolean, I: Row['I'] = []) => ({ F, B: B * G, W, I });
    const text = folderSizesText({ closed: 2, rows: [row('C:\\U\\a', 40, false, [{ F: 'C:\\U\\a\\models', B: 30 * G, W: '1' }, { F: 'C:\\U\\a\\x', B: 10 * G, W: '0' }]), row('C:\\U\\b', 1, true), row('', 0.5, true)] }, 'C:\\U', 5);
    for (const t of ['at least 40.0 GB  C:\\U\\a', '    30.0 GB  C:\\U\\a\\models', '    at least 10.0 GB', '512 MB  files directly in C:\\U', 'Together at least 41.5 GB', 'is not finished', '2 folders could not be opened']) expect(text).toContain(t);
    expect(folderSizesText({ closed: 1, rows: [] }, 'C:\\W', 5)).toMatch(/could not be opened.*not known/);
  });
});
