/** What an Auto folder does not ask about when Windows cannot hold the command inside: PowerShell that only counts, and a delete of its own files. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { folderAutoEscalation } from '../domain/permissionModes';
import { JUDGED_COMMAND, plainPowershell, withoutOwnDeletes, writesNewFiles } from '../domain/plainCommand';

let dir: string; const at = (f: string) => path.join(dir, f);
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-plain-'))); fs.mkdirSync(at('.tmp')); fs.mkdirSync(at('data')); fs.writeFileSync(at('.tmp/probe.mjs'), '1'); fs.writeFileSync(at('data/bank.csv'), 'mine'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const own = (f: string) => f === at('.tmp/probe.mjs');
const asks = (command: string) => { const judged = withoutOwnDeletes(command, dir, own); return folderAutoEscalation({ command, ...(judged !== command ? { [JUDGED_COMMAND]: judged } : {}) }, dir); };
const ps = (inner: string) => asks(`powershell -NoProfile -Command "${inner}"`);

describe.runIf(process.platform === 'win32')('PowerShell in an Auto folder', () => {
  it('does not ask to count the errors of a check', () => {
    for (const inner of [
      `$o = npx tsc -p a.json --noEmit 2>&1; ($o | Select-String 'error TS').Count; $o | Select-String 'x' | Measure-Object | Select-Object -ExpandProperty Count`,
      `$out = npx tsc --noEmit 2>&1; Write-Host ('ERRORS=' + ($out | Select-String 'error TS').Count); Write-Host ('EXIT=' + $LASTEXITCODE); $out | Select-Object -First 5`,
      `$o = npx tsc --noEmit 2>&1 | Out-String; $e = ([regex]::Matches($o,'error TS')).Count; Write-Output ('N=' + $e)`,
      `npx vitest run a.test.ts 2>&1 | Select-String -Pattern 'Tests |FAIL' | ForEach-Object { $_.Line }; npx tsc --noEmit; if ($LASTEXITCODE -eq 0) { 'OK' } else { \\"FAIL $LASTEXITCODE\\" }`,
      `Get-ChildItem -Recurse 'node_modules\\x' -Filter *.js | Select-String -Pattern 'shared' | Select-Object -First 30 | ForEach-Object { $_.Path.Replace((Get-Location).Path + '\\', '') + ':' + $_.LineNumber }`,
      `$c = Get-Content out.txt | Where-Object { $_ -match 'error TS' }; Write-Host ('ERRORS: ' + $c.Count)`,
    ]) expect(ps(inner), inner).toBeNull();
  });
  it('asks where it does more, or cannot be read', () => {
    for (const inner of ['& $x', '. $x', 'iex $x', 'Remove-Item a -Recurse', '(Get-Item a).Delete()', 'Get-ChildItem | ForEach-Object Delete', 'Get-ChildItem | % { $_.Delete() }', `[IO.File]::Delete('a')`, `$f = [IO.File]; $f::Delete('a')`,
      `'x' > C:\\y.txt`, 'Set-Content a b', 'Start-Process calc', 'Write-Host \\"$(del a)\\"', '(Get-Item a).IsReadOnly = $true', 'New-Object Net.WebClient', 'cmd /c del a', 'Get-Content a | cmd', 'npx tsc; `del a', 'npm install left-pad -g', 'git push', 'git reset'])
      expect(plainPowershell(inner.replace(/\\"/g, '"')) && ps(inner) === null, inner).toBe(false);
    for (const inner of ['& $x', 'iex $x', 'Remove-Item a', '(Get-Item a).Delete()', `[IO.File]::Delete('a')`, 'Get-ChildItem | ForEach-Object Delete', 'Write-Host \\"$(del a)\\"', 'git push', 'git reset', 'npm install left-pad -g']) expect(ps(inner), inner).not.toBeNull();
    expect(asks('powershell -EncodedCommand ZABlAGwA')).not.toBeNull(); expect(asks('cmd /c %X%')).not.toBeNull();
    expect(plainPowershell('')).toBe(true);
  });
});

describe('a script in quotes for node or python', () => {
  it('is no riddle for the shell', () => {
    for (const c of [`node -e "const s=w=>w.length>5?w.replace(/(?:ions?|ing|ed|es|s)$/,''):w.replace(/s$/,''); console.log(s('extract'))"`, `node --input-type=module -e "const {a}=await import('./a.mjs'); console.log(a)"`, `python -c "import re; print(re.sub(r's$', '', 'invoices'))"`]) expect(folderAutoEscalation({ command: c }, dir), c).toBeNull();
    for (const c of ['node -e "x" & %TOOL% y', 'node -e "x" | cmd', 'cmd /c %X% "node -e"', 'node -e "x" && del bank.csv', 'node -e "x"; npm install left-pad -g']) expect(folderAutoEscalation({ command: c }, dir), c).not.toBeNull();
  });
});

describe.runIf(process.platform === 'win32')('a delete of what the job made', () => {
  it('needs nobody', () => {
    for (const c of ['del .tmp\\probe.mjs', 'del /q ".tmp\\probe.mjs" && npx vitest run a.test.ts', 'npx tsc --noEmit > out.txt 2>&1 & del out.txt',
      `npx tsc > out.txt 2>&1 & powershell -NoProfile -Command "(Select-String -Path out.txt -Pattern 'error TS').Count" & del out.txt`]) expect(asks(c), c).toBeNull();
    fs.rmSync(at('.tmp/probe.mjs')); expect(asks('rmdir .tmp 2>nul & echo DONE')).toBeNull();
  });
  it('nor does tidying up its trial files in the ways a job really wrote it (30 December 2026)', () => {
    for (const f of ['.tmp/probe-out.txt', '.tmp/probe2.txt', 'compare.ps1']) fs.writeFileSync(at(f), 'x'); const mine = (f: string) => /probe|compare/.test(f);
    const judge = (command: string) => { const judged = withoutOwnDeletes(command, dir, mine); return folderAutoEscalation({ command, ...(judged !== command ? { [JUDGED_COMMAND]: judged } : {}) }, dir); };
    for (const c of ['del .tmp\\probe.mjs .tmp\\probe-out.txt && dir /b .tmp\\pro* 2>nul & echo CLEANUP-DONE', 'del /q .tmp\\probe.mjs 2>nul & del /q .tmp\\probe*.txt 2>nul & echo CLEANED', 'del /q .tmp\\probe.mjs 2>nul & if exist .tmp\\probe.mjs (echo STILL_THERE) else (echo REMOVED)',
      'powershell -NoProfile -Command "Remove-Item .tmp\\probe.mjs, compare.ps1, .tmp\\probe2.txt -Force; Get-ChildItem data\\*.csv | Select-Object Name, Length"', 'powershell -NoProfile -Command "Remove-Item compare.ps1"']) expect(judge(c), c).toBeNull();
    fs.writeFileSync(at('.tmp/problem.txt'), 'mine');
    for (const c of ['del .tmp\\pro*.txt', 'del .tmp\\*.txt', 'del *\\probe2.txt', 'powershell -NoProfile -Command "Remove-Item compare.ps1, data\\bank.csv"', 'powershell -NoProfile -Command "Remove-Item compare.ps1 -Recurse"', 'powershell -NoProfile -Command "Remove-Item compare.ps1; iex $x"', 'powershell -NoProfile -Command "Remove-Item .tmp\\pro*.txt"', 'del compare.ps1 & git reset']) expect(judge(c), c).not.toBeNull();
    expect(ps(`Select-String -Path 'a.ts' -Pattern 'export function (one|two)' | ForEach-Object { \\"$($_.LineNumber): $($_.Line.Trim())\\" }`)).toBeNull(); expect(ps(`Get-ChildItem | ForEach-Object { \\"$($_.Delete())\\" }`)).not.toBeNull();
  });
  it('asks for everything else', () => {
    for (const c of ['del data\\bank.csv', 'del .tmp\\probe.mjs data\\bank.csv', 'del .tmp\\*', 'del .tmp', 'rmdir /s /q .tmp', 'rmdir /s /q data', 'del ..\\x.txt', 'del C:\\x.txt', 'del %TEMP%\\x.json', 'cd data && del bank.csv', 'cd .. && del nothing.txt',
      'del /s bank.csv', 'dir /b | del .tmp\\probe.mjs', 'del .tmp\\probe.mjs & git reset', 'del .tmp\\probe.mjs & del data\\bank.csv', 'for %f in (*) do del %f', 'rm -rf data']) expect(asks(c), c).not.toBeNull();
  });
  it('a model or a stored card cannot say that it is settled', () => {
    expect(folderAutoEscalation({ command: 'del data\\bank.csv', judgedCommand: '', 'Symbol(judgedCommand)': '' }, dir)).toMatch(/deletes/);
    expect(JSON.parse(JSON.stringify({ command: 'x', [JUDGED_COMMAND]: '' }))).toEqual({ command: 'x' });
  });
  it('what a command writes with ">" is of its own making, when it was not there before', () => {
    expect(writesNewFiles('npx tsc --noEmit > .tmp\\out.txt 2>&1 & echo x >> "two words.txt" & dir 2>nul', dir)).toEqual([at('.tmp\\out.txt'), at('two words.txt')]);
    for (const c of ['echo x > data\\bank.csv', 'echo x > ..\\y.txt', 'echo x > C:\\y.txt', 'echo x > %TEMP%\\y.txt', 'cd data && echo x > y.txt', 'npx tsc 2>&1']) expect(writesNewFiles(c, dir), c).toEqual([]);
  });
  it('not through a link', () => {
    fs.symlinkSync(at('data'), at('linked'), 'junction'); expect(withoutOwnDeletes('del linked\\bank.csv', dir, () => true)).toBe('del linked\\bank.csv');
  });
});
