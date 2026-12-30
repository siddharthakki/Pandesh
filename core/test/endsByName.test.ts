import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { endedByName, endsByNameReason, endsSharedPrograms } from '../runtime/endsByName';

const REAL = `node --check serve.mjs && powershell -NoProfile -Command "Start-Process -WindowStyle Hidden node -ArgumentList 'serve.mjs','4555'; Start-Sleep -Seconds 2; Invoke-WebRequest -UseBasicParsing http://127.0.0.1:4555/ | Select-Object -ExpandProperty StatusCode; Stop-Process -Name node -Force -ErrorAction SilentlyContinue"`;
const no = (c: string) => endsSharedPrograms(c, 'C:\\nowhere');

describe('a command that ends programs by their name', () => {
  it('the real one of 30 December 2026 is not run, and says how to do it', () => {
    expect(no(REAL)).toMatch(/EVERY program named node on this PC/); expect(no(REAL)).toMatch(/command_stop/);
  });
  it.each([
    'taskkill /F /IM node.exe', 'taskkill /im "node.exe" /f /t', 'taskkill /F /FI "IMAGENAME eq python.exe"', 'cmd /c taskkill -im node.exe -f', 'Stop-Process -Name node,python -Force', "Stop-Process -Force -ProcessName 'node'", 'spps -n node',
    'Get-Process node | Stop-Process -Force', 'Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process', '(Get-Process node).Kill()', "Get-Process | Where-Object { $_.ProcessName -like '*node*' } | Stop-Process -Force", 'gps node | kill',
    'Get-Process | Stop-Process', 'Stop-Process -Name *', 'Stop-Process -Name nod*', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    `wmic process where "name='node.exe'" delete`, 'pkill node', 'pkill -9 node', 'killall -q node', 'npm test; Stop-Process -Name Pandesh', 'Get-Process ollama | Stop-Process',
  ])('is not run: %s', (c) => { expect(no(c)).toMatch(/^Not run/); });
  it.each([
    'node server.mjs 4000', 'npm test', 'Stop-Process -Id 4711 -Force', 'taskkill /PID 4711 /T /F', 'Get-Process node', 'Get-Process node | Select-Object Id, StartTime', 'tasklist /FI "IMAGENAME eq node.exe"',
    '$p = Start-Process node -ArgumentList "a.mjs" -PassThru; Start-Sleep 2; Stop-Process -Id $p.Id', 'Get-Process -Id $p.Id | Stop-Process', 'Stop-Process -Id (Get-NetTCPConnection -LocalPort 4555).OwningProcess', 'npx kill-port 4555',
    'git log --name-only', 'echo "never kill node by name"', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'garden-serve' } | ForEach-Object { Stop-Process -Id $_.ProcessId }`,
  ])('is left alone: %s', (c) => { expect(no(c)).toBeNull(); });
  it('a name of its own asks, and the card says what ends', () => {
    expect(no('taskkill /IM gardenclock.exe /F')).toBeNull(); expect(endsByNameReason('taskkill /IM gardenclock.exe /F')).toBe('ends EVERY program named gardenclock on this PC');
    expect(endsByNameReason('npm test')).toBeNull(); expect(endedByName('Stop-Process -Name chrome -Force')).toEqual(['chrome']);
  });
  it('is found in a script and in package.json too', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ends-'));
    try {
      fs.writeFileSync(path.join(dir, 'try.ps1'), 'Start-Process node serve.mjs\nStop-Process -Name node -Force\n'); fs.writeFileSync(path.join(dir, 'ok.mjs'), 'console.log(1)');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { clean: 'taskkill /F /IM node.exe', test: 'node ok.mjs' } }));
      expect(endsSharedPrograms('powershell -File try.ps1', dir)).toMatch(/a script it runs ends EVERY program named node/);
      expect(endsSharedPrograms('npm run clean', dir)).toMatch(/^Not run/); expect(endsSharedPrograms('npm test', dir)).toBeNull(); expect(endsSharedPrograms('node ok.mjs', dir)).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
